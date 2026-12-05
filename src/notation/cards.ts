import { HIT, MISSED } from '../engine/engine.ts';
import { noteLabel } from '../music/theory.ts';
import type { Hand } from '../music/types.ts';
import { HAND_COLORS, HAND_NAMES, noteColor, rgba, shade } from '../theme.ts';
import { FONT, fingerBadge, pill, type DrawCtx } from './common.ts';

/**
 * "Note bubbles": big friendly bubbles with the letter of each note,
 * sliding toward a line. Higher notes sit higher, so you can see the tune's shape.
 */
export function drawCards(c: DrawCtx) {
  const { g, w, h, engine: e, settings: s } = c;
  const spb = e.spb();
  const pps = Math.max(110, w / 7.5);
  const ppb = pps * spb;
  const nowX = Math.round(w * 0.2);
  const beat = e.beat;
  const xOf = (b: number) => nowX + (b - beat) * ppb;

  const hands: Hand[] = ['R', 'L'];
  const laneH = h / 2;
  const expected = new Set(e.expected().map((n) => n.id));

  // bar lines
  for (const b of e.song.bars) {
    const x = xOf(b);
    if (x < -2 || x > w + 2) continue;
    g.fillStyle = 'rgba(255,255,255,0.06)';
    g.fillRect(x, 8, 1, h - 16);
  }

  hands.forEach((hand, li) => {
    const top = li * laneH;
    const notes = e.song.notes.filter((n) => n.hand === hand);
    if (notes.length === 0) return;
    const dim = e.mode !== 'watch' && e.hands !== 'both' && e.hands !== hand;
    let lo = 127;
    let hi = 0;
    for (const n of notes) {
      lo = Math.min(lo, n.midi);
      hi = Math.max(hi, n.midi);
    }
    const span = Math.max(7, hi - lo);
    const bubbleH = Math.max(26, Math.min(54, laneH * 0.3));
    const yOf = (m: number) => top + laneH * 0.16 + (1 - (m - lo) / span) * (laneH * 0.68 - bubbleH) + bubbleH / 2;

    // lane title
    g.fillStyle = rgba(HAND_COLORS[hand], dim ? 0.3 : 0.75);
    g.font = `700 12px ${FONT}`;
    g.textAlign = 'left';
    g.textBaseline = 'top';
    g.fillText(HAND_NAMES[hand].toUpperCase(), 14, top + 10);
    if (li === 0) {
      g.fillStyle = 'rgba(255,255,255,0.06)';
      g.fillRect(0, laneH, w, 1);
    }

    for (const n of notes) {
      const x0 = xOf(n.start);
      const x1 = xOf(n.start + n.dur);
      if (x1 < -40 || x0 > w + 40) continue;
      const color = noteColor(n.midi, n.hand, s.colors);
      const y = yOf(n.midi);
      const active = n.start <= beat && beat < n.start + n.dur;
      const st = e.status[n.id];
      const past = x1 < nowX;
      const bw = Math.max(bubbleH, x1 - x0 - 6);
      const scale = active || expected.has(n.id) ? 1.12 : 1;
      const bh = bubbleH * scale;

      g.save();
      g.globalAlpha = (dim ? 0.3 : past ? Math.max(0.15, 1 - (nowX - x1) / 200) : 1) * (e.outsideLoop(n) ? 0.3 : 1);
      if (active || expected.has(n.id)) {
        g.shadowColor = color;
        g.shadowBlur = 24 + (expected.has(n.id) ? 10 * Math.sin(c.time * 7) : 0);
      }
      const grad = g.createLinearGradient(x0, y - bh / 2, x0, y + bh / 2);
      grad.addColorStop(0, shade(color, 0.25));
      grad.addColorStop(1, shade(color, -0.15));
      g.fillStyle = st === MISSED ? 'rgba(140,140,160,0.4)' : grad;
      pill(g, x0, y - bh / 2, bw, bh, bh / 2);
      g.fill();
      g.shadowBlur = 0;
      if (st === HIT) {
        g.lineWidth = 2.5;
        g.strokeStyle = '#fff';
        g.stroke();
      }
      const name = noteLabel(n.midi, s.names) || '•';
      g.fillStyle = 'rgba(12,10,30,0.88)';
      g.font = `800 ${Math.round(bh * 0.5)}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(name, x0 + bh / 2, y + 1);
      if (s.showFingers) {
        const r = bh * 0.27;
        fingerBadge(g, x0 + bh * 0.08, y - bh / 2 + r * 0.2, r, n.finger, shade(color, 0.3));
      }
      g.restore();
    }
  });

  // the play line
  const pulse = e.waiting ? 0.65 + 0.35 * Math.sin(c.time * 6) : 0.7;
  const grad = g.createLinearGradient(nowX - 30, 0, nowX + 4, 0);
  grad.addColorStop(0, 'rgba(190,170,255,0)');
  grad.addColorStop(1, `rgba(190,170,255,${0.22 * pulse})`);
  g.fillStyle = grad;
  g.fillRect(nowX - 30, 0, 34, h);
  g.fillStyle = `rgba(235,225,255,${pulse})`;
  g.fillRect(nowX, 0, 2, h);
}
