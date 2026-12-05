import { midiToFreq } from '../music/theory.ts';

/*
  Sampled grand piano (Salamander Grand Piano by Alexander Holm, CC-BY 3.0),
  one sample every three semitones, re-pitched for the notes in between.
  Falls back to a soft synthesized piano for any note whose sample is missing.
*/

const SAMPLE_NOTES = ['C', 'Ds', 'Fs', 'A'];
const PC: Record<string, number> = { C: 0, Ds: 3, Fs: 6, A: 9 };

interface Voice {
  src: AudioScheduledSourceNode;
  gain: GainNode;
  midi: number;
}

class Piano {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private dry!: GainNode;
  private wet!: GainNode;
  private buffers = new Map<number, AudioBuffer>();
  private voices = new Map<number, Voice[]>();
  private loading: Promise<void> | null = null;
  progress = 0;
  private volume = 0.8;
  /** midi -> context time it was last started, used to ignore our own sound on the mic */
  lastStarted = new Map<number, number>();

  /** Must be called from a user gesture the first time (browser autoplay rules). */
  ensure(): AudioContext {
    if (!this.ctx) {
      const ctx = new AudioContext({ latencyHint: 'interactive' });
      this.ctx = ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.knee.value = 12;
      comp.ratio.value = 3;
      comp.attack.value = 0.004;
      comp.release.value = 0.2;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.dry = ctx.createGain();
      this.wet = ctx.createGain();
      this.wet.gain.value = 0.22;
      const verb = ctx.createConvolver();
      verb.buffer = this.makeImpulse(ctx, 2.4);
      this.dry.connect(this.master);
      this.wet.connect(verb).connect(this.master);
      this.master.connect(comp).connect(ctx.destination);
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    return this.ctx;
  }

  setVolume(v: number) {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  private makeImpulse(ctx: AudioContext, seconds: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = ctx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        // early reflections + smooth exponential tail
        const early = i < rate * 0.08 && Math.random() < 0.004 ? (Math.random() * 2 - 1) * 0.7 : 0;
        d[i] = early + (Math.random() * 2 - 1) * Math.pow(1 - t, 3.2) * 0.35;
      }
    }
    return buf;
  }

  load(onProgress?: (p: number) => void): Promise<void> {
    if (this.loading) return this.loading;
    const ctx = this.ensure();
    const jobs: { midi: number; url: string }[] = [];
    for (let oct = 1; oct <= 7; oct++) {
      for (const n of SAMPLE_NOTES) jobs.push({ midi: (oct + 1) * 12 + PC[n], url: `samples/${n}${oct}.mp3` });
    }
    jobs.push({ midi: 108, url: 'samples/C8.mp3' });
    let done = 0;
    this.loading = Promise.all(
      jobs.map(async (j) => {
        try {
          const res = await fetch(j.url);
          if (!res.ok) throw new Error(String(res.status));
          const buf = await ctx.decodeAudioData(await res.arrayBuffer());
          this.buffers.set(j.midi, buf);
        } catch {
          /* synth fallback covers it */
        } finally {
          done++;
          this.progress = done / jobs.length;
          onProgress?.(this.progress);
        }
      }),
    ).then(() => undefined);
    return this.loading;
  }

  private nearest(midi: number): [number, AudioBuffer] | null {
    let best: [number, AudioBuffer] | null = null;
    let bestD = Infinity;
    for (const [m, b] of this.buffers) {
      const d = Math.abs(m - midi);
      if (d < bestD) {
        bestD = d;
        best = [m, b];
      }
    }
    return bestD <= 4 ? best : null;
  }

  noteOn(midi: number, velocity = 0.75, gainScale = 1) {
    const ctx = this.ensure();
    const t = ctx.currentTime;
    this.noteOff(midi, 0.03);
    const gain = ctx.createGain();
    const v = Math.max(0.05, Math.min(1, velocity)) * gainScale;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = Math.min(ctx.sampleRate / 2 - 200, 1800 + v * 9000);
    gain.connect(lp);
    lp.connect(this.dry);
    lp.connect(this.wet);

    let src: AudioScheduledSourceNode;
    const sample = this.nearest(midi);
    if (sample) {
      const s = ctx.createBufferSource();
      s.buffer = sample[1];
      s.playbackRate.value = Math.pow(2, (midi - sample[0]) / 12);
      gain.gain.setValueAtTime(v * v * 0.9 + 0.08, t);
      s.connect(gain);
      src = s;
    } else {
      src = this.synthVoice(ctx, midi, gain, t, v);
    }
    src.start(t);
    if (!sample) src.stop(t + 3.6);
    const voice = { src, gain, midi };
    const list = this.voices.get(midi) ?? [];
    list.push(voice);
    this.voices.set(midi, list);
    this.lastStarted.set(midi, t);
    src.onended = () => {
      const l = this.voices.get(midi);
      if (!l) return;
      const i = l.indexOf(voice);
      if (i >= 0) l.splice(i, 1);
      gain.disconnect();
    };
  }

  private synthVoice(ctx: AudioContext, midi: number, out: GainNode, t: number, v: number): AudioScheduledSourceNode {
    const f = midiToFreq(midi);
    const osc = ctx.createOscillator();
    const real = new Float32Array([0, 1, 0.45, 0.25, 0.12, 0.08, 0.04]);
    const imag = new Float32Array(real.length);
    osc.setPeriodicWave(ctx.createPeriodicWave(real, imag));
    osc.frequency.value = f;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, t);
    env.gain.linearRampToValueAtTime(v * 0.5, t + 0.005);
    env.gain.exponentialRampToValueAtTime(v * 0.2, t + 0.4);
    env.gain.exponentialRampToValueAtTime(0.0001, t + 3.5);
    osc.connect(env).connect(out);
    return osc;
  }

  noteOff(midi: number, release = 0.35) {
    const list = this.voices.get(midi);
    if (!list || !this.ctx) return;
    const t = this.ctx.currentTime;
    for (const v of list) {
      v.gain.gain.cancelScheduledValues(t);
      v.gain.gain.setTargetAtTime(0, t, release / 3);
      try {
        v.src.stop(t + release * 2.5);
      } catch {
        /* already stopped */
      }
    }
    this.voices.set(midi, []);
  }

  allOff() {
    for (const m of this.voices.keys()) this.noteOff(m, 0.15);
  }

  /** A metronome click, now or at a given audio-clock time. */
  click(accent: boolean, at?: number) {
    const ctx = this.ensure();
    const t = Math.max(ctx.currentTime, at ?? 0);
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(accent ? 0.25 : 0.14, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
    osc.connect(g).connect(this.master);
    osc.start(t);
    osc.stop(t + 0.08);
  }

  /** A soft two-note chime for successes. */
  chime() {
    const ctx = this.ensure();
    const t = ctx.currentTime;
    [1568, 2093].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'sine';
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t + i * 0.09);
      g.gain.linearRampToValueAtTime(0.08, t + i * 0.09 + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.8);
      o.connect(g).connect(this.wet);
      o.connect(g).connect(this.master);
      o.start(t + i * 0.09);
      o.stop(t + i * 0.09 + 0.9);
    });
  }
}

export const piano = new Piano();
