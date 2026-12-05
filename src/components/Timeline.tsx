import { useRef } from 'react';
import type { Engine } from '../engine/engine.ts';

/** Song progress with bar ticks. Drag to jump; in loop mode, drag the golden handles to choose the part. */
export function Timeline({ engine, beat, loopOn, loopA, loopB, onLoopChange }: {
  engine: Engine;
  beat: number;
  loopOn: boolean;
  loopA: number;
  loopB: number;
  onLoopChange: (a: number, b: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const drag = useRef<'seek' | 'a' | 'b' | null>(null);
  const len = engine.song.length;
  const bars = engine.song.bars;
  const pct = (b: number) => `${Math.max(0, Math.min(1, b / len)) * 100}%`;

  const beatAt = (clientX: number) => {
    // measure the track itself: the outer box has padding, and the marks are placed on the track
    const r = trackRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * len;
  };
  const snap = (b: number) => {
    let best = bars[0];
    for (const x of [...bars, len]) if (Math.abs(x - b) < Math.abs(best - b)) best = x;
    return best;
  };

  const down = (e: React.PointerEvent) => {
    const b = beatAt(e.clientX);
    if (loopOn) {
      const da = Math.abs(b - loopA);
      const db = Math.abs(b - loopB);
      const near = (len / (trackRef.current!.clientWidth || 1)) * (e.pointerType === 'mouse' ? 14 : 28);
      if (Math.min(da, db) < near) drag.current = da < db ? 'a' : 'b';
      else drag.current = 'seek';
    } else drag.current = 'seek';
    ref.current!.setPointerCapture(e.pointerId);
    move(e);
  };
  const move = (e: React.PointerEvent) => {
    if (!drag.current) return;
    const b = beatAt(e.clientX);
    if (drag.current === 'seek') {
      const s = snap(b);
      const wasPlaying = engine.playing;
      engine.seek(loopOn ? Math.max(loopA, Math.min(loopB - 0.5, s)) : s);
      if (wasPlaying) engine.play();
    } else if (drag.current === 'a') {
      const s = snap(b);
      if (s < loopB - 0.5) onLoopChange(s, loopB);
    } else {
      const s = snap(b);
      if (s > loopA + 0.5) onLoopChange(loopA, s);
    }
  };
  const up = () => (drag.current = null);

  return (
    <div className="timeline" ref={ref} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      <div className="tl-track" ref={trackRef}>
        {bars.map((b, i) => (
          <i key={i} className="tl-tick" style={{ left: pct(b) }} />
        ))}
        <div className="tl-fill" style={{ width: pct(Math.max(0, beat)) }} />
        {loopOn && (
          <>
            <div className="tl-loop" style={{ left: pct(loopA), width: `calc(${pct(loopB)} - ${pct(loopA)})` }} />
            <span className="tl-handle" style={{ left: pct(loopA) }} />
            <span className="tl-handle" style={{ left: pct(loopB) }} />
          </>
        )}
        <span className="tl-head" style={{ left: pct(Math.max(0, beat)) }} />
      </div>
    </div>
  );
}
