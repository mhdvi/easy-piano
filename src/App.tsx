import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useState } from 'react';
import { piano } from './audio/piano.ts';
import { Library, Logo } from './components/Library.tsx';
import { Player } from './components/Player.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import type { Song } from './music/types.ts';
import { getSong } from './songs/index.ts';
import { useSettings } from './state/store.ts';
import { useMySongs } from './songs/mySongs.ts';
import { keepScreenOn } from './wakeLock.ts';

// Handy for testing: ?quality=battery|balanced|high
const q = new URLSearchParams(location.search).get('quality');
if (q === 'high' || q === 'balanced' || q === 'battery') useSettings.getState().set({ quality: q });
const m = new URLSearchParams(location.search).get('mode');
if (m === 'watch' || m === 'wait' || m === 'flow') useSettings.getState().set({ mode: m });
const v = new URLSearchParams(location.search).get('view');
if (v === 'falling' || v === 'cards' || v === 'sheet') useSettings.getState().set({ notation: v });

export function App() {
  const [song, setSong] = useState<Song | null>(() => {
    const id = new URLSearchParams(location.search).get('song');
    return id ? getSong(id) ?? null : null;
  });
  const [playKey, setPlayKey] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const welcomed = useSettings((s) => s.welcomed) || /[?&](skipintro|song=)/.test(location.search);
  const [loaded, setLoaded] = useState(0);
  const keepAwake = useSettings((s) => s.keepAwake);
  useEffect(() => keepScreenOn(keepAwake), [keepAwake]);
  // the player's own songs (from MIDI files), kept in this browser
  useEffect(() => void useMySongs.getState().load(), []);

  // Audio can only start after a user gesture; load the piano on the first touch anywhere.
  useEffect(() => {
    const start = () => {
      void piano.load((p) => setLoaded(p));
      window.removeEventListener('pointerdown', start);
      window.removeEventListener('keydown', start);
    };
    window.addEventListener('pointerdown', start);
    window.addEventListener('keydown', start);
    return () => {
      window.removeEventListener('pointerdown', start);
      window.removeEventListener('keydown', start);
    };
  }, []);

  const start = useCallback((s: Song) => {
    void piano.load((p) => setLoaded(p));
    setSong(s);
    setPlayKey((k) => k + 1);
  }, []);
  const exit = useCallback(() => setSong(null), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);

  return (
    <div className={`app ${song ? 'playing' : ''}`}>
      <Aurora />
      <AnimatePresence mode="wait">
        {song ? (
          <Player key={`${song.id}-${playKey}`} song={song} onExit={exit} onSwitchSong={start} />
        ) : (
          <Library key="library" onStart={start} onOpenSettings={openSettings} />
        )}
      </AnimatePresence>
      <AnimatePresence>{settingsOpen && !song && <SettingsPanel onClose={() => setSettingsOpen(false)} inPlayer={false} midiDevices={[]} />}</AnimatePresence>
      <AnimatePresence>{!welcomed && <Welcome progress={loaded} />}</AnimatePresence>
      <RotateHint />
    </div>
  );
}

function Aurora() {
  return (
    <div className="aurora" aria-hidden>
      <span className="a1" />
      <span className="a2" />
      <span className="a3" />
      <div className="grain" />
    </div>
  );
}

function Welcome({ progress }: { progress: number }) {
  const set = useSettings((s) => s.set);
  const points = [
    ['Follow the hands', 'Glowing 3D hands show exactly which finger goes where.'],
    ['Take your time', 'The music waits for you. No reading music, no theory.'],
    ['Play anything', 'Tap the screen, use your keyboard, a MIDI keyboard, or your own piano.'],
  ];
  return (
    <motion.div className="welcome" initial={{ opacity: 1 }} exit={{ opacity: 0, scale: 1.04 }} transition={{ duration: 0.5 }}>
      <motion.div className="welcome-inner" initial={{ opacity: 0, y: 30 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}>
        <motion.div initial={{ scale: 0.4, rotate: -20, opacity: 0 }} animate={{ scale: 1, rotate: 0, opacity: 1 }} transition={{ type: 'spring', stiffness: 160, damping: 12, delay: 0.15 }}>
          <Logo size={78} />
        </motion.div>
        <h1>
          Play beautiful music.
          <br />
          <em>Starting today.</em>
        </h1>
        <div className="welcome-points">
          {points.map(([t, d], i) => (
            <motion.div key={t} className="wp" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.45 + i * 0.12 }}>
              <b>{t}</b>
              <span>{d}</span>
            </motion.div>
          ))}
        </div>
        <motion.button
          className="cta"
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.85 }}
          whileHover={{ scale: 1.03 }}
          whileTap={{ scale: 0.97 }}
          onClick={() => {
            void piano.load();
            set({ welcomed: true });
          }}
        >
          Let&apos;s play
        </motion.button>
        {progress > 0 && progress < 1 && <div className="load-bar" style={{ ['--p' as string]: progress }} />}
      </motion.div>
    </motion.div>
  );
}

function RotateHint() {
  return (
    <div className="rotate-hint">
      <div className="phone" />
      <p>Turn your device sideways</p>
      <small>The piano needs the room</small>
    </div>
  );
}
