/* card3d.js: the three-card engine.
 *
 * Builds one or more physical cards in Three.js from window.CARD_SPEC (written
 * by scripts/new-card.mjs into card.js) and drives them from a paused GSAP
 * timeline so HyperFrames can seek any frame in any order.
 *
 * Deterministic by construction:
 *   - every pose comes from a state proxy that the timeline tweens with
 *     explicit from/to values (fromTo, immediateRender:false);
 *   - idle float is a pure function of timeline time;
 *   - randomness (patterns, barcodes) is a seeded hash, never Math.random();
 *   - no requestAnimationFrame, timers or clocks: the timeline's onUpdate draws.
 *
 * Load order in index.html: three.min.js -> gsap.min.js -> card.js -> card3d.js.
 * In overlay mode (window.CARD_OVERLAYS instead of CARD_SPEC) this file only
 * provides the shared parts as window.ThreeCardKit; card3d-overlay.js draws.
 * Requires three@0.147.0 (global build) and gsap@3.14.2.
 */
(function () {
  'use strict';

  var SPEC = window.CARD_SPEC;
  if (!SPEC && !window.CARD_OVERLAYS) throw new Error('[three-card] window.CARD_SPEC is missing: card.js did not load');
  if (window.ThreeCardKit) return;   // already loaded by another overlay layer
  var THREE = window.THREE;
  var COMP_ID = 'three-card';

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */

  // Card shapes in millimetres [width, height, corner radius, thickness].
  // Width/height are the upright (front-facing) size; swap them for portrait.
  var SHAPES = {
    credit:   [85.6, 53.98, 3.18, 0.76],   // ISO/IEC 7810 ID-1: bank, ID, gift, membership
    business: [89, 51, 2.5, 0.45],
    playing:  [63.5, 88.9, 3.5, 0.3],      // poker size
    trading:  [63, 88, 3, 0.35],
    tarot:    [70, 120, 4, 0.35],
    badge:    [54, 86, 3.18, 0.76],        // portrait ID-1 (lanyard badge)
    ticket:   [180, 70, 3, 0.35],          // event ticket / boarding pass
    postcard: [148, 105, 1, 0.4],
    square:   [70, 70, 4, 0.6],
    phone:    [71.5, 147, 9, 7.8]          // a slab: device mock, glass tile
  };

  var FINISHES = {
    //        roughness metalness clearcoat clearRough envIntensity
    matte:   [0.85, 0.0, 0.0, 0.0, 0.35],
    satin:   [0.55, 0.0, 0.3, 0.4, 0.5],
    gloss:   [0.32, 0.0, 1.0, 0.08, 0.7],
    metal:   [0.45, 0.85, 0.6, 0.2, 0.55],  // roughness >= 0.45: no white streaks
    glass:   [0.08, 0.0, 1.0, 0.02, 0.9],
    holo:    [0.35, 0.3, 1.0, 0.1, 0.7]
  };

  var LONG_EDGE = 3.4;       // world units for the longest edge of the first card
  var TEX_LONG = 2048;       // face texture pixels on the long edge
  var DEG = Math.PI / 180;

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */

  function num(v, d) { return typeof v === 'number' && isFinite(v) ? v : d; }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  // FNV-1a string hash -> 32-bit seed; mulberry32 PRNG. Never Math.random().
  function hash(str) {
    var h = 2166136261;
    str = String(str);
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // A fill is a colour string or { gradient: { type, angle, stops: [[0,'#..'],..] } }.
  function makeFill(ctx, fill, x, y, w, h) {
    if (!fill) return 'rgba(0,0,0,0)';
    if (typeof fill === 'string') return fill;
    var g = fill.gradient;
    if (!g || !Array.isArray(g.stops)) return fill.color || '#000';
    var grad;
    if (g.type === 'radial') {
      var cx = x + w * num(g.cx, 0.5), cy = y + h * num(g.cy, 0.5);
      grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * num(g.r, 0.75));
    } else {
      // angle in degrees, CSS-like: 0 = bottom->top, 90 = left->right
      var a = (num(g.angle, 135) - 90) * DEG;
      var len = Math.abs(w * Math.cos(a)) + Math.abs(h * Math.sin(a));
      var mx = x + w / 2, my = y + h / 2;
      grad = ctx.createLinearGradient(mx - Math.cos(a) * len / 2, my - Math.sin(a) * len / 2,
                                      mx + Math.cos(a) * len / 2, my + Math.sin(a) * len / 2);
    }
    g.stops.forEach(function (s) { grad.addColorStop(clamp(num(s[0], 0), 0, 1), s[1]); });
    return grad;
  }

  /* ------------------------------------------------------------------ *
   * Face painter: draws a face spec into a 2D canvas.
   * Every coordinate is a fraction of the face (0..1); text size is a
   * fraction of the face height.
   * ------------------------------------------------------------------ */

  var images = {};   // src -> HTMLImageElement (decoded during build)

  function collectImages(spec) {
    var out = [];
    (spec.cards || []).forEach(function (c) {
      ['front', 'back'].forEach(function (side) {
        var f = c[side];
        if (!f) return;
        if (f.image) out.push(f.image);
        (f.layers || []).forEach(function (l) { if (l.type === 'image' && l.src) out.push(l.src); });
      });
    });
    return out.filter(function (s, i) { return out.indexOf(s) === i; });
  }

  function collectFonts(spec) {
    var out = [];
    (spec.cards || []).forEach(function (c) {
      ['front', 'back'].forEach(function (side) {
        var f = c[side];
        (f && f.layers || []).forEach(function (l) {
          if (l.type === 'text') {
            var key = (l.italic ? 'italic ' : '') + (l.weight || 700) + ' 40px "' + (l.font || 'Inter') + '"';
            if (out.indexOf(key) < 0) out.push(key);
          }
        });
      });
    });
    return out;
  }

  function drawImageFit(ctx, img, x, y, w, h, fit, focus) {
    var iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw || !ih) return;
    var s = fit === 'contain' ? Math.min(w / iw, h / ih)
          : fit === 'stretch' ? null
          : Math.max(w / iw, h / ih);
    if (s === null) { ctx.drawImage(img, x, y, w, h); return; }
    var dw = iw * s, dh = ih * s;
    var fx = focus ? num(focus[0], 0.5) : 0.5, fy = focus ? num(focus[1], 0.5) : 0.5;
    ctx.drawImage(img, x + (w - dw) * fx, y + (h - dh) * fy, dw, dh);
  }

  function drawText(ctx, l, W, H) {
    var text = String(l.text == null ? '' : l.text);
    if (l.uppercase) text = text.toUpperCase();
    var lines = text.split('\n');
    var px = num(l.size, 0.06) * H;
    var family = '"' + (l.font || 'Inter') + '", sans-serif';
    var style = (l.italic ? 'italic ' : '') + (l.weight || 700) + ' ';
    var spacing = num(l.letterSpacing, 0);              // in em
    var maxW = l.maxWidth != null ? num(l.maxWidth, 1) * W : null;
    function setFont() {
      ctx.font = style + px + 'px ' + family;
      if ('letterSpacing' in ctx) ctx.letterSpacing = (spacing * px) + 'px';
    }
    setFont();
    if (maxW) {  // shrink to fit the widest line
      var widest = 0;
      lines.forEach(function (s) { widest = Math.max(widest, ctx.measureText(s).width); });
      if (widest > maxW) { px *= maxW / widest; setFont(); }
    }
    ctx.textAlign = l.align || 'left';
    ctx.textBaseline = l.baseline || 'alphabetic';
    ctx.fillStyle = makeFill(ctx, l.color || '#ffffff', 0, 0, W, H);
    if (l.shadow) {
      ctx.shadowColor = l.shadow.color || 'rgba(0,0,0,0.5)';
      ctx.shadowBlur = num(l.shadow.blur, 0.01) * H;
      ctx.shadowOffsetY = num(l.shadow.y, 0.004) * H;
    }
    var lh = num(l.lineHeight, 1.2) * px;
    var x = num(l.x, 0.5) * W, y = num(l.y, 0.5) * H;
    lines.forEach(function (s, i) {
      if (l.stroke) {
        ctx.lineWidth = num(l.stroke.width, 0.004) * H;
        ctx.strokeStyle = l.stroke.color || '#000';
        ctx.strokeText(s, x, y + i * lh);
      }
      ctx.fillText(s, x, y + i * lh);
    });
  }

  function drawChip(ctx, l, W, H) {
    var w = num(l.w, 0.14) * W, h = w * 0.78;
    var x = num(l.x, 0.1) * W, y = num(l.y, 0.36) * H;
    var g = ctx.createLinearGradient(x, y, x + w, y + h);
    var tone = l.color === 'silver'
      ? ['#f2f2f2', '#b8bcc2', '#e6e8ea', '#9aa0a8']
      : ['#f6dd9a', '#c9a04a', '#f0d384', '#a87e2c'];
    g.addColorStop(0, tone[0]); g.addColorStop(0.35, tone[1]);
    g.addColorStop(0.65, tone[2]); g.addColorStop(1, tone[3]);
    roundRectPath(ctx, x, y, w, h, w * 0.14);
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(80,55,10,0.55)';
    ctx.lineWidth = Math.max(1, w * 0.018);
    ctx.stroke();
    // contact pads
    ctx.beginPath();
    ctx.moveTo(x + w * 0.33, y); ctx.lineTo(x + w * 0.33, y + h);
    ctx.moveTo(x + w * 0.67, y); ctx.lineTo(x + w * 0.67, y + h);
    ctx.moveTo(x, y + h * 0.36); ctx.lineTo(x + w * 0.33, y + h * 0.36);
    ctx.moveTo(x, y + h * 0.64); ctx.lineTo(x + w * 0.33, y + h * 0.64);
    ctx.moveTo(x + w * 0.67, y + h * 0.36); ctx.lineTo(x + w, y + h * 0.36);
    ctx.moveTo(x + w * 0.67, y + h * 0.64); ctx.lineTo(x + w, y + h * 0.64);
    ctx.stroke();
    roundRectPath(ctx, x + w * 0.33, y + h * 0.28, w * 0.34, h * 0.44, w * 0.05);
    ctx.stroke();
  }

  function drawBarcode(ctx, l, W, H) {
    var x = num(l.x, 0.1) * W, y = num(l.y, 0.8) * H;
    var w = num(l.w, 0.5) * W, h = num(l.h, 0.12) * H;
    var rnd = mulberry32(hash(l.value || 'barcode'));
    var bars = [], total = 0;
    while (total < 140) { var b = 1 + Math.floor(rnd() * 4); bars.push(b); total += b; }
    var unit = w / total, cx = x;
    ctx.fillStyle = l.color || '#111';
    for (var i = 0; i < bars.length; i++) {
      if (i % 2 === 0) ctx.fillRect(cx, y, bars[i] * unit, h);
      cx += bars[i] * unit;
    }
  }

  function drawPattern(ctx, l, W, H) {
    var kind = l.kind || 'dots';
    var sp = num(l.spacing, 0.04) * H;
    var col = l.color || 'rgba(255,255,255,0.12)';
    var rnd = mulberry32(hash(l.seed != null ? l.seed : kind));
    ctx.save();
    ctx.globalAlpha *= num(l.opacity, 1);
    ctx.fillStyle = col; ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(1, num(l.lineWidth, 0.0025) * H);
    var x, y;
    if (kind === 'dots') {
      var r = sp * num(l.dotSize, 0.18);
      for (y = sp / 2; y < H; y += sp) for (x = sp / 2; x < W; x += sp) {
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
    } else if (kind === 'grid') {
      ctx.beginPath();
      for (x = 0; x <= W; x += sp) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
      for (y = 0; y <= H; y += sp) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
      ctx.stroke();
    } else if (kind === 'lines') {   // diagonal guilloche-ish hatching
      ctx.beginPath();
      for (x = -H; x < W + H; x += sp) { ctx.moveTo(x, 0); ctx.lineTo(x + H, H); }
      ctx.stroke();
    } else if (kind === 'waves') {   // security-print waves
      for (y = 0; y < H + sp; y += sp) {
        ctx.beginPath();
        for (x = 0; x <= W; x += 6) {
          var yy = y + Math.sin(x / W * Math.PI * num(l.frequency, 6) + y * 0.05) * sp * 0.4;
          if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
    } else if (kind === 'noise') {   // seeded speckle / paper grain
      var n = Math.floor(W * H / (sp * sp) * 4);
      for (var i = 0; i < n; i++) ctx.fillRect(rnd() * W, rnd() * H, 1.5, 1.5);
    } else if (kind === 'stars') {
      var m = Math.floor(W * H / (sp * sp));
      for (var j = 0; j < m; j++) {
        ctx.globalAlpha = num(l.opacity, 1) * (0.3 + rnd() * 0.7);
        ctx.beginPath(); ctx.arc(rnd() * W, rnd() * H, 0.6 + rnd() * sp * 0.06, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.restore();
  }

  function drawLayer(ctx, l, W, H) {
    ctx.save();
    ctx.globalAlpha = num(l.opacity, 1);
    if (l.blend) ctx.globalCompositeOperation = l.blend;
    if (l.rotate) {   // rotate around the layer's anchor point, in degrees
      var ax = num(l.x, 0.5) * W + (l.type === 'text' ? 0 : num(l.w, 0) * W / 2);
      var ay = num(l.y, 0.5) * H + (l.type === 'text' ? 0 : num(l.h, 0) * H / 2);
      ctx.translate(ax, ay); ctx.rotate(l.rotate * DEG); ctx.translate(-ax, -ay);
    }
    var x = num(l.x, 0) * W, y = num(l.y, 0) * H;
    var w = num(l.w, 1) * W, h = num(l.h, 1) * H;
    var r = num(l.radius, 0) * H;
    switch (l.type) {
      case 'fill':
        ctx.fillStyle = makeFill(ctx, l.fill || l.color, 0, 0, W, H);
        ctx.fillRect(0, 0, W, H);
        break;
      case 'rect':
        roundRectPath(ctx, x, y, w, h, r);
        if (l.fill || l.color) { ctx.fillStyle = makeFill(ctx, l.fill || l.color, x, y, w, h); ctx.fill(); }
        if (l.stroke) {
          ctx.lineWidth = num(l.lineWidth, 0.004) * H;
          ctx.strokeStyle = l.stroke; ctx.stroke();
        }
        break;
      case 'circle':
        ctx.beginPath();
        ctx.arc(x, y, num(l.r, 0.1) * H, 0, Math.PI * 2);
        if (l.fill || l.color) { ctx.fillStyle = makeFill(ctx, l.fill || l.color, x - num(l.r, 0.1) * H, y - num(l.r, 0.1) * H, num(l.r, 0.1) * H * 2, num(l.r, 0.1) * H * 2); ctx.fill(); }
        if (l.stroke) { ctx.lineWidth = num(l.lineWidth, 0.004) * H; ctx.strokeStyle = l.stroke; ctx.stroke(); }
        break;
      case 'line':
        ctx.beginPath();
        ctx.moveTo(x, y); ctx.lineTo(num(l.x2, 1) * W, num(l.y2, 0) * H);
        ctx.lineWidth = num(l.lineWidth, 0.004) * H;
        ctx.strokeStyle = l.color || '#fff';
        if (l.dash) ctx.setLineDash(l.dash.map(function (d) { return d * H; }));
        ctx.stroke();
        break;
      case 'image':
        var img = images[l.src];
        if (img) {
          if (r > 0) { roundRectPath(ctx, x, y, w, h, r); ctx.clip(); }
          drawImageFit(ctx, img, x, y, w, h, l.fit, l.focus);
        }
        break;
      case 'text': drawText(ctx, l, W, H); break;
      case 'chip': drawChip(ctx, l, W, H); break;
      case 'stripe':
        ctx.fillStyle = l.color || '#111';
        ctx.fillRect(0, num(l.y, 0.1) * H, W, num(l.h, 0.18) * H);
        break;
      case 'barcode': drawBarcode(ctx, l, W, H); break;
      case 'pattern': drawPattern(ctx, l, W, H); break;
      default:
        console.warn('[three-card] unknown layer type: ' + l.type);
    }
    ctx.restore();
  }

  // Paint a face. Returns { color: canvas, mask: canvas|null }.
  // The mask is white wherever the face has foil: listed foil rects, or any
  // layer marked "foil": true (foil-stamped text, holo stickers, logos).
  function paintFace(face, W, H) {
    var c = document.createElement('canvas');
    c.width = W; c.height = H;
    var ctx = c.getContext('2d');
    var mask = null, mctx = null;
    function maskCtx() {
      if (!mask) {
        mask = document.createElement('canvas');
        mask.width = W; mask.height = H;
        mctx = mask.getContext('2d');
        mctx.fillStyle = '#000'; mctx.fillRect(0, 0, W, H);
      }
      return mctx;
    }
    face = face || {};
    ctx.fillStyle = makeFill(ctx, face.background || '#20242c', 0, 0, W, H);
    ctx.fillRect(0, 0, W, H);
    if (face.image && images[face.image]) drawImageFit(ctx, images[face.image], 0, 0, W, H, face.fit || 'cover');

    (face.layers || []).forEach(function (l) {
      drawLayer(ctx, l, W, H);
      if (l.foil) {
        // draw the layer alone, then flood its silhouette white into the mask
        var tmp = document.createElement('canvas');
        tmp.width = W; tmp.height = H;
        var tctx = tmp.getContext('2d');
        drawLayer(tctx, l, W, H);
        tctx.globalCompositeOperation = 'source-in';
        tctx.fillStyle = '#fff'; tctx.fillRect(0, 0, W, H);
        maskCtx().drawImage(tmp, 0, 0);
      }
    });

    var foil = face.foil;
    if (foil === 'full' || foil === true) {
      maskCtx().fillStyle = '#fff'; mctx.fillRect(0, 0, W, H);
    } else if (Array.isArray(foil)) {
      foil.forEach(function (f) {
        var m = maskCtx();
        m.fillStyle = '#fff';
        if (f.shape === 'circle') {
          m.beginPath(); m.arc(num(f.x, 0.5) * W, num(f.y, 0.5) * H, num(f.r, 0.1) * H, 0, Math.PI * 2); m.fill();
        } else {
          roundRectPath(m, num(f.x, 0) * W, num(f.y, 0) * H, num(f.w, 1) * W, num(f.h, 1) * H, num(f.radius, 0) * H);
          m.fill();
        }
      });
    }
    return { color: c, mask: mask };
  }

  /* ------------------------------------------------------------------ *
   * Reflection environment
   * ------------------------------------------------------------------ */

  // A dark studio with soft light strips, baked once into a PMREM env map.
  // Reflections come from the strips; the card turns through them, so
  // highlights sweep across its face as it moves.
  var ENV_TONES = {
    studio: [0xffffff, 0xffffff, 0xdfe8ff],
    warm:   [0xffe2b8, 0xffd2a0, 0xc8d8ff],
    cool:   [0xd8e6ff, 0xc0d4ff, 0xffe6cc],
    neon:   [0xff4fd8, 0x3fd2ff, 0x9d6bff]
  };
  function buildEnvironment(renderer, kind) {
    var tones = ENV_TONES[kind] || ENV_TONES.studio;
    var env = new THREE.Scene();
    var room = new THREE.Mesh(
      new THREE.SphereGeometry(20, 32, 16),
      new THREE.MeshBasicMaterial({ color: 0x0b0c10, side: THREE.BackSide })
    );
    env.add(room);
    function strip(color, intensity, w, h, pos, look) {
      var m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(intensity), side: THREE.DoubleSide }));
      m.position.set(pos[0], pos[1], pos[2]);
      m.lookAt(look[0], look[1], look[2]);
      env.add(m);
    }
    strip(tones[0], 6, 14, 2.2, [-6, 8, 6], [0, 0, 0]);    // key softbox, upper left
    strip(tones[1], 3, 2.2, 12, [9, 1, 4], [0, 0, 0]);     // tall side strip, right
    strip(tones[2], 2.5, 10, 1.6, [2, -6, -8], [0, 0, 0]); // cool rim, low behind
    var pmrem = new THREE.PMREMGenerator(renderer);
    var rt = pmrem.fromScene(env, 0.04);
    pmrem.dispose();
    return rt.texture;
  }
  /* ------------------------------------------------------------------ *
   * Foil + glint overlay shader
   * Additive layer just above a face. Holographic colour shifts with the
   * face normal in view space (so it changes as the card tilts) and is masked
   * by the foil mask; the glint is a soft diagonal band whose position the
   * timeline animates.
   * ------------------------------------------------------------------ */

  var OVERLAY_VERT = [
    'varying vec2 vUv;',
    'varying vec3 vN;',
    'varying vec3 vV;',
    'void main() {',
    '  vUv = uv;',
    '  vec4 mv = modelViewMatrix * vec4(position, 1.0);',
    '  vN = normalize(normalMatrix * normal);',
    '  vV = normalize(-mv.xyz);',
    '  gl_Position = projectionMatrix * mv;',
    '}'
  ].join('\n');

  var OVERLAY_FRAG = [
    'uniform sampler2D uMask;',
    'uniform float uHasMask;',
    'uniform float uFoil;',
    'uniform float uLines;',
    'uniform float uGlint;',
    'uniform float uGlintWidth;',
    'uniform float uGlintStrength;',
    'uniform float uGlintAngle;',
    'uniform vec3 uGlintColor;',
    'varying vec2 vUv;',
    'varying vec3 vN;',
    'varying vec3 vV;',
    'void main() {',
    '  float m = uHasMask > 0.5 ? texture2D(uMask, vUv).r : 0.0;',
    '  vec3 n = normalize(vN);',
    '  float facing = clamp(dot(n, normalize(vV)), 0.0, 1.0);',
    '  float phase = vUv.x * 0.9 + vUv.y * 0.6 + n.x * 2.2 + n.y * 1.6 + (1.0 - facing) * 1.5;',
    '  vec3 rainbow = 0.5 + 0.5 * cos(6.28318 * (phase + vec3(0.0, 0.33, 0.67)));',
    '  float fine = 0.8 + 0.2 * sin((vUv.x * 0.8 + vUv.y) * uLines + n.x * 30.0);',
    '  vec3 holo = rainbow * fine * m * uFoil;',
    '  vec2 dir = vec2(cos(uGlintAngle), sin(uGlintAngle));',
    '  float d = dot(vUv - 0.5, dir) + 0.5 - uGlint;',
    '  float band = exp(-(d * d) / max(1e-4, uGlintWidth * uGlintWidth));',
    '  vec3 glint = uGlintColor * band * uGlintStrength * (0.6 + 0.4 * m);',
    '  gl_FragColor = vec4(holo * 0.4 + glint, 1.0);',
    '}'
  ].join('\n');

  function makeOverlayMaterial(maskTex, cardSpec) {
    var g = cardSpec.glint || {};
    return new THREE.ShaderMaterial({
      uniforms: {
        uMask: { value: maskTex },
        uHasMask: { value: maskTex ? 1 : 0 },
        uFoil: { value: 0 },
        uLines: { value: num(cardSpec.foilLines, 520) },
        uGlint: { value: -1 },
        uGlintWidth: { value: num(g.width, 0.08) },
        uGlintStrength: { value: num(g.strength, 0.55) },
        uGlintAngle: { value: num(g.angle, 35) * DEG },
        uGlintColor: { value: new THREE.Color(g.color || '#ffffff') }
      },
      vertexShader: OVERLAY_VERT,
      fragmentShader: OVERLAY_FRAG,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2
    });
  }

  /* ------------------------------------------------------------------ *
   * Card geometry
   * ------------------------------------------------------------------ */

  function roundedShape(w, h, r) {
    r = Math.max(0.0001, Math.min(r, w / 2 - 0.0001, h / 2 - 0.0001));
    var s = new THREE.Shape(), x = -w / 2, y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  // ShapeGeometry UVs are shape coordinates; remap them to 0..1 over the face.
  function faceGeometry(shape, w, h) {
    var geo = new THREE.ShapeGeometry(shape, 12);
    var pos = geo.attributes.position, uv = geo.attributes.uv;
    for (var i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
    uv.needsUpdate = true;
    return geo;
  }

  function physical(finish, extra) {
    var f = FINISHES[finish] || FINISHES.gloss;
    var p = {
      roughness: f[0], metalness: f[1], clearcoat: f[2], clearcoatRoughness: f[3],
      envMapIntensity: f[4]
    };
    for (var k in extra) if (extra[k] !== undefined) p[k] = extra[k];
    return new THREE.MeshPhysicalMaterial(p);
  }

  // Shared with card3d-overlay.js.
  window.ThreeCardKit = {
    THREE: THREE, num: num, paintFace: paintFace, buildEnvironment: buildEnvironment,
    makeOverlayMaterial: makeOverlayMaterial, roundedShape: roundedShape, faceGeometry: faceGeometry,
    physical: physical, addMotion: addMotion, loadAssets: loadAssets
  };
  if (!SPEC) return;     // overlay mode: everything below is the standalone card video

  /* ------------------------------------------------------------------ *
   * Renderer, scene, camera, environment
   * ------------------------------------------------------------------ */

  var video = SPEC.video || {};
  var VW = num(video.width, 1920), VH = num(video.height, 1080);
  var DURATION = num(video.duration, 8);
  var sceneSpec = SPEC.scene || {};

  var canvas = document.getElementById('card-canvas');
  var renderer = new THREE.WebGLRenderer({
    canvas: canvas, antialias: true, alpha: true, preserveDrawingBuffer: true
  });
  renderer.setPixelRatio(1);
  renderer.setSize(VW, VH, false);
  renderer.setClearColor(0x000000, 0);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = num(sceneSpec.exposure, 1.0);
  renderer.physicallyCorrectLights = true;

  var scene = new THREE.Scene();
  var FOV = num((SPEC.camera || {}).fov, 30);
  var camera = new THREE.PerspectiveCamera(FOV, VW / VH, 0.05, 200);

  scene.environment = buildEnvironment(renderer, sceneSpec.env || 'studio');

  var keyLight = new THREE.DirectionalLight(0xfff1e0, num(sceneSpec.keyLight, 2.2));
  scene.add(keyLight);
  var rimLight = new THREE.DirectionalLight(0xbcd2ff, num(sceneSpec.rimLight, 1.4));
  rimLight.position.set(4, 2, -5);
  scene.add(rimLight);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x202028, num(sceneSpec.ambient, 0.35)));

  var cards = [];       // { spec, group, pivot, overlays:[], state }
  var mmToWorld = null; // fixed by the first card so relative sizes are real

  function resolveShape(c) {
    var base = SHAPES[c.shape] || SHAPES.credit;
    var w = num(c.width, base[0]), h = num(c.height, base[1]);
    if (c.orientation === 'portrait' && w > h) { var t = w; w = h; h = t; }
    if (c.orientation === 'landscape' && h > w) { var t2 = w; w = h; h = t2; }
    return { w: w, h: h, r: num(c.radius, base[2]), t: num(c.thickness, base[3]) };
  }

  function buildCard(c, index) {
    var dim = resolveShape(c);
    if (mmToWorld === null) mmToWorld = LONG_EDGE / Math.max(dim.w, dim.h);
    var w = dim.w * mmToWorld, h = dim.h * mmToWorld;
    var r = dim.r * mmToWorld;
    // Exaggerate thickness slightly so edges catch light on screen; a real
    // 0.76 mm card reads as a sheet of paper at video scale.
    var depth = Math.max(dim.t * mmToWorld * num(c.edgeScale, 1.6), 0.012);
    var bevel = Math.min(depth * 0.35, r * 0.5, 0.012);
    var inner = roundedShape(w - bevel * 2, h - bevel * 2, Math.max(0.001, r - bevel));

    var finish = c.finish || 'gloss';
    var edge = c.edge || {};
    var body = new THREE.Mesh(
      new THREE.ExtrudeGeometry(inner, {
        depth: depth - bevel * 2, bevelEnabled: true, bevelThickness: bevel,
        bevelSize: bevel, bevelSegments: 3, curveSegments: 12
      }),
      physical(edge.finish || (finish === 'metal' ? 'metal' : 'satin'), {
        color: new THREE.Color(edge.color || '#e8e8e8'),
        transparent: finish === 'glass', opacity: finish === 'glass' ? 0.35 : 1
      })
    );
    body.geometry.translate(0, 0, -(depth - bevel * 2) / 2);

    // Face texture size: long edge TEX_LONG px, aspect from the card.
    var TW = w >= h ? TEX_LONG : Math.round(TEX_LONG * w / h);
    var TH = w >= h ? Math.round(TEX_LONG * h / w) : TEX_LONG;
    var faceGeo = faceGeometry(inner, w - bevel * 2, h - bevel * 2);
    var zFace = depth / 2 + 0.0006;
    var maxAniso = renderer.capabilities.getMaxAnisotropy();

    var pivot = new THREE.Group();   // pose: rotation/translation from the state
    pivot.add(body);
    var overlays = [];

    ['front', 'back'].forEach(function (side) {
      var spec = c[side] || (side === 'back' ? { background: (c.front && c.front.background) || '#20242c' } : {});
      var painted = paintFace(spec, TW, TH);
      var tex = new THREE.CanvasTexture(painted.color);
      tex.encoding = THREE.sRGBEncoding;
      tex.anisotropy = maxAniso;
      var maskTex = null;
      if (painted.mask) { maskTex = new THREE.CanvasTexture(painted.mask); maskTex.anisotropy = maxAniso; }

      var faceFinish = spec.finish || finish;
      var mat = physical(faceFinish, {
        map: tex,
        // Print stays true to its colours: the face also emits a share of its
        // own texture, so white stock reads white instead of grey.
        emissive: new THREE.Color(0xffffff),
        emissiveMap: tex,
        emissiveIntensity: num(spec.selfLight, num(sceneSpec.faceLight, faceFinish === 'metal' ? 0.15 : 0.38)),
        transparent: faceFinish === 'glass',
        opacity: faceFinish === 'glass' ? num(spec.opacity, 0.8) : 1,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1
      });
      var face = new THREE.Mesh(faceGeo, mat);
      var ov = new THREE.Mesh(faceGeo, makeOverlayMaterial(maskTex, c));
      ov.userData.baseFoil = num(spec.foilStrength, num(c.foilStrength, 0.9));
      if (side === 'front') { face.position.z = zFace; ov.position.z = zFace + 0.0004; }
      else {
        face.rotation.y = Math.PI; face.position.z = -zFace;
        ov.rotation.y = Math.PI; ov.position.z = -zFace - 0.0004;
      }
      pivot.add(face); pivot.add(ov);
      overlays.push(ov);
    });

    var group = new THREE.Group();   // world placement (layout offset)
    group.add(pivot);
    scene.add(group);

    return {
      spec: c, index: index, group: group, pivot: pivot, overlays: overlays,
      w: w, h: h, depth: depth, state: null, shadow: null
    };
  }

  /* ------------------------------------------------------------------ *
   * Contact shadow: a soft radial blob on the floor under each card,
   * stretched to the card's footprint and fading with height.
   * ------------------------------------------------------------------ */

  var shadowTex = (function () {
    var s = document.createElement('canvas');
    s.width = s.height = 256;
    var g = s.getContext('2d');
    var grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, 'rgba(0,0,0,0.85)');
    grad.addColorStop(0.5, 'rgba(0,0,0,0.35)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
    return new THREE.CanvasTexture(s);
  })();

  function addShadow(card) {
    var m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.6 }));
    m.rotation.x = -Math.PI / 2;
    scene.add(m);
    card.shadow = m;
  }

  /* ------------------------------------------------------------------ *
   * Motion: presets + explicit moves -> fromTo tweens on a state proxy
   * ------------------------------------------------------------------ */

  // Pose keys. x/y are in half-frame units at the card plane (x: 1 = right
  // frame edge), z is toward the camera in card-heights, rotations are degrees.
  var POSE_DEFAULTS = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, scale: 1, glint: -0.6, foil: 1, opacity: 1 };
  var CAM_DEFAULTS = { zoom: 1, panX: 0, panY: 0, orbit: 0, tilt: 0, light: 0 };

  // Presets are written for a nominal duration D and scaled to the video.
  function presetMoves(name, D) {
    var end = D;
    var exitAt = Math.max(1.6, end - 0.9);
    switch (name) {
      case 'showcase':      // enter, tilt + glint, flip to back, flip home, exit
        return {
          from: { y: -1.6, rx: 60, ry: -25, rz: 8, glint: -0.6 },
          moves: [
            { at: 0.0, dur: 1.1, ease: 'expo.out', to: { y: 0, rx: 8, ry: -18, rz: 0 } },
            { at: 1.0, dur: 1.4, ease: 'sine.inOut', to: { rx: -6, ry: 16 } },
            { at: 1.1, dur: 1.1, ease: 'power2.inOut', to: { glint: 1.6 } },
            { at: D * 0.42, dur: 0.9, ease: 'power3.inOut', to: { ry: 196, rx: 4 } },
            { at: D * 0.42 + 0.9, dur: 0.01, ease: 'none', to: { glint: -0.6 } },
            { at: D * 0.66, dur: 0.9, ease: 'power3.inOut', to: { ry: 352, rx: 6 } },
            { at: D * 0.66 + 0.6, dur: 1.0, ease: 'power2.inOut', to: { glint: 1.6 } },
            { at: exitAt, dur: 0.8, ease: 'power3.in', to: { y: 1.8, rx: -40, rz: -6 } }
          ]
        };
      case 'hero-tilt':     // slow, premium tilt and glint; no flip
        return {
          from: { z: -0.6, rx: 18, ry: -28, scale: 0.92, glint: -0.6 },
          moves: [
            { at: 0.0, dur: 1.4, ease: 'expo.out', to: { z: 0, rx: 10, ry: -20, scale: 1 } },
            { at: 1.0, dur: D - 1.6, ease: 'sine.inOut', to: { rx: -8, ry: 22 } },
            { at: 1.4, dur: 1.4, ease: 'power2.inOut', to: { glint: 1.6 } },
            { at: D * 0.62, dur: 0.01, ease: 'none', to: { glint: -0.6 } },
            { at: D * 0.62 + 0.05, dur: 1.4, ease: 'power2.inOut', to: { glint: 1.6 } }
          ]
        };
      case 'flip-reveal':   // starts on the back, flips to reveal the front
        return {
          from: { ry: 180, rx: 10, z: -0.4, glint: -0.6 },
          moves: [
            { at: 0.0, dur: 1.0, ease: 'power3.out', to: { z: 0, rx: 4 } },
            { at: D * 0.3, dur: 1.0, ease: 'back.out(1.4)', to: { ry: 360 + 12, rx: 8 } },
            { at: D * 0.3 + 0.7, dur: 1.2, ease: 'power2.inOut', to: { glint: 1.6 } },
            { at: D * 0.3 + 1.0, dur: D * 0.55, ease: 'sine.inOut', to: { ry: 360 - 14, rx: -4 } }
          ]
        };
      case 'drop-in':       // falls in from above, lands with a little overshoot
        return {
          from: { y: 1.9, rx: -70, rz: -12, glint: -0.6 },
          moves: [
            { at: 0.0, dur: 1.0, ease: 'back.out(1.6)', to: { y: 0, rx: 6, rz: 0 } },
            { at: 0.9, dur: D - 1.4, ease: 'sine.inOut', to: { ry: 18, rx: -4 } },
            { at: 1.2, dur: 1.2, ease: 'power2.inOut', to: { glint: 1.6 } }
          ]
        };
      case 'spin':          // continuous turntable spin, two full turns
        return {
          from: { rx: 8, ry: 0, glint: -0.6 },
          moves: [
            { at: 0.0, dur: D, ease: 'none', to: { ry: 720 } },
            { at: D * 0.2, dur: 1.2, ease: 'power2.inOut', to: { glint: 1.6 } }
          ]
        };
      case 'deal':          // slides in from the side like a dealt card
        return {
          from: { x: -2.2, rz: -35, ry: 180, glint: -0.6 },
          moves: [
            { at: 0.0, dur: 0.9, ease: 'power3.out', to: { x: 0, rz: 0, ry: 180 } },
            { at: 0.9, dur: 0.8, ease: 'power3.inOut', to: { ry: 360 } },
            { at: 1.6, dur: 1.2, ease: 'power2.inOut', to: { glint: 1.6 } }
          ]
        };
      case 'still':
      default:
        return { from: {}, moves: [] };
    }
  }

  // Turn { from, moves } into fromTo tweens with explicit start values, so a
  // seek anywhere in any order lands on the same pose.
  function addMotion(tl, target, defaults, from, moves, offset) {
    var cur = {};
    for (var k in defaults) cur[k] = defaults[k];
    for (var f in from || {}) if (f in defaults) cur[f] = num(from[f], cur[f]);
    for (var s in cur) target[s] = cur[s];

    (moves || []).slice().sort(function (a, b) { return num(a.at, 0) - num(b.at, 0); })
      .forEach(function (mv) {
        var fromVals = {}, toVals = {}, any = false;
        for (var key in mv.to || {}) {
          if (!(key in defaults)) { console.warn('[three-card] unknown pose key: ' + key); continue; }
          fromVals[key] = cur[key];
          toVals[key] = num(mv.to[key], cur[key]);
          cur[key] = toVals[key];
          any = true;
        }
        if (!any) return;
        toVals.duration = Math.max(0.001, num(mv.dur, 1));
        toVals.ease = mv.ease || 'power2.inOut';
        toVals.immediateRender = false;
        tl.fromTo(target, fromVals, toVals, Math.max(0, num(mv.at, 0) + (offset || 0)));
      });
  }

  /* ------------------------------------------------------------------ *
   * Draw: apply state to the scene. A pure function of timeline time.
   * ------------------------------------------------------------------ */

  var cam = {};
  var baseDist = 1;
  var halfH = 1, halfW = 1;     // visible half-extent at z = 0 for zoom 1
  var ready = false;
  var tl = gsap.timeline({ paused: true });

  function frameCamera() {
    // Fit the first card's bounding box to `fill` of the frame.
    var fill = num(sceneSpec.fill, 0.55);
    var c = cards[0] || { w: LONG_EDGE, h: LONG_EDGE * 0.63 };
    var t = Math.tan(FOV * DEG / 2);
    var aspect = VW / VH;
    var distH = (c.h / fill) / (2 * t);
    var distW = (c.w / fill) / (2 * t * aspect);
    baseDist = Math.max(distH, distW);
    halfH = baseDist * t;
    halfW = halfH * aspect;
  }

  function draw() {
    if (!ready) return;
    var time = tl.time();

    // camera: orbit/tilt around the origin, pan, zoom (dolly)
    var dist = baseDist / Math.max(0.05, cam.zoom);
    var ob = cam.orbit * DEG, tb = cam.tilt * DEG;
    camera.position.set(
      Math.sin(ob) * Math.cos(tb) * dist + cam.panX * halfW,
      Math.sin(tb) * dist + cam.panY * halfH,
      Math.cos(ob) * Math.cos(tb) * dist
    );
    camera.lookAt(cam.panX * halfW, cam.panY * halfH, 0);

    var la = (cam.light - 35) * DEG;    // key light orbits; 0 = upper left
    keyLight.position.set(Math.sin(la) * 6, 5, Math.cos(la) * 6);

    var floorY = -halfH * num(sceneSpec.floor, 0.78);

    cards.forEach(function (card) {
      var s = card.state;
      var fl = card.spec.motion && card.spec.motion.float;
      var fy = 0, frx = 0, fry = 0;
      if (fl) {   // idle float: pure function of t, phase-shifted per card
        var p = num(fl.period, 4.5), ph = card.index * 1.7;
        var w = (Math.PI * 2 * time) / p;
        fy = num(fl.amp, 0.025) * Math.sin(w + ph);
        frx = num(fl.tilt, 2.5) * Math.sin(w * 0.8 + ph + 1.1);
        fry = num(fl.tilt, 2.5) * Math.cos(w * 0.6 + ph);
      }
      var L = card.layout;
      card.group.position.set(
        (s.x + L.x) * halfW,
        (s.y + L.y + fy) * halfH,
        (s.z + L.z) * card.h
      );
      card.pivot.rotation.set((s.rx + L.rx + frx) * DEG, (s.ry + L.ry + fry) * DEG, (s.rz + L.rz) * DEG, 'YXZ');
      card.pivot.scale.setScalar(Math.max(0.0001, s.scale * L.scale));

      var vis = s.opacity > 0.001;
      card.group.visible = vis;
      card.pivot.children.forEach(function (m) {
        var mat = m.material;
        if (!mat || mat.isShaderMaterial) return;
        if (mat.userData.baseOpacity === undefined) mat.userData.baseOpacity = mat.opacity;
        mat.opacity = mat.userData.baseOpacity * s.opacity;
        mat.transparent = mat.opacity < 0.999;
      });
      card.overlays.forEach(function (ov) {
        var u = ov.material.uniforms;
        u.uGlint.value = s.glint;
        u.uFoil.value = ov.userData.baseFoil * s.foil * s.opacity;
        u.uGlintStrength.value = num((card.spec.glint || {}).strength, 0.55) * s.opacity;
      });

      if (card.shadow) {
        var height = card.group.position.y - card.h * 0.5 * s.scale - floorY;
        var k = clamp(1 - Math.abs(height) / (card.h * 2.5), 0, 1);
        if (height < 0) k *= clamp(1 + height / (card.h * 0.4), 0, 1);
        var yaw = (s.ry + L.ry) * DEG;
        var footprint = Math.abs(Math.cos(yaw)) * card.w + Math.abs(Math.sin(yaw)) * card.depth * 4;
        card.shadow.position.set(card.group.position.x, floorY, card.group.position.z);
        card.shadow.scale.set(Math.max(0.2, footprint * 1.15) * s.scale, card.h * 0.35 * s.scale, 1);
        card.shadow.material.opacity = num(sceneSpec.shadowOpacity, 0.55) * k * s.opacity;
      }
    });

    renderer.render(scene, camera);
  }

  /* ------------------------------------------------------------------ *
   * Build the timeline synchronously (registered right away), then load
   * fonts and images, paint faces and compile shaders inside buildReady.
   * ------------------------------------------------------------------ */

  // Pose proxies exist before the meshes so tweens can be laid out now.
  var specCards = (SPEC.cards || []).slice(0, 12);
  var proxies = specCards.map(function () { return {}; });
  var D = DURATION;
  specCards.forEach(function (c, i) {
    var m = c.motion || {};
    var pre = presetMoves(m.preset || (m.moves ? 'still' : 'showcase'), D);
    var from = {};
    var k;
    for (k in pre.from) from[k] = pre.from[k];
    for (k in m.from || {}) from[k] = m.from[k];
    var moves = pre.moves.concat(m.moves || []);
    addMotion(tl, proxies[i], POSE_DEFAULTS, from, moves, num(m.delay, 0));
  });
  var camSpec = SPEC.camera || {};
  addMotion(tl, cam, CAM_DEFAULTS, camSpec.from, camSpec.moves, 0);

  // Pin the timeline's length to the video's duration.
  tl.set({}, {}, D);
  tl.eventCallback('onUpdate', draw);

  window.__timelines = window.__timelines || {};
  window.__timelines[COMP_ID] = tl;

  function loadImage(src) {
    return new Promise(function (resolve) {
      var img = new Image();
      img.onload = function () {
        (img.decode ? img.decode() : Promise.resolve()).catch(function () {}).then(function () {
          images[src] = img; resolve();
        });
      };
      img.onerror = function () { console.error('[three-card] image failed to load: ' + src); resolve(); };
      img.src = src;
    });
  }

  function loadAssets(spec) {
    return Promise.all([
      Promise.all(collectFonts(spec).map(function (f) {
        return document.fonts.load(f).catch(function () { console.warn('[three-card] font not loaded: ' + f); });
      })),
      Promise.all(collectImages(spec).map(loadImage))
    ]);
  }

  var build = loadAssets(SPEC).then(function () {
    specCards.forEach(function (c, i) {
      var card = buildCard(c, i);
      card.state = proxies[i];
      var L = c.layout || {};
      card.layout = {
        x: num(L.x, 0), y: num(L.y, 0), z: num(L.z, 0),
        rx: num(L.rx, 0), ry: num(L.ry, 0), rz: num(L.rz, 0), scale: num(L.scale, 1)
      };
      if (sceneSpec.shadow !== false) addShadow(card);
      cards.push(card);
    });
    frameCamera();
    renderer.compile(scene, camera);
    ready = true;
    draw();
    // read one pixel back so the GPU finishes the first (slowest) frame here
    var gl = renderer.getContext();
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    draw();
  }).catch(function (e) {
    console.error('[three-card] build failed', e);
  });

  window.__hf = window.__hf || {};
  window.__hf.buildReady = window.__hf.buildReady || {};
  window.__hf.buildReady.card = build;

  // Belt and braces: also draw on the HyperFrames seek event, after the
  // timeline itself has been seeked (state is read from the proxies).
  window.addEventListener('hf-seek', function () { draw(); });
})();
