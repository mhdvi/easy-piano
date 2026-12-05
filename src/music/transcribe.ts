/*
  Works out which piano notes were played in a recording: single notes, both hands, chords,
  octaves, repeated notes. It runs on the whole recording after it is made (not live), so it can
  look a little ahead and behind every moment.

  1. Spectrum. Every 10 ms, three windows of different lengths: long ones to tell apart the
     close-together low notes, short ones to follow quick high notes. Their magnitudes are put
     on one scale of thirds of a semitone.
  2. Which notes sound, and how strongly. Each of the 88 keys has a template: its harmonics,
     placed as a piano string places them (slightly sharp as they go up). Every spectrum is
     explained as a mix of those templates plus a few broad "noise" shapes (non-negative
     matrix factorisation with fixed templates). Because the notes are fitted together, a chord
     is shared out between its notes, and the harmonics of one note are not taken for another.
  3. When each key was struck. A strike is a sudden rise in many quarter-tone bands at once,
     each measured against its own background (so soft notes count, steady noise and the wobble
     of ringing strings do not), every 5 ms. At each strike, the notes whose strength jumps, and
     whose own harmonics grew in a sharper spectrum, are the ones struck; a key struck again
     while still ringing is caught by its jump too.
  4. Clean-up: a note heard at the octave (or another harmonic) above or below a struck note is
     only kept if its own harmonics are really there; a note still ringing under the pedal is
     not taken as struck again because a new note feeds some of its harmonics. Each note lasts
     until it fades away or is struck again.

  Tested on synthetic pianos (scripts/check-transcribe.ts, F1 over two differently made pianos):
  single lines, runs, repeated notes and a melody with a bass 90-100 %; triads, octaves and
  pedalled arpeggios 70-97 %; big chords stacked in octaves, where the upper notes are the lower
  notes' own harmonics, 60-80 %.
*/

export interface HeardNote {
  midi: number;
  /** seconds from the start of the recording */
  start: number;
  end: number;
  /** 0..1 */
  velocity: number;
}

export interface TranscribeOptions {
  onProgress?: (fraction: number) => void;
  /** Lowest and highest key to look for (default the whole piano). */
  lo?: number;
  hi?: number;
  /** filled with the inner workings, for tests */
  debug?: Record<string, unknown>;
}

const LO = 21;
const HI = 108;
const PER_SEMI = 3; // log-spectrum bins per semitone
const M0 = 20; // midi of the first log bin
const HOP_S = 0.01;

// ---------------- FFT (radix 2, in place) ----------------
class FFT {
  n: number;
  private rev: Uint32Array;
  private cos: Float64Array;
  private sin: Float64Array;
  re: Float64Array;
  im: Float64Array;
  constructor(n: number) {
    this.n = n;
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.rev = new Uint32Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((-2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((-2 * Math.PI * i) / n);
    }
  }
  run() {
    const { n, re, im, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (i < j) {
        let t = re[i];
        re[i] = re[j];
        re[j] = t;
        t = im[i];
        im[i] = im[j];
        im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < half; k++) {
          const wr = this.cos[k * step];
          const wi = this.sin[k * step];
          const a = i + k;
          const b = a + half;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
  }
}

const hann = (n: number) => Float64Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
const midiHz = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const hzMidi = (f: number) => 69 + 12 * Math.log2(f / 440);

/** Downsample to about 22-24 kHz (plenty for piano notes), with a low-pass filter first. */
function downsample(x: Float32Array, sr: number): { y: Float32Array; sr: number } {
  const d = Math.max(1, Math.floor(sr / 20000));
  if (d === 1) return { y: x, sr };
  const taps = 16 * d + 1;
  const h = new Float64Array(taps);
  const fc = 0.45 / d;
  let sum = 0;
  for (let i = 0; i < taps; i++) {
    const t = i - (taps - 1) / 2;
    const sinc = t === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * t) / (Math.PI * t);
    h[i] = sinc * (0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1)));
    sum += h[i];
  }
  for (let i = 0; i < taps; i++) h[i] /= sum;
  const n = Math.floor(x.length / d);
  const y = new Float32Array(n);
  const half = (taps - 1) / 2;
  for (let j = 0; j < n; j++) {
    const c = j * d;
    let s = 0;
    for (let i = 0; i < taps; i++) {
      const k = c + i - half;
      if (k >= 0 && k < x.length) s += x[k] * h[i];
    }
    y[j] = s;
  }
  return { y, sr: sr / d };
}

/** How much a string's harmonics run sharp, by key (a rough average piano). */
const inharmonicity = (p: number) => Math.min(4e-3, Math.max(1e-4, 2.5e-4 * Math.pow(2, (p - 60) / 15)));

interface Template {
  bins: Int32Array;
  w: Float64Array;
}

function buildTemplates(K: number, nyq: number): { notes: Template[]; noise: Template[] } {
  const notes: Template[] = [];
  for (let p = LO; p <= HI; p++) {
    const f0 = midiHz(p);
    const B = inharmonicity(p);
    const acc = new Map<number, number>();
    for (let h = 1; h <= 18; h++) {
      const f = f0 * h * Math.sqrt(1 + B * h * h);
      if (f > Math.min(nyq * 0.92, 9000)) break;
      // microphones hear little of the very lowest sound
      const micLow = f < 90 ? f / 90 : 1;
      let a = Math.pow(h, -0.85) * micLow;
      if (f > 4000) a *= Math.exp(-(f - 4000) / 2500);
      // where it lands on the third-of-a-semitone scale; the higher the harmonic, the less sure
      const pos = (hzMidi(f) - M0) * PER_SEMI;
      const lo = hzMidi(f0 * h * Math.sqrt(1 + 0.4 * B * h * h));
      const hi = hzMidi(f0 * h * Math.sqrt(1 + 2.5 * B * h * h));
      const sigma = 0.45 + Math.abs(hi - lo) * PER_SEMI * 0.5;
      const reach = Math.ceil(sigma * 2.2);
      for (let k = Math.floor(pos) - reach; k <= Math.ceil(pos) + reach; k++) {
        if (k < 0 || k >= K) continue;
        const g = Math.exp(-0.5 * ((k - pos) / sigma) ** 2);
        if (g < 0.02) continue;
        acc.set(k, (acc.get(k) ?? 0) + a * g);
      }
    }
    const bins = Int32Array.from([...acc.keys()].sort((x, y) => x - y));
    const w = Float64Array.from(bins, (k) => acc.get(k)!);
    const s = w.reduce((x, y) => x + y, 0);
    for (let i = 0; i < w.length; i++) w[i] /= s;
    notes.push({ bins, w });
  }
  // broad shapes that soak up noise, hammer knocks and room sound
  const noise: Template[] = [];
  for (const centre of [0.15, 0.4, 0.65, 0.9]) {
    const bins = Int32Array.from({ length: K }, (_, k) => k);
    const w = Float64Array.from({ length: K }, (_, k) => Math.exp(-0.5 * ((k / K - centre) / 0.13) ** 2));
    const s = w.reduce((x, y) => x + y, 0);
    for (let i = 0; i < K; i++) w[i] /= s;
    noise.push({ bins, w });
  }
  return { notes, noise };
}

/**
 * The background level of a series of values (one per frame): the level of its quiet stretches.
 * Every block of frames gets its median, and the quietest blocks give the background. (Unlike a
 * share of all moments, this holds when the music hardly ever stops: a few quiet seconds, such
 * as the count-in, are enough.)
 */
function quietLevel(get: (i: number) => number, n: number, block: number): number {
  const meds: number[] = [];
  const buf: number[] = [];
  for (let s = 0; s < n; s += block) {
    buf.length = 0;
    for (let i = s; i < Math.min(n, s + block); i++) buf.push(get(i));
    if (buf.length < block / 2 && meds.length) break;
    buf.sort((a, b) => a - b);
    meds.push(buf[buf.length >> 1]);
  }
  meds.sort((a, b) => a - b);
  return meds[Math.floor(meds.length * 0.05)] ?? 0;
}

export function transcribe(input: Float32Array, sampleRate: number, opts: TranscribeOptions = {}): HeardNote[] {
  const progress = opts.onProgress ?? (() => {});
  const lo = Math.max(LO, opts.lo ?? LO);
  const hi = Math.min(HI, opts.hi ?? HI);
  const { y: x, sr } = downsample(input, sampleRate);
  const nyq = sr / 2;
  const hop = Math.round(sr * HOP_S);
  const frames = Math.max(0, Math.floor(x.length / hop));
  if (frames < 5) return [];

  // ---- 1. the spectrum on a scale of thirds of a semitone ----
  const tierN = [8192, 4096, 2048].map((n) => 1 << Math.round(Math.log2(sr * (n / 24000))));
  const tierTop = [330, 800, Infinity]; // Hz handled by each window
  const ffts = tierN.map((n) => new FFT(n));
  const wins = tierN.map(hann);
  const winSum = wins.map((w) => w.reduce((a, b) => a + b, 0));
  const K = Math.floor((Math.min(hzMidi(nyq * 0.92), 124) - M0) * PER_SEMI);
  // for every log bin: which window, and which of its FFT bins (or two to interpolate between)
  const map = Array.from({ length: K }, (_, k) => {
    const m = M0 + k / PER_SEMI;
    const f = midiHz(m);
    const t = tierTop.findIndex((top) => f < top);
    const binHz = sr / tierN[t];
    const fLo = midiHz(m - 0.5 / PER_SEMI);
    const fHi = midiHz(m + 0.5 / PER_SEMI);
    const a = Math.ceil(fLo / binHz);
    const b = Math.floor(fHi / binHz);
    return { t, a, b, c: f / binHz };
  });
  const V = new Float32Array(frames * K);
  // the same scale from the shortest window that still tells neighbouring keys apart (they must
  // lie 2.2 bins apart): sharper in time, for telling when a note was struck
  const fastTier = (f: number) => {
    for (let t = 2; t >= 0; t--) if (f * 0.0595 >= (2.2 * sr) / tierN[t]) return t;
    return 0;
  };
  const fastMap = Array.from({ length: K }, (_, k) => {
    const m = M0 + k / PER_SEMI;
    const f = midiHz(m);
    const t = fastTier(f);
    const binHz = sr / tierN[t];
    const a = Math.ceil(midiHz(m - 0.5 / PER_SEMI) / binHz);
    const b = Math.floor(midiHz(m + 0.5 / PER_SEMI) / binHz);
    return { t, a, b, c: f / binHz };
  });
  const VF = new Float32Array(frames * K);
  const energy = new Float64Array(frames);
  const mags = tierN.map((n) => new Float64Array(n / 2));
  for (let fr = 0; fr < frames; fr++) {
    const centre = fr * hop + (hop >> 1);
    for (let t = 0; t < 3; t++) {
      const n = tierN[t];
      const fft = ffts[t];
      const w = wins[t];
      const s0 = centre - (n >> 1);
      for (let i = 0; i < n; i++) {
        const k = s0 + i;
        fft.re[i] = k >= 0 && k < x.length ? x[k] * w[i] : 0;
        fft.im[i] = 0;
      }
      fft.run();
      const mg = mags[t];
      const scale = 2 / winSum[t];
      for (let i = 0; i < n / 2; i++) mg[i] = Math.hypot(fft.re[i], fft.im[i]) * scale;
    }
    let e = 0;
    for (let k = 0; k < K; k++) {
      const { t, a, b, c } = map[k];
      const mg = mags[t];
      let v = 0;
      if (b >= a) for (let i = a; i <= b; i++) v = Math.max(v, mg[i]);
      else {
        const i = Math.floor(c);
        const fr2 = c - i;
        v = mg[i] * (1 - fr2) + mg[Math.min(mg.length - 1, i + 1)] * fr2;
      }
      V[fr * K + k] = v;
      e += v;
      const q = fastMap[k];
      const mq = mags[q.t];
      let u = 0;
      if (q.b >= q.a) for (let i = q.a; i <= q.b; i++) u = Math.max(u, mq[i]);
      else {
        const i = Math.floor(q.c);
        const fr2 = q.c - i;
        u = mq[i] * (1 - fr2) + mq[Math.min(mq.length - 1, i + 1)] * fr2;
      }
      VF[fr * K + k] = u;
    }
    energy[fr] = e;
    if (fr % 200 === 0) progress(0.5 * (fr / frames));
  }

  // background: the quiet moments of the recording
  const sortedE = Float64Array.from(energy).sort();
  const quietE = quietLevel((i) => energy[i], frames, Math.round(0.5 / HOP_S));
  const loudE = sortedE[Math.floor(frames * 0.98)];
  const gateE = Math.max(quietE * 2.5, loudE * 0.004);

  // ---- 2. which notes sound: the spectrum as a mix of note templates ----
  const { notes: T, noise: TN } = buildTemplates(K, nyq);
  const P = hi - lo + 1;
  const all = [...T.slice(lo - LO, hi - LO + 1), ...TN];
  const C = all.length;
  const A = new Float32Array(frames * P); // activations of the notes
  let h = new Float64Array(C);
  const model = new Float64Array(K);
  const ratio = new Float64Array(K);
  const SPARSE = 0.02;
  for (let fr = 0; fr < frames; fr++) {
    if (energy[fr] < gateE) {
      h.fill(0);
      if (fr % 200 === 0) progress(0.5 + 0.35 * (fr / frames));
      continue;
    }
    const v = V.subarray(fr * K, fr * K + K);
    const floor = energy[fr] * 1e-3;
    for (let c = 0; c < C; c++) h[c] = h[c] * 0.8 + floor;
    const iters = 14;
    for (let it = 0; it < iters; it++) {
      model.fill(1e-9);
      for (let c = 0; c < C; c++) {
        const hc = h[c];
        if (hc <= 0) continue;
        const { bins, w } = all[c];
        for (let j = 0; j < bins.length; j++) model[bins[j]] += hc * w[j];
      }
      for (let k = 0; k < K; k++) ratio[k] = v[k] / model[k];
      for (let c = 0; c < C; c++) {
        const { bins, w } = all[c];
        let s = 0;
        for (let j = 0; j < bins.length; j++) s += w[j] * ratio[bins[j]];
        h[c] *= s / (1 + (c < P ? SPARSE : 0));
      }
    }
    for (let p = 0; p < P; p++) A[fr * P + p] = h[p];
    if (fr % 200 === 0) progress(0.5 + 0.35 * (fr / frames));
  }

  // ---- 3. strikes: bursts in a short-window spectrum ----
  const fluxN = Math.min(512, 1 << Math.round(Math.log2(sr * 0.021)));
  const fluxHop = fluxN >> 2;
  const ff = new FFT(fluxN);
  const fw = hann(fluxN);
  const fluxFrames = Math.floor(x.length / fluxHop);
  const flux = new Float64Array(fluxFrames);
  // bands a quarter-tone wide (24 to the octave, each at least one
  // FFT bin), from 60 Hz up
  const binHzF = sr / fluxN;
  const bandLo: number[] = [];
  const bandHi: number[] = [];
  for (let f = 60; f < Math.min(nyq * 0.9, 10000); f *= Math.pow(2, 1 / 24)) {
    const a = Math.max(1, Math.round(f / binHzF));
    const b = Math.max(a, Math.round((f * Math.pow(2, 1 / 24)) / binHzF) - 1);
    if (bandLo.length && a <= bandHi[bandHi.length - 1]) continue;
    bandLo.push(a);
    bandHi.push(b);
  }
  const NB = bandLo.length;
  const S = new Float32Array(fluxFrames * NB);
  for (let fr = 0; fr < fluxFrames; fr++) {
    const s0 = fr * fluxHop - (fluxN >> 1);
    for (let i = 0; i < fluxN; i++) {
      const k = s0 + i;
      ff.re[i] = k >= 0 && k < x.length ? x[k] * fw[i] : 0;
      ff.im[i] = 0;
    }
    ff.run();
    for (let b = 0; b < NB; b++) {
      let m = 0;
      for (let i = bandLo[b]; i <= bandHi[b]; i++) m = Math.max(m, ff.re[i] * ff.re[i] + ff.im[i] * ff.im[i]);
      S[fr * NB + b] = Math.sqrt(m);
    }
  }
  // Each band measured against its own background (its quiet moments), on a log scale, so a
  // soft note in a quiet band counts as much as a loud one, and steady noise counts little.
  // A band's rise is taken against the strongest of it and its neighbours two frames before
  // (so the wobble of ringing strings and noise rises little: "SuperFlux", Böck & Widmer 2013).
  {
    const block = Math.round((0.5 * sr) / fluxHop);
    for (let b = 0; b < NB; b++) {
      const ref = 1 / (2 * (quietLevel((fr) => S[fr * NB + b], fluxFrames, block) + 1e-7));
      for (let fr = 0; fr < fluxFrames; fr++) S[fr * NB + b] = Math.log1p(S[fr * NB + b] * ref);
    }
  }
  const LAG = 2;
  for (let fr = LAG; fr < fluxFrames; fr++) {
    let s = 0;
    const o = (fr - LAG) * NB;
    for (let b = 0; b < NB; b++) {
      const ref = Math.max(S[o + b], b > 0 ? S[o + b - 1] : 0, b < NB - 1 ? S[o + b + 1] : 0);
      const d = S[fr * NB + b] - ref;
      if (d > 0) s += d;
    }
    flux[fr] = s;
  }
  progress(0.9);
  // peaks well above the local level
  const onsets: number[] = [];
  const W = Math.round(0.15 / (fluxHop / sr));
  const sortedF = Float64Array.from(flux).sort();
  const fluxFloor = sortedF[Math.floor(fluxFrames * 0.5)];
  for (let fr = 2; fr < fluxFrames - 2; fr++) {
    const v = flux[fr];
    if (v < flux[fr - 1] || v < flux[fr + 1] || v <= flux[fr - 2] || v < flux[fr + 2]) continue;
    let mean = 0;
    let n = 0;
    for (let j = Math.max(0, fr - W); j <= Math.min(fluxFrames - 1, fr + W); j++) {
      mean += flux[j];
      n++;
    }
    mean /= n;
    if (v > mean * 1.5 + fluxFloor * 2 && v > fluxFloor * 4.5) {
      const t = (fr * fluxHop) / sr;
      if (onsets.length && t - onsets[onsets.length - 1] < 0.025) {
        // two peaks of one strike: keep the stronger
        if (v > flux[Math.round((onsets[onsets.length - 1] * sr) / fluxHop)]) onsets[onsets.length - 1] = t;
      } else onsets.push(t);
    }
  }

  // ---- 4. which notes each strike started ----
  const frameOf = (t: number) => Math.max(0, Math.min(frames - 1, Math.round(t / HOP_S - 0.5)));
  const act = (p: number, fr: number) => A[fr * P + p];
  // the window that carries most of a note's harmonics decides how long its rise takes
  /** half the length of the window that measures frequency f (a strike shows up this early) */
  const halfOf = (f: number) => tierN[tierTop.findIndex((top) => f < top)] / sr / 2;
  const reachOf = (p: number) => halfOf(midiHz(lo + p) * 2);
  const maxIn = (p: number, a: number, b: number) => {
    let m = 0;
    for (let fr = frameOf(a); fr <= frameOf(b); fr++) m = Math.max(m, act(p, fr));
    return m;
  };
  const minIn = (p: number, a: number, b: number) => {
    let m = Infinity;
    for (let fr = frameOf(a); fr <= frameOf(b); fr++) m = Math.min(m, act(p, fr));
    return m === Infinity ? 0 : m;
  };
  // how loud notes get in this recording (to ignore faint ghosts)
  const peaks: number[] = [];
  for (let fr = 0; fr < frames; fr++) {
    let m = 0;
    for (let p = 0; p < P; p++) m = Math.max(m, act(p, fr));
    if (m > 0) peaks.push(m);
  }
  peaks.sort((a, b) => a - b);
  const G = peaks.length ? peaks[Math.floor(peaks.length * 0.95)] : 1;
  // the background level of every log bin (its quiet moments)
  const binFloor = new Float64Array(K);
  {
    const block = Math.round(0.5 / HOP_S);
    for (let k = 0; k < K; k++) binFloor[k] = quietLevel((fr) => VF[fr * K + k], frames, block) + 1e-9;
  }

  // The raw spectrum at a note's harmonics: where harmonic h of key m lands, and how strong
  // it is (the peak within the string's possible stretch).
  const harmPos = (m: number, h: number) => (hzMidi(midiHz(m) * h * Math.sqrt(1 + inharmonicity(m) * h * h)) - M0) * PER_SEMI;
  /**
   * How far (in log bins) harmonic h of key m may lie from where we expect it: a string can be
   * half to twice as stiff as assumed, which moves the high harmonics; the low ones barely move,
   * so they are looked for narrowly (a neighbouring key's sound is close by).
   */
  const tolOf = (m: number, h: number) => {
    const f0 = midiHz(m);
    const B = inharmonicity(m);
    const spread = hzMidi(f0 * h * Math.sqrt(1 + 2 * B * h * h)) - hzMidi(f0 * h * Math.sqrt(1 + 0.5 * B * h * h));
    return 0.34 + (spread * PER_SEMI) / 2;
  };
  const peakAt = (fr: number, pos: number, tol: number) => {
    let v = 0;
    for (let k = Math.max(0, Math.floor(pos - tol)); k <= Math.min(K - 1, Math.ceil(pos + tol)); k++) v = Math.max(v, VF[fr * K + k]);
    return v;
  };
  const fastHalf = (f: number) => tierN[fastTier(f)] / sr / 2;
  /**
   * How much harmonic h of key m grew at the strike at t0: [before, after]. "Before" is measured
   * where the window no longer reaches the strike, "after" where it does not yet reach the next.
   */
  const harmRise = (m: number, h: number, t0: number, prevT: number, next: number): [number, number] => {
    const pos = harmPos(m, h);
    if (pos >= K - 1) return [0, 0];
    const tol = tolOf(m, h);
    const half = fastHalf(midiHz(m) * h);
    let before = Infinity;
    // (a Hann window still gives a sound 0.3 of its half-length from the centre 80 % weight,
    // at 0.8 only 10 %: "before" ends there)
    const bEnd = t0 - half * 0.8;
    for (let fr = frameOf(Math.max(bEnd - 0.05, Math.min(prevT + 0.02, bEnd))); fr <= frameOf(bEnd); fr++) before = Math.min(before, peakAt(fr, pos, tol));
    let after = 0;
    const aStart = t0 + Math.min(half * 0.5, Math.max(0.02, next - t0 - half));
    const aEnd = Math.max(aStart, Math.min(t0 + half + 0.03, next - half + 0.005));
    for (let fr = frameOf(aStart); fr <= frameOf(aEnd); fr++) after = Math.max(after, peakAt(fr, pos, tol));
    return [before === Infinity ? 0 : before, after];
  };
  const floorAt = (m: number, h: number) => {
    const pos = Math.round(harmPos(m, h));
    return pos < K ? binFloor[Math.max(0, pos)] : Infinity;
  };

  interface Hit {
    p: number;
    t: number;
    rise: number;
    after: number;
    /** new energy at each harmonic (index h-1), from the raw spectrum */
    grew: number[];
    /** and its level just after the strike */
    level: number[];
  }
  const hits: Hit[] = [];
  const why: string[] = [];
  const note = (c: Hit, reason: string) => opts.debug && why.push(`${lo + c.p}@${c.t.toFixed(3)} ${reason}`);
  for (let i = 0; i < onsets.length; i++) {
    const t0 = onsets[i];
    const next = onsets[i + 1] ?? Infinity;
    const prevT = onsets[i - 1] ?? -Infinity;
    const cands: Hit[] = [];
    for (let p = 0; p < P; p++) {
      const r = reachOf(p);
      const after = maxIn(p, t0 + 0.02, Math.max(t0 + 0.03, Math.min(t0 + r + 0.03, next - r * 0.6)));
      if (after < G * 0.03) continue;
      // (the windows fade out at their edges, so "before" can come close to the strike)
      const before = minIn(p, Math.max(t0 - r - 0.06, Math.min(prevT + 0.02, t0 - r * 0.3)), t0 - r * 0.3);
      const rise = after - before;
      // (only a first sift: the note's harmonics in the sharper spectrum decide below)
      if (rise <= 0 || after < before * 1.1) continue;
      cands.push({ p, t: t0, rise, after, grew: [], level: [] });
    }
    if (!cands.length) continue;
    const top = Math.max(...cands.map((c) => c.rise));
    const strong: Hit[] = [];
    for (const c of cands) {
      if (c.rise < top * 0.1 || c.rise < G * 0.03) {
        note(c, `weak rise ${c.rise.toFixed(4)} top ${top.toFixed(4)}`);
        continue;
      }
      // the note's own harmonics must really have grown in the spectrum: at least two of them
      // (one for the top keys, which have few harmonics in range), and clearly above the background
      const m = lo + c.p;
      const firstHeard = Math.max(1, Math.ceil(120 / midiHz(m)));
      const before: number[] = [];
      const after: number[] = [];
      for (let h = 1; h <= Math.max(16, firstHeard + 1); h++) {
        if (harmPos(m, h) >= K - 1) break;
        const [b0, a0] = harmRise(m, h, t0, prevT, next);
        before.push(b0);
        after.push(a0);
        c.level.push(a0);
        c.grew.push(Math.max(0, a0 - b0));
      }
      const inRange = c.grew.length;
      const most = Math.max(...c.grew, 1e-12);
      // a harmonic "rose" if it gained a fair share of its level (a quarter: a key struck again
      // while still ringing gains less than a fresh one), clearly above the background, and a fair
      // part of what the note's strongest harmonic gained
      const up = (i: number) => c.grew[i] > after[i] * 0.2 && after[i] > floorAt(m, i + 1) * 4 && c.grew[i] >= most * 0.12;
      let rose = 0;
      for (let i = 0; i < inRange; i++) if (up(i)) rose++;
      // the lowest harmonic every microphone hears (from ~120 Hz) must be among them: a low
      // "note" made only of the higher harmonics of other notes (a chord's virtual root, e.g. C3
      // under C4-E4-G4) is not one
      // (when a key is struck again while still ringing, its lowest harmonic, measured with a long
      // window, may not jump; then it must at least clearly sound)
      const fh = firstHeard - 1;
      // (a note still ringing under the pedal is not struck again just because a new note shares
      // some of its harmonics: so only harmonics no stronger new note shares count here)
      const shared = (h: number) =>
        cands.some((o) => {
          if (o === c || o.rise <= c.rise) return false;
          const f = midiHz(m) * h;
          for (let k = 1; k <= 8; k++) if (Math.abs(12 * Math.log2((midiHz(lo + o.p) * k) / f)) < 0.5) return true;
          return false;
        });
      let ownRose = 0;
      for (let i = 0; i < inRange; i++) if (up(i) && !shared(i + 1)) ownRose++;
      const lowOk =
        firstHeard > inRange ||
        up(fh) ||
        (ownRose >= 2 && after[fh] >= Math.max(...after) * 0.25 && after[fh] > floorAt(m, firstHeard) * 6);
      if (rose >= Math.min(2, inRange) && lowOk) strong.push(c);
      else note(c, `rose ${rose} lowOk ${lowOk} grew ${c.grew.map((g) => g.toFixed(3)).join(',')} after ${after.map((g) => g.toFixed(3)).join(',')}`);
    }
    // and its new sound must be a fair share of the loudest note struck with it
    const loudest = Math.max(0, ...strong.map((c) => Math.max(...c.grew)));
    for (const c of strong) {
      if (Math.max(...c.grew) >= loudest * 0.1) hits.push(c);
      else note(c, 'quiet next to the loudest');
    }
  }

  // ---- 5. clean-up: harmonics taken for notes ----
  const byTime = new Map<number, Hit[]>();
  for (const hh of hits) {
    const list = byTime.get(hh.t) ?? [];
    list.push(hh);
    byTime.set(hh.t, list);
  }
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const most = (xs: number[]) => Math.max(1e-12, ...xs);
  const kept: Hit[] = [];
  for (const list of byTime.values()) {
    // from the lowest note up, so a note is only ever explained away by a lower note that stayed
    list.sort((a, b) => a.p - b.p);
    const keep: Hit[] = [];
    const ok = (c: Hit) => {
      // Is this note only the harmonics of a lower note struck with it? Its harmonics are the
      // lower note's harmonics n, 2n, 3n… (n = 2 an octave up, 3 an octave and a fifth…). If it
      // was really played, those grow clearly more than the lower note's other harmonics do.
      for (const [d, n] of [
        [12, 2],
        [19, 3],
        [24, 4],
        [28, 5],
        [31, 6],
        [34, 7],
        [36, 8],
      ]) {
        const low = keep.find((o) => o.p === c.p - d);
        if (!low) continue;
        const g = low.grew;
        const lowHz = midiHz(lo + low.p);
        // harmonics of the low note that other notes struck now also sound on
        const taken = (h: number) =>
          list.some((o) => {
            if (o === low || o === c) return false;
            const f = lowHz * h;
            for (let k = 1; k <= 4; k++) if (Math.abs(12 * Math.log2((midiHz(lo + o.p) * k) / f)) < 0.5) return true;
            return false;
          });
        // how much each shared harmonic stands out from its neighbours (those not shared, and
        // not where other notes struck now sound). The first shared one says little (a piano's
        // own 2nd harmonic is often as strong as its 1st); the ones above it tell real notes
        // from shadows well (measured on many synthetic pianos: the median of the higher ones).
        const excess = (h: number) => {
          const nb = [h - 1, h + 1].filter((x) => x >= 1 && x <= g.length && x % n !== 0 && !(x === 1 && lowHz < 200) && !taken(x));
          if (!nb.length) return NaN;
          return g[h - 1] / Math.max(mean(nb.map((x) => g[x - 1])), most(g) * 0.02);
        };
        const higher: number[] = [];
        for (let h = 2 * n; h <= g.length; h += n) {
          const e = excess(h);
          if (!Number.isNaN(e)) higher.push(e);
        }
        if (higher.length) {
          higher.sort((x, y) => x - y);
          const need = n === 2 ? 1.2 : n === 3 ? 1.6 : n === 4 ? 1.35 : 1.5;
          if (higher[(higher.length - 1) >> 1] < need) return false;
        } else {
          const e = n <= g.length ? excess(n) : NaN;
          if (!Number.isNaN(e) && e < 2) return false;
        }
      }
      // Is this note only a shadow of the octave above it (struck with it)? Then its odd
      // harmonics, which that note does not have, did not grow.
      const up = list.find((o) => o.p === c.p + 12);
      if (up) {
        const odd: number[] = [];
        const even: number[] = [];
        // (the first ten: above them they are faint and say little; and not those where other
        // notes struck now sound, which would grow anyway)
        const f0 = midiHz(lo + c.p);
        const others = list.filter((o) => o !== c && o !== up);
        c.grew.slice(0, 10).forEach((v, i) => {
          const h = i + 1;
          if (h === 1 && f0 < 200) return;
          if (others.some((o) => [1, 2, 3, 4].some((k) => Math.abs(12 * Math.log2((midiHz(lo + o.p) * k) / (f0 * h))) < 0.5))) return;
          (h % 2 ? odd : even).push(v);
        });
        if (odd.length && even.length) {
          note(c, `shadow test: odd/even ${(mean(odd) / Math.max(1e-12, mean(even))).toFixed(3)}`);
          if (mean(odd) < mean(even) * 0.1) return false;
        }
      }
      return true;
    };
    for (const c of list) if (ok(c)) keep.push(c);
    // Is this note only still ringing (under the pedal, say), its harmonics fed by a higher note
    // struck now? Then it was sounding already, everything it gained lies on that note's
    // harmonics, and its own did not grow. (A low note really struck with a higher one gains at
    // its own harmonics too.)
    for (let j = keep.length - 1; j >= 0; j--) {
      const c = keep[j];
      const higher = keep.filter((o) => o.p > c.p);
      if (!higher.length) continue;
      const sum = (xs: number[]) => xs.slice(0, 8).reduce((a, b) => a + b, 0);
      if (sum(c.grew) > sum(c.level) * 0.75) continue;
      const f0 = midiHz(lo + c.p);
      const top = most(c.grew);
      let own = 0;
      let fed = 0;
      for (let h = 1; h <= Math.min(8, c.grew.length); h++) {
        if (f0 * h < 100) continue;
        const onHigher = higher.some((o) => {
          for (let k = 1; k <= 10; k++) if (Math.abs(12 * Math.log2((midiHz(lo + o.p) * k) / (f0 * h))) < 0.5) return true;
          return false;
        });
        if (onHigher) fed = Math.max(fed, c.grew[h - 1]);
        else own = Math.max(own, c.grew[h - 1]);
      }
      if (fed > 0 && own < top * 0.1) {
        note(c, `only fed by a higher note (own ${own.toFixed(3)} fed ${fed.toFixed(3)})`);
        keep.splice(j, 1);
      }
    }
    kept.push(...keep);
  }
  kept.sort((a, b) => a.t - b.t || a.p - b.p);
  if (opts.debug) Object.assign(opts.debug, { A, V, K, P, lo, frames, onsets, hits, kept, G, binFloor, why, flux, fluxHop, sr, fluxFloor });

  // ---- 6. how long each note lasts ----
  const out: HeardNote[] = [];
  const lastOf = new Map<number, HeardNote>();
  for (const c of kept) {
    const prevNote = lastOf.get(c.p);
    if (prevNote && c.t - prevNote.start < 0.07) continue;
    const peak = c.after;
    let end = frames * HOP_S;
    for (let fr = frameOf(c.t + 0.05); fr < frames; fr++) {
      if (act(c.p, fr) < Math.max(peak * 0.12, G * 0.015)) {
        end = (fr + 0.5) * HOP_S;
        break;
      }
    }
    if (prevNote && prevNote.end > c.t) prevNote.end = c.t;
    const note: HeardNote = {
      midi: lo + c.p,
      start: c.t,
      end: Math.max(c.t + 0.05, end),
      velocity: Math.max(0.2, Math.min(1, 0.25 + 0.6 * Math.sqrt(peak / G))),
    };
    out.push(note);
    lastOf.set(c.p, note);
  }
  progress(1);
  return out;
}
