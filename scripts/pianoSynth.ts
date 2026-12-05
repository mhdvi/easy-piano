// A synthetic piano recording, made to be unlike the note detector's own assumptions, for testing
// it honestly: every note gets its own string stiffness, tone (where the hammer hits), two or
// three slightly detuned strings, a two-stage decay and a hammer knock; then room echo, mains hum,
// noise and a phone microphone that hears little bass.

export interface PlayedNote {
  midi: number;
  start: number; // seconds
  end: number; // key let go (or the pedal lifted)
  vel: number; // 0..1
}

export interface RecordingOptions {
  sr?: number;
  noise?: number;
  /** microphone bass cut-off in Hz (phones ~150, laptops ~100, good microphones ~40) */
  micLowCut?: number;
  room?: number; // echo amount 0..1
  seed?: number;
}

export function renderPiano(notes: PlayedNote[], seconds: number, o: RecordingOptions = {}): { audio: Float32Array; sr: number } {
  const sr = o.sr ?? 48000;
  let seed = o.seed ?? 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const out = new Float32Array(Math.ceil(seconds * sr));
  const cut = o.micLowCut ?? 150;
  for (const n of notes) {
    const f0 = 440 * Math.pow(2, (n.midi - 69) / 12);
    // stiffness: a different curve from the detector's, times a random factor of 0.5..2
    const B = Math.min(6e-3, 1.4e-4 * Math.pow(2, (n.midi - 48) / 11)) * Math.pow(2, rand() * 2 - 1);
    const strike = 1 / (7 + rand() * 2); // where the hammer hits the string
    const tilt = 0.7 + rand() * 0.45;
    const strings = n.midi < 34 ? 1 : n.midi < 46 ? 2 : 3;
    const start = Math.floor(n.start * sr);
    const stop = Math.floor(n.end * sr);
    const brightness = 0.22 - 0.14 * n.vel;
    for (let h = 1; h <= 24; h++) {
      const f = f0 * h * Math.sqrt(1 + B * h * h);
      if (f > Math.min(sr / 2 - 500, 11000)) break;
      const mic = f < cut ? Math.pow(f / cut, 2.2) : 1;
      let amp = (0.22 * n.vel * mic * Math.abs(Math.sin(Math.PI * h * strike))) / Math.pow(h, tilt);
      amp *= Math.exp(-(h - 1) * brightness) * (0.7 + 0.6 * rand());
      if (amp < 1e-5) continue;
      const fast = 1.2 + 0.4 * h + f0 / 250; // prompt sound
      const slow = 0.25 + 0.06 * h + f0 / 1500; // aftersound
      for (let s = 0; s < strings; s++) {
        const detune = strings === 1 ? 1 : Math.pow(2, ((s - (strings - 1) / 2) * (0.4 + rand() * 0.8)) / 1200);
        const fs = f * detune;
        const ph = rand() * 6.283;
        const w = (2 * Math.PI * fs) / sr;
        const a = amp / strings;
        for (let i = start; i < out.length; i++) {
          const t = (i - start) / sr;
          const damp = i > stop ? Math.exp(-(i - stop) / (0.025 * sr)) : 1;
          const env = Math.min(1, t / 0.003) * (0.65 * Math.exp(-t * fast) + 0.35 * Math.exp(-t * slow)) * damp;
          if (env < 2e-4 && t > 0.05) break;
          out[i] += a * env * Math.sin(w * (i - start) + ph);
        }
      }
    }
    // the hammer's knock: a short burst of filtered noise
    let lp = 0;
    for (let i = 0; i < 0.03 * sr && start + i < out.length; i++) {
      lp += 0.25 * ((rand() * 2 - 1) - lp);
      out[start + i] += lp * 0.03 * n.vel * Math.exp(-i / (0.006 * sr));
    }
  }
  // room echo: a few feedback delays (a small Schroeder reverb)
  const room = o.room ?? 0.25;
  if (room > 0) {
    const wet = new Float32Array(out.length);
    for (const [ms, g] of [
      [29.7, 0.78],
      [37.1, 0.76],
      [41.1, 0.74],
      [43.7, 0.72],
    ] as const) {
      const d = Math.floor((ms / 1000) * sr);
      const buf = new Float32Array(out.length);
      for (let i = 0; i < out.length; i++) buf[i] = out[i] + (i >= d ? buf[i - d] * g : 0);
      for (let i = 0; i < out.length; i++) wet[i] += buf[i] * 0.25;
    }
    for (let i = 0; i < out.length; i++) out[i] += wet[i] * room * 0.5;
  }
  const noise = o.noise ?? 0.002;
  for (let i = 0; i < out.length; i++) {
    out[i] += (rand() * 2 - 1) * noise + 0.0008 * Math.sin((2 * Math.PI * 50 * i) / sr) + 0.0004 * Math.sin((2 * Math.PI * 150 * i) / sr);
  }
  return { audio: out, sr };
}

/** Matches heard notes to played ones: same key, struck within `tol` seconds. */
export function score(played: PlayedNote[], heard: { midi: number; start: number }[], tol = 0.05) {
  const used = new Set<number>();
  let hit = 0;
  const missed: PlayedNote[] = [];
  for (const p of played) {
    let best = -1;
    let bestD = tol;
    heard.forEach((h, i) => {
      if (used.has(i) || h.midi !== p.midi) return;
      const d = Math.abs(h.start - p.start);
      if (d <= bestD) {
        bestD = d;
        best = i;
      }
    });
    if (best >= 0) {
      used.add(best);
      hit++;
    } else missed.push(p);
  }
  const extra = heard.filter((_, i) => !used.has(i));
  const precision = heard.length ? hit / heard.length : 1;
  const recall = played.length ? hit / played.length : 1;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { hit, precision, recall, f1, missed, extra };
}
