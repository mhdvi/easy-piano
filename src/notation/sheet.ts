import { HIT, MISSED } from '../engine/engine.ts';
import { isBlack, noteLabel } from '../music/theory.ts';
import type { Hand } from '../music/types.ts';
import { HAND_COLORS, HAND_NAMES, noteColor, rgba } from '../theme.ts';
import { FONT, type DrawCtx } from './common.ts';

const LETTER_INDEX = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];

/** Position on the staff counted in lines+spaces (C0 = 0). Sharps sit on their letter. */
function step(midi: number): number {
  return (Math.floor(midi / 12) - 1) * 7 + LETTER_INDEX[((midi % 12) + 12) % 12];
}

const TREBLE_BOTTOM = step(64); // E4
const BASS_BOTTOM = step(43); // G2

/**
 * Real sheet music, made friendlier: notes are spaced by time, each note shows how long
 * it lasts as a soft trail, and the letter can be written right inside the note.
 */
export function drawSheet(c: DrawCtx) {
  const { g, w, h, engine: e, settings: s } = c;
  const spb = e.spb();
  const sp = Math.max(7, Math.min(13, h / 21)); // distance between staff lines
  const pps = Math.max(120, w / 6.5);
  const ppb = pps * spb;
  const gutter = 92;
  const nowX = Math.max(gutter + 40, Math.round(w * 0.24));
  const beat = e.beat;
  const xOf = (b: number) => nowX + (b - beat) * ppb;
  const staves: { hand: Hand; bottom: number; base: number }[] = [
    { hand: 'R', bottom: h * 0.38 + sp * 2, base: TREBLE_BOTTOM },
    { hand: 'L', bottom: h * 0.8 + sp * 2 - sp * 1.5, base: BASS_BOTTOM },
  ];
  const expected = new Set(e.expected().map((n) => n.id));

  // staff lines
  for (const st of staves) {
    const dim = e.mode !== 'watch' && e.hands !== 'both' && e.hands !== st.hand;
    g.fillStyle = dim ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.32)';
    for (let i = 0; i < 5; i++) g.fillRect(12, st.bottom - i * sp, w - 24, 1.2);
    g.fillStyle = rgba(HAND_COLORS[st.hand], dim ? 0.3 : 0.85);
    g.font = `700 11px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    g.fillText(HAND_NAMES[st.hand].toUpperCase(), 16, st.bottom - sp * 5.2);
  }
  // left brace-like connector
  g.fillStyle = 'rgba(255,255,255,0.32)';
  g.fillRect(12, staves[0].bottom - sp * 4, 2, staves[1].bottom - staves[0].bottom + sp * 4);

  // bar lines
  for (const b of e.song.bars) {
    const x = xOf(b) - 8;
    if (x < gutter || x > w - 12) continue;
    g.fillStyle = 'rgba(255,255,255,0.28)';
    g.fillRect(x, staves[0].bottom - sp * 4, 1.2, staves[1].bottom - staves[0].bottom + sp * 4);
  }

  // fade the area behind the labels
  const ry = sp * 0.55;
  const rx = sp * 0.72;
  for (const st of staves) {
    const yOf = (m: number) => st.bottom - (step(m) - st.base) * (sp / 2);
    for (const n of e.song.notes) {
      if (n.hand !== st.hand) continue;
      const x = xOf(n.start);
      const xe = xOf(n.start + n.dur);
      if (xe < gutter - 10 || x > w + 20) continue;
      const y = yOf(n.midi);
      const color = noteColor(n.midi, n.hand, s.colors);
      const active = n.start <= beat && beat < n.start + n.dur;
      const status = e.status[n.id];
      const dim = e.mode !== 'watch' && e.hands !== 'both' && e.hands !== n.hand;
      const isExp = expected.has(n.id);

      g.save();
      g.globalAlpha = (dim ? 0.3 : x < gutter ? Math.max(0, (x - gutter + 60) / 60) : 1) * (e.outsideLoop(n) ? 0.3 : 1);
      // duration trail
      g.fillStyle = rgba(color, active ? 0.42 : 0.18);
      g.beginPath();
      g.roundRect(x, y - ry * 0.55, Math.max(0, xe - x - 6), ry * 1.1, ry * 0.55);
      g.fill();

      // ledger lines
      g.fillStyle = 'rgba(255,255,255,0.45)';
      const rel = step(n.midi) - st.base;
      for (let l = -2; l >= rel; l -= 2) g.fillRect(x - rx * 1.5, st.bottom - l * (sp / 2), rx * 3, 1.2);
      for (let l = 10; l <= rel; l += 2) g.fillRect(x - rx * 1.5, st.bottom - l * (sp / 2), rx * 3, 1.2);

      // sharp sign
      if (isBlack(n.midi)) {
        g.fillStyle = 'rgba(255,255,255,0.9)';
        g.font = `700 ${Math.round(sp * 1.5)}px ${FONT}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('♯', x - rx * 2.1, y);
      }

      // note head
      if (active || isExp) {
        g.shadowColor = color;
        g.shadowBlur = 16 + (isExp ? 8 * Math.sin(c.time * 7) : 0);
      }
      g.beginPath();
      g.ellipse(x, y, rx * (active ? 1.15 : 1), ry * (active ? 1.15 : 1), -0.28, 0, Math.PI * 2);
      g.fillStyle = status === MISSED ? '#8a8aa0' : color;
      g.fill();
      g.shadowBlur = 0;
      if (status === HIT) {
        g.strokeStyle = '#fff';
        g.lineWidth = 2;
        g.stroke();
      }
      // stem (shows the beat feel without needing to read note shapes)
      if (n.dur < 4) {
        const up = rel < 4;
        g.fillStyle = color;
        if (up) g.fillRect(x + rx * 0.9, y - sp * 3.2, 1.6, sp * 3.2);
        else g.fillRect(x - rx * 0.95, y, 1.6, sp * 3.2);
      }
      const name = noteLabel(n.midi, s.names);
      if (name) {
        g.fillStyle = 'rgba(10,8,28,0.9)';
        g.font = `800 ${Math.round(sp * (name.length > 2 ? 0.7 : 0.95))}px ${FONT}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(name.replace('♯', ''), x, y + 0.5);
      }
      if (s.showFingers && !dim) {
        g.fillStyle = 'rgba(255,255,255,0.8)';
        g.font = `700 ${Math.round(sp * 1.05)}px ${FONT}`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const fy = st.hand === 'R' ? Math.min(y, st.bottom - sp * 4) - sp * 1.6 : Math.max(y, st.bottom) + sp * 1.6;
        g.fillText(String(n.finger), x, fy);
      }
      g.restore();
    }
  }

  // play line
  const pulse = e.waiting ? 0.65 + 0.35 * Math.sin(c.time * 6) : 0.75;
  g.fillStyle = `rgba(235,225,255,${pulse})`;
  g.fillRect(nowX - 1, staves[0].bottom - sp * 6, 2, staves[1].bottom - staves[0].bottom + sp * 8);
}
