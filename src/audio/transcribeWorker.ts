// Finds the notes in a recording away from the page, so the screen stays smooth while it works.
import { transcribe } from '../music/transcribe.ts';

export interface TranscribeRequest {
  audio: Float32Array;
  sampleRate: number;
}

export type TranscribeReply =
  | { type: 'progress'; fraction: number }
  | { type: 'done'; notes: { midi: number; start: number; end: number; velocity: number }[] }
  | { type: 'error'; message: string };

const post = (m: TranscribeReply) => (self as unknown as { postMessage: (m: TranscribeReply) => void }).postMessage(m);

self.onmessage = (e: MessageEvent<TranscribeRequest>) => {
  try {
    let last = 0;
    const notes = transcribe(e.data.audio, e.data.sampleRate, {
      onProgress: (fraction) => {
        if (fraction - last >= 0.02 || fraction === 1) {
          last = fraction;
          post({ type: 'progress', fraction });
        }
      },
    });
    post({ type: 'done', notes });
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
