/* NG7 // OPERATION — complete commander character (Phase 1 foundation).
 *
 * Integrated articulated 3D body (~1.82 m), Vyron-inspired design
 * (reference/vyron-reference.jpg): navy uniform, tan plate carrier +
 * mag pouches + red patch, tan gloves, black knee pads/boots, helmet
 * with quad-NVG mount + red visor, exo leg braces. Original procedural
 * modeling — no copied assets, no placeholder geometry.
 *
 * Local space: +Z forward, +X character-left, origin at the feet.
 * Legs are posed by foot-plant gait (gait.js) + two-bone IK; arms by
 * two-bone IK to the weapon grips; weapon in low-ready carry.
 * Head/helmet live on layer 2: hidden from the first-person camera,
 * visible in inspection view. No dynamic shadows (Nabil's rule).
 */
(function (global) {
  'use strict';
  var G = global.NG7OP_GAIT;


  /* Merge static meshes under a root by material into one mesh per
     material (draw-call cut for mobile; gameplay untouched). Meshes
     flagged userData.noMerge (or under a flagged ancestor) are kept.
     Transforms are baked relative to `root`. Returns meshes removed. */
  function mergeStatic(root) {
    root.updateMatrixWorld(true);
    var inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    var byMat = new Map(), list = [];
    root.traverse(function (o) {
      if (o === root || !o.isMesh) return;
      for (var a = o; a && a !== root; a = a.parent)
        if (a.userData && a.userData.noMerge) return;
      list.push(o);
    });
    list.forEach(function (m) {
      var key = m.material.uuid + ':' + m.layers.mask;
      if (!byMat.has(key)) byMat.set(key, { mat: m.material, layer: m.layers.mask, items: [] });
      byMat.get(key).items.push(m);
    });
    var removed = 0;
    byMat.forEach(function (grp) {
      if (grp.items.length < 2) return;
      var pos = [], nor = [], uv = [], idx = [], base = 0;
      grp.items.forEach(function (m) {
        var g = m.geometry;
        var local = new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld);
        var nm = new THREE.Matrix3().getNormalMatrix(local);
        var pa = g.attributes.position, na = g.attributes.normal, ua = g.attributes.uv;
        var v = new THREE.Vector3(), n = new THREE.Vector3();
        for (var i = 0; i < pa.count; i++) {
          v.fromBufferAttribute(pa, i).applyMatrix4(local);
          pos.push(v.x, v.y, v.z);
          if (na) { n.fromBufferAttribute(na, i).applyMatrix3(nm).normalize(); nor.push(n.x, n.y, n.z); }
          else nor.push(0, 1, 0);
          if (ua) uv.push(ua.getX(i), ua.getY(i)); else uv.push(0, 0);
        }
        if (g.index) { for (var j = 0; j < g.index.count; j++) idx.push(base + g.index.getX(j)); }
        else { for (var k = 0; k < pa.count; k++) idx.push(base + k); }
        base += pa.count;
        if (m.parent) m.parent.remove(m);
        removed++;
      });
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      geo.computeBoundingSphere();
      var merged = new THREE.Mesh(geo, grp.mat);
      merged.layers.mask = grp.layer;
      merged.matrixAutoUpdate = false;
      root.add(merged);
    });
    return removed;
  }

  function buildCharacter() {
    /* ---------- procedural fabric textures ---------- */
    function makeTex(base, flecks, molle) {
      var c = document.createElement('canvas'); c.width = c.height = 256;
      var ctx = c.getContext('2d');
      ctx.fillStyle = base; ctx.fillRect(0, 0, 256, 256);
      for (var i = 0; i < 1600; i++) {
        ctx.fillStyle = flecks[(Math.random() * flecks.length) | 0];
        ctx.globalAlpha = 0.10 + Math.random() * 0.22;
        ctx.fillRect(Math.random() * 256, Math.random() * 256,
          2 + Math.random() * 12, 2 + Math.random() * 8);
      }
      ctx.globalAlpha = 1;
      if (molle) {
        for (var r = 0; r < 6; r++) {
          ctx.fillStyle = 'rgba(60,46,26,.55)'; ctx.fillRect(0, 14 + r * 42, 256, 7);
          ctx.fillStyle = 'rgba(255,240,210,.16)'; ctx.fillRect(0, 21 + r * 42, 256, 3);
          for (var k = 0; k < 8; k++) {
            ctx.fillStyle = 'rgba(50,38,20,.55)';
            ctx.fillRect(10 + k * 32, 12 + r * 42, 5, 12);
          }
        }
      }
      var t = new THREE.CanvasTexture(c);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      /* canvas colours are sRGB; without this the renderer treats them
         as linear and the navy uniform washes out to light denim */
      if (THREE.sRGBEncoding) t.encoding = THREE.sRGBEncoding;
      return t;
    }
    var navyTex = makeTex('#17263e', ['#111d31', '#1f3049', '#0d1626', '#263a56']);
    var tanTex = makeTex('#8a6f45', ['#7a603a', '#998052', '#685233'], true);
    navyTex.repeat.set(2.5, 2.5); tanTex.repeat.set(1.6, 1.6);
    function std(opts) {
      var m = new THREE.MeshStandardMaterial(opts);
      /* hex colours are authored as sRGB; convert so they render as
         authored under the sRGB output pipeline (dark navy stays navy) */
      if (opts.color != null && m.color.convertSRGBToLinear) m.color.convertSRGBToLinear();
      if (opts.emissive != null && m.emissive.convertSRGBToLinear) m.emissive.convertSRGBToLinear();
      return m;
    }
    var M = {
      navy: std({ color: 0xc7d2e2, map: navyTex, bumpMap: navyTex, bumpScale: 0.012, roughness: 0.94 }),
      navyDark: std({ color: 0x1b2a42, roughness: 0.95 }),
      tan: std({ color: 0xe2d4ba, map: tanTex, bumpMap: tanTex, bumpScale: 0.015, roughness: 0.92 }),
      tanDark: std({ color: 0x6b5433, roughness: 0.95 }),
      glove: std({ color: 0xb08d5e, roughness: 0.9 }),
      boot: std({ color: 0x191c21, roughness: 0.62 }),
      sole: std({ color: 0x2a2f36, roughness: 1 }),
      pad: std({ color: 0x1d242f, roughness: 0.8 }),
      red: std({ color: 0xc02727, roughness: 0.75 }),
      exo: std({ color: 0x5f6a75, roughness: 0.38, metalness: 0.7 }),
      helmet: std({ color: 0x4f4838, roughness: 0.85 }),
      helmetDark: std({ color: 0x33302a, roughness: 0.9 }),
      mask: std({ color: 0x2c333d, roughness: 0.92 }),
      visor: std({ color: 0xa81a1a, roughness: 0.18, metalness: 0.35,
                   emissive: 0x3d0606, emissiveIntensity: 0.7 }),
      /* v8 weapon materials (researched HK416/K416): matte black
         anodised metal vs polymer furniture vs tan accents matching
         the Vyron carrier; edge-wear steel only on thin highlights */
      gun: std({ color: 0x363d47, roughness: 0.38, metalness: 0.78 }),
      gunDark: std({ color: 0x22262d, roughness: 0.48, metalness: 0.68 }),
      gunPoly: std({ color: 0x191c20, roughness: 0.86, metalness: 0.05 }),
      gunTan: std({ color: 0x6e5836, roughness: 0.88, metalness: 0.02 }),
      gunEdge: std({ color: 0x8b96a3, roughness: 0.32, metalness: 0.85 }),
      gunGlass: std({ color: 0x1c5a78, roughness: 0.05, metalness: 0.9,
                      emissive: 0x0e3a56, emissiveIntensity: 1.1 })
    };

    /* ---------- geometry helpers ---------- */
    var root = new THREE.Group();
    var ballGeo = new THREE.SphereGeometry(0.5, 20, 14);
    var segGeo = new THREE.CylinderGeometry(0.40, 0.5, 1, 16);
    function ball(parent, sx, sy, sz, mat, x, y, z) {
      var m = new THREE.Mesh(ballGeo, mat);
      m.scale.set(sx, sy, sz); m.position.set(x, y, z);
      parent.add(m); return m;
    }
    function box(parent, w, h, d, mat, x, y, z) {
      var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); parent.add(m); return m;
    }
    /* rounded box: box core + scaled sphere shell look via two parts */
    function rbox(parent, w, h, d, mat, x, y, z) {
      var g = new THREE.Group(); g.position.set(x, y, z); parent.add(g);
      box(g, w * 0.92, h * 0.92, d * 0.92, mat, 0, 0, 0);
      ball(g, w, h, d, mat, 0, 0, 0);
      return g;
    }
    function seg(parent, width, depth, mat) {
      var m = new THREE.Mesh(segGeo, mat);
      m.userData.w = width; m.userData.d = depth;
      parent.add(m); return m;
    }
    var _d = new THREE.Vector3(), _x = new THREE.Vector3(),
        _z = new THREE.Vector3(), _m = new THREE.Matrix4();
    function setSeg(mesh, a, b) {
      _d.subVectors(b, a);
      var len = Math.max(_d.length(), 0.001); _d.normalize();
      _x.crossVectors(_d, _z.set(0, 0, 1));
      if (_x.lengthSq() < 0.001) _x.set(1, 0, 0); else _x.normalize();
      _z.crossVectors(_x, _d).normalize();
      _m.makeBasis(_x, _d, _z);
      mesh.quaternion.setFromRotationMatrix(_m);
      mesh.position.addVectors(a, b).multiplyScalar(0.5);
      mesh.scale.set(mesh.userData.w, len, mesh.userData.d);
    }
    function V(x, y, z) { return new THREE.Vector3(x, y, z); }

    /* ================= PELVIS / BELT ================= */
    var pelvisG = new THREE.Group(); root.add(pelvisG);
    ball(pelvisG, 0.40, 0.26, 0.27, M.navy, 0, 0.99, 0);            // pelvis
    var belt = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.215, 0.075, 20), M.pad);
    belt.scale.set(1, 1, 0.72); belt.position.set(0, 1.10, 0); pelvisG.add(belt);
    box(pelvisG, 0.075, 0.05, 0.03, M.exo, 0, 1.10, 0.155);       // buckle
    box(pelvisG, 0.10, 0.13, 0.06, M.tanDark, 0.17, 1.06, 0.10);  // belt pouch L
    box(pelvisG, 0.10, 0.13, 0.06, M.tanDark, -0.17, 1.06, 0.10); // belt pouch R
    box(pelvisG, 0.16, 0.18, 0.07, M.tanDark, 0, 1.05, -0.16);    // rear pouch

    /* ================= TORSO ================= */
    var torsoG = new THREE.Group(); torsoG.position.set(0, 1.02, 0); root.add(torsoG);
    /* jacket trunk: tapered elliptical cylinder + chest/waist masses */
    var trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.21, 0.175, 0.52, 20), M.navy);
    trunk.scale.set(1.12, 1, 0.66); trunk.position.set(0, 0.27, 0); torsoG.add(trunk);
    ball(torsoG, 0.50, 0.35, 0.26, M.navy, 0, 0.44, -0.01);           // chest/shoulders mass
    ball(torsoG, 0.38, 0.26, 0.27, M.navy, 0, 0.10, 0);           // waist
    /* plate carrier front + back */
    var carrierF = rbox(torsoG, 0.40, 0.40, 0.085, M.tan, 0, 0.29, 0.125);
    carrierF.rotation.x = 0.04;
    rbox(torsoG, 0.40, 0.44, 0.09, M.tan, 0, 0.30, -0.145);
    box(torsoG, 0.11, 0.05, 0.02, M.red, 0, 0.445, 0.175);         // red patch
    /* magazine pouches x3 + flaps + pull tabs */
    [-0.125, 0, 0.125].forEach(function (px) {
      rbox(torsoG, 0.115, 0.20, 0.075, M.tanDark, px, 0.20, 0.185);
      box(torsoG, 0.115, 0.055, 0.082, M.tan, px, 0.29, 0.185);
      box(torsoG, 0.03, 0.09, 0.02, M.tanDark, px, 0.175, 0.23);
      box(torsoG, 0.07, 0.03, 0.05, M.gunDark, px, 0.315, 0.18); // mag top
    });
    /* side pouches, radio, antenna, straps */
    [-1, 1].forEach(function (sd) {
      rbox(torsoG, 0.09, 0.22, 0.16, M.tanDark, sd * 0.235, 0.24, 0.02);
      var strap = box(torsoG, 0.095, 0.30, 0.035, M.tan, sd * 0.14, 0.52, 0.10);
      strap.rotation.x = 0.5; strap.rotation.z = sd * -0.10;
      ball(torsoG, 0.17, 0.15, 0.17, M.navy, sd * 0.245, 0.475, 0); // deltoid
      box(torsoG, 0.03, 0.09, 0.11, M.navyDark, sd * 0.315, 0.44, 0); // shoulder pocket
    });
    box(torsoG, 0.07, 0.13, 0.045, M.gunDark, 0.16, 0.42, 0.185);  // radio
    var ant = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.008, 0.34, 6), M.gunDark);
    ant.position.set(0.185, 0.62, 0.17); ant.rotation.z = -0.12; torsoG.add(ant);
    /* backpack */
    rbox(torsoG, 0.34, 0.46, 0.17, M.navyDark, 0, 0.32, -0.27);
    rbox(torsoG, 0.26, 0.20, 0.06, M.tanDark, 0, 0.18, -0.37);
    box(torsoG, 0.30, 0.05, 0.05, M.tan, 0, 0.52, -0.35);
    /* neck gaiter */
    var gaiter = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.115, 0.14, 14), M.tanDark);
    gaiter.position.set(0, 0.545, 0.01); torsoG.add(gaiter);

    /* ================= HEAD (layer 2: hidden in FP) ================= */
    var headG = new THREE.Group(); headG.position.set(0, 0.58, 0.01); torsoG.add(headG);
    ball(headG, 0.20, 0.26, 0.22, M.mask, 0, 0.10, 0);            // masked head
    ball(headG, 0.17, 0.16, 0.10, M.mask, 0, 0.02, 0.075);        // jaw/mask front
    /* helmet shell + brim + rails */
    var shell = ball(headG, 0.29, 0.26, 0.31, M.helmet, 0, 0.17, -0.01);
    shell.scale.y = 0.24;
    var brim = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.165, 0.035, 20), M.helmetDark);
    brim.scale.set(1, 1, 1.08); brim.position.set(0, 0.145, 0); headG.add(brim);
    [-1, 1].forEach(function (sd) {
      box(headG, 0.035, 0.05, 0.20, M.helmetDark, sd * 0.135, 0.16, 0);   // side rail
      ball(headG, 0.07, 0.11, 0.11, M.pad, sd * 0.125, 0.06, 0);          // headset cup
      box(headG, 0.02, 0.10, 0.03, M.pad, sd * 0.10, -0.02, 0.05);        // chin strap
    });
    box(headG, 0.10, 0.06, 0.06, M.helmetDark, 0, 0.10, -0.15);   // rear counterweight
    /* red goggle band wrapping the eyes (shaped, not a blob):
       curved shell segment + frame rails + side straps */
    var visor = new THREE.Mesh(
      new THREE.CylinderGeometry(0.118, 0.122, 0.072, 20, 1, true, -0.95, 1.9),
      std({ color: 0xb01c1c, roughness: 0.14, metalness: 0.35, side: THREE.DoubleSide,
            emissive: 0x7a1212, emissiveIntensity: 1.0 }));
    visor.position.set(0, 0.118, 0.012); /* theta segment centred on +Z (front) */
    visor.scale.set(1, 1, 1.12); headG.add(visor);
    var visorTop = box(headG, 0.20, 0.022, 0.035, M.pad, 0, 0.158, 0.105);
    visorTop.rotation.x = 0.18;
    var visorBot = box(headG, 0.185, 0.018, 0.03, M.pad, 0, 0.078, 0.112);
    visorBot.rotation.x = 0.18;
    [-1, 1].forEach(function (sd) {
      var strap2 = box(headG, 0.03, 0.045, 0.16, M.pad, sd * 0.115, 0.12, 0.0);
      strap2.rotation.y = sd * 0.25;
    });
    /* quad NVG mount flipped up (Vyron signature): bracket + 4 tubes */
    box(headG, 0.07, 0.08, 0.05, M.helmetDark, 0, 0.195, 0.13);   // mount shoe
    box(headG, 0.19, 0.028, 0.04, M.helmetDark, 0, 0.245, 0.115); // bridge bar
    [-0.070, -0.024, 0.024, 0.070].forEach(function (tx) {
      var pivot = box(headG, 0.03, 0.045, 0.04, M.helmetDark, tx, 0.255, 0.11);
      pivot.rotation.x = 0.5;
      /* tube flipped UP: short, angled forward, dark housing */
      var tube = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.023, 0.068, 12), M.helmetDark);
      tube.position.set(tx, 0.295, 0.125 - Math.abs(tx) * 0.22);
      tube.rotation.x = 0.62; tube.rotation.z = tx * 1.1;
      headG.add(tube);
      var bell2 = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.020, 0.022, 12), M.helmet);
      bell2.position.set(tx * 1.05, 0.322, 0.145 - Math.abs(tx) * 0.22);
      bell2.rotation.x = 0.62; bell2.rotation.z = tx * 1.1;
      headG.add(bell2);
      var lens = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 0.008, 12),
        std({ color: 0x7a1a14, roughness: 0.1, metalness: 0.5,
              emissive: 0x380a06, emissiveIntensity: 0.9 }));
      lens.position.set(tx * 1.05, 0.330, 0.152 - Math.abs(tx) * 0.22);
      lens.rotation.x = 0.62; lens.rotation.z = tx * 1.1;
      headG.add(lens);
    });
    headG.traverse(function (o) { o.layers.set(2); });

    /* ================= ARMS + GLOVED HANDS ================= */
    var UPPER = 0.33, FORE = 0.31;
    function makeArm(side) { // side: -1 right, +1 left (local +X = left)
      var upper = seg(root, 0.17, 0.165, M.navy);
      var fore = seg(root, 0.148, 0.142, M.navy);
      var elbowPad = ball(root, 0.145, 0.145, 0.145, M.pad, 0, 0, 0);
      var cuff = ball(root, 0.115, 0.09, 0.115, M.navyDark, 0, 0, 0);
      var hand = new THREE.Group(); root.add(hand);
      ball(hand, 0.085, 0.10, 0.095, M.glove, 0, 0, 0);           // palm
      /* curled fingers around the grip + thumb */
      for (var f = 0; f < 3; f++) {
        var fin = box(hand, 0.028, 0.075, 0.03, M.glove, -0.028 + f * 0.028, -0.045, 0.035);
        fin.rotation.x = 0.9;
      }
      var thumb = box(hand, 0.03, 0.07, 0.03, M.glove, side * -0.05, -0.02, 0.03);
      thumb.rotation.z = side * 0.7; thumb.rotation.x = 0.5;
      box(hand, 0.09, 0.035, 0.10, M.pad, 0, 0.045, -0.01);       // knuckle guard
      return { side: side, upper: upper, fore: fore, elbowPad: elbowPad,
               cuff: cuff, hand: hand,
               shoulder: V(side * 0.245, 1.47, 0.01),
               elbow: V(), wrist: V() };
    }
    var armR = makeArm(-1), armL = makeArm(1);

    /* ================= WEAPON (assault rifle prop, +Z = muzzle) ==== */
    var weapon = new THREE.Group(); root.add(weapon);
    (function buildRifle() {
      /* v8 K416 (Delta Force HK416) — researched proportions/details:
         HK416 = AR layout + short-stroke piston, tall flattop upper,
         continuous STANAG top rail, free-float quad-rail handguard,
         14.5" barrel, flared magwell, ambidextrous controls, wide
         crane stock, ~74mm wide / 240mm tall (no mag/optic).
         Modded per Nabil: LPVO, extended curved mag, suppressor,
         angled foregrip, laser/light, sling. Procedural only.
         ANCHORS UNCHANGED: optic centre (0,0.165,0.03), muzzle line
         y=0.012 to z=0.85, grips GRIP_R/GRIP_L — convergence/poses
         from v5-v7 stay exact. +Z = muzzle, -X = weapon right. */
      function cylZ(r1, r2, len, mat, x, y, z, segN) {
        var m = new THREE.Mesh(new THREE.CylinderGeometry(r1, r2, len, segN || 14), mat);
        m.rotation.x = Math.PI / 2; m.position.set(x, y, z); weapon.add(m); return m;
      }
      function cylX(r, len, mat, x, y, z) {
        var m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 12), mat);
        m.rotation.z = Math.PI / 2; m.position.set(x, y, z); weapon.add(m); return m;
      }
      function abox(w, h, d, mat, x, y, z, rx, ry, rz) {
        var m = box(weapon, w, h, d, mat, x, y, z);
        m.rotation.set(rx || 0, ry || 0, rz || 0); return m;
      }

      /* ---- receiver: tall HK upper + lower, bevelled edges ---- */
      box(weapon, 0.056, 0.082, 0.34, M.gun, 0, 0.022, 0.005);        // upper receiver
      box(weapon, 0.048, 0.062, 0.29, M.gunDark, 0, -0.040, 0.020);   // lower receiver
      [-1, 1].forEach(function (sd) {                                  // bevel strips + wear edge
        abox(0.014, 0.030, 0.33, M.gun, sd * 0.028, 0.058, 0.005, 0, 0, sd * 0.7);
        box(weapon, 0.003, 0.006, 0.30, M.gunEdge, sd * 0.034, 0.066, 0.005);
        box(weapon, 0.004, 0.020, 0.10, M.gunDark, sd * 0.029, -0.010, -0.06); // receiver panel line
      });
      box(weapon, 0.052, 0.030, 0.05, M.gun, 0, 0.030, -0.175);       // rear receiver extension
      /* ejection port (right, -X): inset + cover + shell deflector */
      box(weapon, 0.006, 0.034, 0.085, M.gunPoly, -0.030, 0.028, 0.055);
      box(weapon, 0.004, 0.026, 0.070, M.gunDark, -0.033, 0.028, 0.050);
      abox(0.018, 0.030, 0.035, M.gun, -0.034, 0.030, -0.005, 0, 0.5, 0); // deflector wedge
      ball(weapon, 0.030, 0.030, 0.045, M.gunDark, -0.036, -0.002, -0.095); // forward assist
      /* ambidextrous controls (HK416 signature): selector, mag
         release, bolt catch both sides; takedown pins */
      [-1, 1].forEach(function (sd) {
        cylX(0.011, 0.014, M.gunDark, sd * 0.030, -0.032, -0.028);    // selector drum
        abox(0.010, 0.014, 0.052, M.gunEdge, sd * 0.038, -0.026, -0.048, -0.5, 0, 0); // selector lever
        box(weapon, 0.012, 0.030, 0.026, M.gunDark, sd * 0.030, -0.048, 0.062);       // mag release
        box(weapon, 0.010, 0.038, 0.018, M.gunDark, sd * 0.029, -0.018, 0.028);       // bolt catch
        cylX(0.008, 0.062, M.gunEdge, 0, -0.018, 0.135);              // front takedown pin
        cylX(0.008, 0.062, M.gunEdge, 0, -0.012, -0.125);             // rear takedown pin
        box(weapon, 0.003, 0.016, 0.075, M.gunEdge, sd * 0.030, 0.012, -0.055);       // markings
      });
      /* flared magwell (HK416) */
      abox(0.052, 0.075, 0.085, M.gun, 0, -0.088, 0.108, 0.10, 0, 0);
      abox(0.060, 0.028, 0.098, M.gunDark, 0, -0.122, 0.118, 0.10, 0, 0); // flare lip
      /* trigger guard: open frame, not a slab + curved trigger */
      box(weapon, 0.016, 0.012, 0.115, M.gunDark, 0, -0.108, 0.028);
      abox(0.016, 0.045, 0.014, M.gunDark, 0, -0.088, 0.082, 0.25, 0, 0);
      abox(0.010, 0.042, 0.012, M.gunPoly, 0, -0.082, 0.018, 0.45, 0, 0); // trigger blade

      /* ---- continuous top rail: base + cross slots ---- */
      box(weapon, 0.040, 0.020, 0.70, M.gunDark, 0, 0.072, 0.155);
      for (var r = 0; r < 14; r++)
        box(weapon, 0.048, 0.014, 0.024, M.gun, 0, 0.089, -0.165 + r * 0.050);
      box(weapon, 0.003, 0.004, 0.68, M.gunEdge, -0.024, 0.094, 0.155); // rail wear line

      /* ---- free-float quad-rail handguard: octagonal core,
              M-LOK slots, segmented tan rail covers ---- */
      var hg = cylZ(0.040, 0.042, 0.30, M.gun, 0, 0.008, 0.335, 8);
      hg.rotation.z = Math.PI / 8; /* flat faces up/sides */
      box(weapon, 0.058, 0.058, 0.045, M.gunDark, 0, 0.010, 0.192);   // barrel nut / gas block base
      box(weapon, 0.040, 0.055, 0.035, M.gun, 0, 0.038, 0.462);       // gas block top
      cylZ(0.016, 0.016, 0.030, M.gunEdge, 0, 0.052, 0.485, 12);      // gas regulator dial
      for (var s2 = 0; s2 < 5; s2++) {
        var hz = 0.232 + s2 * 0.053;
        box(weapon, 0.086, 0.022, 0.030, M.gunDark, 0, 0.008, hz);    // side rail lugs
        box(weapon, 0.022, 0.086, 0.030, M.gunDark, 0, 0.008, hz);    // top/bottom lugs
        [-1, 1].forEach(function (sd) {
          box(weapon, 0.006, 0.016, 0.034, M.gunPoly, sd * 0.042, 0.008, hz + 0.026); // M-LOK slot
          box(weapon, 0.010, 0.038, 0.040, M.gunTan, sd * 0.047, 0.008, hz);          // tan cover segment
        });
        box(weapon, 0.034, 0.006, 0.034, M.gunPoly, 0, -0.042, hz + 0.026);           // bottom slot
      }
      [-1, 1].forEach(function (sd) {                                  // QD sling sockets
        cylX(0.010, 0.010, M.gunEdge, sd * 0.046, -0.020, 0.215);
      });

      /* ---- barrel (stepped profile) + suppressor ---- */
      cylZ(0.0155, 0.0155, 0.07, M.gunDark, 0, 0.012, 0.505, 12);     // barrel step 1
      cylZ(0.0125, 0.0125, 0.09, M.gun, 0, 0.012, 0.575, 12);         // barrel step 2
      cylZ(0.020, 0.020, 0.035, M.gunDark, 0, 0.012, 0.632, 12);      // muzzle device under can
      cylZ(0.0265, 0.0285, 0.185, M.gunDark, 0, 0.012, 0.742, 18);    // suppressor body
      [0.665, 0.712, 0.800].forEach(function (sz) {
        cylZ(0.0295, 0.0295, 0.011, M.gun, 0, 0.012, sz, 18);         // weld rings
      });
      cylZ(0.018, 0.0265, 0.026, M.gun, 0, 0.012, 0.843, 18);         // front cap taper
      cylZ(0.0075, 0.0075, 0.006, M.gunPoly, 0, 0.012, 0.856, 10);    // muzzle hole
      box(weapon, 0.030, 0.005, 0.10, M.gunEdge, 0, 0.039, 0.75);     // suppressor wear flat

      /* ---- flip-up sights (folded) ---- */
      abox(0.034, 0.040, 0.022, M.gunDark, 0, 0.112, 0.445, -0.15, 0, 0);
      box(weapon, 0.008, 0.030, 0.008, M.gunEdge, 0, 0.128, 0.448);   // front post
      abox(0.034, 0.036, 0.022, M.gunDark, 0, 0.108, -0.150, 0.15, 0, 0);

      /* ---- LPVO scope: cantilever mount, slim tube, bells,
              knurled turrets, magnification ring, glass ---- */
      box(weapon, 0.046, 0.026, 0.175, M.gunDark, 0, 0.108, 0.028);   // mount base
      [-0.035, 0.095].forEach(function (rz) {
        var ringM = new THREE.Mesh(new THREE.TorusGeometry(0.031, 0.0085, 8, 20), M.gunDark);
        ringM.position.set(0, 0.165, rz); weapon.add(ringM);
        box(weapon, 0.034, 0.042, 0.028, M.gunDark, 0, 0.130, rz);    // ring leg
        cylX(0.007, 0.052, M.gunEdge, 0, 0.112, rz);                  // mount bolt
      });
      cylZ(0.027, 0.027, 0.235, M.gun, 0, 0.165, 0.028, 18);          // main tube
      cylZ(0.038, 0.028, 0.075, M.gun, 0, 0.165, 0.168, 18);          // objective bell
      cylZ(0.039, 0.039, 0.014, M.gunDark, 0, 0.165, 0.202, 18);      // objective rim
      cylZ(0.033, 0.033, 0.007, M.gunGlass, 0, 0.165, 0.210, 18);     // front glass
      cylZ(0.020, 0.020, 0.004, M.gunPoly, 0, 0.165, 0.214, 14);      // inner lens depth
      ball(weapon, 0.012, 0.012, 0.004, M.gunEdge, -0.014, 0.180, 0.215); // glass glint
      cylZ(0.031, 0.027, 0.055, M.gunDark, 0, 0.165, -0.112, 18);     // ocular bell
      cylZ(0.028, 0.028, 0.006, M.gunGlass, 0, 0.165, -0.141, 16);    // rear glass
      cylZ(0.033, 0.033, 0.038, M.gunPoly, 0, 0.165, -0.072, 18);     // magnification ring
      for (var mr = 0; mr < 8; mr++) {                                 // ring ribs
        var ma = mr / 8 * Math.PI * 2;
        box(weapon, 0.008, 0.008, 0.034, M.gunDark,
          Math.cos(ma) * 0.033, 0.165 + Math.sin(ma) * 0.033, -0.072);
      }
      abox(0.010, 0.030, 0.014, M.gunDark, 0, 0.205, -0.072, 0, 0, 0.3); // throw lever
      var turret = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.026, 0.038, 16), M.gunDark);
      turret.position.set(0, 0.207, 0.030); weapon.add(turret);       // elevation turret
      var turCap = new THREE.Mesh(new THREE.CylinderGeometry(0.020, 0.020, 0.010, 16), M.gun);
      turCap.position.set(0, 0.230, 0.030); weapon.add(turCap);
      cylX(0.022, 0.034, M.gunDark, -0.042, 0.165, 0.030);            // windage turret
      cylX(0.018, 0.010, M.gun, -0.062, 0.165, 0.030);
      cylX(0.020, 0.026, M.gunDark, 0.038, 0.165, 0.030);             // illumination dial

      /* ---- extended curved magazine: 3 segments, ribs, window ---- */
      abox(0.042, 0.150, 0.066, M.gunDark, 0, -0.195, 0.132, 0.14, 0, 0);
      abox(0.042, 0.145, 0.062, M.gunDark, 0, -0.315, 0.172, 0.34, 0, 0);
      abox(0.040, 0.090, 0.058, M.gunPoly, 0, -0.395, 0.215, 0.52, 0, 0);
      [[-0.165, 0.124, 0.10], [-0.225, 0.140, 0.18], [-0.290, 0.162, 0.28],
       [-0.350, 0.190, 0.40], [-0.405, 0.222, 0.52]].forEach(function (rb) {
        abox(0.047, 0.014, 0.070, M.gun, 0, rb[0], rb[1], rb[2], 0, 0); // mag ribs
      });
      [-1, 1].forEach(function (sd) {
        abox(0.004, 0.070, 0.030, M.gunGlass, sd * 0.022, -0.270, 0.158, 0.26, 0, 0); // round window
      });
      abox(0.052, 0.030, 0.082, M.gunTan, 0, -0.442, 0.240, 0.55, 0, 0); // extended baseplate

      /* ---- pistol grip: beavertail, grooves, base cap ---- */
      abox(0.044, 0.135, 0.056, M.gunTan, 0, -0.122, -0.052, 0.30, 0, 0);
      abox(0.042, 0.045, 0.070, M.gunTan, 0, -0.068, -0.075, 0.15, 0, 0); // beavertail
      [-0.095, -0.125, -0.155].forEach(function (gy, gi) {
        abox(0.048, 0.010, 0.050, M.gunPoly, 0, gy, -0.038 - gi * 0.012, 0.30, 0, 0); // grooves
      });
      abox(0.050, 0.018, 0.064, M.gunPoly, 0, -0.190, -0.072, 0.30, 0, 0); // grip cap

      /* ---- crane stock: buffer tube, castle nut, wide cheek
              body, storage caps, butt pad, lever ---- */
      cylZ(0.020, 0.020, 0.15, M.gunDark, 0, 0.026, -0.240, 12);      // buffer tube
      cylZ(0.027, 0.027, 0.022, M.gun, 0, 0.026, -0.185, 12);         // castle nut
      abox(0.054, 0.098, 0.205, M.gunTan, 0, -0.012, -0.362, -0.03, 0, 0); // stock body
      abox(0.060, 0.042, 0.175, M.gunTan, 0, 0.046, -0.352, -0.03, 0, 0);  // cheek weld (wide)
      abox(0.050, 0.070, 0.060, M.gunTan, 0, -0.055, -0.285, 0.35, 0, 0);  // stock toe slope
      [-1, 1].forEach(function (sd) {
        cylX(0.020, 0.008, M.gunPoly, sd * 0.030, -0.005, -0.415);    // storage caps
        box(weapon, 0.004, 0.012, 0.120, M.gunPoly, sd * 0.029, 0.018, -0.350); // stock slot
      });
      abox(0.056, 0.150, 0.030, M.gunPoly, 0, -0.032, -0.472, -0.03, 0, 0); // butt pad
      abox(0.058, 0.055, 0.020, M.gunPoly, 0, 0.028, -0.478, 0.25, 0, 0);   // pad top curve
      box(weapon, 0.038, 0.026, 0.075, M.gunDark, 0, -0.082, -0.330); // adjustment lever
      /* charging handle wings */
      box(weapon, 0.082, 0.020, 0.038, M.gunDark, 0, 0.052, -0.188);
      [-1, 1].forEach(function (sd) {
        abox(0.026, 0.016, 0.045, M.gunPoly, sd * 0.045, 0.050, -0.195, 0, sd * -0.3, 0);
      });

      /* ---- angled foregrip + hand stop (left hand anchor) ---- */
      box(weapon, 0.052, 0.028, 0.095, M.gunDark, 0, -0.048, 0.352);  // mount
      abox(0.042, 0.105, 0.058, M.gunTan, 0, -0.098, 0.362, -0.40, 0, 0);
      [-0.075, -0.105, -0.135].forEach(function (fy, fi) {
        abox(0.047, 0.009, 0.052, M.gunPoly, 0, fy, 0.352 + fi * 0.014, -0.40, 0, 0);
      });
      abox(0.046, 0.055, 0.020, M.gunDark, 0, -0.072, 0.428, 0.35, 0, 0); // hand stop

      /* ---- laser/light module (right rail) + pressure pad ---- */
      rbox(weapon, 0.044, 0.054, 0.115, M.gunDark, -0.064, 0.010, 0.398);
      cylZ(0.019, 0.021, 0.018, M.gun, -0.064, 0.022, 0.462, 14);     // lamp bezel
      cylZ(0.015, 0.015, 0.006, M.gunGlass, -0.064, 0.022, 0.472, 12); // lamp lens
      ball(weapon, 0.016, 0.016, 0.016, M.red, -0.064, -0.014, 0.458); // laser emitter
      cylX(0.013, 0.012, M.gunEdge, -0.090, 0.010, 0.365);            // adjustment dial
      box(weapon, 0.040, 0.012, 0.075, M.gunPoly, 0, 0.062, 0.300);   // pressure pad (top)
      var cablePts = [new THREE.Vector3(-0.055, 0.038, 0.360),
        new THREE.Vector3(-0.048, 0.058, 0.325),
        new THREE.Vector3(-0.020, 0.066, 0.305)];
      weapon.add(new THREE.Mesh(new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(cablePts), 10, 0.005, 6), M.gunPoly));

      /* ---- two-point sling: sagging strap stock -> handguard ---- */
      var slingPts = [];
      for (var sp = 0; sp <= 10; sp++) {
        var t = sp / 10;
        slingPts.push(new THREE.Vector3(
          0.048, -0.055 - Math.sin(t * Math.PI) * 0.145, -0.335 + t * 0.745));
      }
      weapon.add(new THREE.Mesh(new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(slingPts), 20, 0.010, 6), M.tanDark));
      box(weapon, 0.030, 0.045, 0.018, M.gunEdge, 0.048, -0.115, 0.040); // sling buckle
    })();
    var GRIP_R = V(0, -0.115, -0.045);   // pistol grip (right hand)
    var GRIP_L = V(0, -0.10, 0.36); // angled foregrip     // handguard (left hand)

    /* ================= LEGS + BOOTS ================= */
    function makeLeg(side) {
      var thigh = seg(root, 0.275, 0.245, M.navy);
      var shin = seg(root, 0.23, 0.205, M.navy);
      var hipBall = ball(root, 0.25, 0.24, 0.24, M.navy, 0, 0, 0);
      var kneeBall = ball(root, 0.205, 0.20, 0.20, M.navy, 0, 0, 0);
      var pocket = rbox(root, 0.065, 0.20, 0.175, M.navyDark, 0, 0, 0); // cargo pocket
      box(pocket, 0.07, 0.055, 0.18, M.navy, 0, 0.085, 0);              // pocket flap
      box(pocket, 0.07, 0.03, 0.05, M.pad, 0, 0.02, 0.07);              // flap tab
      /* shaped knee pad: shell + ridges + side wings (group, posed) */
      var pad = new THREE.Group(); root.add(pad);
      rbox(pad, 0.175, 0.215, 0.06, M.pad, 0, 0, 0);
      [-0.055, 0, 0.055].forEach(function (ry) {
        box(pad, 0.145, 0.028, 0.025, M.helmetDark, 0, ry, 0.035);
      });
      [-1, 1].forEach(function (sd) {
        var wing = box(pad, 0.04, 0.17, 0.09, M.pad, sd * 0.10, 0, -0.03);
        wing.rotation.y = sd * 0.5;
      });
      var padStrap = new THREE.Mesh(new THREE.CylinderGeometry(0.128, 0.122, 0.045, 14, 1, true), M.pad);
      padStrap.scale.set(1, 1, 0.92); root.add(padStrap);
      var padStrap2 = new THREE.Mesh(new THREE.CylinderGeometry(0.138, 0.132, 0.04, 14, 1, true), M.pad);
      padStrap2.scale.set(1, 1, 0.92); root.add(padStrap2);
      var braceT = seg(root, 0.030, 0.030, M.exo);                    // exo braces
      var braceS = seg(root, 0.027, 0.027, M.exo);
      var hinge = ball(root, 0.07, 0.07, 0.07, M.exo, 0, 0, 0);
      /* boot: shaft, foot, toe cap, sole, heel, laces */
      var boot = new THREE.Group(); root.add(boot);
      var shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.080, 0.092, 0.24, 14), M.boot);
      shaft.scale.set(1, 1, 1.12); shaft.position.set(0, 0.15, -0.025); boot.add(shaft);
      ball(boot, 0.17, 0.125, 0.27, M.boot, 0, 0.062, 0.05);
      ball(boot, 0.175, 0.105, 0.16, M.boot, 0, 0.052, 0.175);        // toe cap
      box(boot, 0.18, 0.04, 0.37, M.sole, 0, 0.02, 0.06);             // sole
      box(boot, 0.165, 0.07, 0.08, M.boot, 0, 0.035, -0.095);         // heel
      for (var li = 0; li < 4; li++) {
        var lace = box(boot, 0.10, 0.016, 0.03, M.pad, 0, 0.11 + li * 0.04, 0.09 - li * 0.03);
        lace.rotation.x = 0.7;
      }
      box(boot, 0.19, 0.045, 0.06, M.pad, 0, 0.235, -0.025);          // boot top strap
      return { side: side, thigh: thigh, shin: shin, hipBall: hipBall,
               kneeBall: kneeBall, pocket: pocket, pad: pad,
               padStrap: padStrap, padStrap2: padStrap2, braceT: braceT, braceS: braceS,
               hinge: hinge, boot: boot, hip: V(), knee: V(), ankle: V() };
    }
    var legL = makeLeg(1), legR = makeLeg(-1);
    /* thigh holster (right) + drop pouch (left), follow thigh approx */
    var holster = rbox(root, 0.07, 0.20, 0.11, M.pad, 0, 0, 0);
    var dropPouch = rbox(root, 0.08, 0.18, 0.14, M.tanDark, 0, 0, 0);

    /* contact shadow blob under the character (baked, no shadow map) */
    var blobC = document.createElement('canvas'); blobC.width = blobC.height = 128;
    var bctx = blobC.getContext('2d');
    var bg = bctx.createRadialGradient(64, 64, 6, 64, 64, 64);
    bg.addColorStop(0, 'rgba(3,5,7,.34)'); bg.addColorStop(0.7, 'rgba(3,5,7,.16)');
    bg.addColorStop(1, 'rgba(3,5,7,0)');
    bctx.fillStyle = bg; bctx.fillRect(0, 0, 128, 128);
    var blob = new THREE.Mesh(new THREE.PlaneGeometry(0.95, 0.95),
      new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(blobC),
        transparent: true, depthWrite: false }));
    blob.rotation.x = -Math.PI / 2;

    /* ---------- pose ---------- */
    var _v1 = V(), _v2 = V(), _v3 = V(), _v4 = V(), _q = new THREE.Quaternion(),
        _e = new THREE.Euler(), _mat = new THREE.Matrix4(), _one = V(1, 1, 1);
    var gripDistR = 0, gripDistL = 0;
    var lastWeapon = { x: 0, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0, sprintK: 0, fpK: 0 };
    var lastVel = { x: 0, z: 0 }, leanSide = 0;

    function poseArm(arm, gripLocal, bob, sway) {
      /* grip target in root-local space via weapon transform */
      _v1.copy(gripLocal).applyMatrix4(_mat);
      arm.wrist.copy(_v1);
      arm.shoulder.y = 1.47 + bob - (lastWeapon.shoulderDrop || 0);
      /* FP viewmodel cheat: shoulders come forward/inward with the
         weapon so arms reach the grips without stretching */
      arm.shoulder.x = arm.side * (0.245 - 0.055 * lastWeapon.fpK);
      arm.shoulder.z = 0.01 + sway * 0.4 + lastWeapon.fpK * 0.30;
      /* elbow pole: down, back, outward */
      _v2.set(arm.side * 0.7, -1, -0.55);
      G.solveKnee(arm.shoulder, arm.wrist, UPPER, FORE, _v2, arm.elbow);
      setSeg(arm.upper, arm.shoulder, arm.elbow);
      setSeg(arm.fore, arm.elbow, arm.wrist);
      arm.elbowPad.position.copy(arm.elbow);
      _v3.subVectors(arm.wrist, arm.elbow).normalize();
      arm.cuff.position.copy(arm.wrist).addScaledVector(_v3, -0.07);
      arm.hand.position.copy(arm.wrist);
      arm.hand.quaternion.copy(weapon.quaternion);
      return arm.hand.position.distanceTo(_v1);
    }

    function pose(s) {
      /* s: {pos{x,y,z}, facing, hipYaw, feet[2], bob, roll, lean,
             vel{x,z}, lookPitch, time} */
      var off = s.offsetBack || 0;
      var rootX = s.pos.x - Math.sin(s.facing) * off;
      var rootZ = s.pos.z - Math.cos(s.facing) * off;
      root.position.set(rootX, s.pos.y, rootZ);
      root.rotation.set(0, s.facing, 0);
      var bob = s.bob || 0;
      var crouchK = s.crouchK || 0;
      var bodyDrop = 0.42 * crouchK; /* pelvis/torso/hips lower, knees bend via IK */
      var hipRel = G.wrap(s.hipYaw - s.facing);
      pelvisG.position.y = bob - bodyDrop;
      pelvisG.position.z = Math.min(1, off / 0.30) * 0.02;
      pelvisG.rotation.y = hipRel * 0.85;
      pelvisG.rotation.z = (s.roll || 0) * 0.7;
      /* torso lean: forward with speed, side lean vs acceleration */
      var ax = (s.vel.x - lastVel.x), az = (s.vel.z - lastVel.z);
      lastVel.x = s.vel.x; lastVel.z = s.vel.z;
      var lat = ax * Math.cos(s.facing) - az * Math.sin(s.facing);
      leanSide += (G.clamp(-lat * 0.012, -0.10, 0.10) - leanSide) *
        (1 - Math.exp(-Math.max(s.dt || 0.016, 0.001) * 8)); // frame-rate independent
      torsoG.position.y = 1.02 + bob - bodyDrop;
      torsoG.position.z = Math.min(1, off / 0.30) * 0.02;
      var tScale = 1 - 0.10 * Math.min(1, off / 0.30);
      torsoG.scale.set(tScale, tScale, tScale);
      torsoG.rotation.set((s.lean || 0) + 0.05 + 0.20 * crouchK, -hipRel * 0.55, (s.roll || 0) + leanSide); // crouch: torso pitches forward
      headG.rotation.x = -((s.lean || 0) + 0.05) + G.clamp(-(s.lookPitch || 0), -0.5, 0.85) * 0.45;
      headG.position.y = 0.58 - bob * 0.35; // head stabilization

      /* FP WEAPON VIEWMODEL (v4, Nabil/Delta Force carry): in FP the
         arms+K416 anchor lower-right of the view and FOLLOW look
         pitch (raise camera -> weapon rises, muzzle tracks the
         crosshair), with sway lag from look turns. Idle/tactical
         walk = READY; jog = run-carry (lowered + canted, NOT
         fire-ready), blended by s.sprintK. Inspection keeps the
         third-person low-ready. Local +Z forward, -X = screen
         right; rotation.x positive = muzzle down, so pitch-up
         subtracts. */
      var sway = Math.sin(s.time * 1.7) * 0.004 + (s.roll || 0) * 0.35;
      var fpK = Math.min(1, off / 0.30); // 1 in first-person, 0 inspecting
      var sprintK = (s.sprintK || 0) * fpK;
      var pitch = s.lookPitch || 0;
      var swayYaw = (s.swayYaw || 0) * fpK, swayPitch = (s.swayPitch || 0) * fpK;
      var pull = (s.weaponPull || 0) * fpK; // wall clearance pull-back
      function lerp(a, b, t) { return a + (b - a) * t; }
      /* ready (FP) vs inspection vs run-carry anchors */
      /* FP anchor far enough ahead of the eye (root sits 0.30 back)
         and close enough to centre to stay inside the portrait
         frustum lower-right — receiver + optic + mag visible */
      /* v5 (Nabil: crosshair far above where the weapon points):
         ready anchor raised + levelled so the optic sits just right
         of the centre crosshair and the barrel line converges on it
         (standard FPS: crosshair = camera ray = aim point). */
      var wx = lerp(-0.145, -0.072, fpK);
      var wy = lerp(1.30, 1.515, fpK);
      var wz = lerp(0.19, 0.78, fpK);
      var wrx = lerp(0.27, -0.02, fpK) - pitch * lerp(0.30, 0.92, fpK);
      var wry = lerp(0.38, 0.07, fpK);
      var wrz = 0.04;
      wx = lerp(wx, -0.09, sprintK);
      wy = lerp(wy, 1.35, sprintK);
      wz = lerp(wz, 0.76, sprintK);
      wrx = lerp(wrx, 0.60 - pitch * 0.55, sprintK);
      wry = lerp(wry, 0.44, sprintK);
      wrz = lerp(wrz, 0.58, sprintK);
      var weaponDrop = crouchK * lerp(0.42, 0.53, fpK);
      weapon.position.set(
        wx + sway * (1 + sprintK) + swayYaw * 0.55,
        wy - weaponDrop + bob * 0.30 + /* match camera bob: weapon steady in view */ Math.sin(pitch) * 0.15 * fpK * (1 - sprintK * 0.55) +
          swayPitch * 0.5 - pull * 0.06,
        wz - pull * 0.20);
      var wScale = 1 - 0.16 * fpK;
      weapon.scale.set(wScale, wScale, wScale);
      _e.set(wrx + Math.sin(s.time * 2.3) * 0.006 + swayPitch * 1.6,
             wry + sway * 1.4 + swayYaw * 1.8, wrz, 'YXZ');
      lastWeapon = { x: weapon.position.x, y: weapon.position.y,
        z: weapon.position.z, rotX: _e.x, rotY: _e.y, rotZ: _e.z,
        sprintK: sprintK, fpK: fpK, crouchK: crouchK,
        shoulderDrop: weaponDrop };
      weapon.quaternion.setFromEuler(_e);
      _mat.compose(weapon.position, weapon.quaternion, _v4.set(wScale, wScale, wScale));
      gripDistR = poseArm(armR, GRIP_R, bob, sway);
      gripDistL = poseArm(armL, GRIP_L, bob, sway);

      /* legs from planted feet (world -> root local). FP viewmodel
         cheat: legs shifted forward so boots/knees/thighs compose in
         the lower frame above the carrier (gait/physics untouched). */
      var legFwd = fpK * 0.16;
      var cosF = Math.cos(-s.facing), sinF = Math.sin(-s.facing);
      [legR, legL].forEach(function (leg, i) {
        var foot = s.feet[i]; // gait feet[0]=side-1(right), [1]=side+1(left)
        var dx = foot.pos.x - rootX, dz = foot.pos.z - rootZ;
        var lx = dx * cosF + dz * sinF;
        var lz = -dx * sinF + dz * cosF;
        var ly = foot.pos.y - s.pos.y;
        leg.ankle.set(lx, ly + G.ANKLE_H, lz + legFwd);
        /* hip joint rotated by hip yaw relative to chest facing */
        var hx = leg.side * G.HIP_HALF, hz = 0;
        var ch = Math.cos(hipRel), sh = Math.sin(hipRel);
        leg.hip.set(hx * ch + hz * sh, 0.97 + bob - bodyDrop, -hx * sh + hz * ch + legFwd - 0.07 * crouchK);
        _v2.set(Math.sin(hipRel) + leg.side * (0.22 + 0.18 * crouchK), -0.15, Math.cos(hipRel) * (1 + 0.5 * crouchK)); // knee pole: crouch knees drive forward+out
        G.solveKnee(leg.hip, leg.ankle, G.THIGH, G.SHIN, _v2, leg.knee);
        leg.thigh.userData.w = 0.275 - 0.075 * fpK;
        leg.thigh.userData.d = 0.245 - 0.065 * fpK;
        leg.shin.userData.w = 0.23 - 0.065 * fpK;
        leg.shin.userData.d = 0.205 - 0.055 * fpK;
        setSeg(leg.thigh, leg.hip, leg.knee);
        setSeg(leg.shin, leg.knee, leg.ankle);
        leg.hipBall.position.copy(leg.hip);
        leg.kneeBall.position.copy(leg.knee);
        _v3.addVectors(leg.hip, leg.knee).multiplyScalar(0.5);
        leg.pocket.position.set(_v3.x + leg.side * 0.135, _v3.y, _v3.z);
        leg.pocket.rotation.y = hipRel;
        _v4.set(Math.sin(hipRel), 0, Math.cos(hipRel));
        leg.pad.position.copy(leg.knee).addScaledVector(_v4, 0.105);
        leg.pad.rotation.y = hipRel;
        leg.padStrap.position.copy(leg.knee).addScaledVector(_v4, -0.01);
        leg.padStrap.position.y -= 0.13;
        leg.padStrap.rotation.y = hipRel;
        leg.padStrap2.position.copy(leg.knee).addScaledVector(_v4, -0.01);
        leg.padStrap2.position.y += 0.13;
        leg.padStrap2.rotation.y = hipRel;
        /* exo braces along the outside of thigh/shin + knee hinge */
        _v1.set(leg.hip.x + leg.side * 0.13, leg.hip.y - 0.04, leg.hip.z);
        _v3.set(leg.knee.x + leg.side * 0.115, leg.knee.y, leg.knee.z);
        setSeg(leg.braceT, _v1, _v3);
        leg.hinge.position.copy(_v3);
        _v1.set(leg.ankle.x + leg.side * 0.105, leg.ankle.y + 0.05, leg.ankle.z);
        setSeg(leg.braceS, _v3, _v1);
        /* boot at the planted foot, heel-toe pitch from gait */
        leg.boot.position.set(lx, ly, lz + legFwd);
        leg.boot.rotation.set(foot.pitch || 0, G.wrap(foot.yaw - s.facing), 0);
        /* thigh gear follows the thigh midpoint */
        var gear = leg.side < 0 ? holster : dropPouch;
        _v3.addVectors(leg.hip, leg.knee).multiplyScalar(0.5);
        gear.position.set(_v3.x + leg.side * 0.16, _v3.y + 0.02, _v3.z + 0.01);
        gear.rotation.y = hipRel;
      });

      blob.position.set(s.pos.x, s.pos.y + 0.02, s.pos.z);
    }

    /* merge static subtrees by material (draw calls), then freeze */
    [torsoG, headG, pelvisG, weapon, armR.hand, armL.hand,
     legR.boot, legL.boot, legR.pocket, legL.pocket, legR.pad, legL.pad,
     holster, dropPouch].forEach(function (g) { mergeStatic(g); });
    [torsoG, headG, pelvisG, weapon].forEach(function (g) {
      g.traverse(function (o) {
        if (o !== g && o.isMesh) { o.matrixAutoUpdate = false; o.updateMatrix(); }
      });
    });
    var meshCount = 0, triCount = 0;
    root.traverse(function (o) {
      if (o.isMesh) {
        meshCount++;
        var g = o.geometry;
        triCount += (g.index ? g.index.count : g.attributes.position.count) / 3;
      }
    });

    return {
      group: root, blob: blob, weapon: weapon, head: headG, pose: pose,
      debug: function () {
        return {
          meshes: meshCount, triangles: Math.round(triCount),
          gripDistR: gripDistR, gripDistL: gripDistL,
          weaponPos: weapon.position.toArray(),
          weapon: lastWeapon
        };
      }
    };
  }

  var api = { buildCharacter: buildCharacter, mergeStatic: mergeStatic };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NG7OP_CHARACTER = api;
})(typeof window !== 'undefined' ? window : globalThis);
