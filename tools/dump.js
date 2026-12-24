// Author: Minakus
// Print every explained field of a file. Usage: node tools/dump.js FILE [--json]
const fs = require('fs');
const bt = require('../src/all.js');

function flatten(file, node = file.root, depth = 0, out = []) {
  const { name, start, end, kind, raw, value, problem } = node;
  out.push({ depth, name, start, end, kind, raw: ArrayBuffer.isView(raw) ? undefined : typeof raw === 'bigint' ? String(raw) : raw, value, problem });
  if (node.run) for (let i = 0; i < node.run.count; i++) flatten(file, bt.childAt(node, i), depth + 1, out);
  else for (const child of bt.childrenOf(file, node)) flatten(file, child, depth + 1, out);
  return out;
}

function stop(text, code = 1) { console.error(text); process.exit(code); }

function read(path, name) {
  try { return new Uint8Array(fs.readFileSync(path)); } catch (e) {
    stop(`${name}: ${{ ENOENT: 'no such file', EISDIR: 'this is a folder, not a file' }[e.code] || `cannot be read (${e.code || e.message})`}`);
  }
}

if (require.main === module) {
  const args = process.argv.slice(2), json = args.includes('--json'), [path, ...more] = args.filter(a => a !== '--json');
  if (!path || more.length) stop('Usage: node tools/dump.js FILE [--json]', 2);
  const name = require('path').basename(path), bytes = read(path, name);
  if (!bytes.length) stop(`${name}: the file is empty`);
  const file = bt.open(bytes, name);
  if (!file.format) stop(`${name}: Bytetour has no guide for this kind of file yet`);
  file.checked.then(() => {
    const fields = flatten(file);
    if (json) console.log(JSON.stringify({ format: file.format.id, facts: file.facts, problems: file.problems.map(p => p.text), fields }));
    else for (const x of fields) console.log(`${String(x.start).padStart(8)}  ${'  '.repeat(x.depth)}${x.name}: ${x.value ?? ''}${x.problem ? `  << ${x.problem}` : ''}`);
  });
}
module.exports = { flatten };
