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
