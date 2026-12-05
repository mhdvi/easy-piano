import type { TimedNote } from '../music/midiWrite.ts';
import { piano } from './piano.ts';

/*
  Recording a song.
  - MicRecorder keeps the microphone's sound exactly as it comes (no echo cancelling, noise
    suppression or automatic level, which change a piano's sound), and knows when its first
    sample was heard on the audio clock, so the metronome's beats can be found in it.
  - NoteRecorder keeps the keys played on a MIDI or computer keyboard, timed on the same clock.
  - Metronome counts in and keeps the beat, scheduled on the audio clock (exact, whatever the
    screen is doing); it can click aloud or only show the beat.
*/

/** The longest recording kept (minutes of sound take memory, and finding the notes takes time). */
export const MAX_SECONDS = 5 * 60;

// the capture runs on the audio thread: it collects samples and hands them over in blocks
const WORKLET = `
class EasyPianoCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(4096);
    this.n = 0;
    this.started = false;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      if (!this.started) {
        this.started = true;
        this.port.postMessage({ start: currentTime });
      }
      for (let i = 0; i < ch.length; i++) {
        this.buf[this.n++] = ch[i];
        if (this.n === this.buf.length) {
          this.port.postMessage({ samples: this.buf }, [this.buf.buffer]);
          this.buf = new Float32Array(4096);
          this.n = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor('easy-piano-capture', EasyPianoCapture);
`;

let workletReady: Promise<void> | null = null;

export class MicRecorder {
  private stream: MediaStream | null = null;
  private nodes: AudioNode[] = [];
  private chunks: Float32Array[] = [];
  private length = 0;
  /** audio-clock time of the first sample */
  startTime = -1;
  sampleRate = 48000;
  /** loudness of the last moment, 0..1, for a meter */
  level = 0;
  /** called once when the longest recording is reached */
  onFull: (() => void) | null = null;
  private full = false;

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser cannot use the microphone.');
    const ctx = piano.ensure();
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    this.sampleRate = ctx.sampleRate;
    const src = ctx.createMediaStreamSource(this.stream);
    // (the capture must be connected to the speakers to be run, but silently)
    const mute = ctx.createGain();
    mute.gain.value = 0;
    mute.connect(ctx.destination);
    this.nodes = [src, mute];
    if (ctx.audioWorklet) {
      workletReady ??= ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' })));
      await workletReady;
      const node = new AudioWorkletNode(ctx, 'easy-piano-capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: 'explicit' });
      node.port.onmessage = (e: MessageEvent<{ start?: number; samples?: Float32Array }>) => {
        if (e.data.start !== undefined) this.startTime = e.data.start;
        if (e.data.samples) this.add(e.data.samples);
      };
      src.connect(node).connect(mute);
      this.nodes.push(node);
    } else {
      // older browsers
      const node = ctx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = (e) => {
        if (this.startTime < 0) this.startTime = e.playbackTime;
        this.add(new Float32Array(e.inputBuffer.getChannelData(0)));
      };
      src.connect(node).connect(mute);
      this.nodes.push(node);
    }
  }

  private add(samples: Float32Array) {
    if (this.full) return;
    this.chunks.push(samples);
    this.length += samples.length;
    let s = 0;
    for (let i = 0; i < samples.length; i += 4) s += samples[i] * samples[i];
    const rms = Math.sqrt(s / (samples.length / 4));
    this.level = Math.max(rms * 4, this.level * 0.85);
    if (this.length >= MAX_SECONDS * this.sampleRate) {
      this.full = true;
      this.onFull?.();
    }
  }

  get seconds() {
    return this.length / this.sampleRate;
  }

  /** Stops, and gives the whole recording. */
  stop(): { audio: Float32Array; sampleRate: number; startTime: number } {
    this.release();
    const audio = new Float32Array(this.length);
    let at = 0;
    for (const c of this.chunks) {
      audio.set(c, at);
      at += c.length;
    }
    this.chunks = [];
    return { audio, sampleRate: this.sampleRate, startTime: Math.max(0, this.startTime) };
  }

  release() {
    for (const n of this.nodes) n.disconnect();
    this.nodes = [];
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}

/**
 * The audio clock as heard: what the speakers are playing right now. A key pressed exactly on a
 * click heard gets that click's time.
 */
export function heardClock(ctx: AudioContext): () => number {
  return () => {
    const ts = ctx.getOutputTimestamp?.();
    if (ts && ts.performanceTime && ts.contextTime !== undefined) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
  };
}

export class NoteRecorder {
  notes: TimedNote[] = [];
  private down = new Map<number, TimedNote>();
  constructor(private clock: () => number) {}

  on(midi: number, velocity: number) {
    const t = this.clock();
    this.off(midi);
    const n = { midi, start: t, end: t + 0.1, velocity };
    this.down.set(midi, n);
    this.notes.push(n);
  }

  off(midi: number) {
    const n = this.down.get(midi);
    if (!n) return;
    n.end = Math.max(n.start + 0.05, this.clock());
    this.down.delete(midi);
  }

  finish(): TimedNote[] {
    for (const m of [...this.down.keys()]) this.off(m);
    return this.notes;
  }
}

export class Metronome {
  /** audio-clock time of each beat scheduled so far (the count-in first) */
  beats: number[] = [];
  private timer = 0;
  private next = 0;
  private n = 0;
  readonly spb: number;

  constructor(
    private ctx: AudioContext,
    bpm: number,
    readonly beatsPerBar: number,
    /** clicks heard aloud (otherwise only shown) */
    private audible: boolean,
    /** count-in beats before beat 1 */
    readonly countIn: number,
  ) {
    this.spb = 60 / bpm;
  }

  /** Starts a little ahead; returns the audio-clock time of beat 1 (after the count-in). */
  start(): number {
    this.next = this.ctx.currentTime + 0.25;
    const beat1 = this.next + this.countIn * this.spb;
    const tick = () => {
      // schedule what falls in the next 0.2 s
      while (this.next < this.ctx.currentTime + 0.2) {
        const inBar = this.n % this.beatsPerBar;
        // (the count-in always clicks, so the player hears the tempo)
        if (this.audible || this.n < this.countIn) piano.click(inBar === 0, this.next);
        this.beats.push(this.next);
        this.next += this.spb;
        this.n++;
      }
    };
    tick();
    this.timer = window.setInterval(tick, 40);
    return beat1;
  }

  /** Which beat is being heard now: -countIn.. for the count-in, 0 = beat 1; and how far into it (0..1). */
  position(now: number): { beat: number; frac: number } {
    const first = this.beats[0] ?? now;
    const x = (now - first) / this.spb;
    return { beat: Math.floor(x) - this.countIn, frac: x - Math.floor(x) };
  }

  stop() {
    clearInterval(this.timer);
  }
}
