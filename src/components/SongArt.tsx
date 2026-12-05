import { memo, useId, useMemo } from 'react';
import type { Song } from '../music/types.ts';

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function rand(seed: number) {
  let t = seed;
  return () => {
    t = (t + 0x6d2b79f5) | 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generative cover art: soft colour fields plus the real shape of the song's melody as a glowing ribbon. */
export const SongArt = memo(function SongArt({ song, className }: { song: Song; className?: string }) {
  // Every picture needs its own gradient names: the same song can be on screen twice (featured
  // card and shelf), and duplicate SVG ids make mobile browsers flicker or draw the wrong fill.
  const id = 'art' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const { blobs, path, dots } = useMemo(() => {
    const r = rand(hash(song.id));
    const blobs = song.palette.map((c, i) => ({
      c,
      x: 20 + r() * 60,
      y: 15 + r() * 70,
      s: 45 + r() * 35 + i * 6,
    }));
    const mel = song.notes.filter((n) => n.hand === 'R').slice(0, 28);
    let lo = 127;
    let hi = 0;
    for (const n of mel) {
      lo = Math.min(lo, n.midi);
      hi = Math.max(hi, n.midi);
    }
    const span = Math.max(5, hi - lo);
    const t0 = mel[0]?.start ?? 0;
    const t1 = mel[mel.length - 1] ? mel[mel.length - 1].start + mel[mel.length - 1].dur : 1;
    const pts = mel.map((n) => [8 + ((n.start - t0) / (t1 - t0)) * 84, 72 - ((n.midi - lo) / span) * 34] as const);
    let d = '';
    pts.forEach(([x, y], i) => {
      if (i === 0) d = `M${x.toFixed(2)},${y.toFixed(2)}`;
      else {
        const [px, py] = pts[i - 1];
        const mx = (px + x) / 2;
        d += ` C${mx.toFixed(2)},${py.toFixed(2)} ${mx.toFixed(2)},${y.toFixed(2)} ${x.toFixed(2)},${y.toFixed(2)}`;
      }
    });
    return { blobs, path: d, dots: pts };
  }, [song]);

  return (
    <svg className={className} viewBox="0 0 100 100" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <defs>
        {blobs.map((b, i) => (
          <radialGradient key={i} id={`${id}-g${i}`}>
            <stop offset="0%" stopColor={b.c} stopOpacity="0.95" />
            <stop offset="100%" stopColor={b.c} stopOpacity="0" />
          </radialGradient>
        ))}
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#15112e" />
          <stop offset="100%" stopColor="#0a0817" />
        </linearGradient>
        <linearGradient id={`${id}-line`} x1="0" x2="1">
          <stop offset="0%" stopColor="#fff" stopOpacity="0.15" />
          <stop offset="50%" stopColor="#fff" stopOpacity="0.95" />
          <stop offset="100%" stopColor="#fff" stopOpacity="0.2" />
        </linearGradient>
        <filter id={`${id}-glow`} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
      </defs>
      <rect width="100" height="100" fill={`url(#${id}-bg)`} />
      {blobs.map((b, i) => (
        <circle key={i} cx={b.x} cy={b.y} r={b.s} fill={`url(#${id}-g${i})`} opacity={0.75} className="art-blob" style={{ animationDelay: `${-i * 4}s` }} />
      ))}
      {/* faint keyboard at the bottom */}
      {Array.from({ length: 15 }, (_, i) => (
        <rect key={i} x={i * 6.8 + 0.4} y={88} width={6} height={14} rx={0.8} fill="#fff" opacity={0.08} />
      ))}
      <path d={path} stroke={blobs[0].c} strokeWidth={2.6} fill="none" filter={`url(#${id}-glow)`} opacity={0.9} />
      <path d={path} stroke={`url(#${id}-line)`} strokeWidth={0.9} fill="none" />
      {dots.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={0.9} fill="#fff" opacity={0.8} />
      ))}
    </svg>
  );
});
