// Plays every song through the real hand rig (no rendering) and measures how far each
// pressing fingertip ends up from its key. Run: npm run test:hands
import { SONGS } from '../src/songs/index.ts';
import { planHand, poseAt } from '../src/music/handPlan.ts';
import { keyPos } from '../src/music/theory.ts';
import { HandRig } from '../src/three/HandRig.ts';
import { HandDriver } from '../src/three/HandDriver.ts';

const NAMES = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const TOL = 0.25; // a quarter of a key width
let worstAll = 0;
let badAll = 0;
let framesAll = 0;
let restAll = 0;
let strainAll = 0;
const verbose = process.argv.includes('--verbose');

for (const song of SONGS) {
  const center = keyPos(60);
  const worldX = (k: number) => k - center;
  const speed = 0.75;
  const spb = 60 / (song.bpm * speed);
  const dt = 1 / 60;
  const row: string[] = [];
  for (const hand of ['R', 'L'] as const) {
    const plan = planHand(song, hand);
    if (!plan.steps.length) continue;
    const driver = new HandDriver(new HandRig(hand, '#ffffff'));
    let frames = 0;
    let bad = 0;
    let worst = 0;
    const perFinger = [0, 0, 0, 0, 0];
    let rest = 0;
    let strain = 0;
    const worstAt: string[] = [];
    for (let beat = -1; beat < song.length; beat += dt / spb) {
      const pose = poseAt(plan, Math.max(0, beat), spb);
      driver.update(pose, dt, worldX, { waiting: false, time: 0 });
      const errs = driver.errors();
      const bends = driver.rig.bends();
      pose.fingers.forEach((f, i) => {
        if (f.press < 0.02 && f.ready < 0.3) {
          // a resting finger should hang relaxed: not straining after a target, not bent backwards
          rest++;
          if (errs[i] > 0.5 || (i > 0 && bends[i].m < -0.2 && bends[i].c > 1.3)) strain++;
          return;
        }
        if (f.press < 0.9) return;
        frames++;
        if (errs[i] > worst) worst = errs[i];
        if (errs[i] > TOL) {
          bad++;
          perFinger[i]++;
          if (verbose && worstAt.length < 6) worstAt.push(`${NAMES[i]}@${beat.toFixed(2)}:${errs[i].toFixed(2)}`);
        }
      });
    }
    framesAll += frames;
    restAll += rest;
    strainAll += strain;
    badAll += bad;
    worstAll = Math.max(worstAll, worst);
    const pf = perFinger.map((n, i) => (n ? `${NAMES[i]}:${n}` : '')).filter(Boolean).join(' ');
    row.push(`${hand} off-key ${((bad / Math.max(1, frames)) * 100).toFixed(1).padStart(5)}% worst ${worst.toFixed(2)} strained ${((strain / Math.max(1, rest)) * 100).toFixed(1)}% ${pf}${verbose && worstAt.length ? '  ' + worstAt.join(' ') : ''}`);
  }
  console.log(`${song.title.padEnd(30)} ${row.join(' | ')}`);
}
console.log(`\nALL: fingertip off its key in ${((badAll / framesAll) * 100).toFixed(2)}% of pressing frames, worst ${worstAll.toFixed(2)} key widths`);
console.log(`     resting fingers strained or clawed in ${((strainAll / restAll) * 100).toFixed(2)}% of frames`);
