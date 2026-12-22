// Author: Minakus
// The byte grid. Only the rows on screen exist; they are reused while scrolling.
(function () {
  'use strict';
  const { locate, hex } = bytetour;
  const { h } = bytetour.ui;
  const ROW = 30;
  const TALLEST = 8e6; // browsers cap element height near 17 million px, so longer files get a scaled scrollbar
  const GHOSTS = 48;

  bytetour.ui.grid = function (box, { onPoint, onHold }) {
    const layer = h('div', { className: 'rows' }), spacer = h('div', {});
    box.append(h('div', { className: 'scroller' }, layer, spacer));
    const scroller = box.firstChild;
    let file, cols = 16, rows = [], total = 0, count = 0, first = 0, scale = 1, cursor = 0, node, top = 0;

    function layout() {
      const width = scroller.clientWidth;
      cols = width > 600 ? 16 : 8;
      box.classList.toggle('narrow', cols === 8);
      count = file.bytes.length + Math.min(file.missing, GHOSTS);
      total = Math.ceil(count / cols);
      const height = total * ROW, shown = Math.min(height, TALLEST), view = scroller.clientHeight;
      scale = height > shown ? (height - view) / (shown - view) : 1;
      layer.style.height = `${view}px`;
      spacer.style.height = `${Math.max(0, shown - view)}px`;
      const need = Math.min(Math.ceil(view / ROW) + 1, total);
      layer.replaceChildren();
      rows = Array.from({ length: need }, () => {
        const cells = Array.from({ length: cols }, () => h('span', {})), chars = Array.from({ length: cols }, () => h('i', {}));
        const at = h('b', {}), el = h('div', { className: 'row' }, at, h('div', { className: 'hex' }, cells), h('div', { className: 'txt' }, chars));
        layer.append(el);
        return { el, at, cells, chars };
      });
    }

    function paint() {
      if (!file) return;
      first = Math.min(Math.floor(top / ROW), Math.max(0, total - rows.length));
      const shift = first * ROW - top, length = file.bytes.length;
      let cover = { start: 0, end: -1 };
      rows.forEach((row, r) => {
        row.el.style.transform = `translateY(${shift + r * ROW}px)`;
        const start = (first + r) * cols;
        row.at.textContent = start.toLocaleString('en-US');
        for (let c = 0; c < cols; c++) {
          const o = start + c, cell = row.cells[c], char = row.chars[c];
          let look = 'none', text = '', letter = '';
          if (o < length) {
            const byte = file.bytes[o];
            if (o >= cover.end || o < cover.start) {
              const found = locate(file, o);
              // a section without a field at this spot is only known to cover this one byte
              cover = { start: found.start, end: found.children || found === file.root ? o + 1 : found.end, kind: found.kind, bad: found.problem, plain: !found.parent };
            }
            text = hex(byte);
            letter = byte > 32 && byte < 127 ? String.fromCharCode(byte) : byte === 32 ? ' ' : '·';
            look = cover.plain ? 'plain' : `k-${cover.kind || 'data'}`;
            if (o === cover.start || c === 0) look += ' first';
            if (o === cover.end - 1 || c === cols - 1) look += ' last';
            if (cover.bad) look += ' bad';
            if (node && o >= node.start && o < node.end) look += ' on';
          } else if (o < count) { look = 'gone'; text = '··'; }
          if (o === cursor && o < count) look += ' here';
          if (cell.textContent !== text) { cell.textContent = text; char.textContent = letter; }
          if (cell.className !== look) { cell.className = look; char.className = look; }
        }
      });
    }

    let queued = false;
    const later = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); }); } };
    const maxTop = () => Math.max(0, total * ROW - scroller.clientHeight);
    function scrollTo(y) {
      top = Math.max(0, Math.min(maxTop(), y));
      expected = Math.round(top / scale);
      scroller.scrollTop = expected;
      later();
    }
    let expected = -1;
    scroller.addEventListener('scroll', () => {
      if (Math.abs(scroller.scrollTop - expected) > 1) { top = scroller.scrollTop * scale; expected = -1; }
      later();
    });
    scroller.addEventListener('wheel', e => {
      if (scale === 1 || e.ctrlKey) return; // let the browser do it unless one pixel means many rows
      e.preventDefault();
      scrollTo(top + e.deltaY * (e.deltaMode === 1 ? ROW : 1));
    }, { passive: false });

    function offsetOf(target) {
      const row = rows.findIndex(r => r.el.contains(target));
      if (row < 0) return;
      const col = Math.max(rows[row].cells.indexOf(target), rows[row].chars.indexOf(target));
      const o = (first + row) * cols + col;
      return col >= 0 && o < count ? o : undefined;
    }
    layer.addEventListener('pointerover', e => { const o = offsetOf(e.target); if (o !== undefined && e.pointerType !== 'touch') onPoint(o); });
    layer.addEventListener('click', e => { const o = offsetOf(e.target); if (o !== undefined) onHold(o); });
    new ResizeObserver(() => { if (file && scroller.clientHeight) { layout(); scrollTo(top); paint(); } }).observe(box);

    return {
      get cols() { return cols; },
      get count() { return count; },
      get page() { return Math.max(1, Math.floor(scroller.clientHeight / ROW) - 1); },
      load(f, keepPlace) { file = f; node = undefined; layout(); if (!keepPlace) { cursor = 0; scrollTo(0); } paint(); },
      mark(offset, n) { cursor = offset; node = n; later(); },
      reveal(offset, center) {
        const y = Math.floor(offset / cols) * ROW, view = scroller.clientHeight;
        if (y < top + ROW || y > top + view - 2 * ROW) scrollTo(center ? y - view / 3 : y < top + ROW ? y - ROW : y - view + 2 * ROW);
      },
    };
  };
})();
