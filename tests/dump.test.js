// Author: Minakus
// The command line tool: one clear line when it cannot help, never a stack trace.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), os = require('os'), path = require('path');
const { spawnSync } = require('child_process');

const root = path.join(__dirname, '..'), png = path.join(root, 'samples', 'ridges.png');
const dump = (...args) => { const r = spawnSync(process.execPath, [path.join(root, 'tools', 'dump.js'), ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr.trim() }; };

test('dump: files it cannot explain', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'bytetour '));
  try {
    const make = (name, bytes) => { const p = path.join(folder, name); fs.writeFileSync(p, bytes); return p; };
    for (const flag of [[], ['--json']]) {
      for (const [file, says] of [
        [path.join(folder, 'nope.png'), 'nope.png: no such file'], [folder, `${path.basename(folder)}: this is a folder, not a file`],
        [make('empty.bin', ''), 'empty.bin: the file is empty'], [make('notes.txt', 'just some text'), 'notes.txt: Bytetour has no guide for this kind of file yet'],
        [make('ğ ü.dat', Buffer.from([1, 2, 3])), 'ğ ü.dat: Bytetour has no guide for this kind of file yet'],
      ]) assert.deepEqual(dump(...flag, file), { code: 1, out: '', err: says });
    }
  } finally { fs.rmSync(folder, { recursive: true }); }
});

test('dump: the flag may come first or last', () => {
  const last = dump(png, '--json'), first = dump('--json', png);
  assert.equal(JSON.parse(last.out).format, 'png');
  assert.deepEqual(first, last);
  assert.match(dump(png).out, /Image width: 640 pixels/);
  for (const args of [[], ['--json'], [png, '--jason'], [png, png]]) {
    const r = dump(...args);
    assert.deepEqual([r.code, r.out, r.err], [2, '', 'Usage: node tools/dump.js FILE [--json]']);
  }
});
