import { motion } from 'framer-motion';
import { useId, type ReactNode } from 'react';

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
}: {
  value: T;
  options: { value: T; label: ReactNode; hint?: string }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'md';
}) {
  const id = useId();
  return (
    <div className={`seg seg-${size}`} role="radiogroup">
      {options.map((o) => (
        <button
          key={o.value}
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'on' : ''}
          onClick={() => onChange(o.value)}
          title={o.hint}
        >
          {value === o.value && <motion.span layoutId={`seg-${id}`} className="seg-pill" transition={{ type: 'spring', stiffness: 500, damping: 38 }} />}
          <span className="seg-label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode }) {
  return (
    <label className="toggle-row">
      <span className="toggle-text">
        <span>{label}</span>
        {hint && <small>{hint}</small>}
      </span>
      <button role="switch" aria-checked={checked} className={`switch ${checked ? 'on' : ''}`} onClick={() => onChange(!checked)}>
        <motion.span className="knob" layout transition={{ type: 'spring', stiffness: 600, damping: 34 }} />
      </button>
    </label>
  );
}

export function Slider({
  value,
  min,
  max,
  step,
  onChange,
  format,
  label,
}: {
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
  format?: (v: number) => string;
  label?: ReactNode;
}) {
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <div className="slider-row">
      {label && (
        <div className="slider-head">
          <span>{label}</span>
          <b>{format ? format(value) : value}</b>
        </div>
      )}
      <input
        type="range"
        className="slider"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ ['--pct' as string]: `${pct}%` }}
        onChange={(e) => onChange(parseFloat(e.target.value))}
      />
    </div>
  );
}

export function speedLabel(v: number): string {
  if (v <= 0.4) return `Very slow · ${Math.round(v * 100)}%`;
  if (v <= 0.65) return `Slow · ${Math.round(v * 100)}%`;
  if (v < 0.95) return `Relaxed · ${Math.round(v * 100)}%`;
  if (v <= 1.05) return 'Full speed';
  return `Fast · ${Math.round(v * 100)}%`;
}

export function LevelDots({ level }: { level: number }) {
  return (
    <span className="level-dots" aria-label={`Level ${level} of 4`}>
      {[1, 2, 3, 4].map((i) => (
        <i key={i} className={i <= level ? 'on' : ''} />
      ))}
    </span>
  );
}
