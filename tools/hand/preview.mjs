// Draws public/models/hand.bin from a few sides into a PNG with a tiny software renderer (CPU only),
// so the exported hand can be checked without a browser or GPU.
// Run: node tools/hand/preview.mjs [out.png] [pose.json]   (ZOOM=3 for a close look at the nails; FINGER=0..4 to centre on one; WIRE=1 for the mesh's edges)
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const out = process.argv[2] ?? 'hand-preview.png';
const buf = readFileSync(process.env.HAND_BIN ?? new URL('../../public/models/hand.bin', import.meta.url));
const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
const n = dv.getUint32(8, true);
const nt = dv.getUint32(12, true);
let o = 16;
const P = new Float32Array(n * 3);
for (let i = 0; i < n * 3; i++, o += 4) P[i] = dv.getFloat32(o, true);
const SI = buf.subarray(o, (o += n * 4));
const SW = buf.subarray(o, (o += n * 4));
const EX = buf.subarray(o, (o += n * 2));
const T = new Uint32Array(nt * 3);
const big = n >= 65536;
for (let i = 0; i < nt * 3; i++) {
  T[i] = big ? dv.getUint32(o, true) : dv.getUint16(o, true);
  o += big ? 4 : 2;
}
// optional: posed positions (from the app's rig) instead of the bind pose
if (process.argv[3]) {
  const posed = JSON.parse(readFileSync(process.argv[3], 'utf8'));
  P.set(posed);
}

// normals
const N = new Float32Array(n * 3);
for (let t = 0; t < nt; t++) {
  const [a, b, c] = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]];
  const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
  const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  for (const k of [a, b, c]) {
    N[k * 3] += nx;
    N[k * 3 + 1] += ny;
    N[k * 3 + 2] += nz;
  }
}
for (let i = 0; i < n; i++) {
  const l = Math.hypot(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]) || 1;
  N[i * 3] /= l;
  N[i * 3 + 1] /= l;
  N[i * 3 + 2] /= l;
}

// CREASE=deg: mark mesh edges whose two faces meet at more than this angle (shows modelled folds)
const crease = new Map();
if (process.env.CREASE) {
  const lim = Math.cos((Number(process.env.CREASE) * Math.PI) / 180);
  const fn = (t) => {
    const [a, b, c] = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]];
    const u = [0, 1, 2].map((k) => P[b * 3 + k] - P[a * 3 + k]), v = [0, 1, 2].map((k) => P[c * 3 + k] - P[a * 3 + k]);
    const m = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...m) || 1;
    return m.map((x) => x / l);
  };
  const edges = new Map();
  for (let t = 0; t < nt; t++) for (let e = 0; e < 3; e++) {
    const a = T[t * 3 + e], b = T[t * 3 + ((e + 1) % 3)];
    const key = a < b ? a * n + b : b * n + a;
    (edges.get(key) ?? edges.set(key, []).get(key)).push(t);
  }
  for (const [key, ts] of edges) if (ts.length === 2) {
    const p = fn(ts[0]), q = fn(ts[1]);
    if (p[0] * q[0] + p[1] * q[1] + p[2] * q[2] >= lim) continue;
    // a groove (blue) or a ridge (red): is the other face's far corner above this face's plane?
    const a = T[ts[0] * 3];
    const opp = [0, 1, 2].map((k) => T[ts[1] * 3 + k]).find((x) => x !== key % n && x !== Math.floor(key / n));
    const up = [0, 1, 2].reduce((s, k) => s + p[k] * (P[opp * 3 + k] - P[a * 3 + k]), 0);
    crease.set(key, up > 0 ? 'groove' : 'ridge');
  }
}
const S = 420;
const views = [
  // [name, right axis, up axis, toward-viewer axis]
  ['top', [1, 0, 0], [0, 0, -1], [0, 1, 0]],
  ['thumb side', [0, 0, -1], [0, 1, 0], [-1, 0, 0]],
  ['front', [1, 0, 0], [0, 1, 0], [0, 0, -1]],
  ['below', [1, 0, 0], [0, 0, 1], [0, -1, 0]],
];
const W = S * views.length;
const img = new Uint8Array(W * S * 3).fill(30);
const dot = (a, i, arr) => a[0] * arr[i * 3] + a[1] * arr[i * 3 + 1] + a[2] * arr[i * 3 + 2];
// fit: bounding box
let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
  lo[k] = Math.min(lo[k], P[i * 3 + k]);
  hi[k] = Math.max(hi[k], P[i * 3 + k]);
}
let ctr = lo.map((l, k) => (l + hi[k]) / 2);
const ext = Math.max(...hi.map((h, k) => h - lo[k]));
// ZOOM=3: closer, centred on the fingertips (the nails)
const zoom = Number(process.env.ZOOM ?? 1);
if (zoom !== 1) {
  const c = [0, 0, 0];
  let m = 0;
  // FINGER=0..4 (thumb..pinky): centre on that finger's last bone; otherwise on all the nails
  const fin = process.env.FINGER;
  const pick = (i) => (fin === undefined ? EX[i * 2] > 128 : SI[i * 4] === 3 + 3 * Number(fin) && SW[i * 4] > 128);
  for (let i = 0; i < n; i++) if (pick(i)) {
    for (let k = 0; k < 3; k++) c[k] += P[i * 3 + k];
    m++;
  }
  if (m) ctr = c.map((x) => x / m);
}
const scale = ((S * 0.9) / ext) * zoom;
const light = [0.35, 0.8, 0.5];
const ll = Math.hypot(...light);
const L = light.map((x) => x / ll);
const bone = (i) => SI[i * 4];
const boneCol = (b) => (b === 0 ? [235, 190, 165] : [[255, 120, 120], [120, 220, 120], [120, 160, 255], [240, 220, 90], [220, 120, 240]][(b - 1) / 3 | 0]);

views.forEach(([, r, u, f], vi) => {
  const zb = new Float32Array(S * S).fill(-1e9);
  const sx = (i) => vi * S + S / 2 + (dot(r, i, P) - dot(r, 0, [ctr[0], ctr[1], ctr[2]])) * scale;
  const sy = (i) => S / 2 - (dot(u, i, P) - dot(u, 0, [ctr[0], ctr[1], ctr[2]])) * scale;
  const sz = (i) => dot(f, i, P);
  for (let t = 0; t < nt; t++) {
    const v = [T[t * 3], T[t * 3 + 1], T[t * 3 + 2]];
    const x = v.map(sx), y = v.map(sy), z = v.map(sz);
    const minX = Math.max(vi * S, Math.floor(Math.min(...x))), maxX = Math.min(vi * S + S - 1, Math.ceil(Math.max(...x)));
    const minY = Math.max(0, Math.floor(Math.min(...y))), maxY = Math.min(S - 1, Math.ceil(Math.max(...y)));
    const area = (x[1] - x[0]) * (y[2] - y[0]) - (x[2] - x[0]) * (y[1] - y[0]);
    if (Math.abs(area) < 1e-9) continue;
    for (let py = minY; py <= maxY; py++) for (let px = minX; px <= maxX; px++) {
      const w0 = ((x[1] - px) * (y[2] - py) - (x[2] - px) * (y[1] - py)) / area;
      const w1 = ((x[2] - px) * (y[0] - py) - (x[0] - px) * (y[2] - py)) / area;
      const w2 = 1 - w0 - w1;
      if (w0 < 0 || w1 < 0 || w2 < 0) continue;
      const zz = w0 * z[0] + w1 * z[1] + w2 * z[2];
      const zi = py * S + (px - vi * S);
      if (zz <= zb[zi]) continue;
      zb[zi] = zz;
      // shading in view space
      let nx = 0, ny = 0, nz = 0;
      [w0, w1, w2].forEach((w, k) => {
        nx += w * dot(r, v[k], N);
        ny += w * dot(u, v[k], N);
        nz += w * dot(f, v[k], N);
      });
      const l = Math.hypot(nx, ny, nz) || 1;
      const sh = Math.max(0.12, Math.abs(nx * L[0] + ny * L[1] + nz * L[2]) / l);
      const nail = (w0 * EX[v[0] * 2] + w1 * EX[v[1] * 2] + w2 * EX[v[2] * 2]) / 255;
      const fade = (w0 * EX[v[0] * 2 + 1] + w1 * EX[v[1] * 2 + 1] + w2 * EX[v[2] * 2 + 1]) / 255;
      const mode = process.env.COLOR ?? 'skin';
      let col = mode === 'bones' ? boneCol(bone(v[0])) : [236, 190, 168];
      if (nail > 0.5) col = [255, 245, 250];
      if (crease.size) {
        const len = [Math.hypot(x[2] - x[1], y[2] - y[1]), Math.hypot(x[0] - x[2], y[0] - y[2]), Math.hypot(x[1] - x[0], y[1] - y[0])];
        const wv = [w0, w1, w2];
        for (let e = 0; e < 3; e++) {
          const a = v[(e + 1) % 3], b = v[(e + 2) % 3];
          const kind = crease.get(a < b ? a * n + b : b * n + a);
          if (kind && (wv[e] * Math.abs(area)) / len[e] < 1.2) col = kind === 'groove' ? [40, 140, 255] : [235, 60, 60];
        }
      }
      // WIRE=1: draw the mesh's edges
      if (process.env.WIRE && Math.min(w0, w1, w2) * Math.abs(area) / Math.max(Math.hypot(x[1] - x[0], y[1] - y[0]), Math.hypot(x[2] - x[1], y[2] - y[1]), Math.hypot(x[0] - x[2], y[0] - y[2])) < 0.5) col = col.map((c) => c * 0.55);
      col = col.map((c) => c * sh * (0.35 + 0.65 * fade));
      const pi = (py * W + px) * 3;
      img[pi] = col[0];
      img[pi + 1] = col[1];
      img[pi + 2] = col[2];
    }
  }
});

// ---- PNG ----
const crcT = new Int32Array(256).map((_, i) => {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});
const crc = (b) => {
  let c = -1;
  for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const raw = Buffer.alloc((W * 3 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (W * 3 + 1)] = 0;
  Buffer.from(img.buffer, y * W * 3, W * 3).copy(raw, y * (W * 3 + 1) + 1);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8;
ihdr[9] = 2;
writeFileSync(out, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
console.log('wrote', out, n, 'verts', nt, 'triangles');
