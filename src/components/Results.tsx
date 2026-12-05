import { motion } from 'framer-motion';
import { useEffect, useRef } from 'react';
import type { Stats } from '../engine/engine.ts';
import type { Song } from '../music/types.ts';
import { IconBack, IconPlay, IconRestart, IconStar } from './Icons.tsx';

const TITLES = [
  ['You did it!', 'Every song starts like this. Try once more and watch it grow.'],
  ['Nicely played!', 'You are getting the hang of it.'],
  ['Beautiful!', 'That sounded really good.'],
  ['Wow, wonderful!', 'You played it like a real pianist.'],
];

export function Results({ song, stats, next, onAgain, onNext, onExit }: {
  song: Song;
  stats: Stats;
  next: Song | null;
  onAgain: () => void;
  onNext: () => void;
  onExit: () => void;
}) {
  const confetti = useRef<HTMLCanvasElement>(null);
  const watched = stats.mode === 'watch';
  const [title, sub] = watched ? ['Now it’s your turn', 'You have seen how it goes. Ready to try it yourself?'] : TITLES[stats.stars];

  useEffect(() => {
    if (watched || stats.stars < 2) return;
    const c = confetti.current!;
    const g = c.getContext('2d')!;
    const dpr = window.devicePixelRatio || 1;
    c.width = c.clientWidth * dpr;
    c.height = c.clientHeight * dpr;
    g.scale(dpr, dpr);
    const W = c.clientWidth;
    const H = c.clientHeight;
    const colors = [...song.palette, '#38e1ff', '#ff5cae', '#ffffff'];
    const parts = Array.from({ length: 160 }, () => ({
      x: W / 2 + (Math.random() - 0.5) * 120,
      y: H * 0.35,
      vx: (Math.random() - 0.5) * 14,
      vy: -Math.random() * 14 - 4,
      r: Math.random() * Math.PI,
      vr: (Math.random() - 0.5) * 0.4,
      s: 5 + Math.random() * 7,
      c: colors[Math.floor(Math.random() * colors.length)],
    }));
    let raf = 0;
    let t = 0;
    const tick = () => {
      t++;
      g.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.vy += 0.35;
        p.vx *= 0.99;
        p.x += p.vx;
        p.y += p.vy;
        p.r += p.vr;
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.r);
        g.globalAlpha = Math.max(0, 1 - t / 180);
        g.fillStyle = p.c;
        g.fillRect(-p.s / 2, -p.s / 4, p.s, p.s / 2);
        g.restore();
      }
      if (t < 190) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [song, stats, watched]);

  return (
    <motion.div className="results-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <canvas ref={confetti} className="confetti" />
      <motion.div
        className="results"
        initial={{ scale: 0.85, opacity: 0, y: 30 }}
        animate={{ scale: 1, opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 240, damping: 22 }}
        style={{ ['--c1' as string]: song.palette[0], ['--c2' as string]: song.palette[2] }}
      >
        {!watched && (
          <div className="res-stars">
            {[1, 2, 3].map((i) => (
              <motion.span
                key={i}
                className={i <= stats.stars ? 'on' : ''}
                initial={{ scale: 0, rotate: -40 }}
                animate={{ scale: 1, rotate: 0 }}
                transition={{ delay: 0.25 + i * 0.18, type: 'spring', stiffness: 380, damping: 14 }}
              >
                <IconStar size={i === 2 ? 64 : 50} filled={i <= stats.stars} />
              </motion.span>
            ))}
          </div>
        )}
        <h2>{title}</h2>
        <p>{sub}</p>
        {!watched && (
          <div className="res-stats">
            <div>
              <b>{Math.round(stats.accuracy * 100)}%</b>
              <span>{stats.mode === 'wait' ? 'right first time' : 'accuracy'}</span>
            </div>
            <div>
              <b>{stats.bestStreak}</b>
              <span>notes in a row</span>
            </div>
            <div>
              <b>
                {stats.hits}/{stats.total}
              </b>
              <span>notes played</span>
            </div>
          </div>
        )}
        <div className="res-actions">
          <button className="btn ghost" onClick={onExit}>
            <IconBack size={18} /> Songs
          </button>
          <button className="btn" onClick={onAgain}>
            <IconRestart size={18} /> {watched ? 'Watch again' : 'Play again'}
          </button>
          {next && (
            <button className="btn primary" onClick={onNext}>
              <IconPlay size={18} /> {watched ? 'I’ll try it' : `Next: ${next.title}`}
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
