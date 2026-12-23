// Author: Minakus
// Reads just enough of a CREATE TABLE or CREATE INDEX statement to know which column each stored value belongs to.
// Rules: https://www.sqlite.org/fileformat2.html (sections 2.3 to 2.5). When in doubt it answers undefined:
// no name is better than a wrong one.
(function () {
  'use strict';

  const TOKEN = /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[(),;]|(?:(?!--|\/\*)[^ \t\n\f\r(),;"'`[])+/g; // SQLite counts other Unicode spaces as letters

  // Words, quoted names and nested lists: “a (b, c)” becomes [a, [b, ',', c]].
  function read(sql) {
    const top = [], open = [top];
    for (const [t] of sql.matchAll(TOKEN)) {
      if (t.startsWith('--') || t.startsWith('/*')) continue;
      const here = open[open.length - 1];
      if (t === '(') { const inner = []; here.push(inner); open.push(inner); }
      else if (t === ')') { if (open.length === 1) return; open.pop(); }
      else if (t[0] === '[') here.push({ name: t.slice(1, -1) });
      else if (/^["'`]/.test(t)) here.push({ name: t.slice(1, -1).replaceAll(t[0] + t[0], t[0]) });
      else here.push({ name: t, word: t.toUpperCase() });
    }
    return open.length === 1 ? top : undefined;
  }

  function split(list) {
    const parts = [[]];
    for (const t of list) if (t.word === ',') parts.push([]); else parts[parts.length - 1].push(t);
    return parts;
  }
  const find = (part, ...words) => part.findIndex((_, i) => words.every((w, k) => part[i + k] && part[i + k].word === w));
  const same = (a, b) => a.replace(/[A-Z]/g, c => c.toLowerCase()) === b.replace(/[A-Z]/g, c => c.toLowerCase());

  // { stored: names in the order the values lie in the file, withoutRowid, key: primary key names }
  function table(sql) {
    const all = read(sql || '');
    if (!all) return;
    const at = all.findIndex(Array.isArray);
    if (at < 0 || find(all, 'CREATE', 'TABLE') !== 0) return;
    const withoutRowid = find(all.slice(at + 1), 'WITHOUT', 'ROWID') >= 0;
    const columns = [];
    let key = [];
    for (const part of split(all[at])) {
      const first = part[0];
      if (!first || Array.isArray(first)) return;
      const isColumn = !/^(CONSTRAINT|PRIMARY|UNIQUE|CHECK|FOREIGN)$/.test(first.word || '');
      const rest = isColumn ? part.slice(1) : part, as = rest.findIndex((t, i) => t.word === 'AS' && Array.isArray(rest[i + 1]));
      if (isColumn) columns.push({ name: first.name, computed: as >= 0 && (rest[as + 2] || {}).word !== 'STORED' }); // computed on reading, so not in the file
      const k = find(rest, 'PRIMARY', 'KEY');
      if (k < 0) continue;
      if (Array.isArray(rest[k + 2])) key = split(rest[k + 2]).map(p => p[0] && p[0].name);
      else if (isColumn) key = [first.name];
      else return;
    }
    const stored = columns.filter(c => !c.computed).map(c => c.name);
    if (!withoutRowid) return { stored, withoutRowid, key: [] };
    // Such a table is kept like an index: the primary key first, then the other columns.
    const front = key.map(k => stored.find(s => same(s, k || '')));
    if (!front.length || front.includes(undefined) || new Set(front).size < front.length) return { withoutRowid };
    return { stored: [...front, ...stored.filter(s => !front.includes(s))], withoutRowid, key: front };
  }

  // Names of the values in an index entry, without the row number that ends an entry of an ordinary table.
  function index(sql, owner) {
    const all = read(sql || '');
    const on = all ? find(all, 'ON') : -1, list = on < 0 ? undefined : all.slice(on).find(Array.isArray);
    if (!list || !owner) return;
    const names = split(list).map(p => {
      const bare = p[0] && !Array.isArray(p[0]) && (p.length === 1 || /^(COLLATE|ASC|DESC)$/.test(p[1].word || ''));
      return bare ? p[0].name : 'a calculated value';
    });
    if (!owner.withoutRowid) return names;
    if (!owner.key || /collate/i.test(sql + owner.sql)) return; // a key column can then be stored a second time
    return [...names, ...owner.key.filter(k => !names.some(n => same(n, k)))];
  }

  bytetour.sql = { table, index };
})();
