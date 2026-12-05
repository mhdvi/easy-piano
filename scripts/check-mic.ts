// Feeds synthetic piano sounds (as a phone microphone would hear them: weak bass, room noise)
// through the real microphone listener, with a stand-in for the browser's AnalyserNode.
// Run: npm run test:mic [--fps 60] [part of a scenario name]
import { MicListener } from '../src/audio/mic.ts';

const SR = 48000;
const FFT = 8192;

// ---------- a little piano ----------
interface Strike {
  midi: number;
  at: number; // seconds
  vel: number;
}
const freq = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

function render(strikes: Strike[], seconds: number, noise = 0.0015): Float32Array {
  const out = new Float32Array(Math.ceil(seconds * SR));
  for (const s of strikes) {
    const f0 = freq(s.midi);
    const start = Math.floor(s.at * SR);
    // the key comes up before it is struck again, and its damper stops the string
    const next = strikes.find((o) => o.midi === s.midi && o.at > s.at);
    const stop = next ? Math.floor((next.at - 0.05) * SR) : Infinity;
    for (let h = 1; h <= 14; h++) {
      const f = f0 * h * Math.sqrt(1 + 0.0004 * h * h);
      if (f > 9000) break;
      // a phone microphone hardly hears anything below ~120 Hz
      const mic = f < 120 ? Math.pow(f / 120, 2.5) : 1;
      const amp = (0.25 * s.vel * mic) / Math.pow(h, 0.9);
      const decay = 0.6 + 0.25 * h + f0 / 600;
      const ph = rand() * 6.28;
      for (let i = start; i < out.length; i++) {
        const t = (i - start) / SR;
        const damp = i > stop ? Math.exp(-(i - stop) / (0.012 * SR)) : 1;
        const env = Math.min(1, t / 0.004) * Math.exp(-t * decay) * damp;
        if (env < 1e-4 && t > 0.1) break;
        out[i] += amp * env * Math.sin(2 * Math.PI * f * t + ph);
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] += (rand() * 2 - 1) * noise;
  return out;
}

// ---------- stand-in AnalyserNode (Blackman window, magnitude in dB, no smoothing) ----------
const win = new Float32Array(FFT).map((_, i) => 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / FFT) + 0.08 * Math.cos((4 * Math.PI * i) / FFT));
const re = new Float32Array(FFT);
const im = new Float32Array(FFT);
function fft() {
  for (let i = 1, j = 0; i < FFT; i++) {
    let bit = FFT >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= FFT; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    for (let i = 0; i < FFT; i += len) {
      for (let k = 0; k < len / 2; k++) {
        const wr = Math.cos(ang * k);
        const wi = Math.sin(ang * k);
        const a = i + k;
        const b = a + len / 2;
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

class FakeAnalyser {
  pos = 0;
  sig: Float32Array;
  constructor(sig: Float32Array) {
    this.sig = sig;
  }
  private window(out: Float32Array) {
    for (let i = 0; i < FFT; i++) {
      const k = this.pos - FFT + i;
      out[i] = k >= 0 && k < this.sig.length ? this.sig[k] : 0;
    }
  }
  fftSize = FFT;
  smoothingTimeConstant = 0;
  minDecibels = -120;
  maxDecibels = 0;
  getFloatTimeDomainData(out: Float32Array) {
    this.window(out);
  }
  getFloatFrequencyData(out: Float32Array) {
    const buf = new Float32Array(FFT);
    this.window(buf);
    for (let i = 0; i < FFT; i++) {
      re[i] = buf[i] * win[i];
      im[i] = 0;
    }
    fft();
    for (let k = 0; k < out.length; k++) out[k] = Math.max(-120, 20 * Math.log10(Math.hypot(re[k], im[k]) / FFT + 1e-12));
  }
}

// ---------- scenarios ----------
interface Scenario {
  name: string;
  strikes: Strike[];
  seconds: number;
  /** what the app waits for, as a function of time */
  expect: (t: number) => number[];
  /** notes that must be heard (within 0.25 s of being struck) */
  mustHear: Strike[];
  /** reports of these notes are false alarms */
  mustNotHear?: number[];
  /** reports of these notes from these times on are false alarms */
  mustNotHearFrom?: { midi: number; from: number }[];
  noise?: number;
  within?: number; // seconds allowed after the strike (default 0.25)
  exactlyOnce?: boolean; // each expected note reported once, and nothing else
  /** how many of mustHear may be missed (default none) */
  allowMissed?: number;
}

const melody = [60, 60, 67, 67, 69, 69, 67, 65, 65, 64, 64, 62, 62, 60];
const twinkle: Strike[] = melody.map((m, i) => ({ midi: m, at: 0.4 + i * 0.5, vel: 0.35 + rand() * 0.6 }));

const long: Strike[] = Array.from({ length: 4 }, (_, r) => melody.map((m, i) => ({ midi: m, at: 0.4 + (r * melody.length + i) * 0.5, vel: 0.5 + rand() * 0.4 }))).flat();

const softOverChord: Strike[] = [
  { midi: 48, at: 0.3, vel: 0.95 },
  { midi: 52, at: 0.3, vel: 0.95 },
  { midi: 55, at: 0.3, vel: 0.95 },
  ...[72, 74, 76, 77, 79].map((m, i) => ({ midi: m, at: 0.9 + i * 0.55, vel: 0.18 })),
];
// loud left-hand chords and right-hand fill every quarter second, a soft melody note every second
const busyMelody: Strike[] = Array.from({ length: 19 }, (_, i) => ({ midi: [72, 74, 76, 77, 79, 77, 76, 74][i % 8], at: 1.13 + i, vel: 0.3 }));
const busy: Strike[] = [
  ...Array.from({ length: 80 }, (_, i) => ({ midi: [48, 55, 52, 55, 45, 52, 48, 52][i % 8], at: 0.3 + i * 0.25, vel: 0.85 })),
  ...Array.from({ length: 20 }, (_, i) => ({ midi: [60, 59, 57, 59][i % 4], at: 0.42 + i, vel: 0.75 })),
  ...busyMelody,
];

const scenarios: Scenario[] = [
  {
    name: 'melody with repeated notes (wait mode)',
    strikes: twinkle,
    seconds: 8,
    expect: (t) => {
      const next = twinkle.find((s) => s.at + 0.2 > t);
      return next ? [next.midi] : [];
    },
    mustHear: twinkle,
  },
  {
    name: 'soft playing, noisy room',
    strikes: twinkle.map((s) => ({ ...s, vel: 0.15 })),
    seconds: 8,
    noise: 0.004,
    expect: (t) => {
      const next = twinkle.find((s) => s.at + 0.2 > t);
      return next ? [next.midi] : [];
    },
    mustHear: twinkle,
  },
  {
    name: 'low bass notes (fundamental almost inaudible)',
    strikes: [36, 43, 38, 45, 40, 31].map((m, i) => ({ midi: m, at: 0.4 + i * 0.7, vel: 0.8 })),
    seconds: 5,
    expect: (t) => {
      const list = [36, 43, 38, 45, 40, 31];
      const i = Math.min(list.length - 1, Math.max(0, Math.floor((t - 0.4 + 0.2) / 0.7)));
      return [list[i]];
    },
    mustHear: [36, 43, 38, 45, 40, 31].map((m, i) => ({ midi: m, at: 0.4 + i * 0.7, vel: 0.8 })),
  },
  {
    name: 'both hands together (flow mode)',
    strikes: [
      { midi: 48, at: 0.5, vel: 0.6 },
      { midi: 64, at: 0.5, vel: 0.7 },
      { midi: 43, at: 1.3, vel: 0.6 },
      { midi: 62, at: 1.3, vel: 0.7 },
    ],
    seconds: 2.5,
    expect: (t) => (t > 0.3 && t < 0.9 ? [48, 64] : t > 1.1 && t < 1.7 ? [43, 62] : []),
    mustHear: [
      { midi: 48, at: 0.5, vel: 0 },
      { midi: 64, at: 0.5, vel: 0 },
      { midi: 43, at: 1.3, vel: 0 },
      { midi: 62, at: 1.3, vel: 0 },
    ],
  },
  {
    name: 'wrong key next door is not taken as right',
    strikes: [{ midi: 65, at: 0.5, vel: 0.7 }],
    seconds: 1.5,
    expect: () => [64],
    mustHear: [],
    mustNotHear: [64],
  },
  {
    name: 'a ringing note does not trigger its octave',
    strikes: [{ midi: 60, at: 0.3, vel: 0.9 }],
    seconds: 2,
    expect: (t) => (t > 0.7 ? [72, 67] : []),
    mustHear: [],
    mustNotHear: [72, 67],
  },
  {
    name: 'played a little early (wait mode)',
    strikes: [{ midi: 64, at: 0.5, vel: 0.6 }],
    seconds: 1.5,
    expect: (t) => (t > 0.8 ? [64] : []), // the app reaches the note 0.3 s after it was played
    mustHear: [{ midi: 64, at: 0.5, vel: 0 }],
    within: 0.45,
  },
  {
    name: 'octave leap: next note is not heard too soon',
    strikes: [
      { midi: 60, at: 0.4, vel: 0.9 },
      { midi: 72, at: 1.3, vel: 0.6 },
    ],
    seconds: 2,
    expect: (t) => (t < 0.55 ? [60] : [72]),
    mustHear: [
      { midi: 60, at: 0.4, vel: 0 },
      { midi: 72, at: 1.3, vel: 0 },
    ],
    exactlyOnce: true,
  },
  {
    name: 'a long piece played non-stop (28 s)',
    strikes: long,
    seconds: 29,
    expect: (t) => {
      const next = long.find((s) => s.at + 0.2 > t);
      return next ? [next.midi] : [];
    },
    mustHear: long,
  },
  // ---- the pieces taken over from the recording note finder ----
  {
    // strikes found per frequency band, each against its own background: a soft note is a strike
    // even while a loud chord rings and the room is noisy
    name: 'soft melody over a ringing chord, noisy room',
    strikes: softOverChord,
    seconds: 4,
    noise: 0.003,
    expect: (t) => {
      if (t < 0.6) return [48, 52, 55];
      const next = softOverChord.find((s) => s.at + 0.2 > t);
      return next ? [next.midi] : [];
    },
    mustHear: softOverChord,
  },
  {
    // the background is the quiet moments of the last half minute, so it does not creep up to
    // the music while it never stops; soft notes among loud ones still count
    name: 'soft melody notes in non-stop loud playing (20 s)',
    strikes: busy,
    seconds: 21,
    expect: (t) => {
      const next = busyMelody.find((s) => s.at + 0.2 > t);
      return next ? [next.midi] : [];
    },
    mustHear: busyMelody,
    // (one soft C5 comes just after loud E3 and G3, whose harmonics cover it: the old listener
    // missed 5 of these 19 notes at 60 frames a second, and 15 at 30)
    allowMissed: 1,
  },
  {
    // a higher note feeds some harmonics of a lower one (G4 is the 3rd harmonic of C3, C4 the
    // 2nd): that is not the lower note played
    name: 'a higher note is not taken for the low one awaited',
    strikes: [
      { midi: 67, at: 0.5, vel: 0.8 },
      { midi: 60, at: 1.3, vel: 0.8 },
      { midi: 64, at: 2.1, vel: 0.8 },
    ],
    seconds: 3,
    expect: () => [48],
    mustHear: [],
    mustNotHear: [48],
  },
  {
    // under the pedal the bass rings on; the melody feeding its harmonics is not it struck again
    name: 'pedal: a ringing bass is not struck again by the melody',
    strikes: [
      { midi: 48, at: 0.3, vel: 0.8 },
      { midi: 67, at: 1.1, vel: 0.7 },
      { midi: 72, at: 1.7, vel: 0.7 },
      { midi: 64, at: 2.3, vel: 0.7 },
    ],
    seconds: 3.2,
    expect: () => [48],
    mustHear: [{ midi: 48, at: 0.3, vel: 0 }],
    mustNotHearFrom: [{ midi: 48, from: 0.9 }],
  },
  {
    name: 'silence and room noise',
    strikes: [],
    seconds: 2,
    noise: 0.003,
    expect: () => [60, 64, 67],
    mustHear: [],
    mustNotHear: [60, 64, 67],
  },
];

// --fps N: one screen rate only; other words: only the scenarios whose name has them
const fpsArg = process.argv.indexOf('--fps');
const rates = fpsArg > 0 ? [Number(process.argv[fpsArg + 1])] : [60, 30, 120];
const only = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && all[i - 1] !== '--fps');
let failures = 0;
for (const fps of rates) {
  console.log(`--- screen at ${fps} frames per second`);
  const FRAME = Math.round(SR / fps);
  for (const sc of scenarios) {
    if (only.length && !only.some((o) => sc.name.includes(o))) continue;
    seed = 7;
    const sig = render(sc.strikes, sc.seconds, sc.noise);
    const an = new FakeAnalyser(sig);
    const mic = new MicListener();
    mic.attach(an as unknown as AnalyserNode, { sampleRate: SR, currentTime: 0, state: 'running' } as unknown as AudioContext);
    const heard: { midi: number; t: number }[] = [];
    mic.onNote = (midi) => heard.push({ midi, t: an.pos / SR });
    const realNow = performance.now;
    let t = 0;
    performance.now = () => t * 1000;
    for (an.pos = FFT; an.pos < sig.length; an.pos += FRAME) {
      t = an.pos / SR;
      mic.expect = sc.expect(t);
      mic.update();
    }
    performance.now = realNow;

    const within = sc.within ?? 0.25;
    const matchOf = (s: Strike) => heard.find((h) => (h.midi === s.midi || Math.abs(h.midi - s.midi) % 12 === 0) && h.t >= s.at && h.t < s.at + within);
    const missed = sc.mustHear.filter((s) => !matchOf(s));
    const late: number[] = [];
    for (const s of sc.mustHear) {
      const h = matchOf(s);
      if (h) late.push(h.t - s.at);
    }
    if (process.argv.includes('--verbose')) console.log(`       reported: ${heard.map((h) => `${h.midi}@${h.t.toFixed(2)}`).join(' ')}`);
    const falseAlarms = heard.filter((h) => sc.mustNotHear?.includes(h.midi) || sc.mustNotHearFrom?.some((f) => f.midi === h.midi && h.t >= f.from));
    const extra = sc.exactlyOnce ? heard.length - (sc.mustHear.length - missed.length) : 0;
    const ok = missed.length <= (sc.allowMissed ?? 0) && falseAlarms.length === 0 && extra === 0;
    if (!ok) failures++;
    const avg = late.length ? ` avg delay ${Math.round((late.reduce((a, b) => a + b, 0) / late.length) * 1000)} ms` : '';
    console.log(
      `${ok ? 'ok  ' : 'FAIL'} ${sc.name.padEnd(46)} heard ${sc.mustHear.length - missed.length}/${sc.mustHear.length}${avg}` +
        (missed.length ? `  missed ${missed.map((s) => `${s.midi}@${s.at.toFixed(1)}`).join(' ')}` : '') +
        (falseAlarms.length ? `  false ${falseAlarms.map((h) => `${h.midi}@${h.t.toFixed(2)}`).join(' ')}` : '') +
        (extra ? `  extra reports: ${heard.map((h) => `${h.midi}@${h.t.toFixed(2)}`).join(' ')}` : ''),
    );
  }
}
if (failures) process.exitCode = 1;
