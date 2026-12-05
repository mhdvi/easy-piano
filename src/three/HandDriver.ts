import * as THREE from 'three';
import { slot } from '../music/fingering.ts';
import type { HandPose } from '../music/handPlan.ts';
import { keyPos } from '../music/theory.ts';
import type { Hand } from '../music/types.ts';
import { BLACK_LEN, BLACK_TOP, PRESS_ANGLE_BLACK, PRESS_ANGLE_WHITE, WHITE_LAND_Z } from './dims.ts';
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
const LAND_Z = [5.33, 4.55, 4.5, 4.55, 5.05];
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
/** A relaxed fingertip relative to its knuckle: forward, down, and the straight distance between. */
const REST_FWD = [0, 1.9, 2.05, 1.95, 1.6];
const REST_DROP = [0, 2.0, 2.2, 2.1, 1.75];
const REST_LEN = REST_FWD.map((f, i) => Math.hypot(f, REST_DROP[i]));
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

    // where the wrist would be with no reaching
    const baseZ = WHITE_LAND_Z + 5.45 - pose.black * 1.1 - this.open * 0.25;
    this.base.set(handX, 2.0 + pose.black * 0.4 - this.dip * 0.09, baseZ);
    this.rot.set(-0.05 - pose.black * 0.02 - this.dip * 0.03, this.yaw, this.roll, 'YXZ');

    // ---- fingertip targets ----
    this.place(this.off);
    this.rig.root.updateMatrixWorld(true);
    const lift = f.map((p) => (p.press > 0.02 ? 0 : 0.55 * Math.sin(Math.PI * Math.min(1, p.ready))));
    f.forEach((p, i) => {
      const tgt = this.targets[i];
      const r = i === 0 ? 0.33 : 0.27;
      const neighbour = Math.max(lift[i - 1] ?? 0, lift[i + 1] ?? 0) * (i === 3 ? 0.45 : 0.25);
      const hover = 0.16 + Math.max(lift[i], neighbour);

      // Playing: each finger lands where it naturally falls from the hand, kept on the playable
      // part of its key, so when the hand moves in for black keys, white keys are played further in too.
      const natural = baseZ - (WHITE_LAND_Z + 5.45) + LAND_Z[i];
      const keyZ = p.black ? clamp(natural, BLACK_MIN_Z, BLACK_MAX_Z) : clamp(natural, WHITE_MIN_Z, WHITE_MAX_Z);
      const keyY = (p.black ? BLACK_TOP : 0) + r + hover * (1 - p.press) - Math.sin(p.black ? PRESS_ANGLE_BLACK : PRESS_ANGLE_WHITE) * keyZ * p.press;

      // Resting: the finger keeps its relaxed curve and hangs from its knuckle; when the hand is
      // low it rests on the key surface and reaches a little further forward instead of clawing up.
      let idleZ: number;
      let idleY: number;
      if (i === 0) {
        idleZ = clamp(natural + this.off.z, BLACK_MIN_Z, WHITE_MAX_Z);
        idleY = surfaceAt(idleZ) + r + hover;
      } else {
        const kw = this.rig.baseWorld(i, this.knuckle);
        const len = REST_LEN[i];
        let z = kw.z - REST_FWD[i];
        const restHover = hover - 0.1; // resting fingers lie lightly on the keys
        for (let it = 0; it < 2; it++) {
          const floor = surfaceAt(z) + r + restHover;
          const drop = clamp(kw.y - floor, 0.15, REST_DROP[i]);
          z = kw.z - Math.sqrt(Math.max(0, len * len - drop * drop));
        }
        idleZ = clamp(z, BLACK_MIN_Z, WHITE_MAX_Z);
        idleY = Math.max(surfaceAt(idleZ) + r + restHover, kw.y - REST_DROP[i]);
      }

      const eng = smooth(Math.max(p.press, p.ready * 1.5));
      tgt.pos.set(worldX(p.x), idleY + (keyY - idleY) * eng, idleZ + (keyZ - idleZ) * eng);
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
