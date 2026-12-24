// Author: Minakus
// WAV. Background: https://www.mmsp.ece.mcgill.ca/Documents/AudioFormats/WAVE/WAVE.html
(function () {
  'use strict';
  const { num, plural, quote, size } = bytetour;

  const CODINGS = { 1: 'plain numbers, nothing squeezed', 2: 'squeezed Microsoft ADPCM', 3: 'numbers with a decimal point', 6: 'telephone coding, European kind', 7: 'telephone coding, American kind', 17: 'squeezed IMA ADPCM', 0xfffe: 'described further below' };
  const INFO = { INAM: 'title', IART: 'artist', IPRD: 'album', ICMT: 'comment', ICRD: 'date', IGNR: 'genre', ISFT: 'program that made it', ICOP: 'copyright', IENG: 'engineer', ITRK: 'track number' };
  const CHUNKS = {
    'fmt ': ['how to play it', 'The instructions for the sound that follows. Without them the samples are just a long list of numbers.'],
    'data': ['the sound', 'The recording itself: one number after another, each saying where the speaker should be at that instant.'],
    'LIST': ['notes', 'Title, artist and other text about the recording.'],
    'fact': ['sample count', 'The number of samples, needed only when the sound is squeezed.'],
    'cue ': ['markers', 'Named places in the recording that an editor can jump to.'],
    'bext': ['broadcast notes', 'Details that radio and TV stations attach to their recordings.'],
    'JUNK': ['reserved space', 'Empty room, kept free so that something can be added later without moving the sound.'],
  };

  function format(f, sound) {
    sound.coding = f.u16le('Coding', { problem: v => (v ? undefined : '0 means “unknown”, so a player cannot tell how to turn the numbers back into sound.'), value: v => `${v}, ${CODINGS[v] || 'one Bytetour does not know'}`, is: 'How the sound was turned into numbers. Almost every WAV says 1: no compression, just measurements.', change: 'The numbers would be decoded with the wrong recipe. The result is usually loud noise, so turn the volume down first.' });
    sound.channels = f.u16le('Number of channels', { kind: 'size', value: v => `${v}${{ 1: ', mono', 2: ', stereo' }[v] || ''}`, is: 'How many recordings run side by side. For stereo, left and right take turns: one sample left, one right, one left.', change: 'Set mono to 2 and every other sample goes to the other ear. The sound plays twice as fast and an octave higher.', problem: v => (v ? undefined : 'There has to be at least one channel.') });
    sound.rate = f.u32le('Sample rate', { value: v => `${num(v)} per second`, is: 'How many times per second the microphone was measured. It must be more than twice the highest pitch you want to keep, and people hear up to about 20,000 vibrations per second. That is where the 44,100 of the CD comes from.', change: 'Double it and the recording plays in half the time with chipmunk voices. Not one sample has changed, only the speed at which they are used.', problem: v => (v ? undefined : 'At 0 samples per second, the sound would never play.') });
    const perSecond = f.u32le('Number of bytes per second', { kind: 'size', value: num, is: 'How fast the file must be read to keep up with the sound. It can be worked out from the other numbers; having it ready spares the player a multiplication.', change: 'Many players ignore it. Others use it to show the length and would show a wrong one.' });
    sound.frame = f.u16le('Size of one moment', { kind: 'size', value: v => plural(v, 'byte'), is: 'The size of one sample from every channel together. A player that jumps into the middle must land on a multiple of this.', change: 'A player could start in the middle of a number, and mix up its halves.' });
    sound.bits = f.u16le('Number of bits per sample', {
      value: v => `${v}${v > 0 && v <= 32 ? `, so ${num(2 ** v)} possible positions` : ''}`, is: 'How precisely each measurement is stored. 8 bits give a faint hiss, as on early computers. 16 bits are what a CD uses. 24 bits leave room for editing.',
      change: 'Read 16-bit sound as 8-bit and each number falls apart into a useful half and a random half: you would hear the tune under heavy noise, at half speed.',
      problem: v => (perSecond !== sound.rate * sound.channels * Math.ceil(v / 8) && [1, 3].includes(sound.coding) ? `The numbers contradict each other: ${num(sound.rate)} × ${sound.channels} × ${plural(Math.ceil(v / 8), 'byte')} is not ${num(perSecond)} bytes per second.` : undefined),
    });
    if (f.left >= 2) f.u16le('Size of extra settings', { kind: 'size', value: v => plural(v, 'byte'), is: 'How many bytes of further settings follow.', change: 'The extra settings would be misread.' });
    if (sound.coding === 0xfffe && f.left >= 22) {
      f.u16le('Bits really used', { value: String, is: 'A sample may take 32 bits of space but use only 24 of them. This is the honest number.', change: 'Little: programs mostly use the size above.' });
      f.u32le('Speaker layout', { value: v => v.toString(2), is: 'One bit for each speaker position: front left, front right, center and so on.', change: 'Sounds would come from the wrong speaker.' });
      sound.coding = f.u16le('Actual coding', { value: v => `${v}, ${CODINGS[v] || 'unknown'}`, is: 'The real coding number, moved here because the first field ran out of meanings.', change: 'The sound would be decoded with the wrong recipe.' });
      f.data(14, 'Rest of the coding name', { kind: 'filler', is: 'A fixed ending that makes the coding number unique worldwide.', change: 'Strict players would say they do not know this coding.' });
    }
  }

  // [bytes, reading type, value that means full scale, value that means silence]
  const SAMPLES = { '1/8': [1, 'u8', 128, 128], '1/16': [2, 'i16le', 32768, 0], '1/24': [3, 'i24le', 8388608, 0], '1/32': [4, 'i32le', 2147483648, 0], '3/32': [4, 'f32le', 1, 0] };

  function samples(f, length, sound) {
    const kind = SAMPLES[`${sound.coding}/${sound.bits}`];
    if (!kind || !sound.channels || !sound.rate) {
      return f.data(length, 'Sound', { is: 'The recording. Bytetour can only take plain, uncompressed samples apart, and this file uses something else, or its settings are damaged.', change: 'You would hear a click or a burst of noise at this spot.' });
    }
    const [step, type, full, silence] = kind, at = f.pos;
    const count = Math.floor(Math.min(length, f.left) / step);
    const level = i => (f.peek(type, at + i * step) - silence) / full;
    f.facts.wave = { count, level, start: at, stride: step };
    f.repeat(count, step, 'Sound samples', {
      kind: 'data', value: plural(count, 'sample'), is: 'The recording, as a list of speaker positions.', change: 'A single wrong sample is at most a faint click.',
    }, i => {
      const v = f.peek(type, at + i * step), x = level(i), percent = Math.round(Math.abs(x) * 100);
      const side = sound.channels === 2 ? (i % 2 ? ' for the right ear' : ' for the left ear') : sound.channels > 2 ? ` for channel ${(i % sound.channels) + 1}` : '';
      const time = Math.floor(i / sound.channels) / sound.rate;
      const where = percent === 0 ? 'almost exactly at rest' : `${x > 0 ? 'pushed out' : 'pulled in'} ${percent}% of the way`;
      return {
        name: `Sample ${num(i)}`, type, raw: v, value: `${num(v)}, ${where}`,
        says: `At ${time.toFixed(4)} seconds, the speaker${side} is ${where}.`,
        is: `The number is ${num(v)}. ${silence ? 'In 8-bit sound, 128 is the resting position, and the numbers run from 0 to 255.' : `0 is the resting position, and ${full === 1 ? '1 and −1 are' : `±${num(full)} is`} as far as the speaker can go.`} One sample alone is silent. Sound is the movement from each sample to the next, and loud passages swing far.`,
        change: step === 1 ? 'A different number here is one tiny jolt. With only 256 positions, even the smallest step is just about audible as hiss.' : type === 'f32le' ? 'A flipped bit in the last of the four bytes changes the scale of the number and can cause a loud click.'
          : `It depends on which byte. The first is the fine part: any change to it moves the speaker by less than ${step === 2 ? '1' : '0.01'}%. The last is the coarse part, and it also holds the plus or minus: a wrong bit there can be a sharp click.`,
      };
    });
    f.facts.summary = `${(count / sound.channels / sound.rate).toFixed(2)} seconds of ${{ 1: 'mono', 2: 'stereo' }[sound.channels] || `${sound.channels}-channel`} sound.`;
    const rest = length - count * step;
    if (rest) f.data(rest, 'Sound samples', { is: 'Half a sample. The sound does not divide evenly, so this last piece cannot be played.', change: 'You would not hear it.' });
  }

  function notes(f) {
    const kind = f.text(4, 'Kind of notes', { kind: 'signature', encoding: 'latin1', is: 'INFO means a list of short texts about the recording.', change: 'Players would skip all of the notes.' });
    while (kind === 'INFO' && f.left >= 8) {
      const what = INFO[f.peekText(4)] || 'note';
      f.text(4, 'Note name', { kind: 'signature', encoding: 'latin1', value: v => `${quote(v)}, the ${what}`, is: 'Four letters that say what the next text is. I stands for information.', change: 'The text would lose its label and players would not show it.' });
      const n = f.u32le('Note length', { kind: 'size', value: v => plural(v, 'byte'), is: 'How long the text is, counting the zero that ends it.', change: 'The notes after it would be misread.' });
      if (n) f.text(n, what[0].toUpperCase() + what.slice(1), { value: v => quote(v.replace(/\0+$/, '')), is: 'Text for the listener. It has no effect on the sound.', change: 'Your music player would show something else.' });
      if (n % 2 && f.left) f.u8('Even-out byte', { kind: 'filler', value: v => (v ? `${v}, usually zero` : 'a zero byte'), is: 'Every part must start at an even position, so an odd one gets an extra byte.', change: 'Its value does not matter, only that it is there.' });
    }
  }

  function chunk(f, sound) {
    const id = f.peekText(4), known = CHUNKS[id];
    const stated = f.peek('u32le', f.pos + 4);
    const label = id.trim() || 'unnamed';
    // Zero can be the truth: then the size at the start of the file still makes sense.
    const unfilled = v => v === 0xffffffff || (v === 0 && f.left > 0 && !(sound.end >= f.pos && sound.end <= f.size + 1));
    f.group(`${/^[\x20-\x7e]+$/.test(label) ? label : 'unreadable'}${known ? `: ${known[0]}` : ' chunk'}`, { kind: 'data', value: stated === undefined ? 'cut short' : size(stated + 8), is: known ? known[1] : 'A part Bytetour has no notes on. Players skip what they do not know, thanks to the length.', change: 'A player finds each part by hopping from length to length.' }, () => {
      f.text(4, `Name of ${label}`, { kind: 'signature', encoding: 'latin1', is: `${known ? known[1] : 'Four letters that name this part.'}${label.length < 4 ? ' Names always take four letters, so this one is filled up with a space.' : ''}`, change: id === 'data' || id === 'fmt ' ? 'The player would skip this part as unknown and then complain that there is nothing to play.' : 'The player would skip this part. The sound stays the same.' });
      let length = f.u32le(`Length of ${label}`, {
        kind: 'size', value: v => plural(v, 'byte'), is: `How many bytes belong to this part.${id === 'data' ? ' With 4 bytes for the length, a WAV file cannot go past 4 GB. Long concert recordings do run into this wall.' : ' The next part starts right behind it.'}`,
        change: id === 'data' ? 'Too small, and the recording ends early although the rest is still in the file. Too large, and the player reaches the end of the file while waiting for more.' : 'The player would look for the next part in the wrong place, and probably never find the sound.',
        problem: v => (id === 'data' && unfilled(v) ? 'The length was never filled in. The recorder probably stopped before it could go back and write it. Bytetour assumes the sound runs to the end of the file.' : undefined),
      });
      if (id === 'data' && unfilled(length)) length = f.left;
      if (id === 'data' && !length) { sound.found = sound.silent = true; }
      if (!length) return;
      if (id === 'data') sound.found = true;
      if (id === 'data') samples(f, length, sound);
      else if (id === 'fmt ' || id === 'LIST') {
        f.fence(length, () => {
          (id === 'LIST' ? notes : format)(f, sound);
          if (f.left) f.data(f.left, 'More contents', { is: 'Data Bytetour has no notes on.', change: 'Unknown.' });
        });
      } else f.data(length, `Contents of ${label}`, { is: known ? known[1] : 'Only the program that wrote it knows what it means.', change: 'The sound stays the same.' });
      if (length % 2 && f.left) f.u8('Even-out byte', { kind: 'filler', value: 'a spare byte', is: 'Every part must start at an even position, a habit from processors that read two bytes at a time.', change: 'Its value does not matter, only that it is there.' });
    });
  }

  bytetour.format({
    id: 'wav', name: 'WAV sound', wall: 60, preview: 'audio/wav',
    match: f => f.peekText(4, 0) === 'RIFF' && f.peekText(4, 8) === 'WAVE',
    parse(f) {
      const sound = {};
      f.text(4, 'Container name', { kind: 'signature', is: 'RIFF is a general box for labeled parts, introduced by Microsoft and IBM in 1991. WAV sounds, AVI videos and WebP pictures all live in the same kind of box.', change: 'Players would not recognize the file.' });
      sound.end = 8 + f.u32le('Size of the rest', {
        kind: 'size', value: v => plural(v, 'byte'), is: 'How much follows after this number. It is always 8 less than the size of the file, because the first 8 bytes do not count themselves.', change: 'Many players shrug and play on. Strict ones say the file is damaged.',
        problem: v => (v + 8 > f.size + 1 ? `This promises ${plural(v + 8 - f.size, 'byte')} more than the file has. It was cut off, or the recorder never came back to fill in the real size.` : undefined),
      });
      f.text(4, 'Contents type', { kind: 'signature', is: 'What is in the box. WAVE means sound.', change: 'The box would be opened, and then nobody would know what to do with it.' });
      // Past the stated end, go on only while the sound is still missing (some recorders leave the size empty).
      while (f.left && !(sound.found && f.pos >= sound.end)) chunk(f, sound);
      if (sound.coding === undefined) f.problem('There is no part named “fmt ”, so a player cannot tell how to play the sound.');
      if (!sound.found) f.problem('There is no part named “data”, so there is no sound to play.');
      if (f.left) f.data(f.left, 'Bytes after the end', { kind: 'filler', is: `The box ended here, going by the size at the start, but the file goes on. Players ignore this part.${sound.silent ? ' The file says that it holds no sound at all. If you expected some, it may be here: a recorder that stops suddenly never gets to write down the length.' : ''}`, change: 'You would hear no difference.' });
    },
    tour: [
      ['Container name', 'A box with labels', 'RIFF does not mean sound. It is a box whose parts each have a name and a length. A player walks from label to label until it finds what it needs.'],
      ['Number of channels', 'One microphone or two', 'A single number decides whether the samples belong to one ear or take turns between two.'],
      ['Sample rate', 'The speed of time', 'Flip a high bit in the second byte, then press play. The samples stay the same, but the melody does not.'],
      ['Number of bits per sample', 'How fine the ruler is', 'Each measurement is rounded to the nearest mark on a ruler. More bits, more marks, less hiss.'],
      ['Title', 'A label on the tape', 'Notes about the recording sit in a part of their own, which players without a display simply skip.'],
      ['Length of data', 'The promise', 'A recorder writes this number last, when it knows how long the recording became. If the battery dies first, it stays empty and the file seems to have no sound.'],
      ['Sound samples', 'Sound is a list of positions', 'Walk through the samples with the arrow keys and watch the mark move along the wave. Then try flipping the highest bit of a second byte: that is a click.'],
    ],
  });
})();
