// Validates every song: bar lines, hand lengths, fingering sanity. Run: npm run test:songs
import { SONG_DEFS } from '../src/songs/library.ts';
import { buildSong, type ParseIssue } from '../src/music/parse.ts';
import { noteLabel } from '../src/music/theory.ts';

let failed = false;
for (const def of SONG_DEFS) {
  const issues: ParseIssue[] = [];
  const song = buildSong(def, issues);
  const secs = (song.length * 60) / song.bpm;
  const status = issues.length ? 'FAIL' : 'ok  ';
  console.log(
    `${status} ${def.title.padEnd(32)} notes=${String(song.notes.length).padStart(4)} bars=${song.bars.length} ` +
      `range=${noteLabel(song.lo, 'letters', true)}-${noteLabel(song.hi, 'letters', true)} ~${Math.round(secs)}s`,
  );
  for (const i of issues) console.log(`     [${i.hand}] ${i.message}`);
  if (issues.length) failed = true;
  if (process.argv.includes('--fingers') && (process.argv.includes(def.id) || process.argv.includes('all'))) {
    for (const hand of ['R', 'L'] as const) {
      const line = song.notes
        .filter((n) => n.hand === hand)
        .map((n) => `${noteLabel(n.midi, 'letters', true)}:${n.finger}`)
        .join(' ');
      console.log(`     ${hand}: ${line}`);
    }
  }
}
process.exit(failed ? 1 : 0);
