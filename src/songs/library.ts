import type { SongDef } from '../music/types.ts';

// All pieces are traditional or by composers who died long ago (public domain).
// Arrangements are simplified for people playing their very first songs.

const rep = (s: string, n: number) => Array(n).fill(s).join(' ');

/* ---------- Ode to Joy ---------- */
const odeA = 'E4 E4 F4 G4 | G4 F4 E4 D4 | C4 C4 D4 E4 |';
const odeToJoy: SongDef = {
  id: 'ode-to-joy',
  title: 'Ode to Joy',
  composer: 'Ludwig van Beethoven',
  blurb: 'The happiest tune ever written, and your right hand barely has to move.',
  level: 1,
  bpm: 104,
  beatsPerBar: 4,
  mood: 'Joyful',
  tags: ['Classical', 'First steps'],
  palette: ['#ffcf5c', '#ff7a59', '#ff3d77'],
  right: `${odeA} E4_1.5 D4_0.5 D4_2 |
          ${odeA} D4_1.5 C4_0.5 C4_2 |
          D4 D4 E4 C4 | D4 E4_0.5 F4_0.5 E4 C4 | D4 E4_0.5 F4_0.5 E4 D4 | C4 D4 G3_2 |
          ${odeA} D4_1.5 C4_0.5 C4_2 |`,
  left: `C3_4 | G2_4 | C3_4 | G2_4 |
         C3_4 | G2_4 | C3_4 | G2_2 C3_2 |
         G2_4 | G2_2 C3_2 | G2_4 | C3_2 G2_2 |
         C3_4 | G2_4 | C3_4 | G2_2 C3_2 |`,
};

/* ---------- Twinkle Twinkle ---------- */
const twinkle: SongDef = {
  id: 'twinkle',
  title: 'Twinkle, Twinkle, Little Star',
  composer: 'Traditional',
  blurb: 'Everyone knows it. A perfect first song: slow, gentle and only white keys.',
  level: 1,
  bpm: 96,
  beatsPerBar: 4,
  mood: 'Dreamy',
  tags: ['Lullabies & folk', 'First steps'],
  palette: ['#7cf7ff', '#6b8cff', '#8a5cff'],
  right: `C4 C4 G4 G4 | A4 A4 G4_2 | F4 F4 E4 E4 | D4 D4 C4_2 |
          G4 G4 F4 F4 | E4 E4 D4_2 | G4 G4 F4 F4 | E4 E4 D4_2 |
          C4 C4 G4 G4 | A4 A4 G4_2 | F4 F4 E4 E4 | D4 D4 C4_2 |`,
  left: `C3_4 | F3_2 C3_2 | F3_2 C3_2 | G3_2 C3_2 |
         C3_2 F3_2 | C3_2 G3_2 | C3_2 F3_2 | C3_2 G3_2 |
         C3_4 | F3_2 C3_2 | F3_2 C3_2 | G3_2 C3_2 |`,
};

/* ---------- Für Elise ---------- */
const elise7 = `E5_0.5 D#5_0.5 E5_0.5 B4_0.5 D5_0.5 C5_0.5 | A4_1 r_0.5 C4_0.5 E4_0.5 A4_0.5 |
  B4_1 r_0.5 E4_0.5 G#4_0.5 B4_0.5 | C5_1 r_0.5 E4_0.5 E5_0.5 D#5_0.5 |
  E5_0.5 D#5_0.5 E5_0.5 B4_0.5 D5_0.5 C5_0.5 | A4_1 r_0.5 C4_0.5 E4_0.5 A4_0.5 |
  B4_1 r_0.5 E4_0.5 C5_0.5 B4_0.5 |`;
const eliseL7 = `r_3 | A2_0.5 E3_0.5 A3_0.5 r_1.5 | E2_0.5 E3_0.5 G#3_0.5 r_1.5 | A2_0.5 E3_0.5 A3_0.5 r_1.5 |
  r_3 | A2_0.5 E3_0.5 A3_0.5 r_1.5 | E2_0.5 E3_0.5 G#3_0.5 r_1.5 |`;
const furElise: SongDef = {
  id: 'fur-elise',
  title: 'Für Elise',
  composer: 'Ludwig van Beethoven',
  blurb: 'The famous rocking opening. Your hands take turns, like a conversation.',
  level: 4,
  bpm: 132,
  beatsPerBar: 3,
  pickup: 1,
  mood: 'Tender',
  tags: ['Classical'],
  palette: ['#ff9ad5', '#c86bff', '#5b4bff'],
  right: `E5_0.5 D#5_0.5 | ${elise7} A4_1 r_1 E5_0.5 D#5_0.5 |
          ${elise7} A4_1 r_0.5 B4_0.5 C5_0.5 D5_0.5 |
          E5_1.5 G4_0.5 F5_0.5 E5_0.5 | D5_1.5 F4_0.5 E5_0.5 D5_0.5 | C5_1.5 E4_0.5 D5_0.5 C5_0.5 |
          B4_1 r_0.5 E4_0.5 E5_0.5 D#5_0.5 |
          ${elise7} A4_3 |`,
  left: `r_1 | ${eliseL7} A2_0.5 E3_0.5 A3_0.5 r_1.5 |
         ${eliseL7} A2_0.5 E3_0.5 A3_0.5 r_1.5 |
         C3_0.5 G3_0.5 C4_0.5 r_1.5 | G2_0.5 G3_0.5 B3_0.5 r_1.5 | A2_0.5 E3_0.5 A3_0.5 r_1.5 |
         E2_0.5 E3_0.5 G#3_0.5 r_1.5 |
         ${eliseL7} A2_0.5 E3_0.5 A3_2 |`,
};

/* ---------- Canon in D ---------- */
const canonBass = 'D3_2 A2_2 | B2_2 F#2_2 | G2_2 D3_2 | G2_2 A2_2 |';
const canon: SongDef = {
  id: 'canon-in-d',
  title: 'Canon in D',
  composer: 'Johann Pachelbel',
  blurb: 'The wedding classic. The left hand walks the same calm path again and again.',
  level: 3,
  bpm: 76,
  beatsPerBar: 4,
  mood: 'Romantic',
  tags: ['Classical'],
  palette: ['#ffe3a3', '#ffb86b', '#e86a92'],
  right: `F#5_2 E5_2 | D5_2 C#5_2 | B4_2 A4_2 | B4_2 C#5_2 |
          D5_2 C#5_2 | B4_2 A4_2 | G4_2 F#4_2 | G4_2 E4_2 |
          D4 F#4 A4 G4 | F#4 D4 F#4 E4 | D4 B3 D4 A4 | G4 B4 A4 G4 |
          F#4 D4 E4 C#5 | D5 F#5 A5 A4 | B4 G4 A4 F#4 | D4 D5 D5_1.5 C#5_0.5 |
          D5_4 |`,
  left: `${rep(canonBass, 4)} D3+A3_4 |`,
};

/* ---------- Moonlight Sonata ---------- */
const tri = (a: string, b: string, c: string) => `${a}_1/3 ${b}_1/3 ${c}_1/3`;
const csm = tri('G#3', 'C#4', 'E4');
const moonRH4 = `${rep(csm, 4)} | ${rep(csm, 4)} |
  ${rep(tri('A3', 'C#4', 'E4'), 2)} ${rep(tri('A3', 'D4', 'F#4'), 2)} |
  ${tri('G#3', 'C4', 'F#4')} ${tri('G#3', 'C#4', 'E4')} ${tri('G#3', 'C#4', 'D#4')} ${tri('F#3', 'C4', 'D#4')} |`;
const moonLH4 = 'C#2+C#3_4 | B1+B2_4 | A1+A2_2 F#1+F#2_2 | G#1+G#2_4 |';
const moonlight: SongDef = {
  id: 'moonlight',
  title: 'Moonlight Sonata',
  composer: 'Ludwig van Beethoven',
  blurb: 'Slow ripples of three notes over deep low tones. Hauntingly beautiful.',
  level: 4,
  bpm: 54,
  beatsPerBar: 4,
  mood: 'Mysterious',
  tags: ['Classical'],
  palette: ['#9fd3ff', '#3f6bff', '#1b1446'],
  right: `${moonRH4} ${moonRH4} ${rep(csm, 4)} | G#3+C#4+E4_4 |`,
  left: `${moonLH4} ${moonLH4} C#2+C#3_4 | C#2+C#3_4 |`,
};

/* ---------- Gymnopédie No. 1 ---------- */
const gymG = 'G2 B2+D3+F#3_2 |';
const gymD = 'D2 A2+C#3+F#3_2 |';
const gymnopedie: SongDef = {
  id: 'gymnopedie',
  title: 'Gymnopédie No. 1',
  composer: 'Erik Satie',
  blurb: 'Floating and peaceful. The left hand rocks back and forth like a slow swing.',
  level: 3,
  bpm: 72,
  beatsPerBar: 3,
  mood: 'Peaceful',
  tags: ['Classical'],
  palette: ['#b8fff1', '#5fd4c4', '#2b6f8f'],
  right: `r_3 | r_3 | r_3 | r_3 |
          r_1 F#5 A5 | G5 F#5 C#5 | B4 C#5 D5 | A4_3 | F#4_12 |
          r_1 F#5 A5 | G5 F#5 C#5 | B4 C#5 D5 | A4_3 | C#5_3 | F#5_3 | E5_6 |
          D5_6 |`,
  left: `${rep(`${gymG} ${gymD}`, 11)}`,
};

/* ---------- Amazing Grace ---------- */
const amazingGrace: SongDef = {
  id: 'amazing-grace',
  title: 'Amazing Grace',
  composer: 'Traditional',
  blurb: 'A warm, slow melody that sings. Perfect for feeling the music.',
  level: 2,
  bpm: 84,
  beatsPerBar: 3,
  pickup: 1,
  mood: 'Uplifting',
  tags: ['Lullabies & folk'],
  palette: ['#ffd8a8', '#f59f6b', '#b65cff'],
  right: `G3 | C4_2 E4_0.5 C4_0.5 | E4_2 D4 | C4_2 A3 | G3_2 G3 |
          C4_2 E4_0.5 C4_0.5 | E4_2 D4 | G4_5 E4 |
          G4_2 E4_0.5 C4_0.5 | E4_2 D4 | C4_2 A3 | G3_2 G3 |
          C4_2 E4_0.5 C4_0.5 | E4_2 D4 | C4_3 |`,
  left: `r_1 | C3_3 | E3_3 | F3_3 | C3_3 |
         C3_3 | E3_3 | G2_3 | G2_3 |
         C3_3 | E3_3 | F3_3 | C3_3 |
         C3_3 | G2_3 | C3_3 |`,
};

/* ---------- Greensleeves ---------- */
const Am = 'A2+E3_3';
const C = 'C3+G3_3';
const G = 'G2+D3_3';
const E = 'E2+B2_3';
const gsVerse = `C5_2 D5 | E5_1.5 F5_0.5 E5 | D5_2 B4 | G4_1.5 A4_0.5 B4 |`;
const gsChorus = `G5_3 | G5_1.5 F#5_0.5 E5 | D5_2 B4 | G4_1.5 A4_0.5 B4 |`;
const greensleeves: SongDef = {
  id: 'greensleeves',
  title: 'Greensleeves',
  composer: 'Traditional English',
  blurb: 'A swaying old English song. The left hand keeps one simple shape all the way.',
  level: 3,
  bpm: 100,
  beatsPerBar: 3,
  pickup: 1,
  mood: 'Wistful',
  tags: ['Lullabies & folk'],
  palette: ['#c6ff9e', '#4fd18b', '#1f7a6a'],
  right: `A4 | ${gsVerse} C5_2 A4 | A4_1.5 G#4_0.5 A4 | B4_2 G#4 | E4_2 A4 |
          ${gsVerse} C5_1.5 B4_0.5 A4 | G#4_1.5 F#4_0.5 G#4 | A4_6 |
          ${gsChorus} C5_2 A4 | A4_1.5 G#4_0.5 A4 | B4_2 G#4 | E4_3 |
          ${gsChorus} C5_1.5 B4_0.5 A4 | G#4_1.5 F#4_0.5 G#4 | A4_6 |`,
  left: `r_1 | ${Am} | ${C} | ${G} | ${E} | ${Am} | ${E} | ${E} | ${E} |
         ${Am} | ${C} | ${G} | ${E} | ${Am} | ${E} | ${Am} | ${Am} |
         ${C} | ${E} | ${G} | ${E} | ${Am} | ${E} | ${E} | ${E} |
         ${C} | ${E} | ${G} | ${E} | ${Am} | ${E} | ${Am} | ${Am} |`,
};

/* ---------- Brahms' Lullaby ---------- */
const lullaby: SongDef = {
  id: 'brahms-lullaby',
  title: 'Lullaby',
  composer: 'Johannes Brahms',
  blurb: 'The gentlest song in the world. Play it softly and slowly.',
  level: 2,
  bpm: 80,
  beatsPerBar: 3,
  pickup: 1,
  mood: 'Gentle',
  tags: ['Lullabies & folk', 'First steps'],
  palette: ['#ffe6f7', '#ffa6d1', '#9a7bff'],
  right: `E4_0.5 E4_0.5 | G4_2 E4_0.5 E4_0.5 | G4_2 E4_0.5 G4_0.5 | C5 B4_1.5 A4_0.5 | A4 G4 D4_0.5 E4_0.5 |
          F4 D4 D4_0.5 E4_0.5 | F4_2 D4_0.5 F4_0.5 | B4_0.5 A4_0.5 G4 B4 | C5_2 C4_0.5 C4_0.5 |
          C5_2 A4_0.5 F4_0.5 | G4_2 E4_0.5 C4_0.5 | F4 G4 A4 | G4_2 C4_0.5 C4_0.5 |
          C5_2 A4_0.5 F4_0.5 | G4_2 E4_0.5 C4_0.5 | F4 E4 D4 | C4_3 |`,
  left: `r_1 | C3_3 | C3_3 | G2_3 | G2_3 |
         G2_3 | G2_3 | G2_3 | C3_3 |
         F3_3 | C3_3 | G2_3 | C3_3 |
         F3_3 | C3_3 | G2_3 | C3_3 |`,
};

/* ---------- Minuet in G ---------- */
const minA = `D5 G4_0.5 A4_0.5 B4_0.5 C5_0.5 | D5 G4 G4 | E5 C5_0.5 D5_0.5 E5_0.5 F#5_0.5 | G5 G4 G4 |
  C5 D5_0.5 C5_0.5 B4_0.5 A4_0.5 | B4 C5_0.5 B4_0.5 A4_0.5 G4_0.5 |`;
const minuet: SongDef = {
  id: 'minuet-in-g',
  title: 'Minuet in G',
  composer: 'Christian Petzold',
  blurb: 'A graceful little dance that has opened countless first piano books.',
  level: 2,
  bpm: 100,
  beatsPerBar: 3,
  mood: 'Elegant',
  tags: ['Classical'],
  palette: ['#fff1a8', '#ffc24d', '#ff7f50'],
  right: `${minA} F#4 G4_0.5 A4_0.5 B4_0.5 G4_0.5 | A4_3 |
          ${minA} A4 B4_0.5 A4_0.5 G4_0.5 F#4_0.5 | G4_3 |`,
  left: `G3+B3+D4_2 A3 | B3_3 | C4_3 | B3_3 | A3_3 | G3_3 | D4 B3 G3 | D4 D3 C4 |
         B3_3 | G3_3 | C4_3 | B3_3 | A3_3 | G3_3 | D3_3 | G3 D3 G2 |`,
};

export const SONG_DEFS: SongDef[] = [
  twinkle,
  odeToJoy,
  lullaby,
  amazingGrace,
  minuet,
  greensleeves,
  canon,
  gymnopedie,
  furElise,
  moonlight,
];
