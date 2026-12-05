import { parseNoteName } from './theory.ts';
import type { Hand, NoteEvent, Song, SongDef, SongMeta } from './types.ts';
import { assignFingers } from './fingering.ts';

/*
  Song text format (one string per hand), tokens separated by spaces:

    E4          one beat of E4
    E4_2        two beats            E4_0.5   half a beat        E4_1/3   a third of a beat
    C3+G3_4     notes played together
    E4@3        play with finger 3   C3+G3@5+1  fingers for a chord, low to high
    r_2         silence for two beats
    |           bar line: only checked, it must fall on a bar boundary
*/

const TOKEN = /^(r|[A-G][#b]?-?\d(?:\+[A-G][#b]?-?\d)*)(?:_([\d.]+(?:\/\d+)?))?(?:@([1-5](?:\+[1-5])*))?$/;

export interface ParseIssue {
  hand: Hand;
  message: string;
}

function parseDuration(s: string | undefined): number {
  if (!s) return 1;
  if (s.includes('/')) {
    const [a, b] = s.split('/');
    return parseFloat(a) / parseFloat(b);
  }
  return parseFloat(s);
}

function parseHand(text: string, hand: Hand, beatsPerBar: number, pickup: number, issues: ParseIssue[]) {
  const notes: HandNote[] = [];
  let t = 0;
  let bar = 0;
  for (const tok of text.split(/\s+/).filter(Boolean)) {
    if (tok === '|') {
      bar++;
      const rel = t - pickup;
      const off = ((rel % beatsPerBar) + beatsPerBar) % beatsPerBar;
      if (rel < -1e-6 || (off > 1e-6 && beatsPerBar - off > 1e-6)) {
        issues.push({ hand, message: `bar line #${bar} at beat ${t.toFixed(3)} is not on a bar boundary` });
      }
      continue;
    }
    const m = TOKEN.exec(tok);
    if (!m) {
      issues.push({ hand, message: `cannot read "${tok}"` });
      continue;
    }
    const dur = parseDuration(m[2]);
    if (m[1] !== 'r') {
      const midis = m[1].split('+').map(parseNoteName);
      const fingers = m[3]?.split('+').map(Number);
      midis.forEach((midi, i) => notes.push({ midi, start: t, dur, finger: fingers?.[i] }));
    }
    t += dur;
  }
  return { notes, length: t };
}

export function buildSong(def: SongDef, issues: ParseIssue[] = []): Song {
  const pickup = def.pickup ?? 0;
  const r = parseHand(def.right, 'R', def.beatsPerBar, pickup, issues);
  const l = parseHand(def.left, 'L', def.beatsPerBar, pickup, issues);
  if (Math.abs(r.length - l.length) > 1e-6) {
    issues.push({ hand: 'L', message: `hands differ in length: right ${r.length}, left ${l.length}` });
  }
  const { right: _r, left: _l, ...meta } = def;
  return finishSong(meta, r.notes, l.notes, Math.max(r.length, l.length));
}

export interface HandNote {
  midi: number;
  start: number;
  dur: number;
  finger?: number;
}

/** A song from the notes of each hand: fingering, bars and range. */
export function finishSong(meta: SongMeta, right: HandNote[], left: HandNote[], length: number): Song {
  const pickup = meta.pickup ?? 0;
  const rf = assignFingers(right, 'R');
  const lf = assignFingers(left, 'L');

  let id = 0;
  const notes: NoteEvent[] = [];
  right.forEach((n, i) => notes.push({ id: 0, midi: n.midi, start: n.start, dur: n.dur, hand: 'R', finger: rf[i] }));
  left.forEach((n, i) => notes.push({ id: 0, midi: n.midi, start: n.start, dur: n.dur, hand: 'L', finger: lf[i] }));
  notes.sort((a, b) => a.start - b.start || a.midi - b.midi);
  for (const n of notes) n.id = id++;

  const bars: number[] = [];
  if (pickup > 0) bars.push(0);
  for (let b = pickup; b < length - 1e-6; b += meta.beatsPerBar) bars.push(b);

  let lo = 127;
  let hi = 0;
  for (const n of notes) {
    lo = Math.min(lo, n.midi);
    hi = Math.max(hi, n.midi);
  }
  return { ...meta, notes, length, bars, lo, hi };
}
