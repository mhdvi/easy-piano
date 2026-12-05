import * as THREE from 'three';

/*
  The realistic hand: a skinned mesh made from the MakeHuman hand (CC0) by tools/hand/export_hand.py.

  File layout (little endian), public/models/hand.bin:
    'HAND', version u32, vertex count u32, triangle count u32
    positions   f32 × 3 × n   (right hand, hand space, at the bind pose)
    bone index  u8  × 4 × n   (0 = hand, 1 + 3·chain + joint)
    bone weight u8  × 4 × n   (sums to 255)
    extra       u8  × 2 × n   (fingernail field: over 128 inside the nail; forearm fade 0..255)
    triangles   u16 × 3 × t   (u32 when n ≥ 65536)
*/

export interface HandSkinData {
  positions: Float32Array;
  skinIndex: Uint8Array;
  skinWeight: Uint8Array;
  extra: Uint8Array;
  index: Uint16Array | Uint32Array;
}

export function parseHandSkin(buf: ArrayBuffer): HandSkinData {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'HAND' || dv.getUint32(4, true) !== 1) throw new Error('not a hand file');
  const n = dv.getUint32(8, true);
  const t = dv.getUint32(12, true);
  let o = 16;
  const positions = new Float32Array(buf.slice(o, (o += n * 12)));
  const skinIndex = new Uint8Array(buf, o, n * 4);
  o += n * 4;
  const skinWeight = new Uint8Array(buf, o, n * 4);
  o += n * 4;
  const extra = new Uint8Array(buf, o, n * 2);
  o += n * 2;
  const index = n >= 65536 ? new Uint32Array(buf.slice(o, o + t * 12)) : new Uint16Array(buf.slice(o, o + t * 6));
  return { positions, skinIndex, skinWeight, extra, index };
}

let pending: Promise<HandSkinData | null> | null = null;

/** Loads the hand once (shared by both hands); resolves to null if it cannot be had. */
export function loadHandSkin(): Promise<HandSkinData | null> {
  pending ??= fetch(new URL('models/hand.bin', document.baseURI))
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
    .then(parseHandSkin)
    .catch((err) => {
      console.warn('Realistic hand not available, using the simple one', err);
      return null;
    });
  return pending;
}

/** Geometry for one hand; the left hand is the right one mirrored. */
export function handGeometry(d: HandSkinData, mirror: boolean): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  const pos = d.positions.slice();
  if (mirror) for (let i = 0; i < pos.length; i += 3) pos[i] = -pos[i];
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Uint16Array.from(d.skinIndex), 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(d.skinWeight, 4, true));
  g.setAttribute('extra', new THREE.BufferAttribute(d.extra, 2, true));
  let index = d.index;
  if (mirror) {
    // a mirror turns the triangles inside out: swap two corners of each
    index = index.slice();
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i + 1];
      index[i + 1] = index[i + 2];
      index[i + 2] = a;
    }
  }
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.computeVertexNormals();
  return g;
}

/**
 * Skin material: soft skin with a hint of the hand's colour in its sheen, glossy pale nails,
 * the forearm fading out, and each finger glowing on its own when it should play.
 */
export function skinMaterial(color: THREE.Color, glow: Float32Array): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color('#e9b89c'),
    roughness: 0.52,
    metalness: 0,
    sheen: 0.7,
    sheenRoughness: 0.4,
    sheenColor: color.clone().multiplyScalar(0.8),
    clearcoat: 0.12,
    clearcoatRoughness: 0.6,
    transparent: true,
  });
  const uniforms = {
    uGlow: { value: glow },
    uGlowColor: { value: color.clone() },
    uNail: { value: new THREE.Color('#f7ddd6') },
  };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec2 extra;
        uniform float uGlow[16];
        varying vec2 vExtra;
        varying float vGlow;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vExtra = extra;
        vGlow = uGlow[int(skinIndex.x)] * skinWeight.x + uGlow[int(skinIndex.y)] * skinWeight.y
              + uGlow[int(skinIndex.z)] * skinWeight.z + uGlow[int(skinIndex.w)] * skinWeight.w;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uGlowColor;
        uniform vec3 uNail;
        varying vec2 vExtra;
        varying float vGlow;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // the nail is where the field passes 0.5; fwidth keeps the edge crisp and smooth at any zoom
        float nailW = max(fwidth(vExtra.x), 0.004);
        float nailM = smoothstep(0.5 - nailW, 0.5 + nailW, vExtra.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, uNail, nailM);
        diffuseColor.a *= vExtra.y;`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        roughnessFactor = mix(roughnessFactor, 0.22, nailM);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += uGlowColor * vGlow;`,
      );
  };
  mat.customProgramCacheKey = () => 'hand-skin';
  return mat;
}
