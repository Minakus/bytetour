# Author: Minakus
"""Make the sample files. Standard library only. Run: python samples/make_samples.py

Writes each sample next to this script, plus samples.js with the same bytes as base64,
because a page opened by double-click is not allowed to read neighboring files.
"""
import base64
import io
import json
import math
import sqlite3
import struct
import zipfile
import zlib
from pathlib import Path

HERE = Path(__file__).parent


def landscape(width, height):
    """Rows of RGB: a moon over three ridges and a lake."""
    ridges = [(0.52, 0.10, 1.3, (62, 92, 130)), (0.62, 0.07, 2.9, (38, 63, 98)), (0.72, 0.04, 5.2, (22, 40, 66))]
    rows = []
    for y in range(height):
        band = int(y / height * 14)
        sky = (244 - band * 9, 176 - band * 5, 120 + band * 5)
        row = []
        for x in range(width):
            color = sky
            if (x - width * 0.7) ** 2 + (y - height * 0.27) ** 2 < (height * 0.11) ** 2:
                color = (255, 241, 214)
            for base, swing, waves, shade in ridges:
                ridge = base + swing * math.sin(waves * 6.28 * x / width + waves) + swing / 3 * math.sin(waves * 23 * x / width)
                if y / height > ridge:
                    color = shade
            if y / height > 0.84:
                shine = abs(x - width * 0.7) < width * 0.09 * (0.4 + 0.6 * abs(math.sin(y * 0.55)))
                color = (238, 196, 150) if shine else (30, 54, 84)
            row.extend(color)
        rows.append(bytes(row))
    return rows


def png_chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def make_png():
    width, height = 640, 400
    raw = b"".join(b"\0" + row for row in landscape(width, height))
    packed = zlib.compress(raw, 9)
    middle = len(packed) // 2
    return b"\x89PNG\r\n\x1a\n" + b"".join([
        png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)),
        png_chunk(b"pHYs", struct.pack(">IIB", 3780, 3780, 1)),
        png_chunk(b"tIME", struct.pack(">HBBBBB", 2026, 3, 20, 18, 42, 7)),
        png_chunk(b"tEXt", b"Comment\0Hello! You found a note that no image viewer shows."),
        png_chunk(b"IDAT", packed[:middle]),
        png_chunk(b"IDAT", packed[middle:]),
        png_chunk(b"IEND", b""),
    ])


def make_damaged_png(png):
    """One flipped bit in the note, and the last 300 bytes lost."""
    hurt = bytearray(png[:-300])
    hurt[png.index(b"found")] ^= 0x01
    return bytes(hurt)


def lzw(pixels, bits):
    clear, stop = 1 << bits, (1 << bits) + 1
    out, acc, filled = bytearray(), 0, 0

    def emit(code, width):
        nonlocal acc, filled
        acc |= code << filled
        filled += width
        while filled >= 8:
            out.append(acc & 255)
            acc >>= 8
            filled -= 8

    table, width = {(i,): i for i in range(clear)}, bits + 1
    emit(clear, width)
    run = ()
    for p in pixels:
        if run + (p,) in table:
            run += (p,)
            continue
        emit(table[run], width)
        table[run + (p,)] = len(table) + 2
        if len(table) + 1 == (1 << width) and width < 12:
            width += 1
        elif len(table) + 1 >= 4095:
            emit(clear, width)
            table, width = {(i,): i for i in range(clear)}, bits + 1
        run = (p,)
    emit(table[run], width)
    emit(stop, width)
    if filled:
        out.append(acc & 255)
    return bytes(out)


def make_gif():
    """A ball bouncing over a floor, 12 frames."""
    width, height, bits = 120, 80, 3
    colors = [(33, 29, 66), (74, 60, 120), (250, 188, 74), (226, 122, 63), (255, 236, 190), (20, 17, 42), (0, 0, 0), (0, 0, 0)]
    out = b"GIF89a" + struct.pack("<HHBBB", width, height, 0x80 | 0x20 | (bits - 1), 0, 0) + bytes(sum(colors, ()))
    out += b"\x21\xff\x0bNETSCAPE2.0\x03\x01" + struct.pack("<H", 0) + b"\0"
    note = b"Twelve frames, six colors, one ball."
    out += b"\x21\xfe" + bytes([len(note)]) + note + b"\0"
    for n in range(12):
        lift = abs(math.sin(math.pi * n / 12))
        cx, cy, r = width / 2, 60 - 40 * lift, 11
        squash = 1.25 if n == 0 else 1.0
        pixels = []
        for y in range(height):
            for x in range(width):
                dx, dy = (x - cx) / squash, (y - cy) * squash
                color = 1 if y > 70 else 0
                if y > 70 and ((x - cx) / (22 - 12 * lift)) ** 2 + ((y - 74) / 3) ** 2 < 1:
                    color = 5
                if dx * dx + dy * dy < r * r:
                    color = 4 if (dx + 4) ** 2 + (dy + 4) ** 2 < 9 else 3 if dx + dy > 6 else 2
                pixels.append(color)
        data = lzw(pixels, bits)
        out += b"\x21\xf9\x04" + struct.pack("<BHB", 0x04, 7, 0) + b"\0"
        out += b"\x2c" + struct.pack("<HHHHB", 0, 0, width, height, 0) + bytes([bits])
        for i in range(0, len(data), 255):
            piece = data[i:i + 255]
            out += bytes([len(piece)]) + piece
        out += b"\0"
    return out + b"\x3b"


def make_zip():
    recipe = ("Pancakes\n\nTwo eggs, a cup of flour, a cup of milk, a pinch of salt.\n"
              "Whisk the eggs and the milk. Whisk in the flour. Let it rest.\n"
              "Butter the pan. Pour, wait, flip. Pour, wait, flip. Pour, wait, flip.\n") * 2
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as z:
        for name, text, method in [
            ("hello.txt", "Hello from inside a ZIP. This file is stored as is.\n", zipfile.ZIP_STORED),
            ("recipes/pancakes.txt", recipe, zipfile.ZIP_DEFLATED),
            ("recipes/crème brûlée.txt", "Cream, sugar, egg yolks, vanilla. And patience.\n", zipfile.ZIP_DEFLATED),
        ]:
            info = zipfile.ZipInfo(name, (2026, 3, 20, 18, 42, 6))
            info.compress_type, info.create_system, info.external_attr = method, 3, 0o644 << 16
            z.writestr(info, text)
        z.comment = b"A small archive to look into."
    return buffer.getvalue()


def make_wav():
    rate, seconds = 11025, 1.2
    notes = [(0.0, 392.0), (0.18, 493.88), (0.36, 587.33), (0.54, 783.99)]
    samples = []
    for i in range(int(rate * seconds)):
        t, level = i / rate, 0.0
        for start, pitch in notes:
            if t >= start:
                age = t - start
                level += 0.26 * math.exp(-5 * age) * min(1, age * 200) * (math.sin(2 * math.pi * pitch * age) + 0.3 * math.sin(4 * math.pi * pitch * age))
        samples.append(int(max(-1, min(1, level)) * 32767))
    info = b"INFO"
    for key, text in ((b"INAM", b"Four Notes\0\0"), (b"ICMT", b"Generated by a script\0")):
        info += key + struct.pack("<I", len(text)) + text
    sound = struct.pack(f"<{len(samples)}h", *samples)
    body = b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    body += b"LIST" + struct.pack("<I", len(info)) + info + b"data" + struct.pack("<I", len(sound)) + sound
    return b"RIFF" + struct.pack("<I", len(body)) + body


def make_sqlite():
    path = HERE / "birds.db"
    path.unlink(missing_ok=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA page_size = 1024")
    db.execute("PRAGMA secure_delete = OFF")
    db.execute("CREATE TABLE birds (id INTEGER PRIMARY KEY, name TEXT, wingspan_cm INTEGER, weight_kg REAL, seen_at TEXT)")
    db.execute("CREATE INDEX birds_by_name ON birds (name)")
    db.executemany("INSERT INTO birds (name, wingspan_cm, weight_kg, seen_at) VALUES (?, ?, ?, ?)", [
        ("Kingfisher", 25, 0.035, "by the old mill"), ("White stork", 215, 3.5, "on a chimney"),
        ("Secret owl", 95, 0.4, "nobody should know"), ("Wren", 15, 0.01, None),
        ("Golden eagle", 220, 4.75, "above the pass"), ("Hoopoe", 46, 0.065, "on the lawn"),
    ])
    db.commit()
    db.execute("DELETE FROM birds WHERE name = 'Secret owl'")
    db.commit()
    db.close()
    return path.read_bytes()


def main():
    png = make_png()
    files = {
        "png": ("ridges.png", png), "gif": ("bounce.gif", make_gif()), "zip": ("recipes.zip", make_zip()),
        "wav": ("four-notes.wav", make_wav()), "sqlite": ("birds.db", make_sqlite()),
        "damaged": ("damaged.png", make_damaged_png(png)),
    }
    lines = ["// Generated by make_samples.py. Do not edit.", "bytetour.samples = {"]
    for key, (name, data) in files.items():
        (HERE / name).write_bytes(data)
        lines.append(f"  {key}: {{ name: {json.dumps(name)}, base64: '{base64.b64encode(data).decode()}' }},")
        print(f"{name:16} {len(data):7,} bytes")
    (HERE / "samples.js").write_text("\n".join(lines) + "\n};\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
