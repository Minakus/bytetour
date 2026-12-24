// Author: Minakus
// Known files, known values.
const test = require('node:test'), assert = require('node:assert/strict');
const { bt, read, look, flip } = require('./helpers.js');

const expect = (get, values) => { for (const [name, raw] of Object.entries(values)) assert.equal(get(name).raw, raw, name); };

test('crc32 and number helpers', () => {
  assert.equal(bt.crc32(new TextEncoder().encode('123456789')), 0xcbf43926); // the standard check value
  assert.equal(bt.crc32(new TextEncoder().encode('6789'), bt.crc32(new TextEncoder().encode('12345'))), 0xcbf43926);
  assert.equal(bt.size(1), '1 byte');
});

test('PNG', async () => {
  const { file, get, problems } = await look(read('png'));
  expect(get, { 'Image width': 640, 'Image height': 400, 'Bit depth': 8, 'Color type': 2, 'Checksum of IHDR': 0xb1914672, 'Year': 2026, 'Note title': 'Comment' });
  assert.equal(bt.sentence(bt.locate(file, 18)), 'These 4 bytes are the image width: 640 pixels.');
  assert.deepEqual(problems, []);
});

test('PNG: a wrong checksum is found, named and explained', async () => {
  const { problems, get } = await look(flip(read('png'), 19));
  assert.match(problems[0], /^This checksum is wrong\. The file says B1914672, but the bytes of this chunk add up to/);
  assert.match(get('Checksum of IHDR').problem, /checksum is wrong/);
  assert.equal(get('Image width').raw, 641);
});

test('PNG: every bit of the signature is checked, and the label shows what is really there', async () => {
  for (let o = 0; o < 8; o++) for (let bit = 0; bit < 8; bit++) {
    const { file, problems } = await look(flip(read('png'), o, 1 << bit)), where = `byte ${o}, bit ${bit}`;
    if (o >= 1 && o <= 3) { assert.equal(file.format, undefined, where); continue; }
    assert.match(problems.join(' '), /^This should be [\d and]+, but it is [\d and]+\. PNG readers check/, where);
    assert.match(bt.locate(file, o).value, /, which is wrong$/, where);
  }
  const { file, problems } = await look(flip(read('png'), 0, 0x80)); // a connection that throws away the top bit
  assert.equal(bt.sentence(bt.locate(file, 0)), 'This byte is the not-text marker: 9, which is wrong.');
  assert.equal(problems.length, 1);
});

test('PNG: sizes are readable and in good English', async () => {
  const header = (w, h) => {
    const b = read('png').slice(), v = new DataView(b.buffer);
    v.setUint32(16, w); v.setUint32(20, h); v.setUint32(29, bt.crc32(b.subarray(12, 29)));
    return look(b);
  };
  assert.equal((await header(1, 1)).file.facts.summary, 'A picture 1 pixel wide and 1 high, in red, green and blue.');
  assert.match((await header(2 ** 31 - 1, 2 ** 31 - 1)).problems.join(), /the header promised 12\.0 EB\.$/);
  assert.deepEqual([0, 1, 1023, 1024, 1023999, 1024000, 5e9, 3e12, 2 ** 50, 2 ** 63].map(bt.size),
    ['0 bytes', '1 byte', '1,023 bytes', '1.0 KB', '1000.0 KB', '1.0 MB', '4.7 GB', '2.7 TB', '1.0 PB', '8.0 EB']);
});

test('PNG: damaged pixels are noticed even when the chunk checksum is repaired', async () => {
  const bytes = flip(read('png'), 1000, 0xff), length = 1808, start = 144;
  new DataView(bytes.buffer).setUint32(start + 8 + length, bt.crc32(bytes.subarray(start + 4, start + 8 + length)));
  const { problems } = await look(bytes);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /Unpacking fails/);
});

test('GIF', async () => {
  const { file, fields, get, problems } = await look(read('gif'));
  expect(get, { 'Canvas width': 120, 'Canvas height': 80, 'Loop count': 0, 'Frame time': 7, 'Comment text': 'Twelve frames, six colors, one ball.' });
  assert.equal(fields.filter(f => /^Frame \d+$/.test(f.name)).length, 12);
  assert.equal(bt.locate(file, 20).swatch, 'rgb(250,188,74)');
  assert.deepEqual(problems, []);
});

// A copy of the sample GIF with another comment, cut into pieces of 255 bytes as every program does.
function commented(bytes) {
  const gif = read('gif'), at = 57, chain = [];
  assert.equal(gif[at], 0xfe);
  for (let i = 0; i < bytes.length; i += 255) { const part = bytes.slice(i, i + 255); chain.push(part.length, ...part); }
  return new Uint8Array([...gif.slice(0, at + 1), ...chain, ...gif.slice(at + 2 + gif[at + 1])]);
}

test('GIF: comments in any alphabet', async () => {
  const utf8 = s => Array.from(new TextEncoder().encode(s)), said = r => r.fields.filter(f => f.name === 'Comment text').map(f => f.raw).join('');
  for (const text of ['plain words', 'تعليق 🎈 comment', 'שלום', 'Çağrı, ışık, gölge', '日本語', '🎈'.repeat(200), `x${'é'.repeat(400)}`]) {
    const r = await look(commented(utf8(text)));
    assert.equal(said(r), text);
    assert.deepEqual(r.problems, []);
  }
  assert.equal(said(await look(commented([0x63, 0x61, 0x66, 0xe9]))), 'café'); // Latin-1, from an older program
  const hurt = utf8('تعليق طويل'); hurt[2] ^= 0x40; // one wrong bit must not turn all the other letters into symbols
  assert.match(said(await look(commented(hurt))), /^ت.+ليق طويل$/);
});

test('GIF: a still picture is not called an animation', async () => {
  const gif = read('gif'), { get, file } = await look(gif), still = async from => (await look(new Uint8Array([...gif.slice(0, from), 0x3b]))).file.facts.summary;
  assert.equal(file.facts.summary, 'An animation 120 pixels wide and 80 high, with 12 frames.');
  assert.equal(await still(get('Frame timing', 1).start), 'A still picture 120 pixels wide and 80 high.');
  assert.equal(await still(get('Frame timing').start), 'An empty canvas 120 pixels wide and 80 high, without a single frame.');
  assert.doesNotMatch(file.format.name, /animation/);
});

test('ZIP', async () => {
  const { file, get, problems } = await look(read('zip'));
  expect(get, { 'Method': 0, 'Total number of entries': 3, 'File name': 'hello.txt', 'ZIP comment': 'A small archive to look into.' });
  assert.equal(get('Date').value, '2026-03-20');
  assert.equal(get('Time').value, '18:42:06');
  assert.equal(file.facts.list[2].name, 'recipes/crème brûlée.txt');
  assert.deepEqual(problems, []);
});

test('ZIP: changed contents and disagreeing copies are reported', async () => {
  assert.match((await look(flip(read('zip'), 45))).problems[0], /The checksum does not match/);
  assert.match((await look(flip(read('zip'), 14))).problems[0], /The two copies disagree/);
});

test('ZIP: a wrong directory size is reported', async () => {
  for (let bit = 0; bit < 32; bit++) assert.match((await look(flip(read('zip'), 577 + (bit >> 3), 1 << (bit & 7)))).problems.join(), /The directory is 194 bytes long/, `bit ${bit}`);
});

test('WAV', async () => {
  const { file, get, problems } = await look(read('wav'));
  expect(get, { 'Number of channels': 1, 'Sample rate': 11025, 'Number of bytes per second': 22050, 'Number of bits per sample': 16, 'Sample 0': 0, 'Sample 1': 54 });
  assert.equal(file.facts.wave.count, 13230);
  assert.deepEqual(problems, []);
});

test('WAV: 8-bit, 24-bit and decimal samples', async () => {
  const make = (coding, bits, sound) => {
    const b = new Uint8Array(44 + sound.length), v = new DataView(b.buffer), put = (s, at) => b.set(new TextEncoder().encode(s), at);
    put('RIFF', 0); v.setUint32(4, b.length - 8, true); put('WAVEfmt ', 8); v.setUint32(16, 16, true); v.setUint16(20, coding, true); v.setUint16(22, 1, true);
    v.setUint32(24, 8000, true); v.setUint32(28, 8000 * Math.ceil(bits / 8), true); v.setUint16(32, Math.ceil(bits / 8), true); v.setUint16(34, bits, true); put('data', 36); v.setUint32(40, sound.length, true); b.set(sound, 44);
    return b;
  };
  assert.match((await look(make(1, 8, [128, 0]))).get('Sample 1').value, /pulled in 100%/);
  assert.equal((await look(make(1, 24, [0, 0, 0xc0]))).get('Sample 0').raw, -4194304);
  assert.deepEqual((await look(make(1, 12, [0, 0]))).problems, []); // 12 bits live in 2 bytes, that is not a contradiction
  assert.match((await look(make(3, 32, [0, 0, 0, 0x3f]))).get('Sample 0').value, /pushed out 50%/);
});

test('WAV: a file no player can play is not called healthy', async () => {
  assert.match((await look(flip(read('wav'), 20))).problems.join(), /0 means “unknown”/);
  assert.match((await look(flip(read('wav'), 12))).problems.join(), /no part named “fmt ”/);
  assert.match((await look(flip(read('wav'), 98))).problems.join(), /no part named “data”/);
});

test('SQLite: numbers that make SQLite refuse the file are reported', async () => {
  const cases = { 15: /ends with a zero/, 19: /above 2/, 21: /has to be 64/, 22: /has to be 32/, 23: /has to be 32/, 32: /only 3 pages/, 36: /16,777,216 free pages, but/, 47: /unsupported file format/, 851: /not a command SQLite would have written/ };
  for (const [o, text] of Object.entries(cases)) {
    const { file, problems } = await look(flip(read('sqlite'), Number(o), o === '19' ? 2 : 1));
    assert.match([...problems, bt.locate(file, Number(o)).problem].join(), text, `byte ${o}`);
    assert.ok(problems.length < 2, `byte ${o}: one flipped bit, one problem`);
  }
  assert.equal((await look(flip(read('sqlite'), 17))).problems.length, 1); // without a page size, nothing can be said about pages
});

test('SQLite: only the last byte of the structure format counts', async () => {
  for (let o = 44; o < 48; o++) for (let bit = 0; bit < 8; bit++) {
    const refused = o === 47 && bit !== 2; // the sample says 4, and without bit 2 that is 0
    assert.equal((await look(flip(read('sqlite'), o, 1 << bit))).problems.length, refused ? 1 : 0, `byte ${o}, bit ${bit}`);
  }
});

test('SQLite: raw bytes and numbers in the list of tables', async () => {
  const birds = [{ name: 'birds', rows: 5 }], below = Array(9).fill(255); // nine such bytes are the number -1
  const cases = [[826, [96], birds], [902, [94], birds], // raw bytes: SQLite opens both
    [901, [1], birds], [902, [223], birds], [900, [6], [{ name: 'birds', note: 'cannot be counted' }]], // a number, a type that is too long, a huge page number
    [918, [0], [{ name: 'birds', note: 'cannot be counted' }]], // no first page, but still an ordinary table
    [893, below, []], [897, below, []]]; // a row and a value with sizes below zero
  for (const [o, bytes, list] of cases) {
    const hurt = read('sqlite').slice(); hurt.set(bytes, o);
    const { file, problems } = await look(hurt), where = `byte ${o}: ${bytes}`;
    assert.doesNotMatch(problems.join(), /lost its way/, where);
    assert.deepEqual(file.facts.list, list, where);
  }
});

test('SQLite', async () => {
  const { file, fields, get, problems } = await look(read('sqlite'));
  expect(get, { 'Page size': 1024, 'Number of pages': 3, 'Text encoding': 1, 'Number of free pages': 0 });
  const names = fields.filter(f => f.name === 'Value of column “name”' || f.name === 'Value of name').map(f => f.raw);
  for (const bird of ['Kingfisher', 'White stork', 'Wren', 'Golden eagle', 'Hoopoe']) assert.ok(names.includes(bird), bird);
  assert.match(get('What was deleted').value, /Secret owl.*nobody should know/);
  assert.deepEqual(file.facts.list, [{ name: 'birds', rows: 5 }]);
  assert.deepEqual(problems, []);
});

test('how the bytes add up', async () => {
  const { file } = await look(read('wav'));
  const s = bt.sum(file, bt.locate(file, 24));
  assert.deepEqual(s.terms.map(t => [t.byte, t.weight]), [[0x11, 1], [0x2b, 256], [0, 65536], [0, 16777216]]);
  for (let o = 106; o < 3000; o += 2) {
    const n = bt.sum(file, bt.locate(file, o));
    assert.equal(n.terms.reduce((a, t) => a + t.byte * t.weight, 0) - n.wraps, n.total);
  }
});

test('the small unpacker agrees with zlib', () => {
  const zlib = require('node:zlib');
  let seed = 5;
  const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const texts = [Buffer.alloc(0), Buffer.from('a'), Buffer.alloc(300000), Buffer.from('to be or not to be, '.repeat(20000)),
    Buffer.from(Array.from({ length: 200000 }, () => random(256))), Buffer.from(Array.from({ length: 400000 }, (_, i) => (i % 70000 < 35000 ? random(7) * random(9) : i >> 9) & 255))];
  for (const text of texts) {
    for (const options of [{ level: 0 }, { level: 1 }, { level: 9 }, { strategy: zlib.constants.Z_FIXED }, { strategy: zlib.constants.Z_HUFFMAN_ONLY }]) {
      const packed = zlib.deflateRawSync(text, options);
      for (const spare of [0, 1, 5]) {
        const r = bt.inflateSlowly(Buffer.concat([packed, Buffer.alloc(spare)]), bt.crc32, 0, Infinity);
        assert.deepEqual(r, { whole: true, got: text.length, sum: bt.crc32(text), used: packed.length });
      }
      if (packed.length > 1) assert.equal(bt.inflateSlowly(packed.subarray(0, packed.length - 1), bt.crc32, 0, Infinity).whole, false);
    }
  }
  const packed = zlib.deflateRawSync(texts[3]); // damage must end in an answer, never in a crash
  for (let i = 0; i < packed.length; i++) for (const mask of [1, 16, 255]) bt.inflateSlowly(flip(new Uint8Array(packed), i, mask), bt.crc32, 0, 1e6);
});
