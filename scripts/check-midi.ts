// Builds a few MIDI files in memory (like the ones found for pop songs: a sung melody, chords,
// bass and drums), reads them back, turns them into songs and plays those through the hand rig.
// Run: npm run test:midi
import { MidiError, parseMidi } from '../src/music/midi.ts';
import { describeParts, midiToSong, suggestChoice, snap } from '../src/music/importSong.ts';
import { planHand, poseAt } from '../src/music/handPlan.ts';
import { keyPos } from '../src/music/theory.ts';
import type { Song } from '../src/music/types.ts';
import { HandRig } from '../src/three/HandRig.ts';
import { HandDriver } from '../src/three/HandDriver.ts';

let failed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) {
    failed++;
    console.log(`FAIL ${what}`);
  }
};

// ---------- a tiny MIDI writer ----------
type Ev = { tick: number; bytes: number[] };
const vlq = (v: number) => {
  const out = [v & 0x7f];
  while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80);
  return out;
};
const text = (s: string) => [...new TextEncoder().encode(s)];
const meta = (tick: number, type: number, data: number[]): Ev => ({ tick, bytes: [0xff, type, ...vlq(data.length), ...data] });
function track(events: Ev[], runningStatus: boolean): number[] {
  events.sort((a, b) => a.tick - b.tick);
  const body: number[] = [];
  let t = 0;
  let status = -1;
  for (const e of events) {
    body.push(...vlq(e.tick - t));
    t = e.tick;
    const b = e.bytes.slice();
    if (runningStatus && b[0] < 0xf0 && b[0] === status) b.shift();
    else if (b[0] < 0xf0) status = b[0];
    body.push(...b);
  }
  body.push(0, 0xff, 0x2f, 0);
  return [0x4d, 0x54, 0x72, 0x6b, (body.length >>> 24) & 255, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255, ...body];
}
function file(format: number, ppq: number, tracks: number[][]): Uint8Array {
  return new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, format, 0, tracks.length, ppq >> 8, ppq & 255, ...tracks.flat()]);
}
/** note events; zeroVelocityOff: end notes with "note on, velocity 0", as many files do */
function notes(ch: number, list: [number, number, number][], ppq: number, zeroVelocityOff = false, jitter = 0): Ev[] {
  const out: Ev[] = [];
  list.forEach(([midi, beat, len], i) => {
    const j = jitter ? Math.round(Math.sin(i * 7.3) * jitter) : 0;
    const on = Math.max(0, Math.round(beat * ppq) + j);
    out.push({ tick: on, bytes: [0x90 | ch, midi, 90] });
    out.push({ tick: on + Math.round(len * ppq * 0.9), bytes: zeroVelocityOff ? [0x90 | ch, midi, 0] : [0x80 | ch, midi, 40] });
  });
  return out;
}

// A 6/8 song at 150 quarter beats per minute: 3 beats a bar, sung by a man (low melody),
// one empty bar before it starts, a little human timing.
const PPQ = 480;
const bars = 16;
const scale = [50, 52, 53, 55, 57, 58, 61, 62]; // D minor-ish, with the raised 7th
const melody: [number, number, number][] = [];
const chords: [number, number, number][] = [];
const bass: [number, number, number][] = [];
const drums: [number, number, number][] = [];
for (let b = 1; b <= bars; b++) {
  const t = b * 3;
  // a sung line: mostly steps, now and then a small leap
  const line = [[4, 3, 2, 1], [2, 3, 4, 5], [7, 6, 5, 4], [3, 2, 1, 0]][b % 4];
  [0, 1, 1.5, 2].forEach((s, i) => melody.push([scale[line[i]], t + s, i === 0 ? 1 : 0.5]));
  const root = [38, 43, 45, 41][b % 4];
  for (const k of [0, 3, 7]) chords.push([root + 12 + k, t, 3]);
  bass.push([root, t, 1.5], [root + 7, t + 1.5, 1.5]);
  for (let i = 0; i < 6; i++) drums.push([i % 3 === 0 ? 36 : 42, t + i * 0.5, 0.25]);
}
const conductor = [
  meta(0, 0x03, text('Ghesse-ye Man')),
  meta(0, 0x51, [0x06, 0x1a, 0x80]), // 400000 µs per quarter: 150 bpm
  meta(0, 0x58, [6, 3, 24, 8]), // 6/8
];
const pop = file(1, PPQ, [
  track(conductor, false),
  track([meta(0, 0x03, text('آواز')), { tick: 0, bytes: [0xc0, 73] }, ...notes(0, melody, PPQ, true, 25)], true),
  track([meta(0, 0x03, text('Strings')), { tick: 0, bytes: [0xc1, 48] }, ...notes(1, chords, PPQ)], true),
  track([meta(0, 0x03, text('Bass')), { tick: 0, bytes: [0xc2, 33] }, ...notes(2, bass, PPQ)], false),
  track([meta(0, 0x03, text('Drums')), ...notes(9, drums, PPQ)], true),
]);

// the same song in one track (format 0): the parts come apart by channel
const single = file(0, PPQ, [
  track([...conductor, { tick: 0, bytes: [0xc0, 73] }, { tick: 0, bytes: [0xc2, 33] }, ...notes(0, melody, PPQ), ...notes(2, bass, PPQ), ...notes(9, drums, PPQ)], true),
]);

// a piano piece in one track for both hands
const pianoNotes: [number, number, number][] = [];
for (let i = 0; i < 32; i++) {
  pianoNotes.push([[72, 74, 76, 77, 79, 77, 76, 74][i % 8], i, 1]);
  if (i % 2 === 0) pianoNotes.push([[48, 43, 45, 41][(i / 2) % 4], i, 2], [[55, 50, 52, 48][(i / 2) % 4], i, 2]);
}
const piano = file(1, 96, [track([meta(0, 0x58, [4, 2, 24, 8]), meta(0, 0x03, text('Piano')), ...notes(0, pianoNotes, 96)], true)]);

// ---------- read them back ----------
const songs: Song[] = [];
{
  const f = parseMidi(pop);
  check(f.title === 'Ghesse-ye Man', `title read (${f.title})`);
  check(f.parts.length === 4, `four parts (${f.parts.length})`);
  check(f.ppq === PPQ, 'ticks per beat');
  check(f.tempos[0]?.usPerQuarter === 400000, 'tempo');
  check(f.timeSignatures[0]?.num === 6 && f.timeSignatures[0]?.den === 8, '6/8');
  const parts = describeParts(f);
  const mel = parts.find((p) => p.name === 'آواز');
  check(!!mel && mel.notes === melody.length && mel.instrument === 'Flute', `melody part read whole (${mel?.notes}/${melody.length}, ${mel?.instrument})`);
  check(parts.find((p) => p.name === 'Drums')?.drums === true, 'drums recognised');
  check(parts.find((p) => p.name === 'Strings')?.notes === chords.length, 'all chord notes, running status');
  const choice = suggestChoice(f);
  const byName = (n: string) => choice.use[f.parts.find((p) => p.name === n)!.id];
  check(byName('آواز') === 'R' && byName('Bass') === 'L' && byName('Strings') === 'off' && byName('Drums') === 'off', `suggested melody right, bass left (${JSON.stringify(choice.use)})`);
  const song = midiToSong(f, choice, { id: 'my-test', title: f.title, artist: 'Test' });
  check(song.bpm === 150, `bpm ${song.bpm}`);
  check(song.beatsPerBar === 3, `beats per bar ${song.beatsPerBar}`);
  const r = song.notes.filter((n) => n.hand === 'R');
  const l = song.notes.filter((n) => n.hand === 'L');
  check(r.length === melody.length, `every melody note kept (${r.length}/${melody.length})`);
  check(Math.abs(r[0].start) < 1e-9, `empty first bar dropped (first note at ${r[0].start})`);
  check(r.every((n) => n.midi >= 60), 'the low sung melody moved up into the right hand');
  check(l.every((n) => n.midi <= 52), 'the bass sits low');
  check(song.notes.every((n) => Math.abs(snap(n.start) - n.start) < 1e-9), 'timing tidied');
  check(song.length % 3 === 0 && song.length >= bars * 3, `whole bars (${song.length})`);
  const full = midiToSong(f, { ...choice, use: { ...choice.use, [f.parts.find((p) => p.name === 'Strings')!.id]: 'R' }, simple: false }, { id: 'my-test2', title: 'x', artist: '' });
  const groups = new Map<string, number>();
  for (const n of full.notes) groups.set(`${n.hand}${n.start}`, (groups.get(`${n.hand}${n.start}`) ?? 0) + 1);
  check(Math.max(...groups.values()) <= 3, 'chords kept to three notes a hand');
  check([...groups.values()].some((k) => k > 1), 'chords kept when asked for');
  songs.push(song, { ...full, title: 'pop, chords too' });
}
{
  const f = parseMidi(single);
  check(f.parts.length === 3, `format 0 split by channel (${f.parts.length})`);
  const song = midiToSong(f, suggestChoice(f), { id: 'my-single', title: 'single', artist: '' });
  check(song.notes.filter((n) => n.hand === 'R').length === melody.length, 'format 0 melody');
  songs.push({ ...song, title: 'one-track file' });
}
{
  const f = parseMidi(piano);
  const choice = suggestChoice(f);
  check(Object.values(choice.use)[0] === 'both', 'a piano part for both hands is split');
  const song = midiToSong(f, choice, { id: 'my-piano', title: 'piano', artist: '' });
  check(song.notes.some((n) => n.hand === 'L') && song.notes.some((n) => n.hand === 'R'), 'both hands play');
  songs.push({ ...song, title: 'piano piece' });
}
try {
  parseMidi(new TextEncoder().encode('not a midi file at all'));
  check(false, 'rejects other files');
} catch (e) {
  check(e instanceof MidiError, 'rejects other files with a clear message');
}

// ---------- the hands can play them ----------
for (const song of songs) {
  const worldX = (k: number) => k - keyPos(60);
  const spb = 60 / (song.bpm * 0.75);
  const dt = 1 / 30;
  const row: string[] = [];
  for (const hand of ['R', 'L'] as const) {
    const plan = planHand(song, hand);
    if (!plan.steps.length) continue;
    const driver = new HandDriver(new HandRig(hand, '#ffffff'));
    let frames = 0;
    let bad = 0;
    for (let beat = -1; beat < song.length; beat += dt / spb) {
      const pose = poseAt(plan, Math.max(0, beat), spb);
      driver.update(pose, dt, worldX, { waiting: false, time: 0 });
      const errs = driver.errors();
      pose.fingers.forEach((p, i) => {
        if (p.press < 0.9) return;
        frames++;
        if (errs[i] > 0.25) bad++;
      });
    }
    const pct = (bad / Math.max(1, frames)) * 100;
    row.push(`${hand} off-key ${pct.toFixed(1)}%`);
    check(pct < 5, `${song.title} ${hand}: fingers reach their keys (${pct.toFixed(1)}% off)`);
  }
  console.log(`${song.title.padEnd(18)} level ${song.level} ${song.bpm} bpm ${song.beatsPerBar}/bar notes ${song.notes.length}  ${row.join(' | ')}`);
}

console.log(failed ? `\n${failed} check(s) failed` : '\nall MIDI checks passed');
process.exit(failed ? 1 : 0);
