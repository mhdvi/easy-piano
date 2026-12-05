/*
  Computer keyboard and MIDI keyboard input.
  Keyboard layout (like a tiny piano on your keys):
    lower octave:  Z S X D C V G B H N J M ,      (white on the bottom row, black above)
    upper octave:  Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P
  Arrow left / right shift everything down / up by an octave.
*/

const LOWER: Record<string, number> = {
  KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5, KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11, Comma: 12, KeyL: 13, Period: 14,
};
const UPPER: Record<string, number> = {
  KeyQ: 0, Digit2: 1, KeyW: 2, Digit3: 3, KeyE: 4, KeyR: 5, Digit5: 6, KeyT: 7, Digit6: 8, KeyY: 9, Digit7: 10, KeyU: 11,
  KeyI: 12, Digit9: 13, KeyO: 14, Digit0: 15, KeyP: 16, BracketLeft: 17, Equal: 18, BracketRight: 19,
};
const CODE_LABEL: Record<string, string> = { Comma: ',', Period: '.', BracketLeft: '[', BracketRight: ']', Equal: '=' };

export interface NoteHandlers {
  on: (midi: number, velocity: number) => void;
  off: (midi: number) => void;
}

export class KeyboardInput {
  /** midi of the Z key */
  base = 48;
  private down = new Map<string, number>();
  private handlers: NoteHandlers;
  private extra: (e: KeyboardEvent) => boolean;

  constructor(handlers: NoteHandlers, extra: (e: KeyboardEvent) => boolean) {
    this.handlers = handlers;
    this.extra = extra;
    window.addEventListener('keydown', this.onDown);
    window.addEventListener('keyup', this.onUp);
    window.addEventListener('blur', this.releaseAll);
  }

  /** Centre the two rows around the song's range. */
  fitTo(lo: number, hi: number) {
    const mid = (lo + hi) / 2;
    this.base = Math.max(24, Math.min(84, Math.round((mid - 12) / 12) * 12));
  }

  midiFor(code: string): number | null {
    if (code in LOWER) return this.base + LOWER[code];
    if (code in UPPER) return this.base + 12 + UPPER[code];
    return null;
  }

  /** Label of the computer key that plays `midi`, if any (prefers the lower row). */
  labelFor(midi: number): string | null {
    for (const [code, off] of Object.entries(LOWER)) if (this.base + off === midi) return CODE_LABEL[code] ?? code.replace(/^(Key|Digit)/, '');
    for (const [code, off] of Object.entries(UPPER)) if (this.base + 12 + off === midi) return CODE_LABEL[code] ?? code.replace(/^(Key|Digit)/, '');
    return null;
  }

  private onDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (this.extra(e)) return;
    if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      this.releaseAll();
      this.base = Math.max(24, Math.min(84, this.base + (e.code === 'ArrowLeft' ? -12 : 12)));
      e.preventDefault();
      return;
    }
    const midi = this.midiFor(e.code);
    if (midi === null) return;
    e.preventDefault();
    if (e.repeat || this.down.has(e.code)) return;
    this.down.set(e.code, midi);
    this.handlers.on(midi, 0.75);
  };

  private onUp = (e: KeyboardEvent) => {
    const midi = this.down.get(e.code);
    if (midi === undefined) return;
    this.down.delete(e.code);
    this.handlers.off(midi);
  };

  private releaseAll = () => {
    for (const m of this.down.values()) this.handlers.off(m);
    this.down.clear();
  };

  dispose() {
    this.releaseAll();
    window.removeEventListener('keydown', this.onDown);
    window.removeEventListener('keyup', this.onUp);
    window.removeEventListener('blur', this.releaseAll);
  }
}

export class MidiInput {
  private access: MIDIAccess | null = null;
  private handlers: NoteHandlers;
  devices: string[] = [];
  onDevices: ((names: string[]) => void) | null = null;

  constructor(handlers: NoteHandlers) {
    this.handlers = handlers;
  }

  async start(): Promise<boolean> {
    if (!('requestMIDIAccess' in navigator)) return false;
    try {
      this.access = await navigator.requestMIDIAccess();
    } catch {
      return false;
    }
    const bind = () => {
      if (!this.access) return;
      this.devices = [];
      this.access.inputs.forEach((input) => {
        this.devices.push(input.name ?? 'MIDI keyboard');
        input.onmidimessage = this.onMessage;
      });
      this.onDevices?.(this.devices);
    };
    bind();
    this.access.onstatechange = bind;
    return true;
  }

  private onMessage = (e: MIDIMessageEvent) => {
    const d = e.data;
    if (!d || d.length < 3) return;
    const cmd = d[0] & 0xf0;
    if (cmd === 0x90 && d[2] > 0) this.handlers.on(d[1], d[2] / 127);
    else if (cmd === 0x80 || (cmd === 0x90 && d[2] === 0)) this.handlers.off(d[1]);
  };

  dispose() {
    if (!this.access) return;
    this.access.inputs.forEach((input) => (input.onmidimessage = null));
    this.access.onstatechange = null;
  }
}
