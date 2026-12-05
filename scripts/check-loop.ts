// Simulates practice with "Loop a part" switched on, in every song, and checks the loop behaves:
// it never gets stuck, plays round and round, only scores notes inside the part, and only speeds
// up after clean rounds. Run: npm run test:loop
import { piano } from '../src/audio/piano.ts';
import { Engine, HIT, PENDING } from '../src/engine/engine.ts';
import type { PracticeMode } from '../src/state/store.ts';
import { SONGS } from '../src/songs/index.ts';

const p = piano as unknown as Record<string, unknown>;
for (const k of ['ensure', 'noteOn', 'noteOff', 'click', 'allOff', 'chime']) p[k] = () => undefined;
let clock = 0;
const realNow = performance.now.bind(performance);
performance.now = () => clock;

interface Run {
  passes: number;
  speed: number;
  outsideHits: number;
  finished: boolean;
  missedInPart: number;
}

/** Plays for `seconds`. `sloppy`: presses a wrong key every second and lets some notes go by. */
function practise(e: Engine, mode: PracticeMode, seconds: number, sloppy = false, onFrame?: (f: number) => void): Run {
  e.mode = mode;
  let passes = 0;
  let outsideHits = 0;
  let finished = false;
  let missedInPart = 0;
  e.on('loop', () => passes++);
  e.on('finish', () => (finished = true));
  e.on('hit', ({ note }) => e.outsideLoop(note) && outsideHits++);
  e.on('miss', ({ note }) => !e.outsideLoop(note) && missedInPart++);
  e.play();
  const dt = 1 / 60;
  let k = 0;
  for (let f = 0; f < seconds * 60; f++) {
    clock += dt * 1000;
    e.update(dt);
    onFrame?.(f);
    if (sloppy && f % 60 === 30) e.userNoteOn(20, 'keyboard');
    const play = (i: number) => {
      k++;
      if (!sloppy || k % 4) e.userNoteOn(e.song.notes[i].midi, 'keyboard');
    };
    if (mode === 'wait') {
      for (const n of e.expected()) if (n.start - e.beat < 0.02) play(n.id);
    } else {
      e.song.notes.forEach((n, i) => {
        // plays what is due; also tries the notes before the part while counting in (not a mistake)
        const due = e.status[i] === PENDING && e.isUserNote(n) && Math.abs(n.start - e.beat) < 0.05;
        if (due && (!e.outsideLoop(n) || e.beat < e.loopA)) play(i);
      });
    }
  }
  return { passes, speed: e.speed, outsideHits, finished, missedInPart };
}

let failures = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) {
    failures++;
    console.log('  FAIL ' + what);
  }
};

for (const song of SONGS) {
  const bars = song.bars;
  const parts: [number, number][] = [
    [bars[Math.min(2, bars.length - 2)], bars[Math.min(4, bars.length - 1)]], // a part in the middle
    [bars[bars.length - 2], song.length], // the ending
    [0, bars[Math.min(2, bars.length - 1)]], // the opening
  ];
  const row: string[] = [];
  for (const [a, b] of parts) {
    const secsPerPass = ((b - a) * 60) / (song.bpm * 0.75);
    const secs = Math.ceil(secsPerPass * 4 + 6);
    for (const mode of ['wait', 'flow'] as const) {
      const e = new Engine(song);
      e.speed = 0.75;
      e.autoSpeedUp = true;
      e.setLoop(true, a, b);
      const r = practise(e, mode, secs);
      const where = `${song.id} ${mode} part ${a}-${b}`;
      check(r.passes >= 3, `${where}: only ${r.passes} rounds in ${secs}s (stuck?)`);
      check(r.outsideHits === 0, `${where}: ${r.outsideHits} notes outside the part were scored`);
      check(!r.finished, `${where}: the song finished while looping`);
      check(r.missedInPart === 0, `${where}: ${r.missedInPart} notes in the part counted as missed`);
      check(r.speed > 0.75, `${where}: clean rounds did not speed up (${r.speed})`);
      row.push(`${mode[0]}${r.passes}`);

      const s = new Engine(song);
      s.speed = 0.75;
      s.autoSpeedUp = true;
      s.setLoop(true, a, b);
      const rs = practise(s, mode, secs, true);
      check(rs.speed === 0.75, `${where}: sped up after sloppy rounds (${rs.speed})`);
    }
  }
  console.log(`${song.title.padEnd(30)} rounds ${row.join(' ')}`);
}

// changing the part while counting in keeps the count-in
{
  const song = SONGS[0];
  const e = new Engine(song);
  e.mode = 'wait';
  e.setLoop(true, song.bars[2], song.bars[4]);
  e.play();
  e.update(0.3);
  const before = e.beat;
  e.setLoop(true, song.bars[2], song.bars[5]);
  check(Math.abs(e.beat - before) < 1e-9 && before < song.bars[2], 'moving the end handle during the count-in skipped the count-in');
}
// turning the loop on mid-song keeps playing from where you are
{
  const song = SONGS[0];
  const e = new Engine(song);
  e.mode = 'flow';
  e.countIn = false;
  e.play();
  for (let i = 0; i < 300; i++) e.update(1 / 60);
  const at = e.beat;
  const bar = [...song.bars].reverse().find((x) => x <= at)!;
  e.setLoop(true, bar, song.length);
  check(Math.abs(e.beat - at) < 1e-9, 'switching the loop on jumped the playhead');
  check(e.song.notes.every((n, i) => e.status[i] !== HIT || n.start >= 0), 'status sanity');
}

performance.now = realNow;
console.log(failures ? `\n${failures} loop checks failed` : '\nall loop checks passed');
if (failures) process.exitCode = 1;
