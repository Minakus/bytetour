// Author: Minakus
// Unpacks “deflate” data (RFC 1951) and keeps a running checksum of the result.
// The browser's own unpacker does the work. When it reports an error, it does not say how far it got, and it also
// refuses data that is fine but followed by spare bytes. Then the small unpacker below finds out what is true.
(function () {
  'use strict';
  const BROKEN = {};
  const LENGTH = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const DISTANCE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const lengthExtra = i => (i < 8 || i === 28 ? 0 : (i >> 2) - 1), distanceExtra = i => (i < 4 ? 0 : (i >> 1) - 1);
  const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  // Lookup table: the next bits of the stream lead to symbol * 16 + code length. 0 means no such code.
  function table(lengths) {
    const most = Math.max(1, ...lengths), next = new Array(17).fill(0), out = new Uint16Array(1 << most);
    let room = 1 << most, code = 0;
    for (const n of lengths) if (n) { next[n + 1]++; room -= 1 << (most - n); }
    if (room < 0) throw BROKEN;
    for (let n = 1; n <= most; n++) next[n] = code = (code + next[n]) << 1;
    lengths.forEach((n, symbol) => {
      if (!n) return;
      let bits = next[n]++, turned = 0;
      for (let i = 0; i < n; i++, bits >>= 1) turned = turned * 2 + (bits & 1);
      for (let i = turned; i < out.length; i += 1 << n) out[i] = symbol * 16 + n;
    });
    return { out, most };
  }

  // Answers { whole, got, sum, used }: did it end properly, bytes unpacked, their checksum, packed bytes read.
  function slow(bytes, sumOf, start, limit) {
    const out = new Uint8Array(1 << 17);
    let at = 0, hold = 0, held = 0, o = 0, base = 0, done = 0, sum = start;
    const need = n => { while (held < n) { if (at >= bytes.length) throw BROKEN; hold |= bytes[at++] << held; held += 8; } };
    const bits = n => { if (!n) return 0; need(n); const v = hold & ((1 << n) - 1); hold >>>= n; held -= n; return v; };
    const symbol = t => {
      while (held < t.most && at < bytes.length) { hold |= bytes[at++] << held; held += 8; }
      const hit = t.out[hold & (t.out.length - 1)], n = hit & 15;
      if (!n || n > held) throw BROKEN;
      hold >>>= n; held -= n;
      return hit >> 4;
    };
    const flush = () => { sum = sumOf(out.subarray(done, o), sum); done = o; };
    const put = b => {
      if (o === out.length) { flush(); out.copyWithin(0, o - 32768); base += o - 32768; o = done = 32768; }
      out[o++] = b;
    };
    let whole = false;
    try {
      for (let last = 0; !last && base + o < limit;) {
        last = bits(1);
        const kind = bits(2);
        if (kind === 0) {
          hold >>>= held & 7; held -= held & 7;
          const n = bits(16);
          if ((bits(16) ^ n) !== 65535) throw BROKEN;
          for (let i = 0; i < n; i++) put(bits(8));
          continue;
        }
        if (kind === 3) throw BROKEN;
        let codes = Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)), jumps = new Array(30).fill(5);
        if (kind === 2) {
          const a = bits(5) + 257, b = bits(5) + 1, c = bits(4) + 4, first = new Array(19).fill(0), all = [];
          for (let i = 0; i < c; i++) first[ORDER[i]] = bits(3);
          const t = table(first);
          while (all.length < a + b) {
            const s = symbol(t);
            if (s < 16) { all.push(s); continue; }
            if (s === 16 && !all.length) throw BROKEN;
            const value = s === 16 ? all[all.length - 1] : 0;
            for (let n = s === 16 ? 3 + bits(2) : s === 17 ? 3 + bits(3) : 11 + bits(7); n; n--) all.push(value);
          }
          if (all.length > a + b) throw BROKEN;
          codes = all.slice(0, a); jumps = all.slice(a);
        }
        const main = table(codes), far = table(jumps);
        for (let s; (s = symbol(main)) !== 256;) {
          if (s < 256) { put(s); continue; }
          if (s > 285) throw BROKEN;
          const n = LENGTH[s - 257] + bits(lengthExtra(s - 257)), d = symbol(far);
          if (d > 29) throw BROKEN;
          const back = DISTANCE[d] + bits(distanceExtra(d));
          if (back > base + o) throw BROKEN;
          for (let i = 0; i < n; i++) put(out[o - back < 0 ? 0 : o - back]);
        }
      }
      whole = true;
    } catch (e) { if (e !== BROKEN) throw e; }
    flush();
    return { whole, got: base + o, sum, used: at - (held >> 3) };
  }

  // zlib: two bytes in front and an Adler-32 checksum behind. Raw deflate has neither.
  async function inflate(bytes, { zlib = false, sumOf, start = 0, limit = Infinity }) {
    let got = 0, sum = start;
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream(zlib ? 'deflate' : 'deflate-raw')).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return { whole: true, got, sum };
        got += value.length; sum = sumOf(value, sum);
        if (got >= limit) { reader.cancel().catch(() => {}); return { whole: true, got, sum }; }
      }
    } catch {
      const r = slow(zlib ? bytes.subarray(2) : bytes, sumOf, start, limit);
      if (zlib && r.whole) {
        const at = 2 + r.used, stated = at + 4 <= bytes.length ? new DataView(bytes.buffer, bytes.byteOffset).getUint32(at) : undefined;
        r.whole = stated === r.sum;
      }
      return r;
    }
  }
  bytetour.inflate = inflate;
  bytetour.inflateSlowly = slow; // for the tests
})();
