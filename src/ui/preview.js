// Author: Minakus
// What the file makes: the picture, the sound or the list, as your own browser sees it.
(function () {
  'use strict';
  const { num, size, plural } = bytetour;
  const { h } = bytetour.ui;
  let url;

  async function pixels(img) {
    const w = img.naturalWidth, t = img.naturalHeight;
    if (!w || !t || w * t > 4e6) return;
    const c = h('canvas', { width: w, height: t }), g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    return { w, t, data: new Uint32Array(g.getImageData(0, 0, w, t).data.buffer) };
  }

  function compare(before, after) {
    if (!before || !after) return 'Your browser still shows a picture.';
    if (before.w !== after.w || before.t !== after.t) return `Your browser now shows a picture of ${num(after.w)} × ${num(after.t)} pixels.`;
    let n = 0;
    for (let i = 0; i < before.data.length; i++) if (before.data[i] !== after.data[i]) n++;
    if (!n) return 'Your browser shows exactly the same picture.';
    const share = (n / before.data.length) * 100;
    return `Your browser still shows a picture, but ${share < 1 ? 'fewer than 1' : Math.round(share)}% of the pixels are different.`;
  }

  // Loads the picture. Answers with its pixels, or null if the browser refuses it.
  function picture(box, src) {
    return new Promise(done => {
      const img = h('img', { alt: 'What this file looks like' });
      img.onload = async () => done(await pixels(img));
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

  // Shows the preview. Resolves to { image, point }: image pixels for comparing, point(offset) to follow the cursor.
  bytetour.ui.preview = async function (box, file, onPick) {
    const old = url;
    if (old) setTimeout(() => URL.revokeObjectURL(old), 5000); // the browser may still be reading it
    url = undefined;
    box.replaceChildren();
    const kind = file.format && file.format.preview;
    if (kind) url = URL.createObjectURL(new Blob([file.bytes], { type: kind }));
    if (kind && kind.startsWith('image/')) return { image: await picture(box, url) };
    if (file.facts.wave && file.facts.wave.count) return { point: wave(box, file, url, onPick) };
    if (file.facts.list) {
      box.replaceChildren(h('ul', { className: 'files' }, file.facts.list.slice(0, 8).map(x => h('li', {}, h('span', {}, x.name), h('span', {}, x.note || (x.rows === undefined ? size(x.size) : plural(x.rows, 'row'))))),
        file.facts.list.length > 8 ? h('li', {}, `and ${num(file.facts.list.length - 8)} more`) : ''));
    }
    return {};
  };
  bytetour.ui.compare = compare;
})();
