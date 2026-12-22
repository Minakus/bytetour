// Author: Minakus
// The table of contents. Follows the byte you point at, and jumps when you click.
(function () {
  'use strict';
  const { childrenOf, childAt } = bytetour;
  const { h } = bytetour.ui;
  const MOST = 120; // entries drawn per level

  bytetour.ui.tree = function (box, onPick) {
    let file, opened = new Set(), current, last;
    const key = n => `${n.start}:${n.name}`;
    const inner = n => n.fill || n.run || (n.children && n.children.length);

    function level(node, path) {
      const size = node.run ? node.run.count : childrenOf(file, node).length;
      const at = i => (node.run ? childAt(node, i) : node.children[i]);
      // Long lists show a window around the place you are at.
      let from = 0;
      const step = path[0];
      if (step && size > MOST) {
        const i = node.run ? step.index : node.children.indexOf(step);
        from = Math.max(0, Math.min(size - MOST, i - 20));
      }
      const list = h('ul', {});
      if (from) list.append(h('li', { className: 'more' }, `${from.toLocaleString('en-US')} before this`));
      for (let i = from; i < Math.min(size, from + MOST); i++) {
        const child = at(i), onPath = step && key(step) === key(child), open = inner(child) && (onPath || opened.has(key(child)));
        const here = onPath && path.length === 1;
        list.append(h('li', {},
          h('button', { type: 'button', className: `k-${child.kind || 'data'}${here ? ' here' : ''}${child.problem ? ' bad' : ''}`, 'aria-current': here ? 'true' : undefined, onclick: () => { opened.has(key(child)) ? opened.delete(key(child)) : opened.add(key(child)); onPick(child.start); } },
            h('span', { className: 'name' }, child.name), inner(child) ? '' : h('span', { className: 'value' }, child.value || '')),
          open ? level(child, onPath ? path.slice(1) : []) : ''));
      }
      const rest = size - from - MOST;
      if (rest > 0) list.append(h('li', { className: 'more' }, `${rest.toLocaleString('en-US')} more, point at the bytes to reach them`));
      return list;
    }

    function draw() {
      const path = [];
      for (let n = current; n && n.parent; n = n.parent) path.unshift(n);
      const y = box.scrollTop;
      box.replaceChildren(level(file.root, path));
      box.scrollTop = y;
      const here = box.querySelector('.here');
      if (!here) return;
      const a = here.getBoundingClientRect(), b = box.getBoundingClientRect(); // scroll the box only, never the page
      if (a.top < b.top + 30 || a.bottom > b.bottom - 30) box.scrollTop += a.top - b.top - b.height / 3;
    }

    return {
      load(f, keep) { file = f; current = last = undefined; if (!keep) opened = new Set(); draw(); },
      mark(node) { const k = key(node); if (k === last) return; last = k; current = node; draw(); },
    };
  };
})();
