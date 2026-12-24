// Author: Minakus
// The wall label: everything Bytetour says about the byte you point at.
(function () {
  'use strict';
  const { KINDS, sentence, sum, num, plural, hex } = bytetour;

  // Small DOM builder. Text always goes in as text, never as HTML: file contents are untrusted.
  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === false) continue;
      if (k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v);
    }
    el.append(...children.flat().filter(c => c !== undefined && c !== false && c !== ''));
    return el;
  }

  const CONTROL = { 0: 'the zero byte', 9: 'a tab', 10: 'a new line', 13: 'a carriage return', 32: 'a space', 127: 'the delete character' };
  const letter = b => (CONTROL[b] || (b > 32 && b < 127 ? `the character ${String.fromCharCode(b)}` : 'no plain character'));

  // What we can say about a file no format claims.
  const KNOWN = [['FFD8FF', 'a JPEG picture'], ['25504446', 'a PDF document'], ['494433', 'an MP3 song'], ['7F454C46', 'a Linux program'], ['4D5A', 'a Windows program'], ['1F8B', 'a gzip archive'], ['377ABCAF', 'a 7-Zip archive'], ['52617221', 'a RAR archive'], ['4F676753', 'an Ogg sound'], ['664C6143', 'a FLAC sound'], ['424D', 'a BMP picture'], ['00010000', 'a TrueType font'], ['52494646', 'a RIFF file, perhaps a WebP picture or an AVI video'], ['CAFEBABE', 'a Java class or a Mac program'], ['0061736D', 'a WebAssembly program']];
  function guess(bytes) {
    const start = Array.from(bytes.subarray(0, 8), b => hex(b)).join('');
    const hit = KNOWN.find(([magic]) => start.startsWith(magic));
    if (hit) return `It looks like ${hit[1]}`;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, 512), { stream: bytes.length > 512 }); // the cut may split a letter
      if (!/[\x00-\x08\x0e-\x1a\x1c-\x1f\x7f-\x9f]/.test(text)) return 'It looks like plain text';
    } catch { /* not UTF-8 */ }
    return 'Its first bytes do not match a format Bytetour knows';
  }

  function strangers(file, offset) {
    const byte = file.bytes[offset];
    return {
      name: 'Unknown', start: offset, end: offset + 1, kind: 'filler',
      says: `This byte is ${byte}, ${letter(byte)}.`,
      is: `${guess(file.bytes)}. Bytetour has no guide for it yet, so it can show you the bytes but not what they mean. Adding a format takes one small file: see CONTRIBUTING.md.`,
    };
  }

  function sumRow(file, node, offset) {
    const s = !node.bits && node.kind !== 'check' && sum(file, node); // the total means nothing for packed switches and fingerprints
    if (!s) return [];
    const parts = s.terms.map(t => h('li', { className: t.offset === offset ? 'here' : '' },
      h('b', {}, num(t.byte)), t.weight > 1 ? h('span', {}, `× ${num(t.weight)}`) : h('span', {}, '× 1')));
    if (s.wraps) parts.push(h('li', {}, h('b', {}, `− ${num(s.wraps)}`), h('span', {}, 'below zero')));
    return [h('h3', {}, 'How the bytes add up'), h('ul', { className: 'sum' }, parts, h('li', { className: 'total' }, h('b', {}, `= ${num(s.total)}`))),
      h('p', { className: 'fine' }, s.little ? 'The small part comes first here. Each byte to the right is worth 256 times more.' : 'Like ordinary numbers, the big part comes first. Each byte to the left is worth 256 times more.',
        s.wraps ? ' The top bit is on, which marks a negative number: the full range is taken away.' : '')];
  }

  const packed = node => (node.bits ? [h('h3', {}, 'Packed inside'), h('dl', { className: 'bits' }, node.bits.flatMap(b => [h('dt', {}, h('code', {}, b.bits), ' ', b.name), h('dd', {}, b.means)]))] : []);

  function byteRow(file, offset, onFlip) {
    const byte = file.bytes[offset];
    const switches = [7, 6, 5, 4, 3, 2, 1, 0].map(bit => {
      const on = (byte >> bit) & 1;
      return h('button', { type: 'button', className: on ? 'bit on' : 'bit', 'aria-pressed': on ? 'true' : 'false', 'aria-label': `Bit worth ${2 ** bit}, now ${on}. Flip it.`, title: `Worth ${2 ** bit}. Click to flip.`, onclick: () => onFlip(offset, bit) }, String(on));
    });
    return [h('h3', {}, 'This one byte'), h('p', {}, `Byte ${num(offset)} is ${byte}, written ${hex(byte)} in the grid. As text it is ${letter(byte)}.`),
      h('div', { className: 'switches', role: 'group', 'aria-label': 'The eight bits of this byte' }, switches),
      h('p', { className: 'fine' }, 'Click a switch to break something and see what happens. Your file on disk is not touched.')];
  }

  function trail(node) {
    const names = [];
    for (let p = node.parent; p && p.parent; p = p.parent) names.push(p.name);
    return names.join(', in ');
  }

  function render(box, file, node, offset, { held, onFlip }) {
    if (!file.format) node = strangers(file, offset);
    const known = KINDS[node.kind] || KINDS.data, inside = trail(node), n = node.end - node.start;
    box.replaceChildren(
      ...(file.format ? [h('p', { className: `kind k-${node.kind || 'data'}` }, h('b', {}, known[0]), `, ${known[1]}`)] : []),
      h('h2', { className: 'says', id: 'says' }, sentence(node)),
      ...(node.swatch ? [h('div', { className: 'swatch', style: `background:${node.swatch}` })] : []),
      ...(node.problem ? [h('p', { className: 'problem' }, node.problem)] : []),
      h('p', {}, node.is || ''),
      ...(node.change ? [h('h3', {}, 'If it changed'), h('p', {}, node.change)] : []),
      ...(offset < file.bytes.length ? [...sumRow(file, node, offset), ...packed(node), ...byteRow(file, offset, onFlip)] : []),
      h('p', { className: 'fine place' }, n > 0 ? `${n === 1 ? `Byte ${num(node.start)}` : `Bytes ${num(node.start)} to ${num(node.end - 1)}`}${inside ? `, in ${inside}` : ''}.` : '', held ? ' Held in place. Esc lets go.' : ''),
    );
  }

  const ghost = file => ({
    name: 'Missing', start: file.bytes.length, end: file.bytes.length, kind: 'filler',
    says: `The file ends here, ${plural(file.missing, 'byte')} missing.`,
    is: 'Something announced more bytes than the file has. These empty places show where they should be. Most often a download stopped early, or a disk was full.',
    change: 'Only a fresh copy brings them back.',
  });

  bytetour.ui = { h, label: render, ghost, guess };
})();
