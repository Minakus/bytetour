// Author: Minakus
// SQLite database. Specification: https://www.sqlite.org/fileformat2.html
(function () {
  'use strict';
  const { num, plural, quote, size, hex, decode } = bytetour;

  const PAGE_TYPES = { 2: 'a page of signposts for an index', 5: 'a page of signposts for a table', 10: 'an index page', 13: 'a page of rows' };
  const ENCODINGS = { 1: 'utf-8', 2: 'utf-16le', 3: 'utf-16be' };

  // SQLite's variable-length number: 7 bits per byte, the top bit means "one more byte follows".
  // exact keeps numbers JavaScript cannot hold as BigInt instead of rounding them.
  const plain = v => (Number.isSafeInteger(Number(v)) ? Number(v) : v);
  function varint(bytes, at, exact) {
    let v = 0n;
    for (let i = 0; i < 9; i++) {
      const b = bytes[at + i];
      if (b === undefined) return [0, 1];
      if (i === 8) { v = BigInt.asIntN(64, (v << 8n) | BigInt(b)); return [exact ? plain(v) : Number(v), 9]; }
      v = (v << 7n) | BigInt(b & 127);
      if (!(b & 128)) return [exact ? plain(v) : Number(v), i + 1];
    }
  }

  // A column's type code says both what it is and how many bytes it takes.
  function serial(code) {
    if (code >= 12) return code % 2 ? ['text', (code - 13) / 2] : ['raw bytes', (code - 12) / 2];
    return [['nothing (NULL)', 0], ['whole number', 1], ['whole number', 2], ['whole number', 3], ['whole number', 4], ['whole number', 6], ['whole number', 8], ['number with decimals', 8], ['the number 0', 0], ['the number 1', 0], ['reserved', 0], ['reserved', 0]][code] || ['unknown', 0]; // below zero: only in damaged files
  }
  function readValue(db, at, code) {
    const [kind, n] = serial(code), b = db.bytes.subarray(at, at + n);
    if (code <= 0) return null;
    if (code === 8 || code === 9) return code - 8;
    if (kind === 'text') return decode(b, db.encoding);
    if (kind === 'raw bytes') return b;
    if (b.length < n) return undefined;
    if (code === 7) return new DataView(b.buffer, b.byteOffset, 8).getFloat64(0);
    let v = 0n;
    for (const x of b) v = (v << 8n) | BigInt(x);
    return plain(BigInt.asIntN(n * 8, v));
  }

  // How many bytes of a row stay on its own page before the rest moves to overflow pages.
  function localSize(db, payload, isTable) {
    const u = db.usable, most = isTable ? u - 35 : Math.floor(((u - 12) * 64) / 255) - 23, least = Math.floor(((u - 12) * 32) / 255) - 23;
    if (payload <= most) return payload;
    const k = least + ((payload - least) % (u - 4));
    return k <= most ? k : least;
  }

  const isPageSize = n => n >= 512 && Number.isInteger(Math.log2(n));
  const pageStart = (db, n) => (n - 1) * db.page;
  function pageInfo(db, n) {
    const at = pageStart(db, n) + (n === 1 ? 100 : 0), type = db.bytes[at];
    if (!PAGE_TYPES[type] || n < 1) return;
    const inner = type < 8, u16 = o => db.bytes[o] * 256 + db.bytes[o + 1], cells = [];
    const list = at + (inner ? 12 : 8), count = u16(at + 3);
    if (list > db.bytes.length) return;
    for (let i = 0; i < count && list + 2 * i + 2 <= db.bytes.length; i++) cells.push(pageStart(db, n) + u16(list + 2 * i));
    return { at, type, inner, cells, list, count };
  }

  const u32 = (db, o) => db.bytes[o] * 2 ** 24 + db.bytes[o + 1] * 65536 + db.bytes[o + 2] * 256 + db.bytes[o + 3];

  // A cell's size, how much of it is on this page, and where its overflow chain starts.
  function measure(db, page, at) {
    let p = at + (page.inner ? 4 : 0);
    const [payload, k] = varint(db.bytes, p); p += k;
    if (page.type === 13) p += varint(db.bytes, p)[1];
    const local = localSize(db, payload, page.type === 13);
    return { payload, local, start: p, overflow: local < payload ? u32(db, p + local) : 0 };
  }

  // All bytes of a row, collected from its overflow pages too. Undefined if some are missing.
  function wholeRow(db, page, at) {
    const { payload, local, start, overflow } = measure(db, page, at);
    if (!(payload >= 0 && payload <= db.bytes.length)) return;
    const out = new Uint8Array(payload);
    out.set(db.bytes.subarray(start, start + local));
    for (let have = local, o = overflow; have < payload; o = u32(db, pageStart(db, o))) {
      const from = pageStart(db, o), n = Math.min(payload - have, db.usable - 4);
      if (!(o > 1) || from + 4 + n > db.bytes.length) return;
      out.set(db.bytes.subarray(from + 4, from + 4 + n), have);
      have += n;
    }
    return out;
  }

  // Walk a tree of pages once, to learn which page belongs to which table, and count the rows.
  // Returns the count, or undefined when a part of the tree is missing.
  function walk(db, n, owner, onRow, depth = 0) {
    const page = db.owners.has(n) || depth > 40 ? undefined : pageInfo(db, n);
    if (!page || page.cells.length < page.count) return;
    db.owners.set(n, owner);
    const isTable = page.type === 5 || page.type === 13;
    let rows = page.type === 5 ? 0 : page.count;
    if (page.type !== 5) {
      for (const c of page.cells) {
        for (let o = measure(db, page, c).overflow; o && !db.overflow.has(o) && pageStart(db, o) < db.bytes.length; o = u32(db, pageStart(db, o))) db.overflow.set(o, owner);
        if (onRow && isTable) onRow(page, c);
      }
    }
    if (page.inner) {
      for (const child of [...page.cells.map(c => u32(db, c)), u32(db, page.at + 8)]) {
        const more = walk(db, child, owner, onRow, depth + 1);
        rows = more === undefined || rows === undefined ? undefined : rows + more;
      }
    }
    return rows;
  }

  // SQLite reads the whole list of tables as text, whatever type a value claims to have.
  const asText = (db, v) => (ArrayBuffer.isView(v) ? decode(v, db.encoding) : v === undefined || v === null ? undefined : String(v));
  function readSchema(db) {
    const master = { name: 'list of tables', columns: ['type', 'name', 'tbl_name', 'rootpage', 'sql'] };
    const items = [];
    walk(db, 1, master, (page, at) => {
      const bytes = wholeRow(db, page, at); // a long CREATE statement continues on other pages
      if (!bytes) return;
      const [headerSize, first] = varint(bytes, 0), codes = [];
      for (let p = first; p < headerSize && codes.length < 5;) { const [c, k] = varint(bytes, p); codes.push(c); p += k; }
      let p = headerSize;
      const [type, name, table, root, sql] = codes.map(c => { const v = readValue({ bytes, encoding: db.encoding }, p, c); p += serial(c)[1]; return asText(db, v); });
      if (name !== undefined) items.push({ type, name, table, root: Number(root || 0), sql });
    });
    for (const x of items.filter(x => x.type === 'table')) {
      Object.assign(x, bytetour.sql.table(x.sql));
      x.columns = x.stored;
      // An index page where a table is expected, or the other way round, means the statement was misread.
      const page = x.root && pageInfo(db, x.root);
      if (page && x.withoutRowid !== (page.type === 2 || page.type === 10)) x.columns = undefined;
      if (x.root) x.rows = walk(db, x.root, x);
    }
    for (const x of items.filter(x => x.type === 'index')) {
      const table = items.find(t => t.type === 'table' && t.name === x.table);
      x.columns = bytetour.sql.index(x.sql, table);
      x.endsWithRow = !!table && table.withoutRowid === false;
      if (x.root) walk(db, x.root, x);
    }
    return items;
  }

  function header(f, db) {
    const w = (type, name, options) => f[type](name, options);
    f.text(16, 'Name of the format', { kind: 'signature', value: v => quote(v.replace('\0', '')), is: 'Every SQLite database opens with this phrase and a zero. Your phone and your browser hold dozens of files that start like this.', change: 'SQLite would say “file is not a database”, even with all the data intact.', problem: v => (v.endsWith('\0') ? undefined : 'The name always ends with a zero byte. Without it, SQLite says “file is not a database”.') });
    const must = right => v => (v === right ? undefined : `This has to be ${right}. SQLite refuses the file.`);
    w('u16be', 'Page size', { kind: 'size', value: v => (v === 1 ? '65,536 bytes' : plural(v, 'byte')), is: 'The whole file is a stack of pages, all of this size. SQLite only ever reads or writes whole pages, like a book you can only photocopy page by page.', change: 'Every page after the first would be looked for in the wrong place, and the database would count as corrupt.', problem: v => (v === 1 || isPageSize(v) ? undefined : 'A page size has to be a power of two between 512 and 65,536.') });
    const mode = v => (v === 1 ? '1, the classic way' : v === 2 ? '2, with a write-ahead log' : v ? `${v}, from the future` : '0, which has no meaning');
    w('u8', 'Version for writing', { value: mode, is: 'How changes are saved. The classic way copies the old page aside first. A write-ahead log collects changes in a second file ending in -wal, so reading and writing can happen at once.', change: 'A number higher than the program knows makes the database read-only.' });
    w('u8', 'Version for reading', { value: mode, is: 'The same question for programs that only want to read.', change: 'A number higher than the program knows means it cannot open the database at all.', problem: v => (v > 2 ? 'No version of SQLite so far can open a database with a number above 2 here.' : undefined) });
    w('u8', 'Reserved space per page', { kind: 'size', value: v => plural(v, 'byte'), is: 'Room left free at the end of every page. Encryption add-ons use it; normally it is 0.', change: 'SQLite would look for the ends of the rows in the wrong place.' });
    w('u8', 'Largest share of an index page', { value: v => `${v} of 255`, is: 'How much of an index page a single entry may fill. It was meant to be adjustable, and never was.', change: 'It has to be 64. Anything else and SQLite refuses the file.', problem: must(64) });
    w('u8', 'Smallest share of an index page', { value: v => `${v} of 255`, is: 'How much of an entry stays on the page when the rest has to move out.', change: 'It has to be 32.', problem: must(32) });
    w('u8', 'Smallest share of a row page', { value: v => `${v} of 255`, is: 'The same for rows of a table.', change: 'It has to be 32.', problem: must(32) });
    w('u32be', 'Change counter', { kind: 'size', value: v => plural(v, 'change'), is: 'Goes up by one with every saved change. Another program that has the database open looks here to see whether what it remembers is out of date.', change: 'Another program might go on working with old data in its memory.' });
    const trusted = f.peek('u32be', 24) === f.peek('u32be', 92); // the rule SQLite itself uses
    w('u32be', 'Number of pages', { kind: 'size', value: v => (v && trusted ? plural(v, 'page') : `${num(v)}, out of date`), is: `How many pages the database has. Multiply by the page size and you get the size of the file.${trusted ? '' : ' An old version of SQLite changed this file later and did not know about this number, so it does not count here.'}`, change: 'SQLite would notice that it does not fit the file.', problem: v => (trusted && isPageSize(db.page) && v * db.page > f.size ? `${num(v)} pages of ${num(db.page)} bytes need ${num(v * db.page)} bytes, but the file has only ${num(f.size)}. ${plural(v * db.page - f.size, 'byte')} missing.` : undefined) });
    const pages = isPageSize(db.page) ? Math.max(trusted ? f.peek('u32be', 28) : 0, Math.floor(f.size / db.page)) : Infinity;
    w('u32be', 'First free page', { kind: 'pointer', value: v => (v ? `page ${num(v)}` : '0, there is none'), is: 'Deleting does not make the file smaller. Emptied pages join a waiting list, and this is where the list starts.', change: 'New rows could be written over pages that are still in use.', problem: v => (v > pages ? `There is no page ${num(v)}: the database has only ${plural(pages, 'page')}.` : undefined) });
    w('u32be', 'Number of free pages', { kind: 'size', value: v => plural(v, 'page'), is: 'How many emptied pages wait to be reused. The VACUUM command gives them back to the disk.', change: 'A check of the database would report a contradiction.', problem: v => (v === db.free.size || pages * db.page > f.size ? undefined : `This says ${plural(v, 'free page')}, but the list of free pages leads to ${num(db.free.size)}.`) });
    w('u32be', 'Structure counter', { kind: 'size', value: v => plural(v, 'change'), is: 'Goes up when a table is added, changed or removed. It tells programs to look at the list of tables again.', change: 'A program might use a plan made for tables that no longer look like that.' });
    w('u32be', 'Structure format', { value: String, is: 'Which features the list of tables may use. 4 is the current one, since 2006. When it opens the file, SQLite looks only at the last of these four bytes.', change: 'If the last byte said more than 4, SQLite would answer “unsupported file format” and not read a single table.', problem: v => ((v & 255) > 4 ? `The last of these bytes says ${v & 255}, and nothing above 4 exists. SQLite answers “unsupported file format” and does not read a single table.` : undefined) });
    w('u32be', 'Suggested memory', { kind: 'size', value: v => (v ? plural(v, 'page') : '0, no suggestion'), is: 'How many pages a program should keep in memory. No longer used.', change: 'Nearly nothing.' });
    w('u32be', 'Self-shrinking', { value: v => (v ? 'on' : 'off'), is: 'Whether the file may shrink by itself when data is deleted. If it is on, extra pages keep track of what is where.', change: 'SQLite would expect bookkeeping pages that do not exist.' });
    w('u32be', 'Text encoding', { value: v => `${v}, ${['not chosen, which counts as UTF-8', 'UTF-8', 'UTF-16, small part first', 'UTF-16, big part first'][v & 3]}`, is: 'How letters are turned into bytes, everywhere in this database. It is decided once, when the first table is created. When it opens the file, SQLite looks only at the last two of these 32 bits.', change: 'If the last two bits named the wrong way, SQLite could not make sense of its own list of tables. It would answer “malformed database schema” and not read a single table.' });
    w('u32be', 'Version number of the app', { value: num, is: 'Free for the program that owns the database. Apps use it to remember which version of their tables this is.', change: 'The app might try to upgrade tables that are up to date.' });
    w('u32be', 'Step-by-step shrinking', { value: v => (v ? 'yes' : 'no'), is: 'Whether shrinking happens bit by bit when asked, instead of at once.', change: 'If self-shrinking is on, the file would shrink only when asked, or no longer wait for that. If it is off, this has to be 0: SQLite would still read every row, but a check of the database would report an error.' });
    w('u32be', 'Owner mark', { kind: 'signature', value: v => (v ? hex(v, 8) : '0, not set'), is: 'A number an app can set to say “this database is mine”. Few do.', change: 'Tools that recognize app files by this number would be misled.' });
    f.field(20, 'Room for the future', b => b.every(x => !x), { kind: 'filler', value: zeros => (zeros ? 'twenty zeros' : 'not only zeros, which is unusual'), is: 'Kept free for ideas that have not come up yet. Until then, SQLite wants to see zeros here.', change: 'Today nothing happens. A future version might read a meaning into it.' });
    w('u32be', 'Counter at last write', { kind: 'check', value: num, is: 'A copy of the change counter. If the two are equal, the page count above can be trusted. If not, an older SQLite wrote the file and did not know about the page count.', change: 'SQLite would distrust the page count and measure the file instead.' });
    w('u32be', 'SQLite version', { value: v => `SQLite ${Math.floor(v / 1e6)}.${Math.floor(v / 1000) % 1000}.${v % 1000}`, is: 'The version of SQLite that last changed the file, with the parts of the number glued together: 3.45.1 becomes 3045001.', change: 'Nothing. It is there for people who hunt bugs.' });
  }

  function varField(f, name, options) {
    const [v, n] = varint(f.bytes, f.pos, options.exact);
    const parts = Array.from(f.bytes.subarray(f.pos, f.pos + n));
    return f.field(n, name, v, {
      ...options,
      bits: n > 1 && n < 9 ? parts.flatMap((b, i) => [
        { bits: String(b >> 7), name: 'More to come?', means: i < n - 1 ? 'yes, read the next byte too' : 'no, this is the last byte' },
        { bits: (b & 127).toString(2).padStart(7, '0'), name: `Part ${i + 1} of the number`, means: String(b & 127) },
      ]) : undefined,
    });
  }
  // The list of tables is special: SQLite reads it on every start and gives up when it does not understand it.
  const LISTED = { type: /^(table|index|view|trigger)$/, sql: /^CREATE (TABLE|VIEW|TRIGGER|INDEX|UNIQUE INDEX|VIRTUAL TABLE) /i };
  const FLEX = 'It is stored in as few bytes as possible: one for numbers up to 127, more only when needed.';

  function cell(f, db, page, owner, n) {
    const at = f.pos, isTable = page.type === 13 || page.type === 5, columns = (owner && owner.columns) || [];
    const isIndex = !isTable && owner && owner.type === 'index', what = isIndex ? 'Index entry' : 'Row';
    let p = at + (page.inner ? 4 : 0);
    let [payload, k] = varint(f.bytes, p); p += k;
    const [rowid, k2] = page.type === 13 ? varint(f.bytes, p, true) : [0, 0]; p += k2;
    if (page.type === 5) return f.group(`Signpost ${n + 1}`, { kind: 'pointer', value: 'where some of the rows are', is: 'A big table is split over many pages. This is a sign saying “rows up to this number are on that page”, so SQLite never has to search them all.', change: 'All rows behind this sign would be out of reach.' }, () => {
      f.u32be('Page to go to', { kind: 'pointer', value: v => `page ${num(v)}`, is: 'The page that holds the rows up to the number that follows.', change: 'SQLite would open the wrong page.' });
      varField(f, 'Highest row number there', { exact: true, kind: 'pointer', value: num, is: `If you look for a row with a higher number, move on to the next sign. ${FLEX}`, change: 'Some rows would no longer be found, although they are there.' });
    });
    const local = localSize(db, payload, isTable), whole = p - at + local + (local < payload ? 4 : 0);
    if (whole > f.left || payload < 1) {
      return f.data(Math.min(4, f.left), 'Unreadable row', { is: 'The page says that a row starts here, but the numbers do not fit on the page.', change: 'Unknown.', problem: `This does not look like a row: it claims to be ${num(payload)} bytes long.` });
    }
    f.group(page.type === 13 ? `Row ${num(rowid)}` : `${what} ${n + 1}`, {
      length: whole, kind: 'data', value: size(whole),
      is: isIndex ? 'An index is like the one in the back of a book: values in alphabetical order, each with the number of the row it came from.' : isTable ? 'One row of the table: first how long it is, then its number, then what type each column has, then the values, one right behind the other.'
        : 'One row of the table. This table was made “without rowid”: its rows have no numbers. They are sorted by the primary key, which is why the key columns are stored first, whatever their place in the definition.',
      change: isIndex ? 'Searches would miss this row, although it is still in the table.' : 'Damage here spoils this row. Its neighbors are not affected.',
    }, () => {
      if (page.inner) f.u32be('Page to go to', { kind: 'pointer', value: v => `page ${num(v)}`, is: 'Everything that sorts before this entry is on that page.', change: 'SQLite would open the wrong page.' });
      varField(f, 'Row size', { kind: 'size', value: v => plural(v, 'byte'), is: `How long the row is, without this number and the next. ${FLEX}`, change: 'SQLite would read part of a neighboring row as if it belonged to this one, or report corruption.' });
      if (page.type === 13) varField(f, 'Row number', { exact: true, kind: 'pointer', value: num, is: 'Every row has a number of its own, and rows are kept in this order. That is why finding a row by number is so fast.', change: 'The row would answer to a different number, and be filed in the wrong place.' });
      const start = f.pos, localEnd = start + local;
      const headerSize = varField(f, 'Size of the type list', { kind: 'size', value: v => plural(v, 'byte'), is: 'How long the list of column types is, counting this byte. The values start right after it.', change: 'All values in this row would be read from the wrong place.' });
      const codes = [], listEnd = Math.min(start + headerSize, localEnd);
      let total = 0;
      for (let p = f.pos; p < listEnd; p += varint(f.bytes, p)[1]) total++;
      // A row may have fewer values than the table has columns (some were added later). More means the statement
      // was not understood. Then no value gets a column name.
      const named = isIndex ? total === columns.length + (owner.endsWithRow ? 1 : 0) : total <= columns.length;
      const isRow = i => isIndex && owner.endsWithRow && i === total - 1; // a column may also be called “row number”
      const nameOf = i => (isRow(i) ? 'row number' : named ? columns[i] : `item ${i + 1}`);
      while (f.pos < listEnd) {
        const i = codes.length;
        codes.push(varField(f, `Type of ${nameOf(i)}`, {
          kind: 'setting', value: v => { const [kind, bytes] = serial(v); return `${v}, ${kind}${bytes ? ` in ${plural(bytes, 'byte')}` : ''}`; },
          is: 'One number says both what the value is and how long it is. For text, take away 13 and halve it. Each row lists its own types, so in SQLite a column can hold a number in one row and a word in the next.',
          change: 'The value would be read as something else, and every value after it would shift.',
        }));
      }
      codes.forEach((code, i) => {
        const [kind, bytes] = serial(code), column = nameOf(i);
        const here = Math.min(bytes, localEnd - f.pos);
        if (!bytes || here <= 0) return;
        const value = here === bytes ? readValue(db, f.pos, code) : kind === 'text' ? decode(f.bytes.subarray(f.pos, f.pos + here), db.encoding) : undefined;
        const said = typeof value === 'string' ? quote(value, 80) : typeof value === 'number' || typeof value === 'bigint' ? (kind === 'whole number' ? num(value) : String(value)) : size(bytes);
        const start = !named ? column : `column “${column}”`, isList = !!owner && !owner.type;
        f.field(here, `Value of ${column}`, value, {
          kind: kind === 'text' ? 'text' : isRow(i) ? 'pointer' : 'data', value: said,
          says: `${here === 1 ? 'This byte is' : `These ${num(here)} bytes are`} ${isRow(i) ? 'the number of the row to look up' : `the value in ${start}`}: ${said}${here < bytes ? ' … (continues on another page)' : ''}.`,
          is: { text: 'Plain text, written straight into the file without quotes or an end mark. The type list says where it stops.', 'whole number': `A whole number in ${plural(bytes, 'byte')}. SQLite picks the smallest size that fits, so small numbers cost little, even in a column of large ones.`, 'number with decimals': 'A number with a decimal point takes 8 bytes: one part for the digits, one for the position of the point. The same format is used by nearly every program and processor.', 'raw bytes': 'Bytes that SQLite stores without asking what they mean: a small picture, for example.' }[kind],
          change: isList ? 'SQLite reads this list every time it opens the file. A single wrong letter is often enough to make it call the whole database malformed.'
            : `You would read a different ${kind === 'text' ? 'word' : 'value'}. SQLite keeps no checksum for rows, so it hands out the changed one without a warning.`,
          problem: isList && named && typeof value === 'string' && LISTED[column] && !LISTED[column].test(value) ? `This is not a ${column === 'sql' ? 'command' : 'word'} SQLite would have written here. It usually calls such a database malformed and does not open it.` : undefined,
        });
      });
      if (local < payload) {
        f.pos = localEnd;
        f.u32be('Continuation page', { kind: 'pointer', value: v => `page ${num(v)}`, is: 'The row is too long for one page. The rest is on this one.', change: 'The end of the row would be replaced by something unrelated.' });
      }
    });
  }

  function freeBlocks(f, db, first, start, end) {
    let at = first, guard = 0;
    while (at && start + at + 4 <= end && guard++ < 1000) {
      f.pos = start + at;
      const n = f.peek('u16be', f.pos + 2), next = f.peek('u16be');
      if (n < 4 || f.pos + n > end) return;
      f.group('Deleted space', { kind: 'filler', value: size(n), is: 'A row used to be here. Deleting it only marked the space as free: the first four bytes were overwritten, and the rest stays until something new needs the room.', change: 'Nothing you would see in the database.' }, () => {
        f.u16be('Next deleted space', { kind: 'pointer', value: v => (v ? `at byte ${num(v)} of this page` : '0, this is the last one'), is: 'The gaps on a page form a chain. Each one points at the next.', change: 'SQLite might write a new row over an existing one.' });
        f.u16be('Size of this space', { kind: 'size', value: v => plural(v, 'byte'), is: 'How much room there is for something new.', change: 'SQLite might write a new row over an existing one.' });
        if (n > 4) {
          const left = (decode(f.bytes.subarray(f.pos, f.pos + n - 4), 'latin1').match(/[A-Za-z][A-Za-z ,.'-]{3,}/g) || []).join(' … ');
          f.data(n - 4, 'What was deleted', { kind: 'filler', value: left ? `you can still read ${quote(left)}` : size(n - 4), says: left ? `This was deleted, but you can still read it: ${quote(left)}.` : undefined, is: 'Deleted is not erased. Anyone who opens the file can still find it. The VACUUM command, or the secure_delete setting, really removes it.', change: 'Nobody would notice. No table refers to these bytes any more.' });
        }
      });
      if (next <= at) return;
      at = next;
    }
  }

  function treePage(f, db, n) {
    const page = pageInfo(db, n), start = pageStart(db, n), end = start + db.usable, owner = db.owners.get(n);
    f.pos = page.at;
    f.u8('Page type', { kind: 'signature', value: v => `${v}, ${PAGE_TYPES[v]}`, is: 'Which of four kinds of page this is. Pages with rows and pages with signposts look alike, except for this number.', change: 'SQLite would read rows as signposts, or stop and say the database is malformed.' });
    const free = f.u16be('First deleted space', { kind: 'pointer', value: v => (v ? `at byte ${num(v)} of this page` : '0, nothing was deleted here'), is: 'Where a row was deleted from the middle of the page, a gap remains. This points at the first one, so that new rows can fill it.', change: 'New rows could be written over existing ones.' });
    f.u16be('Number of rows', { kind: 'size', value: num, is: 'How many rows or signposts are on this page, and so how many two-byte positions follow below.', change: 'Rows at the end of the list would disappear, or garbage would show up as rows.' });
    const top = f.u16be('Where the rows begin', { kind: 'pointer', value: v => `byte ${num(v || 65536)} of this page`, is: 'Rows are filled in from the bottom of the page upwards, while the list of positions grows from the top down. When the two meet, the page is full.', change: 'New rows might overwrite old ones.' });
    f.u8('Size of scattered crumbs', { kind: 'size', value: v => plural(v, 'byte'), is: 'Gaps of one to three bytes are too small to keep track of. This only counts them, and when there are too many, the page is tidied up.', change: 'The page would be tidied too early or too late.' });
    if (page.inner) f.u32be('Page for everything above', { kind: 'pointer', value: v => `page ${num(v)}`, is: 'If no signpost on this page fits, the row you want must be on that last page.', change: 'The end of the table would be out of reach.' });
    if (page.count) {
      f.repeat(page.count, 2, 'Positions of the rows', { kind: 'pointer', value: plural(page.count, 'position'), is: 'One position for each row, in sorted order.', change: 'A wrong position leads to a wrong row.' }, i => ({
        name: `Position of row ${i + 1}`, type: 'u16be', raw: page.cells[i] - start, value: `byte ${num(page.cells[i] - start)} of this page`,
        is: 'Where on the page the row starts. The positions are sorted; the rows themselves may lie in any order. To put a row in between, only these two-byte numbers have to move.', change: 'SQLite would start reading in the middle of a row and get nonsense.',
      }));
    }
    const listEnd = f.pos, body = start + (top || 65536);
    if (body > listEnd && body <= end) f.data(body - listEnd, 'Room for more', { kind: 'filler', value: `${size(body - listEnd)} free`, is: 'Space between the list of positions and the rows. The next row goes at the bottom of it.', change: 'Nothing, as long as it is empty. But it is not always clean: old data can be left here.' });
    page.cells.forEach((at, i) => { if (at >= listEnd && at < end) { f.pos = at; cell(f, db, page, owner, i); } });
    freeBlocks(f, db, free, start, end);
  }

  // What a page is when it is not part of a table or index. Checked in this order.
  const MAP = { 1: 'the first page of a table or index', 2: 'a free page', 3: 'the start of a long value', 4: 'a later part of a long value', 5: 'a page inside a table or index' };
  function role(db, n) {
    const lock = 2 ** 30 / db.page + 1, step = Math.floor(db.usable / 5) + 1, isMap = k => db.shrinks && k > 1 && (k - 2) % step === 0;
    if (db.owners.has(n)) return 'tree';
    if (n === lock) return 'lock';
    if (isMap(n) || (n === lock + 1 && isMap(lock))) return 'map';
    return db.free.has(n) ? 'free' : db.overflow.has(n) ? 'overflow' : 'unclaimed';
  }
  function otherPage(f, db, n, kind) {
    const rest = (name, is, change) => f.left && f.data(f.left, name, { kind: 'filler', is, change });
    if (kind === 'free') return rest('Free page', 'This page was emptied and waits to be used again. Its old contents are often still readable. A few numbers at the start link it to the next free page.', 'Usually nothing.');
    if (kind === 'lock') return rest('Page for locking', 'Programs that share a database lock single bytes in this page to say who is reading and who is writing. The bytes themselves are never used.', 'Nothing. No data is ever stored here.');
    if (kind === 'unclaimed') return rest('Unclaimed page', 'No table, index or list in this file refers to this page, so Bytetour cannot say what it is for.', 'It depends on what the page is.');
    if (kind === 'overflow') {
      f.u32be('Next page of this value', { kind: 'pointer', value: v => (v ? `page ${num(v)}` : '0, this is the last one'), is: 'A value too long for one page continues on others. Each names the next.', change: 'The rest of the value would be lost.' });
      return f.data(f.left, 'Rest of a long value', { is: 'The continuation of a value that did not fit in its row, followed by old bytes if it ends before the page does.', change: 'A small part of one value changes, and SQLite hands it out without a warning.' });
    }
    const from = f.pos, count = Math.min(Math.floor(db.usable / 5), Math.ceil(f.size / db.page) - n);
    if (count > 0) f.repeat(count, 5, 'Notes about other pages', { kind: 'pointer', value: plural(count, 'note'), is: 'One note of five bytes for each page that follows.', change: 'The database could no longer shrink safely.' }, i => {
      const type = f.peek('u8', from + 5 * i), up = f.peek('u32be', from + 5 * i + 1);
      return {
        name: `Note about page ${num(n + 1 + i)}`, value: `${MAP[type] || 'nothing noted'}${up ? `, belongs to page ${num(up)}` : ''}`,
        is: 'The first byte says what kind of page it is, the other four which page points at it. To shrink the file, SQLite moves pages from the end into gaps, and must then correct whoever pointed at them.',
        change: 'When that page is moved, SQLite would correct the wrong place.',
      };
    });
    rest('Unused notes', 'Room for notes about pages that do not exist yet.', 'Nothing.');
  }
  const ROLES = { lock: 'for locking', map: 'bookkeeping', free: 'free', overflow: 'rest of a long value', unclaimed: 'unclaimed' };

  bytetour.format({
    id: 'sqlite', name: 'SQLite database', wall: 25,
    match: f => f.peekText(15, 0) === 'SQLite format 3',
    parse(f) {
      const p = f.peek('u16be', 16);
      const db = { bytes: f.bytes, page: p === 1 ? 65536 : p, encoding: ENCODINGS[f.peek('u32be', 56) & 3] || 'utf-8', owners: new Map(), overflow: new Map(), free: new Set(), shrinks: f.peek('u32be', 52) > 0 };
      db.usable = db.page - (f.peek('u8', 20) || 0);
      for (let trunk = f.peek('u32be', 32), { free } = db; trunk && !free.has(trunk) && f.peek('u32be', pageStart(db, trunk)) !== undefined;) {
        free.add(trunk);
        const at = pageStart(db, trunk), count = Math.min(f.peek('u32be', at + 4) || 0, db.page / 4);
        for (let i = 0; i < count; i++) free.add(f.peek('u32be', at + 8 + 4 * i));
        trunk = f.peek('u32be', at);
      }
      f.group('Database header', { kind: 'setting', value: '100 bytes about the whole file', is: 'The first hundred bytes describe the whole database: how big its pages are, how text is written, how often it was changed.', change: 'Most of these numbers must be right, or SQLite does not open the file.' }, () => header(f, db));
      if (!isPageSize(db.page)) return f.data(f.left, 'Pages', { is: 'The rest of the database. Without a valid page size, it cannot be divided into pages.', change: 'Unknown.' });
      const items = readSchema(db);
      const tables = items.filter(x => x.type === 'table');
      // rows is left out when we cannot be sure: better no number than a wrong one.
      f.facts.list = tables.map(x => ({ name: x.name, ...(x.rows !== undefined ? { rows: x.rows } : { note: /^CREATE VIRTUAL TABLE /i.test(x.sql) ? 'virtual table' : 'cannot be counted' }) }));
      f.facts.summary = `${plural(tables.length, 'table')} on ${plural(Math.max(1, Math.floor(f.size / db.page)), 'page')} of ${size(db.page)}.${f.peek('u8', 19) === 2 ? ' The newest changes may still be in a separate file ending in -wal.' : ''}`;
      const stated = f.peek('u32be', 24) === f.peek('u32be', 92) ? f.peek('u32be', 28) : 0;
      for (let n = 1; f.left; n++) {
        const length = pageStart(db, n) + db.page - f.pos, owner = db.owners.get(n), info = pageInfo(db, n), kind = role(db, n);
        if (length > f.left && n > 1 && n > stated) { // all pages are there, so this is no damage
          f.data(f.left, 'Bytes after the last page', { kind: 'filler', is: 'Too few bytes for a page. The database is complete without them, and SQLite ignores them.', change: 'Nothing. No page includes these bytes.' });
          return;
        }
        if (length > f.left) { f.data(length, `Page ${num(n)}`, {}); return; }
        const what = n === 1 && owner ? owner.name : owner ? `${owner.type} “${owner.name}”` : ROLES[kind];
        f.lazy(length, `Page ${num(n)}: ${what}`, {
          kind: owner || kind === 'overflow' ? 'data' : kind === 'map' ? 'pointer' : 'filler', says: owner ? `No row uses this spot on page ${num(n)}.` : undefined, value: owner && info ? PAGE_TYPES[info.type] : what,
          is: n === 1 ? 'The list of tables is itself a table, and it always starts on page 1. Each of its rows holds the command that created a table, word for word.' : owner ? `This page belongs to the ${owner.type} “${owner.name}”. The bytes you point at are not used by any row right now.` : 'This page holds no rows.',
          change: 'Each page stands alone. Damage to this one leaves the others readable.',
        }, g => (owner && info ? treePage(g, db, n) : otherPage(g, db, n, kind)));
      }
    },
    tour: [
      ['Name of the format', 'Probably the most used database there is', 'According to its makers, it is in every Android phone, every iPhone and every major browser. A whole database is a single file, and it begins with its own name.'],
      ['Page size', 'A book of equal pages', 'Nothing in this file is ever read in smaller pieces than a page. Page 1 starts at the very first byte and includes this header.'],
      ['Value of sql', 'The database describes itself', 'There is no secret list of tables. The command that created each one is stored as text, and SQLite reads it again every time it opens the file.'],
      ['Positions of the rows', 'Sorting without moving', 'Rows stay where they were written. Only this list of two-byte positions is kept in order. Moving a number is cheaper than moving a row.'],
      ['Type of name', 'One number, two answers', 'What is it, and how long is it? For text, subtract 13 and halve. This is why SQLite does not care how you declared the column.'],
      ['Page 2* > Value of *', 'Your data, in plain sight', 'No encryption, no checksum. Flip a bit and the word changes, and SQLite hands it out without a warning.'],
      ['What was deleted', 'Deleted is not erased', 'This row was removed with DELETE. SQLite only took it off the list. Think of it the next time you sell a phone.'],
    ],
  });
})();
