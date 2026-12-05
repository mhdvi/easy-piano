import { motion } from 'framer-motion';
import { useState, type ReactElement } from 'react';
import type { Song } from '../music/types.ts';
import { LEVEL_NAMES, songSeconds } from '../songs/index.ts';
import { useProgress, useSettings, type PracticeMode } from '../state/store.ts';
import { SongArt } from './SongArt.tsx';
import { IconClose, IconEdit, IconEye, IconHourglass, IconMic, IconPlay, IconStar, IconTrash, IconWave } from './Icons.tsx';
import { LevelDots, Segmented, Slider, Toggle, speedLabel } from './ui.tsx';

const MODES: { value: PracticeMode; title: string; text: string; icon: ReactElement }[] = [
  { value: 'watch', title: 'Watch first', text: 'The hands play it for you. Just watch and listen.', icon: <IconEye /> },
  { value: 'wait', title: 'Wait for me', text: 'The music pauses until you press the right key. No rush.', icon: <IconHourglass /> },
  { value: 'flow', title: 'Play along', text: 'The music keeps going. Keep up and earn stars.', icon: <IconWave /> },
];

export function SongSheet({
  song,
  onClose,
  onStart,
  mine = false,
  onEdit,
  onRemove,
}: {
  song: Song;
  onClose: () => void;
  onStart: (s: Song) => void;
  /** one of the player's own songs: it can be changed or removed */
  mine?: boolean;
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  const s = useSettings();
  const [sure, setSure] = useState(false);
  const best = useProgress((p) => p.songs[song.id]);
  const hasLeft = song.notes.some((n) => n.hand === 'L');

  return (
    <motion.div className="sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div
        className="sheet"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, y: 40, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 30, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 260, damping: 28 }}
        style={{ ['--c1' as string]: song.palette[0], ['--c2' as string]: song.palette[2] }}
      >
        <div className="sheet-art">
          <SongArt song={song} className="sheet-art-svg" />
          <div className="sheet-art-text">
            <span className="eyebrow">{song.mood}</span>
            <h2 dir="auto">{song.title}</h2>
            <span dir="auto">{song.composer}</span>
            <p>{song.blurb}</p>
            <div className="sheet-meta">
              <LevelDots level={song.level} /> {LEVEL_NAMES[song.level]}
              <span className="dot-sep">·</span>
              {Math.round(songSeconds(song, s.speed))} seconds
              {best && best.stars > 0 && (
                <>
                  <span className="dot-sep">·</span>
                  <span className="sheet-stars">
                    {[1, 2, 3].map((i) => (
                      <IconStar key={i} size={14} filled={i <= best.stars} />
                    ))}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="sheet-body">
          <button className="icon-btn sheet-close" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
          <h3>How would you like to play?</h3>
          <div className="mode-grid">
            {MODES.map((m, i) => (
              <motion.button
                key={m.value}
                className={`mode-card ${s.mode === m.value ? 'on' : ''}`}
                onClick={() => s.set({ mode: m.value })}
                initial={{ opacity: 0, y: 12 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.08 + i * 0.06 }}
                whileTap={{ scale: 0.97 }}
              >
                <span className="mode-icon">{m.icon}</span>
                <strong>{m.title}</strong>
                <small>{m.text}</small>
              </motion.button>
            ))}
          </div>

          <div className="sheet-row">
            <span className="row-label">Hands</span>
            <Segmented
              value={hasLeft ? s.hands : 'R'}
              onChange={(v) => s.set({ hands: v })}
              options={[
                { value: 'both', label: 'Both hands' },
                { value: 'R', label: 'Right only' },
                { value: 'L', label: 'Left only' },
              ]}
            />
          </div>
          {s.hands !== 'both' && s.mode !== 'watch' && (
            <Toggle checked={s.otherHandPlays} onChange={(v) => s.set({ otherHandPlays: v })} label="Play the other hand for me" />
          )}
          <Slider label="Speed" value={s.speed} min={0.3} max={1.2} step={0.05} onChange={(v) => s.set({ speed: v })} format={speedLabel} />
          {s.mode !== 'watch' && (
            <Toggle
              checked={s.listen}
              onChange={(v) => s.set({ listen: v })}
              label={
                <span className="with-icon">
                  <IconMic size={16} /> I have a real piano: listen to me
                </span>
              }
              hint="Uses the microphone to hear which key you play. Screen, computer keys and MIDI keyboards always work."
            />
          )}

          <motion.button className="cta" onClick={() => onStart(song)} whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}>
            <IconPlay size={20} /> Let&apos;s play
          </motion.button>
          {mine && (
            <div className="my-song-actions">
              <button className="btn ghost" onClick={onEdit}>
                <IconEdit size={17} /> Change parts
              </button>
              <button className={`btn ghost ${sure ? 'danger' : ''}`} onClick={() => (sure ? onRemove?.() : setSure(true))} onBlur={() => setSure(false)}>
                <IconTrash size={17} /> {sure ? 'Tap again to remove' : 'Remove'}
              </button>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
