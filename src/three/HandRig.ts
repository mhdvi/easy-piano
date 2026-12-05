import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Hand } from '../music/types.ts';

/*
  A procedurally built, rigged hand.

  Bones: wrist (root) → palm
                      → thumb:  CMC joint (base of the palm) → metacarpal → MCP → proximal → IP → distal
                      → finger: MCP (knuckle) → proximal → PIP → middle → DIP → distal

  The thumb's metacarpal is a real, moving bone that starts near the wrist, so the thumb
  can swing down and across to reach its key the way a real one does.
  Each chain is posed every frame by a small inverse-kinematics solve (one yaw angle plus
  two bend parameters with natural joint coupling) so the fingertip lands on its key.

  Units: 1 = one white key width (~23.5 mm). Local −z points from the wrist to the fingertips,
  +y is the back of the hand.
*/

interface ChainSpec {
  pos: [number, number, number]; // base joint position for the right hand
  lens: [number, number, number];
  radii: [number, number, number, number]; // at the base, both inner joints and the tip
  /** bend of the last joint relative to the middle joint */
  curlRatio: number;
  /** limits of the first bend (m) and of the coupled curl (c), radians */
  mRange: [number, number];
  cRange: [number, number];
  maxYaw: number;
  /** spin of the visual meshes around the bone axis (the thumb nail faces sideways) */
  twist: number;
  /** rest yaw (radians, right hand) used as the starting guess */
  restYaw: number;
}

const SPECS: ChainSpec[] = [
  // thumb: metacarpal starts low on the thumb side of the palm, near the wrist
  {
    pos: [-1.24, -0.42, -1.0],
    lens: [2.05, 1.45, 1.1],
    radii: [0.52, 0.41, 0.37, 0.33],
    curlRatio: 0.75,
    mRange: [-0.45, 1.25],
    cRange: [0.0, 1.3],
    maxYaw: 1.25,
    twist: 1.0, // the thumb nail faces outward, away from the fingers
    restYaw: 0.25,
  },
  { pos: [-1.1, 0.02, -3.12], lens: [1.55, 0.95, 0.75], radii: [0.34, 0.31, 0.29, 0.27], curlRatio: 0.78, mRange: [-0.3, 1.45], cRange: [0.15, 1.5], maxYaw: 0.55, twist: 0, restYaw: 0.05 },
  { pos: [-0.36, 0.05, -3.3], lens: [1.75, 1.08, 0.8], radii: [0.35, 0.32, 0.3, 0.28], curlRatio: 0.78, mRange: [-0.3, 1.45], cRange: [0.15, 1.5], maxYaw: 0.42, twist: 0, restYaw: 0 },
  { pos: [0.39, 0.02, -3.16], lens: [1.65, 1.02, 0.78], radii: [0.33, 0.3, 0.285, 0.265], curlRatio: 0.78, mRange: [-0.3, 1.45], cRange: [0.15, 1.5], maxYaw: 0.5, twist: 0, restYaw: -0.04 },
  { pos: [1.08, -0.06, -2.82], lens: [1.3, 0.78, 0.66], radii: [0.29, 0.27, 0.25, 0.23], curlRatio: 0.78, mRange: [-0.3, 1.45], cRange: [0.15, 1.5], maxYaw: 0.8, twist: 0.15, restYaw: -0.12 },
];

export interface FingerTarget {
  pos: THREE.Vector3; // world target for the fingertip centre
  glow: number; // 0..1
}

interface Chain {
  spec: ChainSpec;
  frame: THREE.Group;
  joints: [THREE.Group, THREE.Group, THREE.Group];
  tip: THREE.Object3D;
  mat: THREE.MeshPhysicalMaterial;
  m: number;
  c: number;
  yaw: number;
}

const tmp = new THREE.Vector3();
const tipW = new THREE.Vector3();

/** Tapered capsule along −z starting at the joint, flattened slightly like a real finger. */
function segment(len: number, r0: number, r1: number, mat: THREE.Material, flatten = 0.9): THREE.Mesh {
  const geo = new THREE.CapsuleGeometry(1, len, 8, 16);
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, 0, -len / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    const t = Math.min(1, Math.max(0, -z / len));
    const r = r0 + (r1 - r0) * t;
    pos.setX(i, pos.getX(i) * r);
    // the pad side (−y) is fuller than the back of the finger
    const y = pos.getY(i);
    pos.setY(i, y * r * (y < 0 ? 1 : flatten));
    if (z > 0) pos.setZ(i, z * r);
    else if (z < -len) pos.setZ(i, -len + (z + len) * r);
  }
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  return mesh;
}

export class HandRig {
  readonly root = new THREE.Group();
  readonly side: Hand;
  private chains: Chain[] = [];
  private skin: THREE.MeshPhysicalMaterial;
  private armMat: THREE.MeshPhysicalMaterial;
  private nails: THREE.MeshPhysicalMaterial[] = [];
  private color: THREE.Color;
  private opacity = 1;
  private mx: number;

  constructor(side: Hand, color: string) {
    this.side = side;
    this.color = new THREE.Color(color);
    const mx = side === 'R' ? 1 : -1;
    this.mx = mx;
    this.root.rotation.order = 'YXZ';

    this.skin = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#efc6ad'),
      roughness: 0.55,
      metalness: 0,
      sheen: 0.8,
      sheenRoughness: 0.35,
      sheenColor: this.color.clone().multiplyScalar(0.9),
      clearcoat: 0.2,
      clearcoatRoughness: 0.55,
      emissive: this.color.clone(),
      emissiveIntensity: 0.04,
      transparent: true,
    });

    // ----- palm: wider at the knuckles, domed on the back, a little hollow underneath -----
    const palmGeo = new RoundedBoxGeometry(3.15, 0.9, 3.35, 6, 0.42);
    const p = palmGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const z = p.getZ(i); // −1.675 (knuckles) … +1.675 (wrist)
      const t = (z + 1.675) / 3.35;
      let x = p.getX(i) * (1 - 0.16 * t);
      // the little-finger edge is set back and lower than the index edge
      const side = (x * mx) / 1.6; // −1 thumb side … +1 little-finger side
      let y = p.getY(i);
      const xn = x / 1.6;
      y += y > 0 ? 0.14 * (1 - xn * xn) : 0.04 * (1 - xn * xn);
      y -= 0.08 * Math.max(0, side);
      // the knuckle line slopes back toward the little finger
      const zz = z - (z < -1.2 ? 0.22 * Math.max(0, side) : 0);
      x *= 1;
      p.setXYZ(i, x, y, zz);
    }
    palmGeo.computeVertexNormals();
    const palm = new THREE.Mesh(palmGeo, this.skin);
    palm.position.set(0.03 * mx, 0, -1.55);
    palm.castShadow = true;
    this.root.add(palm);

    // ----- wrist + forearm, fading out toward the player -----
    const armGeo = new THREE.CylinderGeometry(1.0, 1.12, 3.2, 28, 1, true);
    armGeo.rotateX(Math.PI / 2);
    armGeo.translate(0, 0, 1.45);
    armGeo.scale(1, 0.62, 1);
    const fade = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255, 150, 150, 150, 255, 0, 0, 0, 255]), 1, 3);
    fade.magFilter = THREE.LinearFilter;
    fade.minFilter = THREE.LinearFilter;
    fade.needsUpdate = true;
    this.armMat = this.skin.clone();
    this.armMat.alphaMap = fade;
    this.armMat.side = THREE.DoubleSide;
    this.armMat.depthWrite = false;
    const arm = new THREE.Mesh(armGeo, this.armMat);
    arm.position.y = -0.06;
    this.root.add(arm);

    // ----- chains -----
    SPECS.forEach((spec, idx) => {
      const isThumb = idx === 0;
      const mat = this.skin.clone();
      const frame = new THREE.Group();
      frame.position.set(spec.pos[0] * mx, spec.pos[1], spec.pos[2]);
      this.root.add(frame);

      const j0 = new THREE.Group();
      j0.rotation.order = 'YXZ';
      frame.add(j0);
      const j1 = new THREE.Group();
      j1.position.z = -spec.lens[0];
      j0.add(j1);
      const j2 = new THREE.Group();
      j2.position.z = -spec.lens[1];
      j1.add(j2);
      const tip = new THREE.Object3D();
      tip.position.z = -spec.lens[2];
      j2.add(tip);

      const [r0, r1, r2, r3] = spec.radii;
      const twist = spec.twist * mx;
      const addSeg = (parent: THREE.Group, len: number, a: number, b: number, flat: number) => {
        const holder = new THREE.Group();
        holder.rotation.z = twist;
        holder.add(segment(len, a, b, mat, flat));
        parent.add(holder);
        return holder;
      };
      addSeg(j0, spec.lens[0], r0, r1, isThumb ? 0.82 : 0.88);
      addSeg(j1, spec.lens[1], r1 * 0.98, r2, 0.9);
      const distal = addSeg(j2, spec.lens[2], r2 * 0.98, r3, 0.9);

      // knuckle bump so joints read as joints
      if (!isThumb) {
        const knuckle = new THREE.Mesh(new THREE.SphereGeometry(r0 * 1.12, 18, 12), this.skin);
        knuckle.scale.set(1, 0.85, 1);
        knuckle.castShadow = true;
        frame.add(knuckle);
      }

      // fingernail on the back of the last segment
      const nailMat = new THREE.MeshPhysicalMaterial({ color: '#fbe3dc', roughness: 0.25, clearcoat: 1, transparent: true });
      const nail = new THREE.Mesh(new THREE.SphereGeometry(1, 18, 10), nailMat);
      nail.scale.set(r3 * 0.78, r3 * 0.22, r3 * 1.05);
      nail.position.set(0, r3 * 0.8, -spec.lens[2] + r3 * 0.25);
      distal.add(nail);
      this.nails.push(nailMat);

      this.chains.push({ spec, frame, joints: [j0, j1, j2], tip, mat, m: 0.6, c: 0.7, yaw: spec.restYaw * mx });
    });
  }

  setOpacity(o: number) {
    if (Math.abs(o - this.opacity) < 1e-3) return;
    this.opacity = o;
    this.skin.opacity = o;
    this.armMat.opacity = o;
    for (const c of this.chains) c.mat.opacity = o;
    for (const n of this.nails) n.opacity = o;
    this.root.visible = o > 0.01;
  }

  /** Planar forward kinematics: [forward, down] of the tip, for bend m and coupled curl c. */
  private fk(ch: Chain, m: number, c: number): [number, number] {
    const [l1, l2, l3] = ch.spec.lens;
    const a1 = m;
    const a2 = m + c;
    const a3 = a2 + c * ch.spec.curlRatio;
    return [
      l1 * Math.cos(a1) + l2 * Math.cos(a2) + l3 * Math.cos(a3),
      l1 * Math.sin(a1) + l2 * Math.sin(a2) + l3 * Math.sin(a3),
    ];
  }

  /**
   * Find (m, c) reaching (fwd, down). Damped least squares, warm-started from last frame,
   * with a gentle pull toward a natural curl so the solution is the relaxed one.
   */
  private solve(ch: Chain, fwd: number, down: number, naturalC: number) {
    let { m, c } = ch;
    const [mMin, mMax] = ch.spec.mRange;
    const [cMin, cMax] = ch.spec.cRange;
    for (let it = 0; it < 12; it++) {
      const [x, y] = this.fk(ch, m, c);
      const ex = fwd - x;
      const ey = down - y;
      const h = 1e-3;
      const [xm, ym] = this.fk(ch, m + h, c);
      const [xc, yc] = this.fk(ch, m, c + h);
      const a = (xm - x) / h;
      const b = (xc - x) / h;
      const cc = (ym - y) / h;
      const d = (yc - y) / h;
      const lambda = 0.015;
      const w = 0.04; // preference for the natural curl (null-space nudge)
      const j00 = a * a + cc * cc + lambda;
      const j01 = a * b + cc * d;
      const j11 = b * b + d * d + lambda + w;
      const g0 = a * ex + cc * ey;
      const g1 = b * ex + d * ey + w * (naturalC - c);
      const det = j00 * j11 - j01 * j01;
      if (Math.abs(det) < 1e-9) break;
      const dm = (j11 * g0 - j01 * g1) / det;
      const dc = (-j01 * g0 + j00 * g1) / det;
      const step = (v: number) => Math.max(-0.35, Math.min(0.35, v));
      const mFree = Math.min(mMax, Math.max(mMin, m + step(dm)));
      const cFree = Math.min(cMax, Math.max(cMin, c + step(dc)));
      if (mFree !== m + step(dm) && cFree === c + step(dc)) {
        // the knuckle is at its limit: solve for the curl alone
        m = mFree;
        c = Math.min(cMax, Math.max(cMin, c + step(g1 / j11)));
      } else if (cFree !== c + step(dc) && mFree === m + step(dm)) {
        c = cFree;
        m = Math.min(mMax, Math.max(mMin, m + step(g0 / j00)));
      } else {
        m = mFree;
        c = cFree;
      }
      if (ex * ex + ey * ey < 1e-6 && it > 3) break;
    }
    ch.m = m;
    ch.c = c;
  }

  /**
   * Pose every chain toward its world-space target. Call after placing `root`.
   * Fills `errors` with the world-space vector from each fingertip to its target.
   */
  pose(targets: FingerTarget[], dt: number, errors?: THREE.Vector3[]) {
    this.root.updateMatrixWorld(true);
    targets.forEach((t, i) => {
      const ch = this.chains[i];
      tmp.copy(t.pos);
      ch.frame.worldToLocal(tmp);
      const fwd = Math.hypot(tmp.x, tmp.z);
      const down = -tmp.y;
      const lim = ch.spec.maxYaw;
      const yawTarget = Math.atan2(-tmp.x, -tmp.z);
      // the thumb mostly swings inward/outward; clamp asymmetrically around its rest direction
      const rest = ch.spec.restYaw * this.mx;
      ch.yaw = Math.max(rest - lim, Math.min(rest + lim, yawTarget));
      // a relaxed pianist's finger keeps a soft curve; the thumb stays fairly long
      this.solve(ch, fwd, down, i === 0 ? 0.35 : 0.75);
      const [j0, j1, j2] = ch.joints;
      j0.rotation.y = ch.yaw;
      j0.rotation.x = -ch.m;
      j1.rotation.x = -ch.c;
      j2.rotation.x = -ch.c * ch.spec.curlRatio;

      const k = 1 - Math.exp(-dt * 18);
      const target = 0.04 + t.glow * 0.9;
      ch.mat.emissiveIntensity += (target - ch.mat.emissiveIntensity) * k;
    });
    if (errors) {
      this.root.updateMatrixWorld(true);
      targets.forEach((t, i) => {
        this.chains[i].tip.getWorldPosition(tipW);
        errors[i].copy(t.pos).sub(tipW);
      });
    }
  }

  /** World position of a chain's base joint (call after placing `root` and updating its matrix). */
  baseWorld(i: number, out: THREE.Vector3): THREE.Vector3 {
    return this.chains[i].frame.getWorldPosition(out);
  }

  /** Current knuckle bend (m, negative = bent backwards) and curl (c) of each chain, for tests. */
  bends(): { m: number; c: number }[] {
    return this.chains.map((ch) => ({ m: ch.m, c: ch.c }));
  }

  dispose() {
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | undefined;
      mat?.dispose();
    });
  }
}
