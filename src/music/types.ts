export type Hand = 'L' | 'R';

export interface NoteEvent {
  id: number;
  midi: number;
  /** Start time in beats from the beginning of the song. */
  start: number;
  /** Length in beats. */
  dur: number;
  hand: Hand;
  /** 1 = thumb … 5 = little finger. */
  finger: number;
}

export interface SongMeta {
  id: string;
  title: string;
  composer: string;
  /** One friendly sentence, no music jargon. */
  blurb: string;
  /** 1 (first steps) … 4 (a little stretch). */
  level: 1 | 2 | 3 | 4;
  /** Comfortable full speed, in beats per minute. */
  bpm: number;
  beatsPerBar: number;
  /** Lead-in beats before the first full bar. */
  pickup?: number;
  mood: string;
  tags: string[];
  /** Three colours used for the song's artwork. */
  palette: [string, string, string];
}

export interface SongDef extends SongMeta {
  right: string;
  left: string;
}

export interface Song extends SongMeta {
  notes: NoteEvent[];
  /** Total length in beats. */
  length: number;
  /** Start beat of every bar (index 0 may be a short lead-in bar). */
  bars: number[];
  lo: number;
  hi: number;
}
