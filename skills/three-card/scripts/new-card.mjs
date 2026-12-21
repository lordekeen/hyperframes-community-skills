#!/usr/bin/env node
/* Build a three-card HyperFrames project from a card spec (JSON).

   Usage:
     node <SKILL_DIR>/scripts/new-card.mjs --spec ./card.json --out ./my-card [--force]
     node <SKILL_DIR>/scripts/new-card.mjs --example credit --out ./my-card

   Writes into --out:
     index.html            the composition (from assets/template/index.html)
     card.js               window.CARD_SPEC = <validated spec>
     assets/kit/card3d.js  the engine (copied from this skill)
     assets/images/*       every image the spec names (copied, renamed)
     hyperframes.json, meta.json

   Safety contract:
   - The spec is untrusted input. It is validated field by field (types,
     ranges, enums), text is stripped of control characters and capped, and
     unknown keys are dropped. Only colours that match a strict pattern reach
     CSS; font names that reach HTML are pattern-checked and escaped.
   - The spec lands in card.js as JSON data, never as markup or code.
   - Image paths resolve relative to the spec file and must be regular files
     with an image extension; they are copied, never linked.
   - Writes stay inside --out and refuse to go through symlinks. An existing
     non-empty --out is refused unless --force is given; --force overwrites
     only the files listed above and deletes nothing.
   - No network access, no dependencies beyond Node 18+.
*/
import {
  readFileSync, writeFileSync, mkdirSync, copyFileSync, lstatSync,
  realpathSync, existsSync, readdirSync, statSync,
} from "node:fs";
import { basename, dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SKILL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function die(msg) { console.error("error: " + msg); process.exit(1); }
const warnings = [];
function warn(msg) { warnings.push(msg); }

/* ---------- arguments ---------- */

const args = {};
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const k = argv[i];
  if (k === "--force") { args.force = true; continue; }
  if (!k.startsWith("--")) die("unexpected argument: " + k);
  if (argv[i + 1] === undefined) die(k + " needs a value");
  args[k.slice(2)] = argv[++i];
}
if (!args.out) die("missing --out <dir>");
if (!args.spec === !args.example) die("give exactly one of --spec <file.json> or --example <name>");

let specPath;
if (args.example) {
  if (!/^[a-z0-9-]{1,40}$/.test(args.example)) die("--example must be a plain name");
  specPath = join(SKILL_DIR, "assets", "examples", args.example + ".json");
  if (!existsSync(specPath)) {
    const names = readdirSync(join(SKILL_DIR, "assets", "examples"))
      .filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    die("no example '" + args.example + "'. Available: " + names.join(", "));
  }
} else {
  specPath = resolve(args.spec);
  if (!existsSync(specPath)) die("--spec not found: " + specPath);
}
const specDir = dirname(specPath);

let raw;
try { raw = JSON.parse(readFileSync(specPath, "utf8")); }
catch (e) { die("spec is not valid JSON: " + e.message); }

/* ---------- validators ---------- */

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

function number(v, path, min, max, dflt) {
  if (v === undefined) return dflt;
  if (typeof v !== "number" || !Number.isFinite(v)) die(path + " must be a number");
  if (v < min || v > max) die(path + " must be between " + min + " and " + max + " (got " + v + ")");
  return v;
}

function oneOf(v, path, allowed, dflt) {
  if (v === undefined) return dflt;
  if (!allowed.includes(v)) die(path + " must be one of: " + allowed.join(", ") + " (got " + JSON.stringify(v) + ")");
  return v;
}

function bool(v, path, dflt) {
  if (v === undefined) return dflt;
  if (typeof v !== "boolean") die(path + " must be true or false");
  return v;
}

function text(v, path, max) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" && typeof v !== "number") die(path + " must be a string");
  // keep newlines (multi-line text), strip every other control character
  const s = String(v).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, "");
  if (s.length > max) die(path + " is longer than " + max + " characters");
  return s;
}

const COLOR_RE = new RegExp(
  "^(#[0-9a-fA-F]{3,8}" +
  "|(rgb|rgba|hsl|hsla)\\(\\s*[0-9.]+%?\\s*(,|\\s)\\s*[0-9.]+%?\\s*(,|\\s)\\s*[0-9.]+%?\\s*((,|/)\\s*[0-9.]+%?\\s*)?\\)" +
  "|[a-zA-Z]{3,20})$"
);
function color(v, path) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !COLOR_RE.test(v.trim())) die(path + " must be a CSS colour like #1a2b3c, rgb(...), hsl(...) or a colour name");
  return v.trim();
}

function gradient(v, path) {
  if (!isObj(v)) die(path + " must be an object");
  const g = {
    type: oneOf(v.type, path + ".type", ["linear", "radial"], "linear"),
    angle: number(v.angle, path + ".angle", -360, 360, undefined),
    cx: number(v.cx, path + ".cx", -1, 2, undefined),
    cy: number(v.cy, path + ".cy", -1, 2, undefined),
    r: number(v.r, path + ".r", 0, 4, undefined),
  };
  if (!Array.isArray(v.stops) || v.stops.length < 2 || v.stops.length > 16) die(path + ".stops must list 2-16 [offset, colour] pairs");
  g.stops = v.stops.map((s, i) => {
    if (!Array.isArray(s) || s.length !== 2) die(path + ".stops[" + i + "] must be [offset, colour]");
    return [number(s[0], path + ".stops[" + i + "][0]", 0, 1), color(s[1], path + ".stops[" + i + "][1]")];
  });
  return g;
}

// A fill is a colour string or { gradient: {...} }
function fill(v, path) {
  if (v === undefined) return undefined;
  if (typeof v === "string") return color(v, path);
  if (isObj(v) && v.gradient) return { gradient: gradient(v.gradient, path + ".gradient") };
  die(path + " must be a colour string or { \"gradient\": { ... } }");
}

const FONT_RE = /^[A-Za-z0-9][A-Za-z0-9 \-]{0,59}$/;
const EASE_RE = /^[A-Za-z0-9.()\-, ]{1,40}$/;
const BLENDS = ["source-over", "multiply", "screen", "overlay", "darken", "lighten",
  "color-dodge", "color-burn", "hard-light", "soft-light", "difference", "exclusion",
  "hue", "saturation", "color", "luminosity", "destination-out", "source-atop"];
const IMAGE_EXT = [".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg"];
const SHAPES = ["credit", "business", "playing", "trading", "tarot", "badge", "ticket", "postcard", "square", "phone"];
const FINISHES = ["matte", "satin", "gloss", "metal", "glass", "holo"];
const PRESETS = ["showcase", "hero-tilt", "flip-reveal", "drop-in", "spin", "deal", "still"];
const POSE_KEYS = ["x", "y", "z", "rx", "ry", "rz", "scale", "glint", "foil", "opacity"];
const CAM_KEYS = ["zoom", "panX", "panY", "orbit", "tilt", "light"];

/* ---------- images: copied into out/assets/images ---------- */

const imageCopies = new Map();   // source abs path -> served path
function image(v, path) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || !v.trim()) die(path + " must be a file path");
  const src = resolve(specDir, v);
  let st;
  try { st = lstatSync(src); } catch { die(path + ": image not found: " + src); }
  if (st.isSymbolicLink()) die(path + ": image is a symlink; refusing: " + src);
  if (!st.isFile()) die(path + ": not a regular file: " + src);
  if (st.size > 25 * 1024 * 1024) die(path + ": image is larger than 25 MiB: " + src);
  const ext = extname(src).toLowerCase();
  if (!IMAGE_EXT.includes(ext)) die(path + ": image must be one of " + IMAGE_EXT.join(" "));
  if (!imageCopies.has(src)) {
    const stem = basename(src, extname(src)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "image";
    imageCopies.set(src, "assets/images/" + String(imageCopies.size + 1).padStart(2, "0") + "-" + stem + ext);
  }
  return imageCopies.get(src);
}

/* ---------- layers and faces ---------- */

const fonts = new Set();

function layer(v, path) {
  if (!isObj(v)) die(path + " must be an object");
  const type = oneOf(v.type, path + ".type",
    ["fill", "rect", "circle", "line", "image", "text", "chip", "stripe", "barcode", "pattern"]);
  if (!type) die(path + ".type is required");
  const L = { type };
  const frac = (k, min = -1, max = 2) => { const n = number(v[k], path + "." + k, min, max, undefined); if (n !== undefined) L[k] = n; };
  ["x", "y", "w", "h", "x2", "y2", "r", "radius", "lineWidth", "spacing", "dotSize"].forEach((k) => frac(k));
  frac("opacity", 0, 1);
  frac("rotate", -360, 360);
  frac("frequency", 0, 100);
  if (v.foil !== undefined) L.foil = bool(v.foil, path + ".foil");
  if (v.blend !== undefined) L.blend = oneOf(v.blend, path + ".blend", BLENDS);
  if (v.color !== undefined) L.color = type === "text" ? fill(v.color, path + ".color") : (type === "chip" ? oneOf(v.color, path + ".color", ["gold", "silver"]) : color(v.color, path + ".color"));
  if (v.fill !== undefined) L.fill = fill(v.fill, path + ".fill");
  if (v.stroke !== undefined) {
    if (type === "text") {
      if (!isObj(v.stroke)) die(path + ".stroke must be { color, width }");
      L.stroke = { color: color(v.stroke.color, path + ".stroke.color"), width: number(v.stroke.width, path + ".stroke.width", 0, 0.2, undefined) };
    } else L.stroke = color(v.stroke, path + ".stroke");
  }
  if (v.dash !== undefined) {
    if (!Array.isArray(v.dash) || v.dash.length > 8) die(path + ".dash must be an array of up to 8 numbers");
    L.dash = v.dash.map((d, i) => number(d, path + ".dash[" + i + "]", 0, 1));
  }
  switch (type) {
    case "image":
      L.src = image(v.src, path + ".src");
      if (!L.src) die(path + ".src is required");
      L.fit = oneOf(v.fit, path + ".fit", ["cover", "contain", "stretch"], "cover");
      if (v.focus !== undefined) {
        if (!Array.isArray(v.focus) || v.focus.length !== 2) die(path + ".focus must be [x, y]");
        L.focus = v.focus.map((f, i) => number(f, path + ".focus[" + i + "]", 0, 1));
      }
      break;
    case "text": {
      L.text = text(v.text, path + ".text", 500);
      if (L.text === undefined) die(path + ".text is required");
      if (v.font !== undefined) {
        if (typeof v.font !== "string" || !FONT_RE.test(v.font)) die(path + ".font must be a plain font family name (letters, digits, spaces, hyphens)");
        L.font = v.font;
      }
      L.weight = number(v.weight, path + ".weight", 100, 900, 700);
      L.italic = bool(v.italic, path + ".italic", false);
      fonts.add(JSON.stringify([L.font || "Inter", L.weight, L.italic]));
      frac("size", 0.001, 1);
      frac("maxWidth", 0.01, 1);
      frac("letterSpacing", -0.5, 2);
      frac("lineHeight", 0.5, 4);
      L.align = oneOf(v.align, path + ".align", ["left", "center", "right"], "left");
      L.baseline = oneOf(v.baseline, path + ".baseline", ["alphabetic", "top", "middle", "bottom"], "alphabetic");
      L.uppercase = bool(v.uppercase, path + ".uppercase", false);
      if (v.shadow !== undefined) {
        if (!isObj(v.shadow)) die(path + ".shadow must be { color, blur, y }");
        L.shadow = {
          color: color(v.shadow.color, path + ".shadow.color"),
          blur: number(v.shadow.blur, path + ".shadow.blur", 0, 0.2, undefined),
          y: number(v.shadow.y, path + ".shadow.y", -0.2, 0.2, undefined),
        };
      }
      break;
    }
    case "barcode":
      L.value = text(v.value, path + ".value", 80) || "barcode";
      break;
    case "pattern":
      L.kind = oneOf(v.kind, path + ".kind", ["dots", "grid", "lines", "waves", "noise", "stars"], "dots");
      if (v.seed !== undefined) L.seed = text(v.seed, path + ".seed", 40);
      break;
  }
  return L;
}

function face(v, path) {
  if (v === undefined) return undefined;
  if (!isObj(v)) die(path + " must be an object");
  const F = {};
  if (v.background !== undefined) F.background = fill(v.background, path + ".background");
  if (v.image !== undefined) F.image = image(v.image, path + ".image");
  if (v.fit !== undefined) F.fit = oneOf(v.fit, path + ".fit", ["cover", "contain", "stretch"]);
  if (v.finish !== undefined) F.finish = oneOf(v.finish, path + ".finish", FINISHES);
  if (v.opacity !== undefined) F.opacity = number(v.opacity, path + ".opacity", 0, 1);
  if (v.foilStrength !== undefined) F.foilStrength = number(v.foilStrength, path + ".foilStrength", 0, 3);
  if (v.selfLight !== undefined) F.selfLight = number(v.selfLight, path + ".selfLight", 0, 2);
  if (v.foil !== undefined) {
    if (v.foil === "full" || v.foil === true) F.foil = "full";
    else if (Array.isArray(v.foil)) {
      if (v.foil.length > 32) die(path + ".foil lists more than 32 regions");
      F.foil = v.foil.map((f, i) => {
        const p = path + ".foil[" + i + "]";
        if (!isObj(f)) die(p + " must be an object");
        return {
          shape: oneOf(f.shape, p + ".shape", ["rect", "circle"], "rect"),
          x: number(f.x, p + ".x", -1, 2, undefined), y: number(f.y, p + ".y", -1, 2, undefined),
          w: number(f.w, p + ".w", 0, 3, undefined), h: number(f.h, p + ".h", 0, 3, undefined),
          r: number(f.r, p + ".r", 0, 3, undefined), radius: number(f.radius, p + ".radius", 0, 1, undefined),
        };
      });
    } else die(path + ".foil must be \"full\" or a list of regions");
  }
  if (v.layers !== undefined) {
    if (!Array.isArray(v.layers) || v.layers.length > 200) die(path + ".layers must be an array of up to 200 layers");
    F.layers = v.layers.map((l, i) => layer(l, path + ".layers[" + i + "]"));
  }
  return F;
}

/* ---------- motion ---------- */

function pose(v, path, keys, range) {
  if (v === undefined) return undefined;
  if (!isObj(v)) die(path + " must be an object");
  const out = {};
  for (const k of Object.keys(v)) {
    if (!keys.includes(k)) die(path + "." + k + " is not a pose key. Use: " + keys.join(", "));
    out[k] = number(v[k], path + "." + k, -range, range);
  }
  return out;
}

function moves(v, path, keys, duration) {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length > 300) die(path + " must be an array of up to 300 moves");
  return v.map((m, i) => {
    const p = path + "[" + i + "]";
    if (!isObj(m)) die(p + " must be an object");
    const mv = {
      at: number(m.at, p + ".at", 0, duration, 0),
      dur: number(m.dur, p + ".dur", 0.001, duration, 1),
      to: pose(m.to, p + ".to", keys, 10000),
    };
    if (!mv.to) die(p + ".to is required");
    if (m.ease !== undefined) {
      if (typeof m.ease !== "string" || !EASE_RE.test(m.ease)) die(p + ".ease must be a GSAP ease name like power2.inOut");
      mv.ease = m.ease;
    }
    if (mv.at + mv.dur > duration + 1e-6) warn(p + " ends at " + (mv.at + mv.dur).toFixed(2) + "s, after the video ends (" + duration + "s)");
    return mv;
  });
}

/* ---------- the spec ---------- */

if (!isObj(raw)) die("spec must be a JSON object");
const vIn = isObj(raw.video) ? raw.video : {};
const video = {
  width: number(vIn.width, "video.width", 240, 4096, 1920),
  height: number(vIn.height, "video.height", 240, 4096, 1080),
  fps: oneOf(vIn.fps, "video.fps", [24, 25, 30, 50, 60], 30),
  duration: number(vIn.duration, "video.duration", 1, 120, 8),
};
if (!Number.isInteger(video.width) || !Number.isInteger(video.height)) die("video.width and video.height must be whole pixels");
const D = video.duration;

const sIn = isObj(raw.scene) ? raw.scene : {};
const scene = {
  background: fill(sIn.background, "scene.background") || "#0b0d12",
  env: oneOf(sIn.env, "scene.env", ["studio", "warm", "cool", "neon"], "studio"),
  exposure: number(sIn.exposure, "scene.exposure", 0.1, 4, 1),
  keyLight: number(sIn.keyLight, "scene.keyLight", 0, 20, undefined),
  rimLight: number(sIn.rimLight, "scene.rimLight", 0, 20, undefined),
  ambient: number(sIn.ambient, "scene.ambient", 0, 10, undefined),
  faceLight: number(sIn.faceLight, "scene.faceLight", 0, 2, undefined),
  fill: number(sIn.fill, "scene.fill", 0.1, 1.2, 0.55),
  shadow: bool(sIn.shadow, "scene.shadow", true),
  shadowOpacity: number(sIn.shadowOpacity, "scene.shadowOpacity", 0, 1, undefined),
  floor: number(sIn.floor, "scene.floor", 0, 2, undefined),
};

const cIn = isObj(raw.camera) ? raw.camera : {};
const camera = {
  fov: number(cIn.fov, "camera.fov", 10, 90, 30),
  from: pose(cIn.from, "camera.from", CAM_KEYS, 10000),
  moves: moves(cIn.moves, "camera.moves", CAM_KEYS, D),
};

if (!Array.isArray(raw.cards) || raw.cards.length < 1 || raw.cards.length > 12) die("cards must list 1-12 cards");
const cards = raw.cards.map((c, i) => {
  const p = "cards[" + i + "]";
  if (!isObj(c)) die(p + " must be an object");
  const C = {
    id: text(c.id, p + ".id", 40) || "card" + (i + 1),
    shape: oneOf(c.shape, p + ".shape", SHAPES, "credit"),
    orientation: oneOf(c.orientation, p + ".orientation", ["landscape", "portrait"], undefined),
    width: number(c.width, p + ".width", 5, 1000, undefined),
    height: number(c.height, p + ".height", 5, 1000, undefined),
    radius: number(c.radius, p + ".radius", 0, 200, undefined),
    thickness: number(c.thickness, p + ".thickness", 0.05, 50, undefined),
    edgeScale: number(c.edgeScale, p + ".edgeScale", 0.5, 10, undefined),
    finish: oneOf(c.finish, p + ".finish", FINISHES, "gloss"),
    foilStrength: number(c.foilStrength, p + ".foilStrength", 0, 3, undefined),
    foilLines: number(c.foilLines, p + ".foilLines", 0, 2000, undefined),
    front: face(c.front, p + ".front"),
    back: face(c.back, p + ".back"),
  };
  if (c.edge !== undefined) {
    if (!isObj(c.edge)) die(p + ".edge must be { color, finish }");
    C.edge = { color: color(c.edge.color, p + ".edge.color"), finish: oneOf(c.edge.finish, p + ".edge.finish", FINISHES, undefined) };
  }
  if (c.glint !== undefined) {
    if (!isObj(c.glint)) die(p + ".glint must be { width, strength, angle, color }");
    C.glint = {
      width: number(c.glint.width, p + ".glint.width", 0.005, 1, undefined),
      strength: number(c.glint.strength, p + ".glint.strength", 0, 3, undefined),
      angle: number(c.glint.angle, p + ".glint.angle", -360, 360, undefined),
      color: color(c.glint.color, p + ".glint.color"),
    };
  }
  if (c.layout !== undefined) C.layout = pose(c.layout, p + ".layout", ["x", "y", "z", "rx", "ry", "rz", "scale"], 10000);
  const m = isObj(c.motion) ? c.motion : {};
  C.motion = {
    preset: oneOf(m.preset, p + ".motion.preset", PRESETS, m.moves ? "still" : "showcase"),
    delay: number(m.delay, p + ".motion.delay", 0, D, undefined),
    from: pose(m.from, p + ".motion.from", POSE_KEYS, 10000),
    moves: moves(m.moves, p + ".motion.moves", POSE_KEYS, D),
  };
  if (m.float !== undefined) {
    if (m.float === true) C.motion.float = {};
    else if (isObj(m.float)) C.motion.float = {
      amp: number(m.float.amp, p + ".motion.float.amp", 0, 1, undefined),
      tilt: number(m.float.tilt, p + ".motion.float.tilt", 0, 45, undefined),
      period: number(m.float.period, p + ".motion.float.period", 0.2, 60, undefined),
    };
    else if (m.float !== false) die(p + ".motion.float must be true, false or { amp, tilt, period }");
  }
  if (!C.front) warn(p + " has no front face: it will be a blank slab");
  return C;
});

const title = text(raw.title, "title", 80) || "three-card";
const spec = JSON.parse(JSON.stringify({ title, video, scene, camera, cards }));  // drops undefined

/* ---------- CSS background (strict: only validated colours reach CSS) ---------- */

function cssBackground(bg) {
  if (typeof bg === "string") return bg;
  const g = bg.gradient;
  const stops = g.stops.map(([o, c]) => c + " " + Math.round(o * 1000) / 10 + "%").join(", ");
  if (g.type === "radial") return "radial-gradient(circle at " + Math.round((g.cx ?? 0.5) * 100) + "% " + Math.round((g.cy ?? 0.5) * 100) + "%, " + stops + ")";
  return "linear-gradient(" + (g.angle ?? 180) + "deg, " + stops + ")";
}

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const probes = [...fonts].map((f) => {
  const [family, weight, italic] = JSON.parse(f);
  return '<span style="font-family: \'' + esc(family) + '\'; font-weight: ' + weight +
    (italic ? "; font-style: italic" : "") + '">Aa</span>';
}).join("");

/* ---------- symlink-safe output ---------- */

function refuseSymlink(p) {
  try { if (lstatSync(p).isSymbolicLink()) die(p + " is a symlink; refusing to write through it"); }
  catch (e) { if (e && e.code !== "ENOENT") throw e; }
}

const outArg = resolve(args.out);
refuseSymlink(outArg);
if (existsSync(outArg)) {
  if (!statSync(outArg).isDirectory()) die("--out exists and is not a directory: " + outArg);
  if (readdirSync(outArg).length && !args.force) die("--out is not empty: " + outArg + " (pass --force to overwrite the generated files)");
}
for (const d of ["", "assets", "assets/kit", "assets/images", "renders"]) {
  refuseSymlink(join(outArg, d));
  mkdirSync(join(outArg, d), { recursive: true });
}
const outReal = realpathSync(outArg);

function safePath(rel) {
  const p = join(outReal, rel);
  refuseSymlink(p);
  const parentReal = realpathSync(dirname(p));
  if (parentReal !== outReal && !parentReal.startsWith(outReal + sep)) die(p + " escapes the output directory; refusing");
  return p;
}

/* ---------- write ---------- */

let html = readFileSync(join(SKILL_DIR, "assets", "template", "index.html"), "utf8");
const tokens = {
  TITLE: esc(title),
  WIDTH: String(video.width),
  HEIGHT: String(video.height),
  FPS: String(video.fps),
  DURATION: String(video.duration),
  BG: cssBackground(scene.background),
  FONT_PROBES: probes,
};
for (const [k, v] of Object.entries(tokens)) html = html.split("{{" + k + "}}").join(v);
const left = html.match(/{{[A-Z_]+}}/);
if (left) die("template has an unfilled token: " + left[0]);

writeFileSync(safePath("index.html"), html);
writeFileSync(safePath("card.js"),
  "/* Card spec for the three-card engine. Edit here or rebuild with new-card.mjs. */\n" +
  "window.CARD_SPEC = " + JSON.stringify(spec, null, 2) + ";\n");
copyFileSync(join(SKILL_DIR, "assets", "kit", "card3d.js"), safePath("assets/kit/card3d.js"));
for (const [src, served] of imageCopies) copyFileSync(src, safePath(served));
writeFileSync(safePath("hyperframes.json"), JSON.stringify({
  $schema: "https://hyperframes.heygen.com/schema/hyperframes.json",
  paths: { blocks: "compositions", components: "compositions/components", assets: "assets" },
}, null, 2) + "\n");
writeFileSync(safePath("meta.json"), JSON.stringify({ id: "three-card", name: title }, null, 2) + "\n");

warnings.forEach((w) => console.warn("warning: " + w));
console.log("built " + outReal);
console.log("  " + cards.length + " card(s), " + video.width + "x" + video.height + " @ " + video.fps + "fps, " + video.duration + "s, " + imageCopies.size + " image(s)");
console.log("next: npx hyperframes check " + outReal);
