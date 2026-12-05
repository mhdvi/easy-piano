import { create } from 'zustand';
import { parseMidi } from '../music/midi.ts';
import { midiToSong, type ImportChoice } from '../music/importSong.ts';
import type { Song } from '../music/types.ts';

/*
  The player's own songs, imported from MIDI files. They are kept in this browser's storage
  (IndexedDB) on this device only: the MIDI file as it was, and the choices made when adding it
  (which part each hand plays), so a song can be changed later and gets every improvement to the
  converter. Nothing is uploaded anywhere.
*/

export interface MySongRecord {
  id: string;
  fileName: string;
  title: string;
  artist: string;
  addedAt: number;
  midi: ArrayBuffer;
  choice: ImportChoice;
}

const DB_NAME = 'easy-piano';
const STORE = 'my-songs';

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const tx = d.transaction(STORE, mode);
        const req = fn(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = () => reject(tx.error ?? req.error);
        tx.onabort = () => reject(tx.error ?? new Error('Could not save'));
      }),
  );
}

export function buildMySong(rec: MySongRecord): Song {
  return midiToSong(parseMidi(rec.midi), rec.choice, { id: rec.id, title: rec.title, artist: rec.artist });
}

export const newSongId = () => `my-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

interface MySongsState {
  records: MySongRecord[];
  songs: Song[];
  loaded: boolean;
  load: () => Promise<void>;
  save: (rec: MySongRecord) => Promise<Song>;
  remove: (id: string) => Promise<void>;
}

const sortNewest = (a: MySongRecord, b: MySongRecord) => b.addedAt - a.addedAt;

export const useMySongs = create<MySongsState>()((set, get) => ({
  records: [],
  songs: [],
  loaded: false,
  load: async () => {
    if (get().loaded) return;
    try {
      const all = (await run('readonly', (s) => s.getAll() as IDBRequest<MySongRecord[]>)).sort(sortNewest);
      const songs: Song[] = [];
      const records: MySongRecord[] = [];
      for (const rec of all) {
        try {
          songs.push(buildMySong(rec));
          records.push(rec);
        } catch (err) {
          console.warn('Could not open a saved song', rec.title, err);
        }
      }
      set({ records, songs, loaded: true });
    } catch (err) {
      console.warn('Saved songs are not available in this browser', err);
      set({ loaded: true });
    }
  },
  save: async (rec) => {
    const song = buildMySong(rec);
    await run('readwrite', (s) => s.put(rec));
    // ask the browser to keep the songs even when space runs low (it may say no; they still save)
    void navigator.storage?.persist?.().catch(() => false);
    const records = [rec, ...get().records.filter((r) => r.id !== rec.id)].sort(sortNewest);
    const songs = records.map((r) => (r.id === rec.id ? song : get().songs.find((s) => s.id === r.id)!)).filter(Boolean);
    set({ records, songs });
    return song;
  },
  remove: async (id) => {
    await run('readwrite', (s) => s.delete(id));
    set({ records: get().records.filter((r) => r.id !== id), songs: get().songs.filter((s) => s.id !== id) });
  },
}));
