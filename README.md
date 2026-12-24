# Bytetour

Drop a file on a page, point at any byte, and read in plain English what it does.

![A PNG is dropped on the page, the bytes light up in colors, and pointing at them shows what each one means. Then one bit is flipped and the picture breaks.](docs/demo.gif)

**Start:** download this repository and double-click `index.html`. There is nothing to install or build.

Most hex tools are made for people who already know the format. Bytetour is for the moment before that: students, curious developers, teachers, first-time CTF players. Where a hex editor says `uint32 BE = 640`, Bytetour says:

> **These 4 bytes are the image width: 640 pixels.**
> How many pixels make up one row of the picture. With the height, it is read before anything else, so a web page can leave the right amount of room while the rest is still loading.
>
> **If it changed:** If it said 641, every row would start reading in the wrong place and the picture would shear into diagonal noise. In practice you never see that: the checksum at the end of this chunk stops matching first, and a careful program refuses the file.
>
> **How the bytes add up:** 0 × 16,777,216 + 0 × 65,536 + 2 × 256 + 128 × 1 = 640

## What you can do

- **Point at bytes.** Colors stand for meaning: name tags, sizes, settings, signposts, words, content, checksums, empty space.
- **Take a tour.** Each format has a guided tour with 7 stops. Press `T`.
- **Break something.** Click one of a byte's eight switches. Bytetour reads the file again and tells you what changed, which checksum noticed, and what your browser makes of the result ("Frame 2 of 12 looks different: 17% of its pixels changed"). Your file on disk is never touched.
- **Open damaged files.** Cut-off downloads are explained ("The file ends here, 280 bytes missing") and the missing bytes appear as empty places.
- **Share a spot.** With the samples, the address points at the byte: `index.html#png/16`. Add a bit to share a break: `index.html#gif/20/6`.
- **Use the keyboard.** Arrows, Page Up/Down, Home, End, `N` and `P` for next and previous field, `T` for the tour, `Esc` to let go.

| Format | Some of what it explains |
| --- | --- |
| PNG | the five tripwires in the signature, checksums that do not match, pixels that do not unpack |
| GIF | four settings packed in one byte, the palette in color, why zero means "loop forever" |
| ZIP | why everything is written twice, dates in 16 bits, why programs start reading at the end |
| WAV | where each sample puts the speaker, shown on the waveform as you move |
| SQLite | pages, rows, columns by name, and deleted rows you can still read |

Your file stays on your computer. There is no server, and the page's security policy (`connect-src 'none'`) blocks requests to one.

## How it works

`src/core.js` gives each format a cursor that walks through the file: "take 4 bytes, call them *Image width*, here is what they mean". The result is a tree. The grid asks the tree which field covers each visible byte, so only the rows on screen are drawn. Long stretches, such as sound samples and database pages, are only taken apart when you look at them. That keeps 20 MB files smooth.

No frameworks, no dependencies, no build step. Each format is one file in `src/formats/`, and adding one takes about 30 lines to start: **[CONTRIBUTING.md](CONTRIBUTING.md)** has a complete example. For small first tasks, see [docs/good-first-issues.md](docs/good-first-issues.md).

The same explanations work in a terminal, with Node 22 or newer:

```
node tools/dump.js samples/ridges.png
```

Add `--json` for a version that programs can read. For a file it cannot explain, it prints one line and ends with exit code 1.

## Limits

- Five formats. For anything else you see the bytes, but not their meaning.
- It explains; it does not edit or save. Use a hex editor for that.
- Compressed data is checked, but not explained bit by bit. You cannot point at a byte and get a single pixel.
- The whole file is read into memory. It is tested with files up to 25 MB.
- ZIP: encrypted entries and methods other than "stored" and "deflate" are not checked, and say so. Old names with accents, written without the Unicode switch, can look wrong.
- WAV: only uncompressed sound is taken apart into samples.
- SQLite: a separate `-wal` file is not read, so very recent changes can be missing, also from the row counts. Column names come from the `CREATE` statement stored in the file. When Bytetour cannot match a statement to the stored values, it says "item 1", "item 2" instead of guessing, and it shows no row count for virtual tables.
- "No problems" means that nothing contradicts itself in the parts Bytetour checks. It is not a guarantee that the file is healthy, and extra bytes after the end of a file are shown, but not called a problem. Other programs can be stricter. The gap is widest for SQLite: Bytetour checks some numbers in the header, but most damage inside a page goes unnoticed, and what it does find there appears on the label, not in the list of problems. `PRAGMA integrity_check` is the real test.
- After a flipped bit, animations are compared frame by frame, up to 100 million pixels in total; beyond that, Bytetour says how many frames it compared. Only the pictures are compared, not the timing. This needs a browser with `ImageDecoder`. Without it, only the first frame is compared, and the page says so. Pictures of more than 4 million pixels are not compared.
- It needs a browser from 2024 or later. It has been checked in Chromium only, so reports from Firefox and Safari are welcome.

## Similar tools

If you know what you are looking for, these are probably better:

- [ImHex](https://github.com/WerWolv/ImHex) is a full hex editor for reverse engineering, with a pattern language and far more formats.
- [fq](https://github.com/wader/fq) queries binary files on the command line, like jq. It is excellent for scripts.
- [hexyl](https://github.com/sharkdp/hexyl) is a fast, colorful hex viewer for the terminal. It colors by byte value, not by meaning.
- [Kaitai Struct Web IDE](https://github.com/kaitai-io/kaitai_struct_webide) shows the structure of many formats in the browser, and lets you describe new ones. Fields have names and values, not explanations.
- [Nayuki's PNG file chunk inspector](https://www.nayuki.io/page/png-file-chunk-inspector) goes deeper into PNG chunks than Bytetour does.

Bytetour covers less than any of them. What it adds is the explanation: what a field is for, and what would happen if it were different.

## Tests

```
node --test "tests/*.test.js"
python -m unittest discover tests
```

The first checks known values, cuts and damages every sample in thousands of ways, and makes sure no explanation is missing, out of date or full of jargon. It also opens the page in Chrome, Chromium or Edge without a window, flips bits and reads the answer; without such a browser, those tests are skipped. The second compares the results with Python's own `zlib`, `zipfile`, `wave` and `sqlite3`, including ZIP64 files, tables without row numbers and self-shrinking databases.

## License

[MIT](LICENSE). Author: Minakus.
