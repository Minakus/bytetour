# Good first issues

Each of these fits in about an hour and touches one or two files.

1. **Finish the BMP format.** `CONTRIBUTING.md` has a working start. Explain width, height, color depth and compression, and add a sample.
2. **PNG: explain `tRNS` and `bKGD` by color type.** Today both are shown as one block. For palette pictures, each `tRNS` byte belongs to one palette color; show it with `f.repeat`. (`src/formats/png.js`)
3. **PNG: explain animated PNGs.** `acTL` has two numbers (frames and loops), `fcTL` has nine. Both follow the pattern of `pHYs`.
4. **ZIP: real names in old archives.** Without the Unicode switch, names use code page 437. Add the 128-character table and use it in `nameField`. (`src/formats/zip.js`)
5. **ZIP: read the exact time.** The extra detail `0x5455` holds seconds since 1970. Show it as a date.
6. **WAV: explain `fact` and `cue`.** They hold a sample count and a list of markers. (`src/formats/wav.js`)
7. **Check Firefox and Safari.** Open `index.html` by double-click, take the five tours, flip a bit in each sample, and report what differs.
8. **Go to a byte.** A small field in the header that takes `1234` or `0x4D2` and jumps there. `move` and `grid.reveal` in `src/ui/app.js` do the work already.
