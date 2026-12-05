import { instrumentName, type MidiFile, type MidiPart } from './midi.ts';
import { finishSong, type HandNote } from './parse.ts';
import { keyPos } from './theory.ts';
import type { Song } from './types.ts';

/*
  Turns a MIDI file into a song a beginner can learn: the parts the player picks go to the right
  hand, the left hand or both (split at middle C); the timing is tidied to the nearest quarter or
  third of a beat; each hand is moved to a comfortable octave and kept from crossing the other;
  chords are kept to what one hand can hold (or to one note at a time, the default); and a note
  is let go when the same hand plays its next one.
*/

export type PartUse = 'off' | 'R' | 'L' | 'both';

export interface ImportChoice {
  /** What to do with each part, by part id. */
  use: Record<string, PartUse>;
  /** One note at a time in each hand: the melody on top, the lowest note below. */
  simple: boolean;
  /** Keep every note where it was played (a recording), instead of moving each hand to its usual octave. */
  keepOctaves?: boolean;
}

export interface ImportMeta {
  id: string;
  title: string;
  artist: string;
}

export interface PartInfo {
  id: string;
  /** e.g. "Melody" or "Bass guitar"; the track's name when it has one. */
  name: string;
  instrument: string;
  notes: number;
  /** Where it sits: "high", "middle" or "low". */
  register: 'high' | 'middle' | 'low';
  drums: boolean;
}

const median = (xs: number[]) => {
  if (!xs.length) return 60;
  const s = xs.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
};

/** Share of a part's notes that start while another of its notes still sounds. */
function overlap(p: MidiPart): number {
  let n = 0;
  let endMax = -1;
  for (const x of p.notes) {
    if (x.tick < endMax - 2) n++;
    endMax = Math.max(endMax, x.tick + x.ticks);
  }
  return p.notes.length ? n / p.notes.length : 0;
}

export function describeParts(f: MidiFile): PartInfo[] {
  return f.parts.map((p) => {
    const m = median(p.notes.map((n) => n.midi));
    return {
      id: p.id,
      name: p.name,
      instrument: instrumentName(p.program, p.drums),
      notes: p.notes.length,
      register: m >= 64 ? 'high' : m >= 52 ? 'middle' : 'low',
      drums: p.drums,
    };
  });
}

const MELODY_NAME = /melod|vocal|voice|lead|sing|solo|soprano|tune|ملودی|آواز|خوانند|صدا/i;
const BASS_NAME = /bass|باس/i;
const isBass = (p: MidiPart) => (p.program >= 32 && p.program <= 39) || BASS_NAME.test(p.name);
const isPiano = (p: MidiPart) => p.program >= 0 && p.program <= 7;

/** A sensible first guess: the melody in the right hand and the bass in the left. */
export function suggestChoice(f: MidiFile): ImportChoice {
  const use: Record<string, PartUse> = {};
  for (const p of f.parts) use[p.id] = 'off';
  const real = f.parts.filter((p) => !p.drums && p.notes.length >= 8);
  const pool = real.length ? real : f.parts.filter((p) => !p.drums);
  if (!pool.length) return { use, simple: true };

  const med = (p: MidiPart) => median(p.notes.map((n) => n.midi));
  const pianos = pool.filter(isPiano);
  // a piano piece: one piano part covering both hands, or two piano parts (one per hand)
  if (pool.length === 1 || (pianos.length === pool.length && pianos.length <= 2)) {
    if (pool.length === 1) {
      const lo = pool[0].notes.filter((n) => n.midi < 60).length;
      const wide = lo > pool[0].notes.length * 0.2 && lo < pool[0].notes.length * 0.8;
      use[pool[0].id] = wide ? 'both' : med(pool[0]) < 55 ? 'L' : 'R';
      return { use, simple: true };
    }
    const [a, b] = pool.slice().sort((x, y) => med(y) - med(x));
    use[a.id] = 'R';
    use[b.id] = 'L';
    return { use, simple: true };
  }

  const score = (p: MidiPart) =>
    (MELODY_NAME.test(p.name) ? 4 : 0) +
    (1 - overlap(p)) * 2.5 +
    Math.min(med(p), 84) / 30 +
    Math.log10(p.notes.length) -
    (isBass(p) ? 6 : 0);
  const melody = pool.reduce((a, b) => (score(b) > score(a) ? b : a));
  use[melody.id] = 'R';
  const basses = pool.filter((p) => p !== melody && (isBass(p) || med(p) < 50));
  if (basses.length) {
    const bass = basses.reduce((a, b) => (isBass(b) && !isBass(a) ? b : isBass(a) && !isBass(b) ? a : b.notes.length > a.notes.length ? b : a));
    use[bass.id] = 'L';
  }
  return { use, simple: true };
}

/** Nearest quarter or third of a beat (a third only when it is clearly closer: triplets). */
export function snap(x: number): number {
  const a = Math.round(x * 4) / 4;
  const b = Math.round(x * 3) / 3;
  return Math.abs(b - x) < Math.abs(a - x) - 0.02 ? b : a;
}

interface Group {
  start: number;
  notes: { midi: number; end: number }[];
}

function groupsOf(notes: { midi: number; start: number; end: number }[]): Group[] {
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  const out: Group[] = [];
  for (const n of notes) {
    const g = out[out.length - 1];
    if (g && n.start - g.start < 0.13) {
      const same = g.notes.find((x) => x.midi === n.midi);
      if (same) same.end = Math.max(same.end, n.end);
      else g.notes.push({ midi: n.midi, end: n.end });
    } else out.push({ start: n.start, notes: [{ midi: n.midi, end: n.end }] });
  }
  return out;
}

/** What one hand can hold: the melody note (top, or bottom for the left hand) and up to two more within reach. */
function thin(g: Group, hand: 'R' | 'L', simple: boolean) {
  const sorted = g.notes.slice().sort((a, b) => (hand === 'R' ? b.midi - a.midi : a.midi - b.midi));
  const lead = sorted[0];
  if (simple) {
    g.notes = [lead];
    return;
  }
  const keep = [lead];
  for (const n of sorted.slice(1)) {
    if (keep.length >= 3) break;
    if (Math.abs(keyPos(n.midi) - keyPos(lead.midi)) <= 6.5) keep.push(n);
  }
  g.notes = keep;
}

function shift(gs: Group[], by: number) {
  for (const g of gs) for (const n of g.notes) n.midi += by;
}

const allMidis = (gs: Group[]) => gs.flatMap((g) => g.notes.map((n) => n.midi));

export function midiToSong(f: MidiFile, choice: ImportChoice, meta: ImportMeta): Song {
  const beat = (tick: number) => tick / f.ppq;
  const raw = { R: [] as { midi: number; start: number; end: number }[], L: [] as { midi: number; start: number; end: number }[] };
  for (const p of f.parts) {
    const use = choice.use[p.id] ?? 'off';
    if (use === 'off') continue;
    for (const n of p.notes) {
      const hand = use === 'both' ? (n.midi >= 60 ? 'R' : 'L') : use;
      const start = snap(beat(n.tick));
      // the length is tidied on its own, so a note played a little early does not come out an odd length
      raw[hand].push({ midi: n.midi, start, end: start + Math.max(0.25, snap(beat(n.ticks))) });
    }
  }
  const all = [...raw.R, ...raw.L];
  if (!all.length) throw new Error('Choose at least one part to play');

  // bars and tempo
  const firstTick = Math.min(...f.parts.flatMap((p) => (choice.use[p.id] ?? 'off') === 'off' ? [] : [p.notes[0].tick]));
  const ts = f.timeSignatures.filter((t) => t.tick <= firstTick).pop() ?? f.timeSignatures[0] ?? { num: 4, den: 4 };
  const beatsPerBar = Math.max(1, (ts.num * 4) / ts.den);
  const bpm = Math.round(Math.max(30, Math.min(260, 60e6 / mainTempo(f))));

  // drop the empty bars before the first note
  const first = Math.min(...all.map((n) => n.start));
  const lead = Math.floor(first / beatsPerBar + 1e-6) * beatsPerBar;
  for (const n of all) {
    n.start -= lead;
    n.end -= lead;
  }

  const hands = { R: groupsOf(raw.R), L: groupsOf(raw.L) };
  for (const hand of ['R', 'L'] as const) for (const g of hands[hand]) thin(g, hand, choice.simple);

  // each hand in its comfortable octave: the melody around and above middle C, the bass below
  const r = hands.R;
  const l = hands.L;
  for (let i = 0; i < 4 && !choice.keepOctaves && r.length && median(allMidis(r)) < 60 && Math.max(...allMidis(r)) + 12 <= 108; i++) shift(r, 12);
  for (let i = 0; i < 4 && !choice.keepOctaves && r.length && median(allMidis(r)) > 84 && Math.min(...allMidis(r)) - 12 >= 21; i++) shift(r, -12);
  for (let i = 0; i < 4 && !choice.keepOctaves && l.length && median(allMidis(l)) > 50 && Math.min(...allMidis(l)) - 12 >= 21; i++) shift(l, -12);
  for (let i = 0; i < 4 && !choice.keepOctaves && l.length && median(allMidis(l)) < 36 && Math.max(...allMidis(l)) + 12 <= 108; i++) shift(l, 12);

  // let go of each note when the same hand plays its next one
  for (const gs of [r, l]) {
    gs.forEach((g, i) => {
      const next = gs[i + 1]?.start ?? Infinity;
      for (const n of g.notes) n.end = Math.max(g.start + Math.min(0.25, next - g.start), Math.min(n.end, next));
    });
  }

  // keep the hands apart: a left-hand note that would reach into the right hand goes down an octave
  for (const g of l) {
    const end = Math.max(...g.notes.map((n) => n.end));
    const over = r.filter((x) => x.start < end - 1e-6 && Math.max(...x.notes.map((n) => n.end)) > g.start + 1e-6);
    if (!over.length) continue;
    const rLow = Math.min(...over.flatMap((x) => x.notes.map((n) => n.midi)));
    for (let i = 0; i < 2 && Math.max(...g.notes.map((n) => n.midi)) > rLow - 3 && Math.min(...g.notes.map((n) => n.midi)) - 12 >= 21; i++) {
      for (const n of g.notes) n.midi -= 12;
    }
    // still in the way (the right hand is very low): leave that left-hand note out
    g.notes = g.notes.filter((n) => n.midi <= rLow - 3);
  }

  const toNotes = (gs: Group[]): HandNote[] =>
    gs.flatMap((g) =>
      g.notes.map((n) => {
        let midi = n.midi;
        while (midi < 21) midi += 12;
        while (midi > 108) midi -= 12;
        return { midi, start: g.start, dur: n.end - g.start };
      }),
    );
  const right = toNotes(r);
  const left = toNotes(l);
  const lastEnd = Math.max(...[...right, ...left].map((n) => n.start + n.dur));
  const length = Math.max(beatsPerBar, Math.ceil(lastEnd / beatsPerBar - 1e-6) * beatsPerBar);

  const seconds = (length * 60) / bpm;
  const perSecond = (right.length + left.length) / seconds;
  const chords = [...r, ...l].filter((g) => g.notes.length > 1).length / Math.max(1, r.length + l.length);
  const level = Math.min(4, 1 + (perSecond > 1.3 ? 1 : 0) + (perSecond > 2.2 ? 1 : 0) + (perSecond > 3.2 || chords > 0.3 ? 1 : 0)) as 1 | 2 | 3 | 4;

  return finishSong(
    {
      id: meta.id,
      title: meta.title || 'My song',
      composer: meta.artist || 'My song',
      blurb: 'One of your own songs, from a MIDI file. It is kept on this device only.',
      level,
      bpm,
      beatsPerBar,
      mood: 'My song',
      tags: ['My songs'],
      palette: paletteFor(meta.title || meta.id),
    },
    right,
    left,
    length,
  );
}

/** The tempo that lasts longest in the file (microseconds per quarter note). */
function mainTempo(f: MidiFile): number {
  const ts = f.tempos.length ? f.tempos : [{ tick: 0, usPerQuarter: 500000 }];
  const span = new Map<number, number>();
  ts.forEach((t, i) => {
    const until = ts[i + 1]?.tick ?? Math.max(f.end, t.tick + 1);
    span.set(t.usPerQuarter, (span.get(t.usPerQuarter) ?? 0) + until - t.tick);
  });
  // a file whose first tempo comes after some notes still starts at 120 bpm
  if (ts[0].tick > 0) span.set(500000, (span.get(500000) ?? 0) + ts[0].tick);
  return [...span.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

const PALETTES: [string, string, string][] = [
  ['#ffd36e', '#ff8a5c', '#e8467c'],
  ['#7ef0c8', '#3fb8d9', '#5867f0'],
  ['#f9a8ff', '#b07cff', '#5a5cf0'],
  ['#ffe29a', '#7fd8a4', '#2fa7a0'],
  ['#ff9e9e', '#ff5c8a', '#a03cff'],
  ['#9be7ff', '#6b8cff', '#ff7ac6'],
];

function paletteFor(s: string): [string, string, string] {
  let h = 0;
  for (const c of s) h = (h * 31 + c.codePointAt(0)!) >>> 0;
  return PALETTES[h % PALETTES.length];
}

export const isMySong = (song: { id: string }) => song.id.startsWith('my-');
