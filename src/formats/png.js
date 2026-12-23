// Author: Minakus
// PNG. Specification: https://www.w3.org/TR/png-3/
(function () {
  'use strict';
  const { num, plural, hex, quote, size, crc32, adler32, inflate } = bytetour;

  // color type -> [name, numbers per pixel, allowed bit depths]
  const COLOR = {
    0: ['shades of gray', 1, [1, 2, 4, 8, 16]],
    2: ['red, green and blue', 3, [8, 16]],
    3: ['colors picked from a palette', 1, [1, 2, 4, 8]],
    4: ['gray plus transparency', 2, [8, 16]],
    6: ['red, green, blue plus transparency', 4, [8, 16]],
  };

  // chunk type -> [title, what it is for]
  const CHUNKS = {
    IHDR: ['image header', 'The first chunk of every PNG. It answers the questions a program must settle before it can draw a single pixel: how big, and what kind of color.'],
    PLTE: ['palette', 'The paint box. Pixels in this picture do not store a color; they store a number that points at one of these.'],
    IDAT: ['image data', 'The picture itself, squeezed with the same method ZIP files use. A PNG may split it over many IDAT chunks; they are glued together before unpacking.'],
    IEND: ['the end', 'Always empty. It exists so a program can tell “the picture is finished” from “the download stopped”.'],
    tEXt: ['a note', 'A caption tucked into the file. It has no effect on the picture, and most people never learn it is there.'],
    gAMA: ['brightness curve', 'Tells the screen how the brightness numbers were meant to be spread between black and white.'],
    pHYs: ['printed size', 'How densely the pixels should be packed on paper. Screens usually ignore it.'],
    tIME: ['last change', 'When the picture itself was last edited. The date your file manager shows is separate, and is lost when a file is copied around; this one travels inside.'],
    sRGB: ['standard color', 'A promise that the colors follow the common web standard, so every screen should agree on them.'],
    tRNS: ['transparency', 'Says which colors are see-through, for pictures whose pixels have no transparency of their own.'],
    bKGD: ['background color', 'A suggested color to put behind the transparent parts.'],
    iTXt: ['a note in any language', 'A caption that can use any alphabet, with a language tag.'],
    zTXt: ['a compressed note', 'A long caption, squeezed to save space.'],
    iCCP: ['color profile', 'A detailed description of the device the colors were made for.'],
    eXIf: ['camera details', 'What a camera or phone recorded with the photo. It can include the place it was taken, so look before you share.'],
    acTL: ['animation control', 'Marks this PNG as animated and says how many frames it has.'],
    fcTL: ['frame control', 'Position and timing for one animation frame.'],
    fdAT: ['frame data', 'The compressed pixels of one animation frame.'],
  };

  function signature(f) {
    f.group('PNG signature', {
      kind: 'signature', value: '“PNG”, wrapped in five tripwires',
      is: 'The same 8 bytes open every PNG ever made. They name the format, and each odd one out is there to catch a specific kind of damage.',
      change: 'Change any of them and programs stop recognizing the file as a PNG at all.',
    }, () => {
      const part = (n, name, value, is, change) => f.field(n, name, undefined, { kind: 'signature', value, is, change });
      part(1, 'Not-text marker', '137, a value no plain English text contains',
        'It stops programs from mistaking the picture for a text file. It also catches connections that throw away the top bit of every byte: 137 would arrive as 9.',
        'Without it, a text editor could happily open the picture, “fix” it and ruin it.');
      part(3, 'Format name', '“PNG”', 'The name of the format, readable by anyone who opens the file in a text editor.',
        'With other letters here, image viewers would answer “unknown file type”, even though every pixel is still in place.');
      part(2, 'Line ending, Windows style', 'return, then new line',
        'This is how Windows ends a line of text. It is a tripwire: a careless transfer that converts line endings would turn these two bytes into one.',
        'If this pair were altered, a program would know the file had been handled as text on its way here, and that the pixels are ruined too.');
      part(1, 'Stop sign for DOS', '26, “end of file”',
        'If you typed this file to the screen on an old DOS computer, output would stop here instead of filling the screen with noise.',
        'Few people would notice today, but every PNG reader checks for it and would refuse the file.');
      part(1, 'Line ending, Unix style', 'new line',
        'The second tripwire: a transfer that converts line endings the other way would turn this one byte into two.',
        'One extra or missing byte here pushes everything after it out of place.');
    });
  }

  function header(f, info) {
    const refuse = 'In practice you never see that: the checksum at the end of this chunk stops matching first, and a careful program refuses the file.';
    info.width = f.u32be('Image width', {
      kind: 'size', value: v => plural(v, 'pixel'),
      is: 'How many pixels make up one row of the picture. With the height, it is read before anything else, so a web page can leave the right amount of room while the rest is still loading.',
      change: v => `If it said ${num(v + 1)}, every row would start reading in the wrong place and the picture would shear into diagonal noise. ${refuse}`,
      problem: v => (v ? undefined : 'A picture cannot be 0 pixels wide.'),
    });
    info.height = f.u32be('Image height', {
      kind: 'size', value: v => plural(v, 'pixel'),
      is: 'How many rows the picture has, counted from the top down.',
      change: `A smaller number would cut off the bottom of the picture. A larger one would leave a program waiting for rows that never come. ${refuse}`,
      problem: v => (v ? undefined : 'A picture cannot be 0 pixels high.'),
    });
    const depthAt = f.pos;
    const type = f.peek('u8', depthAt + 1);
    const color = COLOR[type];
    info.depth = f.u8('Bit depth', {
      value: v => `${plural(v, 'bit')} for each number, so ${plural(2 ** v, 'level')}`,
      is: 'How finely each brightness or color number is divided. 1 bit is only on or off; 8 bits give 256 steps, about as many as the eye can tell apart.',
      change: 'Halve it and the program would read two pixels where there is one: the picture would come out as garbled stripes.',
      problem: v => (color && !color[2].includes(v) ? `PNG does not allow a bit depth of ${v} together with color type ${type}.` : undefined),
    });
    info.type = f.u8('Color type', {
      value: v => `${v}, meaning ${COLOR[v] ? COLOR[v][0] : 'nothing PNG knows about'}`,
      is: 'What the numbers of a pixel stand for. The value is built from three yes-or-no switches, shown below.',
      bits: v => [
        { bits: String((v >> 2) & 1), name: 'Transparency', means: v & 4 ? 'yes, each pixel has some' : 'no' },
        { bits: String((v >> 1) & 1), name: 'Color', means: v & 2 ? 'yes' : 'no, only grays' },
        { bits: String(v & 1), name: 'Palette', means: v & 1 ? 'yes, pixels point into a list' : 'no, pixels hold their own color' },
      ],
      change: v => (v === 6 ? 'Set it to 2 and the transparency numbers would be read as colors, throwing every pixel after the first out of step.' : 'Change it and the program would group the numbers into the wrong pixels: right data, nonsense picture.'),
      problem: v => (COLOR[v] ? undefined : `${v} is not one of the color types PNG allows (0, 2, 3, 4 and 6).`),
    });
    info.channels = color ? color[1] : 0;
    f.u8('Compression method', {
      value: v => (v ? `${v}, which does not exist` : '0, the only one there is'),
      is: 'How the pixels are squeezed. The designers left room for better methods. None has been added to the standard so far.',
      change: 'Any other number means “a method you do not know”, so programs give up politely instead of guessing.',
      problem: v => (v ? 'Only compression method 0 has ever been defined.' : undefined),
    });
    f.u8('Filter method', {
      value: v => (v ? `${v}, which does not exist` : '0, the only one there is'),
      is: 'Before squeezing, each row is rewritten as differences from its neighbors. A smooth sky turns into a long run of zeros, which packs down to almost nothing.',
      change: 'No other value has a meaning, so programs refuse the file.',
      problem: v => (v ? 'Only filter method 0 has ever been defined.' : undefined),
    });
    info.interlaced = f.u8('Interlacing', {
      value: v => (v === 0 ? 'off, rows are stored top to bottom' : v === 1 ? 'on, the picture arrives in seven passes' : `${v}, which does not exist`),
      is: 'When on, a coarse version of the whole picture comes first and sharpens as more arrives. It helps on slow connections, and it usually makes the file larger.',
      change: 'Flip it and the rows would be dealt out in the wrong order, scattering the picture.',
      problem: v => (v > 1 ? 'Interlacing can only be 0 or 1.' : undefined),
    });
    if (info.width && info.height && color) f.facts.summary = `A picture ${num(info.width)} pixels wide and ${num(info.height)} high, in ${color[0]}.`;
  }

  // Is this checksum somewhere in the last bytes of the compressed data?
  async function endsWith(parts, sum) {
    const tail = new DataView(await new Blob(parts).slice(-1024).arrayBuffer());
    for (let i = tail.byteLength - 4; i >= 0; i--) if (tail.getUint32(i) === sum) return true;
    return false;
  }

  function imageData(f, length, info, isLast) {
    const first = !info.parts.length;
    info.parts.push(f.bytes.subarray(f.pos, f.pos + length));
    let left = length;
    if (first && left > 3) {
      left -= 3;
      f.u16be('Compression settings', {
        value: v => `window of ${size(2 ** ((v >> 12) + 8))}, ${['fastest', 'fast', 'normal', 'strongest'][(v >> 6) & 3]} effort`,
        is: 'Two bytes that introduce the squeezed pixels. The window is how far back the unpacker may look for something it has already seen, to copy it instead of storing it twice.',
        bits: v => [
          { bits: (v >> 12).toString(2).padStart(4, '0'), name: 'Window', means: `${size(2 ** ((v >> 12) + 8))} of memory` },
          { bits: ((v >> 8) & 15).toString(2).padStart(4, '0'), name: 'Method', means: (v >> 8 & 15) === 8 ? '8, called “deflate”' : 'unknown' },
          { bits: ((v >> 6) & 3).toString(2).padStart(2, '0'), name: 'Effort', means: 'how hard the packer tried, for information only' },
          { bits: String((v >> 5) & 1), name: 'Dictionary', means: v & 32 ? 'needs a shared word list' : 'none needed' },
          { bits: (v & 31).toString(2).padStart(5, '0'), name: 'Self-check', means: 'chosen so the two bytes divide evenly by 31' },
        ],
        change: 'The two bytes, read as one number, must divide evenly by 31. Almost any change breaks that, so damage is caught before unpacking begins.',
        problem: v => (v % 31 || (v >> 8 & 15) !== 8 ? 'These two bytes fail their own check, so the pixels cannot be unpacked.' : undefined),
      });
      f.u8('First block marker', {
        value: v => ['a plain, uncompressed block', 'a block with the standard code table', 'a block with its own code table', 'an impossible block type'][(v >> 1) & 3],
        is: 'Compressed data is a stream of bits, not bytes. The lowest three bits of this byte start the first block; the other five already belong to what follows.',
        bits: v => [
          { bits: (v >> 3).toString(2).padStart(5, '0'), name: 'Next in line', means: 'already part of the block' },
          { bits: ((v >> 1) & 3).toString(2).padStart(2, '0'), name: 'Kind of block', means: ['stored as is', 'standard codes', 'codes made for this picture', 'not allowed'][(v >> 1) & 3] },
          { bits: String(v & 1), name: 'Last block?', means: v & 1 ? 'yes, only one block' : 'no, more follow' },
        ],
        change: 'Flip one of the low bits and the unpacker reads the block with the wrong rules. It usually gives up within a few bytes.',
        problem: v => (((v >> 1) & 3) === 3 ? 'Block type 3 does not exist, so unpacking stops right here.' : undefined),
      });
    }
    const tail = isLast && left > 4 ? 4 : 0;
    const pass = (w, h) => (w > 0 && h > 0 ? (Math.ceil((w * info.channels * info.depth) / 8) + 1) * h : 0);
    // The seven passes of an interlaced picture: first column, first row, step across, step down.
    const unpacked = info.interlaced
      ? [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]].reduce((n, [x, y, dx, dy]) => n + pass(Math.ceil((info.width - x) / dx), Math.ceil((info.height - y) / dy)), 0)
      : pass(info.width, info.height);
    if (left > tail) {
      f.data(left - tail, first ? 'Squeezed pixels' : 'Next part of the squeezed pixels', {
        value: size(left - tail),
        is: `Every row of the picture, packed so that frequent values take a few bits and repeats become “copy what you saw a moment ago”.${unpacked ? ` Unpacked, the whole picture is ${size(unpacked)}.` : ''} No single byte here is a pixel: codes start and stop in the middle of bytes.`,
        change: 'One wrong bit makes the unpacker lose its place, and everything after that point is misread. That is why a damaged picture is often fine at the top and broken from some row down.',
        verify: isLast ? async () => {
          let got = 0, sum = 1;
          const whole = await inflate(new Blob(info.parts), 'deflate', piece => { got += piece.length; sum = adler32(piece, sum); return got <= unpacked + 65536 || !unpacked; });
          // Spare bytes behind the compressed data make unpackers complain, but nothing is lost if the final checksum fits.
          if (!whole && got >= unpacked && await endsWith(info.parts, sum)) return;
          if (!whole) return `Unpacking fails. The compressed data is damaged${got ? ` somewhere after the first ${size(got)} of pixels` : ' near its beginning'}.`;
          if (unpacked && got < unpacked) return `The data unpacks, but gives only ${size(got)} of pixels where the header promised ${size(unpacked)}.`;
        } : undefined,
      });
    }
    if (tail) {
      f.u32be('Checksum of the unpacked pixels', {
        kind: 'check', value: v => hex(v, 8),
        is: 'A second, independent checksum. The one at the end of each chunk protects the squeezed bytes; this one is calculated from the pixels after unpacking, so it also catches mistakes in the unpacking itself.',
        change: 'The picture would unpack perfectly and then fail this last test. Some viewers show it anyway, strict ones throw it away.',
      });
    }
  }

  const contents = {
    IHDR: (f, length, info) => header(f, info),
    IDAT: imageData,
    PLTE: (f, length, _info, _last, from = f.pos) => f.repeat(Math.floor(length / 3), 3, 'Palette colors', {
      kind: 'data', value: plural(Math.floor(length / 3), 'color'),
      is: 'Three bytes per color: how much red, green and blue light to mix.', change: 'Change one color and every pixel that points at it changes together.',
    }, i => {
      const c = f.bytes.subarray(from + i * 3, from + i * 3 + 3);
      return {
        name: `Palette color ${i}`, swatch: `rgb(${c.join()})`, value: `red ${c[0]}, green ${c[1]}, blue ${c[2]}`,
        is: `Entry number ${i} in the paint box. A pixel that wants this color stores just the number ${i}.`,
        change: 'Change it and every pixel that uses this entry is repainted at once, wherever it is in the picture.',
      };
    }),
    tEXt(f, length) {
      const zero = f.bytes.subarray(f.pos, f.pos + length).indexOf(0);
      if (zero < 0) return;
      f.text(zero, 'Note title', { encoding: 'latin1', is: 'What the note is about. PNG suggests a few standard titles, such as Title, Author and Software.', change: 'Only programs that look for this exact title would notice.' });
      f.u8('Divider', { kind: 'filler', value: 'a zero byte', is: 'A zero marks where the title stops and the note begins, since neither has a stated length.', change: 'Without it, title and note would run together.' });
      f.text(length - zero - 1, 'Note', { encoding: 'latin1', is: 'Free text from whoever or whatever made the picture. It can reveal a name or a program, so it is worth a look before you publish.', change: 'The picture would look exactly the same.' });
    },
    gAMA: f => f.u32be('Gamma', { value: v => `${v / 100000} (stored as ${num(v)})`, is: 'The brightness curve, multiplied by 100,000 so that it fits in a whole number. Many formats avoid fractions this way.', change: 'A smaller number makes programs that respect it draw the picture darker, a larger one lighter.' }),
    sRGB: f => f.u8('Rendering intent', { value: v => ['keep the overall impression', 'keep exact colors where possible', 'keep colors vivid', 'keep exact colors, including the paper white'][v] || `${v}, which has no meaning`, is: 'What to sacrifice when a printer or screen cannot show every color.', change: 'On most screens you would see no difference.' }),
    pHYs(f) {
      const unit = f.peek('u8', f.pos + 8);
      const density = v => (unit === 1 ? `${num(v)} pixels per meter, about ${Math.round(v * 0.0254)} per inch` : `${num(v)} (only the ratio matters)`);
      f.u32be('Print density across', { kind: 'size', value: density, is: 'How tightly to pack the pixels from left to right when the picture is printed.', change: 'Double it and the print comes out half as wide. On screen nothing changes.' });
      f.u32be('Print density down', { kind: 'size', value: density, is: 'The same from top to bottom. When it differs from the other number, the pixels are not square.', change: 'If only this one changed, a print would be stretched or squashed.' });
      f.u8('Unit', { value: v => (v === 1 ? 'per meter' : 'not stated'), is: 'What the two numbers before it are measured in. Meters are the only unit PNG knows.', change: 'Set it to 0 and the printed size becomes unknown; only the shape of the pixels remains.' });
    },
    tIME(f) {
      const say = (name, extra) => ({ kind: 'setting', value: v => String(v), is: `The ${name} of the last edit, in universal time. ${extra}`, change: 'Only the recorded date changes. The picture does not depend on it.' });
      f.u16be('Year', say('year', 'It gets two bytes, because one can only count to 255.'));
      f.u8('Month', say('month', 'January is 1.'));
      f.u8('Day', say('day', 'It counts from 1.'));
      f.u8('Hour', say('hour', 'Midnight is 0.'));
      f.u8('Minute', say('minute', 'It runs from 0 to 59.'));
      f.u8('Second', say('second', 'It may be 60, to leave room for leap seconds.'));
    },
  };

  function chunk(f, info) {
    const length = f.peek('u32be'), type = f.peekText(4, f.pos + 4);
    const known = CHUNKS[type];
    const label = /^[A-Za-z]{4}$/.test(type) ? type : 'unreadable';
    const start = f.pos;
    f.group(`${label}${known ? `: ${known[0]}` : ' chunk'}`, {
      length: length === undefined ? undefined : length + 12, kind: 'data', value: length === undefined ? 'cut short' : size(length + 12),
      is: known ? known[1] : 'A chunk Bytetour has no notes on. PNG lets anyone add their own kinds of chunk, and the capital letters in the name tell programs whether skipping it is safe.',
      change: 'Each chunk is a sealed box: length, name, contents, checksum. A program can skip one it does not understand and carry on with the next.',
    }, () => {
      f.u32be(`Length of ${label}`, {
        kind: 'size', value: v => plural(v, 'byte'),
        is: 'How long the contents of this chunk are. The length itself, the name and the checksum are not counted, so the next chunk starts 12 bytes further than you might think.',
        change: 'This is one of the most fragile spots in the file. One wrong bit and the program looks for the next chunk in the wrong place, and finds nonsense.',
      });
      f.text(4, `Name of ${label}`, {
        kind: 'signature', encoding: 'latin1', is: `${known ? known[1] : 'The name of this chunk.'} The capitals carry meaning too: a capital and a small letter differ by exactly one bit.`,
        bits: s => [
          ['Must I understand it?', 'yes, or give up', 'no, it is optional'], ['Who defined it?', 'the PNG standard', 'someone privately'],
          ['Reserved', 'capital, as required', 'should be a capital'], ['Keep it after editing the picture?', 'no, throw it away', 'yes, still valid'],
        ].map(([name, big, small], i) => { const bit = (s.charCodeAt(i) >> 5) & 1; return { bits: `${s[i]}`, name, means: bit ? small : big }; }),
        change: known && /^[A-Z]/.test(type) ? 'Programs would no longer recognize the chunk. Its first letter is a capital, meaning “do not continue without me”, so they would stop.' : 'Programs would skip the chunk quietly. The first letter is small, which means “optional”.',
        problem: s => (label === s ? undefined : 'A chunk name has to be four letters. Either this byte is damaged, or an earlier length sent us to the wrong place.'),
      });
      const next = f.peekText(4, start + length + 16);
      if (length) f.fence(length, () => {
        if (contents[type]) contents[type](f, length, info, next !== 'IDAT');
        const rest = start + 8 + length - f.pos;
        if (rest > 0) f.data(rest, `Contents of ${label}`, { is: known ? known[1] : 'Private data. Only the program that wrote it knows what it means.', change: 'The checksum after it would no longer match. What else would happen depends on the program that reads it.' });
      });
      f.u32be(`Checksum of ${label}`, {
        kind: 'check', value: v => hex(v, 8),
        is: 'A fingerprint calculated from the name and the contents of this chunk. A program does the same sum again and compares. If the two differ, something was damaged on the way.',
        change: 'The contents would be perfectly fine, yet the program would think they are not. A checksum cannot tell which side is wrong, only that the two disagree.',
        problem: v => {
          const real = crc32(f.bytes.subarray(start + 4, start + 8 + length));
          return v === real ? undefined : `This checksum is wrong. The file says ${hex(v, 8)}, but the bytes of this chunk add up to ${hex(real, 8)}. At least one byte between the chunk's name and here has changed since the file was made.`;
        },
      });
    });
    return type;
  }

  bytetour.format({
    id: 'png', name: 'PNG picture', wall: 235, preview: 'image/png',
    match: f => f.peek('u32be', 0) === 0x89504e47 || (f.peekText(3, 1) === 'PNG' && f.peek('u32be', 4) === 0x0d0a1a0a),
    parse(f) {
      const info = { parts: [], channels: 0, depth: 0 };
      signature(f);
      let type;
      while (f.left > 0 && type !== 'IEND') type = chunk(f, info);
      if (type !== 'IEND') f.problem('The file ends without an IEND chunk, so the end of the picture is probably missing.');
      if (f.left) {
        f.data(f.left, 'Bytes after the end', {
          kind: 'filler', is: 'The picture finished at IEND, but the file goes on. Viewers ignore this part. It may be leftovers from an editor, or something hidden on purpose.',
          change: 'Nothing visible happens. You could delete all of it and the picture would stay the same.',
        });
      }
    },
    tour: [
      ['PNG signature', 'A name tag with tripwires', 'Most formats start with a few letters. PNG adds bytes that break in telling ways when a file is mistreated on its journey. Point at each of the eight to see what it guards against.'],
      ['Image width', 'The first real answer', 'Four bytes for one number. Look at “How the bytes add up” below: this is place value, exactly like tens and hundreds, except that each place is worth 256 times the next.'],
      ['Color type', 'Three switches in one byte', 'A byte is eight yes-or-no switches. Here only three are used, and together they decide how every pixel will be read. Flip one below and see what your browser makes of the picture.'],
      ['Checksum of IHDR', 'How a file knows it is hurt', 'Do the sum again, compare, and you know. Flip any bit in the 17 bytes before this one, and this label will tell you that the seal is broken.'],
      ['Note', 'A message nobody sees', 'This text is in the file, but in no viewer. Pictures often carry notes like this, from software names to camera locations.'],
      ['Squeezed pixels', 'The picture itself', 'All the rest was paperwork. Notice how small this part is next to the unpacked size named on the label: flat areas of color cost almost nothing.'],
      ['Name of IEND', 'A deliberate goodbye', 'An empty chunk that only says “done”. If it is missing, you know the file was cut off, instead of wondering.'],
    ],
  });
})();
