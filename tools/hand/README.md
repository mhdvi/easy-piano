# The realistic guide hand

The 3D guide hands are the right hand of the MakeHuman base mesh (CC0), made with the
[MPFB](https://extensions.blender.org/add-ons/mpfb/) add-on for Blender. The left hand is the same
mesh mirrored.

The app moves the hand with its own simple skeleton: a palm, and three joints per finger, each
finger bending in its own plane (`src/three/HandRig.ts`). The export lines the MakeHuman hand up
with that skeleton:

1. Builds a default MakeHuman human with the `default` rig and its skin weights.
2. Measures the right hand: knuckles, joints and fingertips. One app unit is one white key
   (23.5 mm); the hand is 8% larger than the average MakeHuman hand, a pianist-sized hand.
3. Fits each finger's bending plane and gently poses the MakeHuman fingers into it (the thumb
   needs this; the fingers move by a millimetre or two).
4. Keeps the hand and a little forearm, smooths it with one level of subdivision, marks the nails
   and the forearm fade, and writes the mesh with its skin weights mapped to the app's joints.

The nails: MakeHuman models a fold (a groove) around each nail, and each fingertip is rolled about
its bone by a different amount. For each finger the export tries many nail outlines (roll, width,
where the cuticle sits) and keeps the one that runs along the most groove without enclosing any.
It stores a smooth signed distance to that outline per vertex, and the shader cuts it at 0.5, so
the nail edge stays crisp and never smears onto the finger.

## Rebuild

Needs Blender with MPFB installed. Nothing is rendered; it takes a few seconds.

```bash
blender --background --python tools/hand/export_hand.py   # writes public/models/hand.bin and tools/hand/hand-rig.json
node tools/hand/apply-rig.mjs                              # copies the joints into src/three/HandRig.ts
npm run test:hands                                         # the fingertips must still land on their keys
```

## Look at it without a browser

```bash
node tools/hand/preview.mjs hand.png                                              # the hand as modelled
node --experimental-strip-types tools/hand/pose-preview.ts moonlight R 1.3 posed.json  # posed by the app at beat 1.3
node tools/hand/preview.mjs posed.png posed.json
```

`preview.mjs` draws the hand from above, from the thumb side, from the front and from below with
a small software renderer (CPU only). Options, as environment variables:

- `ZOOM=8 FINGER=2` - close up on one fingertip (0 thumb .. 4 little finger)
- `WIRE=1` - draw the mesh's edges
- `CREASE=8` - mark edges where the surface bends more than 8 degrees: grooves blue, ridges red
- `HAND_BIN=path` - draw another hand file, such as the unsmoothed mesh from
  `HAND_SUBDIV=0 HAND_OUT=some/folder blender --background --python tools/hand/export_hand.py`
