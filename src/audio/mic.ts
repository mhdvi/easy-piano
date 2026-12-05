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

  Three ideas come from the note finder for recordings (src/music/transcribe.ts):
  - Strikes are found in quarter-tone bands of a short window, each band measured against its
    own background and against its neighbours a moment before ("SuperFlux"): a soft note is a
    strike even while loud notes ring or the room is noisy, and a note knows whether its own
    bands were just struck.
  - The background is the quietest moment of the last half minute (not of the last few
    seconds), so it does not creep up to the music when it never stops.
  - A note is not counted when all it gained lies on the harmonics of a higher note just struck
    and its own harmonics did not grow (a bass ringing under the pedal, or the octave or fifth
    above it played instead).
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
const SHORT = 1024; // the short window for strikes (~21 ms)
const STRIKE_WINDOW = 160; // ms: a strike of a note's own bands this recent backs up its rise

/**
 * The background level of something measured every frame: its quietest stretch of the last half
 * minute. Every 100 ms block is summed up (by its lowest value, or its median), and the lowest
 * block wins. Looking back that far, it does not creep up to the music when it never stops.
 */
class QuietLevel {
  private cur: number[] = [];
  private blockStart = -1;
  private blocks: number[] = [];
  value = 0;
  private by: 'min' | 'median';
  constructor(by: 'min' | 'median') {
    this.by = by;
  }
  add(v: number, now: number) {
    if (this.blockStart < 0) this.blockStart = now;
    this.cur.push(v);
    if (now - this.blockStart >= 100) {
      this.cur.sort((a, b) => a - b);
      this.blocks.push(this.by === 'min' ? this.cur[0] : this.cur[this.cur.length >> 1]);
      if (this.blocks.length > 300) this.blocks.shift();
      this.cur = [];
      this.blockStart = now;
      this.value = Math.min(...this.blocks);
    } else if (!this.blocks.length) this.value = Math.min(...this.cur);
  }
}

/** A small radix-2 FFT for the short window. */
function fftInPlace(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr0 = Math.cos(ang);
    const wi0 = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
        const t = wr * wr0 - wi * wi0;
        wi = wr * wi0 + wi * wr0;
        wr = t;
      }
    }
  }
}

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
  private quiet = new QuietLevel('min');
  private prevRms = 0;
  // strikes, band by band
  private sre = new Float64Array(SHORT);
  private sim = new Float64Array(SHORT);
  private shortWin = Float64Array.from({ length: SHORT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SHORT));
  private bandLo = new Int32Array(0);
  private bandHi = new Int32Array(0);
  private bandHz = new Float64Array(0);
  private bandQuiet: QuietLevel[] = [];
  private bandLevel: Float32Array[] = [];
  private bandRise: Float32Array[] = [];
  private fluxQuiet = new QuietLevel('median');
  private flux = new Float32Array(HISTORY);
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
    // quarter-tone bands (each at least one bin of the short window), from 60 Hz up
    const shortHz = ctx.sampleRate / SHORT;
    const lo: number[] = [];
    const hi: number[] = [];
    for (let f = 60; f < MAX_HZ; f *= Math.pow(2, 1 / 24)) {
      const a = Math.max(1, Math.round(f / shortHz));
      const b = Math.max(a, Math.round((f * Math.pow(2, 1 / 24)) / shortHz) - 1);
      if (lo.length && a <= hi[hi.length - 1]) continue;
      lo.push(a);
      hi.push(b);
    }
    this.bandLo = Int32Array.from(lo);
    this.bandHi = Int32Array.from(hi);
    this.bandHz = Float64Array.from(lo, (a, i) => ((a + hi[i] + 1) / 2) * shortHz);
    this.bandQuiet = lo.map(() => new QuietLevel('median'));
    this.bandLevel = Array.from({ length: HISTORY }, () => new Float32Array(lo.length));
    this.bandRise = Array.from({ length: HISTORY }, () => new Float32Array(lo.length));
    this.quiet = new QuietLevel('min');
    this.fluxQuiet = new QuietLevel('median');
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
    // Background noise: the quiet moments of the last half minute. It must never creep up
    // toward the music itself, or notes stop being heard during long playing.
    this.quiet.add(rms, now);
    this.floor = Math.max(0.0003, this.quiet.value || rms);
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
    this.strikes(now);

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
        const side = Math.max(this.score(m - 1, 0), this.score(m + 1, 0));
        // our own speaker just played the octave below: its harmonics land on this note
        const ours = this.recentlyOurs(m - 12) ? 1.6 : 1;
        // a strike (of the note's own bands, or a clear jump in loudness) backs up a smaller
        // rise, e.g. a soft repeat, or a soft note among loud ones
        const rose =
          s > before * (RISE - this.sensitivity * 0.4) * ours + 1e-6 ||
          (s > before * (1.3 - this.sensitivity * 0.4) * ours + 1e-6 && (onset || this.struck(m, from, now)));
        // (the harmonic checks last: they take the most work)
        if (rose && s > side * STAND_OUT && !this.explainedByLowerNote(m, from, now) && !this.fedByHigherNote(m, from, now)) {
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
    // (the harmonics where other notes awaited with it, and just struck, sound say nothing: in
    // a chord they grow anyway)
    const others = this.expect.filter((o) => o !== m && this.struck(o, from, now));
    for (const [d, ratio] of [
      [12, 2],
      [19, 3],
      [24, 4],
    ]) {
      const sub = m - d;
      if (this.expect.includes(sub)) continue; // both expected: let both count
      // the lower note must really have been struck: its own bands (not those it shares with
      // this note) rose. (Since a little before `from`: the long spectrum still holds a strike
      // that long after it.)
      if (!this.struck(sub, from - 200, now, ratio, Infinity)) continue;
      const odd = this.score(sub, 0, ratio, true, others);
      if (odd < mine * 0.5) continue;
      let before = Infinity;
      for (let k = 1; k < HISTORY; k++) {
        const t = this.times[(this.head - k + HISTORY) % HISTORY];
        if (t > now - SETTLE) continue;
        if (t < from) break;
        before = Math.min(before, this.score(sub, k, ratio, true, others));
      }
      if (before === Infinity || odd <= before * 1.6) continue;
      // The lower note was struck. Was this one played as well? Then the harmonics they share
      // grew clearly more than the lower note's harmonics either side of them (measured on many
      // synthetic pianos for the recording note finder: the middle of the first three).
      const fs = midiToFreq(sub);
      const at = (h: number) => fs * h * Math.sqrt(1 + 0.0004 * h * h);
      const excess: number[] = [];
      for (let k = 1; k <= 3; k++) {
        const h = k * ratio;
        if (at(h + 1) > MAX_HZ) break;
        if (at(h - 1) * 0.0595 < 2.2 * this.binHz) continue;
        const side = (this.gainAt(at(h - 1), from, now) + this.gainAt(at(h + 1), from, now)) / 2;
        excess.push(this.gainAt(at(h), from, now) / Math.max(side, 1e-9));
      }
      excess.sort((a, b) => a - b);
      if (excess.length && excess[(excess.length - 1) >> 1] >= 1.5) continue;
      return true;
    }
    return false;
  }

  /**
   * The short window, band by band: each band's level against its own background (log), and
   * how much it rose above itself and its neighbours about 40 ms before.
   */
  private strikes(now: number) {
    const NB = this.bandLo.length;
    const n = this.time.length;
    for (let i = 0; i < SHORT; i++) {
      this.sre[i] = this.time[n - SHORT + i] * this.shortWin[i];
      this.sim[i] = 0;
    }
    fftInPlace(this.sre, this.sim);
    const level = this.bandLevel[this.head];
    for (let b = 0; b < NB; b++) {
      let m = 0;
      for (let i = this.bandLo[b]; i <= this.bandHi[b]; i++) m = Math.max(m, this.sre[i] * this.sre[i] + this.sim[i] * this.sim[i]);
      const mag = Math.sqrt(m);
      const q = this.bandQuiet[b];
      q.add(mag, now);
      level[b] = Math.log1p(mag / (2 * (q.value + 1e-7)));
    }
    // the frame closest to 40 ms before (at any screen rate)
    let ref = -1;
    let best = Infinity;
    for (let k = 1; k < HISTORY; k++) {
      const i = (this.head - k + HISTORY) % HISTORY;
      const d = Math.abs(now - this.times[i] - 40);
      if (d < best) {
        best = d;
        ref = i;
      }
      if (now - this.times[i] > 80) break;
    }
    const rise = this.bandRise[this.head];
    let flux = 0;
    for (let b = 0; b < NB; b++) {
      if (ref < 0 || best > 30) {
        rise[b] = 0;
        continue;
      }
      const r = this.bandLevel[ref];
      const before = Math.max(r[b], b > 0 ? r[b - 1] : 0, b < NB - 1 ? r[b + 1] : 0);
      rise[b] = Math.max(0, level[b] - before);
      flux += rise[b];
    }
    this.flux[this.head] = flux;
    this.fluxQuiet.add(flux, now);
  }

  /**
   * Were the note's own bands just struck (since `from`, within the last `within` ms)? A strike
   * of the whole sound (well above its background), in which most bands of the note's first
   * harmonics (but every `skipEvery`-th) rose clearly.
   */
  private struck(midi: number, from: number, now: number, skipEvery = 0, within = STRIKE_WINDOW): boolean {
    const f0 = midiToFreq(midi);
    const bands: number[] = [];
    const shortHz = this.ctx ? this.ctx.sampleRate / SHORT : 47;
    for (let h = 1; h <= 12 && bands.length < 4; h++) {
      if (skipEvery && h % skipEvery === 0) continue; // (harmonics shared with the note above)
      const f = f0 * h * Math.sqrt(1 + 0.0004 * h * h);
      // (only where the short window tells this key from the next: its bands are wide below)
      if (f * 0.0595 < shortHz * 0.85) continue;
      if (f > MAX_HZ) break;
      let b = 0;
      while (b < this.bandHz.length - 1 && Math.abs(this.bandHz[b + 1] - f) < Math.abs(this.bandHz[b] - f)) b++;
      if (!bands.includes(b)) bands.push(b);
    }
    if (!bands.length) return false;
    const need = Math.max(3, this.fluxQuiet.value * 4.5);
    for (let k = 0; k < HISTORY; k++) {
      const i = (this.head - k + HISTORY) % HISTORY;
      const t = this.times[i];
      if (t < from || now - t > within) break;
      if (this.flux[i] < need) continue;
      const r = this.bandRise[i];
      // (most of them: one may already hold another note's sound, and not rise)
      let up = 0;
      for (const b of bands) if (r[b] > 0.4) up++;
      if (up >= Math.ceil(bands.length * 0.75)) return true;
    }
    return false;
  }

  /**
   * Is the rise at `midi` only a higher note just struck, feeding some of its harmonics (that
   * note is its 2nd to 6th harmonic: an octave, an octave and a fifth, two octaves…)? Then
   * everything `midi` gained lies on that note's harmonics, and its own harmonics did not grow:
   * it was not played (it may be ringing under the pedal, or not sounding at all).
   */
  private fedByHigherNote(midi: number, from: number, now: number): boolean {
    const f0 = midiToFreq(midi);
    const gain: number[] = [];
    let top = 0;
    for (let h = 1; h <= 8; h++) {
      const f = f0 * h * Math.sqrt(1 + 0.0004 * h * h);
      if (f > MAX_HZ) break;
      // (harmonics too low for a microphone, or too close to the next key's to tell apart)
      if (f < 100 || f * 0.0595 < 2.2 * this.binHz) {
        gain.push(NaN);
        continue;
      }
      const g = this.gainAt(f, from, now);
      gain.push(g);
      top = Math.max(top, g);
    }
    if (top <= 0) return false;
    for (let hn = 2; hn <= 6; hn++) {
      if (gain.length < hn || !(gain[hn - 1] >= top * 0.5)) continue; // the higher note's own sound must be a big part
      let own = 0;
      let counted = 0;
      gain.forEach((g, i) => {
        if (Number.isNaN(g) || (i + 1) % hn === 0) return;
        own = Math.max(own, g);
        counted++;
      });
      if (counted && own < top * 0.12) return true;
    }
    return false;
  }

  /** How much the sound at frequency f grew: now, against its quietest since `from`. */
  private gainAt(f: number, from: number, now: number): number {
    let before = Infinity;
    for (let k = 1; k < HISTORY; k++) {
      const t = this.times[(this.head - k + HISTORY) % HISTORY];
      if (t > now - SETTLE) continue;
      if (t < from) break;
      before = Math.min(before, this.peak(f, k));
    }
    return before === Infinity ? 0 : Math.max(0, this.peak(f, 0) - before);
  }

  /** The strongest bin within a third of a semitone of frequency f, `ago` frames back. */
  private peak(f: number, ago: number): number {
    const spec = this.spectra[(this.head - ago + HISTORY) % HISTORY];
    const semitone = f * 0.0595;
    const lo = Math.max(1, Math.floor((f - semitone * 0.4) / this.binHz));
    const hi = Math.min(this.bins - 1, Math.ceil((f + semitone * 0.4) / this.binHz));
    let p = 0;
    for (let b = lo; b <= hi; b++) if (spec[b] > p) p = spec[b];
    return p;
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
  private score(midi: number, ago: number, skipEvery = 0, second = false, avoid: number[] = []): number {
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
      // (where another note just struck sounds; its sound spreads about a semitone in this spectrum)
      if (avoid.some((o) => [1, 2, 3, 4].some((k) => Math.abs(12 * Math.log2((midiToFreq(o) * k) / f)) < 1))) continue;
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
