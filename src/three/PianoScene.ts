import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { HandRig } from './HandRig.ts';
import { poseAt } from '../music/handPlan.ts';
import { isBlack, keyPos, noteLabel, whiteAtOrAbove, whiteAtOrBelow, type NameStyle } from '../music/theory.ts';
import type { Hand } from '../music/types.ts';
import type { Engine } from '../engine/engine.ts';
import { AUTO } from '../engine/engine.ts';
import { HAND_COLORS, noteColor } from '../theme.ts';
import type { ColorStyle, PianoView, Quality } from '../state/store.ts';

import { BLACK_LEN, BLACK_TOP, BLACK_W, PRESS_ANGLE_BLACK, PRESS_ANGLE_WHITE, WHITE_H, WHITE_LAND_Z, WHITE_LEN } from './dims.ts';
import { HandDriver } from './HandDriver.ts';
import { loadHandSkin } from './handSkin.ts';

export interface KeyMap {
  /** screen x (CSS px, relative to canvas) = a * keyPos + b, measured at the back edge of the keys */
  a: number;
  b: number;
  kLo: number;
  kHi: number;
  lo: number;
  hi: number;
}

export interface SceneOptions {
  quality: Quality;
  showHands: boolean;
  names: NameStyle;
  keyLabels: boolean;
  colors: ColorStyle;
  view: PianoView;
  hintFor: ((midi: number) => string | null) | null;
}

/** How steeply the camera looks down at the keys, in degrees, for each view. */
const PITCH: Record<PianoView, number> = { angled: 60, above: 90 };

interface Key {
  midi: number;
  black: boolean;
  pivot: THREE.Group;
  mat: THREE.MeshPhysicalMaterial;
  label: THREE.Mesh | null;
  labelText: string;
  angle: number;
  glow: THREE.Color;
  glowAmt: number;
}

const labelCache = new Map<string, THREE.CanvasTexture>();
function labelTexture(text: string, sub: string | null, dark: boolean): THREE.CanvasTexture {
  const key = `${text}|${sub}|${dark}`;
  let tex = labelCache.get(key);
  if (tex) return tex;
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 192;
  const g = c.getContext('2d')!;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = dark ? 'rgba(255,255,255,0.85)' : 'rgba(40,36,60,0.78)';
  g.font = `700 ${text.length > 2 ? 46 : 60}px Outfit Variable, Outfit, system-ui, sans-serif`;
  g.fillText(text, 64, 130);
  if (sub) {
    g.font = '600 34px Outfit Variable, Outfit, system-ui, sans-serif';
    g.fillStyle = dark ? 'rgba(255,255,255,0.45)' : 'rgba(40,36,60,0.4)';
    g.fillText(sub, 64, 50);
  }
  tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  labelCache.set(key, tex);
  return tex;
}

const PARTICLES = 600;

export class PianoScene {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(20, 1, 0.5, 900);
  private keysGroup = new THREE.Group();
  private keys = new Map<number, Key>();
  private hands: Record<Hand, HandRig>;
  private drivers: Record<Hand, HandDriver>;
  private engine: Engine | null = null;
  private opts: SceneOptions;
  private w = 1;
  private h = 1;
  private reqLo = 48;
  private reqHi = 72;
  private center = 0;
  private sun: THREE.DirectionalLight;
  private body: THREE.Mesh | null = null;
  private landLine: THREE.Mesh | null = null;
  map: KeyMap = { a: 1, b: 0, kLo: 0, kHi: 1, lo: 48, hi: 72 };
  onMap: ((m: KeyMap) => void) | null = null;
  onKey: ((midi: number, down: boolean) => void) | null = null;
  private pointers = new Map<number, number>();
  private raycaster = new THREE.Raycaster();
  private time = 0;
  private disposed = false;
  /** current camera pitch in degrees; eases toward the chosen view */
  private pitch = 60;
  /** the keys on show */
  private shown = { lo: 48, hi: 72 };

  // particles
  private pGeo = new THREE.BufferGeometry();
  private pPos = new Float32Array(PARTICLES * 3);
  private pVel = new Float32Array(PARTICLES * 3);
  private pCol = new Float32Array(PARTICLES * 3);
  private pLife = new Float32Array(PARTICLES);
  private pNext = 0;

  constructor(canvas: HTMLCanvasElement, opts: SceneOptions) {
    this.opts = opts;
    this.pitch = PITCH[opts.view];
    // "up" on screen is always away from the player, which also works when looking straight down
    this.camera.up.set(0, 0, -1);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.scene.background = new THREE.Color('#0c0a1c');
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;

    this.scene.add(new THREE.HemisphereLight('#c9d8ff', '#1b1230', 0.55));
    this.sun = new THREE.DirectionalLight('#fff4ea', 1.7);
    this.sun.position.set(-6, 22, 10);
    this.sun.castShadow = true;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.02;
    this.sun.shadow.radius = 4;
    this.scene.add(this.sun, this.sun.target);
    const rim = new THREE.DirectionalLight('#9b7bff', 1.3);
    rim.position.set(4, 8, -14);
    this.scene.add(rim);
    const fill = new THREE.PointLight('#38e1ff', 14, 40, 1.6);
    fill.position.set(-12, 6, 12);
    this.scene.add(fill);
    const fill2 = new THREE.PointLight('#ff5cae', 12, 40, 1.6);
    fill2.position.set(12, 6, 12);
    this.scene.add(fill2);

    this.scene.add(this.keysGroup);

    this.hands = { R: new HandRig('R', HAND_COLORS.R), L: new HandRig('L', HAND_COLORS.L) };
    this.drivers = { R: new HandDriver(this.hands.R), L: new HandDriver(this.hands.L) };
    this.scene.add(this.hands.R.root, this.hands.L.root);
    // the realistic hands arrive a moment later; until then (or without them) the simple ones show
    void loadHandSkin().then((skin) => {
      if (!skin || this.disposed) return;
      this.hands.R.useSkin(skin);
      this.hands.L.useSkin(skin);
    });

    this.setupParticles();
    this.applyQuality();

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerUp);
    canvas.addEventListener('pointerleave', this.onPointerUp);
  }

  private setupParticles() {
    this.pGeo.setAttribute('position', new THREE.BufferAttribute(this.pPos, 3));
    this.pGeo.setAttribute('color', new THREE.BufferAttribute(this.pCol, 3));
    this.pGeo.setAttribute('life', new THREE.BufferAttribute(this.pLife, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      vertexColors: true,
      uniforms: { scale: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute float life;
        varying vec3 vColor;
        varying float vLife;
        uniform float scale;
        void main() {
          vColor = color;
          vLife = life;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = scale * (0.35 + life * 0.55) / -mv.z;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vColor;
        varying float vLife;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float a = smoothstep(0.5, 0.0, length(d));
          if (vLife <= 0.0) discard;
          gl_FragColor = vec4(vColor * 1.6, a * vLife);
        }`,
    });
    const pts = new THREE.Points(this.pGeo, mat);
    pts.frustumCulled = false;
    this.particleMat = mat;
    this.scene.add(pts);
  }
  private particleMat!: THREE.ShaderMaterial;

  burst(midi: number, color: string, count = 22) {
    const k = this.keys.get(midi);
    if (!k) return;
    const c = new THREE.Color(color);
    const x = this.worldX(keyPos(midi));
    const z = k.black ? 0.3 : 0.25;
    for (let i = 0; i < count; i++) {
      const j = this.pNext;
      this.pNext = (this.pNext + 1) % PARTICLES;
      this.pPos[j * 3] = x + (Math.random() - 0.5) * (k.black ? 0.4 : 0.7);
      this.pPos[j * 3 + 1] = (k.black ? BLACK_TOP : 0) + 0.15;
      this.pPos[j * 3 + 2] = z + Math.random() * 0.4;
      const ang = Math.random() * Math.PI * 2;
      const sp = 0.6 + Math.random() * 1.8;
      this.pVel[j * 3] = Math.cos(ang) * sp * 0.6;
      this.pVel[j * 3 + 1] = 2.5 + Math.random() * 4;
      this.pVel[j * 3 + 2] = Math.sin(ang) * sp * 0.4 - 0.6;
      const tint = 0.75 + Math.random() * 0.25;
      this.pCol[j * 3] = c.r * tint + 0.1;
      this.pCol[j * 3 + 1] = c.g * tint + 0.1;
      this.pCol[j * 3 + 2] = c.b * tint + 0.1;
      this.pLife[j] = 1;
    }
  }

  setEngine(engine: Engine | null) {
    this.engine = engine;
  }

  setOptions(opts: Partial<SceneOptions>) {
    const prevQ = this.opts.quality;
    const relabel = opts.names !== undefined || opts.keyLabels !== undefined || opts.hintFor !== undefined;
    this.opts = { ...this.opts, ...opts };
    if (opts.quality && opts.quality !== prevQ) {
      this.applyQuality();
      this.resize(this.w, this.h);
    }
    if (relabel) this.refreshLabels();
  }

  /** Ease the camera toward the chosen view (called every frame). */
  private animateView(dt: number) {
    const want = PITCH[this.opts.view];
    if (this.pitch === want) return;
    const step = (want - this.pitch) * (1 - Math.exp(-dt * 9));
    this.pitch = Math.abs(want - this.pitch) < 0.05 ? want : this.pitch + step;
    this.updateCamera();
  }

  private applyQuality() {
    const q = this.opts.quality;
    const dpr = Math.min(window.devicePixelRatio || 1, q === 'high' ? 2 : q === 'balanced' ? 1.5 : 1);
    this.renderer.setPixelRatio(dpr);
    this.renderer.shadowMap.enabled = q !== 'battery';
    this.sun.castShadow = q !== 'battery';
    this.sun.shadow.mapSize.set(q === 'high' ? 2048 : 1024, q === 'high' ? 1024 : 512);
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null as unknown as THREE.WebGLRenderTarget;
    this.scene.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      if (m) m.needsUpdate = true;
    });
  }

  /** Request at least this range of notes to be visible. */
  setRange(lo: number, hi: number) {
    this.reqLo = lo;
    this.reqHi = hi;
    this.resize(this.w, this.h);
  }

  private worldX(k: number): number {
    return k - this.center;
  }

  private buildKeys(lo: number, hi: number) {
    for (const k of this.keys.values()) {
      this.keysGroup.remove(k.pivot);
      k.mat.dispose();
    }
    this.keys.clear();
    if (this.body) {
      this.scene.remove(this.body);
      this.body.geometry.dispose();
    }
    if (this.landLine) {
      this.scene.remove(this.landLine);
      this.landLine.geometry.dispose();
    }

    const whiteGeo = new RoundedBoxGeometry(0.95, WHITE_H, WHITE_LEN, 2, 0.07);
    whiteGeo.translate(0, -WHITE_H / 2, WHITE_LEN / 2);
    const blackGeo = new RoundedBoxGeometry(BLACK_W, 0.8, BLACK_LEN, 2, 0.08);
    // slightly tapered top like real black keys
    const bp = blackGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bp.count; i++) {
      if (bp.getY(i) > 0.2) bp.setX(i, bp.getX(i) * 0.86);
      if (bp.getY(i) > 0.2 && bp.getZ(i) > BLACK_LEN / 2 - 0.3) bp.setZ(i, bp.getZ(i) - 0.12);
    }
    blackGeo.computeVertexNormals();
    blackGeo.translate(0, BLACK_TOP - 0.4, BLACK_LEN / 2);
    const labelGeo = new THREE.PlaneGeometry(0.62, 0.93);
    labelGeo.rotateX(-Math.PI / 2);

    for (let m = lo; m <= hi; m++) {
      const black = isBlack(m);
      const mat = new THREE.MeshPhysicalMaterial(
        black
          ? { color: '#14121c', roughness: 0.32, metalness: 0.1, clearcoat: 1, clearcoatRoughness: 0.12, emissive: '#000000' }
          : { color: '#f7f4ee', roughness: 0.3, clearcoat: 0.6, clearcoatRoughness: 0.18, emissive: '#000000' },
      );
      const mesh = new THREE.Mesh(black ? blackGeo : whiteGeo, mat);
      mesh.castShadow = black;
      mesh.receiveShadow = true;
      mesh.userData.midi = m;
      const pivot = new THREE.Group();
      pivot.position.set(this.worldX(keyPos(m)), black ? 0.005 : 0, 0);
      pivot.add(mesh);
      this.keysGroup.add(pivot);
      this.keys.set(m, { midi: m, black, pivot, mat, label: null, labelText: '', angle: 0, glow: new THREE.Color(), glowAmt: 0 });
      if (!black) {
        const lm = new THREE.Mesh(labelGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
        lm.position.set(0, 0.004, WHITE_LEN - 0.78);
        lm.renderOrder = 2;
        pivot.add(lm);
        this.keys.get(m)!.label = lm;
      } else {
        const lm = new THREE.Mesh(labelGeo, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false }));
        lm.scale.set(0.62, 1, 0.62);
        lm.position.set(0, BLACK_TOP + 0.004, BLACK_LEN - 0.62);
        lm.renderOrder = 2;
        pivot.add(lm);
        this.keys.get(m)!.label = lm;
      }
    }
    this.refreshLabels();

    // body: dark lacquered case under and behind the keys
    const span = keyPos(hi) - keyPos(lo) + 1;
    const bodyGeo = new RoundedBoxGeometry(span + 1.6, 1.4, WHITE_LEN + 2.6, 3, 0.3);
    const body = new THREE.Mesh(
      bodyGeo,
      new THREE.MeshPhysicalMaterial({ color: '#0f0d1a', roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.15 }),
    );
    body.position.set(this.worldX((keyPos(lo) + keyPos(hi)) / 2), -WHITE_H - 0.45, WHITE_LEN / 2 - 1.1);
    body.receiveShadow = true;
    this.scene.add(body);
    this.body = body;

    // glowing line at the back edge where falling notes land
    const lineGeo = new THREE.BoxGeometry(span + 0.4, 0.1, 0.12);
    const line = new THREE.Mesh(lineGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color('#bfaaff').multiplyScalar(2.2), toneMapped: false }));
    line.position.set(this.worldX((keyPos(lo) + keyPos(hi)) / 2), 0.08, -0.12);
    this.scene.add(line);
    this.landLine = line;

    const halfW = span / 2 + 3;
    const sc = this.sun.shadow.camera;
    sc.left = -halfW;
    sc.right = halfW;
    sc.top = 14;
    sc.bottom = -14;
    sc.near = 1;
    sc.far = 60;
    sc.updateProjectionMatrix();
    this.sun.target.position.set(this.worldX((keyPos(lo) + keyPos(hi)) / 2), 0, 4);
    this.sun.position.set(this.sun.target.position.x - 6, 22, 12);
  }

  private refreshLabels() {
    for (const k of this.keys.values()) {
      if (!k.label) continue;
      const name = this.opts.keyLabels ? noteLabel(k.midi, this.opts.names) : '';
      const hint = this.opts.hintFor ? this.opts.hintFor(k.midi) : null;
      const showName = k.black ? (this.opts.names !== 'none' && this.opts.keyLabels ? '' : '') : name;
      const text = showName;
      const mat = k.label.material as THREE.MeshBasicMaterial;
      if (!text && !hint) {
        k.label.visible = false;
        continue;
      }
      k.label.visible = true;
      mat.map = labelTexture(text, hint, k.black);
      mat.needsUpdate = true;
      // middle C gets a tiny marker for orientation
      if (k.midi === 60 && !k.black && text) mat.map = labelTexture(text + '•', hint, false);
    }
  }

  resize(w: number, h: number) {
    this.w = Math.max(1, w);
    this.h = Math.max(1, h);
    this.renderer.setSize(this.w, this.h, false);
    this.particleMat.uniforms.scale.value = this.h * this.renderer.getPixelRatio() * 0.9;
    this.camera.aspect = this.w / this.h;
    this.camera.updateProjectionMatrix();

    // Visible range: the song's range, widened to fill wide screens.
    let lo = whiteAtOrBelow(this.reqLo - 2);
    let hi = whiteAtOrAbove(this.reqHi + 2);
    const minWhites = 15;
    const idealKeyPx = Math.max(36, Math.min(64, this.h * 0.16)); // big enough to tap
    const want = Math.max(minWhites, Math.min(52, Math.round(this.w / idealKeyPx)));
    let whites = Math.round(keyPos(hi) - keyPos(lo)) + 1;
    let flip = false;
    while (whites < want) {
      if (flip ? lo > 21 : hi >= 108) lo = whiteAtOrBelow(lo - 1);
      else hi = whiteAtOrAbove(hi + 1);
      flip = !flip;
      whites = Math.round(keyPos(hi) - keyPos(lo)) + 1;
      if (lo <= 21 && hi >= 108) break;
    }
    const center = (keyPos(lo) + keyPos(hi)) / 2;
    if (lo !== this.map.lo || hi !== this.map.hi || this.keys.size === 0 || center !== this.center) {
      this.center = center;
      this.buildKeys(lo, hi);
    }
    this.shown = { lo, hi };

    this.updateCamera();
  }

  /** Place the camera for the current view and tell the note views where each key is on screen. */
  private updateCamera() {
    const { lo, hi } = this.shown;
    this.fitCamera(lo, hi);
    this.camera.updateMatrixWorld(true);
    const p0 = new THREE.Vector3(this.worldX(keyPos(lo)), 0, 0).project(this.camera);
    const p1 = new THREE.Vector3(this.worldX(keyPos(hi)), 0, 0).project(this.camera);
    const x0 = ((p0.x + 1) / 2) * this.w;
    const x1 = ((p1.x + 1) / 2) * this.w;
    const a = (x1 - x0) / (keyPos(hi) - keyPos(lo));
    this.map = { a, b: x0 - a * keyPos(lo), kLo: keyPos(lo), kHi: keyPos(hi), lo, hi };
    this.onMap?.(this.map);
  }

  /**
   * Frame the keyboard: the back edge of the keys sits at the very top of the view (where the
   * falling notes land), the keys fill the width, and the hands in front of the keys stay visible.
   */
  private fitCamera(lo: number, hi: number) {
    const half = (keyPos(hi) - keyPos(lo) + 1) / 2 + 0.25;
    const pitch = THREE.MathUtils.degToRad(this.pitch);
    const dir = new THREE.Vector3(0, Math.sin(pitch), Math.cos(pitch));
    const target = new THREE.Vector3();
    const v = new THREE.Vector3();
    const place = (dist: number, tz: number) => {
      target.set(0, 0, tz);
      this.camera.position.copy(target).addScaledVector(dir, dist);
      this.camera.lookAt(target);
      this.camera.updateMatrixWorld(true);
    };
    const ndc = (x: number, y: number, z: number) => v.set(x, y, z).project(this.camera);
    const TOP = 0.975;
    // choose tz so the back edge lands at the top of the view (y grows with tz)
    const solveTz = (dist: number) => {
      let a = -300;
      let b = 300;
      for (let i = 0; i < 32; i++) {
        const mid = (a + b) / 2;
        place(dist, mid);
        if (ndc(0, 0, -0.2).y > TOP) b = mid;
        else a = mid;
      }
      return (a + b) / 2;
    };
    const must: [number, number, number][] = [
      [-half, 0, WHITE_LEN],
      [half, 0, WHITE_LEN],
      [-half, 0, -0.2],
      [half, 0, -0.2],
      [0, 2.2, WHITE_LAND_Z + 2.8], // the knuckles (wrists may fade out below)
      [0, 0, WHITE_LEN + 0.6],
    ];
    const fits = (dist: number) => {
      const tz = solveTz(dist);
      place(dist, tz);
      for (const [x, y, z] of must) {
        const p = ndc(x, y, z);
        if (p.z > 1 || Math.abs(p.x) > 0.99 || p.y < -0.99 || p.y > 1) return false;
      }
      return true;
    };
    let a = 4;
    let b = 300;
    for (let i = 0; i < 28; i++) {
      const mid = (a + b) / 2;
      if (fits(mid)) b = mid;
      else a = mid;
    }
    place(b, solveTz(b));
  }

  // ---- pointer input (touch / mouse on the 3D keys) ----
  private pick(e: PointerEvent): number | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.keysGroup.children, true);
    for (const h of hits) {
      const midi = h.object.userData.midi;
      if (typeof midi === 'number') return midi;
    }
    return null;
  }

  private onPointerDown = (e: PointerEvent) => {
    const midi = this.pick(e);
    if (midi === null) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, midi);
    this.onKey?.(midi, true);
  };

  private onPointerMove = (e: PointerEvent) => {
    const cur = this.pointers.get(e.pointerId);
    if (cur === undefined) return;
    const midi = this.pick(e);
    if (midi === null || midi === cur) return;
    this.onKey?.(cur, false);
    this.pointers.set(e.pointerId, midi);
    this.onKey?.(midi, true);
  };

  private onPointerUp = (e: PointerEvent) => {
    const cur = this.pointers.get(e.pointerId);
    if (cur === undefined) return;
    this.pointers.delete(e.pointerId);
    this.onKey?.(cur, false);
  };

  // ---- per-frame update ----
  private keyTarget = new Map<number, { press: number; color: string; glow: number }>();

  /** last measured fingertip errors (for debugging / tests) */
  handErrors(hand: Hand): number[] {
    return this.drivers[hand].errors();
  }

  render(dt: number) {
    this.time += dt;
    this.animateView(dt);
    const e = this.engine;
    const now = performance.now();
    this.keyTarget.clear();

    if (e) {
      const beat = e.beat;
      const expected = e.expected();
      const pulse = 0.55 + 0.45 * Math.sin(this.time * 7);
      for (const n of e.song.notes) {
        if (n.start > beat + 2) break;
        const end = n.start + n.dur;
        if (end < beat - 0.01) continue;
        const color = noteColor(n.midi, n.hand, this.opts.colors);
        const active = n.start <= beat + 1e-6 && beat < end;
        if (!active || e.outsideLoop(n)) continue;
        const isAutoPlaying = e.status[n.id] === AUTO;
        const t = this.keyTarget.get(n.midi);
        const entry = { press: isAutoPlaying ? 1 : 0, color, glow: isAutoPlaying ? 0.55 : 0.3 };
        if (!t || entry.press >= t.press) this.keyTarget.set(n.midi, entry);
      }
      for (const n of expected) {
        this.keyTarget.set(n.midi, { press: 0, color: noteColor(n.midi, n.hand, this.opts.colors), glow: 0.25 + 0.5 * pulse });
      }
      for (const m of e.userDown.keys()) {
        const prev = this.keyTarget.get(m);
        this.keyTarget.set(m, { press: 1, color: prev?.color ?? '#b9a8ff', glow: 0.45 });
      }
      for (const [m, f] of e.flashes) {
        const age = (now - f.t) / 600;
        if (age > 1) continue;
        const prev = this.keyTarget.get(m);
        this.keyTarget.set(m, { press: prev?.press ?? 0, color: f.good ? prev?.color ?? '#7dffb2' : '#ff4d5e', glow: Math.max(prev?.glow ?? 0, 1 - age) });
      }
    }

    const k = 1 - Math.exp(-dt * 30);
    const kg = 1 - Math.exp(-dt * 14);
    const tmpC = new THREE.Color();
    for (const key of this.keys.values()) {
      const t = this.keyTarget.get(key.midi);
      const targetAngle = t && t.press > 0 ? (key.black ? PRESS_ANGLE_BLACK : PRESS_ANGLE_WHITE) : 0;
      key.angle += (targetAngle - key.angle) * k;
      key.pivot.rotation.x = key.angle;
      const g = t ? t.glow : 0;
      key.glowAmt += (g - key.glowAmt) * kg;
      if (t) key.glow.set(t.color);
      tmpC.copy(key.glow).multiplyScalar(key.glowAmt * (key.black ? 1.4 : 0.9));
      key.mat.emissive.copy(tmpC);
      if (!key.black) {
        // tint the white key itself so the colour reads clearly
        key.mat.color.setRGB(0.97, 0.955, 0.93).lerp(key.glow, key.glowAmt * 0.55);
      }
    }

    // hands
    for (const hand of ['R', 'L'] as Hand[]) {
      const rig = this.hands[hand];
      if (!e || !this.opts.showHands || e.plans[hand].steps.length === 0) {
        rig.setOpacity(0);
        continue;
      }
      rig.setOpacity(e.handActive(hand) ? 1 : 0.28);
      this.drivers[hand].update(poseAt(e.plans[hand], Math.max(e.startPoint, e.beat), e.spb()), dt, (k) => this.worldX(k), { waiting: e.waiting, time: this.time });
    }

    // particles
    for (let i = 0; i < PARTICLES; i++) {
      if (this.pLife[i] <= 0) continue;
      this.pLife[i] -= dt * 1.4;
      this.pVel[i * 3 + 1] -= dt * 6;
      this.pPos[i * 3] += this.pVel[i * 3] * dt;
      this.pPos[i * 3 + 1] += this.pVel[i * 3 + 1] * dt;
      this.pPos[i * 3 + 2] += this.pVel[i * 3 + 2] * dt;
    }
    (this.pGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.pGeo.attributes.life as THREE.BufferAttribute).needsUpdate = true;
    (this.pGeo.attributes.color as THREE.BufferAttribute).needsUpdate = true;

    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    const c = this.renderer.domElement;
    c.removeEventListener('pointerdown', this.onPointerDown);
    c.removeEventListener('pointermove', this.onPointerMove);
    c.removeEventListener('pointerup', this.onPointerUp);
    c.removeEventListener('pointercancel', this.onPointerUp);
    c.removeEventListener('pointerleave', this.onPointerUp);
    this.hands.R.dispose();
    this.hands.L.dispose();
    this.renderer.dispose();
  }
}
