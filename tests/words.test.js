// Author: Minakus
// The explanations are the product, so they are tested too.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), path = require('path');
const { bt, SAMPLES, read, look, flip } = require('./helpers.js');

const JARGON = /\b(unsigned|signed int|uint\d*|int\d+|endian|struct|enum|bitmask|bitfield|offset|payload|header field|magic number)\b/i;

for (const id of Object.keys(SAMPLES).filter(x => x !== 'damaged')) {
  test(`${id}: every field says what it is, what it says and what would happen`, async () => {
    const { file } = await look(read(id));
    let covered = 0;
    for (let o = 0; o < file.bytes.length; o++) {
      const n = bt.locate(file, o), where = `${n.name} at byte ${o}`;
      if (n.end > n.start && !n.children) covered++;
      assert.ok(n.value !== undefined && n.value !== '', `${where}: no value`);
      assert.ok(n.is && n.is.length >= 25, `${where}: “is” is missing or too short`);
      assert.ok(n.change && n.change.length >= 8, `${where}: “change” is missing`);
      assert.ok(bt.KINDS[n.kind], `${where}: unknown kind ${n.kind}`);
      for (const text of [n.name, String(n.value), n.is, n.change]) {
        if (n.kind !== 'text') assert.doesNotMatch(text, JARGON, where);
        assert.doesNotMatch(text, /undefined|NaN|\[object/, where);
      }
      if (!n.children) o = n.end - 1;
    }
    assert.ok(covered > 0);
  });

  test(`${id}: the tour has 5 to 7 stops and all of them exist`, async () => {
    const { file } = await look(read(id));
    assert.ok(file.format.tour.length >= 5 && file.format.tour.length <= 7);
    for (const [at, title, text] of file.format.tour) {
      assert.ok(bt.find(file, at), `no field “${at}”`);
      assert.ok(title && text);
    }
  });
}

test('a label never keeps an old claim when its bytes have changed', () => {
  for (const id of Object.keys(SAMPLES)) {
    const whole = read(id), before = bt.open(whole);
    for (let o = 0; o < Math.min(whole.length, 3072); o++) {
      const was = bt.locate(before, o);
      // Long content is shortened or described by its size alone, and packed switches are listed one by one below the sentence.
      if (was.kind === 'data' || was.end - was.start > 20 || was.bits || /^(Version needed|Text hint|Permissions|What was deleted)$/.test(was.name)) continue;
      for (let bit = 0; bit < 8; bit++) {
        const file = bt.open(flip(whole, o, 1 << bit));
        const now = file.format && bt.locate(file, o);
        if (now && now.start === was.start && now.end === was.end && now.name === was.name) assert.notEqual(bt.sentence(now), bt.sentence(was), `${id}: byte ${o}, bit ${bit}`);
      }
    }
  }
});

test('guesses about unknown files are careful', () => {
  require('../src/ui/label.js');
  const guess = (...bytes) => bt.ui.guess(new Uint8Array(bytes.flat())), text = s => [...new TextEncoder().encode(s)];
  for (const s of ['hello', 'Çağrı\r\n\tعربي 🎈', 'é'.repeat(500), `x${'é'.repeat(500)}`]) assert.equal(guess(text(s)), 'It looks like plain text', s);
  for (const bytes of [[0x89], [0xc3], [0x41, 0x89], [0x41, 0x0b, 0x01], [0x41, 0x7f], [0xc2, 0x85], [0], [0x68, 0, 0x69, 0]]) assert.match(guess(bytes), /do not match/, `${bytes}`);
  assert.equal(guess([0xff, 0xd8, 0xff, 0xe0]), 'It looks like a JPEG picture');
});

test('the page loads every format, and the built-in samples match the files', () => {
  const root = path.join(__dirname, '..'), page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  for (const f of fs.readdirSync(path.join(root, 'src', 'formats'))) assert.ok(page.includes(`src/formats/${f}`), `${f} has no script tag in index.html`);
  require('../samples/samples.js');
  for (const [id, name] of Object.entries(SAMPLES)) {
    assert.equal(bt.samples[id].name, name);
    assert.deepEqual(new Uint8Array(Buffer.from(bt.samples[id].base64, 'base64')), read(id));
  }
});

test('the example in CONTRIBUTING.md works', async () => {
  const guide = fs.readFileSync(path.join(__dirname, '..', 'CONTRIBUTING.md'), 'utf8');
  const code = /```js\r?\n([\s\S]*?)```/.exec(guide)[1];
  assert.ok(code.trim().split('\n').length <= 32);
  new Function('bytetour', code)(bt);
  const bmp = new Uint8Array(58), v = new DataView(bmp.buffer); // one red pixel
  bmp.set([0x42, 0x4d]); v.setUint32(2, 58, true); v.setUint32(10, 54, true); v.setUint32(14, 40, true);
  v.setInt32(18, 1, true); v.setInt32(22, 1, true); v.setUint16(26, 1, true); v.setUint16(28, 24, true); bmp[56] = 255;
  const { file, get, problems } = await look(bmp);
  assert.equal(file.format.id, 'bmp');
  assert.deepEqual(problems, []);
  assert.equal(get('Pixels').start, 54);
  assert.match((await look(bmp.subarray(0, 30))).problems.join(), /58 bytes, but the file has 30.*The file ends here/);
});
