import { AnimatePresence, motion } from 'framer-motion';
import { useEffect, useMemo, useRef, useState } from 'react';
import { piano } from '../audio/piano.ts';
import { heardClock, MAX_SECONDS, Metronome, MicRecorder, NoteRecorder } from '../audio/recorder.ts';
import type { TranscribeReply } from '../audio/transcribeWorker.ts';
import { KeyboardInput, MidiInput } from '../input/inputs.ts';
import { writeMidi } from '../music/midiWrite.ts';
import { clickDelay, fromMicrophone, recordingToMidi, type RecordingResult, type TimedNote } from '../music/recording.ts';
import { IconClose, IconKeys, IconPlay, IconRestart } from './Icons.tsx';
import { Segmented, Slider, Toggle } from './ui.tsx';

/*
  Recording a song to practise: played on your own piano (heard through the microphone), on a
  MIDI keyboard, or on the computer's keys; to a metronome, or freely. The notes are found, put
  on the beat and shared between the hands; wrong ones can be tapped away before keeping it.
*/

type Source = 'mic' | 'midi' | 'keys';
type Step = 'setup' | 'recording' | 'working' | 'review';

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const noteName = (m: number) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** a quiet start before playing freely (the note finder learns the room's background from it) */
const FREE_WAIT = 3;

interface Take {
  result: RecordingResult;
  source: Source;
}

export function RecordSheet({ onClose, onDone }: { onClose: () => void; onDone: (file: { name: string; data: ArrayBuffer }) => void }) {
  const [step, setStep] = useState<Step>('setup');
  const [source, setSource] = useState<Source>('mic');
  const [withBeat, setWithBeat] = useState(true);
  const [bpm, setBpm] = useState(80);
  const [beatsPerBar, setBeatsPerBar] = useState<'2' | '3' | '4'>('4');
  const [clickAloud, setClickAloud] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(0);
  const [take, setTake] = useState<Take | null>(null);
  const [midiDevices, setMidiDevices] = useState<string[] | null>(null);
  const [live, setLive] = useState({ beat: 0, frac: 0, secs: 0, level: 0, notes: 0, last: '' });

  // what a recording in progress needs
  const session = useRef<{
    stop: () => void;
    cancel: () => void;
  } | null>(null);
  const worker = useRef<Worker | null>(null);

  // the keyboards are live while this sheet is open (so you can try them, and play when recording)
  const keyRec = useRef<NoteRecorder | null>(null);
  const lastKey = useRef('');
  useEffect(() => {
    if (source === 'mic') return;
    const handlers = {
      on: (m: number, v: number) => {
        piano.noteOn(m, v);
        keyRec.current?.on(m, v);
        lastKey.current = noteName(m);
      },
      off: (m: number) => {
        piano.noteOff(m);
        keyRec.current?.off(m);
      },
    };
    if (source === 'keys') {
      const kb = new KeyboardInput(handlers, () => false);
      return () => kb.dispose();
    }
    const midi = new MidiInput(handlers);
    midi.onDevices = (d) => setMidiDevices([...d]);
    void midi.start().then((ok) => {
      if (!ok) setMidiDevices([]);
    });
    return () => midi.dispose();
  }, [source]);

  useEffect(
    () => () => {
      session.current?.cancel();
      worker.current?.terminate();
      piano.allOff();
    },
    [],
  );

  const title = useMemo(() => {
    const d = new Date();
    return `My recording, ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
  }, []);

  const start = async () => {
    setError('');
    void piano.load();
    const ctx = piano.ensure();
    if (ctx.state !== 'running') await ctx.resume().catch(() => undefined);
    const bars = Number(beatsPerBar);
    const met = withBeat ? new Metronome(ctx, bpm, bars, source !== 'mic' || clickAloud, bars) : null;
    let mic: MicRecorder | null = null;
    if (source === 'mic') {
      mic = new MicRecorder();
      try {
        await mic.start();
      } catch (e) {
        mic.release();
        const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
        setError(denied ? 'The microphone is not allowed. Allow it for this page in your browser, then try again.' : `The microphone could not start (${e instanceof Error ? e.message : String(e)}).`);
        return;
      }
    }
    const clock = heardClock(ctx);
    const keys = source === 'mic' ? null : new NoteRecorder(clock);
    keyRec.current = keys;
    const began = clock();
    const beat1 = met ? met.start() : ctx.currentTime + FREE_WAIT;
    let raf = 0;
    const tick = () => {
      const now = clock();
      const pos = met ? met.position(now) : { beat: Math.floor(now - beat1), frac: now - beat1 - Math.floor(now - beat1) };
      setLive({ beat: pos.beat, frac: pos.frac, secs: Math.max(0, now - began), level: mic?.level ?? 0, notes: keys?.notes.length ?? 0, last: lastKey.current });
      if (mic) mic.level *= 0.9;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const end = () => {
      cancelAnimationFrame(raf);
      met?.stop();
      keyRec.current = null;
      session.current = null;
    };
    const stop = () => {
      end();
      const grid = met ? { bpm, beatsPerBar: bars, start: beat1 } : undefined;
      if (keys) {
        const notes = keys.finish().filter((n) => n.start > (met ? met.beats[0] - 0.1 : began));
        if (!notes.length) {
          setError('No notes were played. Try again?');
          setStep('setup');
          return;
        }
        const result = recordingToMidi(notes, { grid, beatsPerBar: bars, title, maxDelay: 0.1 });
        setTake({ result, source });
        setStep('review');
        return;
      }
      // the microphone: find the notes in the sound, away from the page
      const rec = mic!.stop();
      // (times from here on are on the recording's clock: seconds from its first sample)
      const rel = (t: number) => t - rec.startTime;
      const clicksAloud = met ? met.beats.filter((_, i) => i < met.countIn || source !== 'mic' || clickAloud) : [];
      const delay = met ? clickDelay(rec.audio, rec.sampleRate, met.beats.slice(0, met.countIn).map((t, i) => ({ at: rel(t), hz: i % bars === 0 ? 1760 : 1320 }))) : null;
      setStep('working');
      setProgress(0);
      const w = new Worker(new URL('../audio/transcribeWorker.ts', import.meta.url), { type: 'module' });
      worker.current = w;
      w.onmessage = (e: MessageEvent<TranscribeReply>) => {
        const m = e.data;
        if (m.type === 'progress') setProgress(m.fraction);
        else if (m.type === 'error') {
          setError(`The notes could not be found (${m.message}).`);
          setStep('setup');
        } else {
          w.terminate();
          worker.current = null;
          const heard: TimedNote[] = m.notes;
          if (!heard.length) {
            setError('No piano notes were heard. Is the microphone near the piano, and the room quiet? Try again.');
            setStep('setup');
            return;
          }
          const result = grid
            ? fromMicrophone(heard, { delay, clicks: clicksAloud.map(rel), grid: { ...grid, start: rel(grid.start) }, title })
            : recordingToMidi(heard.filter((n) => n.start > rel(beat1) - 0.5), { beatsPerBar: bars, title });
          setTake({ result, source });
          setStep('review');
        }
      };
      w.onerror = () => {
        setError('The notes could not be found in this browser.');
        setStep('setup');
      };
      w.postMessage({ audio: rec.audio, sampleRate: rec.sampleRate }, [rec.audio.buffer]);
    };
    if (mic) mic.onFull = () => stop();
    session.current = {
      stop,
      cancel: () => {
        end();
        mic?.release();
      },
    };
    setStep('recording');
  };

  const stopRecording = () => session.current?.stop();
  const cancelRecording = () => {
    session.current?.cancel();
    setStep('setup');
  };
  const cancelWorking = () => {
    worker.current?.terminate();
    worker.current = null;
    setStep('setup');
  };

  const sourceHint =
    source === 'mic'
      ? 'Put your phone or computer near the piano, in a quiet room. Melodies, and a melody with a bass, come out best; big chords may need a note or two fixed afterwards.'
      : source === 'midi'
        ? midiDevices === null
          ? 'Looking for MIDI keyboards…'
          : midiDevices.length
            ? `Ready: ${midiDevices.join(', ')}. Every key is kept exactly.`
            : 'Connect a MIDI keyboard (USB or Bluetooth). If none appears, this browser may not support MIDI: try Chrome or Edge.'
        : 'Z to M and Q to P are the white keys, the rows above them the black keys; ← and → change the octave. Every key is kept exactly.';

  return (
    <motion.div className="sheet-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={step === 'setup' || step === 'review' ? onClose : undefined}>
      <motion.div
        className="sheet import-sheet record-sheet"
        onClick={(e) => e.stopPropagation()}
        initial={{ opacity: 0, y: 40, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 30, scale: 0.97 }}
        transition={{ type: 'spring', stiffness: 260, damping: 28 }}
        style={{ ['--c1' as string]: '#ff5f8f', ['--c2' as string]: '#8b6bff' }}
      >
        <div className="sheet-body">
          {(step === 'setup' || step === 'review') && (
            <button className="icon-btn sheet-close" onClick={onClose} aria-label="Close">
              <IconClose />
            </button>
          )}
          <span className="eyebrow">Record a song</span>

          {step === 'setup' && (
            <>
              <h3 className="import-file">Play it once, practise it every day</h3>
              <div className="rec-field">
                <span>Play on</span>
                <Segmented
                  value={source}
                  onChange={setSource}
                  options={[
                    { value: 'mic', label: 'Your piano' },
                    { value: 'midi', label: 'MIDI keyboard' },
                    { value: 'keys', label: 'Computer keys' },
                  ]}
                />
                <small className="rec-hint">{sourceHint}</small>
              </div>
              <Toggle
                checked={withBeat}
                onChange={setWithBeat}
                label="Play to a metronome"
                hint={withBeat ? 'Best: the song comes out exactly on the beat. You get one bar of clicks to count you in.' : 'Play freely: the beat is found from your playing. Wait for the countdown before you start.'}
              />
              {withBeat && (
                <>
                  <Slider value={bpm} min={40} max={160} step={2} onChange={setBpm} label="Tempo" format={(v) => `${v} beats a minute`} />
                  <div className="rec-field row">
                    <span>Beats in a bar</span>
                    <Segmented size="sm" value={beatsPerBar} onChange={setBeatsPerBar} options={['2', '3', '4'].map((v) => ({ value: v as '2' | '3' | '4', label: v }))} />
                  </div>
                  {source === 'mic' && (
                    <Toggle
                      checked={clickAloud}
                      onChange={setClickAloud}
                      label="Click aloud while recording"
                      hint="Wear headphones if you turn this on. Otherwise the beat is shown on screen (the count-in always clicks)."
                    />
                  )}
                </>
              )}
              {error && <p className="import-error">{error}</p>}
              <motion.button className="cta rec-cta" onClick={() => void start()} whileHover={{ scale: 1.02 }} whileTap={{ scale: 0.97 }}>
                <span className="rec-dot" /> Start recording
              </motion.button>
              <small className="import-note">Up to {MAX_SECONDS / 60} minutes. The sound stays on this device: it is never uploaded.</small>
            </>
          )}

          {step === 'recording' && (
            <div className="rec-live">
              <BeatCircle beat={live.beat} frac={live.frac} beatsPerBar={Number(beatsPerBar)} withBeat={withBeat} />
              <div className="rec-status">
                <span className="rec-dot on" /> {live.beat < 0 ? 'Get ready…' : 'Recording'} <b>{mmss(live.secs)}</b>
                <small> / {mmss(MAX_SECONDS)}</small>
              </div>
              {source === 'mic' ? (
                <div className="rec-meter" aria-label="Microphone level">
                  <span style={{ transform: `scaleX(${Math.min(1, live.level)})` }} />
                </div>
              ) : (
                <div className="rec-keys">
                  <IconKeys size={16} /> {live.notes} notes{live.last && ` · ${live.last}`}
                </div>
              )}
              <div className="rec-actions">
                <button className="btn" onClick={cancelRecording}>
                  Cancel
                </button>
                <motion.button className="cta" onClick={stopRecording} whileTap={{ scale: 0.97 }}>
                  <span className="rec-stop" /> Stop
                </motion.button>
              </div>
            </div>
          )}

          {step === 'working' && (
            <div className="rec-live">
              <h3 className="import-file">Listening to your playing…</h3>
              <div className="load-bar rec-progress" style={{ ['--p' as string]: progress }} />
              <small className="rec-hint">Finding every note, chord and beat. This takes a few seconds for each minute played.</small>
              <div className="rec-actions">
                <button className="btn" onClick={cancelWorking}>
                  Cancel
                </button>
              </div>
            </div>
          )}

          {step === 'review' && take && <Review take={take} title={title} onAgain={() => setStep('setup')} onKeep={onDone} />}
        </div>
      </motion.div>
    </motion.div>
  );
}

function BeatCircle({ beat, frac, beatsPerBar, withBeat }: { beat: number; frac: number; beatsPerBar: number; withBeat: boolean }) {
  const counting = beat < 0;
  const label = counting ? String(-beat) : withBeat ? String((beat % beatsPerBar) + 1) : '';
  const accent = !counting && beat % beatsPerBar === 0;
  return (
    <div className={`rec-beat ${counting ? 'count' : ''} ${accent ? 'accent' : ''}`} style={{ ['--pulse' as string]: withBeat || counting ? Math.max(0, 1 - frac * 2.2) : 0 }}>
      <AnimatePresence mode="popLayout">
        <motion.span key={`${beat}`} initial={{ scale: 1.25, opacity: 0.4 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.18 }}>
          {label || '♪'}
        </motion.span>
      </AnimatePresence>
      <small>{counting ? 'Count in' : withBeat ? 'Beat' : 'Play'}</small>
    </div>
  );
}

function Review({ take, title, onAgain, onKeep }: { take: Take; title: string; onAgain: () => void; onKeep: (file: { name: string; data: ArrayBuffer }) => void }) {
  const { result } = take;
  const { grid } = result;
  const spb = 60 / grid.bpm;
  const notes = useMemo(
    () =>
      [...result.right.map((n) => ({ ...n, hand: 'R' as const })), ...result.left.map((n) => ({ ...n, hand: 'L' as const }))]
        .map((n, id) => ({ ...n, id, beat: (n.start - grid.start) / spb, len: Math.max(0.12, (n.end - n.start) / spb) }))
        .sort((a, b) => a.start - b.start),
    [result, grid, spb],
  );
  const [removed, setRemoved] = useState<Set<number>>(() => new Set());
  const toggle = (id: number) =>
    setRemoved((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  // ---- the piano roll ----
  const lo = Math.min(...notes.map((n) => n.midi)) - 2;
  const hi = Math.max(...notes.map((n) => n.midi)) + 2;
  const first = Math.floor(Math.min(...notes.map((n) => n.beat)) / grid.beatsPerBar) * grid.beatsPerBar;
  const last = Math.max(...notes.map((n) => n.beat + n.len));
  const PX = 34; // per beat
  const ROW = Math.max(5, Math.min(11, 220 / (hi - lo + 1)));
  const width = Math.max(320, (last - first) * PX + 16);
  const height = (hi - lo + 1) * ROW;
  const x = (b: number) => (b - first) * PX + 8;
  const y = (m: number) => (hi - m) * ROW;
  const barLines: number[] = [];
  for (let b = first; b <= last + 1e-6; b += grid.beatsPerBar) barLines.push(b);

  // ---- listening back ----
  const [playing, setPlaying] = useState(false);
  const timers = useRef<number[]>([]);
  const stopPlay = () => {
    timers.current.forEach((t) => clearTimeout(t));
    timers.current = [];
    piano.allOff();
    setPlaying(false);
  };
  useEffect(() => stopPlay, []);
  const play = () => {
    if (playing) return stopPlay();
    piano.ensure();
    const keep = notes.filter((n) => !removed.has(n.id));
    const t0 = Math.min(...keep.map((n) => n.start));
    for (const n of keep) {
      timers.current.push(window.setTimeout(() => piano.noteOn(n.midi, Math.min(1, 0.3 + n.velocity * 0.8)), (n.start - t0) * 1000));
      timers.current.push(window.setTimeout(() => piano.noteOff(n.midi), (Math.max(n.end, n.start + 0.15) - t0) * 1000));
    }
    timers.current.push(window.setTimeout(() => setPlaying(false), (Math.max(...keep.map((n) => n.end)) - t0 + 0.5) * 1000));
    setPlaying(true);
  };

  const kept = notes.filter((n) => !removed.has(n.id));
  const keep = () => {
    stopPlay();
    const tracks = [
      { name: 'Right hand', notes: kept.filter((n) => n.hand === 'R') },
      { name: 'Left hand', notes: kept.filter((n) => n.hand === 'L') },
    ].filter((t) => t.notes.length);
    const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.');
    onKeep({ name: `Recording ${stamp}.mid`, data: writeMidi(tracks, grid, title) });
  };

  return (
    <>
      <h3 className="import-file">Here is what you played</h3>
      <div className="import-summary">
        {kept.length} notes<span className="dot-sep">·</span>
        {Math.max(1, Math.ceil((last - first) / grid.beatsPerBar))} bars<span className="dot-sep">·</span>
        {grid.bpm} beats a minute
      </div>
      <div className="rec-roll" role="group" aria-label="The notes found">
        <svg width={width} height={height}>
          {Array.from({ length: hi - lo + 1 }, (_, i) => hi - i).map((m) =>
            [1, 3, 6, 8, 10].includes(m % 12) ? <rect key={m} x={0} y={y(m)} width={width} height={ROW} className="roll-black" /> : null,
          )}
          {barLines.map((b) => (
            <line key={b} x1={x(b)} x2={x(b)} y1={0} y2={height} className="roll-bar" />
          ))}
          {notes.map((n) => (
            <rect
              key={n.id}
              x={x(n.beat)}
              y={y(n.midi) + 0.5}
              width={Math.max(4, n.len * PX - 2)}
              height={ROW - 1}
              rx={Math.min(3, ROW / 2)}
              className={`roll-note ${n.hand} ${removed.has(n.id) ? 'off' : ''}`}
              onClick={() => toggle(n.id)}
            >
              <title>{`${noteName(n.midi)} · ${n.hand === 'R' ? 'right' : 'left'} hand${removed.has(n.id) ? ' · left out' : ''}`}</title>
            </rect>
          ))}
        </svg>
      </div>
      <small className="rec-hint">
        <i className="roll-key R" /> right hand <i className="roll-key L" /> left hand. Tap a wrong note to leave it out (tap again to bring it back).
        {take.source === 'mic' && ' Next you can choose to play it with chords or one note at a time.'}
      </small>
      <div className="rec-actions">
        <button className="btn" onClick={play}>
          <IconPlay size={14} /> {playing ? 'Stop' : 'Listen'}
        </button>
        <button className="btn" onClick={onAgain}>
          <IconRestart size={14} /> Record again
        </button>
        <motion.button className="cta" disabled={!kept.length} onClick={keep} whileTap={{ scale: 0.97 }}>
          Keep it
        </motion.button>
      </div>
    </>
  );
}
