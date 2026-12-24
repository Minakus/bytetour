# Changelog

## 0.1.2 (2026-12-24)

Less false confidence after a flipped bit.

- The page no longer says "nobody would be warned" when its own checks find nothing. It now says exactly that: Bytetour did not notice, other programs may be stricter.
- PNG: all eight bytes of the signature are checked. The label shows the wrong value instead of the right one, and the file counts as damaged.
- GIF and animated PNG: every frame is compared, not only the first. The report names the frames that look different or break off, and says so when no frame could be compared.
- ZIP: a wrong directory size is reported. WAV: a missing "fmt " or "data" part and the coding 0 are reported. SQLite: most header values that make SQLite refuse the file, a list of free pages that does not add up, and entries in the list of tables that SQLite would never write are reported.
- SQLite: the structure format is a problem only when its last byte is above 4, the only case SQLite refuses. The text encoding is read from its last two bits, as SQLite does, so other bits no longer count as a problem or hide the tables of a UTF-16 database.
- SQLite: the explanations of the text encoding and of step-by-step shrinking say what SQLite really does when they change.
- SQLite: an ordinary table whose first page is damaged to 0 is no longer called a virtual table.
- SQLite: raw bytes or numbers in the list of tables no longer stop the explanation of the whole file.
- SQLite: explanations of rows no longer claim that nobody notices a change. Reading gives no warning, but `PRAGMA integrity_check` may.
- A few labels described fixed values without looking at the bytes. They now show what is there.
- GIF: comments in UTF-8 are shown as written, also when a letter is split between two pieces.
- GIF: a file with a single frame is called a still picture.
- On narrow screens, byte pairs no longer run into each other, whatever font the system has.
- `tools/dump.js` prints one clear line for a missing, empty or unknown file, and takes `--json` before or after the file name.
- "1 pixel" instead of "1 pixels", large sizes in GB and beyond, and a file is only called plain text when it is.
- After a flipped bit, problems the file already had are no longer listed as new.

## 0.1.1 (2026-12-23)

Fixes for healthy files that were explained wrongly.

- ZIP: files with ZIP64 details in front of each entry, such as NumPy `.npz`, were called damaged. Gaps between entries and bytes after the end are no longer called problems.
- SQLite: tables made `WITHOUT ROWID` showed 0 rows and wrong column names. Comments, quoted names, defaults with commas and computed columns could shift the names too. Virtual tables no longer show a row count.
- SQLite: bookkeeping pages of self-shrinking databases were explained as the rest of a long value. Long values are now followed page by page instead of guessed.
- SQLite: an out-of-date page count in the header no longer counts as missing data.
- SQLite: long `CREATE` statements that continue on other pages are read completely, very large whole numbers are no longer rounded, and a database without tables or with a few spare bytes at the end is no longer called damaged.
- ZIP: archives that grew by appending, or follow another archive, are listed by the directory that counts. Entries Bytetour cannot unpack now say "not checked". Names and methods that differ between the two copies are reported.
- ZIP and PNG: spare bytes behind compressed data are not damage. Interlaced PNGs are now checked for completeness too.
- WAV: a file that truly holds no sound is no longer taken for a crashed recording.
- GIF, PNG and WAV: bytes after the end are shown, but not called a problem.
- History notes were checked against sources and corrected where needed.

## 0.1.0 (2026-12-23)

First version.

- Explains PNG, GIF, ZIP, WAV and SQLite files byte by byte, with a guided tour for each.
- Flip any bit and see what changes, which checksum notices, and whether the browser still shows the file.
- Cut-off and damaged files are explained instead of refused.
- Six built-in samples, links to a single byte, keyboard control, light and dark theme.
