// Author: Minakus
// The engine: a registry of formats, and the cursor each format uses to walk through a file.
// Plain script on purpose, so index.html works when you double-click it. Node loads it with require().
(function () {
  'use strict';

  const formats = [];

  // Every field has one kind. The kind decides its color and is shown in words on the label.
  const KINDS = {
    signature: ['Name tag', 'says what kind of thing this is'],
    size: ['Size', 'says how much of something there is'],
    setting: ['Setting', 'says how to read or use the rest'],
    pointer: ['Signpost', 'says where to look next'],
    text: ['Words', 'text meant for people'],
    data: ['Content', 'the thing the file exists to carry'],
    check: ['Checksum', 'proves the other bytes arrived intact'],
    filler: ['Empty', 'reserved, unused or left over'],
  };

  const NUMBERS = {
    u8: [1, (v, o) => v.getUint8(o)],
    u16le: [2, (v, o) => v.getUint16(o, true)],
    u16be: [2, (v, o) => v.getUint16(o)],
    u24be: [3, (v, o) => v.getUint16(o) * 256 + v.getUint8(o + 2)],
    u32le: [4, (v, o) => v.getUint32(o, true)],
    u32be: [4, (v, o) => v.getUint32(o)],
    u64le: [8, (v, o) => Number(v.getBigUint64(o, true))],
    i16le: [2, (v, o) => v.getInt16(o, true)],
    i24le: [3, (v, o) => v.getUint16(o, true) + v.getInt8(o + 2) * 65536],
    i32le: [4, (v, o) => v.getInt32(o, true)],
    f32le: [4, (v, o) => v.getFloat32(o, true)],
    f64be: [8, (v, o) => v.getFloat64(o)],
  };

  // ---- small helpers that formats share ----

  const FORMAT = new Intl.NumberFormat('en-US'); // one shared formatter: toLocaleString is ten times slower
  const num = n => FORMAT.format(n);
  const plural = (n, one, many = one + 's') => `${num(n)} ${n === 1 ? one : many}`;
  const hex = (n, width = 2) => n.toString(16).toUpperCase().padStart(width, '0');
  const quote = (s, max = 60) => `“${s.length > max ? s.slice(0, max) + '…' : s}”`;
  const size = n => (n < 1024 ? plural(n, 'byte') : n < 1024000 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

  const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
    return n;
  });
  // Pass the previous result back in to continue over several pieces.
  function crc32(bytes, crc = 0) {
    crc = ~crc;
    for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 255];
    return ~crc >>> 0;
  }

  // Decompress with the browser's own zlib and hand each piece to onPiece.
  // Returns false when the data is damaged. Stops early when onPiece returns false.
  async function inflate(bytes, how, onPiece) {
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(how)).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return true;
        if (onPiece(value) === false) { reader.cancel().catch(() => {}); return true; }
      }
    } catch { return false; } // the only way read() fails here is bad compressed data
  }

  // The checksum zlib puts behind compressed data.
  function adler32(bytes, sum = 1) {
    let a = sum & 65535, b = sum >>> 16;
    for (let i = 0; i < bytes.length;) {
      for (const stop = Math.min(i + 3800, bytes.length); i < stop; i++) { a += bytes[i]; b += a; }
      a %= 65521; b %= 65521;
    }
    return b * 65536 + a;
  }

  const decode = (bytes, encoding = 'utf-8') => new TextDecoder(encoding).decode(bytes);

  // ---- the cursor ----

  const CUT = { cut: true }; // thrown when bytes run out; caught by the nearest section that knows its own length
  const OPTIONS = ['kind', 'value', 'is', 'change', 'says', 'problem', 'bits', 'swatch', 'how'];

  function resolve(options, raw) {
    const out = {};
    for (const key of OPTIONS) {
      const v = options[key];
      if (v !== undefined) out[key] = typeof v === 'function' ? v(raw) : v;
    }
    return out;
  }

  function makeCursor(file, parent, start, end) {
    const { bytes, view } = file;
    let group = parent, pos = start, limit = end;

    const add = node => { group.children.push(node); return node; };
    const report = (node, text) => {
      node.problem = node.problem ? `${node.problem} ${text}` : text;
      file.problems.push({ node, text });
    };

    // Move past n bytes, or explain what is missing and stop.
    function take(n, name) {
      if (pos + n <= limit) { pos += n; return; }
      const have = limit - pos, missing = n - have;
      const atEnd = limit === bytes.length;
      const text = atEnd
        ? `The file ends here, ${plural(missing, 'byte')} missing. ${name} should take ${plural(n, 'byte')}, but ${have ? `only ${num(have)} ${have === 1 ? 'is' : 'are'} left` : 'nothing is left'}.`
        : `${name} should take ${plural(n, 'byte')}, but this section stops after ${num(have)}. The section's stated length is probably wrong.`;
      if (atEnd) file.missing = missing;
      if (have) {
        report(add({
          name, start: pos, end: limit, kind: group.kind || 'data',
          says: `This is the start of “${name}”, but the rest of it is not here.`,
          is: `“${name}” was meant to begin here and run for ${plural(n, 'byte')}.`,
          value: `${num(have)} of ${plural(n, 'byte')}`,
          change: 'Nothing you change here brings the rest back. A download that stopped early or a full disk are the usual causes.',
        }), text);
        pos = limit;
      } else {
        let last = group;
        while (last.children && last.children.length) last = last.children[last.children.length - 1];
        report(last, text);
      }
      throw CUT;
    }

    const f = {
      get pos() { return pos; },
      set pos(p) { pos = p; },
      get left() { return limit - pos; },
      size: bytes.length,
      bytes,

      // Look at a number anywhere without creating a field. Gives undefined outside the file.
      peek(type, at = pos) {
        const [n, read] = NUMBERS[type];
        return at >= 0 && at + n <= bytes.length ? read(view, at) : undefined;
      },
      peekText: (n, at = pos) => String.fromCharCode(...bytes.subarray(at, at + n)),

      // The general field: n bytes, any raw value you like. Everything below is built on it.
      field(n, name, raw, options) {
        const from = pos;
        take(n, name);
        if (typeof raw === 'function') raw = raw(bytes.subarray(from, pos));
        const node = add({ name, start: from, end: pos, raw, ...resolve(options, raw) });
        if (node.problem) file.problems.push({ node, text: node.problem });
        if (options.verify) {
          file.checks.push(async () => { const text = await options.verify(raw); if (text) report(node, text); });
        }
        return raw;
      },
      text: (n, name, options) => f.field(n, name, b => decode(b, options.encoding), { value: v => quote(v), kind: 'text', ...options }),
      data: (n, name, options) => f.field(n, name, undefined, { value: size(n), kind: 'data', ...options }),

      // Keep fill() inside the next n bytes: a mistake in there cannot leak past them.
      // Undefined n means no fence. A fence beyond the end of the file cannot hold, but it is reported.
      fence(n, fill, name = 'this part') {
        const outer = limit, stop = pos + n, holds = n !== undefined && stop <= outer;
        if (holds) limit = stop;
        try { fill(); if (!holds && pos < stop) take(stop - pos, `The rest of ${name}`); } catch (e) { if (e !== CUT || !holds) throw e; } finally {
          if (holds) pos = Math.max(pos, limit);
          limit = outer;
        }
      },
      // A named section with fields inside. options.length puts a fence around it.
      group(name, options, fill) {
        const outer = group, node = add({ name, start: pos, end: pos, children: [], ...resolve(options) });
        group = node;
        try { f.fence(options.length, fill, `“${name}”`); } finally { node.end = pos; group = outer; }
      },

      // A section that is only read when someone looks at it. Keeps big files fast.
      lazy(n, name, options, fill) {
        const from = pos;
        pos = Math.min(pos + n, limit);
        return add({ name, start: from, end: pos, fill, ...resolve(options) });
      },

      // Many equal-sized things in a row (sound samples, palette colors). describe(i) runs on demand.
      repeat(count, stride, name, options, describe) {
        const from = pos;
        take(count * stride, name);
        return add({ name, start: from, end: pos, run: { count, stride, describe }, ...resolve(options) });
      },
      problem: text => {
        let last = group;
        while (last.children && last.children.length) last = last.children[last.children.length - 1];
        report(last, text);
      },
      get facts() { return file.facts; },
    };
    for (const type of Object.keys(NUMBERS)) {
      const [n, read] = NUMBERS[type];
      f[type] = (name, options) => {
        const at = pos;
        const v = f.field(n, name, () => read(view, at), { value: num, kind: 'setting', ...options });
        group.children[group.children.length - 1].type = type;
        return v;
      };
    }
    return f;
  }

  // Run a format's code. Running out of bytes is normal; anything else is a bug worth showing.
  function run(file, node, fill) {
    const f = makeCursor(file, node, node.start, node.end);
    try { fill(f); } catch (e) {
      if (e !== CUT) {
        const text = `Bytetour lost its way in this part (${e.message}). The bytes are shown, but not all of them are explained.`;
        node.problem = text; node.bug = e;
        file.problems.push({ node, text });
      }
    }
    tidy(node);
  }

  // Children sorted by position; anything overlapping (only in damaged files) is dropped.
  function tidy(node) {
    if (!node.children) return;
    let end = node.start;
    node.children = node.children.sort((a, b) => a.start - b.start || a.end - b.end)
      .filter(c => c.start >= end && c.end <= node.end && c.end > c.start && ((end = c.end), true));
    node.children.forEach(c => { c.parent = node; tidy(c); });
  }

  // ---- looking things up ----

  // Returns at once. Slow checks (unpacking, checksums of unpacked data) finish with file.checked.
  function open(bytes, name = '') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const file = { bytes, view, name, problems: [], checks: [], facts: {}, missing: 0 };
    const root = { name: name || 'File', start: 0, end: bytes.length, children: [] };
    const probe = makeCursor(file, root, 0, bytes.length);
    file.root = root;
    file.format = formats.find(x => x.match(probe));
    if (file.format) run(file, root, file.format.parse);
    file.checked = (async () => { for (const check of file.checks) await check(); return file; })();
    return file;
  }

  function childrenOf(file, node) {
    if (node.fill) {
      const { fill } = node;
      node.fill = undefined; node.children = [];
      const known = file.problems.length;
      run(file, node, fill);
      file.problems.length = known; // found while browsing: shown on the label, not in the summary
    }
    return node.children || [];
  }

  function childAt(node, i) {
    const start = node.start + i * node.run.stride;
    const problem = i === node.run.count - 1 ? node.problem : undefined; // “the file ends here” belongs to the last one
    return { kind: node.kind, problem, ...node.run.describe(i), start, end: start + node.run.stride, parent: node, index: i };
  }

  // The most specific node that covers this byte.
  function locate(file, offset) {
    let node = file.root;
    for (;;) {
      if (node.run) return childAt(node, Math.floor((offset - node.start) / node.run.stride));
      const list = childrenOf(file, node);
      let lo = 0, hi = list.length - 1, hit;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (offset < list[mid].start) hi = mid - 1;
        else if (offset >= list[mid].end) lo = mid + 1;
        else { hit = list[mid]; break; }
      }
      if (!hit) return node;
      node = hit;
    }
  }

  // First node with this name, top to bottom. Used by tours.
  // “A > B” looks for B inside A, and a * at the end matches anything. Gives up after 20,000 nodes.
  function find(file, path, from = file.root) {
    let budget = 20000;
    const search = (node, test) => {
      if (test(node.name)) return node;
      for (const child of childrenOf(file, node)) {
        const hit = budget-- > 0 && search(child, test);
        if (hit) return hit;
      }
    };
    return path.split(' > ').reduce((node, name) =>
      node && search(node, name.endsWith('*') ? s => s.startsWith(name.slice(0, -1)) : s => s === name), from);
  }

  // “Image width” becomes “the image width”, “Color 2” becomes “color 2”, “PNG signature” keeps its capitals.
  const the = name => (/^\w+ [\d,]+$|^What /.test(name) ? '' : 'the ') + (/^.[a-z]/.test(name) ? name[0].toLowerCase() + name.slice(1) : name);

  // The one-sentence answer shown in large type.
  function sentence(node) {
    if (node.says) return node.says;
    const n = node.end - node.start, own = /data|filler/.test(node.kind) && (node.value === size(n) || node.value === plural(n, 'byte'));
    const what = own ? the(node.name) : `${the(node.name)}: ${node.value}`; // do not say the size twice
    const start = n === 1 ? 'This byte' : `These ${num(n)} bytes`, verb = /^Where /.test(node.name) ? (n === 1 ? 'says' : 'say') : n === 1 ? 'is' : 'are';
    return `${start} ${verb} ${verb.startsWith('say') ? what.slice(4) : what}${/[.!?…]”$/.test(what) ? '' : '.'}`;
  }

  // "2 × 256 + 128": how several bytes make one number. Undefined for anything but plain whole numbers.
  function sum(file, node) {
    const m = /^([ui])(\d+)(le|be)$/.exec(node.type || '');
    if (!m) return;
    const list = Array.from(file.bytes.subarray(node.start, node.end));
    const terms = list.map((byte, i) => {
      const weight = 256 ** (m[3] === 'le' ? i : list.length - 1 - i);
      return { byte, weight, offset: node.start + i };
    });
    return { terms, little: m[3] === 'le', wraps: m[1] === 'i' && node.raw < 0 ? 256 ** list.length : 0, total: node.raw };
  }

  globalThis.bytetour = {
    format: x => formats.push(x), formats, KINDS,
    open, locate, find, childrenOf, childAt, sentence, sum,
    num, plural, hex, quote, size, crc32, adler32, inflate, decode,
  };
})();
