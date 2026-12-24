// Author: Minakus
// Ties the page together: opening files, the cursor, flipped bits, tours and links.
(function () {
  'use strict';
  const bt = bytetour, { h } = bt.ui, $ = id => document.getElementById(id);
  const ROOMS = [['png', 'PNG', 'A picture'], ['gif', 'GIF', 'An animation'], ['zip', 'ZIP', 'An archive'], ['wav', 'WAV', 'A sound'], ['sqlite', 'SQLite', 'A database'], ['damaged', 'Damaged', 'A PNG with two injuries']];

  let file, original, sample, whole, intact, flips = [], shown, cursor = 0, node, held = false, stop = -1, point;

  const grid = bt.ui.grid($('grid'), { onPoint: o => { if (!held) move(o); }, onHold: hold });
  const tree = bt.ui.tree($('tree'), o => { move(o); held = true; grid.reveal(o, true); label(); });

  const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const locate = o => (o < file.bytes.length ? bt.locate(file, o) : bt.ui.ghost(file));

  // ---- the cursor ----

  function label() { bt.ui.label($('label'), file, node, cursor, { held, onFlip: flip }); }
  function move(offset) {
    cursor = Math.max(0, Math.min(grid.count - 1, offset));
    node = locate(cursor);
    grid.mark(cursor, node);
    if (cursor < file.bytes.length) tree.mark(node);
    if (point) point(cursor);
    label();
    link();
  }
  function hold(offset) {
    held = !(held && offset === cursor);
    move(offset);
  }
  function link() {
    if (!sample) return;
    const parts = [sample, cursor, ...(flips.length === 1 && flips[0].offset === cursor ? [flips[0].bit] : [])];
    history.replaceState(null, '', `#${parts.join('/')}`);
  }

  // ---- opening ----

  function open(bytes, name, from) {
    original = bytes; sample = from; flips = []; held = false; stop = -1; intact = undefined;
    $('lobby').hidden = true; $('hall').hidden = false; $('notice').textContent = '';
    document.querySelectorAll('#rooms a').forEach(a => a.toggleAttribute('aria-current', a.hash === `#${from}`));
    $('broken').replaceChildren();
    show(bytes, name, false);
    if (!from) history.replaceState(null, '', location.pathname + location.search);
    $('labels').scrollTop = 0;
    $('grid').focus({ preventScroll: true });
  }

  // Parse and draw. Used for a new file and again after every flipped bit.
  function show(bytes, name, keep) {
    file = bt.open(bytes, name);
    if (!flips.length) whole = file;
    document.documentElement.style.setProperty('--wall', file.format ? file.format.wall : 250);
    $('filename').textContent = name;
    $('summary').textContent = file.format ? `${file.format.name}, ${bt.size(bytes.length)}. ${file.facts.summary || ''}` : `${bt.size(bytes.length)}. Bytetour has no guide for this kind of file yet.`;
    $('contents').hidden = !file.format;
    grid.load(file, keep);
    tree.load(file, keep);
    legend(); tour(); problems();
    move(keep ? cursor : 0);
    const mine = file;
    file.checked.then(() => { if (file === mine) { problems(); label(); grid.mark(cursor, node); } });
    return shown = bt.ui.preview($('preview'), file, o => { move(o); held = true; grid.reveal(o, true); label(); }).then(p => {
      if (file !== mine) return p;
      point = p.point;
      if (point) point(cursor);
      if (!flips.length) intact = p.image;
      return p;
    });
  }

  function problems() {
    const list = file.problems.slice(0, 5).map(p => h('li', {}, h('button', { type: 'button', onclick: () => { const o = Math.max(p.node.start, p.node.end - 1); move(p.node.run ? o : p.node.start); held = true; grid.reveal(cursor, true); label(); } }, p.text.split('. ')[0].replace(/\.$/, '') + '.')));
    $('problems').replaceChildren(...(list.length ? [h('h2', {}, bt.plural(file.problems.length, 'problem')), h('ul', {}, list)] : []));
  }

  function legend() {
    $('legend').replaceChildren(...(file.format ? Object.entries(bt.KINDS).map(([k, [name, what]]) => h('li', { className: `k-${k}`, title: `${name}: ${what}` }, name)) : []));
  }

  // ---- breaking things ----

  async function flip(offset, bit) {
    await shown; // the unbroken picture must be measured before it is replaced
    const at = flips.findIndex(f => f.offset === offset && f.bit === bit);
    if (at >= 0) flips.splice(at, 1); else flips.push({ offset, bit });
    const before = file, was = node;
    const bytes = original.slice();
    flips.forEach(f => { bytes[f.offset] ^= 1 << f.bit; });
    held = true;
    show(bytes, before.name, true);
    const mine = file, { image } = await shown;
    await Promise.all([mine.checked, whole.checked]);
    const seen = intact === undefined || !mine.format ? '' : image ? await bt.ui.compare(intact, image) : 'Your browser refuses to draw the picture.';
    if (file !== mine) return;
    report(was, seen);
    link();
  }

  function report(was, seen) {
    if (!flips.length) { $('broken').replaceChildren(); return; }
    const old = new Set(whole.problems.map(p => p.text)), fresh = file.problems.map(p => p.text).filter(t => !old.has(t));
    // Pages of a database are only read when you look at them, so a problem can be on the label and not in the list.
    if (node.problem && node.problem !== bt.locate(whole, cursor).problem && !file.problems.some(p => p.node === node)) fresh.unshift(node.problem);
    const lines = [];
    if (!file.format) lines.push('The name tag at the start is broken, so Bytetour no longer knows what kind of file this is. Programs that look there first will not know either.');
    else if (was.name !== node.name) lines.push(`This spot used to be “${was.name}”. Now it reads as “${node.name}”.`);
    else if (was.value !== node.value) lines.push(`${node.name}: ${was.value} became ${node.value}.`);
    else lines.push(`One byte inside “${node.name}” is different now.`);
    if (seen) lines.push(seen);
    if (file.facts.wave) lines.push('Press play to hear the difference, if there is one.');
    lines.push(...fresh.slice(0, 3));
    if (!fresh.length && file.format) lines.push('Bytetour’s own checks did not notice this change. Other programs may read the file without a warning, or be stricter and refuse it.');
    $('broken').replaceChildren(h('div', { className: 'broken', role: 'status' },
      h('h2', {}, flips.length === 1 ? 'You flipped one bit' : `You flipped ${flips.length} bits`), h('ul', {}, lines.map(l => h('li', {}, l))),
      h('button', { type: 'button', className: 'button', onclick: repair }, 'Put it back')));
    $('labels').scrollTop = 0;
  }
  function repair() { flips = []; $('broken').replaceChildren(); show(original, file.name, true); }

  // ---- tours ----

  const stops = () => (file.format ? file.format.tour.map(([at, title, text]) => ({ title, text, target: bt.find(file, at) })).filter(s => s.target) : []);
  let route = [];
  function tour() {
    if (stop < 0) {
      $('tour').replaceChildren(file.format ? h('button', { type: 'button', className: 'button tour-start', onclick: () => visit(0) }, 'Take the guided tour') : '');
      return;
    }
    const s = route[stop], lastStop = stop === route.length - 1;
    $('tour').replaceChildren(h('div', { className: 'stop' },
      h('p', { className: 'fine' }, `Stop ${stop + 1} of ${route.length}`), h('h2', {}, s.title), h('p', {}, s.text),
      h('div', { className: 'steps' }, h('button', { type: 'button', className: 'button', disabled: stop === 0, onclick: () => visit(stop - 1) }, 'Back'),
        h('button', { type: 'button', className: 'button main', onclick: () => (lastStop ? endTour() : visit(stop + 1)) }, lastStop ? 'Finish' : 'Next stop'),
        lastStop ? '' : h('button', { type: 'button', className: 'button quiet', onclick: endTour }, 'Leave the tour'))));
  }
  function visit(n) {
    if (n === 0 || !route.length) route = stops();
    if (!route.length) return;
    stop = n; held = true;
    move(route[n].target.start);
    grid.reveal(cursor, true);
    tour(); label();
    $('labels').scrollTop = 0;
  }
  function endTour() { stop = -1; route = []; held = false; tour(); label(); }

  // ---- keyboard ----

  function step(e) {
    const row = grid.cols, keys = {
      ArrowRight: cursor + 1, ArrowLeft: cursor - 1, ArrowDown: cursor + row, ArrowUp: cursor - row,
      PageDown: cursor + row * grid.page, PageUp: cursor - row * grid.page,
      Home: e.ctrlKey ? 0 : cursor - (cursor % row), End: e.ctrlKey ? grid.count - 1 : cursor - (cursor % row) + row - 1,
      n: node.children ? cursor + 1 : node.end, p: cursor > node.start ? node.start : Math.max(0, locate(Math.max(0, node.start - 1)).start),
    };
    return keys[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  }
  document.addEventListener('keydown', e => {
    if ($('hall').hidden || e.altKey || e.metaKey || (e.ctrlKey && !/^(Home|End)$/.test(e.key))) return;
    if (e.key === 'Escape') { held = false; label(); return; }
    if (e.key.toLowerCase() === 't') { if (stop >= 0 && stop === route.length - 1) endTour(); else visit(stop + 1); return; }
    const inGrid = document.activeElement === $('grid') || document.activeElement === document.body;
    const to = inGrid || /^[np]$/i.test(e.key) ? step(e) : undefined;
    if (to === undefined) return;
    e.preventDefault();
    held = true; // the mouse may rest on the grid; do not let it steal the cursor
    move(to);
    grid.reveal(cursor);
  });

  // ---- files in ----

  async function take(f) {
    if (!f) return;
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      if (bytes.length) open(bytes, f.name);
      else complain(`“${f.name}” is empty. It has a name, but not a single byte inside. A copy that failed often leaves a file like this.`);
    } catch (e) { complain(`“${f.name}” could not be read (${e.message}). Folders do not work; drop a single file.`); }
  }
  function complain(text) { lobby(); $('notice').textContent = text; }
  $('picker').addEventListener('change', e => { take(e.target.files[0]); e.target.value = ''; });
  let depth = 0;
  addEventListener('dragenter', e => { e.preventDefault(); depth++; $('curtain').hidden = false; });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; $('curtain').hidden = true; } });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); depth = 0; $('curtain').hidden = true; take(e.dataTransfer.files[0]); });

  // ---- the lobby ----

  function lobby() {
    $('lobby').hidden = false; $('hall').hidden = true;
    document.documentElement.style.setProperty('--wall', 235);
    document.querySelectorAll('#rooms a').forEach(a => a.removeAttribute('aria-current'));
  }
  function strip() {
    const demo = bt.open(fromBase64(bt.samples.png.base64), bt.samples.png.name);
    let at = 16;
    const cells = Array.from({ length: 33 }, (_, o) => {
      const n = bt.locate(demo, o);
      return h('span', { className: `k-${n.kind}${o === n.start ? ' first' : ''}${o === n.end - 1 ? ' last' : ''}`, onpointerover: () => tell(o), onclick: () => tell(o) }, bt.hex(demo.bytes[o]));
    });
    function tell(o) {
      at = Math.max(0, Math.min(32, o));
      const n = bt.locate(demo, at);
      cells.forEach((c, i) => { c.classList.toggle('on', i >= n.start && i < n.end); c.classList.toggle('here', i === at); });
      $('strip-says').textContent = bt.sentence(n);
      $('strip-is').textContent = n.is;
    }
    $('strip').append(...cells);
    $('strip').addEventListener('keydown', e => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (d) { e.preventDefault(); tell(at + d); } });
    tell(at);
  }

  // Links look like #png, #png/16 (byte 16) or #png/19/2 (byte 19 with bit 2 flipped).
  function follow() {
    const [id, offset, bit] = location.hash.slice(1).split('/');
    const s = Object.hasOwn(bt.samples, id) && bt.samples[id];
    if (!s) return lobby();
    open(fromBase64(s.base64), s.name, id);
    const o = Number(offset);
    if (offset && Number.isInteger(o) && o >= 0) { move(o); held = true; grid.reveal(cursor, true); label(); }
    if (/^[0-7]$/.test(bit) && cursor === o && o < file.bytes.length) flip(o, Number(bit));
  }
  $('rooms').append(...ROOMS.map(([id, name]) => h('a', { href: `#${id}` }, name)));
  $('samples').append(...ROOMS.map(([id, name, what]) => h('a', { className: 'sample', href: `#${id}`, style: `--wall:${(bt.formats.find(f => f.id === id) || bt.formats[0]).wall}` }, h('b', {}, name), h('span', {}, what))));
  // Clicking a sample again starts it afresh, even when the address does not change.
  document.addEventListener('click', e => { const a = e.target.closest('a[href^="#"]'); if (a && a.hash === location.hash) { e.preventDefault(); follow(); } });
  addEventListener('hashchange', follow);

  const dark = matchMedia('(prefers-color-scheme: dark)');
  let theme = dark.matches ? 'dark' : 'light';
  const paintTheme = () => { document.documentElement.style.colorScheme = theme; $('theme').textContent = theme === 'dark' ? 'Light' : 'Dark'; if (point) point(cursor); };
  $('theme').addEventListener('click', () => { theme = theme === 'dark' ? 'light' : 'dark'; paintTheme(); });
  dark.addEventListener('change', () => { theme = dark.matches ? 'dark' : 'light'; paintTheme(); });

  paintTheme(); strip(); follow();
})();
