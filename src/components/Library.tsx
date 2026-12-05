import { AnimatePresence, motion, useMotionValue, useSpring, useTransform } from 'framer-motion';
import { memo, useMemo, useRef, useState, type DragEvent, type PointerEvent as RPointerEvent } from 'react';
import { LEVEL_NAMES, SONGS, songSeconds } from '../songs/index.ts';
import type { Song } from '../music/types.ts';
import { streakCount, useProgress, useSettings } from '../state/store.ts';
import { SongArt } from './SongArt.tsx';
import { IconFlame, IconSearch, IconSettings, IconStar, IconClose, IconPlus, IconMic } from './Icons.tsx';
import { useMySongs, type MySongRecord } from '../songs/mySongs.ts';
import { ImportSheet } from './ImportSheet.tsx';
import { RecordSheet } from './RecordSheet.tsx';
import { LevelDots } from './ui.tsx';
import { SongSheet } from './SongSheet.tsx';

function fmtTime(s: number) {
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return m ? `${m}:${String(r).padStart(2, '0')}` : `${r}s`;
}

function greeting(): string {
  const h = new Date().getHours();
  if (h < 5) return 'Late night practice';
  if (h < 12) return 'Good morning';
  if (h < 18) return 'Good afternoon';
  return 'Good evening';
}

const FILTERS = ['All', 'My songs', 'First steps', 'Classical', 'Lullabies & folk'] as const;
const MIDI_FILE = /\.(mid|midi|kar|rmi)$/i;

// Phones and tablets: no 3D tilt or hover effects (they only cost battery and can flicker).
const TOUCH = typeof matchMedia !== 'undefined' && matchMedia('(hover: none), (pointer: coarse)').matches;

// Memoised so the piano loading progress (which updates the app many times) does not redraw the shelves.
export const Library = memo(function Library({ onStart, onOpenSettings }: { onStart: (song: Song) => void; onOpenSettings: () => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>('All');
  const [open, setOpen] = useState<Song | null>(() => SONGS.find((x) => x.id === new URLSearchParams(location.search).get('open')) ?? null);
  const progress = useProgress((s) => s.songs);
  const streak = streakCount(useProgress((s) => s.streakDays));
  const mySongs = useMySongs((s) => s.songs);
  const myRecords = useMySongs((s) => s.records);
  const removeMySong = useMySongs((s) => s.remove);

  // ---- adding songs from MIDI files ----
  const [importing, setImporting] = useState<{ file?: { name: string; data: ArrayBuffer }; record?: MySongRecord; recorded?: boolean } | null>(null);
  const [recording, setRecording] = useState(false);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    setImporting({ file: { name: f.name, data: await f.arrayBuffer() } });
  };
  const hasFile = (e: DragEvent) => [...e.dataTransfer.items].some((i) => i.kind === 'file');
  const onDragOver = (e: DragEvent) => {
    if (!hasFile(e)) return;
    e.preventDefault();
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const files = [...e.dataTransfer.files];
    void importFile(files.find((f) => MIDI_FILE.test(f.name)) ?? files[0]);
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...mySongs, ...SONGS].filter(
      (s) =>
        (filter === 'All' || s.tags.includes(filter)) &&
        (!q || s.title.toLowerCase().includes(q) || s.composer.toLowerCase().includes(q) || s.mood.toLowerCase().includes(q)),
    );
  }, [query, filter, mySongs]);

  const showShelves = filter === 'All' && !query.trim();
  const featured = useMemo(() => {
    // the first song not yet mastered, in order of difficulty
    return SONGS.find((s) => (progress[s.id]?.stars ?? 0) < 3) ?? SONGS[0];
  }, [progress]);

  const mine = { title: 'My songs', sub: mySongs.length ? 'Kept on this device' : 'Add any song from a MIDI file. It stays on this device.', songs: mySongs, add: true };
  const shelves: { title: string; sub: string; songs: Song[]; add?: boolean }[] = showShelves
    ? [
        ...(mySongs.length ? [mine] : []),
        { title: 'Start here', sub: 'Gentle songs for your very first days', songs: SONGS.filter((s) => s.level <= 2) },
        { title: 'When you feel ready', sub: 'Famous, beautiful, and still friendly', songs: SONGS.filter((s) => s.level >= 3) },
        ...(mySongs.length ? [] : [mine]),
      ]
    : filter === 'My songs' && !query.trim()
      ? [mine]
      : [{ title: filtered.length ? `${filtered.length} song${filtered.length > 1 ? 's' : ''}` : 'Nothing found', sub: '', songs: filtered }];

  return (
    <motion.div
      className={`library ${dragging ? 'dragging' : ''}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 0.98 }}
      transition={{ duration: 0.35 }}
      onDragOver={onDragOver}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={onDrop}
    >
      <input
        ref={fileInput}
        type="file"
        accept=".mid,.midi,.kar,.rmi,audio/midi,audio/x-midi"
        hidden
        onChange={(e) => {
          void importFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <header className="lib-top">
        <div className="brand">
          <Logo />
          <span>Easy Piano</span>
        </div>
        <div className="lib-search">
          <IconSearch size={18} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a song, composer or mood" />
          {query && (
            <button className="icon-btn ghost" onClick={() => setQuery('')} aria-label="Clear search">
              <IconClose size={16} />
            </button>
          )}
        </div>
        <div className="lib-actions">
          {streak > 0 && (
            <div className="streak" title="Days in a row you finished a song">
              <IconFlame size={16} /> {streak} day{streak > 1 ? 's' : ''}
            </div>
          )}
          <button className="icon-btn" onClick={onOpenSettings} aria-label="Settings">
            <IconSettings />
          </button>
        </div>
      </header>

      <div className="lib-scroll">
        {showShelves && (
          <motion.section
            className="hero"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, ease: [0.2, 0.8, 0.2, 1] }}
          >
            <div className="hero-text">
              <span className="eyebrow">{greeting()}</span>
              <h1>
                What would you like
                <br />
                to <em>play</em> today?
              </h1>
              <p>No reading music, no theory. Just follow the glowing hands and enjoy.</p>
            </div>
            <motion.button className="hero-card" onClick={() => setOpen(featured)} whileHover={{ y: -4 }} whileTap={{ scale: 0.98 }}>
              <SongArt song={featured} className="hero-art" />
              <div className="hero-card-text">
                <span className="eyebrow">{progress[featured.id]?.plays ? 'Keep going' : 'Try this first'}</span>
                <strong>{featured.title}</strong>
                <span>{featured.composer}</span>
              </div>
              <span className="hero-play">Play</span>
            </motion.button>
          </motion.section>
        )}

        <nav className="chips">
          {FILTERS.map((f) => (
            <button key={f} className={`chip ${filter === f ? 'on' : ''}`} onClick={() => setFilter(f)}>
              {filter === f && <motion.span layoutId="chip-pill" className="chip-pill" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
              <span>{f}</span>
            </button>
          ))}
        </nav>

        {shelves.map((shelf, si) => (
          <section className="shelf" key={shelf.title}>
            <div className="shelf-head">
              <h2>{shelf.title}</h2>
              {shelf.sub && <span>{shelf.sub}</span>}
            </div>
            <div className="shelf-row">
              {shelf.add && <RecordCard onClick={() => setRecording(true)} index={si * 5} />}
              {shelf.add && <AddSongCard onClick={() => fileInput.current?.click()} index={si * 5 + 1} />}
              {shelf.songs.map((song, i) => (
                <SongCard key={song.id} song={song} index={i + si * 5} stars={progress[song.id]?.stars ?? 0} onOpen={() => setOpen(song)} />
              ))}
            </div>
          </section>
        ))}
        <footer className="lib-foot">
          More songs are on the way. Piano sound: Salamander Grand Piano by Alexander Holm (CC-BY).
        </footer>
      </div>

      <AnimatePresence>
        {open && (
          <SongSheet
            song={open}
            onClose={() => setOpen(null)}
            onStart={onStart}
            mine={myRecords.some((r) => r.id === open.id)}
            onEdit={() => {
              const record = myRecords.find((r) => r.id === open.id);
              setOpen(null);
              if (record) setImporting({ record });
            }}
            onRemove={() => {
              void removeMySong(open.id);
              setOpen(null);
            }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {importing && (
          <ImportSheet
            key={importing.record?.id ?? importing.file?.name}
            file={importing.file}
            record={importing.record}
            recorded={importing.recorded}
            onClose={() => setImporting(null)}
            onSaved={(song) => {
              setImporting(null);
              setOpen(song);
            }}
          />
        )}
      </AnimatePresence>
      <AnimatePresence>
        {recording && (
          <RecordSheet
            onClose={() => setRecording(false)}
            onDone={(file) => {
              setRecording(false);
              setImporting({ file, recorded: true });
            }}
          />
        )}
      </AnimatePresence>
      {dragging && (
        <div className="drop-hint">
          <IconPlus size={30} />
          <b>Drop a MIDI file to add it to your songs</b>
        </div>
      )}
    </motion.div>
  );
});

function RecordCard({ onClick, index }: { onClick: () => void; index: number }) {
  return (
    <motion.button
      className="song-card add-card record-card"
      onClick={onClick}
      initial={{ opacity: 0, y: 30, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: 0.05 * index, duration: 0.55, ease: [0.2, 0.8, 0.2, 1] }}
      whileHover={TOUCH ? undefined : { y: -8, scale: 1.02 }}
      whileTap={{ scale: 0.97 }}
    >
      <span className="add-icon">
        <IconMic size={28} />
      </span>
      <strong>Record a song</strong>
      <small>Play it on your piano, a MIDI keyboard or the computer keys. It becomes a song to practise, with the hands shown.</small>
    </motion.button>
  );
}

function AddSongCard({ onClick, index }: { onClick: () => void; index: number }) {
  return (
    <motion.button
      className="song-card add-card"
      onClick={onClick}
      initial={{ opacity: 0, y: 30, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: 0.05 * index, duration: 0.55, ease: [0.2, 0.8, 0.2, 1] }}
      whileHover={TOUCH ? undefined : { y: -8, scale: 1.02 }}
      whileTap={{ scale: 0.97 }}
    >
      <span className="add-icon">
        <IconPlus size={30} />
      </span>
      <strong>Add a song</strong>
      <small>From a MIDI file (.mid). Find one for almost any song, then pick it here or drop it on this page.</small>
    </motion.button>
  );
}

function SongCard({ song, index, stars, onOpen }: { song: Song; index: number; stars: number; onOpen: () => void }) {
  const mx = useMotionValue(0.5);
  const my = useMotionValue(0.5);
  const rx = useSpring(useTransform(my, [0, 1], [7, -7]), { stiffness: 220, damping: 18 });
  const ry = useSpring(useTransform(mx, [0, 1], [-9, 9]), { stiffness: 220, damping: 18 });
  const glowX = useTransform(mx, (v) => `${v * 100}%`);
  const glowY = useTransform(my, (v) => `${v * 100}%`);
  const speed = useSettings((s) => s.speed);

  const move = (e: RPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType !== 'mouse') return;
    const r = e.currentTarget.getBoundingClientRect();
    mx.set((e.clientX - r.left) / r.width);
    my.set((e.clientY - r.top) / r.height);
  };
  const leave = () => {
    mx.set(0.5);
    my.set(0.5);
  };

  return (
    <motion.button
      className="song-card"
      onClick={onOpen}
      onPointerMove={move}
      onPointerLeave={leave}
      style={TOUCH ? { ['--c1' as string]: song.palette[0], ['--c2' as string]: song.palette[2] } : { rotateX: rx, rotateY: ry, ['--c1' as string]: song.palette[0], ['--c2' as string]: song.palette[2] }}
      initial={{ opacity: 0, y: 30, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ delay: 0.05 * index, duration: 0.55, ease: [0.2, 0.8, 0.2, 1] }}
      whileHover={TOUCH ? undefined : { y: -8, scale: 1.02 }}
      whileTap={{ scale: 0.97 }}
    >
      <SongArt song={song} className="card-art" />
      <motion.span className="card-shine" style={{ ['--gx' as string]: glowX, ['--gy' as string]: glowY }} />
      <span className="card-mood">{song.mood}</span>
      {stars > 0 && (
        <span className="card-stars" aria-label={`${stars} stars`}>
          {[1, 2, 3].map((i) => (
            <IconStar key={i} size={14} filled={i <= stars} />
          ))}
        </span>
      )}
      <span className="card-info">
        <strong dir="auto">{song.title}</strong>
        <span className="card-composer" dir="auto">
          {song.composer}
        </span>
        <span className="card-meta">
          <LevelDots level={song.level} />
          <span>{LEVEL_NAMES[song.level]}</span>
          <span className="dot-sep">·</span>
          <span>{fmtTime(songSeconds(song, speed))}</span>
        </span>
      </span>
    </motion.button>
  );
}

export function Logo({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" aria-hidden>
      <defs>
        <linearGradient id="logo-g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#38e1ff" />
          <stop offset="55%" stopColor="#8b6bff" />
          <stop offset="100%" stopColor="#ff5cae" />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="36" height="36" rx="11" fill="url(#logo-g)" />
      <g fill="#fff">
        <rect x="9" y="10" width="5.5" height="20" rx="1.6" opacity="0.95" />
        <rect x="17.25" y="10" width="5.5" height="20" rx="1.6" opacity="0.95" />
        <rect x="25.5" y="10" width="5.5" height="20" rx="1.6" opacity="0.95" />
      </g>
      <g fill="#1a1238">
        <rect x="12.6" y="10" width="3.6" height="11.5" rx="1.2" />
        <rect x="23.8" y="10" width="3.6" height="11.5" rx="1.2" />
      </g>
    </svg>
  );
}
