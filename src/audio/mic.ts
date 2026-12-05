import { freqToMidi, midiToFreq } from '../music/theory.ts';
import { piano } from './piano.ts';

/*
  Listens to a real piano through the microphone and reports which keys were struck.

  Two listeners work together:
  1. Targeted (the main one). The app tells us which notes it is waiting for (`expect`).
     For each of them we look in the sound spectrum at the note's harmonics and report
     the note when they suddenly get louder (a key strike) and clearly stand out from
     the keys next to it. This hears chords, both hands at once, repeated notes, and
     low notes whose fundamental a phone microphone barely picks up.
  2. General (YIN pitch detection). Only used to notice a clearly different note, so a
     wrong key can be shown, and for the level meter in settings.
*/

export interface MicReading {
  level: number; // 0..1 loudness for the meter
  midi: number | null; // currently heard note
  clarity: number;
}

type NoteCb = (midi: number) => void;

const FFT = 8192;
const MAX_HZ = 5000;
const HISTORY = 64; // spectra kept, with their times (enough for ~0.5 s even on 120 Hz screens)
const LOOK_BACK = 450; // ms: a note struck up to this long ago still counts once the app expects it
const SETTLE = 90; // ms: the newest spectra still contain the strike itself
const RISE = 1.9; // the note's harmonics must at least nearly double…
const STAND_OUT = 1.45; // …and be clearly stronger than the keys a semitone either side

export class MicListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private time = new Float32Array(FFT);
  private down = new Float32Array(2048);
  private yin = new Float32Array(1024);
  private db = new Float32Array(FFT / 2);
  private spectra: Float32Array[] = [];
  private times = new Float64Array(HISTORY);
  private rmsHist = new Float32Array(HISTORY);
  private head = 0;
  private lastResume = 0;
  private sink: GainNode | null = null;
  private frames = 0;
  private bins = 0;
  private binHz = 1;
  private floor = 0.002;
  private blocks = new Float32Array(30).fill(Infinity);
  private blockIdx = 0;
  private blockId = -1;
  private prevRms = 0;
  private armed = true;
  private candidate: number | null = null;
  private candidateFrames = 0;
  private current: number | null = null;
  private lastEmit = 0;
  private lastHit = new Map<number, number>();
  sensitivity = 0.6; // 0..1
  /** Notes the app is waiting for right now (set every frame by the player). */
  expect: number[] = [];
  reading: MicReading = { level: 0, midi: null, clarity: 0 };
  /** The last note the microphone counted, for the on-screen indicator. */
  lastHeard: { midi: number; at: number } | null = null;
  onNote: NoteCb | null = null;
  onNoteOff: NoteCb | null = null;
  active = false;

  async start(): Promise<void> {
    if (this.active) return;
    const ctx = piano.ensure();
    this.ctx = ctx;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    const src = ctx.createMediaStreamSource(this.stream);
    const analyser = ctx.createAnalyser();
    src.connect(analyser);
    // Safari (and some Android browsers) only process audio that leads to the speakers:
    // route it there through a silent gain so the analyser really receives the sound.
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    analyser.connect(this.sink);
    this.sink.connect(ctx.destination);
    this.attach(analyser, ctx);
  }

  /** Start listening to an analyser (also used by the tests with a stand-in). */
  attach(analyser: AnalyserNode, ctx: AudioContext) {
    this.ctx = ctx;
    this.analyser = analyser;
    analyser.fftSize = FFT;
    analyser.smoothingTimeConstant = 0;
    analyser.minDecibels = -120;
    analyser.maxDecibels = 0;
    this.binHz = ctx.sampleRate / FFT;
    this.bins = Math.min(FFT / 2, Math.ceil(MAX_HZ / this.binHz) + 2);
    this.spectra = Array.from({ length: HISTORY }, () => new Float32Array(this.bins));
    this.times.fill(-1e9);
    this.frames = 0;
    this.active = true;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.sink?.disconnect();
    this.sink = null;
    this.analyser = null;
    this.active = false;
    this.reading = { level: 0, midi: null, clarity: 0 };
  }

  /** Call once per animation frame. */
  update() {
    if (!this.analyser || !this.ctx) return;
    const now = performance.now();
    // phones suspend audio (a call, another app, the screen turning off): wake it up again
    if (this.ctx.state !== 'running' && now - this.lastResume > 1000) {
      this.lastResume = now;
      void this.ctx.resume?.().catch(() => undefined);
    }

    // ---- loudness (newest ~20 ms) ----
    this.analyser.getFloatTimeDomainData(this.time);
    const n = this.time.length;
    let sum = 0;
    for (let i = n - 1024; i < n; i++) sum += this.time[i] * this.time[i];
    const rms = Math.sqrt(sum / 1024);
    // Background noise = the quietest moment of the last ~3 s (in 100 ms blocks). It must
    // never creep up toward the music itself, or notes stop being heard during long playing.
    const block = Math.floor(now / 100);
    if (block !== this.blockId) {
      this.blockId = block;
      this.blockIdx = (this.blockIdx + 1) % this.blocks.length;
      this.blocks[this.blockIdx] = rms;
    } else this.blocks[this.blockIdx] = Math.min(this.blocks[this.blockIdx], rms);
    let quiet = Infinity;
    for (const b of this.blocks) quiet = Math.min(quiet, b);
    this.floor = Math.max(0.0003, Number.isFinite(quiet) ? quiet : rms);
    // quiet rooms and phone microphones give small levels: keep the gate low
    const gate = Math.max(this.floor * 2, 0.0008 + (1 - this.sensitivity) * 0.006);
    const level = Math.min(1, rms * 10);
    // a strike: louder than ~25-70 ms ago (measured in time, so any screen rate works)
    let prev = Infinity;
    for (let k = 1; k < HISTORY; k++) {
      const i = (this.head - k + HISTORY) % HISTORY;
      const age = now - this.times[i];
      if (age < 25) continue;
      if (age > 70) break;
      prev = Math.min(prev, this.rmsHist[i]);
    }
    if (prev === Infinity) prev = this.prevRms;
    const onset = rms > gate && rms > prev * 1.5 && rms - prev > gate * 0.3;
    if (rms < gate * 0.6) this.armed = true;
    this.prevRms = rms;

    // ---- spectrum history ----
    this.analyser.getFloatFrequencyData(this.db);
    this.head = (this.head + 1) % HISTORY;
    this.times[this.head] = now;
    this.rmsHist[this.head] = rms;
    const spec = this.spectra[this.head];
    for (let i = 0; i < this.bins; i++) spec[i] = Math.pow(10, this.db[i] / 20); // magnitude
    this.frames++;

    // ---- 1. targeted: the notes we are waiting for ----
    let heard: number | null = null;
    if (rms > gate * 0.7 && this.frames > 4) {
      for (const m of this.expect) {
        if (this.recentlyOurs(m)) continue;
        const last = this.lastHit.get(m) ?? -1e9;
        if (now - last < 200) continue;
        // quietest moment of this note in the recent past, but only since we last counted it,
        // so one strike is never counted twice while a fresh strike of the same key is
        const from = Math.max(now - LOOK_BACK, last + 50);
        let before = Infinity;
        for (let k = 1; k < HISTORY; k++) {
          const t = this.times[(this.head - k + HISTORY) % HISTORY];
          if (t > now - SETTLE) continue;
          if (t < from) break;
          before = Math.min(before, this.score(m, k));
        }
        if (before === Infinity) continue;
        const s = this.score(m, 0);
        if (this.explainedByLowerNote(m, from, now)) continue;
        const side = Math.max(this.score(m - 1, 0), this.score(m + 1, 0));
        // a clear jump in loudness (a key strike) backs up a smaller rise, e.g. a soft repeat
        let rise = (onset ? 1.3 : RISE) - this.sensitivity * 0.4;
        // our own speaker just played the octave below: its harmonics land on this note
        if (this.recentlyOurs(m - 12)) rise *= 1.6;
        if (s > before * rise + 1e-6 && s > side * STAND_OUT) {
          this.lastHit.set(m, now);
          this.lastEmit = now;
          this.lastHeard = { midi: m, at: now };
          this.armed = false;
          heard = m;
          if (this.current !== null && this.current !== m) this.onNoteOff?.(this.current);
          this.current = m;
          this.onNote?.(m);
          break; // one per frame: the app updates what it expects (a chord may count as one)
        }
      }
    }

    if (rms < gate) {
      if (this.current !== null) this.onNoteOff?.(this.current);
      this.current = null;
      this.candidate = null;
      this.reading = { level, midi: null, clarity: 0 };
      return;
    }

    // ---- 2. general pitch (every other frame is plenty) ----
    if (this.frames % 2 && heard === null) {
      this.reading = { ...this.reading, level };
      return;
    }
    const sr = this.ctx.sampleRate / 2;
    const off = n - 4096;
    for (let i = 0; i < 2048; i++) this.down[i] = (this.time[off + 2 * i] + this.time[off + 2 * i + 1]) * 0.5;
    const { freq, clarity } = this.detect(this.down, sr);
    if (!freq) {
      this.reading = { level, midi: heard, clarity: heard !== null ? 1 : 0 };
      return;
    }
    const midi = Math.round(freqToMidi(freq));
    this.reading = { level, midi: heard ?? midi, clarity };
    if (heard !== null) return;

    if (midi === this.candidate) this.candidateFrames++;
    else {
      this.candidate = midi;
      this.candidateFrames = 1;
    }
    // Report a different note only when it is unmistakable, so a beginner is never told
    // "wrong" because of an echo, a harmonic, or a note still ringing.
    const stable = this.candidateFrames >= 2 && clarity > 0.88;
    const isNew = midi !== this.current || (onset && this.armed);
    const expected = this.expect.some((m) => m === midi || Math.abs(m - midi) % 12 === 0 || Math.abs(m - midi) === 19);
    if (stable && isNew && !expected && onset && now - this.lastEmit > 250 && midi >= 21 && midi <= 108) {
      if (this.recentlyOurs(midi)) return;
      if (this.score(midi, 0) < Math.max(this.score(midi - 1, 0), this.score(midi + 1, 0)) * 2) return;
      if (this.current !== null && this.current !== midi) this.onNoteOff?.(this.current);
      this.current = midi;
      this.armed = false;
      this.lastEmit = now;
      this.lastHeard = { midi, at: now };
      this.onNote?.(midi);
    }
  }

  /**
   * Is the rise at `m` just the overtones of a lower note struck at the same time (an octave,
   * an octave and a fifth, or two octaves below)? Then that lower note also rises at the
   * harmonics it does not share with `m`.
   */
  private explainedByLowerNote(m: number, from: number, now: number): boolean {
    const mine = this.score(m, 0, 0, true);
    for (const [d, ratio] of [
      [12, 2],
      [19, 3],
      [24, 4],
    ]) {
      const sub = m - d;
      if (this.expect.includes(sub)) continue; // both expected: let both count
      const odd = this.score(sub, 0, ratio, true);
      if (odd < mine * 0.5) continue;
      let before = Infinity;
      for (let k = 1; k < HISTORY; k++) {
        const t = this.times[(this.head - k + HISTORY) % HISTORY];
        if (t > now - SETTLE) continue;
        if (t < from) break;
        before = Math.min(before, this.score(sub, k, ratio, true));
      }
      if (before !== Infinity && odd > before * 1.6) return true;
    }
    return false;
  }

  /** Did our own speakers just play this note (the other hand, a demo)? */
  private recentlyOurs(midi: number): boolean {
    const t = piano.lastStarted.get(midi);
    return t !== undefined && this.ctx !== null && this.ctx.currentTime - t >= 0 && this.ctx.currentTime - t < 0.4;
  }

  /**
   * How strongly note `midi` sounds in the spectrum `ago` frames back: a weighted sum of its
   * harmonics. Only harmonics far enough from the neighbouring keys' to tell apart are used,
   * which also skips the weak low fundamentals phone microphones cannot hear.
   */
  private score(midi: number, ago: number, skipEvery = 0, second = false): number {
    const spec = this.spectra[(this.head - ago + HISTORY) % HISTORY];
    const f0 = midiToFreq(midi);
    let s = 0;
    let used = 0;
    let top1 = 0;
    let top2 = 0;
    for (let h = 1; h <= 10; h++) {
      if (skipEvery && h % skipEvery === 0) continue; // harmonics shared with the note above
      const f = f0 * h * Math.sqrt(1 + 0.0004 * h * h); // piano strings run slightly sharp
      if (f > MAX_HZ) break;
      const semitone = f * 0.0595;
      if (semitone < 2.2 * this.binHz) continue; // cannot be told apart from the next key
      const lo = Math.max(1, Math.floor((f - semitone * 0.4) / this.binHz));
      const hi = Math.min(this.bins - 1, Math.ceil((f + semitone * 0.4) / this.binHz));
      let peak = 0;
      for (let b = lo; b <= hi; b++) if (spec[b] > peak) peak = spec[b];
      const w = h === 1 ? 1 : h <= 3 ? 0.85 : 0.6;
      s += peak * w;
      if (second) {
        // only real if at least two of its harmonics are there: keep the second strongest
        if (peak * w > top1) {
          top2 = top1;
          top1 = peak * w;
        } else if (peak * w > top2) top2 = peak * w;
      }
      if (++used >= 6) break;
    }
    if (second) return top2;
    return used ? s / used : 0;
  }

  private detect(x: Float32Array, sr: number): { freq: number; clarity: number } {
    const W = 1024;
    const maxTau = Math.min(1000, Math.floor(sr / 50)); // down to ~50 Hz
    const minTau = Math.floor(sr / 2100);
    const d = this.yin;
    const start = x.length - W - maxTau;
    for (let tau = 1; tau < maxTau && tau < d.length; tau++) {
      let s = 0;
      for (let i = 0; i < W; i++) {
        const diff = x[start + i] - x[start + i + tau];
        s += diff * diff;
      }
      d[tau] = s;
    }
    d[0] = 1;
    let running = 0;
    for (let tau = 1; tau < maxTau && tau < d.length; tau++) {
      running += d[tau];
      d[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }
    const threshold = 0.15;
    let tau = -1;
    for (let t = Math.max(2, minTau); t < maxTau - 1 && t < d.length - 1; t++) {
      if (d[t] < threshold) {
        while (t + 1 < maxTau && d[t + 1] < d[t]) t++;
        tau = t;
        break;
      }
    }
    if (tau < 0) return { freq: 0, clarity: 0 };
    const a = d[tau - 1];
    const b = d[tau];
    const c = d[tau + 1];
    const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
    const better = tau + (Number.isFinite(shift) ? Math.max(-1, Math.min(1, shift)) : 0);
    return { freq: sr / better, clarity: 1 - b };
  }
}

export const mic = new MicListener();
