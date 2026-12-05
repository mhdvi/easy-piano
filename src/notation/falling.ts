import { HIT, MISSED } from '../engine/engine.ts';
import { isBlack, keyPos, noteLabel } from '../music/theory.ts';
import { noteColor, rgba, shade } from '../theme.ts';
import { FONT, fingerBadge, pill, type DrawCtx } from './common.ts';

/** Bars fall toward the keys they belong to; the bottom of the canvas is the back edge of the keyboard. */
export function drawFalling(c: DrawCtx) {
  const { g, h, engine: e, map, settings: s } = c;
  const spb = e.spb();
  const lookSecs = Math.max(2.4, Math.min(4.2, h / 110));
  const ppb = (h / lookSecs) * spb;
  const beat = e.beat;
  const yOf = (b: number) => h - (b - beat) * ppb;

  // lanes
  g.save();
  for (let m = map.lo; m <= map.hi; m++) {
    const k = keyPos(m);
    const x = map.a * k + map.b;
    if (isBlack(m)) {
      g.fillStyle = 'rgba(0,0,0,0.16)';
      g.fillRect(x - map.a * 0.3, 0, map.a * 0.6, h);
    } else {
      const pc = m % 12;
      g.fillStyle = pc === 0 ? 'rgba(255,255,255,0.09)' : pc === 5 ? 'rgba(255,255,255,0.05)' : 'rgba(255,255,255,0.025)';
      g.fillRect(x - map.a * 0.5, 0, 1, h);
    }
  }

  // bar lines
  g.font = `600 11px ${FONT}`;
  g.textAlign = 'left';
  g.textBaseline = 'bottom';
  const bars = e.song.bars;
  const left = map.a * (map.kLo - 0.5) + map.b;
  const right = map.a * (map.kHi + 0.5) + map.b;
  for (let i = 0; i < bars.length; i++) {
    const y = yOf(bars[i]);
    if (y < -10 || y > h + 2) continue;
    g.fillStyle = 'rgba(255,255,255,0.07)';
    g.fillRect(left, y, right - left, 1);
    g.fillStyle = 'rgba(255,255,255,0.25)';
    g.fillText(String(i + (e.song.pickup ? 0 : 1)), left + 6, y - 3);
  }

  // loop region
  if (e.loopOn) {
    const ya = yOf(e.loopA);
    const yb = yOf(e.loopB);
    g.fillStyle = 'rgba(255,207,92,0.06)';
    g.fillRect(left, Math.max(0, yb), right - left, Math.min(h, ya) - Math.max(0, yb));
    g.fillStyle = 'rgba(255,207,92,0.7)';
    if (yb > 0 && yb < h) g.fillRect(left, yb, right - left, 2);
  }

  // notes
  const maxAhead = beat + lookSecs / spb + 0.1;
  const expected = new Set(e.expected().map((n) => n.id));
  const labelSize = Math.max(11, Math.min(18, map.a * 0.42));
  for (const n of e.song.notes) {
    if (n.start > maxAhead) break;
    const end = n.start + n.dur;
    if (end < beat - 0.02) continue;
    if (n.midi < map.lo || n.midi > map.hi) continue;
    const black = isBlack(n.midi);
    const cx = map.a * keyPos(n.midi) + map.b;
    const bw = map.a * (black ? 0.6 : 0.84);
    const yBottom = Math.min(h, yOf(n.start));
    const yTop = yOf(end) + 2;
    if (yBottom - yTop < 2) continue;
    const color = noteColor(n.midi, n.hand, s.colors);
    const user = e.isUserNote(n) || e.mode === 'watch';
    const active = n.start <= beat && beat < end;
    const st = e.status[n.id];
    const isExpected = expected.has(n.id);

    g.save();
    g.globalAlpha = (user ? 1 : 0.38) * (e.outsideLoop(n) ? 0.3 : 1);
    if (active || isExpected) {
      g.shadowColor = color;
      g.shadowBlur = isExpected ? 18 + 10 * Math.sin(c.time * 7) : 22;
    }
    const grad = g.createLinearGradient(0, yTop, 0, yBottom);
    grad.addColorStop(0, shade(color, -0.35));
    grad.addColorStop(1, active ? shade(color, 0.35) : color);
    g.fillStyle = st === MISSED ? 'rgba(150,150,170,0.35)' : grad;
    pill(g, cx - bw / 2, yTop, bw, yBottom - yTop, Math.min(bw * 0.32, 10));
    g.fill();
    g.shadowBlur = 0;
    // glassy highlight
    g.fillStyle = 'rgba(255,255,255,0.18)';
    pill(g, cx - bw / 2 + 2, yTop + 2, bw * 0.28, Math.max(0, yBottom - yTop - 4), 6);
    g.fill();
    if (st === HIT) {
      g.strokeStyle = 'rgba(255,255,255,0.9)';
      g.lineWidth = 2;
      pill(g, cx - bw / 2, yTop, bw, yBottom - yTop, Math.min(bw * 0.32, 10));
      g.stroke();
    }

    // labels at the bottom of the bar
    const room = yBottom - yTop;
    let ly = yBottom - 4;
    const name = noteLabel(n.midi, s.names);
    if (name && room > labelSize + 4) {
      g.fillStyle = black ? '#fff' : 'rgba(10,8,30,0.85)';
      g.font = `800 ${Math.round(labelSize * (black ? 0.8 : 1))}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'bottom';
      g.fillText(name, cx, ly);
      ly -= labelSize + 4;
    }
    if (s.showFingers && user && room > labelSize * 2.6) {
      const r = Math.min(bw * 0.38, labelSize * 0.72);
      fingerBadge(g, cx, ly - r, r, n.finger, '#ffffff');
    }
    g.restore();
  }

  // the "now" glow at the bottom
  const pulse = e.waiting ? 0.6 + 0.4 * Math.sin(c.time * 6) : 0.5;
  const glow = g.createLinearGradient(0, h - 26, 0, h);
  glow.addColorStop(0, 'rgba(180,160,255,0)');
  glow.addColorStop(1, `rgba(190,170,255,${0.35 * pulse})`);
  g.fillStyle = glow;
  g.fillRect(left, h - 26, right - left, 26);
  g.restore();
}

export { rgba };
