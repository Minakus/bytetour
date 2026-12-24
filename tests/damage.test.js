// Author: Minakus
// Cut and broken files must be explained, never crash, and never produce a field outside its section.
const test = require('node:test'), assert = require('node:assert/strict');
const { bt, SAMPLES, read, look, flip, flatten } = require('./helpers.js');

function sound(file, what) {
  const walk = node => {
    assert.ok(!node.bug, `${what}: ${node.bug && node.bug.stack}`);
    let end = node.start;
    for (const c of bt.childrenOf(file, node)) {
      assert.ok(c.start >= end && c.end <= node.end && c.end > c.start, `${what}: “${c.name}” is out of place`);
      end = c.end; walk(c);
    }
    if (node.run) { assert.ok(node.start + node.run.count * node.run.stride <= node.end, what); bt.childAt(node, node.run.count - 1); }
  };
  walk(file.root);
}

for (const id of Object.keys(SAMPLES)) {
  test(`${id}: cut off anywhere`, () => {
    const whole = read(id), step = whole.length > 5000 ? 37 : 3;
    for (let n = 0; n < whole.length; n += n < 200 ? 1 : step) {
      const file = bt.open(whole.subarray(0, n));
      sound(file, `${id} cut to ${n}`);
      if (file.format) assert.ok(file.problems.length, `${id} cut to ${n} bytes: nobody noticed`);
    }
  });

  test(`${id}: any byte damaged`, () => {
    const whole = read(id);
    let seed = 7;
    const random = n => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let i = 0; i < 1200; i++) {
      const o = i < 400 ? i % whole.length : random(whole.length), mask = 1 + random(255);
      sound(bt.open(flip(whole, o, mask)), `${id} with byte ${o} xor ${mask}`);
    }
  });
}

test('sqlite: every bit of the list of tables', () => {
  const whole = read('sqlite');
  for (let o = 800; o < 1024; o++) for (let bit = 0; bit < 8; bit++) sound(bt.open(flip(whole, o, 1 << bit)), `byte ${o}, bit ${bit}`);
});

test('the missing part is counted', async () => {
  const cut = async (id, n) => { const b = read(id); return (await look(b.subarray(0, b.length - n))).problems.join(' '); };
  assert.match(await cut('png', 12 + 16), /The file ends here, 16 bytes missing|The file ends here/);
  assert.match(await cut('wav', 1000), /The file ends here, 1,000 bytes missing/);
  assert.match(await cut('sqlite', 24), /24 bytes missing/);
  assert.match(await cut('zip', 5), /The file ends here, 5 bytes missing/);
  assert.match((await look(read('png').subarray(0, 18))).problems[0], /^The file ends here, 2 bytes missing\. Image width should take 4 bytes, but only 2 are left\.$/);
});

test('empty and unknown files open without a format', async () => {
  for (const bytes of [new Uint8Array(0), new Uint8Array([1]), new TextEncoder().encode('just some text')]) {
    const file = bt.open(bytes);
    assert.equal(file.format, undefined);
    assert.deepEqual(file.problems, []);
  }
});

test('20 MB opens quickly and stays lazy', () => {
  const small = read('wav'), big = new Uint8Array(20 * 1048576);
  big.set(small.subarray(0, 106));
  const v = new DataView(big.buffer);
  v.setUint32(4, big.length - 8, true); v.setUint32(102, big.length - 106, true);
  const from = performance.now(), file = bt.open(big);
  for (let o = 0; o < big.length; o += 1021) bt.locate(file, o);
  assert.ok(performance.now() - from < 2000);
  assert.ok(flatten({ ...file, root: { ...file.root, children: file.root.children.slice(0, 4) } }).length < 100);
});
