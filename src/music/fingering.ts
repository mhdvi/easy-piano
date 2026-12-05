import { isBlack, keyPos } from './theory.ts';
import type { Hand } from './types.ts';

/*
  Automatic fingering.

  Each finger has a natural slot: in both hands the slots run left to right,
  so for the right hand thumb = 0 … little finger = 4 and for the left hand
  little finger = 0 … thumb = 4. A hand "anchor" is where slot 0 sits, in
  white-key units. A fingering choice implies an anchor; moving the anchor
  costs effort. A small dynamic programme picks the cheapest fingering for
  the whole piece, so the hand stays still when it can, passes the thumb
  under when that is natural, and only jumps when it has to.
*/

interface Input {
  midi: number;
  start: number;
  dur: number;
  finger?: number;
}

export function slot(finger: number, hand: Hand): number {
  return hand === 'R' ? finger - 1 : 5 - finger;
}

// Widest comfortable distance (white keys) between two fingers of one hand.
const MAX_SPAN: Record<string, number> = {
  '12': 3.5, '13': 4.5, '14': 5.0, '15': 7.2,
  '23': 2.2, '24': 3.2, '25': 4.5,
  '34': 1.7, '35': 3.2,
  '45': 2.2,
};

/** How far a finger can comfortably reach away from its natural slot (white keys). */
function flexOut(finger: number): number {
  return finger === 1 ? 1.2 : finger === 5 ? 0.9 : 0.45;
}

/**
 * Range of hand anchors from which `finger` can play `midi` without moving the hand.
 * Slot 0 is the outer-left finger, slot 4 the outer-right one; outer fingers can reach outward.
 */
export function anchorRange(midi: number, finger: number, hand: Hand): [number, number] {
  const x = keyPos(midi);
  const s = slot(finger, hand);
  const natural = x - s;
  if (s === 0) return [natural - 0.35, natural + flexOut(finger)];
  if (s === 4) return [natural - flexOut(finger), natural + 0.35];
  return [natural - 0.45, natural + 0.45];
}

interface Candidate {
  fingers: number[];
  anchor: number;
  lo: number;
  hi: number;
  cost: number;
}

interface Group {
  start: number;
  end: number;
  idx: number[]; // indices into the input, sorted low to high pitch
}

function combinations(k: number): number[][] {
  const out: number[][] = [];
  const rec = (from: number, acc: number[]) => {
    if (acc.length === k) {
      out.push(acc.slice());
      return;
    }
    for (let f = from; f <= 5; f++) {
      acc.push(f);
      rec(f + 1, acc);
      acc.pop();
    }
  };
  rec(1, []);
  return out;
}

function candidatesFor(group: Group, notes: Input[], hand: Hand): Candidate[] {
  const k = group.idx.length;
  if (k > 5) throw new Error('more than five notes in one hand');
  const xs = group.idx.map((i) => keyPos(notes[i].midi));
  const out: Candidate[] = [];
  for (const combo of combinations(k)) {
    // Right hand: lowest note gets the lowest finger. Left hand: the reverse.
    const fingers = hand === 'R' ? combo : combo.slice().reverse();
    let ok = true;
    for (let j = 0; j < k; j++) {
      const want = notes[group.idx[j]].finger;
      if (want && want !== fingers[j]) ok = false;
    }
    if (!ok) continue;

    let cost = 0;
    for (let j = 0; j < k; j++) {
      const black = isBlack(notes[group.idx[j]].midi);
      if (black && fingers[j] === 1) cost += k === 1 ? 2.5 : 1.2;
      if (black && fingers[j] === 5) cost += 0.8;
    }
    for (let j = 0; j + 1 < k; j++) {
      const d = xs[j + 1] - xs[j];
      const a = fingers[j];
      const b = fingers[j + 1];
      const natural = Math.abs(slot(b, hand) - slot(a, hand));
      const key = `${Math.min(a, b)}${Math.max(a, b)}`;
      if (d > MAX_SPAN[key]) cost += 60;
      cost += Math.max(0, d - natural) * 0.7 + Math.max(0, natural - d - 0.5) * 0.6;
    }
    let anchor = 0;
    let lo = -Infinity;
    let hi = Infinity;
    for (let j = 0; j < k; j++) {
      anchor += xs[j] - slot(fingers[j], hand);
      const [a, b] = anchorRange(notes[group.idx[j]].midi, fingers[j], hand);
      lo = Math.max(lo, a);
      hi = Math.min(hi, b);
    }
    anchor /= k;
    if (lo > hi) {
      cost += (lo - hi) * 0.8;
      lo = hi = anchor;
    }
    out.push({ fingers, anchor, lo, hi, cost });
  }
  if (out.length === 0) {
    // Explicit fingers that do not fit: fall back to the explicit ones anyway.
    const fingers = group.idx.map((i, j) => notes[i].finger ?? (hand === 'R' ? j + 1 : 5 - j));
    const anchor = group.idx.reduce((s, i, j) => s + keyPos(notes[i].midi) - slot(fingers[j], hand), 0) / k;
    out.push({ fingers, anchor, lo: anchor, hi: anchor, cost: 0 });
  }
  return out;
}

function transitionCost(prevG: Group, prev: Candidate, curG: Group, cur: Candidate, notes: Input[], hand: Hand): number {
  let cost = 0;
  const gap = curG.start - prevG.end; // beats of silence in between (negative: notes still held)
  const ad = Math.max(0, cur.lo - prev.hi, prev.lo - cur.hi);

  // Re-using a finger that is still holding a different key is impossible.
  for (let a = 0; a < prev.fingers.length; a++) {
    const pn = notes[prevG.idx[a]];
    const stillHeld = pn.start + pn.dur > curG.start + 1e-6;
    for (let b = 0; b < cur.fingers.length; b++) {
      if (prev.fingers[a] !== cur.fingers[b]) continue;
      const cn = notes[curG.idx[b]];
      if (cn.midi === pn.midi) continue;
      // Sliding one finger to a new key is fine after a long note, clumsy after a quick one.
      const dx = Math.abs(keyPos(cn.midi) - keyPos(pn.midi));
      const slide = Math.min(3.2, Math.max(0.6, 3.2 - 2 * (pn.dur + Math.max(0, gap)))) + 0.5 * dx;
      // when the whole hand moves anyway, landing with the same finger is perfectly natural
      cost += stillHeld ? 40 : ad > 0.05 ? Math.min(slide, 0.5) : slide;
    }
  }

  // Repeated notes are easiest with the same finger.
  if (prevG.idx.length === 1 && curG.idx.length === 1) {
    const pm = notes[prevG.idx[0]].midi;
    const cm = notes[curG.idx[0]].midi;
    if (pm === cm && prev.fingers[0] !== cur.fingers[0]) cost += 1.5;
  }

  // Prefer natural positions a little, so stretches are used only when they help.
  cost += Math.abs(cur.anchor - prev.anchor) * 0.08;
  if (ad <= 0.05) return cost;

  // Thumb passing under / finger crossing over the thumb (single notes only).
  if (prevG.idx.length === 1 && curG.idx.length === 1) {
    const d = keyPos(notes[curG.idx[0]].midi) - keyPos(notes[prevG.idx[0]].midi);
    const ds = slot(cur.fingers[0], hand) - slot(prev.fingers[0], hand);
    const crosses = d !== 0 && Math.sign(d) !== Math.sign(ds) && ds !== 0;
    const thumb = cur.fingers[0] === 1 || prev.fingers[0] === 1;
    const otherIsLong = cur.fingers[0] !== 5 && prev.fingers[0] !== 5;
    if (crosses && thumb && otherIsLong && Math.abs(d) <= 3) {
      return cost + 1.8 + ad * 0.25;
    }
    if (crosses) cost += 6;
  }

  // A shift of the whole hand: cheaper when there is a pause to do it in.
  const relief = gap >= 1 ? 1.6 : gap >= 0.4 ? 1 : 0;
  return cost + Math.max(0.8, 2.6 - relief) + ad * 0.35;
}

export function assignFingers(notes: Input[], hand: Hand): number[] {
  if (notes.length === 0) return [];
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].start - notes[b].start || notes[a].midi - notes[b].midi);
  const groups: Group[] = [];
  for (const i of order) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(g.start - notes[i].start) < 1e-6) {
      g.idx.push(i);
      g.end = Math.max(g.end, notes[i].start + notes[i].dur);
    } else {
      groups.push({ start: notes[i].start, end: notes[i].start + notes[i].dur, idx: [i] });
    }
  }

  const cands = groups.map((g) => candidatesFor(g, notes, hand));
  const best: number[][] = cands.map((c) => c.map(() => Infinity));
  const back: number[][] = cands.map((c) => c.map(() => -1));
  cands[0].forEach((c, j) => (best[0][j] = c.cost));

  for (let i = 1; i < groups.length; i++) {
    for (let j = 0; j < cands[i].length; j++) {
      const cur = cands[i][j];
      for (let p = 0; p < cands[i - 1].length; p++) {
        const v = best[i - 1][p] + cur.cost + transitionCost(groups[i - 1], cands[i - 1][p], groups[i], cur, notes, hand);
        if (v < best[i][j]) {
          best[i][j] = v;
          back[i][j] = p;
        }
      }
    }
  }

  const last = groups.length - 1;
  let j = best[last].indexOf(Math.min(...best[last]));
  const result: number[] = new Array(notes.length).fill(1);
  for (let i = last; i >= 0; i--) {
    const c = cands[i][j];
    groups[i].idx.forEach((n, k) => (result[n] = c.fingers[k]));
    j = back[i][j];
  }
  return result;
}
