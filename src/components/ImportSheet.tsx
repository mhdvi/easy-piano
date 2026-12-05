import { motion } from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { piano } from '../audio/piano.ts';
import { MidiError, parseMidi, type MidiFile, type MidiPart } from '../music/midi.ts';
import { describeParts, midiToSong, suggestChoice, type ImportChoice, type PartUse } from '../music/importSong.ts';
import type { Song } from '../music/types.ts';
import { LEVEL_NAMES, songSeconds } from '../songs/index.ts';
import { newSongId, useMySongs, type MySongRecord } from '../songs/mySongs.ts';
import { IconClose, IconPlay } from './Icons.tsx';
import { LevelDots, Segmented, Toggle } from './ui.tsx';

/*
  Adding a song from a MIDI file (or changing one added before): name it, choose which part each
  hand plays (the melody and the bass are guessed), listen to a part to tell them apart, and save
  it in this browser.
*/

const USES: { value: PartUse; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'R', label: 'Right' },
  { value: 'L', label: 'Left' },
  { value: 'both', label: 'Both' },
];

const titleFromFile = (name: string) =>
  name
    .replace(/\.(mid|midi|kar|rmi)$/i, '')
    .replace(/[_]+/g, ' ')
    .trim();

function fmt(s: number) {
  const m = Math.floor(s / 60);
  return `${m}:${String(Math.round(s % 60)).padStart(2, '0')}`;
}

export function ImportSheet({
  file,
  record,
  recorded,
  onClose,
  onSaved,
}: {
  /** a new file to add */
  file?: { name: string; data: ArrayBuffer };
  /** or a song added before, to change */
  record?: MySongRecord;
  /** the file is a recording just made: keep its chords and octaves as played */
  recorded?: boolean;
  onClose: () => void;
  onSaved: (song: Song) => void;
}) {
  const data = record?.midi ?? file!.data;
  const fileName = record?.fileName ?? file!.name;
  const parsed = useMemo((): { midi: MidiFile } | { error: string } => {
    try {
      return { midi: parseMidi(data) };
    } catch (e) {
      return { error: e instanceof MidiError ? e.message : 'This file could not be read as a MIDI file' };
    }
  }, [data]);
  const midi = 'midi' in parsed ? parsed.midi : null;

  const [title, setTitle] = useState(() => record?.title ?? (midi?.title && !/^(untitled|track|sequence)/i.test(midi.title) ? midi.title : titleFromFile(fileName)));
  const [artist, setArtist] = useState(record?.artist ?? '');
  const [choice, setChoice] = useState<ImportChoice>(() => {
    if (record) return record.choice;
    if (!midi) return { use: {}, simple: true };
    // a recording has a track for each hand already, its chords as played
    if (recorded) return { use: Object.fromEntries(midi.parts.map((p) => [p.id, /left/i.test(p.name) ? 'L' : 'R'])), simple: false, keepOctaves: true };
    return suggestChoice(midi);
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const save = useMySongs((s) => s.save);

  const parts = useMemo(() => (midi ? describeParts(midi) : []), [midi]);
  const playable = parts.filter((p) => !p.drums);
  const drumsLeftOut = parts.some((p) => p.drums);

  const preview = useMemo((): { song: Song } | { error: string } | null => {
    if (!midi) return null;
    try {
      return { song: midiToSong(midi, choice, { id: 'my-preview', title, artist }) };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }, [midi, choice, title, artist]);

  // ---- listening to a part ----
  const [listening, setListening] = useState<string | null>(null);
  const timers = useRef<number[]>([]);
  const stopListening = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
    piano.allOff();
    setListening(null);
  };
  useEffect(() => stopListening, []);
  const listen = (part: MidiPart) => {
    if (!midi) return;
    const was = listening;
    stopListening();
    if (was === part.id) return;
    void piano.load();
    piano.ensure();
    const tempo = midi.tempos[0]?.usPerQuarter ?? 500000;
    const sec = (ticks: number) => (ticks / midi.ppq) * (tempo / 1e6);
    const t0 = part.notes[0].tick;
    const LIMIT = 10;
    for (const n of part.notes) {
      const at = sec(n.tick - t0);
      if (at > LIMIT) break;
      const len = Math.min(sec(n.ticks), 2);
      timers.current.push(window.setTimeout(() => piano.noteOn(n.midi, Math.min(1, n.velocity / 110)), at * 1000));
      timers.current.push(window.setTimeout(() => piano.noteOff(n.midi), (at + len) * 1000));
    }
    timers.current.push(window.setTimeout(() => setListening(null), (LIMIT + 1) * 1000));
    setListening(part.id);
  };

  const setUse = (id: string, use: PartUse) => setChoice((c) => ({ ...c, use: { ...c.use, [id]: use } }));

  const add = async () => {
    if (!midi || !preview || !('song' in preview)) return;
    stopListening();
    setSaving(true);
    setSaveError('');
    try {
      const song = await save({
        id: record?.id ?? newSongId(),
        fileName,
        title: title.trim() || titleFromFile(fileName),
        artist: artist.trim(),
        addedAt: record?.addedAt ?? Date.now(),
        midi: data,
        choice,
      });
      onSaved(song);
    } catch (e) {
      setSaveError(`Could not save the song in this browser (${e instanceof Error ? e.message : String(e)}). Private windows sometimes cannot keep songs.`);
      setSaving(false);
    }
  };

  const song = preview && 'song' in preview ? preview.song : null;

  return (
    <motion.div className="sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.div
        className="sheet import-sheet"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, y: 40, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 30, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 260, damping: 28 }}
        style={{ ['--c1' as string]: '#8b6bff', ['--c2' as string]: '#38e1ff' }}
      >
        <div className="sheet-body">
          <button className="icon-btn sheet-close" onClick={onClose} aria-label="Close">
            <IconClose />
          </button>
          <span className="eyebrow">{record ? 'Change your song' : 'Add a song'}</span>
          <h3 className="import-file" dir="auto">
            {fileName}
          </h3>

          {!midi ? (
            <p className="import-error">{'error' in parsed ? parsed.error : ''}. Try another .mid file.</p>
          ) : (
            <>
              <div className="import-fields">
                <label>
                  <span>Song name</span>
                  <input dir="auto" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Song name" />
                </label>
                <label>
                  <span>Singer or composer</span>
                  <input dir="auto" value={artist} onChange={(e) => setArtist(e.target.value)} placeholder="Optional" />
                </label>
              </div>

              <div className="import-parts-head">
                <strong>Which hand plays which part?</strong>
                <small>
                  The melody is guessed for your right hand and the bass for your left. Tap <IconPlay size={11} /> to hear a part.
                  {drumsLeftOut && ' Drums are left out.'}
                </small>
              </div>
              <div className="import-parts">
                {playable.map((p) => {
                  const part = midi.parts.find((x) => x.id === p.id)!;
                  const label = p.name || p.instrument;
                  return (
                    <div key={p.id} className={`import-part ${(choice.use[p.id] ?? 'off') !== 'off' ? 'on' : ''}`}>
                      <button className={`icon-btn ${listening === p.id ? 'on' : ''}`} onClick={() => listen(part)} aria-label={`Listen to ${label}`}>
                        <IconPlay size={15} />
                      </button>
                      <span className="import-part-text">
                        <b dir="auto">{label}</b>
                        <small>
                          {p.name && p.name !== p.instrument ? `${p.instrument} · ` : ''}
                          {p.notes} notes · {p.register}
                        </small>
                      </span>
                      <Segmented size="sm" value={choice.use[p.id] ?? 'off'} onChange={(v) => setUse(p.id, v)} options={USES} />
                    </div>
                  );
                })}
              </div>

              <Toggle
                checked={choice.simple}
                onChange={(v) => setChoice((c) => ({ ...c, simple: v }))}
                label="One note at a time"
                hint="Easier: each hand plays just its top or bottom note. Turn off to keep chords (up to three notes a hand)."
              />

              <div className="import-summary">
                {song ? (
                  <>
                    <LevelDots level={song.level} /> {LEVEL_NAMES[song.level]}
                    <span className="dot-sep">·</span>
                    {fmt(songSeconds(song))} at full speed
                    <span className="dot-sep">·</span>
                    {song.notes.length} notes
                  </>
                ) : (
                  <span className="import-error">{preview && 'error' in preview ? preview.error : ''}</span>
                )}
              </div>
              {saveError && <p className="import-error">{saveError}</p>}

              <motion.button className="cta" disabled={!song || saving} onClick={add} whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}>
                {record ? 'Save changes' : 'Add to my songs'}
              </motion.button>
              <small className="import-note">Kept in this browser on this device only. Nothing is uploaded.</small>
            </>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
}
