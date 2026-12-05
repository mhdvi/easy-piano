import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { NameStyle } from '../music/theory.ts';

export type NotationStyle = 'falling' | 'cards' | 'sheet';
export type PracticeMode = 'watch' | 'wait' | 'flow';
export type HandsChoice = 'both' | 'R' | 'L';
export type Quality = 'high' | 'balanced' | 'battery';
export type ColorStyle = 'hands' | 'rainbow';
export type PianoView = 'angled' | 'above';

export interface Settings {
  notation: NotationStyle;
  names: NameStyle;
  showFingers: boolean;
  keyLabels: boolean;
  colors: ColorStyle;
  showHands: boolean;
  /** the 3D keyboard seen at an angle, or straight from above */
  pianoView: PianoView;
  volume: number;
  beatClicks: boolean;
  countIn: boolean;
  quality: Quality;
  micSensitivity: number;
  anyOctave: boolean;
  /** listen to a real piano through the microphone */
  listen: boolean;
  keyboardHints: boolean;
  otherHandPlays: boolean;
  mode: PracticeMode;
  hands: HandsChoice;
  speed: number;
  autoSpeedUp: boolean;
  /** stop the screen from dimming while the app is open */
  keepAwake: boolean;
  welcomed: boolean;
}

const isSmallScreen = typeof window !== 'undefined' && Math.min(window.innerWidth, window.innerHeight) < 600;

export const useSettings = create<Settings & { set: (p: Partial<Settings>) => void }>()(
  persist(
    (set) => ({
      notation: 'falling',
      names: 'letters',
      showFingers: true,
      keyLabels: true,
      colors: 'hands',
      showHands: true,
      pianoView: 'angled',
      volume: 0.8,
      beatClicks: false,
      countIn: true,
      quality: isSmallScreen ? 'balanced' : 'high',
      micSensitivity: 0.6,
      anyOctave: true,
      listen: false,
      keyboardHints: false,
      otherHandPlays: true,
      mode: 'wait',
      hands: 'both',
      speed: 0.75,
      autoSpeedUp: false,
      keepAwake: true,
      welcomed: false,
      set: (p) => set(p),
    }),
    { name: 'easy-piano-settings', version: 1 },
  ),
);

export interface SongProgress {
  stars: number;
  best: number; // best accuracy 0..1
  plays: number;
  lastPlayed: number;
}

interface ProgressState {
  songs: Record<string, SongProgress>;
  streakDays: string[];
  record: (id: string, stars: number, accuracy: number) => void;
}

export const useProgress = create<ProgressState>()(
  persist(
    (set) => ({
      songs: {},
      streakDays: [],
      record: (id, stars, accuracy) =>
        set((s) => {
          const prev = s.songs[id] ?? { stars: 0, best: 0, plays: 0, lastPlayed: 0 };
          const today = new Date().toISOString().slice(0, 10);
          return {
            songs: {
              ...s.songs,
              [id]: {
                stars: Math.max(prev.stars, stars),
                best: Math.max(prev.best, accuracy),
                plays: prev.plays + 1,
                lastPlayed: Date.now(),
              },
            },
            streakDays: s.streakDays.includes(today) ? s.streakDays : [...s.streakDays.slice(-60), today],
          };
        }),
    }),
    { name: 'easy-piano-progress', version: 1 },
  ),
);

/** Consecutive days (ending today or yesterday) with at least one finished song. */
export function streakCount(days: string[]): number {
  const set = new Set(days);
  let n = 0;
  const d = new Date();
  if (!set.has(d.toISOString().slice(0, 10))) d.setDate(d.getDate() - 1);
  while (set.has(d.toISOString().slice(0, 10))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}
