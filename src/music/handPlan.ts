import { anchorRange, slot } from './fingering.ts';
import { isBlack, keyPos } from './theory.ts';
import type { Hand, NoteEvent, Song } from './types.ts';

/*
  Turns a fingered song into continuous hand motion:
  - where each hand sits (its "anchor", in white-key units) at any moment
  - for every finger: which key it aims at, how far it is pressed, whether it is preparing.
  Everything is a pure function of time, so scrubbing, looping and waiting just work.
*/

export interface HandStep {
  start: number;
  end: number;
  anchor: number;
  usesBlack: boolean;
}

export interface FingerPose {
  /** Key position the fingertip aims at (white-key units). */
  x: number;
  black: boolean;
  /** 0 = resting above the key, 1 = key fully down. */
  press: number;
  /** 0..1, how soon this finger plays next (lifts and lights up in anticipation). */
  ready: number;
  midi: number | null;
}

export interface HandPose {
  anchor: number;
  black: number; // 0..1 how far the hand leans in toward the black keys
  fingers: FingerPose[]; // index 0 = thumb … 4 = little finger
  visible: boolean;
}

export interface HandPlan {
  hand: Hand;
  steps: HandStep[];
  byFinger: NoteEvent[][]; // notes per finger (index finger-1), sorted by start
}

export function planHand(song: Song, hand: Hand): HandPlan {
  const notes = song.notes.filter((n) => n.hand === hand);
  const steps: HandStep[] = [];
  let prev: number | null = null;
  let i = 0;
  while (i < notes.length) {
    const start = notes[i].start;
    let lo = -Infinity;
    let hi = Infinity;
    let end = start;
    let natural = 0;
    let k = 0;
    let usesBlack = false;
    while (i < notes.length && Math.abs(notes[i].start - start) < 1e-6) {
      const n = notes[i];
      const [a, b] = anchorRange(n.midi, n.finger, hand);
      lo = Math.max(lo, a);
      hi = Math.min(hi, b);
      natural += keyPos(n.midi) - slot(n.finger, hand);
      end = Math.max(end, n.start + n.dur);
      usesBlack ||= isBlack(n.midi);
      k++;
      i++;
    }
    natural /= k;
    if (lo > hi) lo = hi = natural;
    // Stay put if possible; otherwise move as little as needed (lean toward the natural spot).
    const anchor: number = prev === null ? Math.min(hi, Math.max(lo, natural)) : Math.min(hi, Math.max(lo, prev));
    steps.push({ start, end, anchor, usesBlack });
    prev = anchor;
  }

  const byFinger: NoteEvent[][] = [[], [], [], [], []];
  for (const n of notes) byFinger[n.finger - 1].push(n);
  return { hand, steps, byFinger };
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

function stepIndexAt(steps: HandStep[], beat: number): number {
  let lo = 0;
  let hi = steps.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (steps[mid].start <= beat + 1e-6) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

/**
 * Hand pose at `beat`. `spb` = seconds per beat at the current speed, used so that
 * movements take a natural amount of real time regardless of tempo.
 */
export function poseAt(plan: HandPlan, beat: number, spb: number): HandPose {
  const { steps, hand } = plan;
  const fingers: FingerPose[] = [];
  if (steps.length === 0) {
    return { anchor: 0, black: 0, fingers, visible: false };
  }

  // ---- hand anchor ----
  const k = stepIndexAt(steps, beat);
  const cur = k >= 0 ? steps[k] : null;
  const next = steps[k + 1] ?? null;
  let anchor = cur ? cur.anchor : steps[0].anchor;
  let black = cur && cur.usesBlack && beat < cur.end ? 1 : 0;
  if (next) {
    const dist = Math.abs(next.anchor - anchor);
    const moveSecs = Math.min(0.42, 0.16 + dist * 0.05);
    const moveBeats = moveSecs / spb;
    // Leave after the current notes are released when there is time; never arrive late.
    const releaseAt = cur ? cur.end : -Infinity;
    const moveStart = Math.max(Math.min(releaseAt, next.start - 0.12 / spb), next.start - moveBeats, cur ? cur.start : -Infinity);
    if (beat > moveStart && dist > 1e-3) {
      const t = smooth((beat - moveStart) / Math.max(1e-4, next.start - moveStart));
      anchor = anchor + (next.anchor - anchor) * t;
    }
    if (next.usesBlack) {
      const lead = 0.25 / spb;
      black = Math.max(black, smooth(1 - (next.start - beat) / lead));
    }
  }

  // ---- fingers ----
  const attack = 0.05 / spb;
  const lookahead = Math.min(0.45 / spb, 1.5);
  for (let f = 1; f <= 5; f++) {
    const list = plan.byFinger[f - 1];
    let pose: FingerPose = { x: anchor + slot(f, hand), black: false, press: 0, ready: 0, midi: null };
    // find the last note of this finger that started at or before beat
    let lo = 0;
    let hi = list.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].start <= beat + 1e-6) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    const n = idx >= 0 ? list[idx] : null;
    const upcoming = list[idx + 1] ?? null;
    if (n) {
      // lift a touch before the end so repeated notes are visibly re-struck
      const lift = Math.min(0.09 / spb, n.dur * 0.3);
      const endAt = n.start + n.dur - lift;
      if (beat < endAt + attack) {
        const down = smooth((beat - n.start) / attack);
        const up = smooth((beat - endAt) / attack);
        pose = { x: keyPos(n.midi), black: isBlack(n.midi), press: down * (1 - up), ready: 0, midi: n.midi };
      }
    }
    if (upcoming && pose.press < 0.02) {
      const until = upcoming.start - beat;
      if (until < lookahead) {
        const r = smooth(1 - until / lookahead);
        const restX = pose.x;
        pose = {
          x: restX + (keyPos(upcoming.midi) - restX) * smooth(Math.min(1, r * 1.6)),
          black: isBlack(upcoming.midi),
          press: 0,
          ready: r,
          midi: upcoming.midi,
        };
      }
    }
    fingers.push(pose);
  }
  shapeHand(fingers, anchor, hand);
  return { anchor, black, fingers, visible: true };
}

/** How far each finger can comfortably reach from its natural spot (white keys). */
const REACH = [2.2, 1.2, 1.0, 1.1, 1.7];

/**
 * Make the whole hand one coherent shape:
 * - a finger getting ready never aims further than it can reach from where the hand is
 * - resting fingers spread or close together with the fingers that are playing, so a wide
 *   chord opens the whole hand (thumb and little finger far apart, the others in between)
 */
function shapeHand(fingers: FingerPose[], anchor: number, hand: Hand) {
  for (let i = 0; i < 5; i++) {
    const p = fingers[i];
    if (p.press > 0.02) continue;
    const rest = anchor + slot(i + 1, hand);
    p.x = Math.max(rest - REACH[i], Math.min(rest + REACH[i], p.x));
  }
  // order the fingers left to right on the keyboard
  const order = [0, 1, 2, 3, 4].sort((a, b) => slot(a + 1, hand) - slot(b + 1, hand));
  const engaged = order.filter((i) => fingers[i].press > 0.02 || fingers[i].ready > 0.3);
  if (engaged.length === 0) return;
  for (let pos = 0; pos < 5; pos++) {
    const i = order[pos];
    const p = fingers[i];
    if (p.press > 0.02 || p.ready > 0.3) continue;
    const left = [...engaged].reverse().find((j) => order.indexOf(j) < pos);
    const right = engaged.find((j) => order.indexOf(j) > pos);
    const own = slot(i + 1, hand);
    let x: number;
    if (left !== undefined && right !== undefined) {
      const sl = slot(left + 1, hand);
      const sr = slot(right + 1, hand);
      const t = (own - sl) / (sr - sl);
      x = fingers[left].x + (fingers[right].x - fingers[left].x) * t;
    } else {
      const e = left ?? right!;
      x = fingers[e].x + (own - slot(e + 1, hand));
    }
    // blend gently so resting fingers drift rather than jump
    const w = 0.75 * Math.max(...engaged.map((j) => Math.max(fingers[j].press, fingers[j].ready)));
    p.x = p.x + (x - p.x) * w;
    p.black = false;
  }
}
