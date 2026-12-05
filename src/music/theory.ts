// Small helpers for note numbers. MIDI 60 = middle C (C4).

const PC_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const SOLFEGE = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
const LETTER_OFFSET: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Position of each pitch class measured in white keys from C (black keys sit halfway). */
const WHITE_POS = [0, 0.5, 1, 1.5, 2, 3, 3.5, 4, 4.5, 5, 5.5, 6];

export function isBlack(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

/** Continuous position in white-key units (white keys are integers, black keys are +0.5). */
export function keyPos(midi: number): number {
  const octave = Math.floor(midi / 12);
  return octave * 7 + WHITE_POS[((midi % 12) + 12) % 12];
}

export function parseNoteName(name: string): number {
  const m = /^([A-Ga-g])([#b]?)(-?\d)$/.exec(name.trim());
  if (!m) throw new Error(`Bad note name "${name}"`);
  const letter = m[1].toUpperCase();
  let pc = LETTER_OFFSET[letter];
  if (m[2] === '#') pc += 1;
  if (m[2] === 'b') pc -= 1;
  return (parseInt(m[3], 10) + 1) * 12 + pc;
}

export type NameStyle = 'letters' | 'solfege' | 'none';

export function noteLabel(midi: number, style: NameStyle, withOctave = false): string {
  if (style === 'none') return '';
  const pc = ((midi % 12) + 12) % 12;
  const base = style === 'solfege' ? SOLFEGE[pc] : PC_NAMES[pc];
  const pretty = base.replace('#', '♯');
  return withOctave ? `${pretty}${Math.floor(midi / 12) - 1}` : pretty;
}

export function midiToFreq(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function freqToMidi(freq: number): number {
  return 69 + 12 * Math.log2(freq / 440);
}

/** Lowest white key at or below the given note. */
export function whiteAtOrBelow(midi: number): number {
  let m = midi;
  while (isBlack(m)) m--;
  return m;
}

export function whiteAtOrAbove(midi: number): number {
  let m = midi;
  while (isBlack(m)) m++;
  return m;
}
