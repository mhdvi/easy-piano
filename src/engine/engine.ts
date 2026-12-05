import { piano } from '../audio/piano.ts';
import { planHand, type HandPlan } from '../music/handPlan.ts';
import type { Hand, NoteEvent, Song } from '../music/types.ts';
import type { HandsChoice, PracticeMode } from '../state/store.ts';

export type Quality = 'perfect' | 'great' | 'good';
export type InputSource = 'touch' | 'keyboard' | 'midi' | 'mic';

export const PENDING = 0;
export const HIT = 1;
export const MISSED = 2;
export const AUTO = 3;

export interface Stats {
  mode: PracticeMode;
  total: number;
  hits: number;
  perfect: number;
  great: number;
  good: number;
  missed: number;
  wrong: number;
  accuracy: number;
  stars: number;
  bestStreak: number;
}

type EventMap = {
  hit: { note: NoteEvent; quality: Quality; streak: number };
  wrong: { midi: number };
  miss: { note: NoteEvent };
  finish: Stats;
  state: void;
  loop: { pass: number; speed: number };
};
type Listener<T> = (payload: T) => void;

export class Engine {
  readonly song: Song;
  readonly plans: Record<Hand, HandPlan>;
  beat = 0;
  playing = false;
  waiting = false;
  finished = false;
  speed = 0.75;
  mode: PracticeMode = 'wait';
  hands: HandsChoice = 'both';
  otherHandPlays = true;
  beatClicks = false;
  countIn = true;
  anyOctave = true;
  autoSpeedUp = false;
  loopOn = false;
  loopA = 0;
  loopB = 0;

  status: Uint8Array;
  /** midi -> performance.now() when the player pressed it */
  readonly userDown = new Map<number, number>();
  /** midi -> { time, good } feedback flashes for key colouring */
  readonly flashes = new Map<number, { t: number; good: boolean }>();
  private sounding = new Set<number>();
  private autoIdx = 0;
  private statsFrom = 0;
  private wrong = 0;
  private streak = 0;
  private bestStreak = 0;
  private loopPass = 0;
  /** wrong keys and missed notes in the current loop pass (to decide on speeding up) */
  private slips = 0;
  private hitQuality = new Map<number, Quality>();
  private listeners = new Map<keyof EventMap, Set<Listener<never>>>();

  constructor(song: Song) {
    this.song = song;
    this.plans = { R: planHand(song, 'R'), L: planHand(song, 'L') };
    this.status = new Uint8Array(song.notes.length);
    this.loopB = song.length;
  }

  on<K extends keyof EventMap>(type: K, cb: Listener<EventMap[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    const l = cb as Listener<never>;
    set.add(l);
    return () => set.delete(l);
  }

  private emit<K extends keyof EventMap>(type: K, payload: EventMap[K]) {
    this.listeners.get(type)?.forEach((cb) => (cb as Listener<EventMap[K]>)(payload));
  }

  /** Seconds per beat at the current speed. */
  spb(): number {
    return 60 / (this.song.bpm * this.speed);
  }

  isUserNote(n: NoteEvent): boolean {
    return this.mode !== 'watch' && (this.hands === 'both' || this.hands === n.hand);
  }

  isAutoNote(n: NoteEvent): boolean {
    return this.mode === 'watch' || (!this.isUserNote(n) && this.otherHandPlays);
  }

  handActive(h: Hand): boolean {
    return this.mode === 'watch' || this.hands === 'both' || this.hands === h || this.otherHandPlays;
  }

  get startPoint(): number {
    return this.loopOn ? this.loopA : 0;
  }

  /** A note outside the looped part: it is not played, scored or waited for while looping. */
  outsideLoop(n: NoteEvent): boolean {
    return this.loopOn && (n.start < this.loopA - 1e-6 || n.start >= this.loopB - 1e-6);
  }

  play() {
    piano.ensure();
    if (this.finished) this.seek(this.startPoint);
    if (this.countIn && Math.abs(this.beat - this.startPoint) < 1e-3) {
      this.beat = this.startPoint - this.song.beatsPerBar;
    }
    this.playing = true;
    this.emit('state', undefined);
  }

  pause() {
    this.playing = false;
    this.waiting = false;
    for (const id of this.sounding) piano.noteOff(this.song.notes[id].midi);
    this.sounding.clear();
    this.emit('state', undefined);
  }

  toggle() {
    if (this.playing) this.pause();
    else this.play();
  }

  seek(beat: number) {
    const b = Math.max(0, Math.min(this.song.length, beat));
    for (const id of this.sounding) piano.noteOff(this.song.notes[id].midi);
    this.sounding.clear();
    this.beat = b;
    this.finished = false;
    this.waiting = false;
    const notes = this.song.notes;
    this.autoIdx = notes.findIndex((n) => n.start >= b - 1e-6);
    if (this.autoIdx < 0) this.autoIdx = notes.length;
    for (let i = 0; i < notes.length; i++) if (notes[i].start >= b - 1e-6) this.status[i] = PENDING;
    if (b <= 1e-6 || (this.loopOn && Math.abs(b - this.loopA) < 1e-6)) this.resetStats(b);
    this.emit('state', undefined);
  }

  restart() {
    this.pause();
    this.seek(this.startPoint);
    this.play();
  }

  private resetStats(from: number) {
    this.statsFrom = from;
    this.wrong = 0;
    this.streak = 0;
    this.bestStreak = 0;
    this.slips = 0;
    this.hitQuality.clear();
  }

  setLoop(on: boolean, a = this.loopA, b = this.loopB) {
    this.loopOn = on;
    this.loopA = Math.max(0, Math.min(a, this.song.length));
    this.loopB = Math.max(this.loopA + 0.5, Math.min(b, this.song.length));
    this.loopPass = 0;
    this.slips = 0;
    // jump into the part, unless the playhead is already in it or counting in to it
    const lead = this.countIn ? this.song.beatsPerBar : 0;
    if (on && (this.beat < this.loopA - lead - 1e-3 || this.beat >= this.loopB)) this.seek(this.loopA);
    this.emit('state', undefined);
  }

  /**
   * Start beat of the next group of notes the player still has to play (wait mode).
   * In wait mode time never passes a pending note, so anything behind the playhead
   * was skipped by seeking and is ignored.
   */
  nextTarget(): number | null {
    const notes = this.song.notes;
    // while counting in to a looped part, the notes before it are not wanted
    const from = Math.max(this.beat - 1e-3, this.loopOn ? this.loopA - 1e-6 : -Infinity);
    const until = this.loopOn ? this.loopB - 1e-6 : Infinity;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.start < from) continue;
      if (n.start >= until) return null;
      if (this.status[i] === PENDING && this.isUserNote(n)) return n.start;
    }
    return null;
  }

  /** Notes currently expected from the player (for hints). */
  expected(): NoteEvent[] {
    if (this.mode !== 'wait') return [];
    const g = this.nextTarget();
    if (g === null || g - this.beat > 0.75) return [];
    return this.song.notes.filter((n, i) => Math.abs(n.start - g) < 1e-6 && this.status[i] === PENDING && this.isUserNote(n));
  }

  /** Keys the microphone should listen for right now. */
  listenFor(): number[] {
    if (this.mode === 'watch' || !this.playing) return [];
    if (this.mode === 'wait') {
      // the next notes to play, even if the music has not reached them yet (people play early)
      const g = this.nextTarget();
      if (g === null) return [];
      return this.song.notes.filter((n, i) => Math.abs(n.start - g) < 1e-6 && this.status[i] === PENDING && this.isUserNote(n)).map((n) => n.midi);
    }
    const w = this.window() * 1.5;
    const out: number[] = [];
    this.song.notes.forEach((n, i) => {
      if (Math.abs(n.start - this.beat) <= w && this.status[i] === PENDING && this.isUserNote(n) && !this.outsideLoop(n)) out.push(n.midi);
    });
    return out;
  }

  update(dt: number) {
    const now = performance.now();
    for (const [m, f] of this.flashes) if (now - f.t > 600) this.flashes.delete(m);
    if (!this.playing) return;
    const spb = this.spb();
    const prev = this.beat;
    let next = prev + Math.min(dt, 0.1) / spb;

    if (this.mode === 'wait' && next >= 0) {
      const g = this.nextTarget();
      if (g !== null && next >= g) {
        next = Math.max(prev, g);
        if (!this.waiting) {
          this.waiting = true;
          this.emit('state', undefined);
        }
      } else if (this.waiting) {
        this.waiting = false;
        this.emit('state', undefined);
      }
    }

    // metronome / count-in clicks
    const clickOn = this.beatClicks || prev < this.startPoint;
    if (clickOn && Math.floor(next + 1e-6) > Math.floor(prev + 1e-6) && next > prev) {
      const b = Math.floor(next + 1e-6);
      const rel = b - (this.song.pickup ?? 0);
      piano.click(((rel % this.song.beatsPerBar) + this.song.beatsPerBar) % this.song.beatsPerBar === 0);
    }

    const notes = this.song.notes;
    // start auto-played notes
    while (this.autoIdx < notes.length && notes[this.autoIdx].start < next - 1e-6) {
      const n = notes[this.autoIdx];
      if (n.start >= prev - 1e-6 && this.isAutoNote(n) && this.status[n.id] === PENDING) {
        const soft = this.mode === 'watch' ? 1 : 0.7;
        piano.noteOn(n.midi, (n.hand === 'R' ? 0.72 : 0.55) * soft + Math.random() * 0.06);
        this.status[n.id] = AUTO;
        this.sounding.add(n.id);
      }
      this.autoIdx++;
    }
    // release finished notes
    for (const id of this.sounding) {
      const n = notes[id];
      if (n.start + n.dur <= next) {
        // only release if no later note on the same key is starting right now
        piano.noteOff(n.midi, 0.4);
        this.sounding.delete(id);
      }
    }
    // play-along: notes that went by unplayed
    if (this.mode === 'flow') {
      const w = this.window();
      for (let i = 0; i < notes.length; i++) {
        const n = notes[i];
        if (n.start > next) break;
        if (this.status[i] === PENDING && this.isUserNote(n) && n.start + w < next && n.start >= this.statsFrom - 1e-6 && !this.outsideLoop(n)) {
          this.status[i] = MISSED;
          this.streak = 0;
          this.slips++;
          this.emit('miss', { note: n });
        }
      }
    }

    this.beat = next;

    if (this.loopOn && this.beat >= this.loopB) {
      this.completeLoopPass();
      return;
    }
    if (this.beat >= this.song.length + 0.75) this.finish();
  }

  private completeLoopPass() {
    this.loopPass++;
    const clean = this.slips <= 1;
    if (this.autoSpeedUp && clean && this.speed < 1) {
      this.speed = Math.min(1, Math.round((this.speed + 0.05) * 100) / 100);
    }
    const keepPlaying = this.playing;
    // let the last notes of the pass fade out naturally instead of being cut off
    for (const id of this.sounding) piano.noteOff(this.song.notes[id].midi, 0.5);
    this.sounding.clear();
    this.seek(this.loopA); // also starts a fresh pass: score and slips reset
    if (this.countIn) this.beat = this.loopA - Math.min(this.song.beatsPerBar, 2);
    this.playing = keepPlaying;
    this.emit('loop', { pass: this.loopPass, speed: this.speed });
    this.emit('state', undefined);
  }

  /** Timing window in beats for play-along. */
  private window(): number {
    return 0.2 / this.spb();
  }

  private matches(n: NoteEvent, midi: number, source: InputSource): boolean {
    if (n.midi === midi) return true;
    return source === 'mic' && this.anyOctave && (n.midi - midi) % 12 === 0;
  }

  userNoteOn(midi: number, source: InputSource) {
    this.userDown.set(midi, performance.now());
    if (this.mode === 'watch' || !this.playing || this.beat < this.startPoint - 0.6) return;
    const notes = this.song.notes;

    if (this.mode === 'wait') {
      const g = this.nextTarget();
      // keys pressed far ahead are mistakes; a real piano heard early is simply eager
      if (g === null || (g - this.beat > 1 && source !== 'mic')) {
        this.flashWrong(midi);
        return;
      }
      const group = notes.filter((n, i) => Math.abs(n.start - g) < 1e-6 && this.status[i] === PENDING && this.isUserNote(n));
      const match = group.find((n) => this.matches(n, midi, source));
      if (!match) {
        if (this.beat >= this.startPoint - 1e-6) this.flashWrong(midi);
        return;
      }
      // a microphone hears one clear pitch: let it count for the whole chord
      const hits = source === 'mic' ? group : [match];
      for (const n of hits) this.registerHit(n, 'perfect');
      return;
    }

    // play-along
    const w = this.window();
    let best: NoteEvent | null = null;
    let bestD = Infinity;
    for (let i = 0; i < notes.length; i++) {
      const n = notes[i];
      if (n.start > this.beat + w) break;
      if (this.status[i] !== PENDING || !this.isUserNote(n) || this.outsideLoop(n) || !this.matches(n, midi, source)) continue;
      const d = Math.abs(n.start - this.beat);
      if (d <= w && d < bestD) {
        best = n;
        bestD = d;
      }
    }
    if (!best) {
      // keys tried while counting in are not mistakes yet
      if (this.beat >= this.startPoint - 1e-6) this.flashWrong(midi);
      return;
    }
    const secs = bestD * this.spb();
    this.registerHit(best, secs < 0.07 ? 'perfect' : secs < 0.13 ? 'great' : 'good');
  }

  userNoteOff(midi: number) {
    this.userDown.delete(midi);
  }

  private flashWrong(midi: number) {
    this.wrong++;
    this.slips++;
    this.streak = 0;
    this.flashes.set(midi, { t: performance.now(), good: false });
    this.emit('wrong', { midi });
  }

  private registerHit(n: NoteEvent, quality: Quality) {
    this.status[n.id] = HIT;
    this.hitQuality.set(n.id, quality);
    this.streak++;
    this.bestStreak = Math.max(this.bestStreak, this.streak);
    this.flashes.set(n.midi, { t: performance.now(), good: true });
    this.emit('hit', { note: n, quality, streak: this.streak });
    if (this.waiting && this.nextTarget() !== null && this.nextTarget()! > this.beat + 1e-6) {
      this.waiting = false;
      this.emit('state', undefined);
    }
  }

  computeStats(): Stats {
    let total = 0;
    let hits = 0;
    let missed = 0;
    for (const n of this.song.notes) {
      if (!this.isUserNote(n) || n.start < this.statsFrom - 1e-6) continue;
      total++;
      if (this.status[n.id] === HIT) hits++;
      else missed++;
    }
    const q = { perfect: 0, great: 0, good: 0 };
    for (const v of this.hitQuality.values()) q[v]++;
    let accuracy = 1;
    if (this.mode === 'wait') accuracy = total ? total / (total + this.wrong) : 1;
    if (this.mode === 'flow') {
      const weighted = q.perfect + q.great * 0.85 + q.good * 0.6;
      accuracy = total ? Math.max(0, weighted / total - this.wrong * 0.01) : 1;
    }
    let stars = this.mode === 'watch' ? 0 : accuracy >= 0.9 ? 3 : accuracy >= 0.7 ? 2 : 1;
    if (this.mode === 'flow' && hits === 0) stars = 0;
    return { mode: this.mode, total, hits, ...q, missed, wrong: this.wrong, accuracy, stars, bestStreak: this.bestStreak };
  }

  private finish() {
    this.finished = true;
    this.playing = false;
    this.waiting = false;
    this.emit('finish', this.computeStats());
    this.emit('state', undefined);
  }

  dispose() {
    this.pause();
    this.listeners.clear();
  }
}
