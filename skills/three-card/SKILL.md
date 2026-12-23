---
name: three-card
description: >
  Build any physical card as a real 3D object in Three.js and animate it as a
  HyperFrames video: credit and bank cards, metal cards, trading cards with
  holographic foil, business cards, ID and conference badges, event tickets and
  boarding passes, playing cards and fanned hands, tarot, postcards, gift and
  membership cards, or any custom size. Faces are painted from a JSON spec
  (gradients, text, images, chips, stripes, barcodes, patterns, foil stamping),
  the card has real thickness, bevelled edges, gloss/metal/holo finishes, a
  glint sweep and a contact shadow, and moves through presets (showcase,
  flip-reveal, hero-tilt, drop-in, spin, deal) or your own keyframes. An overlay
  mode puts glass or solid 3D info cards over footage in an existing HyperFrames
  film, in front of or behind a cutout, with text that lands on cue. Trigger
  on: "3D card", "card flip video", "credit card animation", "holo card",
  "trading card reveal", "spinning badge", "ticket reveal", "card mockup video",
  "3D cards over footage", "floating info cards behind the speaker".
---

# three-card

A card is described in one JSON spec. `scripts/new-card.mjs` validates it and
writes a complete HyperFrames project; the engine (`assets/kit/card3d.js`)
builds the card in Three.js and drives it from a paused GSAP timeline, so every
frame is a pure function of time and renders identically.

There are two modes: **standalone** (the default) makes a complete card video,
and **overlay** adds a layer of cards to a film that already exists. For an
overlay, read [references/overlay.md](references/overlay.md) and follow the
workflow there instead of steps 1 to 3 below.

## When to use, when not

Use it when the subject is a **card-shaped object**: anything flat, rounded and
printed on two sides, alone or in a group (a fan, a stack, a spread). One spec
covers most variations: shape and size, two faces, finish, foil, motion.

Do not use it for:

- product UI or website screenshots: HyperFrames' rule is that real UI is never
  tilted into 3D (put a screen on a card only when it is a printed artwork);
- a fixed, branded template that already exists (e.g. `x-posting-license`);
- arbitrary 3D models (phones with buttons, packaging with folds): it makes
  extruded rounded slabs only. The `phone` shape is a plain slab.
- copying a real company's card. Brand names, logos and numbers are the
  user's to supply and to have rights to; the examples are fictional, and card
  numbers in a spec should be obviously fake.

## Requirements

- Node 18+ (the build script has no dependencies).
- The HyperFrames CLI (`npx hyperframes ...`) for check, preview, snapshot and
  render.
- A WebGL-capable browser for preview and render. Hardware GPU is fastest
  (`export PRODUCER_BROWSER_GPU_MODE=hardware`); SwiftShader also works.

## Network, files and side effects (complete list)

- `cdn.jsdelivr.net`: the composition loads `three@0.147.0` and `gsap@3.14.2`
  (both pinned) at preview and render time. Rendering is not fully offline.
- `registry.npmjs.org`: only if `npx` fetches the HyperFrames CLI.
- `new-card.mjs` reads the spec and the image files it names, and writes only
  inside `--out` (`index.html`, `card.js`, `assets/kit/card3d.js`,
  `assets/images/*`, `hyperframes.json`, `meta.json`, an empty `renders/`). It
  refuses a non-empty `--out` unless `--force`, and `--force` overwrites those
  files only and never deletes. It refuses to write through symlinks.
- In overlay mode `--out` is an existing project, and the script writes only
  `compositions/<id>.html`, `assets/cards/<id>/` and the two engine files in
  `assets/kit/`. It never edits `index.html`; it prints the element to paste.
  An existing layer or a different engine file is refused unless `--force`.
- No credentials, no paid services, no telemetry.

## Workflow

`<SKILL_DIR>` is this skill's own folder. Run the script by its absolute path;
`--spec` and `--out` resolve from your working directory, and image paths in a
spec resolve from the spec file's folder.

1. **Start from the closest example** in `assets/examples/` and copy it next to
   the user's assets:

   | Example | Shows |
   | --- | --- |
   | `credit.json` | Black metal bank card, chip, foil wordmark + holo patch, back with stripe and CVV, `showcase` |
   | `trading.json` | Vertical 1080×1920 holo trading card, foil art window, foil logo on the back, `flip-reveal` |
   | `business.json` | Matte letterpress business card on paper, coloured edge, `drop-in` |
   | `badge.json` | Portrait conference badge with barcode, `hero-tilt` |
   | `ticket.json` | Wide event ticket with tear line, holo panel, barcode stub, `deal` |
   | `overlay-interview.json` | Overlay mode: a name card and a count-up beside a speaker (see [references/overlay.md](references/overlay.md)) |
   | `poker-hand.json` | Five playing cards fanned with `layout`, staggered custom moves, camera dolly |

   Or build an example straight away to see it:
   `node <SKILL_DIR>/scripts/new-card.mjs --example credit --out ./card-demo`

2. **Write the spec**: shape, faces, finish, motion. Every field is in
   [references/spec.md](references/spec.md); presets, keyframes, camera and
   multi-card layouts are in [references/motion.md](references/motion.md).
   Use real copy and the user's real images; draw only what has no source.
   Put brand colours in the spec, never placeholders that look final.

3. **Build** the project:

   ```bash
   node <SKILL_DIR>/scripts/new-card.mjs --spec ./my-card.json --out ./my-card
   ```

   Any error names the field (`cards[0].front.layers[3].size must be between
   ...`); fix the spec and run again with `--force`.

4. **Check and look**:

   ```bash
   npx hyperframes check ./my-card --json
   npx hyperframes snapshot ./my-card --at 0.5,2,4,6 --no-end
   ```

   Look at the snapshots: text inside the face edges, both faces read the right
   way round, foil and glint visible but not drowning the print, nothing
   blank. Adjust the spec, rebuild with `--force`, snapshot again.

5. **Preview, then render** when the person approves (or asked for the file):

   ```bash
   npx hyperframes preview ./my-card --background
   npx hyperframes render ./my-card -q high -o ./my-card/renders/card.mp4
   ```

Small tweaks after the build can be made directly in the project's `card.js`
(the validated spec, plain JSON in a JS file). Rebuild from the spec instead
when the change adds images or fonts, since the script copies images and
registers fonts.

## Verify success

- `npx hyperframes check` reports 0 errors (an `audio_none` info is expected:
  a card clip has no sound until you add some).
- Snapshots show the card at every sampled time, the front and back the right
  way round, text sharp, and the motion you specified.
- The rendered MP4 has the spec's duration, size and fps.

## Rules

- **Determinism**: never add `Math.random()`, `Date.now()`, timers or
  `requestAnimationFrame` to the engine or project. Patterns and barcodes are
  seeded from their `seed` / `value`.
- **Fonts**: text on a face is painted into a texture, so its font must be a
  HyperFrames bundled family (Inter, Montserrat, Outfit, Nunito, Oswald, League
  Gothic, Archivo Black, Space Mono, IBM Plex Mono, JetBrains Mono, EB
  Garamond, Playfair Display, Source Code Pro, Noto Sans JP, Roboto, Open Sans,
  Lato, Poppins). The build adds hidden probe text so those fonts load before
  painting. Any other family needs an `@font-face` added to `index.html`.
- **Legibility**: text `size` is a fraction of the face height. Below about
  0.03 on a card that fills half the frame, text becomes unreadable at 1080p;
  use `maxWidth` to stop long names overflowing.
- **Foil**: foil and glint are accents. Keep `foilStrength` at or below about
  1.2 and give foil to one region or the lettering, not the whole face, unless
  the card is meant to be a full holo.
- **Spec is data**: user text and colours go through `new-card.mjs`, which
  validates them. Do not paste untrusted strings into `index.html` by hand.

## Provenance and licensing

All code here is original to this skill (Apache 2.0). Three.js (MIT) and GSAP
(standard GSAP license) are loaded from jsDelivr and not vendored. The example
cards, names and numbers are fictional.
