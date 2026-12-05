# Easy Piano

A web app (installable as a PWA) that teaches complete beginners to play beautiful songs.
A 3D keyboard with rigged guide hands shows which finger goes where, while the notes are shown
as falling bars, big letter bubbles or friendly sheet music. No music theory needed.

## Run

```bash
npm install
npm run dev          # http://localhost:5173 (also on your LAN, for testing on a phone/tablet)
npm run build        # production build in dist/ (works offline once installed)
npm run preview      # serve the production build
npm run test:songs   # check every song: bar lengths, hands, ranges (add --fingers <song-id|all>)
npm run test:hands   # play every song through the 3D hand rig (no rendering): fingertips on their keys, relaxed resting fingers (add --verbose)
npm run test:mic     # feed synthetic piano sounds through the microphone listener: melodies, soft playing, bass, chords, non-stop playing, pedal, false alarms
npm run test:loop    # practise looped parts of every song: never stuck, only the part is scored, speeds up only after clean rounds
npm run test:midi    # read MIDI files made in the test (pop arrangement, one-track file, piano piece), convert them and play them through the hand rig
npm run test:transcribe  # find the notes in synthetic piano recordings: melodies, runs, chords, octaves, pedal, noise (add --verbose, --seed N, a case name)
npm run test:record  # record a song end to end (phone and laptop microphone, keyboard to a metronome and played freely) and play it through the hand rig
```

Microphone and MIDI need a secure origin: `localhost` or HTTPS.

## Features

- **10 songs** in `src/songs/library.ts`, each with both hands and automatic fingering.
- **Three ways to show notes:** falling notes, note bubbles, sheet music. Names as C D E, Do Re Mi or off; finger numbers; colours by hand or rainbow.
- **Three ways to practise:** *Watch first*, *Wait for me* (stops until the right key is pressed) and *Play along* (keeps going and gives stars).
- **One hand at a time,** with the other hand played for you (or silent).
- **Loop a part:** drag the gold handles on the timeline; optionally speed up a little after each clean pass.
- **See the piano at an angle or from above** (button at the bottom left of the notes, or in settings).
- **Play on anything:** tap the 3D keys (multi-touch, glide), computer keyboard (Z-row and Q-row, arrows shift octave), MIDI keyboards, or a real piano through the microphone.
- **Record your own songs** from your piano (microphone), a MIDI keyboard or the computer keys, and practise them like any other song.
- Progress, stars and a daily streak are saved in the browser.

## How it fits together

| Path | What it does |
|---|---|
| `src/music/parse.ts` | Song text format → timed notes (see the comment at the top for the format) |
| `src/music/fingering.ts` | Picks comfortable fingers for every note (small dynamic programme) |
| `src/music/handPlan.ts` | Turns fingering into smooth hand + finger motion over time |
| `src/engine/engine.ts` | Playback, waiting, scoring, loops |
| `src/three/` | 3D keyboard, rigged hands (IK per finger) with a realistic skin, particles |
| `tools/hand/` | How the realistic hand is made from the MakeHuman hand in Blender (see its README) |
| `src/notation/` | The three 2D note views (canvas) |
| `src/audio/` | Sampled piano (Salamander Grand, CC-BY) and microphone pitch detection |
| `src/music/midi.ts`, `importSong.ts` | Reading MIDI files and turning them into learnable songs |
| `src/songs/mySongs.ts` | The player's own songs, kept in the browser (IndexedDB) |
| `src/music/transcribe.ts` | Finds the notes played in a recording (spectra, note templates, strikes, clean-up; see the comment at the top) |
| `src/music/recording.ts`, `midiWrite.ts` | Recorded notes → on the beat, shared between the hands → a MIDI file |
| `src/audio/recorder.ts`, `transcribeWorker.ts` | Microphone capture, metronome and key timing on the audio clock; the note finder in a worker |

### Adding a song

Add a `SongDef` to `src/songs/library.ts` with a `right` and `left` string, then run `npm run test:songs`.
Fingers are worked out automatically; force one with `@` (e.g. `E4@3`).

### Your own songs (MIDI files)

In the library, **Add a song** (or drop a `.mid` file on the page) to learn any song from a MIDI file.
You choose which part each hand plays (the melody and the bass are guessed, and you can listen to
each part), and whether each hand plays one note at a time (easier) or keeps chords. The timing is
tidied, each hand is moved to a comfortable octave, and the fingering is worked out as for every
other song. Songs added this way are kept in that browser on that device only (IndexedDB), never
uploaded and never part of the published app; they can be changed or removed from their card.

### Recording a song

**Record a song** (in *My songs*) turns your own playing into a song to practise: on your piano
through the microphone, on a MIDI keyboard or on the computer keys, to a metronome (one bar of
count-in) or freely (the beat is then found from your playing, and a tempo that drifts a little is
followed). The notes are put on the beat and shared between the hands; you can listen to the
result and tap away any wrong note before keeping it. It is then added like a MIDI file, keeping
the chords and octaves you played.

From a keyboard every key is exact. Through the microphone the notes are found from the sound
(`src/music/transcribe.ts`); on synthetic pianos (`npm run test:transcribe`) single lines, runs,
repeated notes and a melody with a bass are heard 90-100 % right, triads, octaves and pedalled
arpeggios 70-97 %, and big chords stacked in octaves 60-80 % (their upper notes are the lower
notes' own harmonics). A phone hears little below 100 Hz, so low left-hand chords are the most
likely to need a fix. The microphone's delay (a quarter of a second on some phones) is measured
from the count-in clicks it hears.

Handy URL parameters: `?song=<id>`, `&mode=watch|wait|flow`, `&view=falling|cards|sheet`, `&at=<beat>`, `&quality=high|balanced|battery`, `?open=<id>`.

## Credits

Piano samples: Salamander Grand Piano by Alexander Holm, CC-BY 3.0. All songs are public domain.
Hands: the MakeHuman base mesh (CC0), prepared with MPFB in Blender.
