/*
  Reads a Standard MIDI File (.mid): every note with its start and length in ticks, the tempo,
  the time signature and the names of the tracks. Notes are grouped into parts: one per track
  and channel, so a file that keeps everything in one track (format 0) still comes apart into
  its instruments. No dependencies, no audio: just the score.
*/

export interface MidiNote {
  midi: number;
  tick: number;
  ticks: number;
  velocity: number;
}

export interface MidiPart {
  /** Stable within the file: "track:channel". */
  id: string;
  name: string;
  channel: number;
  /** General MIDI program (0..127) of the part's first instrument, -1 if none was set. */
  program: number;
  drums: boolean;
  notes: MidiNote[];
}

export interface MidiFile {
  format: number;
  /** Ticks per quarter note. */
  ppq: number;
  /** The name of the first track, which is usually the song's title. */
  title: string;
  /** Microseconds per quarter note, from tick onward. */
  tempos: { tick: number; usPerQuarter: number }[];
  timeSignatures: { tick: number; num: number; den: number }[];
  parts: MidiPart[];
  /** Last tick of the file. */
  end: number;
}

export class MidiError extends Error {}

const FAMILIES = [
  'Piano', 'Bells', 'Organ', 'Guitar', 'Bass', 'Strings', 'Strings', 'Brass',
  'Reed', 'Flute', 'Synth lead', 'Synth pad', 'Synth', 'World', 'Percussion', 'Effects',
];

/** A short, friendly name for a General MIDI instrument. */
export function instrumentName(program: number, drums: boolean): string {
  if (drums) return 'Drums';
  if (program < 0) return 'Instrument';
  if (program >= 40 && program <= 44) return ['Violin', 'Viola', 'Cello', 'Double bass', 'Strings'][program - 40];
  if (program === 52 || program === 53 || program === 54) return 'Voices';
  if (program === 56) return 'Trumpet';
  if (program >= 64 && program <= 67) return 'Saxophone';
  if (program === 71) return 'Clarinet';
  if (program === 73) return 'Flute';
  if (program === 24 || program === 25) return 'Guitar';
  return FAMILIES[program >> 3];
}

export function parseMidi(buf: ArrayBuffer | Uint8Array): MidiFile {
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let p = 0;
  const need = (n: number) => {
    if (p + n > b.length) throw new MidiError('The file ends too early');
  };
  const u8 = () => {
    need(1);
    return b[p++];
  };
  const u16 = () => (u8() << 8) | u8();
  const u32 = () => ((u16() << 16) | u16()) >>> 0;
  const str = (n: number) => {
    need(n);
    const s = b.subarray(p, p + n);
    p += n;
    return s;
  };
  const vlq = () => {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const c = u8();
      v = (v << 7) | (c & 0x7f);
      if (!(c & 0x80)) return v;
    }
    throw new MidiError('Bad number in the file');
  };
  const text = (bytes: Uint8Array) => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    } catch {
      return new TextDecoder('windows-1252').decode(bytes).trim();
    }
  };

  // a RIFF-wrapped MIDI (.rmi) holds the real file in its "data" chunk
  if (b.length > 20 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF') {
    p = 12;
    while (p + 8 <= b.length) {
      const id = String.fromCharCode(...str(4));
      const len = b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24);
      p += 4;
      if (id === 'data') return parseMidi(b.subarray(p, p + len));
      p += len + (len & 1);
    }
    throw new MidiError('Not a MIDI file');
  }

  // find the header (some files carry a few bytes in front of it)
  const start = (() => {
    for (let i = 0; i + 4 <= Math.min(b.length, 512); i++) {
      if (b[i] === 0x4d && b[i + 1] === 0x54 && b[i + 2] === 0x68 && b[i + 3] === 0x64) return i;
    }
    throw new MidiError('Not a MIDI file');
  })();
  p = start + 4;
  const hlen = u32();
  const hstart = p;
  const format = u16();
  const ntracks = u16();
  const division = u16();
  if (division & 0x8000) throw new MidiError('This MIDI file counts time in video frames, which is not supported');
  const ppq = division || 480;
  p = hstart + hlen;

  const tempos: MidiFile['tempos'] = [];
  const timeSignatures: MidiFile['timeSignatures'] = [];
  const parts = new Map<string, MidiPart>();
  let title = '';
  let end = 0;

  for (let t = 0; t < ntracks && p + 8 <= b.length; t++) {
    const id = String.fromCharCode(...str(4));
    const len = u32();
    const trackEnd = Math.min(b.length, p + len);
    if (id !== 'MTrk') {
      p = trackEnd;
      t--;
      continue;
    }
    let tick = 0;
    let status = 0;
    let trackName = '';
    const program = new Array(16).fill(-1);
    // notes still sounding, per channel and key (a key can be struck again before it is let go)
    const open = new Map<number, { tick: number; velocity: number }[]>();
    const part = (ch: number) => {
      const key = `${t}:${ch}`;
      let pt = parts.get(key);
      if (!pt) {
        pt = { id: key, name: '', channel: ch, program: program[ch], drums: ch === 9, notes: [] };
        parts.set(key, pt);
      }
      if (pt.program < 0) pt.program = program[ch];
      return pt;
    };
    const close = (ch: number, key: number, at: number) => {
      const list = open.get(ch * 128 + key);
      const on = list?.shift();
      if (!on) return;
      part(ch).notes.push({ midi: key, tick: on.tick, ticks: Math.max(1, at - on.tick), velocity: on.velocity });
    };

    while (p < trackEnd) {
      tick += vlq();
      let s = b[p];
      if (s & 0x80) p++;
      else if (status) s = status;
      else throw new MidiError('Damaged track');
      if (s === 0xff) {
        const type = u8();
        const n = vlq();
        const data = str(n);
        if (type === 0x2f) break;
        if (type === 0x51 && n >= 3) tempos.push({ tick, usPerQuarter: (data[0] << 16) | (data[1] << 8) | data[2] });
        else if (type === 0x58 && n >= 2) timeSignatures.push({ tick, num: data[0], den: 2 ** data[1] });
        else if (type === 0x03 && !trackName) trackName = text(data);
        continue;
      }
      if (s === 0xf0 || s === 0xf7) {
        p += vlq();
        continue;
      }
      if (s >= 0xf0) continue; // system messages carry no data in a file
      status = s;
      const ch = s & 0x0f;
      const kind = s & 0xf0;
      if (kind === 0xc0 || kind === 0xd0) {
        const v = u8();
        if (kind === 0xc0) {
          program[ch] = v;
          const pt = parts.get(`${t}:${ch}`);
          if (pt && pt.program < 0) pt.program = v;
        }
        continue;
      }
      const d1 = u8();
      const d2 = u8();
      if (kind === 0x90 && d2 > 0) {
        const k = ch * 128 + d1;
        if (!open.has(k)) open.set(k, []);
        open.get(k)!.push({ tick, velocity: d2 });
        part(ch);
      } else if (kind === 0x80 || kind === 0x90) {
        close(ch, d1, tick);
      }
    }
    // anything never let go ends with the track
    for (const [k] of open) while (open.get(k)!.length) close(k >> 7, k & 127, tick);
    for (const pt of parts.values()) if (pt.id.startsWith(`${t}:`)) pt.name = trackName;
    if (t === 0 && trackName) title = trackName;
    end = Math.max(end, tick);
    p = trackEnd;
  }

  const list = [...parts.values()].filter((pt) => pt.notes.length);
  for (const pt of list) pt.notes.sort((a, c) => a.tick - c.tick || a.midi - c.midi);
  // in a format 1 file the first track is usually only the tempo map; if its name is the only
  // name a part has, it is the song's title, not the part's
  for (const pt of list) if (format === 1 && pt.name === title && !pt.id.startsWith('0:')) pt.name = '';
  tempos.sort((a, c) => a.tick - c.tick);
  timeSignatures.sort((a, c) => a.tick - c.tick);
  if (!list.length) throw new MidiError('There are no notes in this file');
  return { format, ppq, title, tempos, timeSignatures, parts: list, end };
}
