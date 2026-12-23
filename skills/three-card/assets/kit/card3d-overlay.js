/* card3d-overlay.js: three-card's overlay mode.
 *
 * Draws cards over whatever is below them in a film (footage, a scene), on a
 * transparent canvas, so a layer can sit in front of or behind a cutout.
 * The painter, finishes, environment, foil/glint shader, geometry and motion
 * come from card3d.js (window.ThreeCardKit); this file only adds:
 *   - placement in pixels of the frame, with an in and out time per card;
 *   - steps: layers that land on the face at a given second, wipe on or count up;
 *   - print colours without tone mapping, and glass you can see through;
 *   - a DOM pane under each card, with the same 3D transform, that frosts the
 *     film behind the glass and casts a soft shadow.
 *
 * Same determinism rules as card3d.js: everything is a function of timeline time.
 * Load order: three.min.js -> cards.js -> card3d.js -> card3d-overlay.js.
 */
(function () {
  'use strict';
  var kit = window.ThreeCardKit;
  if (!kit) throw new Error('[three-card] load card3d.js before card3d-overlay.js');
  if (kit.mountOverlay) return;            // a second layer of the same film

  var THREE = kit.THREE, num = kit.num, DEG = Math.PI / 180;
  var U = 100;                             // pixels per world unit
  var FACE_PX = 1.6;                       // texture pixels per card pixel
  var POSE = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, glint: -0.6, foil: 1, opacity: 0 };

  // The default motion: spins in, settles tilted toward the middle of the
  // frame, drifts, turns away. side is -1 for a card right of centre.
  function flyIn(c, side) {
    var a = c.in, b = c.out, tilt = num(c.motion.tilt, 20), hold = b - a - 1.13;
    var m = [
      { at: a, dur: 0.22, ease: 'power1.out', to: { opacity: 1 } },
      { at: a, dur: 0.85, ease: 'expo.out', to: { ry: side * tilt, rx: -4, x: 0, z: 0 } },
      { at: a + 0.7, dur: 0.9, ease: 'power2.inOut', to: { glint: 1.6 } }
    ];
    if (hold > 0) m.push({ at: a + 0.85, dur: hold, ease: 'sine.inOut', to: { ry: side * tilt * 0.65, rx: 0, y: -12 } });
    if (!c.motion.stay) m.push({ at: b - 0.28, dur: 0.27, ease: 'power2.in', to: { ry: side * 66, z: -260, opacity: 0 } });
    return { from: { ry: side * 118, rx: -10, x: -side * 260, z: -520 }, moves: m };
  }

  function withText(l, value) {
    var o = {}; for (var k in l) o[k] = l[k];
    o.text = value; return o;
  }
  // Text layers with `var` print the film's variable instead of their own text.
  function applyVars(layers, vars) {
    return (layers || []).map(function (l) { return l.type === 'text' && l.var && vars[l.var] !== undefined ? withText(l, vars[l.var]) : l; });
  }

  // Mount one layer of cards. Returns its paused timeline, to be registered by the composition.
  kit.mountOverlay = function (id, opts) {
    var spec = (window.CARD_OVERLAYS || {})[id];
    if (!spec) throw new Error('[three-card] no overlay spec named ' + id);
    var VW = spec.video.width, VH = spec.video.height, sc = spec.scene, vars = opts.vars || {};
    var faceLight = num(sc.faceLight, 0.85), lens = num(sc.lens, 1500);
    var tl = gsap.timeline({ paused: true });

    var renderer = new THREE.WebGLRenderer({ canvas: opts.canvas, antialias: true, alpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1);
    renderer.setSize(VW, VH, false);
    renderer.setClearColor(0x000000, 0);
    renderer.outputEncoding = THREE.sRGBEncoding;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.physicallyCorrectLights = true;
    renderer.autoClear = false;            // each card gets its own depth pass, in list order

    var scene = new THREE.Scene();
    scene.environment = kit.buildEnvironment(renderer, sc.env);
    var key = new THREE.DirectionalLight(0xffffff, num(sc.keyLight, 2.2)); key.position.set(-5, 6, 7); scene.add(key);
    var rim = new THREE.DirectionalLight(0xdcebff, num(sc.rimLight, 1.4)); rim.position.set(9, 2, 4); scene.add(rim);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8090a0, num(sc.ambient, 0.35)));
    var camera = new THREE.PerspectiveCamera(2 * Math.atan(VH / 2 / lens) / DEG, VW / VH, 0.5, 500);
    camera.position.z = lens / U;
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    var baseProj = camera.projectionMatrix.clone();

    // Timeline first, so it is complete before any mesh exists.
    var cards = spec.cards.map(function (c) {
      var off = (c.x + c.w / 2) / VW - 0.5;                    // left or right of the middle
      var state = {}, pre = c.motion.preset === 'still' ? { from: {}, moves: [] } : flyIn(c, off < 0 ? 1 : -1);
      var from = pre.from, k;
      for (k in c.motion.from || {}) from[k] = c.motion.from[k];
      kit.addMotion(tl, state, POSE, from, pre.moves.concat(c.motion.moves || []), 0);

      var steps = (c.steps || []).map(function (s) {
        var p = { p: s.at === undefined ? 1 : 0 }, n = null;   // no `at`: printed, arrives with the card
        if (s.at !== undefined && !s.count) {
          tl.fromTo(p, { p: 0 }, { p: 1, duration: num(s.dur, 0.45), ease: s.ease || (s.wipe ? 'power2.inOut' : 'power3.out'), immediateRender: false }, s.at);
        }
        if (s.count) {
          p.p = 1; n = { v: s.count.from };
          tl.fromTo(n, { v: s.count.from }, { v: s.count.to, duration: num(s.dur, 1), ease: s.ease || 'power2.out', immediateRender: false }, num(s.at, c.in));
        }
        return { spec: s, state: p, count: n };
      });

      var pane = document.createElement('div'), css = pane.style, f = c.frost;
      css.cssText = 'position:absolute;left:0;top:0;transform-origin:0 0;visibility:hidden';
      css.width = c.w + 'px'; css.height = c.h + 'px'; css.borderRadius = c.radius + 'px';
      if (f) css.backdropFilter = 'blur(' + f.blur + 'px) brightness(' + f.brightness + ') saturate(' + f.saturate + ')';
      // the shadow falls toward the nearest side of the frame
      if (c.shadow) css.boxShadow = (Math.abs(off) < 0.08 ? 0 : off < 0 ? -48 : 48) + 'px 38px 64px rgba(0,0,0,' + c.shadow + ')';
      opts.panes.appendChild(pane);
      return { c: c, state: state, steps: steps, pane: pane, lit: [], shine: [] };
    });
    tl.set({}, {}, spec.video.duration);

    function texture(canvas) {
      var t = new THREE.CanvasTexture(canvas);
      t.encoding = THREE.sRGBEncoding; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
      return t;
    }

    function build(card) {
      var c = card.c, w = c.w / U, h = c.h / U, d = c.thickness / U, bevel = Math.min(0.03, d * 0.3);
      var iw = w - bevel * 2, ih = h - bevel * 2, TW = Math.round(c.w * FACE_PX), TH = Math.round(c.h * FACE_PX);
      var shape = kit.roundedShape(iw, ih, Math.max(0.001, c.radius / U - bevel));
      var pivot = card.pivot = new THREE.Group();

      // Only the rim is drawn: with the caps left out, the faces stay see-through.
      var edge = c.edge || {}, col = new THREE.Color(edge.color || '#e8e8e8');
      var rimMat = kit.physical(edge.finish || 'gloss', { color: col, emissive: col, emissiveIntensity: 0.15, transparent: true });
      var geo = new THREE.ExtrudeGeometry(shape, { depth: d - bevel * 2, bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel, bevelSegments: 4, curveSegments: 16 });
      geo.translate(0, 0, -(d - bevel * 2) / 2);
      pivot.add(new THREE.Mesh(geo, [new THREE.MeshBasicMaterial({ visible: false }), rimMat]));
      card.lit.push(rimMat);

      var faceGeo = kit.faceGeometry(shape, iw, ih);
      ['front', 'back'].forEach(function (side) {
        var f = c[side] || { background: c.front.background }, g = new THREE.Group(), face = {};
        for (var k in f) face[k] = f[k];
        face.layers = applyVars(f.layers, vars);
        var painted = kit.paintFace(face, TW, TH), tex = texture(painted.color);
        // faceLight is the share of the print that ignores the lights. At 1 the face is
        // unlit: the exact print colour, with no reflections except the glint.
        var self = num(f.selfLight, faceLight);
        var mat = self >= 1
          ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false })
          : kit.physical(f.finish || c.finish, {
            map: tex, color: new THREE.Color().setScalar(1 - self), emissive: new THREE.Color(0xffffff), emissiveMap: tex, emissiveIntensity: self,
            transparent: true, depthWrite: false
          });
        mat.userData.base = num(f.opacity, 1);
        var om = kit.makeOverlayMaterial(painted.mask ? new THREE.CanvasTexture(painted.mask) : null, c);
        // Add light without touching the canvas alpha, or the glint would turn the glass solid.
        om.blending = THREE.CustomBlending;
        om.blendSrc = om.blendDst = om.blendDstAlpha = THREE.OneFactor;
        om.blendSrcAlpha = THREE.ZeroFactor;
        var faceMesh = new THREE.Mesh(faceGeo, mat), shine = new THREE.Mesh(faceGeo, om);
        faceMesh.renderOrder = 1; shine.renderOrder = 2; shine.position.z = 0.002;
        g.add(faceMesh); g.add(shine);
        g.position.z = side === 'front' ? d / 2 : -d / 2;
        if (side === 'back') g.rotation.y = Math.PI;
        pivot.add(g);
        card[side] = g;
        card.lit.push(mat);
        card.shine.push({ m: om, foil: num(f.foilStrength, num(c.foilStrength, 0.9)) });
      });

      card.steps.forEach(function (s, i) {
        var layers = applyVars(s.spec.layers, vars);
        s.paint = function () {
          var ls = s.count ? layers.map(function (l) {
            return l.type === 'text' ? withText(l, String(l.text).replace('{n}', Math.round(s.count.v).toLocaleString('en-US'))) : l;
          }) : layers;
          return kit.paintFace({ background: 'rgba(0,0,0,0)', layers: ls }, TW, TH).color;
        };
        var full = s.paint(), b = [0, 0, TW, TH];
        if (!s.count) {                    // keep only the inked part: less memory, and a wipe starts at the ink
          b = inkBox(full);
          var cut = document.createElement('canvas'); cut.width = b[2]; cut.height = b[3];
          cut.getContext('2d').drawImage(full, -b[0], -b[1]); full = cut;
        }
        s.tex = texture(full);
        var k = 1 / FACE_PX / U, pg = new THREE.PlaneGeometry(b[2] * k, b[3] * k);
        pg.translate(b[2] * k / 2, 0, 0);  // anchored left, for wipes
        s.mesh = new THREE.Mesh(pg, new THREE.MeshBasicMaterial({ map: s.tex, transparent: true, depthWrite: false }));
        s.mesh.position.set(b[0] * k - w / 2, h / 2 - (b[1] + b[3] / 2) * k, 0);
        s.mesh.renderOrder = 3 + i;
        card[s.spec.side || 'front'].add(s.mesh);
      });
      pivot.visible = false;
      scene.add(pivot);
    }

    function inkBox(cv) {
      var W = cv.width, H = cv.height, d = cv.getContext('2d').getImageData(0, 0, W, H).data, x0 = W, x1 = 0, y0 = H, y1 = 0;
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3]) {
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      if (x1 < x0) return [0, 0, 1, 1];
      x0 = Math.max(0, x0 - 2); y0 = Math.max(0, y0 - 2);
      return [x0, y0, Math.min(W, x1 + 3) - x0, Math.min(H, y1 + 3) - y0];
    }

    var toScreen = new THREE.Matrix4().set(VW / 2, 0, 0, VW / 2, 0, -VH / 2, 0, VH / 2, 0, 0, 1, 0, 0, 0, 0, 1);
    var M = new THREE.Matrix4(), fromPane = new THREE.Matrix4();
    var ready = false, drawn = null;

    function draw() {
      var now = tl.time();
      if (!ready || now === drawn) return;
      drawn = now;
      renderer.clear();
      cards.forEach(function (k) {
        var c = k.c, s = k.state, on = now >= c.in && now < c.out && s.opacity > 0.001;
        k.pane.style.visibility = on ? 'inherit' : 'hidden';
        if (!on) return;
        // Each card has its own vanishing point at its centre (a lens shift), so
        // the same tilt looks the same anywhere in the frame.
        camera.projectionMatrix.copy(baseProj);
        camera.projectionMatrix.elements[8] = 1 - (c.x + c.w / 2) / VW * 2;
        camera.projectionMatrix.elements[9] = (c.y + c.h / 2) / VH * 2 - 1;
        camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
        k.pivot.position.set(s.x / U, -s.y / U, s.z / U);
        k.pivot.rotation.set(s.rx * DEG, s.ry * DEG, s.rz * DEG, 'YXZ');
        k.pivot.visible = true;
        k.pivot.updateMatrixWorld(true);
        k.lit.forEach(function (m) { m.opacity = num(m.userData.base, 1) * s.opacity; });
        k.shine.forEach(function (o) {
          var u = o.m.uniforms;
          u.uGlint.value = s.glint;
          u.uGlintStrength.value = num((c.glint || {}).strength, 0.32) * s.opacity;
          u.uFoil.value = o.foil * s.foil * s.opacity;
        });
        k.steps.forEach(function (st) {
          var p = st.state.p, m = st.mesh, lift = num(st.spec.lift, 14);
          m.visible = p > 0.001;
          if (st.spec.wipe) {
            m.scale.x = st.tex.repeat.x = Math.max(0.001, p);
            m.position.z = lift / U; m.material.opacity = s.opacity;
          } else {                         // lands on the glass from in front of it
            m.position.z = (lift + (1 - p) * 110) / U;
            m.material.opacity = Math.min(1, p * 1.4) * s.opacity;
          }
          var shown = st.count && Math.round(st.count.v);
          if (st.count && st.shown !== shown) { st.shown = shown; st.tex.image = st.paint(); st.tex.needsUpdate = true; }
        });
        renderer.clearDepth();
        renderer.render(scene, camera);
        k.pivot.visible = false;

        // The pane gets the same matrix: its pixels -> card -> clip -> screen pixels.
        fromPane.set(1 / U, 0, 0, -c.w / 2 / U, 0, -1 / U, 0, c.h / 2 / U, 0, 0, 1, 0, 0, 0, 0, 1);
        M.copy(toScreen).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse).multiply(k.pivot.matrixWorld).multiply(fromPane);
        var e = M.elements, w = e[15] || 1;
        e[2] = e[6] = e[8] = e[9] = e[11] = e[14] = 0; e[10] = w;
        k.pane.style.transform = 'matrix3d(' + Array.prototype.map.call(e, function (v) { return (v / w).toFixed(9); }).join(',') + ')';
        k.pane.style.opacity = s.opacity;
      });
    }

    // collect fonts and images from faces and steps alike
    var flat = { cards: [] };
    spec.cards.forEach(function (c) {
      flat.cards.push({ front: c.front, back: c.back });
      (c.steps || []).forEach(function (s) { flat.cards.push({ front: s }); });
    });
    var build_ = kit.loadAssets(flat).then(function () {
      cards.forEach(build);
      renderer.compile(scene, camera);
      ready = true;
      draw();
    });
    window.__hf = window.__hf || {};
    window.__hf.buildReady = window.__hf.buildReady || {};
    window.__hf.buildReady['card-' + id] = build_;

    tl.eventCallback('onUpdate', draw);
    window.addEventListener('hf-seek', draw);
    return tl;
  };
})();
