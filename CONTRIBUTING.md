# Contributing

The most useful thing you can add is a format, or a better sentence for one that exists. Both are small.

## Add a format in three steps

**1. Create `src/formats/bmp.js`.** This is a complete, working example. (The tests run this very block, so it stays true.)

```js
// Author: you
bytetour.format({
  id: 'bmp', name: 'BMP picture', wall: 200, preview: 'image/bmp',
  match: f => f.peekText(2, 0) === 'BM',
  parse(f) {
    f.text(2, 'BMP signature', {
      kind: 'signature', is: 'The letters B and M, for “bitmap”. They tell programs what kind of file this is.',
      change: 'Picture viewers would no longer recognize the file.',
    });
    f.u32le('File size', {
      kind: 'size', value: v => bytetour.plural(v, 'byte'), is: 'The size of the whole file, written down so a program can notice when part of it is missing.',
      change: 'Most viewers ignore this number and show the picture anyway.',
      problem: v => (v === f.size ? undefined : `This says ${v} bytes, but the file has ${f.size}.`),
    });
    f.data(4, 'Spare room', { kind: 'filler', is: 'Left free for the program that made the picture.', change: 'Nothing happens.' });
    const start = f.u32le('Where the pixels start', {
      kind: 'pointer', value: v => `byte ${v}`, is: 'Everything between here and there describes the picture. A viewer jumps straight to this place to draw.',
      change: 'The viewer would begin in the wrong place, and the picture would shift sideways with wrong colors.',
    });
    f.group('Picture settings', { length: start - f.pos, kind: 'setting', value: 'size and colors', is: 'How large the picture is and how its colors are stored.', change: 'See the single parts.' }, () => {
      f.data(f.left, 'Settings not explained yet', { kind: 'setting', is: 'Width, height and color depth are in here. Your turn!', change: 'It depends on the byte.' });
    });
    f.data(f.left, 'Pixels', { is: 'The colors, row by row, starting at the bottom left. Blue comes first, then green, then red.', change: 'One dot changes its color. BMP has no checksum, so nobody would be warned.' });
  },
  tour: [['BMP signature', 'Two letters', 'The shortest name tag in this museum.'], ['Where the pixels start', 'A signpost', 'The first jump a viewer makes.']],
});
```

**2. Add one line to `index.html`**, next to the other formats:

```html
<script src="src/formats/bmp.js"></script>
```

**3. Open `index.html` and drop a file on it.** To have it included, also add a small sample to `samples/make_samples.py`, its name to `SAMPLES` in `tests/helpers.js` and to `ROOMS` in `src/ui/app.js`, and grow the tour to 5 to 7 stops. The tests then check your explanations and damage your sample in every possible way.

## The cursor `f`

| Call | What it does |
| --- | --- |
| `f.u8 u16le u16be u24be u32le u32be u64le i16le i24le i32le f32le f64be (name, options)` | reads a number, returns it |
| `f.text(n, name, options)` | reads n bytes of text (`encoding: 'latin1'` for old formats) |
| `f.data(n, name, options)` | n bytes that are explained as a whole |
| `f.group(name, options, fill)` | a section with fields inside; `length` keeps mistakes from leaking out |
| `f.repeat(count, size, name, options, i => ({ name, value, is, change }))` | many equal things, described on demand |
| `f.lazy(n, name, options, fill)` | a section that is only read when someone looks |
| `f.peek('u32be', at)`, `f.peekText(n, at)` | look without creating a field |
| `f.pos`, `f.left`, `f.size` | where you are, what is left, how big the file is |

You never check whether enough bytes are left. When they run out, the cursor stops and explains what is missing.

Options: `kind` (one of `signature size setting pointer text data check filler`), `is`, `value`, `change`, and if you need them `problem`, `bits`, `swatch`, `says` and `verify`. Each can be a function of the value. `src/formats/gif.js` is a good file to learn from.

## How to write an explanation

Every field answers three questions: **what is it for** (`is`), **what does it say here** (`value`), **what would happen if it were different** (`change`).

- "Unsigned 32-bit integer" is not an explanation. "How many pixels make up one row" is.
- Name the consequence you would see: "the picture leans to the side", not "decoding errors may occur".
- If there is a story, tell it in one sentence. Why 1980? Why the letters PK?
- Do not guess. If you are not sure a viewer behaves that way, try it: flip the bit and look.
- The tests reject a short list of jargon words. If you hit one, there is a plainer way to say it.

Text from a file is untrusted. The page only ever inserts it as text, never as HTML. Please keep it that way.

## Run the tests

```
node --test "tests/*.test.js"
python -m unittest discover tests
```

Node 22 or newer, Python 3.10 or newer, nothing to install. (A few tests use Pillow, and the page tests use Chrome, Chromium or Edge. Both are skipped when missing. Set `CHROME` to the path of your browser if it is not found.) After changing `make_samples.py`, run `python samples/make_samples.py` and commit the new files.
