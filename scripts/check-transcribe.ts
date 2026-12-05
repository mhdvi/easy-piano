// Plays synthetic piano recordings (see pianoSynth.ts) to the note detector used when recording
// a song through the microphone, and scores what it hears: every played note must be heard at
// the right key within 50 ms, and nothing else. Run: npm run test:transcribe [--verbose] [--seed N] [name]
import { transcribe } from '../src/music/transcribe.ts';
import { renderPiano, score } from './pianoSynth.ts';
import { cases, endOf } from './transcribeCases.ts';

const verbose = process.argv.includes('--verbose');
// --seed N: the same music on differently made (random) pianos, to check the detector is not
// tuned to these recordings only
const seedArg = process.argv.indexOf('--seed');
const pianoSeed = seedArg > 0 ? Number(process.argv[seedArg + 1]) : undefined;
const only = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--seed');
const name = (m: number) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][m % 12] + (Math.floor(m / 12) - 1);

let totalHit = 0;
let totalPlayed = 0;
let totalHeard = 0;
let failed = 0;
const t0 = performance.now();
for (const c of cases) {
  if (only.length && !only.some((o) => c.name.includes(o))) continue;
  const { audio, sr } = renderPiano(c.notes, endOf(c.notes), { ...c.opts, ...(pianoSeed ? { seed: pianoSeed } : {}) });
  const heard = transcribe(audio, sr);
  const s = score(c.notes, heard);
  totalHit += s.hit;
  totalPlayed += c.notes.length;
  totalHeard += heard.length;
  const ok = s.f1 >= c.need;
  if (!ok) failed++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${c.name.padEnd(40)} heard ${String(s.hit).padStart(3)}/${String(c.notes.length).padEnd(3)} extra ${String(s.extra.length).padEnd(3)} F1 ${s.f1.toFixed(3)} (need ${c.need})`,
  );
  if (verbose || !ok) {
    if (s.missed.length) console.log(`       missed: ${s.missed.map((n) => `${name(n.midi)}@${n.start.toFixed(2)}`).join(' ')}`);
    if (s.extra.length) console.log(`       extra:  ${s.extra.map((n) => `${name(n.midi)}@${n.start.toFixed(2)}`).join(' ')}`);
  }
}
const precision = totalHit / Math.max(1, totalHeard);
const recall = totalHit / Math.max(1, totalPlayed);
console.log(
  `\nALL: ${totalHit}/${totalPlayed} notes heard (recall ${(recall * 100).toFixed(1)}%), ${totalHeard - totalHit} extra (precision ${(precision * 100).toFixed(1)}%), F1 ${((2 * precision * recall) / (precision + recall)).toFixed(3)}  [${((performance.now() - t0) / 1000).toFixed(1)} s]`,
);
// and over everything: at least 86 % (single lines alone reach 95 % and more)
const f1 = (2 * precision * recall) / (precision + recall);
if (!only.length && f1 < 0.86) {
  console.log(`FAIL overall F1 ${f1.toFixed(3)} is under 0.86`);
  failed++;
}
process.exit(failed ? 1 : 0);
