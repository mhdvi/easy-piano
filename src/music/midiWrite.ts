/*
  Writes notes timed in seconds as a standard MIDI file (format 1, one track per part), on a beat
  grid: a tempo and a number of beats to the bar, with beat 1 of bar 1 at a given moment. Used to
  keep a recorded song the same way as an imported one (see mySongs.ts).
*/

export interface TimedNote {
  midi: number;
  /** seconds */
  start: number;
  end: number;
  /** 0..1 */
  velocity: number;
}

export interface BeatGrid {
  bpm: number;
  beatsPerBar: number;
  /** when beat 1 of bar 1 falls, in seconds */
  start: number;
}

export interface TrackOut {
  name: string;
  notes: TimedNote[];
  /** General MIDI program (0 = grand piano) */
  program?: number;
}

const PPQ = 480;

class Bytes {
  data: number[] = [];
  u8(...v: number[]) {
    this.data.push(...v.map((x) => x & 0xff));
  }
  u16(v: number) {
    this.u8(v >> 8, v);
  }
  u32(v: number) {
    this.u8(v >>> 24, v >>> 16, v >>> 8, v);
  }
  vlq(v: number) {
    const out = [v & 0x7f];
    while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
    this.u8(...out);
  }
  text(s: string) {
    const b = new TextEncoder().encode(s);
    this.vlq(b.length);
    this.u8(...b);
  }
}

function chunk(out: Bytes, id: string, body: Bytes) {
  out.u8(...[...id].map((c) => c.charCodeAt(0)));
  out.u32(body.data.length);
  for (const v of body.data) out.data.push(v);
}

/** The song as MIDI file bytes. Notes before beat 1 get whole bars of their own in front. */
export function writeMidi(tracks: TrackOut[], grid: BeatGrid, title: string): ArrayBuffer {
  const spb = 60 / grid.bpm;
  const barS = spb * grid.beatsPerBar;
  const first = Math.min(Infinity, ...tracks.flatMap((t) => t.notes.map((n) => n.start)));
  let start = grid.start;
  // (a note just before the beat is a note played a little early, not a bar of its own)
  while (first < start - spb * 0.3) start -= barS;
  const tick = (t: number) => Math.max(0, Math.round(((t - start) / spb) * PPQ));

  const out = new Bytes();
  const head = new Bytes();
  head.u16(1);
  head.u16(tracks.length + 1);
  head.u16(PPQ);
  chunk(out, 'MThd', head);

  // the conductor track: name, tempo, time signature
  const t0 = new Bytes();
  t0.vlq(0);
  t0.u8(0xff, 0x03);
  t0.text(title);
  t0.vlq(0);
  t0.u8(0xff, 0x51, 3);
  const us = Math.round(60e6 / grid.bpm);
  t0.u8(us >> 16, us >> 8, us);
  // (beats are written as quarter notes: 6/8 felt in two would be 2/4 here, which plays the same)
  t0.vlq(0);
  t0.u8(0xff, 0x58, 4, Math.max(1, Math.min(32, Math.round(grid.beatsPerBar))), 2, 24, 8);
  t0.vlq(0);
  t0.u8(0xff, 0x2f, 0);
  chunk(out, 'MTrk', t0);

  tracks.forEach((tr, i) => {
    const ch = i % 16 === 9 ? 10 : i % 16; // never the drum channel
    const b = new Bytes();
    b.vlq(0);
    b.u8(0xff, 0x03);
    b.text(tr.name);
    b.vlq(0);
    b.u8(0xc0 | ch, tr.program ?? 0);
    const ev: { at: number; on: boolean; midi: number; vel: number }[] = [];
    for (const n of tr.notes) {
      const a = tick(n.start);
      const z = Math.max(a + 1, tick(n.end));
      const vel = Math.max(1, Math.min(127, Math.round(n.velocity * 127)));
      ev.push({ at: a, on: true, midi: n.midi, vel }, { at: z, on: false, midi: n.midi, vel: 0 });
    }
    // (at the same moment a key is let go before it is struck again)
    ev.sort((x, y) => x.at - y.at || Number(x.on) - Number(y.on));
    let now = 0;
    for (const e of ev) {
      b.vlq(e.at - now);
      now = e.at;
      b.u8((e.on ? 0x90 : 0x80) | ch, e.midi, e.on ? e.vel : 64);
    }
    b.vlq(0);
    b.u8(0xff, 0x2f, 0);
    chunk(out, 'MTrk', b);
  });
  return new Uint8Array(out.data).buffer;
}
