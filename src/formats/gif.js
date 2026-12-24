// Author: Minakus
// GIF. Specification: https://www.w3.org/Graphics/GIF/spec-gif89a.txt
(function () {
  'use strict';
  const { num, plural, quote, decode } = bytetour;
  const bin = (v, n) => v.toString(2).padStart(n, '0');

  function palette(f, count, name, is) {
    const at = f.pos;
    f.repeat(count, 3, name, {
      kind: 'data', value: plural(count, 'color'), is,
      change: 'Repaint one entry and every pixel that points at it changes together.',
    }, i => {
      const c = f.bytes.subarray(at + i * 3, at + i * 3 + 3);
      return {
        name: `Color ${i}`, swatch: `rgb(${c.join()})`, value: `red ${c[0]}, green ${c[1]}, blue ${c[2]}`,
        is: `Entry ${i} of the palette. GIF pixels never hold a color, only an entry number, which is why a GIF frame can use at most 256 colors.`,
        change: 'Every pixel that uses this entry is repainted at once. A whole region can change color this way without touching a single pixel.',
      };
    });
  }

  // The standard wants plain ASCII in comments, but programs write UTF-8, and older ones Latin-1. A letter can be split
  // between two pieces, so the whole chain decides which it is, and one decoder then reads all pieces.
  function words(f) {
    const all = [];
    for (let at = f.pos, n; (n = f.peek('u8', at)); at += n + 1) all.push(...f.bytes.subarray(at + 1, at + 1 + n));
    const text = decode(new Uint8Array(all)), wrong = text.split('\ufffd').length - 1, right = (text.match(/[^\x00-\x7f\ufffd]/gu) || []).length;
    return new TextDecoder(wrong > right ? 'latin1' : 'utf-8');
  }

  // GIF stores long data as a chain of short pieces, each with its own one-byte length.
  function pieces(f, name, is, change, decoder) {
    for (let n = 1; ; n++) {
      const length = f.u8('Piece length', {
        kind: 'size', value: v => (v ? plural(v, 'byte') : '0, the end of the chain'),
        is: v => (v ? 'How many bytes follow before the next length. One byte can count to 255 at most, so long data is cut into pieces.' : 'A piece of length zero. It means “nothing more here”, so the total never has to be known in advance.'),
        change: v => (v ? 'The next length would be looked for in the wrong place. Everything after it falls out of step.' : 'The program would carry on and swallow whatever comes next as if it were more of the same data.'),
      });
      if (!length) return;
      if (decoder) f.field(length, name, b => decoder.decode(b, { stream: f.peek('u8') > 0 }), { kind: 'text', value: v => quote(v), is, change });
      else f.data(length, n > 1 ? `${name}, piece ${n}` : name, { value: `${plural(length, 'byte')}`, is, change });
    }
  }

  function screen(f) {
    const w = f.u16le('Canvas width', {
      kind: 'size', value: v => plural(v, 'pixel'),
      is: 'The width of the stage the animation plays on. Single frames may be smaller and sit anywhere on it. The small part of the number comes first, because GIF was designed on machines that counted that way.',
      change: 'Browsers would reserve a different amount of space. The frames themselves would still draw at their own size.',
    });
    const h = f.u16le('Canvas height', {
      kind: 'size', value: v => plural(v, 'pixel'), is: 'The height of the stage, stored in the same small-part-first order.',
      change: 'Make it smaller and most viewers cut off the bottom of the animation.',
    });
    const flags = f.u8('Canvas settings', {
      value: v => (v & 128 ? `a shared palette of ${2 << (v & 7)} colors` : 'no shared palette'),
      is: 'Four separate answers packed into one byte. It saves three bytes, and the format is full of such thrift.',
      bits: v => [
        { bits: bin(v >> 7, 1), name: 'Shared palette?', means: v & 128 ? 'yes, it follows shortly' : 'no' },
        { bits: bin((v >> 4) & 7, 3), name: 'Original color depth', means: `${((v >> 4) & 7) + 1} bits per color, ignored today` },
        { bits: bin((v >> 3) & 1, 1), name: 'Sorted by importance?', means: v & 8 ? 'yes' : 'no' },
        { bits: bin(v & 7, 3), name: 'Palette size', means: `2 to the power ${(v & 7) + 1} = ${2 << (v & 7)} colors` },
      ],
      change: 'Flip the first bit and the palette would be read as commands. Flip one of the last three and the program expects the wrong number of colors, then starts reading frames too early or too late.',
    });
    f.u8('Background color', { kind: 'pointer', value: v => `entry ${v} of the palette`, is: 'The color meant to fill the canvas where no frame covers it. Browsers ignore it and show transparency instead.', change: 'In a browser, nothing.' });
    f.u8('Pixel shape', { value: v => (v ? `${((v + 15) / 64).toFixed(2)} times as wide as tall` : 'not stated, assume square'), is: 'Some old screens had pixels that were not square. This byte let a picture say so.', change: 'Modern programs ignore it.' });
    const room = `${plural(w, 'pixel')} wide and ${num(h)} high`;
    f.facts.summary = `A canvas ${room}.`;
    if (flags & 128) palette(f, 2 << (flags & 7), 'Shared palette', 'The paint box all frames share. Each color is three bytes: how much red, green and blue light to mix.');
    return room;
  }

  function timing(f) {
    f.u8('Settings length', { kind: 'size', value: v => plural(v, 'byte'), is: 'Always 4. It lets a program that has never heard of this extension jump over it.', change: 'Programs would lose their place.', problem: v => (v === 4 ? undefined : 'This should be 4.') });
    f.u8('Frame settings', {
      value: v => `${['no clean-up rule', 'leave this frame in place', 'clear it to the background', 'restore what was there before'][(v >> 2) & 7] || 'a clean-up rule that does not exist'}${v & 1 ? ', with a see-through color' : ''}`,
      is: 'What happens when this frame’s time is up, and whether one color counts as transparent. Clever use of this lets a frame store only the part that moved.',
      bits: v => [
        { bits: bin(v >> 5, 3), name: 'Reserved', means: 'not used' },
        { bits: bin((v >> 2) & 7, 3), name: 'Clean-up', means: ['not stated', 'leave in place', 'clear to background', 'restore previous'][(v >> 2) & 7] || 'no such rule' },
        { bits: bin((v >> 1) & 1, 1), name: 'Wait for a click?', means: v & 2 ? 'yes, though nobody supports it' : 'no' },
        { bits: bin(v & 1, 1), name: 'Transparent color?', means: v & 1 ? 'yes, named below' : 'no' },
      ],
      change: 'With the wrong clean-up rule, moving things leave trails behind them.',
    });
    f.u16le('Frame time', {
      kind: 'setting', value: v => plural(v / 100, 'second'),
      is: 'How long this frame stays on screen, counted in hundredths of a second. That is why a GIF can run at 50 or 33.3 frames per second, but never at exactly 60.',
      change: v => `Double it and this frame lasts ${plural(v / 50, 'second')}. Below 0.02, browsers assume a mistake and slow it down to 0.1.`,
    });
    f.u8('Transparent color', { kind: 'pointer', value: v => `entry ${v} of the palette`, is: 'Pixels with this entry number are not painted at all. They let the frame below show through. It only counts if the last bit of the frame settings is on.', change: 'A different color would turn see-through, punching holes in the picture.' });
    f.u8('End of settings', { kind: 'filler', value: v => (v ? `${v}, which is wrong` : 'a zero byte'), problem: v => (v ? 'This should be zero.' : undefined), is: 'Closes the chain of pieces, like every extension.', change: 'The program would go on reading settings that are not there.' });
  }

  const LABELS = { 0xf9: 'Frame timing', 0xfe: 'Comment', 0xff: 'Program extension', 0x01: 'Text overlay' };

  function extension(f) {
    const label = f.peek('u8', f.pos + 1), name = LABELS[label] || 'Unknown extension';
    f.group(name, {
      kind: 'setting', value: 'an optional extra',
      is: 'Extensions carry everything the first version of GIF did not have. Each one says how long it is, so older programs could skip what they did not know.',
      change: 'Most extensions can be lost without losing the picture. Frame timing is the exception you would notice.',
    }, () => {
      f.u8('Extension marker', { kind: 'signature', value: '“!”', is: 'An exclamation mark announces an extension. A comma announces a frame, and a semicolon the end. The whole format is punctuated like a sentence.', change: 'The program would not know what comes next, and would stop.' });
      f.u8('Extension type', { kind: 'signature', value: v => (LABELS[v] ? LABELS[v].toLowerCase() : `number ${v}, unknown`), is: 'Which of the four kinds of extension this is.', change: 'The bytes after it would be taken for something else.' });
      if (label === 0xf9) return timing(f);
      if (label === 0xfe) return pieces(f, 'Comment text', 'A note to anyone who looks inside. No viewer shows it.', 'The animation plays exactly the same.', words(f));
      if (label === 0xff && f.peek('u8') === 11) {
        f.u8('Program name length', { kind: 'size', value: '11 bytes', is: 'Always 11: eight letters for the program and three for its version.', change: 'The name would be cut in the wrong place.' });
        const app = f.text(11, 'Program name', { encoding: 'latin1', kind: 'signature', is: 'Whose extension this is. The famous one is NETSCAPE2.0: in 1995, version 2.0 of the Netscape browser made animations loop, and browsers still look for that name.', change: 'If it no longer says NETSCAPE2.0, browsers skip it and the animation plays only once.' });
        if (app === 'NETSCAPE2.0' && f.peek('u8') === 3) {
          f.u8('Loop settings length', { kind: 'size', value: '3 bytes', is: 'The size of the loop instruction that follows.', change: 'The loop count would be misread.' });
          f.u8('Loop instruction', { value: v => (v === 1 ? '1, “repeat”' : `${v}, not the usual 1`), is: 'Tells the browser that the next number is a loop count.', change: 'The loop count would be ignored.' });
          f.u16le('Loop count', { value: v => (v ? `repeat ${plural(v, 'time')}` : '0, repeat forever'), is: 'How often the animation starts over. Zero means it never stops, and that zero is why GIFs became what they are.', change: 'Set it to 1 and the animation repeats once and then freezes on its last frame.' });
        }
      }
      pieces(f, 'Extension data', 'Data for the program named above.', 'Only that program would notice.');
    });
  }

  function frame(f, n) {
    f.group(`Frame ${n}`, { kind: 'data', value: 'one picture of the animation', is: 'A frame has a position, a size and its own squeezed pixels. It may cover only the part of the canvas that changed since the last one.', change: 'Damage here usually spoils this frame, and the traces it leaves on the next ones.' }, () => {
      f.u8('Frame marker', { kind: 'signature', value: '“,”', is: 'A comma announces a new frame.', change: 'The program would not see a frame here and would give up.' });
      const place = (name, is, change, kind = 'size') => f.u16le(name, { kind, value: v => plural(v, 'pixel'), is, change });
      place('Frame left edge', 'How far from the left side of the canvas this frame starts.', 'The frame would jump sideways.', 'setting');
      place('Frame top edge', 'How far from the top of the canvas this frame starts.', 'The frame would jump up or down.', 'setting');
      place('Frame width', 'The width of this frame. Often smaller than the canvas, to store only what moved.', 'Rows would break in the wrong place and the picture would lean over.');
      place('Frame height', 'The number of rows in this frame.', 'Rows would be missing at the bottom, or the program would wait for rows that never come.');
      const flags = f.u8('Frame options', {
        value: v => `${v & 128 ? `its own palette of ${2 << (v & 7)} colors` : 'uses the shared palette'}${v & 64 ? ', rows interlaced' : ''}`,
        is: 'More answers packed into one byte: whether the frame brings its own paint box, and in which order its rows are stored.',
        bits: v => [
          { bits: bin(v >> 7, 1), name: 'Own palette?', means: v & 128 ? 'yes' : 'no, use the shared one' },
          { bits: bin((v >> 6) & 1, 1), name: 'Interlaced?', means: v & 64 ? 'yes, rows are shuffled' : 'no, top to bottom' },
          { bits: bin((v >> 5) & 1, 1), name: 'Sorted?', means: v & 32 ? 'yes' : 'no' },
          { bits: bin((v >> 3) & 3, 2), name: 'Reserved', means: 'not used' },
          { bits: bin(v & 7, 3), name: 'Palette size', means: v & 128 ? `${2 << (v & 7)} colors` : 'ignored, there is no own palette' },
        ],
        change: 'Turn on the second bit and the rows are dealt out in the wrong order, like a badly shuffled deck.',
      });
      if (flags & 128) palette(f, 2 << (flags & 7), `Palette of frame ${n}`, 'Colors for this frame only.');
      f.u8('Starting code size', {
        kind: 'setting', value: v => `${plural(v, 'bit')} per pixel, so codes begin ${v + 1} bits wide`,
        is: 'GIF compression builds a dictionary as it goes: whenever a run of pixels has been seen, it gets a number of its own. This says how wide those numbers are at the start. They grow as the dictionary fills.',
        change: 'Every code would be cut at the wrong bit. The frame turns to colored static, or does not draw.',
        problem: v => (v < 2 || v > 8 ? 'This should be between 2 and 8.' : undefined),
      });
      pieces(f, 'Squeezed pixels', 'Codes from the growing dictionary, packed end to end without regard for where bytes begin. A single code can stand for one pixel or for a long run of them.', 'The dictionary is built from the data itself, so one wrong bit poisons every entry made after it. The frame is fine up to that point and noise from there on.');
    });
  }

  bytetour.format({
    id: 'gif', name: 'GIF picture', wall: 330, preview: 'image/gif',
    match: f => /^GIF8[79]a$/.test(f.peekText(6, 0)),
    parse(f) {
      let room, frames = 0;
      f.text(3, 'GIF signature', { kind: 'signature', is: 'The three letters every GIF starts with. They stand for Graphics Interchange Format.', change: 'No program would recognize the file.' });
      f.text(3, 'Version', { kind: 'signature', value: v => `${v}, from 19${v.slice(0, 2)}`, is: 'There are only two versions. 87a could already hold several pictures; 89a added transparency, comments and the time each picture stays, which made real animation possible.', change: 'Most programs read both the same way, so changing 89a to 87a usually does no harm. Anything else is refused.' });
      f.group('Canvas', { kind: 'setting', value: 'size and palette', is: 'The stage: how large it is and which colors all frames may use.', change: 'Mistakes here affect every frame.' }, () => { room = screen(f); });
      while (f.left) {
        const mark = f.peek('u8');
        if (mark === 0x21) extension(f);
        else if (mark === 0x2c) frame(f, f.facts.frames = ++frames);
        else break;
      }
      f.facts.summary = frames > 1 ? `An animation ${room}, with ${plural(frames, 'frame')}.` : frames ? `A still picture ${room}.` : `An empty canvas ${room}, without a single frame.`;
      const ended = f.peek('u8') === 0x3b;
      if (ended) f.u8('End mark', { kind: 'signature', value: '“;”', is: 'A semicolon closes the file. Everything a GIF has to say comes before it.', change: 'Most viewers would play the animation anyway. Strict ones would call it unfinished.' });
      else if (!f.left) f.problem('The closing semicolon is missing. The file was probably cut off right after a complete part.');
      if (f.left && ended) f.data(f.left, 'Bytes after the end', { kind: 'filler', is: 'The animation finished at the semicolon, but the file goes on. Programs ignore this part.', change: 'Nothing visible happens.' });
      else if (f.left) f.data(f.left, 'Unexpected bytes', { kind: 'filler', is: 'A frame, an extension or the end should be here, but this is none of them.', change: 'Programs have already stopped reading.', problem: 'These bytes do not fit the pattern. A wrong length earlier probably led us astray.' });
    },
    tour: [
      ['Version', 'A format with two birthdays', 'The version is written as plain text. The second one, 89a, added the timing that animations need.'],
      ['Canvas width', 'Small part first', 'PNG stores numbers with the big part first, GIF with the small part first. Neither is better, but a program that mixes them up gets absurd sizes. Look at how the bytes add up.'],
      ['Canvas settings', 'Four answers in one byte', 'Below, the byte is split into its bits. The last three hold the palette size as a power of two, which is why palettes have 2, 4, 8 … 256 colors and nothing between.'],
      ['Shared palette', 'The paint box', 'Point at the colors one by one. Everything you see in the animation is mixed from these entries and no others.'],
      ['Loop count', 'Zero means forever', 'Two bytes, both zero, and the animation never stops. Netscape 2.0 added this in 1995. It is not part of the GIF standard.'],
      ['Frame time', 'A clock in hundredths', 'Each frame says how long it stays. Flip a bit in the first byte and watch one frame hesitate.'],
      ['Squeezed pixels', 'A dictionary that writes itself', 'The packer and the unpacker build the same dictionary at the same time, so it never has to be stored. The method, LZW, was patented, and the dispute over fees at the end of 1994 led to the making of PNG.'],
    ],
  });
})();
