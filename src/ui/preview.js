// Author: Minakus
// What the file makes: the picture, the sound or the list, as your own browser sees it.
(function () {
  'use strict';
  const { num, size, plural } = bytetour;
  const { h } = bytetour.ui;
  let url;

  const LARGEST = 4e6, MOST = 1e8; // pixels: in one picture, and in all frames together. More would keep the page busy for too long.
  const sheet = (w, t) => h('canvas', { width: w, height: t }).getContext('2d', { willReadFrequently: true });
  function pixels(g, image) {
    const { width, height } = g.canvas;
    g.clearRect(0, 0, width, height);
    g.drawImage(image, 0, 0);
    return new Uint32Array(g.getImageData(0, 0, width, height).data.buffer);
  }
  function different(a, b) {
    let n = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++;
    return n;
  }

  // Compares two pictures from preview() and answers in words.
  async function compare(before, after) {
    if (!before) return 'Your browser shows a picture now. Before, it refused.';
    const { w, t } = after;
    if (before.w !== w || before.t !== t) return `Your browser now shows a picture of ${num(w)} × ${plural(t, 'pixel')}.`;
    if (!after.first) return 'Your browser still shows a picture. It is too large to compare the pixels here.';
    const share = n => { const p = (n / (w * t)) * 100; return `${p < 1 ? 'fewer than 1' : Math.round(p)}%`; };
    const n = different(before.first, after.first), moves = before.frames > 1 || after.frames > 1;
    const all = moves && globalThis.ImageDecoder ? await compareFrames(before, after, share) : undefined;
    if (all) return all;
    if (moves) return `The first frame looks ${n ? `different: ${share(n)} of its pixels changed` : 'exactly the same'}. This browser does not let Bytetour compare the frames after it.`;
    return n ? `Your browser still shows a picture, but ${share(n)} of the pixels are different.` : 'Your browser shows exactly the same picture.';
  }

  // An <img> only ever puts its first frame on a canvas. The others have to come from the browser's own decoder.
  // Undefined if the decoder cannot open one of the two.
  async function compareFrames(before, after, share) {
    const both = [before, after].map(x => new ImageDecoder({ data: x.bytes, type: x.type })), g = sheet(after.w, after.t);
    if (!await Promise.all(both.flatMap(d => [d.completed, d.tracks.ready])).then(() => true, () => false)) return;
    const [had, has] = both.map(d => d.tracks.selectedTrack.frameCount), shared = Math.min(had, has);
    const read = async (decoder, i) => {
      const { image, complete } = await decoder.decode({ frameIndex: i, completeFramesOnly: false }).catch(() => ({})); // refused: nothing of it can be drawn
      if (!image) return { data: [] };
      const data = pixels(g, image);
      image.close();
      return { data, complete };
    };
    const torn = [], changed = [], tried = Math.min(shared, Math.max(1, Math.floor(MOST / (after.w * after.t))));
    let same = 0;
    for (let i = 0; i < tried; i++) {
      const a = await read(both[0], i), b = await read(both[1], i);
      if (a.complete && !b.complete) torn.push(i + 1);
      const n = b.data.length ? different(b.data, a.data) : a.data.length;
      if (n) changed.push([i + 1, n]); else if (a.data.length) same++;
    }
    both.forEach(d => d.close());
    const out = [];
    if (had !== has) out.push(`Your browser finds ${plural(has, 'frame')} instead of ${num(had)}.`);
    if (torn.length) out.push(`${torn.length === 1 ? `Frame ${torn[0]} of ${num(had)} breaks` : `${num(torn.length)} of the ${num(had)} frames, starting with frame ${torn[0]}, break`} off before the end.`);
    if (changed.length === 1) out.push(`Frame ${changed[0][0]} of ${num(had)} looks different: ${share(changed[0][1])} of its pixels changed.`);
    if (changed.length > 1) out.push(`${changed.length === had ? 'All' : `${num(changed.length)} of the`} ${num(had)} frames look different. In the first of them, frame ${changed[0][0]}, ${share(changed[0][1])} of the pixels changed.`);
    if (!torn.length && !changed.length) out.push(same === had && had === has ? `All ${num(had)} frames look exactly the same.` : !same ? 'No frame could be compared.' : `${same === 1 ? 'The one frame that could be compared looks' : `The ${num(same)} frames that could be compared look`} exactly the same.`);
    if (tried < shared) out.push(`Only the first ${num(tried)} frames were compared.`);
    return out.join(' ');
  }

  // Loads the picture. Answers with its size and the pixels of its first frame, or null if the browser refuses it.
  function picture(box, src) {
    return new Promise(done => {
      const img = h('img', { alt: 'What this file looks like' });
      img.onload = () => {
        const w = img.naturalWidth, t = img.naturalHeight;
        done({ w, t, first: w * t && w * t <= LARGEST ? pixels(sheet(w, t), img) : undefined });
      };
      img.onerror = () => { box.replaceChildren(h('p', { className: 'refused' }, 'Your browser refuses to draw this picture.')); done(null); };
      img.src = src;
      box.replaceChildren(img);
    });
  }

  function wave(box, file, src, onPick) {
    const { count, level, start, stride } = file.facts.wave;
    const canvas = h('canvas', { width: 520, height: 120, title: 'Click to jump to this moment' });
    const audio = h('audio', { controls: true, src });
    const g = canvas.getContext('2d'), w = canvas.width, t = canvas.height;
    const peaks = Array.from({ length: w }, (_, x) => {
      const from = Math.floor((x / w) * count), to = Math.max(from + 1, Math.floor(((x + 1) / w) * count)), step = Math.max(1, Math.floor((to - from) / 60));
      let lo = 1, hi = -1;
      for (let i = from; i < to && i < count; i += step) { const v = level(i); lo = Math.min(lo, v); hi = Math.max(hi, v); }
      return [lo, hi];
    });
    function draw(offset) {
      const style = getComputedStyle(canvas);
      g.clearRect(0, 0, w, t);
      g.fillStyle = style.color;
      peaks.forEach(([lo, hi], x) => g.fillRect(x, t / 2 - (hi * t) / 2, 1, Math.max(1, ((hi - lo) * t) / 2)));
      const i = Math.floor((offset - start) / stride);
      if (i >= 0 && i < count) {
        const x = (i / count) * w, y = t / 2 - (level(i) * t) / 2;
        g.fillStyle = style.accentColor;
        g.fillRect(x - 1, 0, 2, t);
        g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill();
      }
    }
    canvas.onclick = e => onPick(start + stride * Math.floor((e.offsetX / canvas.clientWidth) * count));
    box.replaceChildren(canvas, audio);
    draw(0);
    return draw;
  }

  // Shows the preview. Resolves to { image, point }: image to compare with another one, point(offset) to follow the cursor.
  bytetour.ui.preview = async function (box, file, onPick) {
    const old = url;
    if (old) setTimeout(() => URL.revokeObjectURL(old), 5000); // the browser may still be reading it
    url = undefined;
    box.replaceChildren();
    const kind = file.format && file.format.preview;
    if (kind) url = URL.createObjectURL(new Blob([file.bytes], { type: kind }));
    if (kind && kind.startsWith('image/')) {
      const image = await picture(box, url);
      return { image: image && { ...image, bytes: file.bytes, type: kind, frames: file.facts.frames } };
    }
    if (file.facts.wave && file.facts.wave.count) return { point: wave(box, file, url, onPick) };
    if (file.facts.list) {
      box.replaceChildren(h('ul', { className: 'files' }, file.facts.list.slice(0, 8).map(x => h('li', {}, h('span', {}, x.name), h('span', {}, x.note || (x.rows === undefined ? size(x.size) : plural(x.rows, 'row'))))),
        file.facts.list.length > 8 ? h('li', {}, `and ${num(file.facts.list.length - 8)} more`) : ''));
    }
    return {};
  };
  bytetour.ui.compare = compare;
})();
