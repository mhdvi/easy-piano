import { freqToMidi } from '../music/theory.ts';
import { piano } from './piano.ts';

/*
  Listens to a real piano through the microphone and reports which key was struck.
  Pitch is found with the YIN method on a ~40 ms window; a new note is reported
  when the sound gets suddenly louder (a key strike) or the pitch changes.
*/

export interface MicReading {
  level: number; // 0..1 loudness for the meter
  midi: number | null; // currently heard note
  clarity: number;
}

type NoteCb = (midi: number) => void;

export class MicListener {
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private analyser: AnalyserNode | null = null;
  private buf = new Float32Array(4096);
  private down = new Float32Array(2048);
  private yin = new Float32Array(1024);
  private floor = 0.002;
  private prevRms = 0;
  private armed = true;
  private candidate: number | null = null;
  private candidateFrames = 0;
  private current: number | null = null;
  private lastEmit = 0;
  sensitivity = 0.6; // 0..1
  reading: MicReading = { level: 0, midi: null, clarity: 0 };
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
    const src = ctx.createMediaStreamSource(this.stream);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 4096;
    this.analyser.smoothingTimeConstant = 0;
    src.connect(this.analyser);
    this.active = true;
  }

  stop() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
    this.active = false;
    this.reading = { level: 0, midi: null, clarity: 0 };
  }

  /** Call once per animation frame. */
  update() {
    if (!this.analyser || !this.ctx) return;
    this.analyser.getFloatTimeDomainData(this.buf);
    const n = this.buf.length;
    // loudness of the newest part of the window
    let sum = 0;
    for (let i = n - 1024; i < n; i++) sum += this.buf[i] * this.buf[i];
    const rms = Math.sqrt(sum / 1024);
    this.floor = rms < this.floor * 2 ? this.floor * 0.97 + rms * 0.03 : this.floor * 0.999 + rms * 0.001;
    this.floor = Math.max(this.floor, 0.0005);
    const gate = Math.max(this.floor * 2.5, 0.004 + (1 - this.sensitivity) * 0.03);
    const level = Math.min(1, rms * 8);

    const onset = rms > gate && rms > this.prevRms * 1.6 && rms - this.prevRms > gate * 0.4;
    if (rms < gate * 0.6) this.armed = true;
    this.prevRms = this.prevRms * 0.5 + rms * 0.5;

    if (rms < gate) {
      if (this.current !== null) this.onNoteOff?.(this.current);
      this.current = null;
      this.candidate = null;
      this.reading = { level, midi: null, clarity: 0 };
      return;
    }

    // downsample by 2 (simple low-pass) for speed
    const sr = this.ctx.sampleRate / 2;
    for (let i = 0; i < 2048; i++) this.down[i] = (this.buf[2 * i] + this.buf[2 * i + 1]) * 0.5;
    const { freq, clarity } = this.detect(this.down, sr);
    if (!freq) {
      this.reading = { level, midi: null, clarity: 0 };
      return;
    }
    const midi = Math.round(freqToMidi(freq));
    this.reading = { level, midi, clarity };

    if (midi === this.candidate) this.candidateFrames++;
    else {
      this.candidate = midi;
      this.candidateFrames = 1;
    }
    const now = performance.now();
    const stable = this.candidateFrames >= 2;
    const isNew = midi !== this.current || (onset && this.armed) || (onset && now - this.lastEmit > 180);
    if (stable && isNew && midi >= 21 && midi <= 108) {
      // ignore what our own speakers just played
      const t = piano.lastStarted.get(midi);
      if (t !== undefined && this.ctx.currentTime - t < 0.35) return;
      if (this.current !== null && this.current !== midi) this.onNoteOff?.(this.current);
      this.current = midi;
      this.armed = false;
      this.lastEmit = now;
      this.onNote?.(midi);
    }
  }

  private detect(x: Float32Array, sr: number): { freq: number; clarity: number } {
    const W = 1024;
    const maxTau = 1000; // down to ~24 Hz at 24 kHz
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
    const threshold = 0.12;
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
