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

    def check_zip(self, data, all_directories=True):
        result = explain(data)
        self.assertEqual(result["problems"], [])
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            self.assertIsNone(z.testzip())
            infos = z.infolist()
        self.assertEqual([x["name"] for x in result["facts"]["list"]], [i.filename for i in infos])
        self.assertEqual(raws(result, "Checksum, second copy"), [i.CRC for i in infos])
        if not all_directories:  # places are then counted from the start of the second archive
            return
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

    def zip64(self, method, streamed=False):
        """What numpy.savez writes: every size in front of a file says “see the ZIP64 details”."""
        class Pipe(io.RawIOBase):
            data = b""

            def writable(self):
                return True

            def write(self, b):
                self.data += bytes(b)
                return len(b)
        target = Pipe() if streamed else io.BytesIO()
        with zipfile.ZipFile(target, "w", method) as z:
            for name, text in (("a.npy", b"first " * 40), ("b.npy", b"second"), ("empty.npy", b""), ("c.npy", bytes(range(256)) * 3)):
                with z.open(name, "w", force_zip64=True) as entry:
                    entry.write(text)
        return target.data if streamed else target.getvalue()

    def test_zip64_details_in_front_of_each_file(self):
        for method in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            for streamed in (False, True):
                with self.subTest(method=method, streamed=streamed):
                    data = self.zip64(method, streamed)
                    self.check_zip(data)
                    result = explain(data)
                    names = [f["name"] for f in result["fields"] if f["name"].startswith("File: ")]
                    self.assertEqual(names, ["File: a.npy", "File: b.npy", "File: empty.npy", "File: c.npy"])
                    self.assertFalse([f for f in result["fields"] if f["name"] == "Unlisted bytes"])

    def test_zip64_damage_is_still_noticed(self):
        data = bytearray(self.zip64(zipfile.ZIP_STORED))
        data[data.index(b"second")] ^= 1
        self.assertIn("The checksum does not match", " ".join(explain(bytes(data))["problems"]))

    def test_zip_with_a_gap_or_a_tail(self):
        """Allowed, and zipfile reads both. Not a reason to call the file damaged."""
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as z:
            z.writestr("a.txt", "one")
            z.fp.write(b"\0" * 50)
            z.start_dir = z.fp.tell()
            z.writestr("b.txt", "two")
        self.check_zip(buffer.getvalue())
        self.assertEqual(explain(sample("recipes.zip") + b"tail")["problems"], [])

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

    def database(self, script, rows=(), page_size=1024):
        """Run a script, check it with SQLite, and return what Bytetour says plus the true row counts."""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "t.db"
            db = sqlite3.connect(path, isolation_level=None)
            db.execute(f"PRAGMA page_size = {page_size}")
            db.executescript(script)
            db.execute("BEGIN")
            for sql, values in rows:
                db.executemany(sql, values)
            db.execute("COMMIT")
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            tables = [r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")]
            counts = {t: db.execute('SELECT count(*) FROM "%s"' % t.replace('"', '""')).fetchone()[0] for t in tables}
            db.close()
            result = explain(path.read_bytes())
        self.assertEqual(result["problems"], [])
        for table in result["facts"]["list"]:
            if "rows" in table:
                self.assertEqual(table["rows"], counts[table["name"]], table["name"])
        return result, counts

    def test_sqlite_without_rowid(self):
        for n in (1, 500, 6000):
            with self.subTest(rows=n):
                result, _ = self.database("CREATE TABLE nr (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
                                          [("INSERT INTO nr VALUES (?, ?)", [(f"key {i}", i + 2) for i in range(n)])])
                self.assertEqual(result["facts"]["list"], [{"name": "nr", "rows": n}])
                self.assertEqual(sum(raws(result, "Value of v")), sum(range(2, n + 2)))
                self.assertEqual(sorted(raws(result, "Value of k")), sorted(f"key {i}" for i in range(n)))

    # definition, then the row, then the names the values must carry
    DEFINITIONS = [
        ("(a TEXT, b TEXT, c TEXT, PRIMARY KEY (c)) WITHOUT ROWID", "abc"),
        ("(a TEXT, b TEXT, c TEXT, PRIMARY KEY (c DESC, b)) STRICT, WITHOUT ROWID", "abc"),
        ("(a TEXT, b TEXT, c TEXT, primary key(C , [a])) without -- why not\n rowid", "abc"),
        ("(a TEXT, b TEXT, c TEXT PRIMARY KEY) /* ( */ WITHOUT ROWID", "abc"),
        ("(a TEXT, b TEXT, c TEXT CHECK (length(c) > 0), UNIQUE (b) PRIMARY KEY (c, b)) WITHOUT ROWID", "abc"),
        ("(\n a text, -- first, second\n b text, -- it's (odd\n c text\n)", "abc"),
        ("(a, /* first, second, there */ b /* ) */, c)", "abc"),
        ("(a text, b text default 'p,q', c text)", "abc"),
        ("(a text, b text default 'it''s -- fine', c text default (')'))", "abc"),
        ("(a decimal(10,2), b varchar ( 3 ), c)", "abc"),
        ("(a text not null, b text, c text, constraint \"x, y\" unique (a, b), check (a <> ','))", "abc"),
        ("(a text, b text, c text references other(x) on delete cascade, foreign key (a) references other(y))", "abc"),
        ("(\"first name\" text, [last, name] text, `odd``one` text)", ["first name", "last, name", "odd`one"]),
        ("('quoted' text, \"primary\" text, \"a \"\"b\"\"\" text)", ["quoted", "primary", 'a "b"']),
        ("(größe text, 名前 text, c$1 text)", ["größe", "名前", "c$1"]),
    ]

    def test_sqlite_column_names(self):
        for definition, names in self.DEFINITIONS:
            with self.subTest(definition=definition):
                result, _ = self.database(f"CREATE TABLE t {definition}", [("INSERT INTO t VALUES (?, ?, ?)", [("AAA", "BBB", "CCC")])])
                page = [f for f in result["fields"] if f["start"] >= 1024 and f["end"] - f["start"] == 3 and f["name"].startswith("Value of ")]
                table = {f["name"][9:]: f["raw"] for f in page}
                for name, value in zip(names, ("AAA", "BBB", "CCC")):
                    self.assertEqual(table.get(name), value, table)

    def test_sqlite_generated_and_added_columns(self):
        result, _ = self.database("CREATE TABLE g (a INT, b INT GENERATED ALWAYS AS (a * 2) VIRTUAL, c TEXT, d AS (a + 1) STORED, e TEXT);"
                                  "INSERT INTO g (a, c, e) VALUES (300, 'cc', 'ee'); ALTER TABLE g ADD COLUMN f TEXT DEFAULT 'x,y'; INSERT INTO g (a, c, f) VALUES (400, 'c2', 'ff')")
        self.assertEqual(sorted(raws(result, "Value of a")), [300, 400])
        self.assertEqual(raws(result, "Value of b"), [])
        self.assertEqual(sorted(raws(result, "Value of c")), ["c2", "cc"])
        self.assertEqual(sorted(raws(result, "Value of d")), [301, 401])
        self.assertEqual((raws(result, "Value of e"), raws(result, "Value of f")), (["ee"], ["ff"]))

    def test_sqlite_indexes(self):
        result, _ = self.database(
            "CREATE TABLE t (a TEXT, b TEXT, c TEXT, PRIMARY KEY (c)) WITHOUT ROWID; CREATE INDEX i ON t (b COLLATE NOCASE DESC, lower(a)) WHERE b <> '(';"
            "INSERT INTO t VALUES ('AAA', 'BBB', 'CCC'); CREATE TABLE u (x TEXT UNIQUE, y TEXT UNIQUE); INSERT INTO u VALUES ('XXX', 'YYY')")
        for name, value in (("a", "AAA"), ("b", "BBB"), ("c", "CCC"), ("x", "XXX"), ("y", "YYY")):
            self.assertEqual(set(raws(result, f"Value of {name}")) - {value}, set(), name)
        self.assertIn("BBB", raws(result, "Value of b"))

    def test_sqlite_virtual_tables_have_no_row_count_of_their_own(self):
        try:
            result, _ = self.database("CREATE VIRTUAL TABLE notes USING fts5 (title, body); INSERT INTO notes VALUES ('one', 'some words here')")
        except sqlite3.OperationalError:
            self.skipTest("this SQLite has no FTS5")
        self.assertIn({"name": "notes", "note": "virtual table"}, result["facts"]["list"])

    def test_sqlite_auto_vacuum(self):
        for size in (512, 1024):
            with self.subTest(page_size=size):
                result, _ = self.database("PRAGMA auto_vacuum = FULL; CREATE TABLE t (a, b)", [("INSERT INTO t VALUES (?, ?)", [(i, "short") for i in range(9000)])], size)
                pages = [f for f in result["fields"] if f["name"].startswith("Page ") and f["depth"] == 1]
                per = size // 5 + 1
                maps = [i + 1 for i, f in enumerate(pages) if "bookkeeping" in f["name"]]
                self.assertEqual(maps, list(range(2, len(pages) + 1, per)))
                self.assertFalse([f for f in result["fields"] if f["name"] == "Rest of a long value"])

    def test_sqlite_long_values_are_followed(self):
        for sql in ("CREATE TABLE t (k INTEGER PRIMARY KEY, words TEXT)", "CREATE TABLE t (k TEXT PRIMARY KEY, words TEXT) WITHOUT ROWID", "PRAGMA auto_vacuum = FULL; CREATE TABLE t (k INTEGER PRIMARY KEY, words TEXT); CREATE INDEX i ON t (words)"):
            with self.subTest(sql=sql):
                result, _ = self.database(sql, [("INSERT INTO t VALUES (?, ?)", [(i, f"{i} " * 3000) for i in range(2, 9)])])
                self.assertFalse([f["name"] for f in result["fields"] if "unclaimed" in f["name"]])
                self.assertTrue([f for f in result["fields"] if f["name"] == "Rest of a long value"])

    def test_sqlite_stale_page_count(self):
        """Old SQLite versions left the page count alone. Then it means nothing, and SQLite ignores it."""
        data = bytearray(sample("birds.db"))
        data[28:32], data[92:96] = struct.pack(">I", 99), struct.pack(">I", 1)
        self.assertEqual(explain(bytes(data))["problems"], [])

    def test_sqlite_long_definitions(self):
        """The CREATE statement itself can continue on other pages."""
        names = ["name", "email", "phone", "street", "city", "country", "company", "website", "birthday", "notes"]
        for filler in range(380, 460, 5):
            with self.subTest(filler=filler):
                columns = ",".join(f"{n} TEXT /* {'x' * filler} */" for n in names)
                rows = [tuple(f"{n}:{r}" for n in names[:-1]) + ("red, green, blue, tea, walks, jazz" + " :)" * (r == 2),) for r in range(5)]
                result, _ = self.database(f"CREATE TABLE contacts ({columns})", [("INSERT INTO contacts VALUES (?,?,?,?,?,?,?,?,?,?)", rows)], 4096)
                for n in names[:-1]:
                    self.assertEqual(sorted(raws(result, f"Value of {n}"))[-5:], [f"{n}:{r}" for r in range(5)])

    def test_sqlite_the_word_stored(self):
        for label in ("TEXT AS (a || '!') REFERENCES stored (id)", "TEXT CONSTRAINT stored AS (a || '!')", "TEXT AS (a || '!') CONSTRAINT stored NOT NULL", "stored AS (a || '!')"):
            with self.subTest(label=label):
                result, _ = self.database(f"CREATE TABLE stored (id TEXT PRIMARY KEY); CREATE TABLE t (a TEXT, label {label}, city TEXT); INSERT INTO t (a, city) VALUES ('AAA', 'Paris')")
                self.assertEqual((raws(result, "Value of city"), raws(result, "Value of label")), (["Paris"], []))

    def test_sqlite_without_any_table(self):
        self.assertEqual(self.database("PRAGMA user_version = 5")[0]["facts"]["list"], [])

    def test_sqlite_definitions_stored_as_raw_bytes(self):
        script = "CREATE TABLE t (a, b); PRAGMA writable_schema = ON; UPDATE sqlite_master SET sql = CAST(sql AS BLOB)"
        result, _ = self.database(script, [("INSERT INTO t VALUES (?, ?)", [("one", "two")])])
        self.assertEqual((result["facts"]["list"], raws(result, "Value of b")), ([{"name": "t", "rows": 1}], ["two"]))

    def test_sqlite_settings_are_a_problem_exactly_when_sqlite_refuses_them(self):
        for at in (19, 21, 22, 23, 44, 45, 46, 47):
            for bit in range(8):
                hurt = bytearray(sample("birds.db"))
                hurt[at] ^= 1 << bit
                with self.subTest(at=at, bit=bit), tempfile.TemporaryDirectory() as folder:
                    path = Path(folder) / "t.db"
                    path.write_bytes(hurt)
                    db = sqlite3.connect(path)
                    try:
                        refused = db.execute("SELECT count(*) FROM birds").fetchone() != (5,)
                    except sqlite3.DatabaseError:
                        refused = True
                    db.close()
                    self.assertEqual(bool(explain(bytes(hurt))["problems"]), refused)

    def test_sqlite_text_encoding_is_read_as_sqlite_reads_it(self):
        """Only the last two bits count. The wrong ones make the list of tables unreadable."""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "t.db"
            for encoding in ("UTF-8", "UTF-16le", "UTF-16be"):
                path.unlink(missing_ok=True)
                db = sqlite3.connect(path)
                db.executescript(f"PRAGMA encoding = '{encoding}'; CREATE TABLE t (a); INSERT INTO t VALUES ('word')")
                db.close()
                data = path.read_bytes()
                for at in (56, 57, 58, 59):
                    for bit in range(8):
                        hurt = bytearray(data)
                        hurt[at] ^= 1 << bit
                        path.write_bytes(hurt)
                        with self.subTest(encoding=encoding, at=at, bit=bit):
                            db = sqlite3.connect(path)
                            try:
                                self.assertEqual(db.execute("SELECT a FROM t").fetchall(), [("word",)])
                                tables = [{"name": "t", "rows": 1}]
                            except sqlite3.DatabaseError as error:
                                self.assertIn("malformed database schema", str(error))
                                tables = []
                            db.close()
                            result = explain(bytes(hurt))
                            self.assertEqual(result["facts"]["list"], tables)
                            if tables:
                                self.assertEqual((result["problems"], raws(result, "Value of a")), ([], ["word"]))

    def test_sqlite_step_by_step_shrinking(self):
        """What the explanation says about a changed setting, asked of SQLite itself."""
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "t.db"
            for mode, changed in (("NONE", 0), ("FULL", 2), ("INCREMENTAL", 1)):
                path.unlink(missing_ok=True)
                db = sqlite3.connect(path)
                db.executescript(f"PRAGMA auto_vacuum = {mode}; CREATE TABLE t (a); INSERT INTO t VALUES (7)")
                db.close()
                hurt = bytearray(path.read_bytes())
                hurt[67] ^= 1
                path.write_bytes(hurt)
                with self.subTest(mode=mode):
                    db = sqlite3.connect(path)
                    self.assertEqual(db.execute("SELECT a FROM t").fetchall(), [(7,)])
                    self.assertEqual(db.execute("PRAGMA auto_vacuum").fetchone()[0], changed)
                    self.assertEqual(db.execute("PRAGMA integrity_check").fetchone()[0] == "ok", mode != "NONE")
                    db.close()

    def test_sqlite_with_a_tail(self):
        for tail in (1, 100, 1023, 1024, 1500):
            result = explain(sample("birds.db") + b"\0" * tail)
            self.assertEqual((result["problems"], result["facts"]["list"]), ([], [{"name": "birds", "rows": 5}]))

    def test_sqlite_large_numbers(self):
        numbers = [2 ** 53 + 1, -2 ** 63 + 1, 2 ** 63 - 1, -2 ** 53 - 1, 12345678901]
        result, _ = self.database("CREATE TABLE t (id INTEGER PRIMARY KEY, n INT)", [("INSERT INTO t VALUES (?, ?)", [(n, n) for n in numbers])])
        for name in ("Value of n", "Row number"):
            shown = [int(f["value"].replace(",", "")) for f in result["fields"] if f["name"] == name]
            self.assertEqual(sorted(shown)[:2] + sorted(shown)[-3:], sorted(numbers), name)

    def test_sqlite_unusual_spaces_in_names(self):
        for space in "\u00a0\u3000\u2003\ufeff":
            result, _ = self.database(f"CREATE TABLE t (first{space}name TEXT, b TEXT); INSERT INTO t VALUES ('AAA', 'BBB')")
            self.assertEqual(raws(result, f"Value of first{space}name"), ["AAA"])

    def test_zip_grown_by_appending(self):
        """A new directory behind the old one, two archives in a row, and gaps that look like ZIP parts."""
        old = sample("recipes.zip")
        end = old.rindex(b"PK\5\6")
        start = zipfile.ZipFile(io.BytesIO(old)).start_dir
        name, text = b"new.txt", b"second"
        entry = struct.pack("<5H3I2H", 20, 0, 0, 0, 33, zlib.crc32(text), len(text), len(text), len(name), 0)
        directory = old[start:end] + b"PK\1\2" + struct.pack("<H", 20) + entry + struct.pack("<3H2I", 0, 0, 0, 0, len(old)) + name
        grown = old + b"PK\3\4" + entry + name + text
        grown += directory + b"PK\5\6" + struct.pack("<4H2IH", 0, 0, 4, 4, len(directory), len(grown), 0)
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w") as z:
            z.writestr("only.txt", "in the second archive")
        for data in (grown, old + buffer.getvalue(), old + old):
            self.check_zip(data, all_directories=False)
        for mark in (b"PK\1\2", b"PK\5\6", b"PK\3\4", b"PK\6\6"):
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w") as z:
                z.writestr("a.txt", "one")
                z.fp.write(mark + b"\1" * 60)
                z.start_dir = z.fp.tell()
                z.writestr("b.txt", "two")
            self.check_zip(buffer.getvalue())

    def test_spare_bytes_behind_compressed_data(self):
        for text in (b"some text", random.Random(2).randbytes(3_000_000)):
            packer = zlib.compressobj(9, zlib.DEFLATED, -15)
            packed = packer.compress(text) + packer.flush() + b"\0\0"
            head = struct.pack("<5H3I2H", 20, 0, 8, 0, 33, zlib.crc32(text), len(packed), len(text), 1, 0)
            front = b"PK\3\4" + head + b"a" + packed
            directory = b"PK\1\2" + struct.pack("<H", 20) + head + struct.pack("<3H2I", 0, 0, 0, 0, 0) + b"a"
            self.check_zip(front + directory + b"PK\5\6" + struct.pack("<4H2IH", 0, 0, 1, 1, len(directory), len(front), 0))
        chunk = lambda kind, body: struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))
        for side in (4, 900):
            pixels = zlib.compress(b"".join(b"\0" + random.Random(y).randbytes(3 * side) for y in range(side)))
            for spare in (b"", b"\0" * 3):
                png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0)) + chunk(b"IDAT", pixels + spare) + chunk(b"IEND", b"")
                self.assertEqual(explain(png)["problems"], [])
            broken = bytearray(pixels)
            broken[-1] ^= 1
            png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0)) + chunk(b"IDAT", bytes(broken)) + chunk(b"IEND", b"")
            self.assertEqual(len(explain(png)["problems"]), 1)

    def test_zip_says_when_it_did_not_check(self):
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            buffer = io.BytesIO()
            with zipfile.ZipFile(buffer, "w", method) as z:
                z.writestr("a.txt", "text " * 50)
            result = explain(buffer.getvalue())
            self.assertEqual(result["problems"], [])
            self.assertIn("not checked", [f["value"] for f in result["fields"] if f["name"] == "Squeezed file"][0])

    def test_zip_copies_that_disagree(self):
        data = sample("recipes.zip")
        for at in (30, 8):  # first letter of the name, method
            hurt = bytearray(data)
            hurt[at] ^= 1
            self.assertIn("The two copies disagree", " ".join(explain(bytes(hurt))["problems"]))

    def test_wav_without_sound(self):
        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as w:
            w.setnchannels(1), w.setsampwidth(2), w.setframerate(8000)
            w.writeframes(b"")
        empty = buffer.getvalue()
        with_note = empty + b"LIST" + struct.pack("<I", 18) + b"INFOINAM" + struct.pack("<I", 6) + b"Hello\0"
        with_note = with_note[:4] + struct.pack("<I", len(with_note) - 8) + with_note[8:]
        for data in (empty, with_note, with_note + b"tail", empty + b"\0" * 9):
            self.assertEqual(explain(data)["problems"], [])
        self.assertEqual(raws(explain(with_note), "Title"), ["Hello\0"])
        crashed = empty[:4] + b"\0\0\0\0" + empty[8:] + b"\1\2" * 50
        self.assertIn("never filled in", " ".join(explain(crashed)["problems"]))

    def test_gif_with_a_tail(self):
        self.assertEqual(explain(sample("bounce.gif") + b"\0\0")["problems"], [])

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

    def test_when_we_say_a_reader_refuses_the_file_it_does(self):
        def sqlite(data):
            with tempfile.TemporaryDirectory() as folder:
                path = Path(folder) / "t.db"
                path.write_bytes(data)
                db = sqlite3.connect(path)
                try:
                    if db.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
                        raise sqlite3.DatabaseError("integrity_check")
                finally:
                    db.close()
        cases = [("birds.db", at, bit, sqlite) for at, bit in ((15, 0), (19, 1), (21, 0), (22, 3), (23, 7), (32, 0), (35, 1), (39, 0), (47, 0), (827, 0), (851, 0))]
        cases += [("recipes.zip", at, bit, lambda data: zipfile.ZipFile(io.BytesIO(data))) for at, bit in ((577, 0), (578, 4))]
        cases += [("four-notes.wav", at, bit, lambda data: wave.open(io.BytesIO(data))) for at, bit in ((12, 0), (20, 0), (98, 3))]
        for name, at, bit, read in cases:
            with self.subTest(name=name, at=at, bit=bit):
                read(sample(name))
                hurt = bytearray(sample(name))
                hurt[at] ^= 1 << bit
                with self.assertRaises((sqlite3.DatabaseError, zipfile.BadZipFile, wave.Error)):
                    read(bytes(hurt))
                self.assertTrue([f for f in explain(bytes(hurt))["fields"] if f.get("problem")])

    def test_png_signature_with_pillow(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow is not installed")
        for at in (0, 4, 5, 6, 7):
            hurt = bytearray(sample("ridges.png"))
            hurt[at] ^= 0x80
            with self.assertRaises(OSError):
                Image.open(io.BytesIO(hurt))
            self.assertRegex(explain(bytes(hurt))["problems"][0], "^This should be .* refuse the file")

    def test_gif_comment_with_pillow(self):
        try:
            from PIL import Image
        except ImportError:
            self.skipTest("Pillow is not installed")
        frames = [Image.new("P", (20, 10), n) for n in range(3)]
        for comment in ("plain", "تعليق 🎈 comment", "Çağrı " * 90, "日本語" * 100):
            buffer = io.BytesIO()
            frames[0].save(buffer, "GIF", save_all=True, append_images=frames[1:], comment=comment)
            self.assertEqual("".join(raws(explain(buffer.getvalue()), "Comment text")), comment)


if __name__ == "__main__":
    unittest.main()
