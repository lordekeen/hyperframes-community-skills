# Card spec reference

A spec is one JSON object. Everything except `cards` is optional. Unknown keys
are dropped, and out-of-range values stop the build with the field's path.

```json
{
  "title": "My card",
  "video":  { "width": 1920, "height": 1080, "fps": 30, "duration": 8 },
  "scene":  { "background": "#0b0d12", "env": "studio" },
  "camera": { "fov": 30, "from": {}, "moves": [] },
  "cards":  [ { "shape": "credit", "front": { ... }, "back": { ... }, "motion": { ... } } ]
}
```

## Coordinates

- **Face coordinates** are fractions of the face: `x` 0 = left edge, 1 = right
  edge; `y` 0 = top, 1 = bottom. `w`, `h` are fractions of face width/height.
- **Sizes** (`size`, `radius`, `r`, `lineWidth`, `spacing`, blur) are fractions
  of the face **height**, so a value keeps its look on any card shape.
- Values may go slightly outside 0..1 (-1..2) to bleed off the edge.

## Colours and fills

- A **colour** is `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(...)`, `rgba(...)`,
  `hsl(...)`, `hsla(...)` or a CSS colour name.
- A **fill** is a colour or a gradient:

```json
{ "gradient": { "type": "linear", "angle": 135, "stops": [[0, "#2a2c33"], [1, "#050506"]] } }
{ "gradient": { "type": "radial", "cx": 0.5, "cy": 0.4, "r": 0.75, "stops": [[0, "#fff"], [1, "#000"]] } }
```

Linear `angle` follows CSS: 0 runs bottom to top, 90 runs left to right.
`stops` are 2 to 16 `[offset 0..1, colour]` pairs.

## `video`

| Key | Default | Range |
| --- | --- | --- |
| `width`, `height` | 1920, 1080 | 240 to 4096 whole pixels. Vertical: 1080×1920; square: 1080×1080 |
| `fps` | 30 | 24, 25, 30, 50, 60 |
| `duration` | 8 | 1 to 120 seconds. Presets scale to it |

## `scene`

| Key | Default | Meaning |
| --- | --- | --- |
| `background` | `#0b0d12` | Fill behind the card (CSS, so gradients are crisp) |
| `env` | `studio` | Reflection environment: `studio` (neutral), `warm`, `cool`, `neon` (magenta/cyan strips, good with holo) |
| `exposure` | 1 | Tone-mapping exposure, 0.1 to 4 |
| `keyLight`, `rimLight`, `ambient` | 2.2, 1.4, 0.35 | Light intensities |
| `faceLight` | 0.38 (0.15 on metal) | How much each face emits its own print, so white stock stays white. Raise for flat, poster-like colour; lower for moodier light |
| `fill` | 0.55 | Share of the frame the first card's bounding box fills at zoom 1 |
| `shadow` | true | Soft contact shadow on an invisible floor under each card |
| `shadowOpacity` | 0.55 | Darkness of that shadow |
| `floor` | 0.78 | Floor height below centre, in half-frame heights |

## `cards[]`

1 to 12 cards. The **first card sets the scale**: its long edge is 3.4 world
units, and other cards keep their real size relative to it (a business card
next to a playing card looks right).

| Key | Default | Meaning |
| --- | --- | --- |
| `id` | `card1`... | Name, for your own reference |
| `shape` | `credit` | Preset size: see table below |
| `orientation` | from shape | `landscape` or `portrait` swaps width/height |
| `width`, `height` | from shape | Millimetres; override for any custom card |
| `radius` | from shape | Corner radius, mm |
| `thickness` | from shape | mm. Edges are drawn about 1.6× thicker so they catch light on screen |
| `edgeScale` | 1.6 | That exaggeration factor (1 = true thickness) |
| `finish` | `gloss` | `matte`, `satin`, `gloss`, `metal`, `glass`, `holo` |
| `edge` | light grey satin | `{ "color": "#c9a24a", "finish": "metal" }` for the rim |
| `foilStrength` | 0.9 | Holo intensity on foil areas (0 to 3) |
| `foilLines` | 520 | Density of the fine diffraction lines in foil |
| `glint` | width 0.08, strength 0.55, angle 35 | The light band the `glint` pose key sweeps: `{ width, strength, angle, color }` |
| `front`, `back` | | Faces (below). A missing back copies the front's background colour |
| `layout` | 0 | Fixed offset added to the pose: `{ x, y, z, rx, ry, rz, scale }`. Use it to arrange several cards |
| `motion` | `showcase` preset | See [motion.md](motion.md) |

### Shapes

| `shape` | Size (mm) | For |
| --- | --- | --- |
| `credit` | 85.6 × 53.98, r 3.18, 0.76 thick | Bank, credit, debit, gift, membership, loyalty, hotel key, ID (ISO ID-1) |
| `badge` | 54 × 86 | Portrait ID-1: lanyard badge, staff ID, access pass |
| `business` | 89 × 51 | Business card |
| `playing` | 63.5 × 88.9 | Poker-size playing card |
| `trading` | 63 × 88 | Trading / collectible card |
| `tarot` | 70 × 120 | Tarot, oracle, tall game cards |
| `ticket` | 180 × 70 | Event ticket, boarding pass, coupon |
| `postcard` | 148 × 105 | Postcard, invitation, flyer (A6) |
| `square` | 70 × 70 | Square cards, coasters, stickers, NFC tags |
| `phone` | 71.5 × 147, 7.8 thick | A thick rounded slab: device-shaped placard or glass tile |

### Finishes

| `finish` | Look |
| --- | --- |
| `matte` | Paper, uncoated stock; almost no reflection |
| `satin` | Soft sheen; good default for printed plastic |
| `gloss` | Clear-coated plastic with crisp reflections |
| `metal` | Brushed-metal card; dark print reads best |
| `glass` | Transparent body and faces (set face `opacity`) |
| `holo` | Glossy and slightly metallic; pair with `foil` |

A face can override the card's finish with its own `finish`.

## Faces: `front` / `back`

| Key | Meaning |
| --- | --- |
| `background` | Fill under everything |
| `image` | A full-bleed image path (relative to the spec file). Use this when the user already has finished artwork for a face; add layers on top if needed |
| `fit` | For `image`: `cover` (default), `contain`, `stretch` |
| `layers` | Drawn in order, bottom to top (up to 200) |
| `foil` | Holographic areas: `"full"`, or a list of regions `{ "x", "y", "w", "h", "radius" }` / `{ "shape": "circle", "x", "y", "r" }` |
| `foilStrength` | Overrides the card's for this face |
| `selfLight` | Overrides `scene.faceLight` for this face |
| `finish` | Overrides the card's finish for this face |
| `opacity` | Face opacity for `glass` finish |

Face artwork is painted at 2048 px on the long edge. For a photo or a designed
face, supply at least that.

### Layer types

Every layer accepts `opacity` (0 to 1), `rotate` (degrees, around the layer's
centre or text anchor), `blend` (a canvas composite mode such as `multiply`,
`screen`, `overlay`, `soft-light`, `destination-out`) and `foil: true`, which
also stamps the layer's silhouette into the foil mask (foil lettering, holo
logos, holo stickers).

| `type` | Keys | Notes |
| --- | --- | --- |
| `fill` | `fill` or `color` | Covers the whole face |
| `rect` | `x y w h radius fill/color stroke lineWidth` | Panels, frames, borders (stroke only = outline) |
| `circle` | `x y r fill/color stroke lineWidth` | `x y` is the centre; `r` is a fraction of height |
| `line` | `x y x2 y2 color lineWidth dash` | `dash: [0.03, 0.02]` makes a perforation / tear line |
| `image` | `src x y w h fit focus radius` | Photo, logo, artwork window. `focus: [0.5, 0.3]` picks the crop point for `cover` |
| `text` | see below | Painted with canvas text |
| `chip` | `x y w color` | EMV contact chip; `color`: `gold` or `silver` |
| `stripe` | `y h color` | Full-width magnetic stripe |
| `barcode` | `x y w h value color` | Decorative bars seeded from `value` (not a scannable code) |
| `pattern` | `kind spacing color opacity seed lineWidth dotSize frequency` | `kind`: `dots`, `grid`, `lines` (diagonal hatching), `waves` (security print), `noise` (paper grain), `stars` |

### Text keys

| Key | Default | Meaning |
| --- | --- | --- |
| `text` | required | Up to 500 characters; `\n` makes a new line |
| `x`, `y` | 0.5 | Anchor point |
| `size` | 0.06 | Font size as a fraction of face height |
| `font` | `Inter` | A bundled family (see SKILL.md) |
| `weight` | 700 | 100 to 900 |
| `italic` | false | |
| `color` | `#ffffff` | Colour or gradient fill |
| `align` | `left` | `left`, `center`, `right` around `x` |
| `baseline` | `alphabetic` | `top`, `middle`, `bottom`, `alphabetic` at `y` |
| `letterSpacing` | 0 | In em (0.1 = wide tracking) |
| `lineHeight` | 1.2 | Multiple of the size |
| `maxWidth` | none | Fraction of face width; text shrinks to fit |
| `uppercase` | false | |
| `shadow` | none | `{ "color", "blur", "y" }`: embossed or printed-on-dark look |
| `stroke` | none | `{ "color", "width" }` outline |

## Recipes

- **Your own artwork, both sides**: `"front": { "image": "front.png" }, "back": { "image": "back.png" }`.
  Export each face at the card's aspect ratio (credit: 1.586:1).
- **Photo card / polaroid**: `postcard` or `square` shape, white `background`,
  an `image` layer inset by 0.05, a handwritten-feel caption in `EB Garamond` italic.
- **Metal card with laser-etched text**: `finish: "metal"`, a dark gradient
  background, text in a light grey with `foil: true` and `foilStrength: 0.4`.
- **Clear acrylic card**: `finish: "glass"`, face `opacity: 0.5`, light text,
  `edge: { "color": "#cfe8ff" }`.
- **Full holo rare**: `finish: "holo"`, `foil: "full"`, `foilStrength: 0.6`,
  `scene.env: "neon"`.
- **Boarding pass**: `ticket` shape, white stock, a coloured header `rect`,
  airport codes in `Oswald` at size 0.2, a `barcode` stub after a dashed `line`.
