# Overlay mode: 3D cards over a film

Use it to put cards into a HyperFrames film that already exists: a name card
beside a speaker, a statistic behind them, a list of points over footage. The
canvas is transparent, and each spec becomes one scene file mounted in the
film, so its `z-index` decides what it is in front of.

## Workflow

1. **Look at the film first.** Snapshot it at the times the cards will be up
   and note, in pixels, where the open space is. For cards behind a person the
   film needs a cutout video of that person above the cards; this skill does
   not make one.
2. **Write one spec per depth layer** (for example `cards-behind` and
   `cards-front`), kept next to the film so it can be rebuilt. Start from `assets/examples/overlay-interview.json`.
3. **Build it into the film**:

   ```bash
   node <SKILL_DIR>/scripts/new-card.mjs --spec ./cards-behind.json --out ./my-film
   ```

4. **Mount it.** The script prints a host element; paste it into the film's
   `index.html` and set the `z-index`: footage below it, the cutout above it,
   a front layer above the cutout. The printed host always says `z-index: 10`
   and `data-track-index="1"`; give layers that overlap in time different track
   numbers so they get separate rows in Studio. The film's `index.html` must load GSAP, as
   HyperFrames projects do.
5. **Check and look**: `npx hyperframes check` and
   `npx hyperframes snapshot --at ...` in the film, at each card's entrance,
   its settled state and its exit. Checks cannot read text inside WebGL, so the
   snapshots are the only test of legibility and overlap.

To change it, edit the spec and rebuild with `--force`, which also overwrites
edits made by hand in that layer's `cards.js` or scene file.

## The spec

```json
{
  "mode": "overlay",
  "id": "cards-behind",
  "video": { "width": 1920, "height": 1080, "duration": 9 },
  "scene": { "env": "studio" },
  "cards": [
    {
      "x": 1060, "y": 170, "w": 740, "h": 400, "in": 0.3, "out": 4.6,
      "frost": true,
      "front": { "background": "rgba(15,118,110,0.8)" },
      "steps": [
        { "layers": [ { "type": "text", "text": "Mara Ellison", "var": "guest-name", "x": 0.5, "y": 0.4, "size": 0.2, "align": "center", "baseline": "middle" } ] },
        { "at": 1.5, "layers": [ { "type": "text", "text": "Founder", "x": 0.5, "y": 0.7, "size": 0.09, "align": "center", "baseline": "middle" } ] }
      ]
    }
  ]
}
```

`video.width` and `height` must match the film. **All times are seconds from
the host's `data-start`**, not from the start of the film (they are the same
when the host starts at 0).

### Cards (1 to 24, later ones are drawn on top)

| Key | Default | Meaning |
| --- | --- | --- |
| `x`, `y`, `w`, `h` | required | The card's box in the frame, in pixels, when it faces the camera |
| `in`, `out` | 0, duration | When the card exists |
| `radius`, `thickness` | 22, 18 | Pixels |
| `front`, `back` | front required | Faces as in [spec.md](spec.md), foil included. A `background` with alpha makes glass |
| `finish` | `satin` | How the face catches the light |
| `edge` | light grey | `{ "color", "finish" }` of the rim |
| `frost` | false | Blurs the film behind the card: `true` or `{ "blur": 9, "brightness": 1, "saturate": 1.2 }`. Darken it (about 0.75) under white text |
| `shadow` | 0.34 | Soft shadow, falling toward the nearest side of the frame; `false` for none |
| `glint` | strength 0.32 | As in spec.md |
| `steps` | none | Print that floats above the front (or `"side": "back"`) |
| `motion` | `fly-in` | Below |

`shape` and `layout` belong to standalone cards and are ignored.

### Steps

Layers use the same fractions of the face as `front.layers`.

| Key | Default | Meaning |
| --- | --- | --- |
| `layers` | required | Any layer types |
| `at` | none | When it lands. **Leave it out and the step arrives with the card** |
| `dur`, `ease` | 0.45, `power3.out` | |
| `lift` | 14 | Pixels it floats above the glass, for parallax |
| `wipe` | false | Reveals left to right instead of landing: lines, underlines, graphs |
| `count` | none | `{ "from": 0, "to": 4000 }`: puts the running number where a text layer says `{n}`. It is visible from the start and counts from `at` (default: the card's `in`) for `dur` (default 1 s, `power2.out`). Whole numbers with thousands commas; if that text also has a `var`, its value must keep `{n}` |

Give every card at least one step or face layer without `at`: a card that
arrives blank and fills in later reads as a mistake.

### Editable text

Add `"var": "some-id"` (a letter first, then lowercase letters, digits and
hyphens) to a text layer and its `text` becomes the default of a
HyperFrames variable on the scene file. Change it per mount with
`data-variable-values='{"some-id":"New text"}'` on the host. Set `maxWidth`, so
longer text shrinks to fit instead of running off the card. Variable text does
not wrap by itself.

### Motion

`fly-in` spins the card in, settles it tilted toward the middle of the frame,
drifts and turns it away. The entrance takes 0.85 s from `in` and the exit the
last 0.28 s before `out`, so a card is settled and readable in between. `tilt`
sets the settled angle in degrees (default 20, easing to 13 during the drift);
`"stay": true` leaves out the exit, for a last card that holds.

For anything else give `moves` (the preset becomes `still`) and `from`. Keys are
those of [motion.md](motion.md) with three differences: `x`, `y` and `z` are
**pixels** from the card's place (`y` down), there is no `scale` (use `z`), and
`opacity` starts at **0**, so a move or `from` must raise it.

```json
"motion": {
  "from": { "opacity": 0, "ry": 0 },
  "moves": [
    { "at": 0.2, "dur": 0.2, "to": { "opacity": 1 } },
    { "at": 1.0, "dur": 0.8, "ease": "power3.inOut", "to": { "ry": 180 } }
  ]
}
```

### Scene

| Key | Default | Meaning |
| --- | --- | --- |
| `env` | `studio` | As in spec.md |
| `faceLight` | 0.85 | Share of the print that ignores the lights. At 1 the face is unlit and its colours are exact; lower gives more shading |
| `lens` | 1500 | Camera distance in pixels. Higher is flatter |
| `keyLight`, `rimLight`, `ambient` | 2.2, 1.4, 0.35 | |

## Worth knowing

- **Partly hidden cards**: cover 30 to 55% of the card and keep every word in the
  open part. If the person covers one side, either widen the card until centred
  content clears them, or align the text to the open side with a `maxWidth` that
  fits it. People move, so check the first, middle and last frame of the card.
- Tilt narrows a card and moves its edges: at 20° a 740 px card draws about
  50 px in from its box on the side away from the camera. Plan overlaps from a
  snapshot, not from the box.
- A tilted card looks as if its content sits off-centre. That is perspective:
  check centring against the face coordinates, not the screen.
- `frost` uses CSS `backdrop-filter`, which makes HyperFrames capture frames by
  screenshot, so renders are slower. Leave it off for solid cards.
- Each layer is one WebGL canvas. Two or three are fine; put more cards in a
  layer rather than adding layers.
- Times, copy and facts come from the film and the person. Do not invent
  ratings, counts or names for a real one.
