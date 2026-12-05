/*
  From notes played (heard through the microphone, or from a MIDI or computer keyboard, timed in
  seconds) to a song file: on the beat, and shared between the two hands.

  - Played to the metronome: the beat is known. What is left is the delay of the microphone and
    speakers (the same for every note): it is measured from how the notes sit around the beats,
    and taken away.
  - Played freely: the beat is found from the notes (dynamic-programming beat tracking, after
    Ellis 2007), so a tempo that drifts a little is followed; every beat found becomes one beat of
    a steady tempo.
  - Hands: below and above a split point that follows the music, and no hand stretches wider
    than it can.
*/
import { writeMidi, type BeatGrid, type TimedNote } from './midiWrite.ts';

export type { BeatGrid, TimedNote };

/** The pitches of the metronome's clicks (see piano.click: 1320 and 1760 Hz), E6 and A6. */
export const CLICK_MIDI = [88, 93];

/** Groups of notes struck together (within 60 ms). */
function strikes(notes: TimedNote[]): TimedNote[][] {
  const sorted = [...notes].sort((a, b) => a.start - b.start || a.midi - b.midi);
  const out: TimedNote[][] = [];
  for (const n of sorted) {
    const g = out[out.length - 1];
    if (g && n.start - g[0].start < 0.06) g.push(n);
    else out.push([n]);
  }
  return out;
}

/**
 * The delay common to all notes, measured on the grid of half beats: the notes' average place
 * between grid lines (as an angle, so early and late average out). Only taken away when the
 * notes clearly sit on the grid, and never more than `max` seconds.
 */
export function gridDelay(notes: TimedNote[], grid: BeatGrid, max = 0.15): number {
  const step = 60 / grid.bpm / 2;
  let x = 0;
  let y = 0;
  let w = 0;
  for (const g of strikes(notes)) {
    const ph = (2 * Math.PI * (g[0].start - grid.start)) / step;
    const weight = 0.5 + Math.max(...g.map((n) => n.velocity));
    x += Math.cos(ph) * weight;
    y += Math.sin(ph) * weight;
    w += weight;
  }
  if (!w || Math.hypot(x, y) / w < 0.35) return 0;
  const d = (Math.atan2(y, x) / (2 * Math.PI)) * step;
  return Math.max(-max, Math.min(max, d));
}

export const shiftNotes = (notes: TimedNote[], by: number): TimedNote[] => notes.map((n) => ({ ...n, start: n.start - by, end: n.end - by }));

/**
 * Finds the beats in freely played notes. Returns the beat times, and the notes moved onto a
 * steady tempo (each beat found lasting exactly one beat of it).
 */
export function trackBeats(notes: TimedNote[], beatsPerBar: number): { notes: TimedNote[]; grid: BeatGrid; beats: number[] } {
  const groups = strikes(notes);
  const FPS = 100;
  if (groups.length < 4) {
    const start = groups[0]?.[0].start ?? 0;
    return { notes, grid: { bpm: 90, beatsPerBar, start }, beats: [] };
  }
  const t0 = groups[0][0].start - 0.5;
  const len = Math.ceil((groups[groups.length - 1][0].start - t0 + 2) * FPS);
  // how strongly a note starts at each moment (chords and loud notes more), a little blurred
  const env = new Float64Array(len);
  for (const g of groups) {
    const c = (g[0].start - t0) * FPS;
    const w = (0.6 + Math.max(...g.map((n) => n.velocity))) * Math.sqrt(g.length);
    for (let i = Math.max(0, Math.floor(c - 6)); i <= Math.min(len - 1, Math.ceil(c + 6)); i++) env[i] += w * Math.exp(-0.5 * ((i - c) / 2) ** 2);
  }
  // the tempo: the beat length at which the notes repeat most, preferring moderate tempos
  // (a gentle preference around 100 a minute, so a fast beat and one twice as slow are told apart)
  let best = 0;
  let period = FPS * 0.6;
  for (let p = Math.round(FPS * 0.3); p <= Math.round(FPS * 1.4); p++) {
    let ac = 0;
    for (let i = 0; i + p < len; i++) ac += env[i] * env[i + p];
    // (half and double the beat also repeat when the beat is right)
    let ac2 = 0;
    for (let i = 0; i + 2 * p < len; i++) ac2 += env[i] * env[i + 2 * p];
    const prior = Math.exp(-0.5 * (Math.log2(p / (FPS * 0.6)) / 0.9) ** 2);
    const s = (ac + 0.5 * ac2) * prior;
    if (s > best) {
      best = s;
      period = p;
    }
  }
  // the beats: each falls on notes where it can, about one beat after the one before
  const score = new Float64Array(len);
  const from = new Int32Array(len).fill(-1);
  const TIGHT = 6;
  for (let i = 0; i < len; i++) {
    let bestPrev = 0;
    let arg = -1;
    for (let j = Math.max(0, i - Math.round(period * 2)); j <= i - Math.round(period / 2); j++) {
      const v = score[j] - TIGHT * Math.log((i - j) / period) ** 2;
      if (arg < 0 || v > bestPrev) {
        bestPrev = v;
        arg = j;
      }
    }
    score[i] = env[i] + (arg >= 0 ? Math.max(0, bestPrev) : 0);
    from[i] = arg >= 0 && bestPrev > 0 ? arg : -1;
  }
  // end on the best beat near the last note, and trace back
  const lastNote = Math.round((groups[groups.length - 1][0].start - t0) * FPS);
  let end = lastNote;
  for (let i = Math.max(0, lastNote - Math.round(period / 2)); i <= Math.min(len - 1, lastNote + Math.round(period / 2)); i++) if (score[i] > score[end]) end = i;
  const beatFrames: number[] = [];
  for (let i = end; i >= 0; i = from[i]) {
    beatFrames.unshift(i);
    if (from[i] < 0) break;
  }
  let beats = beatFrames.map((f) => t0 + f / FPS);
  // beats before the first one found and after the last, at the tempo there
  const firstNote = groups[0][0].start;
  while (beats.length >= 2 && beats[0] > firstNote + 0.05) beats.unshift(beats[0] - (beats[1] - beats[0]));
  if (beats.length < 2) beats = [firstNote, firstNote + period / FPS];
  const lastEnd = Math.max(...notes.map((n) => n.end));
  while (beats[beats.length - 1] < lastEnd + 0.05) beats.push(2 * beats[beats.length - 1] - beats[beats.length - 2]);

  const spb = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : period / FPS;
  const bpm = Math.round(60 / spb);
  const steady = 60 / bpm;
  // seconds on the steady tempo, from the beats found
  const warp = (t: number) => {
    let k = 0;
    while (k < beats.length - 2 && beats[k + 1] <= t) k++;
    return (k + (t - beats[k]) / (beats[k + 1] - beats[k])) * steady;
  };
  const moved = notes.map((n) => ({ ...n, start: warp(n.start), end: Math.max(warp(n.start) + 0.05, warp(n.end)) }));
  // beat 1: the beat of the first note
  const first = Math.min(...moved.map((n) => n.start));
  const start = Math.round(first / steady) * steady;
  return { notes: moved, grid: { bpm, beatsPerBar, start }, beats };
}

/** Shares the notes between the hands: below and above a split that follows the music. */
export function splitHands(notes: TimedNote[]): { right: TimedNote[]; left: TimedNote[] } {
  if (!notes.length) return { right: [], left: [] };
  const all = notes.map((n) => n.midi).sort((a, b) => a - b);
  const low = all[Math.floor(all.length * 0.05)];
  const high = all[Math.floor(all.length * 0.95)];
  // all within one hand's reach: one hand plays everything
  if (high - low <= 12) {
    const med = all[all.length >> 1];
    return med >= 55 ? { right: notes, left: [] } : { right: [], left: notes };
  }
  const right: TimedNote[] = [];
  const left: TimedNote[] = [];
  let split = Math.max(low + 6, Math.min(high - 6, 60));
  let lastR = split + 7;
  let lastL = split - 7;
  const REACH = 12; // the widest a hand comfortably plays at once (an octave)
  for (const g of strikes(notes)) {
    g.sort((a, b) => a.midi - b.midi);
    let r = g.filter((n) => n.midi >= split);
    let l = g.filter((n) => n.midi < split);
    // a single note, or all on one side: it goes to the hand that was nearer to it
    if (!l.length || !r.length) {
      const m = (g[0].midi + g[g.length - 1].midi) / 2;
      if (Math.abs(m - lastL) + 3 < Math.abs(m - lastR) && g[g.length - 1].midi < split + 5) {
        l = g;
        r = [];
      } else if (Math.abs(m - lastR) + 3 < Math.abs(m - lastL) && g[0].midi >= split - 5) {
        r = g;
        l = [];
      }
    }
    // no hand stretches wider than it can: the lowest notes of a too-wide right hand go left
    while (r.length > 1 && r[r.length - 1].midi - r[0].midi > REACH && (!l.length || r[0].midi - l[0].midi <= REACH)) l.push(r.shift()!);
    while (l.length > 1 && l[l.length - 1].midi - l[0].midi > REACH && (!r.length || r[r.length - 1].midi - l[l.length - 1].midi <= REACH)) r.unshift(l.pop()!);
    // and no hand plays more than five notes
    while (r.length > 5) l.push(r.shift()!);
    while (l.length > 5) r.unshift(l.pop()!);
    right.push(...r);
    left.push(...l);
    if (r.length) lastR = r.reduce((a, n) => a + n.midi, 0) / r.length;
    if (l.length) lastL = l.reduce((a, n) => a + n.midi, 0) / l.length;
    // the split follows the gap between the hands
    if (r.length && l.length) split = Math.round(0.6 * split + 0.4 * ((r[0].midi + l[l.length - 1].midi) / 2 + 0.5));
  }
  return { right, left };
}

/**
 * How late the microphone hears what the speaker plays, from the metronome's count-in clicks in
 * the recording: each is a short tone of a known pitch, sent at a known time, so the moment its
 * pitch suddenly sounds (within `within` seconds after) is found. The middle value of the delays
 * found, or null when the microphone did not hear the clicks (headphones).
 * `clicks` are on the recording's clock: seconds from its first sample.
 */
export function clickDelay(audio: Float32Array, sr: number, clicks: { at: number; hz: number }[], within = 0.45): number | null {
  const found: number[] = [];
  const box = Math.max(1, Math.round(sr * 0.002));
  for (const c of clicks) {
    const a = Math.max(0, Math.round((c.at - 0.06) * sr));
    const b = Math.min(audio.length, Math.round((c.at + within) * sr));
    if (b - a < box * 4) continue;
    // the strength of the click's pitch over time: the sound turned down by that pitch, smoothed
    const w = (2 * Math.PI * c.hz) / sr;
    const re = new Float64Array(b - a);
    const im = new Float64Array(b - a);
    for (let i = a; i < b; i++) {
      re[i - a] = audio[i] * Math.cos(w * i);
      im[i - a] = -audio[i] * Math.sin(w * i);
    }
    const env = new Float64Array(b - a);
    let sr2 = 0;
    let si = 0;
    for (let i = 0; i < b - a; i++) {
      sr2 += re[i];
      si += im[i];
      if (i >= box) {
        sr2 -= re[i - box];
        si -= im[i - box];
      }
      // (centred: the box ends at i, so its middle is half a box earlier)
      const at = i - (box >> 1);
      if (at >= 0) env[at] = Math.hypot(sr2, si) / box;
    }
    let peak = 0;
    let peakAt = 0;
    for (let i = 0; i < env.length; i++) {
      if (env[i] > peak) {
        peak = env[i];
        peakAt = i;
      }
    }
    // the background: the quieter half of the moments before the peak
    const before = Array.from(env.subarray(0, Math.max(1, peakAt - box * 2))).sort((x, y) => x - y);
    const base = before[Math.floor(before.length * 0.5)] ?? 0;
    if (peak < base * 6 || peak <= 0) continue;
    let i = peakAt;
    while (i > 0 && env[i - 1] >= base + (peak - base) * 0.5) i--;
    // (half the click's strength is reached 1 ms after it starts)
    found.push((a + i) / sr - 0.001 - c.at);
  }
  if (found.length < 2) return null;
  found.sort((x, y) => x - y);
  // (the clicks must agree: one heard late by chance does not count)
  const mid = found[found.length >> 1];
  const agree = found.filter((d) => Math.abs(d - mid) < 0.02);
  return agree.length >= 2 ? agree.reduce((x, y) => x + y, 0) / agree.length : null;
}

/**
 * Notes heard that are the metronome's own clicks (heard by the microphone from the speaker):
 * the click's pitch, at the time of a click (heard up to `late` seconds after it).
 */
export function dropClicks(notes: TimedNote[], clicks: number[], pitches: number[], late = 0.06): TimedNote[] {
  return notes.filter((n) => !(pitches.includes(n.midi) && clicks.some((c) => n.start >= c - 0.04 && n.start <= c + late)));
}

export interface RecordingResult {
  midi: ArrayBuffer;
  grid: BeatGrid;
  /** the notes as they will be kept (moved onto the beat), for showing */
  right: TimedNote[];
  left: TimedNote[];
}

/**
 * The finished song file. With `grid`, the notes were played to that beat, and a delay common to
 * all of them of up to `maxDelay` seconds (the player's, or a microphone's) is found and taken
 * out; without, the beat is found.
 */
export function recordingToMidi(
  notes: TimedNote[],
  o: { grid?: BeatGrid; beatsPerBar: number; title: string; maxDelay?: number },
): RecordingResult {
  let grid: BeatGrid;
  let moved: TimedNote[];
  if (o.grid) {
    grid = o.grid;
    moved = o.maxDelay ? shiftNotes(notes, gridDelay(notes, grid, o.maxDelay)) : notes;
  } else {
    const t = trackBeats(notes, o.beatsPerBar);
    grid = t.grid;
    moved = t.notes;
  }
  const { right, left } = splitHands(moved);
  const tracks = [
    { name: 'Right hand', notes: right },
    { name: 'Left hand', notes: left },
  ].filter((t) => t.notes.length);
  return { midi: writeMidi(tracks, grid, o.title), grid, right, left };
}

/**
 * Notes heard through the microphone to a song. `delay` is how late the microphone hears (from
 * clickDelay, or null if unknown), `clicks` the times every click was played aloud; all on the
 * recording's clock.
 */
export function fromMicrophone(
  heard: TimedNote[],
  o: { delay: number | null; clicks: number[]; grid: BeatGrid; title: string },
): RecordingResult {
  const notes = dropClicks(heard, o.clicks, CLICK_MIDI, (o.delay ?? 0.15) + 0.08);
  const shifted = o.delay === null ? notes : shiftNotes(notes, o.delay);
  // (what is left: the player's own lateness or earliness, which is small)
  return recordingToMidi(shifted, { grid: o.grid, beatsPerBar: o.grid.beatsPerBar, title: o.title, maxDelay: o.delay === null ? 0.15 : 0.08 });
}
