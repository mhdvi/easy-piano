import { motion } from 'framer-motion';
import { useEffect, useState, type ReactNode } from 'react';
import { mic } from '../audio/mic.ts';
import { noteLabel } from '../music/theory.ts';
import { useSettings, type NotationStyle } from '../state/store.ts';
import { IconClose } from './Icons.tsx';
import { Segmented, Slider, Toggle, speedLabel } from './ui.tsx';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="set-section">
      <h4>{title}</h4>
      {children}
    </section>
  );
}

const VIEWS: { value: NotationStyle; title: string; text: string }[] = [
  { value: 'falling', title: 'Falling notes', text: 'Bars fall onto the keys' },
  { value: 'cards', title: 'Note bubbles', text: 'Big letters slide by' },
  { value: 'sheet', title: 'Sheet music', text: 'Real notes, made friendly' },
];

function ViewPreview({ kind }: { kind: NotationStyle }) {
  if (kind === 'falling')
    return (
      <svg viewBox="0 0 60 36">
        {[6, 16, 26, 36, 46].map((x, i) => (
          <rect key={x} x={x} y={4 + (i % 3) * 7} width={7} height={10 + (i % 2) * 8} rx={2} fill={i % 2 ? '#ff5cae' : '#38e1ff'} />
        ))}
        <rect x={2} y={32} width={56} height={3} rx={1.5} fill="#fff" opacity={0.6} />
      </svg>
    );
  if (kind === 'cards')
    return (
      <svg viewBox="0 0 60 36">
        {[
          [8, 8],
          [22, 4],
          [36, 12],
          [48, 6],
        ].map(([x, y], i) => (
          <rect key={i} x={x} y={y} width={11} height={9} rx={4.5} fill="#38e1ff" />
        ))}
        {[
          [10, 24],
          [32, 26],
        ].map(([x, y], i) => (
          <rect key={i} x={x} y={y} width={18} height={8} rx={4} fill="#ff5cae" />
        ))}
        <rect x={13} y={0} width={1.5} height={36} fill="#fff" opacity={0.7} />
      </svg>
    );
  return (
    <svg viewBox="0 0 60 36">
      {[0, 1, 2, 3, 4].map((i) => (
        <rect key={i} x={2} y={6 + i * 4} width={56} height={0.8} fill="#fff" opacity={0.5} />
      ))}
      {[
        [12, 20],
        [22, 16],
        [32, 12],
        [42, 14],
      ].map(([x, y], i) => (
        <ellipse key={i} cx={x} cy={y} rx={3.2} ry={2.4} fill="#38e1ff" />
      ))}
    </svg>
  );
}

function MicMeter() {
  const [r, setR] = useState(mic.reading);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setR({ ...mic.reading });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div className="mic-meter">
      <div className="mic-bar">
        <span style={{ width: `${Math.round(r.level * 100)}%` }} />
      </div>
      <b>{mic.active ? (r.midi !== null ? noteLabel(r.midi, 'letters', true) : '…') : 'off'}</b>
    </div>
  );
}

export function SettingsPanel({ onClose, inPlayer, midiDevices }: { onClose: () => void; inPlayer: boolean; midiDevices: string[] }) {
  const s = useSettings();
  return (
    <motion.div className="drawer-backdrop" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
      <motion.aside
        className="drawer"
        onClick={(e) => e.stopPropagation()}
        initial={{ x: '105%' }}
        animate={{ x: 0 }}
        exit={{ x: '105%' }}
        transition={{ type: 'spring', stiffness: 320, damping: 34 }}
      >
        <header>
          <h3>Settings</h3>
          <button className="icon-btn" onClick={onClose} aria-label="Close settings">
            <IconClose />
          </button>
        </header>
        <div className="drawer-scroll">
          <Section title="How notes are shown">
            <div className="view-grid">
              {VIEWS.map((v) => (
                <button key={v.value} className={`view-card ${s.notation === v.value ? 'on' : ''}`} onClick={() => s.set({ notation: v.value })}>
                  <ViewPreview kind={v.value} />
                  <strong>{v.title}</strong>
                  <small>{v.text}</small>
                </button>
              ))}
            </div>
            <div className="sheet-row">
              <span className="row-label">Note names</span>
              <Segmented
                size="sm"
                value={s.names}
                onChange={(v) => s.set({ names: v })}
                options={[
                  { value: 'letters', label: 'C D E' },
                  { value: 'solfege', label: 'Do Re Mi' },
                  { value: 'none', label: 'Off' },
                ]}
              />
            </div>
            <div className="sheet-row">
              <span className="row-label">Colours</span>
              <Segmented
                size="sm"
                value={s.colors}
                onChange={(v) => s.set({ colors: v })}
                options={[
                  { value: 'hands', label: 'By hand' },
                  { value: 'rainbow', label: 'Rainbow' },
                ]}
              />
            </div>
            <Toggle checked={s.showFingers} onChange={(v) => s.set({ showFingers: v })} label="Finger numbers" hint="1 thumb · 2 pointer · 3 middle · 4 ring · 5 pinky" />
            <Toggle checked={s.keyLabels} onChange={(v) => s.set({ keyLabels: v })} label="Names on the keys" />
            <div className="sheet-row">
              <span className="row-label">See the piano</span>
              <Segmented
                size="sm"
                value={s.pianoView}
                onChange={(v) => s.set({ pianoView: v })}
                options={[
                  { value: 'angled', label: 'At an angle' },
                  { value: 'above', label: 'From above' },
                ]}
              />
            </div>
            <Toggle checked={s.showHands} onChange={(v) => s.set({ showHands: v })} label="Show the 3D guide hands" />
          </Section>

          <Section title="Practice">
            <div className="sheet-row">
              <span className="row-label">Mode</span>
              <Segmented
                size="sm"
                value={s.mode}
                onChange={(v) => s.set({ mode: v })}
                options={[
                  { value: 'watch', label: 'Watch' },
                  { value: 'wait', label: 'Wait for me' },
                  { value: 'flow', label: 'Play along' },
                ]}
              />
            </div>
            <div className="sheet-row">
              <span className="row-label">Hands</span>
              <Segmented
                size="sm"
                value={s.hands}
                onChange={(v) => s.set({ hands: v })}
                options={[
                  { value: 'both', label: 'Both' },
                  { value: 'R', label: 'Right' },
                  { value: 'L', label: 'Left' },
                ]}
              />
            </div>
            <Toggle checked={s.otherHandPlays} onChange={(v) => s.set({ otherHandPlays: v })} label="Play the other hand for me" hint="When practising one hand" />
            <Slider label="Speed" value={s.speed} min={0.3} max={1.2} step={0.05} onChange={(v) => s.set({ speed: v })} format={speedLabel} />
            <Toggle checked={s.autoSpeedUp} onChange={(v) => s.set({ autoSpeedUp: v })} label="Speed up a little each loop" hint="When you play a looped part cleanly" />
            <Toggle checked={s.countIn} onChange={(v) => s.set({ countIn: v })} label="Count me in" hint="A few clicks before the music starts" />
            <Toggle checked={s.beatClicks} onChange={(v) => s.set({ beatClicks: v })} label="Beat clicks" hint="A soft tick to keep time" />
          </Section>

          <Section title="Sound & playing">
            <Slider label="Volume" value={s.volume} min={0} max={1} step={0.05} onChange={(v) => s.set({ volume: v })} format={(v) => `${Math.round(v * 100)}%`} />
            <Toggle
              checked={s.listen}
              onChange={(v) => s.set({ listen: v })}
              label="Listen to my real piano"
              hint="Uses the microphone. Best in a quiet room."
            />
            {s.listen && (
              <>
                <MicMeter />
                <Slider label="Microphone sensitivity" value={s.micSensitivity} min={0} max={1} step={0.05} onChange={(v) => s.set({ micSensitivity: v })} format={(v) => `${Math.round(v * 100)}%`} />
                <Toggle checked={s.anyOctave} onChange={(v) => s.set({ anyOctave: v })} label="Same note anywhere counts" hint="Any C counts as a C, high or low" />
              </>
            )}
            <div className="info-row">
              <span>MIDI keyboard</span>
              <b>{midiDevices.length ? midiDevices.join(', ') : 'Plug one in to use it'}</b>
            </div>
            <Toggle
              checked={s.keyboardHints}
              onChange={(v) => s.set({ keyboardHints: v })}
              label="Show computer-key letters"
              hint="Play with your keyboard: bottom row Z X C V… and top row Q W E R…. Arrow keys move up and down."
            />
          </Section>

          <Section title="Looks">
            <div className="sheet-row">
              <span className="row-label">Graphics</span>
              <Segmented
                size="sm"
                value={s.quality}
                onChange={(v) => s.set({ quality: v })}
                options={[
                  { value: 'high', label: 'Gorgeous' },
                  { value: 'balanced', label: 'Balanced' },
                  { value: 'battery', label: 'Battery saver' },
                ]}
              />
            </div>
            <Toggle checked={s.keepAwake} onChange={(v) => s.set({ keepAwake: v })} label="Keep the screen on" hint="So it does not go dark while you play" />
          </Section>
          {!inPlayer && <p className="drawer-foot">Easy Piano · made for people who just want to play.</p>}
        </div>
      </motion.aside>
    </motion.div>
  );
}

export { speedLabel };
