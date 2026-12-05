import * as THREE from 'three';
import { slot } from '../music/fingering.ts';
import type { HandPose } from '../music/handPlan.ts';
import { keyPos } from '../music/theory.ts';
import type { Hand } from '../music/types.ts';
import { BLACK_LEN, BLACK_TOP, PRESS_ANGLE_BLACK, PRESS_ANGLE_WHITE, WHITE_LAND_Z, WHITE_LEN } from './dims.ts';
import type { FingerTarget, HandRig } from './HandRig.ts';

/*
  Drives one HandRig like a real arm would:
  - the forearm comes from the player's elbow, so the hand turns a little as it travels sideways
  - the forearm rotates: the hand rolls toward the thumb when the thumb plays and toward the
    little finger when it plays, which is how pianists bring the thumb down onto a key
  - the wrist drops slightly into each note (arm weight) and floats back
  - if a playing finger cannot quite reach its key, the whole hand leans toward it
  - resting fingers float just above their keys; a finger lifts before it strikes and its
    neighbours lift a little with it (they share tendons)
  No rendering here, so it can be tested outside the browser.
*/

/** Where each fingertip lands (distance from the back of the keys) with the hand over white keys. */
const LAND_Z = [5.55, 4.0, 3.95, 4.2, 5.4];
/** Distance from the back of the keys to the wrist (hand root) with the hand over white keys. */
const BASE_Z = WHITE_LAND_Z + 4.85;
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** A relaxed, idle finger: knuckle bend and curl (radians), like a pianist's soft curve. */
const REST_M = [0.3, 0.5, 0.5, 0.5, 0.5];
const REST_C = [0.35, 0.85, 0.85, 0.85, 0.8];
/** Height of the key surface under a resting fingertip at depth z (over the black keys or not). */
const surfaceAt = (z: number) => BLACK_TOP * smooth((BLACK_LEN + 0.6 - z) / 0.6);
const WHITE_MIN_Z = 3.95; // just in front of the black keys
const WHITE_MAX_Z = 5.45;
const BLACK_MIN_Z = 1.2;
const BLACK_MAX_Z = 3.25; // near the front end of a black key
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export class HandDriver {
  readonly rig: HandRig;
  readonly hand: Hand;
  readonly errs = Array.from({ length: 5 }, () => new THREE.Vector3());
  private off = new THREE.Vector3();
  private roll = 0;
  private yaw = 0;
  private dip = 0;
  private open = 0;
  private thumbIn = 0;
  private targets: FingerTarget[] = Array.from({ length: 5 }, () => ({ pos: new THREE.Vector3(), glow: 0 }));
  private want = new THREE.Vector3();
  private goal = new THREE.Vector3();
  private base = new THREE.Vector3();
  private knuckle = new THREE.Vector3();
  private rot = new THREE.Euler(0, 0, 0, 'YXZ');
  private first = true;

  constructor(rig: HandRig) {
    this.rig = rig;
    this.hand = rig.side;
  }

  update(pose: HandPose, dt: number, worldX: (k: number) => number, opts: { waiting: boolean; time: number }) {
    const hand = this.hand;
    const mx = hand === 'R' ? 1 : -1;
    const k = (rate: number) => (this.first ? 1 : 1 - Math.exp(-dt * rate));
    const f = pose.fingers;

    // ---- how is the hand being used right now ----
    const act = f.map((p) => Math.max(p.press, p.ready * 0.7));
    const thumbAct = act[0];
    const pinkyAct = Math.max(act[4], act[3] * 0.5);
    const pressing = Math.max(...f.map((p) => p.press));
    // spread between the outermost engaged fingers, compared with a relaxed hand
    let span = 0;
    const engaged = f.map((p, i) => ({ i, x: p.x, on: p.press > 0.02 || p.ready > 0.3 })).filter((e) => e.on);
    if (engaged.length >= 2) {
      const a = engaged[0];
      const b = engaged[engaged.length - 1];
      span = Math.max(0, Math.abs(b.x - a.x) - Math.abs(slot(b.i + 1, hand) - slot(a.i + 1, hand)));
    }
    this.open += (Math.min(3, span) - this.open) * k(8);

    // ---- arm and wrist ----
    const rollTarget = mx * (0.07 + 0.22 * thumbAct - 0.16 * pinkyAct);
    this.roll += (rollTarget - this.roll) * k(9);
    const handX = worldX(pose.anchor + 2) + 0.37 * mx;
    const elbowX = worldX(keyPos(60)) + mx * 7.5;
    const yawTarget = -0.55 * Math.atan2(handX - elbowX, 16);
    this.yaw += (yawTarget - this.yaw) * k(6);
    this.dip += (pressing - this.dip) * k(pressing > this.dip ? 22 : 7);

    // where the wrist would be with no reaching; a black key under the thumb takes the whole
    // hand further in, as the thumb is the shortest reach
    const thumbBlack = f[0].black ? smooth(Math.max(f[0].press, f[0].ready * 1.3)) : 0;
    this.thumbIn += (thumbBlack - this.thumbIn) * k(7);
    const baseZ = BASE_Z - pose.black * 1.1 - this.thumbIn * 0.9 - this.open * 0.25;
    this.base.set(handX, 2.3 + pose.black * 0.4 - this.dip * 0.09, baseZ);
    this.rot.set(-0.05 - pose.black * 0.02 - this.dip * 0.03, this.yaw, this.roll, 'YXZ');

    // ---- fingertip targets ----
    this.place(this.off);
    this.rig.root.updateMatrixWorld(true);
    const lift = f.map((p) => (p.press > 0.02 ? 0 : 0.55 * Math.sin(Math.PI * Math.min(1, p.ready))));
    const bends = this.rig.bends(); // last frame's, for fingers that curl along with their neighbours
    f.forEach((p, i) => {
      const tgt = this.targets[i];
      const r = i === 0 ? 0.33 : 0.27;
      const neighbour = Math.max(lift[i - 1] ?? 0, lift[i + 1] ?? 0) * (i === 3 ? 0.45 : 0.25);
      const hover = 0.16 + Math.max(lift[i], neighbour);

      // Playing: each finger lands where it naturally falls from the hand, kept on the playable
      // part of its key, so when the hand moves in for black keys, white keys are played further in too.
      const natural = baseZ - BASE_Z + LAND_Z[i];
      // with the thumb on a black key the hand is in, and the fingers play their white keys
      // further in too, between the black keys; the thumb itself plays near the front of its key
      const whiteMin = WHITE_MIN_Z - 0.6 * this.thumbIn;
      const keyZ = p.black
        ? i === 0
          ? BLACK_MAX_Z + 0.2 // the thumb always plays a black key near its front end: its shortest reach
          : clamp(natural, BLACK_MIN_Z, BLACK_MAX_Z)
        : clamp(natural, whiteMin, WHITE_MAX_Z);
      const keyY = (p.black ? BLACK_TOP : 0) + r + hover * (1 - p.press) - Math.sin(p.black ? PRESS_ANGLE_BLACK : PRESS_ANGLE_WHITE) * keyZ * p.press;

      // Resting: the finger keeps a relaxed curve (see restTip) and hovers over its own key, leaning
      // toward where it naturally points. Fingers share tendons, so an idle finger between two
      // playing ones curls along with them.
      const restHover = hover - 0.1; // resting fingers lie lightly on the keys
      let m0 = REST_M[i];
      let c0 = REST_C[i];
      const nb = i === 2 || i === 3 ? [i - 1, i + 1].filter((j) => f[j].press > 0.3) : [];
      const pull = nb.length === 2 && p.ready < 0.1 ? 0.85 : 0;
      if (pull) {
        const w = pull * Math.min(...nb.map((j) => f[j].press));
        const nm = nb.reduce((a, j) => a + bends[j].m, 0) / nb.length - 0.15;
        const nc = nb.reduce((a, j) => a + bends[j].c, 0) / nb.length;
        m0 += (nm - m0) * w;
        c0 += (nc - c0) * w;
      }
      const rest = this.restTip(i, r + restHover, m0, c0, pull > 0.5);
      const idleX = worldX(p.x) + (rest.x - worldX(p.x)) * 0.35;
      // (it may hover just past either end of the keys: deep in over the black keys, or a resting
      // thumb by the front edge)
      const idleZ = clamp(rest.z, 0.4, WHITE_LEN + 0.3);
      const idleY = Math.max(rest.y, surfaceAt(idleZ) + r + restHover);

      const eng = smooth(Math.max(p.press, p.ready * 1.5));
      tgt.pos.set(idleX + (worldX(p.x) - idleX) * eng, idleY + (keyY - idleY) * eng, idleZ + (keyZ - idleZ) * eng);
      const inWait = opts.waiting && p.ready > 0.9;
      tgt.glow = Math.max(p.press * 0.9, p.ready * 0.35, inWait ? 0.4 + 0.4 * Math.sin(opts.time * 7) : 0);
    });

    // ---- the arm follows through toward keys the playing fingers cannot quite reach ----
    // Solved within the frame (a few fixed-point passes), then smoothed so it reads as arm motion.
    this.goal.multiplyScalar(this.first ? 0 : 1 - k(2.5));
    for (let pass = 0; pass < 2; pass++) {
      this.place(this.goal);
      this.rig.pose(this.targets, 0, this.errs);
      let wsum = 0;
      this.want.set(0, 0, 0);
      this.errs.forEach((err, i) => {
        const w = 0.03 + f[i].press * 3 + f[i].ready * f[i].ready * 0.8;
        this.want.addScaledVector(err, w);
        wsum += w;
      });
      this.want.multiplyScalar(1 / wsum);
      this.want.y = Math.min(this.want.y, 0.15);
      this.goal.addScaledVector(this.want, 0.5);
      this.goal.x = clamp(this.goal.x, -1.8, 1.8);
      this.goal.y = clamp(this.goal.y, -0.7, 0.3);
      this.goal.z = clamp(this.goal.z, -1.8, 1.2);
    }
    this.off.lerp(this.goal, this.first ? 1 : k(12));
    this.place(this.off);
    this.rig.pose(this.targets, dt, this.errs);
    this.first = false;
  }

  /** The relaxed fingertip of finger i, kept at least `above` over the key surface. */
  /**
   * The relaxed fingertip of finger i, curved by knuckle bend m0 and curl c0, kept at least `above`
   * over the key surface: if the tip would go into the keys the knuckle lifts first, and only then
   * does the finger uncurl (unless `keepCurl`: then it stays curled and just rests on the key).
   */
  private restTip(i: number, above: number, m0: number, c0: number, keepCurl: boolean): THREE.Vector3 {
    const out = this.knuckle;
    const lim = this.rig.limits(i);
    const below = (m: number, c: number) => {
      this.rig.tipAt(i, m, c, out);
      return out.y < surfaceAt(out.z) + above;
    };
    let m = m0;
    let c = c0;
    if (below(m, c)) {
      // lift the knuckle (a smaller m raises the tip)
      let lo = lim.m[0];
      let hi = m;
      if (below(lo, c)) {
        m = lo;
        // then uncurl as little as needed
        let cl = keepCurl ? c : lim.c[0];
        let ch = c;
        for (let it = 0; it < 14; it++) {
          const mid = (cl + ch) / 2;
          if (below(m, mid)) ch = mid;
          else cl = mid;
        }
        c = cl;
      } else {
        for (let it = 0; it < 14; it++) {
          const mid = (lo + hi) / 2;
          if (below(mid, c)) hi = mid;
          else lo = mid;
        }
        m = lo;
      }
    }
    return this.rig.tipAt(i, m, c, out);
  }

  private place(off: THREE.Vector3) {
    const root = this.rig.root;
    root.position.copy(this.base).add(off);
    root.rotation.copy(this.rot);
  }

  /** Distance (units) from each fingertip to its target after the last update. */
  errors(): number[] {
    return this.errs.map((v) => v.length());
  }
}
