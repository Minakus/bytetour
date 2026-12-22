# Author: Minakus
"""Compare Bytetour with Python's own zlib, zipfile, wave and sqlite3.

The JavaScript side and the Python side share no code, so agreement means something.
Run: python -m unittest discover tests
"""
import io
import json
import random
import sqlite3
import struct
import subprocess
import tempfile
import unittest
import wave
import zipfile
import zlib
from pathlib import Path

ROOT = Path(__file__).parent.parent


def explain(data):
    """What Bytetour says about these bytes."""
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "with space ü.bin"
        path.write_bytes(data)
        out = subprocess.run(["node", str(ROOT / "tools" / "dump.js"), str(path), "--json"], capture_output=True, check=True)
    return json.loads(out.stdout.decode("utf-8"))


def raws(result, name):
    return [f["raw"] for f in result["fields"] if f["name"] == name and "raw" in f]


def sample(name):
    return (ROOT / "samples" / name).read_bytes()


class AgainstPython(unittest.TestCase):
    def test_png_checksums(self):
        data = sample("ridges.png")
        result, at = explain(data), 8
        ours = {f["start"]: f["raw"] for f in result["fields"] if f["name"].startswith("Checksum of ") and "pixels" not in f["name"]}
        packed, seen = b"", 0
        while at < len(data):
            length = struct.unpack(">I", data[at:at + 4])[0]
            body = data[at + 4:at + 8 + length]
            self.assertEqual(ours[at + 8 + length], zlib.crc32(body))
            packed += body[4:] if body[:4] == b"IDAT" else b""
            at, seen = at + 12 + length, seen + 1
        self.assertEqual(seen, len(ours))
        self.assertEqual(raws(result, "Checksum of the unpacked pixels"), [zlib.adler32(zlib.decompress(packed))])

    def check_zip(self, data):
        result = explain(data)
        self.assertEqual(result["problems"], [])
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = z.infolist()
        self.assertEqual([x["name"] for x in result["facts"]["list"]], [i.filename for i in infos])
        self.assertEqual(raws(result, "Checksum, second copy"), [i.CRC for i in infos])
        self.assertEqual(raws(result, "Where the file starts"), [i.header_offset for i in infos])
        dates = [f["value"] for f in result["fields"] if f["name"] == "Date"][-len(infos):]
        self.assertEqual(dates, ["%04d-%02d-%02d" % i.date_time[:3] for i in infos])

    def test_zip_sample(self):
        self.check_zip(sample("recipes.zip"))

    def test_zip_written_as_a_stream(self):
        """Without seeking, sizes are written after the data."""
        class Pipe(io.RawIOBase):
            def __init__(self):
                self.data = bytearray()

            def writable(self):
                return True

            def write(self, b):
                self.data += b
                return len(b)
        pipe = Pipe()
        with zipfile.ZipFile(pipe, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("a.txt", "hello " * 50)
            z.writestr("folder/日本.txt", "x")
            z.writestr("empty.txt", "")
        self.check_zip(bytes(pipe.data))

    def test_zip_empty(self):
        buffer = io.BytesIO()
        zipfile.ZipFile(buffer, "w").close()
        self.check_zip(buffer.getvalue())

    def test_wav(self):
        for channels, width in ((1, 2), (2, 2), (1, 1), (2, 3)):
            with self.subTest(channels=channels, width=width):
                noise = random.Random(1).randbytes(channels * width * 300)
                buffer = io.BytesIO()
                with wave.open(buffer, "wb") as w:
                    w.setnchannels(channels), w.setsampwidth(width), w.setframerate(22050)
                    w.writeframes(noise)
                result = explain(buffer.getvalue())
                self.assertEqual(result["problems"], [])
                self.assertEqual(raws(result, "Number of channels"), [channels])
                want = [int.from_bytes(noise[i:i + width], "little", signed=width > 1) for i in range(0, len(noise), width)]
                got = [f["raw"] for f in result["fields"] if f["name"].startswith("Sample ") and f["name"] != "Sample rate"]
                self.assertEqual(got, want)

    def test_wav_sample(self):
        with wave.open(io.BytesIO(sample("four-notes.wav"))) as w:
            result = explain(sample("four-notes.wav"))
            self.assertEqual(raws(result, "Sample rate"), [w.getframerate()])
            self.assertEqual(sum(f["name"].startswith("Sample ") for f in result["fields"]) - 1, w.getnframes())

    def test_sqlite_values(self):
        """Several hundred rows on many pages, with every kind of value."""
        rng = random.Random(3)
        rows = [(i, rng.choice([None, 0, 1, -1, 200, -40000, 2 ** 30, -2 ** 40, 2 ** 50]), rng.random() * 100, "word ü " * rng.randrange(6)) for i in range(1, 700)]
        for encoding in ("UTF-8", "UTF-16le"):
            with self.subTest(encoding=encoding), tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "t.db"
                db = sqlite3.connect(path)
                db.execute("PRAGMA page_size = 1024")
                db.execute(f"PRAGMA encoding = '{encoding}'")
                db.execute("CREATE TABLE things (id INTEGER PRIMARY KEY, number, share REAL, words TEXT)")
                db.executemany("INSERT INTO things VALUES (?, ?, ?, ?)", rows)
                db.commit()
                pages = db.execute("PRAGMA page_count").fetchone()[0]
                db.close()
                result = explain(path.read_bytes())
                self.assertEqual(result["problems"], [])
                self.assertEqual(raws(result, "Number of pages"), [pages])
                self.assertEqual(result["facts"]["list"], [{"name": "things", "rows": len(rows)}])
                got = sorted(raws(result, "Value of words"))
                self.assertEqual(got, sorted(r[3] for r in rows if r[3]))
                self.assertEqual(sorted(raws(result, "Value of number")), sorted(r[1] for r in rows if r[1] not in (None, 0, 1)))
                shares = sorted(raws(result, "Value of share"))
                self.assertEqual(shares, sorted(r[2] for r in rows))

    def test_sqlite_long_values_and_free_pages(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "t.db"
            db = sqlite3.connect(path)
            db.execute("PRAGMA page_size = 512")
            db.execute("CREATE TABLE long (words TEXT)")
            db.executemany("INSERT INTO long VALUES (?)", [("abc" * 900,), ("short",), ("gone " * 900,)])
            db.commit()
            db.execute("DELETE FROM long WHERE words LIKE 'gone%'")
            db.commit()
            free = db.execute("PRAGMA freelist_count").fetchone()[0]
            db.close()
            result = explain(path.read_bytes())
        self.assertGreater(free, 0)
        self.assertEqual(result["problems"], [])
        self.assertEqual(raws(result, "Number of free pages"), [free])
        self.assertEqual(sum(f["name"] == "Free page" for f in result["fields"]), free)
        rest = sum(f["end"] - f["start"] for f in result["fields"] if f["name"] == "Rest of a long value")
        self.assertGreater(rest, 2000)

    def test_sqlite_big_index(self):
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "t.db"
            db = sqlite3.connect(path)
            db.execute("PRAGMA page_size = 1024")
            db.execute("CREATE TABLE people (name TEXT, age INTEGER)")
            db.execute("CREATE INDEX by_name ON people (name)")
            db.executemany("INSERT INTO people VALUES (?, ?)", [(f"person {n * 7919 % 1000:04}", n + 2) for n in range(1000)])
            db.commit()
            db.close()
            result = explain(path.read_bytes())
        self.assertEqual(result["problems"], [])
        self.assertEqual(sum(f["name"].startswith("Index entry") for f in result["fields"]), 1000)
        self.assertEqual(len(raws(result, "Value of name")), 2 + 1000 + 1000)  # list of tables, table, index
        self.assertEqual(sum(raws(result, "Value of age")), sum(range(2, 1002)))

    def test_gif_with_pillow(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow is not installed")
        with Image.open(io.BytesIO(sample("bounce.gif"))) as im:
            result = explain(sample("bounce.gif"))
            self.assertEqual((raws(result, "Canvas width")[0], raws(result, "Canvas height")[0]), im.size)
            self.assertEqual(sum(f["name"].startswith("Frame ") and f["name"][6:].isdigit() for f in result["fields"]), im.n_frames)
            for n in range(im.n_frames):
                im.seek(n)
                im.load()


if __name__ == "__main__":
    unittest.main()
