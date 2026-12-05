// Recording a song, end to end: notes played (through a synthetic microphone, or from a keyboard
// with a person's uneven timing) become a song, and every note must come out at the right key, on
// the right beat, in the right hand. Run: npm run test:record
import { transcribe } from '../src/music/transcribe.ts';
import { clickDelay, fromMicrophone, recordingToMidi, type TimedNote } from '../src/music/recording.ts';
import { parseMidi } from '../src/music/midi.ts';
import { midiToSong } from '../src/music/importSong.ts';
import { renderPiano } from './pianoSynth.ts';
import { planHand, poseAt } from '../src/music/handPlan.ts';
import { keyPos } from '../src/music/theory.ts';
import type { Song } from '../src/music/types.ts';
import { HandRig } from '../src/three/HandRig.ts';
import { HandDriver } from '../src/three/HandDriver.ts';

let seed = 9;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
/** a person's timing: about ±`ms` milliseconds off (roughly normal) */
const jitter = (ms: number) => ((rand() + rand() + rand() - 1.5) / 1.5) * (ms / 1000) * 1.7;
const name = (m: number) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][m % 12] + (Math.floor(m / 12) - 1);

interface Planned {
  midi: number;
  beat: number;
  beats: number;
  hand: 'R' | 'L';
}

// a little two-hand piece in 4/4: a melody in quarters and eighths, a bass and some left-hand chords
const piece: Planned[] = [];
{
  const mel: [number, number][] = [
    [72, 1], [74, 0.5], [76, 0.5], [77, 1], [76, 1],
    [74, 1], [72, 1], [71, 2],
    [69, 0.5], [71, 0.5], [72, 1], [74, 1], [76, 1],
    [77, 1.5], [76, 0.5], [74, 1], [72, 1],
    [71, 1], [69, 1], [67, 2],
    [72, 4],
  ];
  let b = 0;
  for (const [m, d] of mel) {
    piece.push({ midi: m, beat: b, beats: d, hand: 'R' });
    b += d;
  }
  const bass: [number[], number][] = [
    [[48], 2], [[43], 2],
    [[48, 55], 2], [[43, 50], 2],
    [[41, 48, 53], 2], [[48, 52, 55], 2],
    [[45], 2], [[43], 2],
    [[43, 47, 50], 4],
    [[36, 48], 4],
  ];
  b = 0;
  for (const [ms, d] of bass) {
    for (const m of ms) piece.push({ midi: m, beat: b, beats: d, hand: 'L' });
    b += d;
  }
}

/** Compares the song made with what was meant: key, beat (to the nearest 1/4), hand. */
// Notes a hand cannot reach with the others it plays at once (more than an octave from the
// hand's main note: its top note in the right hand, bottom in the left) are left out of a song on
// purpose, so the 3D hands can always show it.
const reachable = piece.filter((p) => {
  const same = piece.filter((q) => q.hand === p.hand && q.beat === p.beat).map((q) => q.midi);
  const lead = p.hand === 'R' ? Math.max(...same) : Math.min(...same);
  return Math.abs(keyPos(p.midi) - keyPos(lead)) <= 6.5;
});
console.log(`(the piece: ${piece.length} notes, ${piece.length - reachable.length} of them out of a hand's reach and left out on purpose)`);

function compare(label: string, song: Song, need: number, needHands: number) {
  const made = song.notes;
  const used = new Set<number>();
  let hit = 0;
  let rightHand = 0;
  const missed: string[] = [];
  for (const p of reachable) {
    const i = made.findIndex((n, j) => !used.has(j) && n.midi === p.midi && Math.abs(n.start - p.beat) < 0.01);
    if (i < 0) {
      missed.push(`${name(p.midi)}@${p.beat}`);
      continue;
    }
    used.add(i);
    hit++;
    if (made[i].hand === p.hand) rightHand++;
  }
  const extra = made.filter((_, j) => !used.has(j)).map((n) => `${name(n.midi)}@${n.start}`);
  const precision = made.length ? hit / made.length : 0;
  const recall = hit / reachable.length;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const hands = hit ? rightHand / hit : 0;
  const miss = handsMiss(song);
  const ok = f1 >= need && hands >= needHands && miss < 5;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(44)} ${hit}/${reachable.length} on the right key and beat, ${extra.length} extra, F1 ${f1.toFixed(3)} (need ${need}); right hand ${(hands * 100).toFixed(0)}% (need ${needHands * 100}%); 3D hands off their keys ${miss.toFixed(1)}% (need under 5%)`,
  );
  if (!ok || process.argv.includes('--verbose')) {
    if (missed.length) console.log(`       missed: ${missed.join(' ')}`);
    if (extra.length) console.log(`       extra:  ${extra.join(' ')}`);
  }
  return ok;
}

/** The 3D hands play the song: how often a pressing fingertip misses its key (%, the worse hand). */
function handsMiss(song: Song): number {
  const worldX = (k: number) => k - keyPos(60);
  const spb = 60 / (song.bpm * 0.75);
  const dt = 1 / 30;
  let worst = 0;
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
    worst = Math.max(worst, (bad / Math.max(1, frames)) * 100);
  }
  return worst;
}

function songOf(midi: ArrayBuffer, title: string) {
  const f = parseMidi(midi);
  // (as the app adds a recording: each hand's track to that hand)
  const use = Object.fromEntries(f.parts.map((p) => [p.id, /left/i.test(p.name) ? ('L' as const) : ('R' as const)]));
  return midiToSong(f, { use, simple: false, keepOctaves: true }, { id: 'my-test', title, artist: '' });
}

function toSong(notes: TimedNote[], o: Parameters<typeof recordingToMidi>[1]) {
  const r = recordingToMidi(notes, o);
  return { song: songOf(r.midi, o.title), grid: r.grid };
}

let failed = 0;

// 1. through the microphone, to the metronome. A phone: the count-in clicks come out of the
//    speaker and are heard by the microphone with everything else, 210 ms late (phones can be
//    that late); the player follows the clicks with a person's uneven timing. A laptop with
//    headphones: no clicks heard, a smaller delay, found from the notes alone.
function micCase(label: string, o: { late: number; clicksHeard: boolean; micLowCut: number; need: number }) {
  const bpm = 92;
  const spb = 60 / bpm;
  const beat1 = 0.5 + 4 * spb;
  const countIn = [0, 1, 2, 3].map((i) => 0.5 + i * spb);
  const played = piece.map((p) => {
    const start = beat1 + p.beat * spb + jitter(18) + o.late;
    return { midi: p.midi, start, end: start + p.beats * spb * 0.92, vel: p.hand === 'R' ? 0.62 + rand() * 0.2 : 0.45 + rand() * 0.15 };
  });
  const { audio, sr } = renderPiano(played, Math.max(...played.map((n) => n.end)) + 1.5, { seed: 3, micLowCut: o.micLowCut });
  // the clicks (as piano.click makes them), a little quieter through the air
  if (o.clicksHeard) {
    countIn.forEach((c, i) => {
      const f = i === 0 ? 1760 : 1320;
      const a = (i === 0 ? 0.25 : 0.14) * 0.5;
      const s0 = Math.round((c + o.late) * sr);
      for (let j = 0; j < 0.08 * sr; j++) {
        const t = j / sr;
        const env = t < 0.002 ? t / 0.002 : Math.exp(-Math.log(2500) * ((t - 0.002) / 0.058));
        audio[s0 + j] += a * env * Math.sin(2 * Math.PI * f * t);
      }
    });
  }
  const heard = transcribe(audio, sr);
  const delay = clickDelay(audio, sr, countIn.map((at, i) => ({ at, hz: i === 0 ? 1760 : 1320 })));
  const r = fromMicrophone(heard, { delay, clicks: countIn, grid: { bpm, beatsPerBar: 4, start: beat1 }, title: 'Mic test' });
  console.log(`       (microphone delay measured from the clicks: ${delay === null ? 'none heard' : `${Math.round(delay * 1000)} ms`}, really ${o.late * 1000} ms)`);
  if (o.clicksHeard ? delay === null || Math.abs(delay - o.late) > 0.01 : delay !== null) {
    console.log('FAIL the clicks were not found right');
    failed++;
  }
  if (!compare(label, songOf(r.midi, 'Mic test'), o.need, 0.95)) failed++;
}
// (a phone microphone hears little of the low left-hand chords: some come out an octave off)
micCase('phone microphone, to the metronome', { late: 0.21, clicksHeard: true, micLowCut: 150, need: 0.72 });
micCase('laptop microphone, headphones on', { late: 0.045, clicksHeard: false, micLowCut: 100, need: 0.72 });

// 2. a MIDI or computer keyboard, to the metronome: exact keys, uneven timing
{
  const bpm = 100;
  const spb = 60 / bpm;
  const beat1 = 4 * spb;
  const notes: TimedNote[] = piece.map((p) => {
    const start = beat1 + p.beat * spb + jitter(30);
    return { midi: p.midi, start, end: start + p.beats * spb * 0.9 + jitter(30), velocity: 0.7 };
  });
  const { song } = toSong(notes, { grid: { bpm, beatsPerBar: 4, start: beat1 }, beatsPerBar: 4, title: 'Keys test' });
  if (!compare('keyboard, to the metronome', song, 0.98, 0.97)) failed++;
}

// 3. a keyboard, played freely (no metronome): the tempo drifts from 84 to 96 a minute
{
  let t = 1.3;
  const beatTimes: number[] = [];
  for (let b = 0; b <= 44; b++) {
    beatTimes.push(t);
    const bpm = 84 + (12 * b) / 44;
    t += 60 / bpm;
  }
  const at = (beat: number) => {
    const k = Math.floor(beat);
    return beatTimes[k] + (beat - k) * (beatTimes[k + 1] - beatTimes[k]);
  };
  const notes: TimedNote[] = piece.map((p) => {
    const start = at(p.beat) + jitter(20);
    return { midi: p.midi, start, end: at(p.beat + p.beats * 0.9) + jitter(20), velocity: 0.6 + (p.beat % 1 === 0 ? 0.15 : 0) };
  });
  const { song, grid } = toSong(notes, { beatsPerBar: 4, title: 'Free test' });
  console.log(`       (beat found: ${grid.bpm} a minute)`);
  if (!compare('keyboard, played freely (tempo drifting)', song, 0.95, 0.97)) failed++;
}

process.exit(failed ? 1 : 0);
