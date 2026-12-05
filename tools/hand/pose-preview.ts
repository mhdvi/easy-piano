// Poses the realistic hand the way the app would at one moment of a song (no rendering), checks the
// skin, and writes the posed vertices for preview.mjs.
// Run from the project folder:
//   node --experimental-strip-types tools/hand/pose-preview.ts <song-id> <R|L> <beat> [posed.json]
//   node tools/hand/preview.mjs hand.png posed.json
import * as THREE from 'three';
import { readFileSync, writeFileSync } from 'node:fs';
import { SONGS } from '../../src/songs/index.ts';
import { planHand, poseAt } from '../../src/music/handPlan.ts';
import { keyPos } from '../../src/music/theory.ts';
import { HandRig } from '../../src/three/HandRig.ts';
import { HandDriver } from '../../src/three/HandDriver.ts';
import { parseHandSkin } from '../../src/three/handSkin.ts';
const buf = readFileSync('public/models/hand.bin');
const data = parseHandSkin(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const [id, hand, at, out] = [process.argv[2], process.argv[3] as 'R' | 'L', Number(process.argv[4]), process.argv[5]];
const rig = new HandRig(hand, '#88f');
rig.useSkin(data);
const mesh = (rig as unknown as { real: THREE.SkinnedMesh }).real;
const n = data.positions.length / 3;
const skinned = (i: number) => mesh.applyBoneTransform(i, new THREE.Vector3().fromBufferAttribute(mesh.geometry.attributes.position as THREE.BufferAttribute, i)).applyMatrix4(mesh.matrixWorld);
// 1. bind pose round trip
{
  const chains = (rig as unknown as { chains: { spec: { bind: number[] }; joints: THREE.Group[] }[] }).chains;
  const mx = hand === 'R' ? 1 : -1;
  for (const ch of chains) {
    const [yaw, m, b1, b2] = ch.spec.bind;
    ch.joints[0].rotation.set(-m, yaw * mx, 0);
    ch.joints[1].rotation.set(-b1, 0, 0);
    ch.joints[2].rotation.set(-b2, 0, 0);
  }
  rig.root.updateMatrixWorld(true);
  mesh.skeleton.update();
  let worst = 0;
  const p = mesh.geometry.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < n; i += 7) worst = Math.max(worst, skinned(i).distanceTo(new THREE.Vector3().fromBufferAttribute(p, i)));
  console.log('bind pose: skin moved by at most', worst.toExponential(2), 'units');
}
// 2. playing
const song = SONGS.find((s) => s.id === id)!;
const spb = 60 / (song.bpm * 0.75);
const plan = planHand(song, hand);
const d = new HandDriver(rig);
const worldX = (k: number) => k - keyPos(60);
for (let b = -1; b <= at; b += 1 / 60 / spb) d.update(poseAt(plan, Math.max(0, b), spb), 1 / 60, worldX, { waiting: false, time: 0 });
rig.root.updateMatrixWorld(true);
mesh.skeleton.update();
const tg = (d as unknown as { targets: { pos: THREE.Vector3 }[] }).targets;
const pose = poseAt(plan, at, spb);
const posed = new Float32Array(n * 3);
const lowest = [1e9, 1e9, 1e9, 1e9, 1e9];
const lowAt: THREE.Vector3[] = [];
for (let i = 0; i < n; i++) {
  const v = skinned(i);
  posed.set([v.x, v.y, v.z], i * 3);
  const b = data.skinIndex[i * 4];
  if (b > 0 && (b - 1) % 3 === 2 && data.skinWeight[i * 4] > 200) {
    const c = (b - 1) / 3 | 0;
    if (v.y < lowest[c]) {
      lowest[c] = v.y;
      lowAt[c] = v;
    }
  }
}
pose.fingers.forEach((f, i) => {
  if (f.press < 0.9) return;
  const v = lowAt[i];
  const keyX = worldX(f.x);
  console.log(`finger ${i} pressing ${f.black ? 'black' : 'white'} key at x ${keyX.toFixed(2)}: lowest skin point x ${v.x.toFixed(2)} y ${v.y.toFixed(2)} z ${v.z.toFixed(2)} (target ${tg[i].pos.toArray().map((q) => q.toFixed(2))})`);
});
if (out) writeFileSync(out, JSON.stringify(Array.from(posed)));
