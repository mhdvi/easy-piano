import { buildSong } from '../music/parse.ts';
import type { Song } from '../music/types.ts';
import { SONG_DEFS } from './library.ts';

export const SONGS: Song[] = SONG_DEFS.map((d) => buildSong(d));

export function getSong(id: string): Song | undefined {
  return SONGS.find((s) => s.id === id);
}

export const LEVEL_NAMES = ['', 'First steps', 'Easy', 'Steady', 'A little stretch'] as const;

export function songSeconds(song: Song, speed = 1): number {
  return (song.length * 60) / (song.bpm * speed);
}
