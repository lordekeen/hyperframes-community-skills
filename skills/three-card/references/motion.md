# Motion reference

Each card has a **pose** that the timeline animates; the camera has its own.
A card's `motion` picks a preset, can override the preset's starting pose,
and can add moves of its own. Everything is laid out at absolute seconds and
seeks to the same frame every time.

```json
"motion": {
  "preset": "showcase",
  "delay": 0,
  "from":  { "y": -1.6, "rx": 60 },
  "moves": [ { "at": 3.0, "dur": 0.8, "ease": "power3.inOut", "to": { "ry": 180 } } ],
  "float": { "amp": 0.02, "tilt": 2, "period": 4.5 }
}
```

## Pose keys (cards)

| Key | Rest | Unit |
| --- | --- | --- |
| `x` | 0 | Half-frame widths at the card's plane: 1 puts the centre on the right edge; about ±1.6 is fully off-screen for a card at `fill` 0.55 |
| `y` | 0 | Half-frame heights: 1 = top edge, -1 = bottom edge |
| `z` | 0 | Toward the camera, in card heights |
| `rx` | 0 | Degrees, tip forward/back (positive tips the top away) |
| `ry` | 0 | Degrees, turn left/right. 180 shows the back; 360 is the front again |
| `rz` | 0 | Degrees, roll in the picture plane |
| `scale` | 1 | Uniform scale |
| `glint` | -0.6 | Position of the light band across the face. Animate from about -0.6 to 1.6 for one full sweep |
| `foil` | 1 | Multiplier on foil intensity (0 hides foil, 2 doubles it) |
| `opacity` | 1 | Fades the whole card, foil and shadow included |

Rotation order is Y, then X, then Z, so `ry` always turns the card around its
own vertical axis even while it is tipped.

## Presets

Times are for the video's `duration` (D); each preset fills it.

| Preset | What it does | Good for |
| --- | --- | --- |
| `showcase` (default) | Rises in tipped back, settles, slow tilt with a glint, flips to the back at 0.42·D, flips home at 0.66·D with a second glint, exits upward in the last 0.9 s | A complete product moment for any card |
| `hero-tilt` | Dollies in, then one long premium tilt with two glints; no flip, no exit | Hero shot, a background loop, a card under a title |
| `flip-reveal` | Opens on the back, flips to the front at 0.3·D with overshoot, glint, slow drift | Reveals: a pulled trading card, an invitation, a prize |
| `drop-in` | Falls in from above and lands with a little bounce, then drifts | Business card, badge, anything "arriving" |
| `spin` | Two full turntable turns at constant speed | Showing both faces equally; loops cleanly |
| `deal` | Slides in from the left face-down, then flips face-up | Playing cards, tickets, one card from a stack |
| `still` | Nothing: the card holds its `from` pose | Use with your own `moves` |

With no `preset` but with `moves`, the card uses `still`. With neither, it uses
`showcase`.

## Your own moves

`moves` add to the preset's (or replace it when the preset is `still`):

| Key | Meaning |
| --- | --- |
| `at` | Start time in seconds (plus the card's `delay`) |
| `dur` | Duration in seconds |
| `ease` | Any GSAP ease: `power2.inOut` (default), `expo.out`, `back.out(1.6)`, `sine.inOut`, `none`... |
| `to` | Pose keys to reach; keys you leave out keep their value |

Moves are sorted by `at`, and each key tweens from wherever the previous move
left it. Two moves on the **same key** should not overlap in time; moves on
different keys may overlap freely (a flip on `ry` while a glint runs on
`glint`). To restart a glint, snap it back with a tiny move:
`{ "at": 4.0, "dur": 0.01, "ease": "none", "to": { "glint": -0.6 } }`.

The build warns when a move ends after the video does; that part is cut.

### Motion that reads well

- Enter fast and settle slow: `expo.out` or `power3.out`, 0.8 to 1.2 s.
- Flip with `power3.inOut` in about 0.8 to 1 s; add a few degrees past
  180/360 (`back.out(1.4)`) for a physical overshoot.
- One glint per beat, after the card has settled, not during the entrance.
- Keep tilts within about ±25° when text must stay readable.
- `float` adds a slow idle bob and sway on top of every pose (a pure function
  of time, phase-shifted per card). `"float": true` uses amp 0.025, tilt 2.5°,
  period 4.5 s.

## Camera

`camera.from` and `camera.moves` work like a card's, with these keys:

| Key | Rest | Meaning |
| --- | --- | --- |
| `zoom` | 1 | Dolly: 2 = twice as close |
| `panX`, `panY` | 0 | Move what the camera looks at, in half-frame units |
| `orbit` | 0 | Degrees around the vertical axis |
| `tilt` | 0 | Degrees above (positive) or below the card |
| `light` | 0 | Degrees the key light orbits; animate it for a moving highlight while the card stays still |

A slow push-in (`zoom` 0.92 → 1.05 over the whole video, `sine.inOut`) makes
almost any card shot feel alive.

## Several cards

Each card has its own `motion`; `layout` places it. The poker-hand example
fans five cards:

```jsonc
"layout": { "x": -0.34, "y": -0.12, "z": 0.0, "rz": 18 }   // leftmost
"layout": { "x":  0.0,  "y": -0.05, "z": 0.04, "rz": 0 }   // centre
```

- Give each card a slightly larger `z` (0.02 card heights apart) so
  overlapping cards never z-fight, in the order they should stack.
- Stagger entrances with `delay`, or with per-card `at` values (0.1 to 0.15 s
  apart reads as a deal).
- Patterns: a **fan** (x spread, rz spread, y arc), a **stack** (same x/y, z
  steps, small rz jitter), and a **spread** (x spread, no rotation).
- The first card sets the camera framing; lower `scene.fill` to fit a group.
