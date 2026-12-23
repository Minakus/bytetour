# Changelog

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
