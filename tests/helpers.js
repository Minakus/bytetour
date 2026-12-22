// Author: Minakus
const fs = require('fs'), path = require('path');
const bt = require('../src/all.js');
const { flatten } = require('../tools/dump.js');

const SAMPLES = { png: 'ridges.png', gif: 'bounce.gif', zip: 'recipes.zip', wav: 'four-notes.wav', sqlite: 'birds.db', damaged: 'damaged.png' };
const read = id => new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'samples', SAMPLES[id])));
const open = async bytes => bt.open(bytes).checked;
// Every field of a file, and a way to get one by name.
async function look(bytes) {
  const file = await open(bytes), fields = flatten(file);
  const get = (name, nth = 0) => { const f = fields.filter(x => x.name === name)[nth]; if (!f) throw new Error(`no field “${name}”`); return f; };
  return { file, fields, get, problems: file.problems.map(p => p.text) };
}
const flip = (bytes, offset, mask = 1) => { const b = bytes.slice(); b[offset] ^= mask; return b; };
module.exports = { bt, SAMPLES, read, open, look, flip, flatten };
