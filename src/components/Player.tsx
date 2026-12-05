import { AnimatePresence, motion } from 'framer-motion';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { mic } from '../audio/mic.ts';
import { piano } from '../audio/piano.ts';
import { Engine, type InputSource, type Stats } from '../engine/engine.ts';
import { KeyboardInput, MidiInput } from '../input/inputs.ts';
import { noteLabel } from '../music/theory.ts';
import type { Song } from '../music/types.ts';
import { drawCards } from '../notation/cards.ts';
import type { DrawCtx } from '../notation/common.ts';
import { drawFalling } from '../notation/falling.ts';
import { drawSheet } from '../notation/sheet.ts';
import { SONGS } from '../songs/index.ts';
import { useProgress, useSettings } from '../state/store.ts';
import { HAND_COLORS, noteColor } from '../theme.ts';
import { PianoScene, type KeyMap } from '../three/PianoScene.ts';
import { IconBack, IconExpand, IconHand, IconLoop, IconMic, IconPause, IconPlay, IconRestart, IconSettings, IconSpeed, IconView } from './Icons.tsx';
import { Results } from './Results.tsx';
import { SettingsPanel } from './SettingsPanel.tsx';
import { Timeline } from './Timeline.tsx';
import { Slider, speedLabel } from './ui.tsx';

const FINGER_NAMES = ['', 'thumb', 'pointer finger', 'middle finger', 'ring finger', 'pinky'];
const PRAISE = ['Lovely!', 'Beautiful!', 'You’re doing great', 'So smooth!', 'Keep going!', 'Wonderful!', 'Nice touch!'];

interface Toast {
  id: number;
  text: string;
  kind: 'good' | 'great' | 'info';
}

export function Player({ song, onExit, onSwitchSong }: { song: Song; onExit: () => void; onSwitchSong: (s: Song) => void }) {
  const settings = useSettings();
  const record = useProgress((s) => s.record);
  const engine = useMemo(() => new Engine(song), [song]);
  const notationRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const micRef = useRef<HTMLSpanElement>(null);
  const sceneRef = useRef<PianoScene | null>(null);
  const mapRef = useRef<KeyMap | null>(null);
  const kbRef = useRef<KeyboardInput | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const [, force] = useState(0);
  const [beat, setBeat] = useState(0);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [stats, setStats] = useState<Stats | null>(null);
  const [panel, setPanel] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [streak, setStreak] = useState(0);
  const [hint, setHint] = useState<string | null>(null);
  const [midiDevices, setMidiDevices] = useState<string[]>([]);
  const [micError, setMicError] = useState<string | null>(null);
  const waitSince = useRef<number | null>(null);
  const wrongInRow = useRef(0);
  const toastId = useRef(0);

  const toast = useCallback((text: string, kind: Toast['kind'] = 'good') => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 1400);
  }, []);

  // ---- keep the engine in sync with settings ----
  useEffect(() => {
    engine.speed = settings.speed;
    engine.mode = settings.mode;
    engine.hands = song.notes.some((n) => n.hand === 'L') ? settings.hands : 'R';
    engine.otherHandPlays = settings.otherHandPlays;
    engine.beatClicks = settings.beatClicks;
    engine.countIn = settings.countIn;
    engine.anyOctave = settings.anyOctave;
    engine.autoSpeedUp = settings.autoSpeedUp;
    piano.setVolume(settings.volume);
    mic.sensitivity = settings.micSensitivity;
  }, [engine, song, settings]);

  // ---- user input (screen, computer keys, MIDI, microphone) ----
  const noteOn = useCallback(
    (midi: number, velocity: number, source: InputSource) => {
      if (source !== 'mic') piano.noteOn(midi, velocity);
      engine.userNoteOn(midi, source);
    },
    [engine],
  );
  const noteOff = useCallback(
    (midi: number, source: InputSource) => {
      if (source !== 'mic') piano.noteOff(midi);
      engine.userNoteOff(midi);
    },
    [engine],
  );

  // ---- scene + loop ----
  useEffect(() => {
    const s = settingsRef.current;
    const kb = new KeyboardInput(
      { on: (m, v) => noteOn(m, v, 'keyboard'), off: (m) => noteOff(m, 'keyboard') },
      (e) => {
        if (e.code === 'Space') {
          e.preventDefault();
          if (!e.repeat) engine.toggle();
          return true;
        }
        if (e.code === 'Escape') {
          onExit();
          return true;
        }
        return false;
      },
    );
    kb.fitTo(song.lo, song.hi);
    kbRef.current = kb;

    const scene = new PianoScene(glRef.current!, {
      quality: s.quality,
      showHands: s.showHands,
      names: s.names,
      keyLabels: s.keyLabels,
      colors: s.colors,
      view: s.pianoView,
      hintFor: s.keyboardHints ? (m) => kb.labelFor(m) : null,
    });
    sceneRef.current = scene;
    scene.setEngine(engine);
    scene.onMap = (m) => (mapRef.current = m);
    scene.onKey = (midi, down) => (down ? noteOn(midi, 0.75, 'touch') : noteOff(midi, 'touch'));

    const midi = new MidiInput({ on: (m, v) => noteOn(m, v, 'midi'), off: (m) => noteOff(m, 'midi') });
    midi.onDevices = setMidiDevices;
    void midi.start();

    const nCanvas = notationRef.current!;
    const g = nCanvas.getContext('2d')!;
    let nW = 1;
    let nH = 1;
    const resize = () => {
      const stage = stageRef.current!;
      const w = stage.clientWidth;
      const glH = glRef.current!.parentElement!.clientHeight;
      scene.setRange(song.lo, song.hi);
      scene.resize(w, glH);
      const nh = nCanvas.parentElement!.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      nCanvas.width = Math.round(w * dpr);
      nCanvas.height = Math.round(nh * dpr);
      nW = w;
      nH = nh;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(stageRef.current!);
    resize();

    let raf = 0;
    let last = performance.now();
    let uiTimer = 0;
    let time = 0;
    const frame = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      time += dt;
      try {
        engine.update(dt);
        if (mic.active) {
          mic.expect = engine.listenFor();
          mic.update();
          // live indicator: how loud the microphone hears things, and the last note it counted
          const el = micRef.current;
          if (el) {
            el.style.setProperty('--lvl', mic.reading.level.toFixed(2));
            const h = mic.lastHeard;
            const names = settingsRef.current.names === 'none' ? 'letters' : settingsRef.current.names;
            const txt = h && now - h.at < 1500 ? `heard ${noteLabel(h.midi, names)}` : 'listening';
            if (el.dataset.t !== txt) {
              el.dataset.t = txt;
              el.lastChild!.textContent = txt;
            }
          }
        }
        scene.render(dt);
      } catch (err) {
        console.error(err);
      }
      const map = mapRef.current;
      if (map) {
        g.clearRect(0, 0, nW, nH);
        const ctx: DrawCtx = { g, w: nW, h: nH, engine, map, settings: settingsRef.current, time };
        const style = settingsRef.current.notation;
        try {
          if (style === 'cards') drawCards(ctx);
          else if (style === 'sheet') drawSheet(ctx);
          else drawFalling(ctx);
        } catch (err) {
          console.error(err);
        }
      }
      uiTimer += dt;
      if (uiTimer > 0.08) {
        uiTimer = 0;
        setBeat(engine.beat);
        const sp = engine.startPoint;
        setCountdown(engine.playing && engine.beat < sp - 0.02 ? Math.ceil(sp - engine.beat - 0.02) : null);
        // gentle help when someone is stuck
        if (engine.waiting) {
          waitSince.current ??= now;
          const exp = engine.expected();
          if (exp.length && (now - waitSince.current > 2600 || wrongInRow.current >= 2)) {
            const n = exp[0];
            const handName = n.hand === 'R' ? 'right' : 'left';
            const note = noteLabel(n.midi, settingsRef.current.names === 'none' ? 'letters' : settingsRef.current.names);
            setHint(`Use your ${handName} ${FINGER_NAMES[n.finger]} on the glowing ${note}`);
          }
        } else {
          waitSince.current = null;
          setHint(null);
        }
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    // engine events
    const offs = [
      engine.on('state', () => force((x) => x + 1)),
      engine.on('hit', ({ note, quality, streak }) => {
        scene.burst(note.midi, noteColor(note.midi, note.hand, settingsRef.current.colors), quality === 'perfect' ? 26 : 16);
        wrongInRow.current = 0;
        setStreak(streak);
        if (engine.mode === 'flow') {
          if (quality === 'perfect') toast('Perfect', 'great');
          else if (quality === 'great') toast('Great', 'good');
        }
        if (streak > 0 && streak % 10 === 0) {
          toast(`${PRAISE[(streak / 10 - 1) % PRAISE.length]}  ${streak} in a row`, 'great');
          piano.chime();
        }
      }),
      engine.on('wrong', () => {
        wrongInRow.current++;
        setStreak(0);
      }),
      engine.on('miss', () => setStreak(0)),
      engine.on('loop', ({ pass, speed }) => {
        toast(engine.autoSpeedUp ? `Again! Now at ${Math.round(speed * 100)}% speed` : `Again! Round ${pass + 1}`, 'info');
        if (engine.autoSpeedUp) useSettings.getState().set({ speed });
      }),
      engine.on('finish', (st) => {
        setStats(st);
        if (st.mode !== 'watch') record(song.id, st.stars, st.accuracy);
        piano.chime();
      }),
    ];

    // start after the screen has slid in (the click that opened us counts as the audio gesture)
    const at = parseFloat(new URLSearchParams(location.search).get('at') ?? '');
    if (at > 0) engine.seek(at);
    const params = new URLSearchParams(location.search);
    const startTimer = params.has('freeze') ? 0 : setTimeout(() => engine.play(), 700);

    return () => {
      clearTimeout(startTimer);
      cancelAnimationFrame(raf);
      ro.disconnect();
      offs.forEach((f) => f());
      kb.dispose();
      midi.dispose();
      engine.dispose();
      scene.dispose();
      piano.allOff();
      sceneRef.current = null;
    };
  }, [engine, song, noteOn, noteOff, onExit, record, toast]);

  // ---- scene options ----
  useEffect(() => {
    const kb = kbRef.current;
    sceneRef.current?.setOptions({
      quality: settings.quality,
      showHands: settings.showHands,
      names: settings.names,
      keyLabels: settings.keyLabels,
      colors: settings.colors,
      view: settings.pianoView,
      hintFor: settings.keyboardHints && kb ? (m) => kb.labelFor(m) : null,
    });
  }, [settings.quality, settings.showHands, settings.names, settings.keyLabels, settings.colors, settings.keyboardHints, settings.pianoView]);

  // ---- microphone ----
  useEffect(() => {
    if (!settings.listen || settings.mode === 'watch') {
      mic.stop();
      return;
    }
    let cancelled = false;
    mic.onNote = (m) => engine.userNoteOn(m, 'mic');
    mic.onNoteOff = (m) => engine.userNoteOff(m);
    mic
      .start()
      .then(() => !cancelled && setMicError(null))
      .catch(() => {
        setMicError('Microphone is blocked. Allow it in your browser to play on a real piano.');
        useSettings.getState().set({ listen: false });
      });
    return () => {
      cancelled = true;
      mic.stop();
    };
  }, [settings.listen, settings.mode, engine]);

  const loopToggle = () => {
    if (engine.loopOn) {
      engine.setLoop(false);
      toast('Playing the whole song', 'info');
      return;
    }
    const bars = song.bars;
    let i = 0;
    for (let k = 0; k < bars.length; k++) if (bars[k] <= engine.beat + 1e-6) i = k;
    const a = bars[i];
    const b = bars[Math.min(bars.length, i + 4)] ?? song.length;
    engine.setLoop(true, a, b === undefined ? song.length : b);
    toast('Looping this part · drag the gold handles to change it', 'info');
  };

  const cycleHands = () => {
    const order = ['both', 'R', 'L'] as const;
    const next = order[(order.indexOf(settings.hands) + 1) % 3];
    settings.set({ hands: next });
    toast(next === 'both' ? 'Both hands' : next === 'R' ? 'Right hand only' : 'Left hand only', 'info');
  };

  const fullscreen = () => {
    const el = document.documentElement;
    if (document.fullscreenElement) void document.exitFullscreen();
    else
      void el.requestFullscreen?.().then(() => {
        const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
        o.lock?.('landscape').catch(() => {});
      });
  };

  const idx = SONGS.findIndex((s) => s.id === song.id);
  const nextSong = SONGS[(idx + 1) % SONGS.length];
  const hasLeft = song.notes.some((n) => n.hand === 'L');
  const handsLabel = !hasLeft ? 'Right' : settings.hands === 'both' ? 'Both' : settings.hands === 'R' ? 'Right' : 'Left';

  return (
    <motion.div
      className="player"
      initial={{ opacity: 0, y: 30 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 20 }}
      transition={{ duration: 0.45, ease: [0.2, 0.8, 0.2, 1] }}
      style={{ ['--c1' as string]: song.palette[0], ['--c2' as string]: song.palette[2] }}
    >
      <header className="p-top">
        <button className="icon-btn" onClick={onExit} aria-label="Back to songs">
          <IconBack />
        </button>
        <div className="p-title">
          <strong>{song.title}</strong>
          <span>{song.composer}</span>
        </div>
        <button className="play-btn" onClick={() => engine.toggle()} aria-label={engine.playing ? 'Pause' : 'Play'}>
          {engine.playing ? <IconPause size={20} /> : <IconPlay size={20} />}
        </button>
        <button className="icon-btn" onClick={() => engine.restart()} aria-label="Start again">
          <IconRestart size={20} />
        </button>
        <Timeline
          engine={engine}
          beat={beat}
          loopOn={engine.loopOn}
          loopA={engine.loopA}
          loopB={engine.loopB}
          onLoopChange={(a, b) => {
            engine.setLoop(true, a, b);
            force((x) => x + 1);
          }}
        />
        <button className={`chip-btn ${engine.loopOn ? 'on gold' : ''}`} onClick={loopToggle} title="Practise one part over and over">
          <IconLoop size={18} /> <span className="hide-sm">Loop</span>
        </button>
        <div className="pop-wrap">
          <button className="chip-btn" onClick={() => setSpeedOpen((v) => !v)} title="Speed">
            <IconSpeed size={18} /> {Math.round(settings.speed * 100)}%
          </button>
          <AnimatePresence>
            {speedOpen && (
              <motion.div className="popover" initial={{ opacity: 0, y: -6, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: -6, scale: 0.96 }}>
                <Slider label="Speed" value={settings.speed} min={0.3} max={1.2} step={0.05} onChange={(v) => settings.set({ speed: v })} format={speedLabel} />
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        {hasLeft && settings.mode !== 'watch' && (
          <button className="chip-btn" onClick={cycleHands} title="Which hand you play">
            <IconHand size={18} /> <span>{handsLabel}</span>
          </button>
        )}
        {settings.mode !== 'watch' && (
          <button className={`icon-btn ${settings.listen ? 'on' : ''}`} onClick={() => settings.set({ listen: !settings.listen })} aria-label="Listen to my piano" title="Listen to my real piano">
            <IconMic size={20} />
          </button>
        )}
        <button className="icon-btn hide-desktop" onClick={fullscreen} aria-label="Full screen">
          <IconExpand size={20} />
        </button>
        <button className="icon-btn" onClick={() => setPanel(true)} aria-label="Settings">
          <IconSettings size={20} />
        </button>
      </header>

      <div className="p-stage" ref={stageRef}>
        <div className="p-notation" onClick={() => !speedOpen && engine.toggle()}>
          <canvas ref={notationRef} />
          <div className="mode-badge">
            {settings.mode === 'watch' ? 'Watching' : settings.mode === 'wait' ? 'Wait for me' : 'Play along'}
            {settings.mode !== 'watch' && settings.hands !== 'both' && hasLeft && (
              <span style={{ color: HAND_COLORS[settings.hands === 'R' ? 'R' : 'L'] }}> · {settings.hands === 'R' ? 'Right hand' : 'Left hand'}</span>
            )}
            {settings.listen && settings.mode !== 'watch' && (
              <span className="mic-meter" ref={micRef} title="What the microphone hears">
                <i />
                <span>listening</span>
              </span>
            )}
          </div>
          <button
            className={`view-toggle ${settings.pianoView === 'above' ? 'on' : ''}`}
            onClick={(e) => {
              e.stopPropagation();
              settings.set({ pianoView: settings.pianoView === 'above' ? 'angled' : 'above' });
            }}
            title={settings.pianoView === 'above' ? 'Show the piano at an angle' : 'Show the piano from above'}
            aria-label={settings.pianoView === 'above' ? 'Show the piano at an angle' : 'Show the piano from above'}
          >
            <IconView size={18} above={settings.pianoView !== 'above'} />
            <span className="hide-sm">{settings.pianoView === 'above' ? 'Angled view' : 'View from above'}</span>
          </button>
          <AnimatePresence>
            {streak >= 3 && settings.mode !== 'watch' && (
              <motion.div className="streak-chip" key="streak" initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0 }}>
                <motion.b key={streak} initial={{ scale: 1.5 }} animate={{ scale: 1 }}>
                  {streak}
                </motion.b>{' '}
                in a row
              </motion.div>
            )}
          </AnimatePresence>
          <div className="toasts">
            <AnimatePresence>
              {toasts.map((t) => (
                <motion.div
                  key={t.id}
                  className={`toast ${t.kind}`}
                  initial={{ opacity: 0, y: 16, scale: 0.8 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -16, scale: 0.9 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 26 }}
                >
                  {t.text}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
          <AnimatePresence>
            {countdown !== null && (
              <motion.div key={countdown} className="countdown" initial={{ scale: 1.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} exit={{ scale: 0.6, opacity: 0 }} transition={{ duration: 0.3 }}>
                {countdown}
              </motion.div>
            )}
          </AnimatePresence>
          <AnimatePresence>
            {!engine.playing && !stats && countdown === null && (
              <motion.button
                className="big-play"
                initial={{ opacity: 0, scale: 0.7 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.7 }}
                onClick={(e) => {
                  e.stopPropagation();
                  engine.play();
                }}
                aria-label="Play"
              >
                <IconPlay size={38} />
              </motion.button>
            )}
          </AnimatePresence>
          <AnimatePresence>
            {hint && (
              <motion.div className="hint" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}>
                {hint}
              </motion.div>
            )}
            {micError && (
              <motion.div className="hint error" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} onClick={() => setMicError(null)}>
                {micError}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <div className="p-piano">
          <canvas ref={glRef} />
        </div>
      </div>

      <AnimatePresence>{panel && <SettingsPanel onClose={() => setPanel(false)} inPlayer midiDevices={midiDevices} />}</AnimatePresence>
      <AnimatePresence>
        {stats && (
          <Results
            song={song}
            stats={stats}
            next={stats.mode === 'watch' ? song : nextSong}
            onAgain={() => {
              setStats(null);
              engine.restart();
            }}
            onNext={() => {
              setStats(null);
              if (stats.mode === 'watch') {
                settings.set({ mode: 'wait' });
                setTimeout(() => engine.restart(), 50);
              } else onSwitchSong(nextSong);
            }}
            onExit={onExit}
          />
        )}
      </AnimatePresence>
    </motion.div>
  );
}
