// The recordings the note detector is tested on (scripts/check-transcribe.ts): synthetic piano
// playing (see pianoSynth.ts) from one melody to full two-hand chords, soft and loud, through
// good and bad microphones.
import type { PlayedNote, RecordingOptions } from './pianoSynth.ts';

let seed = 5;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const vel = (base: number) => Math.max(0.15, Math.min(1, base + (rand() - 0.5) * 0.3));

/** notes from [midi | midi[] , beats] at a tempo; legato unless `staccato` */
function line(items: [number | number[], number][], bpm: number, at = 0.5, v = 0.65, legato = 0.95): PlayedNote[] {
  const spb = 60 / bpm;
  const out: PlayedNote[] = [];
  let t = at;
  for (const [m, beats] of items) {
    const dur = beats * spb;
    for (const k of Array.isArray(m) ? m : [m]) if (k > 0) out.push({ midi: k, start: t, end: t + dur * legato, vel: vel(v) });
    t += dur;
  }
  return out;
}
export const endOf = (n: PlayedNote[]) => Math.max(...n.map((x) => x.end)) + 1.2;

export interface Case {
  name: string;
  notes: PlayedNote[];
  opts?: RecordingOptions;
  /**
   * The lowest F1 accepted: a floor against getting worse, set a little under what the detector
   * reaches on two differently made pianos (npm run test:transcribe, and with --seed 77).
   */
  need: number;
}

// a Persian-flavoured melody in Dastgah-e Shur-like steps (no quarter tones on a piano), with
// quick ornaments
const D = 62;
const shur = line(
  [
    [D, 1], [D + 1, 0.5], [D + 3, 0.5], [D + 5, 1], [D + 3, 0.25], [D + 5, 0.25], [D + 3, 0.5],
    [D + 1, 1], [D, 2], [D + 7, 0.5], [D + 5, 0.5], [D + 3, 0.5], [D + 1, 0.5], [D + 3, 1.5], [D, 0.25], [D + 1, 0.25], [D, 2],
  ],
  96,
);
export const cases: Case[] = [
  { name: 'melody with ornaments', notes: shur, need: 0.93 },
  {
    name: 'fast run (16ths at 110 bpm)',
    notes: line([60, 62, 64, 65, 67, 69, 71, 72, 74, 72, 71, 69, 67, 65, 64, 62, 60].map((m) => [m, 0.25] as [number, number]), 110, 0.5, 0.6),
    need: 0.92,
  },
  {
    name: 'repeated notes',
    notes: line([64, 64, 64, 64, 64, 64, 67, 67, 67, 60, 60, 60, 60].map((m) => [m, 0.5] as [number, number]), 100, 0.5, 0.6, 0.8),
    need: 0.95,
  },
  {
    name: 'two hands: bass and melody',
    notes: [
      ...line([[67, 1], [69, 1], [71, 1], [72, 1], [74, 2], [72, 1], [71, 1], [69, 2], [67, 2]], 90),
      ...line([[43, 2], [48, 2], [50, 2], [45, 2], [43, 4]], 90, 0.5, 0.55),
    ],
    need: 0.85,
  },
  {
    name: 'block chords (triads, inversions)',
    notes: line(
      [
        [[60, 64, 67], 1], [[60, 65, 69], 1], [[59, 62, 67], 1], [[60, 64, 67], 1],
        [[57, 60, 64], 1], [[57, 62, 65], 1], [[55, 59, 62], 1], [[55, 60, 64], 2],
      ],
      80,
    ),
    need: 0.77,
  },
  {
    name: 'both hands, full chords (5-6 notes)',
    notes: line(
      [
        [[36, 48, 64, 67, 72], 2], [[41, 53, 65, 69, 72], 2], [[43, 55, 62, 67, 71, 74], 2], [[36, 48, 60, 64, 67, 72], 2],
      ],
      70,
      0.5,
      0.7,
    ),
    need: 0.6,
  },
  {
    name: 'octaves',
    notes: line([[[60, 72], 1], [[62, 74], 1], [[64, 76], 1], [[67, 79], 1], [[36, 48], 1], [[43, 55], 1], [[48, 60], 2]], 84),
    need: 0.8,
  },
  {
    name: 'close notes (seconds, clusters)',
    notes: line([[[64, 65], 1], [[60, 62], 1], [[71, 72], 1], [[60, 62, 64], 1], [[67, 69], 2]], 80),
    need: 0.9,
  },
  {
    name: 'arpeggios with the pedal down',
    notes: (() => {
      const n = line([48, 55, 60, 64, 67, 72, 67, 64, 45, 52, 57, 60, 64, 69, 64, 60].map((m) => [m, 0.5] as [number, number]), 100);
      // the pedal holds every note to the end of its bar
      return n.map((x, i) => ({ ...x, end: n[Math.min(n.length - 1, (Math.floor(i / 8) + 1) * 8 - 1)].end }));
    })(),
    need: 0.7,
  },
  {
    name: 'the whole keyboard (low and high ends)',
    notes: line([[24, 1], [28, 1], [33, 1], [40, 1], [84, 1], [91, 1], [96, 1], [100, 1]], 70, 0.5, 0.75),
    need: 0.95,
  },
  {
    name: 'soft melody over loud chords',
    notes: [
      ...line([[[48, 55, 64], 4], [[53, 57, 65], 4]], 80, 0.5, 0.9),
      ...line([[72, 1], [74, 1], [76, 1], [77, 1], [79, 2], [77, 1], [76, 1]], 80, 0.5, 0.3),
    ],
    need: 0.62,
  },
  {
    name: 'noisy room, phone microphone',
    notes: line([[60, 1], [[48, 64], 1], [67, 1], [[43, 62, 71], 1], [72, 1], [[45, 60, 64], 1], [69, 2]], 90),
    opts: { noise: 0.008, micLowCut: 220, room: 0.5 },
    need: 0.72,
  },
  {
    // half a minute without a pause (after the count-in, which is quiet): the background must
    // still be found
    name: 'half a minute without a pause',
    notes: line(Array.from({ length: 120 }, (_, i) => [55 + ((i * 7) % 20), 0.5] as [number, number]), 120, 2, 0.6, 1.6),
    need: 0.88,
  },
  {
    name: 'good microphone, 44.1 kHz',
    notes: shur.map((n) => ({ ...n, midi: n.midi - 12 })),
    opts: { sr: 44100, micLowCut: 40, room: 0.15 },
    need: 0.87,
  },
];

