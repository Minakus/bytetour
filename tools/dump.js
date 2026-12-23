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

if (require.main === module) {
  const [path, flag] = process.argv.slice(2);
  if (!path) { console.error('Usage: node tools/dump.js FILE [--json]'); process.exit(2); }
  const file = bt.open(new Uint8Array(fs.readFileSync(path)), path.split(/[\\/]/).pop());
  file.checked.then(() => {
    const fields = flatten(file);
    if (flag === '--json') console.log(JSON.stringify({ format: file.format && file.format.id, facts: file.facts, problems: file.problems.map(p => p.text), fields }));
    else for (const x of fields) console.log(`${String(x.start).padStart(8)}  ${'  '.repeat(x.depth)}${x.name}: ${x.value ?? ''}${x.problem ? `  << ${x.problem}` : ''}`);
  });
}
module.exports = { flatten };
