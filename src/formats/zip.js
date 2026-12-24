// Author: Minakus
// ZIP. Specification: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
(function () {
  'use strict';
  const { num, plural, hex, quote, size, crc32, inflate, decode } = bytetour;

  const LOCAL = 0x04034b50, CENTRAL = 0x02014b50, END = 0x06054b50, DESCRIPTOR = 0x08074b50;
  const END64 = 0x06064b50, LOCATOR64 = 0x07064b50, SIGNED = 0x05054b50;
  const METHODS = { 0: 'stored as is, not squeezed', 8: 'deflate, the usual one', 9: 'deflate64', 12: 'bzip2', 14: 'LZMA', 93: 'Zstandard', 95: 'XZ', 99: 'encrypted with AES' };
  const SYSTEMS = { 0: 'DOS or Windows', 3: 'Unix, Linux or macOS', 7: 'classic Mac OS', 10: 'Windows NT', 19: 'macOS' };
  const EXTRAS = { 1: 'sizes in long form (ZIP64)', 0x000a: 'exact Windows times', 0x5455: 'exact time in universal time', 0x7875: 'Unix owner numbers', 0x9901: 'AES encryption details' };
  const MAX_CHECK = 256 * 1048576; // do not unpack endlessly for a checksum
  const bin = (v, n) => v.toString(2).padStart(n, '0');
  const mark = (letters, is, change) => ({ kind: 'signature', value: `“PK” and the numbers ${letters}`, is: `PK are the initials of Phil Katz, who designed ZIP together with Gary Conway in 1989. ${is}`, change });

  // Four bytes of FF mean “the real number is in the ZIP64 detail”. Many programs always write it that way, NumPy for one.
  const ELSEWHERE = 0xffffffff;
  function resolve(f, sizes, at, length) {
    const out = { ...sizes, wide: false };
    for (let end = at + length; at + 4 <= end;) {
      const id = f.peek('u16le', at), stop = at + 4 + f.peek('u16le', at + 2);
      at += 4;
      if (id === 1) {
        out.wide = true;
        for (const key of ['full', 'packed', 'start']) if (out[key] === ELSEWHERE && at + 8 <= stop) { out[key] = f.peek('u64le', at); at += 8; }
      }
      at = stop;
    }
    return out;
  }

  // Read the central directory first: it is the authority on where files are and how long.
  function index(f) {
    const found = new Map(), entries = [];
    let end = f.size - 22;
    while (end >= 0 && end > f.size - 65558 && f.peek('u32le', end) !== END) end--;
    if (end < 0 || f.peek('u32le', end) !== END) return { found, entries, shift: 0 };
    let at = f.peek('u32le', end + 16), count = f.peek('u16le', end + 10);
    if (f.peek('u32le', end - 20) === LOCATOR64) {
      const record = f.peek('u64le', end - 12);
      if (f.peek('u32le', record) === END64) { count = f.peek('u64le', record + 32); at = f.peek('u64le', record + 48); }
    }
    // Something glued in front, such as another ZIP? Then every place is counted from where this ZIP begins.
    const length = f.peek('u32le', end + 12), gap = end - length - at;
    const shift = gap > 0 && length !== ELSEWHERE && count && f.peek('u32le', at + gap) === CENTRAL ? gap : 0;
    at += shift;
    const directory = at;
    while (at < end && f.peek('u32le', at) === CENTRAL && f.peek('u32le', at + 42) !== undefined) {
      const nameLength = f.peek('u16le', at + 28), extra = f.peek('u16le', at + 30), comment = f.peek('u16le', at + 32);
      const x = resolve(f, { crc: f.peek('u32le', at + 16), packed: f.peek('u32le', at + 20), full: f.peek('u32le', at + 24), start: f.peek('u32le', at + 42) }, at + 46 + nameLength, extra);
      x.start += shift;
      x.method = f.peek('u16le', at + 10);
      x.name = decode(f.bytes.subarray(at + 46, at + 46 + nameLength));
      found.set(x.start, x); entries.push(x);
      at += 46 + nameLength + extra + comment;
    }
    // Complete: every promised entry was read and every file is where it should be.
    const complete = entries.length === count && entries.every(x => f.peek('u32le', x.start) === LOCAL);
    return { found, entries, directory, end, complete, shift, length: at - directory };
  }

  // Fields that appear both in front of a file and in the directory.
  function common(f, copy, own, twin) {
    const again = copy ? 'The second copy of what is also written in front of the file itself. ' : '';
    const info = {};
    const twins = key => (twin && !(info.flags & 8) && !own.blank && twin[key] !== own[key]
      ? 'The two copies disagree: the directory at the end of the ZIP says something else. One of them is damaged, or someone edited the ZIP carelessly. Different programs may trust different copies.' : undefined);
    f.u16le('Version needed', { value: v => ((v & 255) / 10).toFixed(1), is: `${again}The oldest ZIP version that can unpack this file. 2.0 is enough for nearly everything.`, change: 'Set it too high and old programs refuse a file they could in fact have opened.' });
    info.flags = f.u16le('Switches', {
      value: v => [v & 1 && 'encrypted', v & 8 && 'sizes come later', v & 2048 && 'name in Unicode'].filter(Boolean).join(', ') || (v ? 'only rarely used ones are on' : 'all off'),
      is: `${again}Sixteen yes-or-no switches, most of them unused.`,
      bits: v => [
        { bits: bin(v >> 12, 4), name: 'Reserved', means: 'not used' },
        { bits: bin((v >> 11) & 1, 1), name: 'Unicode name?', means: v & 2048 ? 'yes, any alphabet works' : 'no, plain letters or an old local alphabet' },
        { bits: bin((v >> 4) & 127, 7), name: 'Rare features', means: 'patches and strong encryption' },
        { bits: bin((v >> 3) & 1, 1), name: 'Sizes written afterwards?', means: v & 8 ? 'yes, they follow the data' : 'no, they are right here' },
        { bits: bin((v >> 1) & 3, 2), name: 'Effort', means: 'how hard the packer tried' },
        { bits: bin(v & 1, 1), name: 'Encrypted?', means: v & 1 ? 'yes, you need the password' : 'no' },
      ],
      change: 'Turn on the last switch and programs ask for a password that does not exist.',
    });
    info.method = f.u16le('Method', { problem: () => twins('method'), value: v => `${v}, ${METHODS[v] || 'one Bytetour does not know'}`, is: `${again}How the file was squeezed. Photos and videos are often just stored, because they are compressed already.`, change: 'The program would unpack with the wrong recipe and report damaged data.' });
    f.u16le('Time', {
      value: v => `${String(v >> 11).padStart(2, '0')}:${String((v >> 5) & 63).padStart(2, '0')}:${String((v & 31) * 2).padStart(2, '0')}`,
      is: `${again}When the file was last changed. Hours, minutes and seconds share two bytes. The seconds got only 5 bits, which count to 31, so they are stored halved: a ZIP can only record even seconds.`,
      bits: v => [
        { bits: bin(v >> 11, 5), name: 'Hour', means: String(v >> 11) }, { bits: bin((v >> 5) & 63, 6), name: 'Minute', means: String((v >> 5) & 63) },
        { bits: bin(v & 31, 5), name: 'Half seconds', means: `${v & 31}, so ${(v & 31) * 2} seconds` },
      ],
      change: 'The unpacked file would show a different time. Nothing else depends on it.',
    });
    f.u16le('Date', {
      value: v => `${(v >> 9) + 1980}-${String((v >> 5) & 15).padStart(2, '0')}-${String(v & 31).padStart(2, '0')}`,
      is: `${again}The day the file was last changed, in the format DOS used. Years are counted from 1980, so no file in a ZIP can be older than that.`,
      bits: v => [
        { bits: bin(v >> 9, 7), name: 'Years since 1980', means: `${v >> 9}, so ${(v >> 9) + 1980}` }, { bits: bin((v >> 5) & 15, 4), name: 'Month', means: String((v >> 5) & 15) },
        { bits: bin(v & 31, 5), name: 'Day', means: String(v & 31) },
      ],
      change: 'The unpacked file would show a different date. The seven bits for the year run out in 2107.',
    });
    info.crc = f.u32le(copy ? 'Checksum, second copy' : 'Checksum', {
      kind: 'check', value: v => (!copy && info.flags & 8 && !v ? 'zero for now, the real one follows the data' : hex(v, 8)),
      is: `${again}A fingerprint of the original file, before it was squeezed. After unpacking, the program calculates it again and compares.`,
      change: 'The file would unpack perfectly, and the program would still warn you that it is corrupt.', problem: () => twins('crc'),
    });
    info.packed = f.u32le('Packed size', { kind: 'size', value: v => (!copy && info.flags & 8 && !v ? 'zero for now, the real one follows the data' : v === ELSEWHERE ? 'not here, see the extra details' : plural(v, 'byte')), is: `${again}How much room the file takes inside the ZIP.`, change: 'The program would stop unpacking too early, or run into the next file.', problem: () => twins('packed') });
    info.full = f.u32le('Original size', { kind: 'size', value: v => (!copy && info.flags & 8 && !v ? 'zero for now, the real one follows the data' : v === ELSEWHERE ? 'not here, see the extra details' : plural(v, 'byte')), is: `${again}How large the file is after unpacking. Programs use it for the progress bar and to check for free space first.`, change: 'You would see the wrong size in the file list, and a warning after unpacking.', problem: () => twins('full') });
    info.nameLength = f.u16le('Name length', { kind: 'size', value: v => plural(v, 'byte'), is: `${again}How long the file name is. It counts bytes, not letters: é or 日 take more than one.`, change: 'The name would be cut short or swallow what follows it, and everything after it would slip out of place.' });
    info.extraLength = f.u16le('Extra length', { kind: 'size', value: v => (v ? plural(v, 'byte') : '0, there are no extra details'), is: 'How much room the optional details after the name take.', change: 'The program would look for the next part in the wrong place.' });
    return info;
  }

  function nameField(f, info, copy, twin) {
    // shortcut: names without the Unicode switch are read as UTF-8, add code page 437 if someone meets an old ZIP with accents
    if (!info.nameLength) return '';
    return f.text(info.nameLength, copy ? 'File name, second copy' : 'File name', {
      problem: v => (twin && twin.name !== v ? `The two copies disagree: the directory calls this file ${quote(twin.name)}. Careful programs refuse to unpack it.` : undefined),
      is: `${copy ? 'The same name as in front of the file. This is the copy your file manager lists. ' : ''}The name, with its folders separated by slashes. A ZIP has no real folders: they exist only because names contain them.`,
      change: copy ? 'The list would show a different name than the one stored next to the data.' : 'Most programs would not notice: they believe the copy at the end of the ZIP.',
    });
  }

  function extras(f, length, info, copy) {
    if (!length) return;
    f.group('Extra details', { length, kind: 'setting', value: size(length), is: 'Room for things the original format forgot, such as exact times. Each detail carries a number and a length, so programs skip what they do not know.', change: 'Usually harmless.' }, () => {
      while (f.left >= 4) {
        const id = f.u16le('Detail type', { kind: 'signature', value: v => `${hex(v, 4)}, ${EXTRAS[v] || 'not known to Bytetour'}`, is: 'Which kind of detail follows.', change: 'Programs would skip this detail.' });
        const n = f.u16le('Detail length', { kind: 'size', value: v => plural(v, 'byte'), is: 'How long the detail is.', change: 'The details after it would be misread.' });
        if (id === 1) {
          const wide = [['Original size, long form', info.full], ['Packed size, long form', info.packed], ['Where the file starts, long form', copy ? info.start : 0]];
          let left = n;
          for (const [name, short] of wide) {
            if (short !== ELSEWHERE || left < 8) continue;
            f.u64le(name, { kind: name.startsWith('Where') ? 'pointer' : 'size', value: v => (name.startsWith('Where') ? `byte ${num(v)}` : plural(v, 'byte')), is: 'Eight bytes instead of four, so it can go past 4 GB. Some programs always write sizes this way, even for tiny files, because they cannot know in advance how large the file will be.', change: 'The program would read too much or too little, just as with the short form.' });
            left -= 8;
          }
          if (left) f.data(left, 'Rest of the detail', { kind: 'setting', is: 'More of the same detail, such as the number of the disk.', change: 'Usually nothing.' });
        } else if (n) f.data(n, 'Detail', { is: `This holds ${EXTRAS[id] || 'something only the program that wrote it understands'}.`, change: 'The file itself is not affected.', kind: 'setting' });
      }
    });
  }

  function localFile(f, zip) {
    const start = f.pos, twin = zip.found.get(start);
    const n = f.peek('u16le', start + 26), name = twin ? twin.name : decode(f.bytes.subarray(start + 30, start + 30 + (n || 0)));
    f.group(`File: ${name || 'without a name'}`, { kind: 'data', value: 'one packed file', is: 'Each file sits in the ZIP behind its own small header. You could cut this part out, and it would still know its name, date and size.', change: 'Damage here ruins only this one file. The others can still be unpacked.' }, () => {
      f.field(4, 'File marker', undefined, mark('3 and 4', 'With 3 and 4 behind them, they mean: here comes a file.', 'The directory at the end would point here, but the program would not find a file and would report damage. A repair tool, which looks for these marks, would miss it.'));
      const own = resolve(f, { crc: f.peek('u32le', start + 14), packed: f.peek('u32le', start + 18), full: f.peek('u32le', start + 22) }, start + 30 + (n || 0), f.peek('u16le', start + 28) || 0);
      own.blank = !own.crc && !own.packed && !own.full; // left empty: the directory knows
      own.method = f.peek('u16le', start + 8);
      const info = common(f, false, own, twin);
      nameField(f, info, false, twin);
      extras(f, info.extraLength, info, false);
      const later = info.flags & 8, marks = [LOCAL, CENTRAL, END64, END];
      const lands = at => zip.found.has(at) || at === zip.directory || marks.includes(f.peek('u32le', at));
      // Trust the directory, unless only the size in front leads to the next part.
      let { packed, crc, full } = twin && (zip.complete || later || own.blank || lands(f.pos + twin.packed) || !lands(f.pos + own.packed)) ? twin : own;
      if (later && !twin) { // no directory to ask: look for the next mark
        packed = 0;
        while (f.pos + packed < f.size && ![DESCRIPTOR, ...marks].includes(f.peek('u32le', f.pos + packed))) packed++;
      }
      const method = twin ? twin.method : info.method, squeezed = method !== 0;
      const unchecked = info.flags & 1 || ![0, 8].includes(method) || (later && !twin);
      if (!packed && twin && !squeezed && twin.crc) f.problem(`This file is empty, but its checksum is ${hex(twin.crc, 8)}. For an empty file it has to be zero.`);
      if (packed) {
        const from = f.pos;
        f.data(packed, squeezed ? 'Squeezed file' : 'File contents', {
          value: `${size(packed)}${squeezed && full ? `, down from ${size(full)}` : ''}${unchecked ? ', not checked' : ''}`,
          is: `${unchecked ? 'Bytetour cannot unpack this one, so it does not know whether the contents are intact. ' : ''}${squeezed ? 'The contents, squeezed. Repeated passages are replaced by “go back this far and copy this much”, and common letters get shorter codes than rare ones.' : 'The contents, exactly as they were. For a text file, you can read them in the column on the right.'}`,
          change: squeezed ? 'Everything after the changed spot unpacks to something else, or unpacking stops. The checksum gives it away.' : 'Exactly that one byte of the file changes. The checksum notices.',
          verify: async () => {
            const body = f.bytes.subarray(from, from + packed);
            if (unchecked) return;
            const { whole, got, sum: real } = squeezed ? await inflate(body, { sumOf: crc32, limit: MAX_CHECK }) : { whole: true, got: packed, sum: crc32(body) };
            if (!whole) return 'This file cannot be unpacked: the squeezed data is damaged.';
            if (got < MAX_CHECK && real !== crc && !(twin && !later && real === own.crc)) return `The checksum does not match. The ZIP says ${hex(crc, 8)}, but the unpacked contents add up to ${hex(real, 8)}. The contents or the checksum were changed after packing.`;
          },
        });
      }
      const marked = f.peek('u32le') === DESCRIPTOR, after = f.pos + (marked ? 8 : 4);
      const size64 = lands(after + 16) ? !lands(after + 8) : own.wide && !lands(after + 8), long = size64 ? 'u64le' : 'u32le';
      if (later && (marked || (twin && !lands(f.pos)))) f.group('Sizes, written afterwards', { kind: 'size', value: 'checksum and sizes', is: 'The packing program wrote this ZIP in one go, without turning back. It could not know the sizes in advance, so it left zeros in front and put the real numbers here.', change: 'Most programs use the copy in the directory and never look here.' }, () => {
        if (marked) f.field(4, 'Sizes marker', undefined, mark('7 and 8', 'Here they introduce the late numbers. The mark is optional and many programs add it to be safe.', 'Repair tools would have a harder time.'));
        f.u32le('Checksum, written afterwards', { kind: 'check', value: v => hex(v, 8), is: 'The fingerprint of the original file, known only after all of it had been read.', change: 'Programs that read the ZIP as a stream would report damage.' });
        f[long]('Packed size, written afterwards', { kind: 'size', value: v => plural(v, 'byte'), is: 'How many squeezed bytes there turned out to be.', change: 'Programs that read the ZIP as a stream would lose their place.' });
        f[long]('Original size, written afterwards', { kind: 'size', value: v => plural(v, 'byte'), is: 'How many bytes went into the packer.', change: 'A mismatch warning after unpacking.' });
      });
    });
  }

  function entry(f, list, real) {
    const n = f.peek('u16le', f.pos + 28), name = decode(f.bytes.subarray(f.pos + 46, f.pos + 46 + (n || 0)));
    f.group(`Directory entry: ${name}`, { kind: 'pointer', value: 'one line in the table of contents', is: 'Everything about the file once more, plus the place where it starts. It is written twice on purpose. The copy in front lets a program unpack while the ZIP is still downloading. The copy here lets it list a thousand files by reading only the end.', change: 'The file would vanish from the list, although its data is still in the ZIP.' }, () => {
      f.field(4, 'Entry marker', undefined, mark('1 and 2', 'With 1 and 2 behind them, they mean: a line in the table of contents.', 'The program would think the directory ends here and lose this file and all after it.'));
      f.u16le('Maker', { value: v => `ZIP version ${((v & 255) / 10).toFixed(1)} on ${SYSTEMS[v >> 8] || 'an unlisted system'}`, is: 'The first byte is the ZIP version, the second the operating system. It matters because each system has its own idea of file permissions.', change: 'File permissions might be misread.' });
      const info = common(f, true, {});
      const commentLength = f.u16le('Comment length', { kind: 'size', value: v => plural(v, 'byte'), is: 'How long the comment for this one file is. Hardly anyone writes one.', change: 'The next entry would be looked for in the wrong place.' });
      f.u16le('Disk number', { kind: 'pointer', value: v => `${v}, ${v ? 'a later disk' : 'the first and only disk'}`, is: 'From the time of floppy disks, when a large ZIP was spread over a stack of them. This says which one to insert.', change: 'The program would ask for a disk that does not exist.' });
      f.u16le('Text hint', { value: v => (v & 1 ? 'probably text' : 'not marked as text'), is: 'The packer’s guess whether the file is plain text, for systems that need to convert line endings.', change: 'Almost nothing uses it any more.' });
      f.u32le('Permissions', { value: v => (v >>> 16 ? `Unix mode ${((v >>> 16) & 0o7777).toString(8)}` : v & 16 ? 'a folder' : 'nothing special'), is: 'Who may read, change or run the file after unpacking. The upper two bytes are for Unix, the lowest for DOS.', change: 'A program might no longer be allowed to run after unpacking.' });
      info.start = f.u32le('Where the file starts', { kind: 'pointer', value: v => (v === ELSEWHERE ? 'not here, see the extra details' : `byte ${num(v)}`), is: 'The signpost that makes ZIP fast. To unpack one file out of thousands, a program jumps straight to this place.', change: 'The program would land in the middle of something else, find no file marker there and give up on this file.', problem: v => (f.peek('u32le', real ? real.start : v) === LOCAL ? undefined : 'There is no file at that place. Either this number is damaged or bytes were added or lost before it.') });
      nameField(f, info, true);
      extras(f, info.extraLength, info, true);
      if (commentLength) f.text(commentLength, 'Comment', { is: 'A note about this file.', change: 'Only the note changes.' });
      list.push({ name, size: real ? real.full : info.full });
    });
  }

  function theEnd(f, zip) {
    f.group('End of the directory', { kind: 'pointer', value: 'the way in', is: 'Programs start reading a ZIP here, at the very end, and follow the signposts back. That is also why you can glue a ZIP onto a picture and both keep working.', change: 'Without this part, most programs say “not a ZIP file”, even if every file inside is intact.' }, () => {
      f.field(4, 'End marker', undefined, mark('5 and 6', 'With 5 and 6 behind them, they mark the end, where every program begins.', 'The program could not find the way in and would call the file broken.'));
      f.u16le('Number of this disk', { kind: 'pointer', value: v => `number ${v}`, is: 'Another leftover from ZIPs on several floppy disks.', change: 'Some programs would ask for the missing disks.' });
      f.u16le('Disk with the directory', { kind: 'pointer', value: v => `number ${v}`, is: 'The disk on which the directory starts.', change: 'Some programs would ask for the missing disks.' });
      f.u16le('Number of entries on this disk', { kind: 'size', value: num, is: 'How many files are listed on this disk.', change: 'Strict programs compare it with the total and complain.' });
      f.u16le('Total number of entries', { kind: 'size', value: v => (v === 65535 ? 'too many for 2 bytes, see the ZIP64 record' : num(v)), is: 'How many files and folders the ZIP contains. Two bytes end at 65,535, one of the reasons for the later ZIP64 extension.', change: 'Files past this count would be ignored, or the program would complain.' });
      f.u32le('Directory size', { kind: 'size', value: v => (v === ELSEWHERE ? 'not here, see the ZIP64 record' : plural(v, 'byte')), is: 'How long the table of contents is.', change: 'The program would read too little or too much of it.', problem: v => (!zip.complete || [zip.length, ELSEWHERE].includes(v) || f.peek('u32le', zip.directory + zip.length) === SIGNED ? undefined : `The directory is ${plural(zip.length, 'byte')} long, not ${num(v)}. Some programs refuse to open the whole ZIP because of that.`) });
      f.u32le('Where the directory starts', { kind: 'pointer', value: v => `byte ${num(v)}`, is: 'The first jump every ZIP program makes: from here back to the table of contents.', change: 'The program would land in the wrong place and see garbage instead of file names.', problem: v => (v === 0xffffffff || [CENTRAL, END].includes(f.peek('u32le', v + zip.shift)) ? undefined : 'The directory is not at that place.') });
      const n = f.u16le('ZIP comment length', { kind: 'size', value: v => (v ? plural(v, 'byte') : '0, there is no comment'), is: 'How long the comment for the whole ZIP is.', change: 'Strict programs would say that bytes are missing or left over.' });
      if (n) f.text(n, 'ZIP comment', { is: 'A note for the whole ZIP. Because its length varies, programs have to search backwards for the end marker.', change: 'Only the note changes.' });
    });
  }

  bytetour.format({
    id: 'zip', name: 'ZIP archive', wall: 150,
    match: f => [LOCAL, END].includes(f.peek('u32le', 0)),
    parse(f) {
      const zip = index(f), list = [];
      while (f.left) {
        // With a complete directory, a mark only counts where the directory says so. Anything else is a leftover.
        const place = !zip.complete ? 'any' : zip.found.has(f.pos) ? 'file' : f.pos >= zip.directory ? 'directory' : 'leftover';
        const m = place === 'leftover' || (zip.complete && f.peek('u32le') === END && f.pos !== zip.end) ? 0 : f.peek('u32le');
        if (m === LOCAL && place !== 'directory') localFile(f, zip);
        else if (m === CENTRAL) entry(f, list, zip.entries[list.length]);
        else if (m === END) { theEnd(f, zip); break; }
        else if (m === END64 || m === LOCATOR64) {
          const n = m === LOCATOR64 ? 20 : 12 + f.peek('u32le', f.pos + 4);
          f.data(n, m === END64 ? 'ZIP64 record' : 'ZIP64 signpost', { kind: 'pointer', is: 'A later addition for ZIPs larger than 4 GB or with more than 65,535 files. It repeats the numbers from the end of the ZIP with more room for each.', change: 'Large ZIPs could no longer be opened.' });
        } else {
          const stops = [...zip.found.keys(), zip.directory, zip.end].filter(x => x > f.pos);
          f.data(stops.reduce((a, b) => Math.min(a, b), f.size) - f.pos, 'Unlisted bytes', { kind: 'filler', is: `Nothing in the ZIP refers to these bytes. ${zip.complete ? 'All listed files are in place, so nothing is missing. This may be a deleted file, an older directory, a signature or padding.' : 'They may be leftovers of a deleted file, or the marker that should be here is damaged.'}`, change: 'Programs that follow the directory would never notice.', problem: zip.complete ? undefined : 'A file marker was expected here, but these bytes are something else.' });
        }
      }
      if (zip.end === undefined) f.problem('The directory at the end of the ZIP is missing, so most programs will refuse to open it. The files in front of the cut are still there.');
      if (f.left) f.data(f.left, 'Bytes after the end', { kind: 'filler', is: 'The ZIP has ended, but the file goes on.', change: 'Some programs ignore them, some complain.' });
      f.facts.list = list;
      const total = list.reduce((sum, x) => sum + x.size, 0);
      f.facts.summary = `${plural(list.length, 'entry', 'entries')}, ${size(total)} when unpacked.`;
    },
    tour: [
      ['File marker', 'The initials of a person', 'Every part of a ZIP starts with the initials of Phil Katz, one of its two designers. Word documents, Android apps and e-books are ZIPs too, so you will find PK at the start of those as well.'],
      ['Date', 'A date squeezed into two bytes', 'Year, month and day in 16 bits. Below you can see where each one starts and stops. None of them lines up with a whole byte.'],
      ['Checksum', 'Fingerprint of the original', 'Calculated before packing and checked after unpacking. Flip a bit in the packed file and come back here.'],
      ['Squeezed file', 'Where the space is saved', 'The squeezed text is no longer readable. Codes start and stop at any bit, not at whole bytes.'],
      ['Checksum, second copy', 'Why everything is written twice', 'The copy in front lets a program unpack while downloading. This one lets it show the list without reading the whole file. And when one is damaged, the other can save you.'],
      ['Where the file starts', 'The signpost', 'One jump to here, one jump to the file. That is how a program pulls one document out of a huge archive in an instant.'],
      ['End marker', 'The end is the beginning', 'Every ZIP is read from its last bytes. If a download stops at 99%, this is the part you lose, and with it the way in.'],
    ],
  });
})();
