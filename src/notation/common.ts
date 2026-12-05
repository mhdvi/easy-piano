import type { Engine } from '../engine/engine.ts';
import type { KeyMap } from '../three/PianoScene.ts';
import type { Settings } from '../state/store.ts';

export interface DrawCtx {
  g: CanvasRenderingContext2D;
  w: number;
  h: number;
  engine: Engine;
  map: KeyMap;
  settings: Settings;
  time: number; // seconds, for pulsing
}

export const FONT = 'Outfit Variable, Outfit, system-ui, sans-serif';

export function pill(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  g.beginPath();
  g.roundRect(x, y, w, h, rr);
}

export function fingerBadge(g: CanvasRenderingContext2D, x: number, y: number, r: number, finger: number, color: string) {
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = 'rgba(12,10,28,0.78)';
  g.fill();
  g.lineWidth = Math.max(1, r * 0.16);
  g.strokeStyle = color;
  g.stroke();
  g.fillStyle = '#fff';
  g.font = `700 ${Math.round(r * 1.2)}px ${FONT}`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(String(finger), x, y + r * 0.06);
}
