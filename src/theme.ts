import type { Hand } from './music/types.ts';

export const HAND_COLORS: Record<Hand, string> = {
  R: '#38e1ff',
  L: '#ff5cae',
};

export const HAND_NAMES: Record<Hand, string> = { R: 'Right hand', L: 'Left hand' };

// One colour per note letter: C red … B violet. Black keys take their lower neighbour's colour.
const RAINBOW = ['#ff5468', '#ff5468', '#ff9a3d', '#ff9a3d', '#ffd84a', '#62e27a', '#62e27a', '#2fd8c8', '#2fd8c8', '#4d8dff', '#4d8dff', '#a873ff'];

export function noteColor(midi: number, hand: Hand, style: 'hands' | 'rainbow'): string {
  if (style === 'rainbow') return RAINBOW[((midi % 12) + 12) % 12];
  return HAND_COLORS[hand];
}

export function hexToRgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

export function rgba(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

export function shade(hex: string, amt: number): string {
  const [r, g, b] = hexToRgb(hex);
  const f = (c: number) => Math.max(0, Math.min(255, Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt))));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}
