/* NG7 // OPERATION — Phase 1 renderer + UI (Three.js WebGL).
   All gameplay state lives in logic.js (pure simulation). This file only
   renders it and forwards player orders. No joystick: the commander walks
   by himself to the destination the player selects. */
(function () {
  'use strict';
  var L = window.NG7OP_LOGIC;
  var $ = function (s) { return document.querySelector(s); };
  var SAVE_KEY = 'ng7-operation-save-v1';

  /* ---------------- Save / restore ------------------------------------ */
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null'); } catch (e) { saved = null; }
  var sim = L.createSim(saved && saved.sim ? saved.sim : null);
  var settings = { sound: !!(saved && saved.settings && saved.settings.sound),
    tutorialSeen: !!(saved && saved.settings && saved.settings.tutorialSeen),
    aimSens: Math.max(0.4, Math.min(2.5,
      (saved && saved.settings && +saved.settings.aimSens) || 1)),
    gyroOn: !!(saved && saved.settings && saved.settings.gyroOn),
    /* v7: separate horizontal/vertical gyro sensitivity; old single
       gyroSens migrates to both so his tuning is never lost */
    gyroSensYaw: Math.max(0.4, Math.min(2.5,
      (saved && saved.settings &&
        (+saved.settings.gyroSensYaw || +saved.settings.gyroSens)) || 1)),
    gyroSensPitch: Math.max(0.4, Math.min(2.5,
      (saved && saved.settings &&
        (+saved.settings.gyroSensPitch || +saved.settings.gyroSens)) || 1)),
    /* v8 gyro invert toggles: horizontal DEFAULT ON = flipped vs v7
       (his POCO verdict L/R reversed); vertical default OFF = v7
       up/down (normal). Absent in an old save -> these defaults, so
       his existing save is fixed out of the box; explicit saved
       booleans always win. */
    gyroInvertYaw: (saved && saved.settings &&
      typeof saved.settings.gyroInvertYaw === 'boolean')
      ? saved.settings.gyroInvertYaw : true,
    gyroInvertPitch: (saved && saved.settings &&
      typeof saved.settings.gyroInvertPitch === 'boolean')
      ? saved.settings.gyroInvertPitch : false,
    /* v7: «توسيع الرؤية» FOV setting, default 84 (v5 width) */
    fov: Math.max(70, Math.min(100,
      (saved && saved.settings && +saved.settings.fov) || 84)),
    layout: (saved && saved.settings && saved.settings.layout) || null,
    /* v11 PC mode: manual override auto/phone/pc (persisted), mouse
       sensitivity + invert-Y (PC only; phone rows stay hidden there) */
    inputMode: (saved && saved.settings &&
      ['auto', 'phone', 'pc'].indexOf(saved.settings.inputMode) >= 0)
      ? saved.settings.inputMode : 'auto',
    mouseSens: Math.max(0.2, Math.min(3,
      (saved && saved.settings && +saved.settings.mouseSens) || 1)),
    mouseInvertY: !!(saved && saved.settings && saved.settings.mouseInvertY),
    /* PC FOV separate from phone: 84 vertical is portrait-correct but
       fisheye-wide at 16:9; PC default 75 like PC FPS conventions */
    pcFov: Math.max(70, Math.min(100,
      (saved && saved.settings && +saved.settings.pcFov) || 75)) };
  /* v11: resolve mode ONCE at load; switching in settings reloads the
     page so phone and PC listeners/UI never coexist or mix. */
  var queryMode = null;
  try {
    var qs = new URLSearchParams(location.search);
    if (qs.get('pc') === '1') queryMode = 'pc';
    else if (qs.get('phone') === '1') queryMode = 'phone';
  } catch (e) {}
  function mq(q) { try { return window.matchMedia(q).matches; } catch (e) { return false; } }
  var inputMode = L.detectInputMode({ query: queryMode,
    saved: settings.inputMode === 'auto' ? null : settings.inputMode,
    fine: mq('(pointer:fine)'), hover: mq('(hover:hover)'),
    coarse: mq('(pointer:coarse)') });
  var pcMode = inputMode === 'pc';
  document.body.classList.add(pcMode ? 'pc-mode' : 'phone-mode');
  document.body.dataset.inputMode = inputMode;
  var started = false;
  /* Phase 1 Commander Foundation: real physics + foot-plant gait */
  var physics = window.NG7OP_PHYSICS.createPhysics(L, sim.pos);
  sim.attachPhysics(physics);
  var gait = window.NG7OP_GAIT.createGait(L.groundHeightAt);
  var footstepCount = 0;
  function save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ sim: sim.serialize(), settings: settings }));
    } catch (e) { /* storage full/blocked: game continues without save */ }
  }

  /* ---------------- Three.js scene ------------------------------------ */
  var canvas = $('#gl');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
  var QUALITY = [
    { pr: Math.min(window.devicePixelRatio || 1, 2), label: 'عالية' },
    { pr: 1.5, label: 'متوسطة' },
    { pr: 1.25, label: 'منخفضة' },
    { pr: 1, label: 'أداء أقصى' }
  ];
  var qualityStep = 0;
  /* NO dynamic shadow maps (Nabil: «لا تحط ظلال اذا كانو يثقلوه») —
     depth comes from baked texture shading + contact strips instead,
     protecting his measured 60 FPS on the POCO. */
  renderer.shadowMap.enabled = false;
  if ('outputEncoding' in renderer && THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;
  if (THREE.ACESFilmicToneMapping) {
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.18;
  }

  var scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x2a3448, 42, 175);
  var camera = new THREE.PerspectiveCamera(pcMode ? settings.pcFov : settings.fov, 9 / 16, 0.05, 400); /* FOV 70-100; phone 84 / PC 75 defaults */

  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    renderer.setPixelRatio(QUALITY[qualityStep].pr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  /* sky dome: dusk gradient */
  var sky = new THREE.Mesh(
    new THREE.SphereGeometry(320, 24, 14),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      vertexShader: 'varying vec3 vP; void main(){ vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: 'varying vec3 vP; void main(){ vec3 d=normalize(vP);' +
        'float t=clamp(d.y*1.5+0.10,0.0,1.0);' +
        'vec3 horizon=vec3(0.85,0.46,0.26); vec3 mid=vec3(0.20,0.28,0.44); vec3 top=vec3(0.03,0.06,0.14);' +
        'vec3 c=mix(horizon,mid,smoothstep(0.0,0.38,t)); c=mix(c,top,smoothstep(0.32,0.92,t));' +
        'float sunAmt=pow(max(dot(d,normalize(vec3(-0.82,0.20,-0.30))),0.0),18.0);' +
        'c+=vec3(1.0,0.55,0.28)*sunAmt*0.55;' +
        'float sunCore=pow(max(dot(d,normalize(vec3(-0.82,0.20,-0.30))),0.0),220.0);' +
        'c+=vec3(1.0,0.72,0.45)*sunCore*0.9;' +
        'gl_FragColor=vec4(c,1.0); }'
    }));
  scene.add(sky);

  scene.add(new THREE.HemisphereLight(0x8fb4d8, 0x2a2f26, 0.40));
  var sun = new THREE.DirectionalLight(0xffb37a, 1.02);
  sun.position.set(-70, 38, -25);
  scene.add(sun);
  var rim = new THREE.DirectionalLight(0x7fa8d8, 0.35);
  rim.position.set(60, 30, 70);
  scene.add(rim);
  scene.add(new THREE.AmbientLight(0x33455c, 0.16));

  /* procedural canvas textures */
  function makeTex(w, h, draw, repeat) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c);
    if (THREE.sRGBEncoding) t.encoding = THREE.sRGBEncoding; /* canvas = sRGB */
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
    t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    return t;
  }
  function noise(ctx, w, h, base, flecks, n) {
    ctx.fillStyle = base; ctx.fillRect(0, 0, w, h);
    for (var i = 0; i < n; i++) {
      ctx.fillStyle = flecks[(Math.random() * flecks.length) | 0];
      ctx.globalAlpha = 0.12 + Math.random() * 0.25;
      ctx.fillRect(Math.random() * w, Math.random() * h, 2 + Math.random() * 14, 2 + Math.random() * 10);
    }
    ctx.globalAlpha = 1;
  }
  var groundTex = makeTex(512, 512, function (ctx, w, h) {
    noise(ctx, w, h, '#41474f', ['#2e3338', '#454b51', '#2a2e33', '#4d5348', '#3d434a'], 2400);
    /* oil stains + wear patches */
    for (var s2 = 0; s2 < 26; s2++) {
      var gx = Math.random() * w, gy = Math.random() * h, gr = 18 + Math.random() * 60;
      var grad = ctx.createRadialGradient(gx, gy, 2, gx, gy, gr);
      grad.addColorStop(0, 'rgba(12,14,16,.34)'); grad.addColorStop(1, 'rgba(12,14,16,0)');
      ctx.fillStyle = grad; ctx.beginPath(); ctx.arc(gx, gy, gr, 0, Math.PI * 2); ctx.fill();
    }
    /* cracks */
    ctx.strokeStyle = 'rgba(10,12,14,.5)'; ctx.lineWidth = 1.4;
    for (var c2 = 0; c2 < 14; c2++) {
      var cx2 = Math.random() * w, cy2 = Math.random() * h;
      ctx.beginPath(); ctx.moveTo(cx2, cy2);
      for (var seg = 0; seg < 5; seg++) { cx2 += (Math.random() - 0.5) * 70; cy2 += (Math.random() - 0.5) * 70; ctx.lineTo(cx2, cy2); }
      ctx.stroke();
    }
    /* concrete slab seams + edge highlight */
    for (var i = 0; i <= 4; i++) {
      ctx.strokeStyle = 'rgba(0,0,0,.42)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(i * w / 4, 0); ctx.lineTo(i * w / 4, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * h / 4); ctx.lineTo(w, i * h / 4); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.06)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(i * w / 4 + 2, 0); ctx.lineTo(i * w / 4 + 2, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * h / 4 + 2); ctx.lineTo(w, i * h / 4 + 2); ctx.stroke();
    }
  }, [18, 24]);
  /* road asphalt: textured (a flat colour washed out to plain grey when
     looking down at your feet) */
  var roadTex = makeTex(256, 256, function (ctx, w, h) {
    noise(ctx, w, h, '#343a42', ['#262b31', '#31363d', '#1e2227', '#3a4046'], 1600);
    for (var s3 = 0; s3 < 16; s3++) {
      var rx = Math.random() * w, ry = Math.random() * h, rr = 14 + Math.random() * 44;
      var rg = ctx.createRadialGradient(rx, ry, 2, rx, ry, rr);
      rg.addColorStop(0, 'rgba(8,10,12,.4)'); rg.addColorStop(1, 'rgba(8,10,12,0)');
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(rx, ry, rr, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(6,8,10,.55)'; ctx.lineWidth = 1.6;
    for (var c4 = 0; c4 < 10; c4++) {
      var kx = Math.random() * w, ky = Math.random() * h;
      ctx.beginPath(); ctx.moveTo(kx, ky);
      for (var sg = 0; sg < 4; sg++) { kx += (Math.random() - 0.5) * 60; ky += (Math.random() - 0.5) * 60; ctx.lineTo(kx, ky); }
      ctx.stroke();
    }
    /* tyre-polish bands + slab seam across the road */
    ctx.fillStyle = 'rgba(255,255,255,.045)';
    ctx.fillRect(w * 0.18, 0, w * 0.16, h); ctx.fillRect(w * 0.66, 0, w * 0.16, h);
    ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fillRect(0, 0, w, 3);
    ctx.fillStyle = 'rgba(255,255,255,.07)'; ctx.fillRect(0, 3, w, 1);
  }, [2, 22]);
  var wallTex = makeTex(512, 256, function (ctx, w, h) {
    noise(ctx, w, h, '#92947f', ['#6e7064', '#8b8d80', '#62645a', '#95977f'], 1500);
    /* concrete block courses */
    ctx.strokeStyle = 'rgba(30,32,28,.4)'; ctx.lineWidth = 2;
    for (var r = 0; r <= 6; r++) { ctx.beginPath(); ctx.moveTo(0, r * h / 6); ctx.lineTo(w, r * h / 6); ctx.stroke(); }
    for (var r2 = 0; r2 < 6; r2++) for (var c3 = 0; c3 < 4; c3++) {
      var vx = (c3 + (r2 % 2) * 0.5) * w / 4;
      ctx.beginPath(); ctx.moveTo(vx, r2 * h / 6); ctx.lineTo(vx, (r2 + 1) * h / 6); ctx.stroke();
    }
    /* grime rising from the base + streaks from the top */
    var bg = ctx.createLinearGradient(0, h * 0.55, 0, h);
    bg.addColorStop(0, 'rgba(24,26,20,0)'); bg.addColorStop(1, 'rgba(24,26,20,.55)');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    for (var st = 0; st < 30; st++) {
      ctx.fillStyle = 'rgba(30,32,26,' + (0.08 + Math.random() * 0.16) + ')';
      ctx.fillRect(Math.random() * w, 0, 3 + Math.random() * 7, 40 + Math.random() * 120);
    }
    ctx.fillStyle = 'rgba(255,255,255,.10)'; ctx.fillRect(0, 0, w, 5);
  }, [10, 1]);
  var dirtTex = makeTex(256, 256, function (ctx, w, h) {
    noise(ctx, w, h, '#5f5847', ['#3d382e', '#574f3e', '#332f26'], 700);
  }, [40, 40]);
  function buildingTex(wall, litRatio) {
    return makeTex(384, 384, function (ctx, w, h) {
      noise(ctx, w, h, wall, ['rgba(0,0,0,.28)', 'rgba(255,255,255,.09)', 'rgba(60,55,40,.25)'], 900);
      /* floor bands */
      for (var r = 0; r < 3; r++) {
        ctx.fillStyle = 'rgba(0,0,0,.20)';
        ctx.fillRect(0, 18 + r * 118, w, 7);
        ctx.fillStyle = 'rgba(255,255,255,.07)';
        ctx.fillRect(0, 25 + r * 118, w, 2);
      }
      for (var r2 = 0; r2 < 3; r2++) for (var col = 0; col < 5; col++) {
        var x = 26 + col * 70, y = 40 + r2 * 118;
        var roll = Math.random();
        var lit = roll < litRatio;
        /* recessed frame */
        ctx.fillStyle = 'rgba(8,10,12,.65)'; ctx.fillRect(x - 4, y - 4, 46, 68);
        if (lit) {
          var wg = ctx.createLinearGradient(x, y, x, y + 60);
          wg.addColorStop(0, '#ffe6ae'); wg.addColorStop(1, '#e8a94e');
          ctx.fillStyle = wg;
        } else if (roll > 0.92) ctx.fillStyle = '#2c3e50';       // sky reflection
        else ctx.fillStyle = '#131c26';
        ctx.fillRect(x, y, 38, 60);
        ctx.strokeStyle = 'rgba(0,0,0,.75)'; ctx.lineWidth = 3;
        ctx.strokeRect(x, y, 38, 60);
        ctx.beginPath();
        ctx.moveTo(x + 19, y); ctx.lineTo(x + 19, y + 60);
        ctx.moveTo(x, y + 30); ctx.lineTo(x + 38, y + 30);
        ctx.stroke();
        if (lit && Math.random() < 0.5) { /* half-blind */
          ctx.fillStyle = 'rgba(90,70,40,.55)'; ctx.fillRect(x, y, 38, 26);
        }
        /* sill + drip stain */
        ctx.fillStyle = 'rgba(255,255,255,.13)'; ctx.fillRect(x - 3, y + 62, 44, 4);
        ctx.fillStyle = 'rgba(20,22,18,.28)'; ctx.fillRect(x + 6, y + 66, 8, 26);
      }
      /* base grime (baked AO) */
      var bg2 = ctx.createLinearGradient(0, h * 0.72, 0, h);
      bg2.addColorStop(0, 'rgba(16,18,14,0)'); bg2.addColorStop(1, 'rgba(16,18,14,.6)');
      ctx.fillStyle = bg2; ctx.fillRect(0, 0, w, h);
    });
  }
  var crateTex = makeTex(256, 256, function (ctx, w, h) {
    noise(ctx, w, h, '#716e54', ['#4c4a38', '#6a6850', '#716e52'], 500);
    for (var pl = 0; pl < 5; pl++) {
      ctx.fillStyle = pl % 2 ? 'rgba(255,255,255,.05)' : 'rgba(0,0,0,.09)';
      ctx.fillRect(0, pl * h / 5, w, h / 5);
      ctx.fillStyle = 'rgba(18,18,12,.65)'; ctx.fillRect(0, pl * h / 5, w, 3);
    }
    ctx.strokeStyle = 'rgba(40,38,26,.35)'; ctx.lineWidth = 1;
    for (var gr = 0; gr < 40; gr++) {
      var gy2 = Math.random() * h;
      ctx.beginPath(); ctx.moveTo(0, gy2); ctx.bezierCurveTo(w * 0.3, gy2 + 4, w * 0.7, gy2 - 4, w, gy2); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(20,20,14,.8)'; ctx.lineWidth = 8; ctx.strokeRect(4, 4, w - 8, h - 8);
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(w, h); ctx.moveTo(w, 0); ctx.lineTo(0, h); ctx.stroke();
  });
  var barrierTex = makeTex(128, 64, function (ctx, w, h) {
    noise(ctx, w, h, '#6a6e72', ['#585c60', '#7a7e82'], 140);
    ctx.fillStyle = '#c8a03a';
    for (var i = -1; i < 5; i++) {
      ctx.save(); ctx.translate(i * 36, 0); ctx.rotate(0.6); ctx.fillRect(0, -20, 16, h + 50); ctx.restore();
    }
  });
  var helipadTex = makeTex(512, 512, function (ctx, w, h) {
    noise(ctx, w, h, '#484f57', ['#1e2227', '#2e3339'], 500);
    ctx.strokeStyle = '#8d959d'; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(w / 2, h / 2, w * 0.42, 0, Math.PI * 2); ctx.stroke();
    ctx.strokeStyle = '#d8a93a'; ctx.lineWidth = 7;
    ctx.beginPath(); ctx.arc(w / 2, h / 2, w * 0.335, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgba(216,221,226,.85)';
    for (var tk = 0; tk < 12; tk++) {
      var ta = tk / 12 * Math.PI * 2;
      ctx.save(); ctx.translate(w / 2 + Math.cos(ta) * w * 0.462, h / 2 + Math.sin(ta) * h * 0.462);
      ctx.rotate(ta); ctx.fillRect(-4, -13, 8, 26); ctx.restore();
    }
    for (var sc = 0; sc < 22; sc++) { /* skid scuffs */
      ctx.strokeStyle = 'rgba(10,10,10,.28)'; ctx.lineWidth = 3 + Math.random() * 4;
      var sa = Math.random() * Math.PI * 2, sr = Math.random() * w * 0.3;
      ctx.beginPath(); ctx.arc(w / 2, h / 2, sr, sa, sa + 0.5 + Math.random()); ctx.stroke();
    }
    ctx.fillStyle = '#8d959d'; ctx.font = '900 190px system-ui,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('H', w / 2, h / 2 + 8);
  });

  var MAT = {
    roof: new THREE.MeshStandardMaterial({ color: 0x2e3438, roughness: 0.95 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1c242e, roughness: 0.9 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x5a646e, roughness: 0.55, metalness: 0.5 }),
    wall: new THREE.MeshStandardMaterial({ map: wallTex, bumpMap: wallTex, bumpScale: 0.025, roughness: 0.95 }),
    crate: new THREE.MeshStandardMaterial({ map: crateTex, bumpMap: crateTex, bumpScale: 0.025, roughness: 0.9 }),
    barrier: new THREE.MeshStandardMaterial({ map: barrierTex, bumpMap: barrierTex, bumpScale: 0.025, roughness: 0.9 }),
    lamp: new THREE.MeshStandardMaterial({ color: 0xffe2b0, emissive: 0xffc46a, emissiveIntensity: 2.2 })
  };
  function box(w, h, d, mat, x, y, z, parent) {
    var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    (parent || scene).add(m);
    return m;
  }

  /* ground */
  var outer = new THREE.Mesh(new THREE.PlaneGeometry(500, 500),
    new THREE.MeshStandardMaterial({ map: dirtTex, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.05;
  scene.add(outer);
  var inner = new THREE.Mesh(new THREE.PlaneGeometry(62, 82),
    new THREE.MeshStandardMaterial({ map: groundTex, bumpMap: groundTex, bumpScale: 0.025, roughness: 0.96 }));
  inner.rotation.x = -Math.PI / 2;
  scene.add(inner);
  /* main road strip + helipad */
  var road = new THREE.Mesh(new THREE.PlaneGeometry(7, 82),
    new THREE.MeshStandardMaterial({ map: roadTex, bumpMap: roadTex, bumpScale: 0.025, roughness: 0.94 }));
  road.rotation.x = -Math.PI / 2; road.position.y = 0.012;
  scene.add(road);
  var pad = new THREE.Mesh(new THREE.CircleGeometry(7.5, 40),
    new THREE.MeshStandardMaterial({ map: helipadTex, color: 0xb8c0c8, roughness: 0.95 }));
  pad.rotation.x = -Math.PI / 2; pad.position.set(0, 0.025, 32);
  scene.add(pad);
  /* painted road markings (flat, zero-cost) */
  (function markings() {
    var dashMat = new THREE.MeshBasicMaterial({ color: 0xb3a06e, transparent: true, opacity: 0.34 });
    var edgeMat = new THREE.MeshBasicMaterial({ color: 0x6d767e, transparent: true, opacity: 0.18 });
    for (var dz = -38; dz <= 38; dz += 6) {
      if (Math.abs(dz - 32) < 9) continue;
      var dash = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 1.7), dashMat);
      dash.rotation.x = -Math.PI / 2; dash.position.set(0, 0.03, dz);
      scene.add(dash);
    }
    [-3.3, 3.3].forEach(function (ex) {
      var edge = new THREE.Mesh(new THREE.PlaneGeometry(0.11, 80), edgeMat);
      edge.rotation.x = -Math.PI / 2; edge.position.set(ex, 0.03, 0);
      scene.add(edge);
    });
    /* crosswalk near the gate */
    var crossMat = new THREE.MeshBasicMaterial({ color: 0xb9c2c9, transparent: true, opacity: 0.3 });
    for (var cw = -2.4; cw <= 2.4; cw += 1.2) {
      var stripe = new THREE.Mesh(new THREE.PlaneGeometry(0.7, 2.2), crossMat);
      stripe.rotation.x = -Math.PI / 2; stripe.position.set(cw, 0.03, -33);
      scene.add(stripe);
    }
  })();
  /* baked contact shading: soft dark footprint under every obstacle */
  var contactTex = makeTex(128, 128, function (ctx, w, h) {
    var g = ctx.createRadialGradient(w / 2, h / 2, 8, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(4,6,8,.62)'); g.addColorStop(0.72, 'rgba(4,6,8,.38)');
    g.addColorStop(1, 'rgba(4,6,8,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  var contactMat = new THREE.MeshBasicMaterial({ map: contactTex, transparent: true, depthWrite: false });
  L.OBSTACLES.forEach(function (o) {
    var strip = new THREE.Mesh(new THREE.PlaneGeometry(o.w + 3.4, o.d + 3.4), contactMat);
    strip.rotation.x = -Math.PI / 2;
    strip.position.set(o.x + 0.7, 0.02, o.z + 0.7);
    scene.add(strip);
  });
  /* lamp glow sprite texture + light-pool texture (additive, cheap) */
  var glowTex = makeTex(128, 128, function (ctx, w, h) {
    var g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    g.addColorStop(0, 'rgba(255,226,176,.95)'); g.addColorStop(0.25, 'rgba(255,196,106,.45)');
    g.addColorStop(1, 'rgba(255,180,90,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  });
  function addGlow(x, y, z, scale, opacity) {
    var sp = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, transparent: true, opacity: opacity,
      blending: THREE.AdditiveBlending, depthWrite: false }));
    sp.position.set(x, y, z); sp.scale.set(scale, scale, 1);
    scene.add(sp);
    return sp;
  }
  var poolMat = new THREE.MeshBasicMaterial({ map: glowTex, transparent: true, opacity: 0.15,
    blending: THREE.AdditiveBlending, depthWrite: false });
  function addLightPool(x, z, radius, opacity) {
    var pool = new THREE.Mesh(new THREE.CircleGeometry(radius, 28), poolMat);
    pool.rotation.x = -Math.PI / 2; pool.position.set(x, 0.035, z);
    scene.add(pool);
  }

  /* perimeter walls with a north gate */
  (function walls() {
    var H = 3.4, T = 1;
    box(62, H, T, MAT.wall, 0, H / 2, 40.5);                    // south
    box(T, H, 82, MAT.wall, -30.5, H / 2, 0);                  // west
    box(T, H, 82, MAT.wall, 30.5, H / 2, 0);                   // east
    box(27.5, H, T, MAT.wall, -16.75, H / 2, -40.5);           // north-west of gate
    box(27.5, H, T, MAT.wall, 16.75, H / 2, -40.5);            // north-east of gate
    box(1.2, 4.6, 1.2, MAT.dark, -3.4, 2.3, -40.5);            // gate posts
    box(1.2, 4.6, 1.2, MAT.dark, 3.4, 2.3, -40.5);
    box(8, 0.5, 1.4, MAT.dark, 0, 4.8, -40.5);                 // gate lintel
    for (var i = 0; i < 9; i++)                                 // closed gate bars
      box(0.16, 3.6, 0.16, MAT.metal, -2.8 + i * 0.7, 1.8, -40.5);
    box(6.4, 0.18, 0.18, MAT.metal, 0, 3.2, -40.5);
    box(6.4, 0.18, 0.18, MAT.metal, 0, 0.7, -40.5);
  })();

  /* obstacles -> meshes (same footprints the collision system uses) */
  var buildingMats = {
    warehouse: new THREE.MeshStandardMaterial({ map: buildingTex('#7e8276', 0.25), roughness: 0.92 }),
    barracks: new THREE.MeshStandardMaterial({ map: buildingTex('#828c82', 0.55), roughness: 0.92 }),
    hq: new THREE.MeshStandardMaterial({ map: buildingTex('#708090', 0.65), roughness: 0.9 }),
    garage: new THREE.MeshStandardMaterial({ map: buildingTex('#767a6e', 0.15), roughness: 0.95 })
  };
  Object.keys(buildingMats).forEach(function (k) {
    buildingMats[k].bumpMap = buildingMats[k].map; buildingMats[k].bumpScale = 0.7;
  });
  L.OBSTACLES.forEach(function (o) {
    if (o.type === 'building') {
      var g = new THREE.Group(); scene.add(g);
      box(o.w, o.h, o.d, buildingMats[o.id] || MAT.wall, o.x, o.h / 2, o.z, g);
      box(o.w + 0.7, 0.45, o.d + 0.7, MAT.roof, o.x, o.h + 0.22, o.z, g);
      box(o.w + 0.2, 0.7, 0.35, MAT.roof, o.x, o.h + 0.55, o.z - o.d / 2, g);
      box(o.w + 0.2, 0.7, 0.35, MAT.roof, o.x, o.h + 0.55, o.z + o.d / 2, g);
      box(2.2, 1.1, 1.6, MAT.metal, o.x - o.w / 4, o.h + 0.9, o.z, g);   // roof AC
      box(1.6, 0.9, 1.4, MAT.metal, o.x + o.w / 4, o.h + 0.8, o.z + 1, g);
      var doorX = o.x + (o.x < 0 ? o.w / 2 + 0.06 : -o.w / 2 - 0.06);
      var door = box(0.12, 2.6, 1.6, MAT.dark, doorX, 1.3, o.z, g);
      var lampM = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), MAT.lamp);
      lampM.position.set(doorX + (o.x < 0 ? 0.25 : -0.25), 3, o.z);
      g.add(lampM);
      addGlow(doorX + (o.x < 0 ? 0.45 : -0.45), 3, o.z, 2.4, 0.5);
      addLightPool(doorX + (o.x < 0 ? 2.2 : -2.2), o.z, 3.6, 0.16);
    } else if (o.type === 'tower') {
      var tg = new THREE.Group(); scene.add(tg);
      [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]].forEach(function (c) {
        box(0.4, 8.4, 0.4, MAT.dark, o.x + c[0], 4.2, o.z + c[1], tg);
      });
      box(4.2, 0.4, 4.2, MAT.dark, o.x, 8.4, o.z, tg);
      var cabinMat = new THREE.MeshStandardMaterial({ map: buildingTex('#5c6c62', 0.8), roughness: 0.9 });
      box(3.8, 2.4, 3.8, cabinMat, o.x, 9.8, o.z, tg);
      var roofCone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.6, 4), MAT.roof);
      roofCone.position.set(o.x, 11.8, o.z); roofCone.rotation.y = Math.PI / 4;
      tg.add(roofCone);
      var tl = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), MAT.lamp);
      tl.position.set(o.x, 8.1, o.z); tg.add(tl);
    } else if (o.type === 'tanks') {
      for (var i = 0; i < 3; i++) {
        var tank = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 3.4, 18), MAT.metal);
        tank.position.set(o.x, 1.7, o.z - 3 + i * 3);
        scene.add(tank);
        var cap = new THREE.Mesh(new THREE.SphereGeometry(1.5, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), MAT.metal);
        cap.position.set(o.x, 3.4, o.z - 3 + i * 3);
        scene.add(cap);
      }
    } else if (o.type === 'crate') {
      box(o.w, o.h, o.d, MAT.crate, o.x, o.h / 2, o.z);
      box(o.w * 0.62, o.h * 0.7, o.d * 0.62, MAT.crate, o.x + 0.3, o.h + o.h * 0.35, o.z - 0.2);
    } else if (o.type === 'barrier') {
      box(o.w, o.h, o.d, MAT.barrier, o.x, o.h / 2, o.z);
    }
  });

  /* HQ antenna + blinking beacon */
  var beacon;
  (function () {
    var pole = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.1, 6, 6), MAT.metal);
    pole.position.set(20, 10, -25); scene.add(pole);
    beacon = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 8),
      new THREE.MeshStandardMaterial({ color: 0xff5544, emissive: 0xff2211, emissiveIntensity: 2 }));
    beacon.position.set(20, 13.1, -25); scene.add(beacon);
  })();

  /* light poles (3 real point lights, the rest emissive only) */
  [[-8, 26, 1], [8, 2, 1], [-8, -32, 1], [10, -18, 0], [-12, 8, 0], [14, 30, 0], [-24, -18, 0]]
    .forEach(function (p) {
      var pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, 5.6, 8), MAT.dark);
      pole.position.set(p[0], 2.8, p[1]); scene.add(pole);
      var lamp = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), MAT.lamp);
      lamp.position.set(p[0], 5.7, p[1]); scene.add(lamp);
      addGlow(p[0], 5.7, p[1], 3.8, 0.42);
      addLightPool(p[0], p[1], 5.5, 0.14);
      if (p[2]) {
        var pl = new THREE.PointLight(0xffc98a, 0.55, 26, 1.6);
        pl.position.set(p[0], 5.6, p[1]); scene.add(pl);
      }
    });

  /* distant mountains + early stars */
  (function () {
    var mMat = new THREE.MeshStandardMaterial({ color: 0x27334a, roughness: 1, flatShading: true });
    for (var i = 0; i < 14; i++) {
      var a = i / 14 * Math.PI * 2 + 0.3;
      var m = new THREE.Mesh(new THREE.ConeGeometry(38 + (i % 4) * 12, 26 + (i % 5) * 7, 5), mMat);
      m.position.set(Math.sin(a) * 210, 6, Math.cos(a) * 210);
      scene.add(m);
    }
    var starGeo = new THREE.BufferGeometry();
    var pts = [];
    for (var s = 0; s < 260; s++) {
      var th = Math.random() * Math.PI * 2, ph = Math.random() * 0.9 + 0.25;
      pts.push(Math.sin(th) * Math.cos(ph) * 300, Math.sin(ph) * 300, Math.cos(th) * Math.cos(ph) * 300);
    }
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    scene.add(new THREE.Points(starGeo,
      new THREE.PointsMaterial({ color: 0xcfe0f4, size: 1.6, sizeAttenuation: false, fog: false, transparent: true, opacity: 0.75 })));
  })();

  /* destination marker + path line + objective marker */
  var destMarker = new THREE.Group();
  var destRing = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.95, 36),
    new THREE.MeshBasicMaterial({ color: 0x7fd08a, side: THREE.DoubleSide, transparent: true, opacity: 0.95 }));
  destRing.rotation.x = -Math.PI / 2; destRing.position.y = 0.06;
  var destBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 2.1, 8),
    new THREE.MeshBasicMaterial({ color: 0x7fd08a, transparent: true, opacity: 0.4 }));
  destBeam.position.y = 1.05;
  destMarker.add(destRing); destMarker.add(destBeam);
  destMarker.visible = false;
  scene.add(destMarker);
  /* ground-tap preview marker (modest; confirm before any movement) */
  var previewMarker = new THREE.Group();
  var previewRing = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.78, 36),
    new THREE.MeshBasicMaterial({ color: 0xffd98a, side: THREE.DoubleSide, transparent: true, opacity: 0.95 }));
  previewRing.rotation.x = -Math.PI / 2; previewRing.position.y = 0.07;
  var previewBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.5, 8),
    new THREE.MeshBasicMaterial({ color: 0xffd98a, transparent: true, opacity: 0.45 }));
  previewBeam.position.y = 0.75;
  previewMarker.add(previewRing); previewMarker.add(previewBeam);
  previewMarker.visible = false;
  scene.add(previewMarker);

  var pathLine = null;
  function refreshPathLine() {
    if (pathLine) { scene.remove(pathLine); pathLine.geometry.dispose(); pathLine = null; }
    var rem = sim.remainingPath();
    if (!rem || rem.length < 2) { destMarker.visible = false; return; }
    var pts = rem.map(function (p) { return new THREE.Vector3(p.x, L.groundHeightAt(p.x, p.z) + 0.14, p.z); });
    var geo = new THREE.BufferGeometry().setFromPoints(pts);
    pathLine = new THREE.Line(geo, new THREE.LineDashedMaterial({
      color: 0x8fd8ff, dashSize: 0.9, gapSize: 0.55, transparent: true, opacity: 0.9
    }));
    pathLine.computeLineDistances();
    scene.add(pathLine);
    var d = rem[rem.length - 1];
    destMarker.position.set(d.x, L.groundHeightAt(d.x, d.z), d.z);
    destMarker.visible = true;
  }
  var objMarker = new THREE.Mesh(new THREE.OctahedronGeometry(0.55),
    new THREE.MeshStandardMaterial({ color: 0x5ea8e6, emissive: 0x2a6aa8, emissiveIntensity: 1.4 }));
  scene.add(objMarker);

  /* ---------------- Commander character (complete body) ---------- */
  var character = window.NG7OP_CHARACTER.buildCharacter();
  scene.add(character.group);
  scene.add(character.blob);
  var inspect = { on: false, angle: 0.6, dist: 3.4, height: 1.5 };
  var fpOffset = 0.30;
  camera.layers.enable(0); /* head/helmet on layer 2: hidden in FP */

  /* training terrain meshes matching L.groundHeightAt / physics */
  (function terrain() {
    var R = L.RAMP, cx = (R.minX + R.maxX) / 2, w = R.maxX - R.minX;
    var rampMat = new THREE.MeshStandardMaterial({ map: roadTex, bumpMap: roadTex,
      bumpScale: 0.025, roughness: 0.95 });
    var edgeMat = new THREE.MeshStandardMaterial({ color: 0x8a6f3a, roughness: 0.9 });
    box(w, R.height, R.platMaxZ - R.platMinZ, rampMat, cx, R.height / 2,
      (R.platMinZ + R.platMaxZ) / 2);
    var slopeLen = Math.hypot(R.run, R.height), ang = Math.atan2(R.height, R.run);
    var rn = box(w, 0.5, slopeLen, rampMat, cx, R.height / 2 - 0.25, (R.minZ + R.platMinZ) / 2);
    rn.rotation.x = -ang;
    var rs = box(w, 0.5, slopeLen, rampMat, cx, R.height / 2 - 0.25, (R.platMaxZ + R.maxZ) / 2);
    rs.rotation.x = ang;
    /* hazard edge stripes on platform */
    [-1.85, 1.85].forEach(function (ez) {
      box(w, 0.04, 0.3, edgeMat, cx, R.height + 0.02, ez);
    });
    /* uneven gravel patch: displaced plane sampled from groundHeightAt */
    var U = L.UNEVEN;
    var geo = new THREE.PlaneGeometry(U.maxX - U.minX, U.maxZ - U.minZ, 28, 21);
    var posAttr = geo.attributes.position;
    for (var i = 0; i < posAttr.count; i++) {
      var gx = (U.minX + U.maxX) / 2 + posAttr.getX(i);
      var gz = (U.minZ + U.maxZ) / 2 - posAttr.getY(i);
      posAttr.setZ(i, L.groundHeightAt(gx, gz) + 0.015);
    }
    geo.computeVertexNormals();
    var patch = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      map: dirtTex, bumpMap: dirtTex, bumpScale: 0.025, roughness: 1 }));
    patch.rotation.x = -Math.PI / 2;
    patch.position.set((U.minX + U.maxX) / 2, 0, (U.minZ + U.maxZ) / 2);
    scene.add(patch);
  })();

  /* compound props density (visual only, placed inside obstacle
     footprints / against walls so nothing fake-collidable blocks play) */
  (function props() {
    var barrelMat = new THREE.MeshStandardMaterial({ color: 0x4a5a48, roughness: 0.55, metalness: 0.5 });
    var barrelMat2 = new THREE.MeshStandardMaterial({ color: 0x6e5636, roughness: 0.6, metalness: 0.45 });
    [[-8.6, -16.5], [-8.6, -15.2], [10.2, 11.5], [10.2, 12.8], [-10.6, 19.5],
     [23.5, -15.5], [22.2, -15.5], [-20.5, -25.5]].forEach(function (bp, i) {
      var b = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.92, 14),
        i % 2 ? barrelMat2 : barrelMat);
      b.position.set(bp[0], 0.46, bp[1]); scene.add(b);
      var rim2 = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.022, 8, 20), MAT.metal);
      rim2.rotation.x = Math.PI / 2; rim2.position.set(bp[0], 0.72, bp[1]); scene.add(rim2);
    });
    /* pipes along warehouse + HQ walls */
    [[-8.2, -12, 0], [10.2, -23, 0]].forEach(function (pp) {
      [0.5, 0.85].forEach(function (py) {
        var pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 9, 10), MAT.metal);
        pipe.rotation.x = Math.PI / 2; pipe.position.set(pp[0], py, pp[1]); scene.add(pipe);
      });
    });
    /* puddle-ish reflective patches (cheap: dark glossy discs) */
    var pudMat = new THREE.MeshStandardMaterial({ color: 0x2c405a, roughness: 0.12,
      metalness: 0.85, transparent: true, opacity: 0.55 });
    [[2.6, 14, 1.6], [-3.4, -8, 1.3], [5.5, -26, 1.9], [-6.5, 30, 1.2]].forEach(function (pd) {
      var pud = new THREE.Mesh(new THREE.CircleGeometry(pd[2], 24), pudMat);
      pud.rotation.x = -Math.PI / 2; pud.position.set(pd[0], 0.035, pd[1]);
      pud.scale.set(1, 0.62, 1); scene.add(pud);
    });
    /* wall signs (emissive plates) */
    var signMat = new THREE.MeshStandardMaterial({ color: 0x24384c,
      emissive: 0x2a5a86, emissiveIntensity: 0.55, roughness: 0.6 });
    [[-8.35, 3.4, -12, Math.PI / 2], [10.35, 4.2, -23, -Math.PI / 2],
     [9.35, 3.2, 8, -Math.PI / 2]].forEach(function (sg) {
      var sign = box(0.08, 0.7, 2.2, signMat, sg[0], sg[1], sg[2]);
      sign.rotation.y = 0;
    });
  })();

  /* Merge static environment geometry by material (mobile draw-call
     budget). Dynamic/articulated roots are flagged noMerge. */
  character.group.userData.noMerge = true;
  character.blob.userData.noMerge = true;
  beacon.userData.noMerge = true;
  destMarker.userData.noMerge = true;
  previewMarker.userData.noMerge = true;
  objMarker.userData.noMerge = true;
  sky.userData.noMerge = true;
  window.NG7OP_CHARACTER.mergeStatic(scene);

  function setInspect(on, angle, dist, height) {
    if (pcMode && on && typeof pcExitLock === 'function') pcExitLock();
    inspect.on = !!on;
    if (angle != null) inspect.angle = angle;
    if (dist != null) inspect.dist = dist;
    if (height != null) inspect.height = height;
    if (inspect.on) camera.layers.enable(2); else camera.layers.disable(2);
  }
  /* v4 viewmodel state: sprint run-carry blend (~0.25s) + look sway
     lag (weapon trails the turn, then settles — Delta Force feel) */
  var sprintK = 0, swayYaw = 0, swayPitch = 0, prevLook = null;
  var swayVelYaw = 0, swayVelPitch = 0, smoothBob = 0;
  var renderPosCur = { x: sim.pos.x, y: sim.pos.y, z: sim.pos.z };
  function updateCharacter(dt, rpos) {
    rpos = rpos || sim.pos;
    var gs = gait.update(dt, rpos, sim.vel, renderLook.yaw, sim.crouchK);
    gs.events.forEach(function (e) {
      if (e.type === 'touchdown') { footstepCount++; footstep(e.speed, sim.crouchK); }
    });
    fpOffset += ((inspect.on ? 0 : 0.30) - fpOffset) * Math.min(1, dt * 6);
    var sprintTarget = (!inspect.on && !sim.crouched && sim.speed > 2.6 &&
      ((sim.mode === 'moving' && sim.gait === 'jog') ||
       (sim.mode === 'manual' && sim.manual.running))) ? 1 : 0;
    sprintK += (sprintTarget - sprintK) * (1 - Math.exp(-dt / 0.075));
    if (Math.abs(sprintTarget - sprintK) < 0.002) sprintK = sprintTarget;
    if (prevLook && dt > 0.0001) {
      /* sway from smoothed look velocity: touch-event quantization
         must not spike the weapon (v5 tremor source) */
      var kv = 1 - Math.exp(-dt * 18);
      swayVelYaw += ((renderLook.yaw - prevLook.yaw) / dt - swayVelYaw) * kv;
      swayVelPitch += ((renderLook.pitch - prevLook.pitch) / dt - swayVelPitch) * kv;
      var tYaw = Math.max(-0.09, Math.min(0.09, -swayVelYaw * 0.028));
      var tPitch = Math.max(-0.07, Math.min(0.07, -swayVelPitch * 0.022));
      var kSway = 1 - Math.exp(-dt * 9); // critically-damped feel, frame-rate independent
      swayYaw += (tYaw - swayYaw) * kSway;
      swayPitch += (tPitch - swayPitch) * kSway;
    }
    prevLook = { yaw: renderLook.yaw, pitch: renderLook.pitch };
    smoothBob += (gs.bob - smoothBob) * (1 - Math.exp(-dt * 14));
    /* wall clearance: pull the viewmodel back near obstacles */
    var ahead = { x: rpos.x + Math.sin(renderLook.yaw) * 1.0,
                  z: rpos.z + Math.cos(renderLook.yaw) * 1.0 };
    var ahead0 = { x: ahead.x, z: ahead.z };
    L.resolveCollision(ahead, 0.22);
    var weaponPull = Math.max(0, Math.min(1,
      Math.hypot(ahead.x - ahead0.x, ahead.z - ahead0.z) / 0.55));
    character.pose({
      pos: rpos, facing: renderLook.yaw, hipYaw: gs.hipYaw, feet: gs.feet,
      offsetBack: fpOffset, dt: dt,
      bob: smoothBob, roll: gs.roll, lean: gs.lean, vel: sim.vel,
      lookPitch: renderLook.pitch, time: performance.now() / 1000,
      sprintK: sprintK, swayYaw: swayYaw, swayPitch: swayPitch,
      crouchK: sim.crouchK, weaponPull: weaponPull
    });
    return gs;
  }

  /* ---------------- Audio (synthesized, OFF by default) --------------- */
  var audioCtx = null, lastStepAt = 0;
  function ensureAudio() {
    if (!settings.sound) return null;
    if (!audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); }
      catch (e) { settings.sound = false; return null; }
    }
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }
  function click() {
    var ctx = ensureAudio(); if (!ctx) return;
    var o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.06, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.07);
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.08);
  }
  function footstep(speed, crouchK) {
    var ctx = ensureAudio(); if (!ctx) return;
    var len = ctx.sampleRate * 0.09;
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var ch = buf.getChannelData(0);
    for (var i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var src = ctx.createBufferSource(); src.buffer = buf;
    var f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420 - 160 * (crouchK || 0);
    var g = ctx.createGain();
    g.gain.value = (0.05 + Math.min(0.16, (speed || 2) * 0.035)) * (1 - 0.55 * (crouchK || 0)); /* crouch steps quieter */
    var thump = ctx.createOscillator(), tg = ctx.createGain();
    thump.type = 'sine'; thump.frequency.setValueAtTime(72, ctx.currentTime);
    thump.frequency.exponentialRampToValueAtTime(44, ctx.currentTime + 0.09);
    tg.gain.setValueAtTime((0.10 + Math.min(0.10, (speed || 2) * 0.02)) * (1 - 0.55 * (crouchK || 0)), ctx.currentTime);
    tg.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.10);
    thump.connect(tg); tg.connect(ctx.destination);
    thump.start(); thump.stop(ctx.currentTime + 0.11);
    src.connect(f); f.connect(g); g.connect(ctx.destination);
    src.start();
  }

  /* ---------------- UI state ------------------------------------------ */
  var comms = [];
  var openPanelName = null;
  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('#toast');
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 3200);
  }
  function fmtClock(sec) {
    var m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function pushComms(e) {
    comms.push(e);
    if (comms.length > 90) comms.shift();
    if (openPanelName === 'comms') renderPanel('comms');
  }

  var OPERATORS = [
    { name: 'عمر', role: 'استطلاع ومراقبة' },
    { name: 'رامي', role: 'قناص' },
    { name: 'يوسف', role: 'طبيب ميداني' },
    { name: 'كريم', role: 'مهندس' },
    { name: 'سامي', role: 'اتصالات' }
  ];
  var PANEL_TITLES = {
    team: ['الفريق', 'TEAM'], command: ['الأوامر', 'COMMAND'], move: ['التحرك', 'MOVE'],
    map: ['الخريطة التكتيكية', 'MAP'], objectives: ['الأهداف', 'OBJECTIVES'],
    comms: ['الاتصالات', 'COMMS'], pause: ['الإعدادات', 'SETTINGS']
  };

  function statusText() {
    if (sim.paused) return 'متوقف مؤقتًا';
    if (sim.crouched && (sim.mode === 'manual' || sim.mode === 'moving')) return 'يمشي جالسًا';
    if (sim.crouched) return 'جالس';
    if (sim.mode === 'manual') return 'تحكم يدوي';
    if (sim.mode === 'moving') return 'يتحرك';
    if (sim.mode === 'halted') return 'متوقف بأمر';
    return 'ثابت';
  }

  function renderPanel(name) {
    var body = $('#sheet-body');
    var html = '';
    if (name === 'team') {
      html += '<div class="team-card"><div class="who"><b>القائد (أنت)</b><span>قائد العملية — موقعك X ' +
        sim.pos.x.toFixed(0) + ' · Z ' + sim.pos.z.toFixed(0) + ' — ' +
        (sim.crouched ? 'جالس' : sim.gait === 'jog' ? 'هرولة' : 'مشي تكتيكي') + '</span></div>' +
        '<div class="st">' + statusText() + '<br>' + sim.speed.toFixed(1) + ' م/ث</div></div>';
      OPERATORS.forEach(function (op) {
        html += '<div class="team-card"><div class="who"><b>' + op.name + '</b><span>' + op.role +
          '</span></div><div class="st wait">غير منتشر بعد<br>المرحلة 2</div></div>';
      });
      html += '<p class="info-line">الفرقة الخماسية تنتشر بذكاء اصطناعي حقيقي في <b>المرحلة 2</b>. ' +
        'في المرحلة 1 أنت وحدك في الميدان — لا نمثّل وجودهم.</p>';
    } else if (name === 'command') {
      var canFace = sim.mode === 'moving' || sim.mode === 'halted';
      html += '<button class="row-btn" data-act="face" ' + (canFace ? '' : 'disabled') +
        '><span>وجّه النظر لاتجاه المشي<span class="code">LOOK TO HEADING — يدوي فقط</span></span><small>' +
        (canFace ? 'اضغط للتوجيه' : 'لا مشي الآن') + '</small></button>';
      html += '<button class="row-btn" data-act="halt" ' + (sim.mode === 'moving' ? '' : 'disabled') +
        '><span>إيقاف فوري<span class="code">HALT</span></span><small>' +
        (sim.mode === 'moving' ? 'متاح' : 'لست متحركًا') + '</small></button>';
      html += '<button class="row-btn" data-act="resume" ' + (sim.mode === 'halted' ? '' : 'disabled') +
        '><span>استئناف التحرك<span class="code">RESUME</span></span><small>' +
        (sim.mode === 'halted' && sim.destination ? 'إلى ' + sim.destination.name : 'لا أمر متوقف') + '</small></button>';
      html += '<button class="row-btn" data-act="gait" ' + (sim.crouched ? 'disabled' : '') +
        '><span>السرعة: ' + (sim.crouched ? 'مشي جالسًا' : sim.gait === 'jog' ? 'هرولة' : 'مشي تكتيكي') +
        '<span class="code">PACE</span></span><small>' +
        (sim.crouched ? 'الهرولة متوقفة أثناء الجلوس' : L.GAITS[sim.gait].toFixed(1) + ' m/s') + '</small></button>';
      html += '<button class="row-btn" data-act="crouch"><span>' +
        (sim.crouched ? 'الوقوف' : 'الجلوس') +
        '<span class="code">CROUCH</span></span><small>' +
        (sim.crouched ? 'رجوع للوقوف' : 'مشي جالسًا أبطأ وأهدأ') + '</small></button>';
      html += '<button class="row-btn" data-act="return"><span>عودة إلى منطقة الهبوط<span class="code">RETURN TO LZ</span></span><small></small></button>';
      html += '<p class="info-line">الأوامر المعطّلة معطّلة فعلًا — لا زر زينة في هذه اللعبة.</p>';
    } else if (name === 'move') {
      html += '<p class="info-line">اختر وجهة، والقائد يحسب المسار ويمشي وحده حول العوائق. ' +
        'تقدر أيضًا <b>تنقر على الأرض</b> مباشرة أو على الخريطة. ' +
        'الوقت تقريبي وأنت تنظر للأمام — المشي الجانبي وللخلف أبطأ.</p>';
      L.NAV_POINTS.forEach(function (np) {
        var plan = L.planRoute(sim.pos.x, sim.pos.z, np.x, np.z, sim.baseSpeed());
        html += '<button class="row-btn" data-nav="' + np.id + '"><span>' + np.name +
          '<span class="code">' + np.code + '</span></span>' +
          '<span class="meta">' +
          (plan.ok ? plan.distance.toFixed(0) + ' m · ' + Math.round(plan.eta) + ' s' : 'محجوب') +
          '</span><span class="go">اذهب</span></button>';
      });
    } else if (name === 'map') {
      html += '<canvas id="map-canvas" width="580" height="780"></canvas>' +
        '<p class="info-line">انقر على الخريطة لتحديد وجهة. النقاط داخل المباني تُرفض بصراحة.</p>';
    } else if (name === 'objectives') {
      L.OBJECTIVES.forEach(function (o, i) {
        var cls = i < sim.objectiveIndex ? 'done' : (i === sim.objectiveIndex ? 'current' : '');
        var mark = i < sim.objectiveIndex ? '✓' : (i + 1);
        var sub = i < sim.objectiveIndex
          ? 'اكتمل في ' + fmtClock(sim.objectiveTimes[i] || 0)
          : (i === sim.objectiveIndex
            ? 'المسافة: ' + L.dist(sim.pos.x, sim.pos.z, o.x, o.z).toFixed(0) + 'م'
            : 'بانتظار الهدف السابق');
        html += '<div class="obj-item ' + cls + '"><div class="mark">' + mark + '</div>' +
          '<div><p>' + o.name + '</p><small>' + sub + '</small></div></div>';
      });
      if (sim.missionDone)
        html += '<p class="info-line"><b>اكتملت العملية.</b> الوقت ' + fmtClock(sim.clock) +
          ' · مشيت ' + sim.stats.distanceWalked.toFixed(0) + 'م · أوامر ' + sim.stats.ordersIssued + '</p>';
      html += '<button class="row-btn" data-act="restart"><span>إعادة العملية من الصفر<span class="code">RESTART</span></span><small></small></button>';
    } else if (name === 'comms') {
      html += '<div class="comms-log">';
      if (!comms.length) html += '<p class="info-line">لا رسائل بعد.</p>';
      comms.slice().reverse().forEach(function (e) {
        var cls = e.type === 'order-rejected' ? 'bad'
          : (e.type === 'objective' || e.type === 'arrived' || e.type === 'mission-complete') ? 'good' : '';
        html += '<div class="comms-item ' + cls + '"><time>' + fmtClock(e.t) + '</time>' + e.message + '</div>';
      });
      html += '</div>';
    } else if (name === 'pause') {
      html += '<p class="info-line">المحاكاة متوقفة فعليًا — الوقت والحركة مجمّدان.</p>';
      html += '<button class="row-btn" data-act="unpause"><span>استئناف العملية<span class="code">RESUME</span></span><small></small></button>';
      html += '<button class="row-btn" data-act="inspect"><span>فحص الشخصية<span class="code">INSPECT CHARACTER</span></span><small>' +
        (inspect.on ? 'يعمل — اضغط للإيقاف' : 'عرض خارجي') + '</small></button>';
      if (!pcMode) html += '<button class="row-btn" data-act="layout"><span>تعديل مكان الأزرار<span class="code">HUD LAYOUT</span></span><small>كل الأزرار + الجلوس + الترس</small></button>';
      html += '<button class="row-btn" data-act="tutorial"><span>' +
        (pcMode ? 'المفاتيح والتحكم' : 'طريقة اللعب') +
        '<span class="code">HOW TO PLAY</span></span><small>' +
        (pcMode ? 'H' : '3 خطوات') + '</small></button>';
      html += '<button class="row-btn" data-act="input-mode"><span>وضع التحكم: ' +
        (settings.inputMode === 'pc' ? 'بيسي' : settings.inputMode === 'phone' ? 'هاتف' : 'تلقائي') +
        '<span class="code">INPUT MODE — AUTO / PHONE / PC</span></span><small>الحالي: ' +
        (pcMode ? 'بيسي' : 'هاتف') + ' · يبدّل ويعيد التحميل</small></button>';
      html += '<button class="row-btn" data-act="sound"><span>الصوت: ' + (settings.sound ? 'يعمل' : 'صامت') +
        '<span class="code">SOUND</span></span><small>نقرات وخطوات فقط</small></button>';
      if (pcMode) {
        html += '<div class="sens-row"><label for="mouse-sens-slider">حساسية الماوس' +
          '<span class="code">MOUSE SENSITIVITY</span></label>' +
          '<div class="sens-ctl"><input id="mouse-sens-slider" type="range" min="0.2" max="3" step="0.05" value="' +
          settings.mouseSens + '"><b id="mouse-sens-val">' + settings.mouseSens.toFixed(2) + '×</b></div></div>';
        html += '<button class="row-btn" data-act="mouse-inv-y" aria-pressed="' + settings.mouseInvertY + '"><span>عكس الماوس عموديًا: ' +
          (settings.mouseInvertY ? 'يعمل' : 'متوقف') +
          '<span class="code">INVERT MOUSE Y</span></span><small>فوق / تحت</small></button>';
      } else {
      html += '<div class="sens-row"><label for="sens-slider">حساسية النظر' +
        '<span class="code">AIM SENSITIVITY</span></label>' +
        '<div class="sens-ctl"><input id="sens-slider" type="range" min="0.4" max="2.5" step="0.05" value="' +
        settings.aimSens + '"><b id="sens-val">' + settings.aimSens.toFixed(2) + '×</b></div></div>';
      html += '<button class="row-btn" data-act="gyro"><span>الجيروسكوب: ' +
        (settings.gyroOn ? 'يعمل' : 'متوقف') +
        '<span class="code">GYROSCOPE AIM</span></span><small>حرّك هاتفك للنظر</small></button>';
      html += '<button class="row-btn" data-act="gyro-cal" ' + (settings.gyroOn ? '' : 'disabled') +
        '><span>معايرة الجيروسكوب<span class="code">CALIBRATE</span></span><small>' +
        (settings.gyroOn ? 'تصفير الاتجاه الحالي' : 'شغّله أولًا') + '</small></button>';
      html += '<div class="sens-row"><label for="gyro-sens-yaw-slider">حساسية الجيروسكوب أفقيًا' +
        '<span class="code">GYRO HORIZONTAL</span></label>' +
        '<div class="sens-ctl"><input id="gyro-sens-yaw-slider" type="range" min="0.4" max="2.5" step="0.05" value="' +
        settings.gyroSensYaw + '"><b id="gyro-sens-yaw-val">' + settings.gyroSensYaw.toFixed(2) + '×</b></div></div>';
      html += '<div class="sens-row"><label for="gyro-sens-pitch-slider">حساسية الجيروسكوب عموديًا' +
        '<span class="code">GYRO VERTICAL</span></label>' +
        '<div class="sens-ctl"><input id="gyro-sens-pitch-slider" type="range" min="0.4" max="2.5" step="0.05" value="' +
        settings.gyroSensPitch + '"><b id="gyro-sens-pitch-val">' + settings.gyroSensPitch.toFixed(2) + '×</b></div></div>';
      html += '<button class="row-btn" data-act="gyro-inv-yaw" aria-pressed="' + settings.gyroInvertYaw + '"><span>عكس الجيروسكوب أفقيًا: ' +
        (settings.gyroInvertYaw ? 'يعمل' : 'متوقف') +
        '<span class="code">INVERT GYRO HORIZONTAL</span></span><small>يمين / يسار</small></button>';
      html += '<button class="row-btn" data-act="gyro-inv-pitch" aria-pressed="' + settings.gyroInvertPitch + '"><span>عكس الجيروسكوب عموديًا: ' +
        (settings.gyroInvertPitch ? 'يعمل' : 'متوقف') +
        '<span class="code">INVERT GYRO VERTICAL</span></span><small>فوق / تحت</small></button>';
      html += '<div class="sens-row"><label for="fov-slider">توسيع الرؤية' +
        '<span class="code">FIELD OF VIEW</span></label>' +
        '<div class="sens-ctl"><input id="fov-slider" type="range" min="70" max="100" step="1" value="' +
        (pcMode ? settings.pcFov : settings.fov) + '"><b id="fov-val">' +
        (pcMode ? settings.pcFov : settings.fov).toFixed(0) + '°</b></div></div>';
      html += '<p class="info-line">اتجاه الجيروسكوب: أفقيًا <b>' + (settings.gyroInvertYaw ? 'معكوس' : 'عادي') + '</b>، وعموديًا <b>' + (settings.gyroInvertPitch ? 'معكوس' : 'عادي') + '</b>. الحركة منقّاة من رعشة اليد وتقف تمامًا إذا ثبّتّ الهاتف.</p>';
      } /* end phone-only aim/gyro rows */
      html += '<p class="info-line">جودة العرض الحالية: <b>' + QUALITY[qualityStep].label + '</b>' +
        ' (تتكيف تلقائيًا لحماية سلاسة الإطارات) · ' + fpsNow.toFixed(0) + ' FPS</p>';
      html += '<button class="row-btn" data-act="restart"><span>إعادة العملية من الصفر<span class="code">RESTART</span></span><small></small></button>';
      html += '<button class="row-btn" data-act="wipe"><span>مسح التقدم المحفوظ<span class="code">RESET SAVE</span></span><small></small></button>';
    }
    body.innerHTML = html;
    if (name === 'map') { drawMap(); bindMapTap(); }
  }

  function openPanel(name) {
    if (openPanelName === name) { closePanel(); return; }
    if (pcMode) { pcClearKeys(); pcExitLock(); } /* panels = free mouse */
    if (openPanelName === 'pause' && name !== 'pause') sim.setPaused(false);
    openPanelName = name;
    $('#sheet-title').innerHTML = PANEL_TITLES[name][0] + '<small>' + PANEL_TITLES[name][1] + '</small>';
    $('#sheet').hidden = false;
    $('#sheet-scrim').hidden = false;
    document.querySelectorAll('#command-bar button, #btn-settings').forEach(function (b) {
      b.classList.toggle('active', b.dataset.panel === name);
    });
    if (name === 'pause') sim.setPaused(true);
    renderPanel(name);
    click();
  }
  function closePanel() {
    if (openPanelName === 'pause') sim.setPaused(false);
    openPanelName = null;
    $('#sheet').hidden = true;
    $('#sheet-scrim').hidden = true;
    document.querySelectorAll('#command-bar button, #btn-settings').forEach(function (b) { b.classList.remove('active'); });
    if (pcMode) pcRefreshPrompt(); /* click canvas to re-lock */
  }
  /* v7 MULTITOUCH root cause (Nabil: «ليش ما اقدر اضغط جلوس و انا
     امشي في نفس الوقت»): compatibility click/mouse events fire ONLY
     for the primary pointer — a second thumb tapping جلوس while the
     first holds the joystick never produced a click. Buttons now act
     on pointerdown (any pointerId, instant), click kept for
     keyboard/mouse with a guard against double-firing. */
  /* Canceling pointerdown does NOT stop the compat click in Chrome,
     and it can arrive late on a busy main thread — so guard by
     pointerId: the click belonging to an already-handled pointer is
     swallowed whenever it lands; keyboard clicks (pointerId -1)
     always pass. */
  var pointerTapIds = new Map();
  /* The compat click is hit-tested when dispatched, so it can land
     on whatever opened under the finger (tutorial «فهمت» button,
     canvas after the confirm chip hides). Swallow it at document
     capture by pointerId, wherever it lands. */
  var handledPointerClicks = new Set();
  function markPointerHandled(id) {
    handledPointerClicks.add(id);
    setTimeout(function () { handledPointerClicks.delete(id); }, 3000);
  }
  document.addEventListener('click', function (ev) {
    if (handledPointerClicks.has(ev.pointerId)) {
      handledPointerClicks.delete(ev.pointerId);
      ev.preventDefault(); ev.stopPropagation();
    }
  }, true);
  function bindTap(el, fn) {
    if (!el) return;
    el.addEventListener('pointerdown', function (ev) {
      if (typeof layoutEdit !== 'undefined' && layoutEdit && layoutEdit.on) return;
      ev.preventDefault();
      if (!pointerTapIds.has(el)) pointerTapIds.set(el, new Set());
      pointerTapIds.get(el).add(ev.pointerId);
      markPointerHandled(ev.pointerId);
      fn(ev);
    });
    el.addEventListener('pointerup', function (ev) {
      /* canceling pointerup kills the compat click, which would
         otherwise land on whatever appeared under the finger
         (tutorial card, canvas after confirm chip hides) */
      var ids = pointerTapIds.get(el);
      if (ids && ids.has(ev.pointerId)) ev.preventDefault();
    });
    el.addEventListener('click', function (ev) {
      var ids = pointerTapIds.get(el);
      if (ids && ids.has(ev.pointerId)) { ids.delete(ev.pointerId); return; }
      fn(ev);
    });
  }
  document.querySelectorAll('#command-bar button, #btn-settings').forEach(function (b) {
    bindTap(b, function () { openPanel(b.dataset.panel); });
  });
  bindTap($('#sheet-close'), closePanel);
  $('#sheet-scrim').addEventListener('pointerdown', function () { closePanel(); });

  $('#sheet-body').addEventListener('input', function (ev) {
    if (ev.target.id === 'sens-slider') {
      settings.aimSens = Math.max(0.4, Math.min(2.5, +ev.target.value || 1));
      var val = $('#sens-val');
      if (val) val.textContent = settings.aimSens.toFixed(2) + '×';
      save(); /* live-applies to drag look immediately */
    } else if (ev.target.id === 'gyro-sens-yaw-slider') {
      settings.gyroSensYaw = Math.max(0.4, Math.min(2.5, +ev.target.value || 1));
      var gyval = $('#gyro-sens-yaw-val');
      if (gyval) gyval.textContent = settings.gyroSensYaw.toFixed(2) + '×';
      save();
    } else if (ev.target.id === 'gyro-sens-pitch-slider') {
      settings.gyroSensPitch = Math.max(0.4, Math.min(2.5, +ev.target.value || 1));
      var gpval = $('#gyro-sens-pitch-val');
      if (gpval) gpval.textContent = settings.gyroSensPitch.toFixed(2) + '×';
      save();
    } else if (ev.target.id === 'mouse-sens-slider') {
      settings.mouseSens = Math.max(0.2, Math.min(3, +ev.target.value || 1));
      var mval = $('#mouse-sens-val');
      if (mval) mval.textContent = settings.mouseSens.toFixed(2) + '×';
      save(); /* live-applies to pointer-lock look immediately */
    } else if (ev.target.id === 'fov-slider') {
      if (pcMode) settings.pcFov = Math.max(70, Math.min(100, +ev.target.value || 75));
      else settings.fov = Math.max(70, Math.min(100, +ev.target.value || 84));
      camera.fov = pcMode ? settings.pcFov : settings.fov;
      camera.updateProjectionMatrix(); /* live, crosshair stays centre */
      var fval = $('#fov-val');
      if (fval) fval.textContent = camera.fov.toFixed(0) + '°';
      save();
    }
  });
  var sheetPointerTapIds = new Set(), sheetTapStart = null;
  $('#sheet-body').addEventListener('pointerdown', function (ev) {
    var btn = ev.target.closest('[data-act],[data-nav]');
    sheetTapStart = btn ? { id: ev.pointerId, x: ev.clientX, y: ev.clientY,
      t: performance.now(), btn: btn } : null;
  });
  $('#sheet-body').addEventListener('pointercancel', function () { sheetTapStart = null; });
  $('#sheet-body').addEventListener('pointerup', function (ev) {
    var st0 = sheetTapStart; sheetTapStart = null;
    if (!st0 || ev.pointerId !== st0.id) return;
    if (Math.hypot(ev.clientX - st0.x, ev.clientY - st0.y) > 14) return; /* was a scroll */
    if (performance.now() - st0.t > 700) return;
    sheetPointerTapIds.add(ev.pointerId);
    markPointerHandled(ev.pointerId);
    ev.preventDefault(); /* no compat click on the overlay that opens */
    sheetActivate(st0.btn);
  });
  $('#sheet-body').addEventListener('click', function (ev) {
    if (sheetPointerTapIds.has(ev.pointerId)) {
      sheetPointerTapIds.delete(ev.pointerId); return; /* already handled */
    }
    var btn0 = ev.target.closest('[data-act],[data-nav]');
    if (btn0) sheetActivate(btn0);
  });
  function sheetActivate(target) {
    var navBtn = target.closest('[data-nav]');
    if (navBtn) {
      var np = L.NAV_POINTS.filter(function (n) { return n.id === navBtn.dataset.nav; })[0];
      if (np) { issueMove(np.x, np.z, np.name); closePanel(); }
      return;
    }
    var btn = target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    var act = btn.dataset.act;
    click();
    if (act === 'face') { faceWalkDirection(); closePanel(); }
    else if (act === 'layout') { if (!pcMode) { closePanel(); startLayoutEditor(); } }
    else if (act === 'input-mode') {
      settings.inputMode = settings.inputMode === 'auto' ? 'pc'
        : settings.inputMode === 'pc' ? 'phone' : 'auto';
      save();
      toast('وضع التحكم: ' + (settings.inputMode === 'pc' ? 'بيسي'
        : settings.inputMode === 'phone' ? 'هاتف' : 'تلقائي') + ' — إعادة تحميل…');
      setTimeout(function () {
        location.href = location.pathname; /* drop ?pc=/?phone=, apply saved */
      }, 350);
    }
    else if (act === 'mouse-inv-y') {
      settings.mouseInvertY = !settings.mouseInvertY;
      save(); renderPanel('pause');
      toast('عكس الماوس عموديًا: ' + (settings.mouseInvertY ? 'يعمل' : 'متوقف'));
    }
    else if (act === 'tutorial') { closePanel(); showTutorial(); }
    else if (act === 'inspect') { setInspect(!inspect.on); closePanel(); }
    else if (act === 'halt') { sim.halt(); renderPanel('command'); }
    else if (act === 'resume') { sim.resume(); closePanel(); }
    else if (act === 'gait') { sim.toggleGait(); renderPanel('command'); }
    else if (act === 'crouch') { toggleCrouchUI(); renderPanel('command'); }
    else if (act === 'return') { sim.returnToStart(); refreshPathLine(); closePanel(); }
    else if (act === 'unpause') { closePanel(); }
    else if (act === 'gyro') {
      if (pcMode) return; /* gyro is phone-only, never in PC mode */
      settings.gyroOn = !settings.gyroOn;
      save();
      if (settings.gyroOn) enableGyro(); else { gyroStop(); toast('توقف الجيروسكوب'); }
      renderPanel('pause');
    } else if (act === 'gyro-inv-yaw') {
      settings.gyroInvertYaw = !settings.gyroInvertYaw;
      save(); renderPanel('pause');
      toast('عكس الجيروسكوب أفقيًا: ' + (settings.gyroInvertYaw ? 'يعمل' : 'متوقف'));
    } else if (act === 'gyro-inv-pitch') {
      settings.gyroInvertPitch = !settings.gyroInvertPitch;
      save(); renderPanel('pause');
      toast('عكس الجيروسكوب عموديًا: ' + (settings.gyroInvertPitch ? 'يعمل' : 'متوقف'));
    } else if (act === 'gyro-cal') {
      gyro.rebase = true;
      toast('تمت معايرة الجيروسكوب — هذا اتجاهك الحالي');
    } else if (act === 'sound') {
      settings.sound = !settings.sound;
      if (settings.sound) ensureAudio();
      save(); renderPanel('pause');
    } else if (act === 'restart') {
      sim.restart(); gait.reset(sim.pos, look.yaw); comms = []; syncCrouchButton(); refreshPathLine(); save(); closePanel();
      toast('عملية جديدة — أنت في منطقة الهبوط');
    } else if (act === 'wipe') {
      try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
      sim.restart(); comms = []; syncCrouchButton(); refreshPathLine(); closePanel();
      toast('مُسح التقدم المحفوظ وبدأنا من الصفر');
    }
  }

  function syncCrouchButton() {
    var b = $('#btn-crouch');
    b.classList.toggle('active', sim.crouched);
    b.setAttribute('aria-pressed', sim.crouched ? 'true' : 'false');
  }
  function toggleCrouchUI() {
    sim.toggleCrouch();
    syncCrouchButton();
    drainEvents(); refreshHint(); save();
  }
  bindTap($('#btn-crouch'), function () {
    if (!started) return;
    click();
    toggleCrouchUI(); /* works while joystick held / look-dragging */
  });
  function issueMove(x, z, name) {
    var plan = sim.orderMove(x, z, name);
    refreshPathLine();
    return plan;
  }
  /* Ground tap = preview only. Commander moves ONLY after «اذهب هنا». */
  var pendingDest = null;
  function setPendingDest(x, z) {
    var plan = L.planRoute(sim.pos.x, sim.pos.z, x, z, sim.baseSpeed());
    if (!plan.ok) { toast(plan.message, 3800); clearPendingDest(); return plan; }
    pendingDest = { x: x, z: z, distance: plan.distance };
    previewMarker.position.set(x, L.groundHeightAt(x, z), z);
    previewMarker.visible = true;
    $('#confirm-label').textContent = 'الوجهة: ' + plan.distance.toFixed(0) + 'م' +
      (pcMode ? ' — Enter للتأكيد' : '');
    $('#confirm-chip').hidden = false;
    refreshHint();
    return plan;
  }
  function clearPendingDest() {
    pendingDest = null;
    previewMarker.visible = false;
    $('#confirm-chip').hidden = true;
    refreshHint();
  }
  bindTap($('#btn-confirm-go'), function () {
    if (!pendingDest) return;
    var d = pendingDest;
    clearPendingDest();
    click();
    issueMove(d.x, d.z, 'نقطة محددة');
  });
  bindTap($('#btn-confirm-cancel'), function () {
    clearPendingDest();
    click();
  });

  /* ---------------- Tactical map -------------------------------------- */
  var MAP = { minX: -31, maxX: 31, minZ: -41, maxZ: 41 };
  function mapXY(cv, x, z) {
    return [
      (x - MAP.minX) / (MAP.maxX - MAP.minX) * cv.width,
      (z - MAP.minZ) / (MAP.maxZ - MAP.minZ) * cv.height
    ];
  }
  function drawMap() {
    var cv = $('#map-canvas'); if (!cv) return;
    var ctx = cv.getContext('2d');
    ctx.fillStyle = '#0b1622'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.strokeStyle = 'rgba(94,168,230,.12)'; ctx.lineWidth = 1;
    for (var gx = -30; gx <= 30; gx += 10) {
      var a = mapXY(cv, gx, MAP.minZ), b = mapXY(cv, gx, MAP.maxZ);
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
    }
    for (var gz = -40; gz <= 40; gz += 10) {
      var c = mapXY(cv, MAP.minX, gz), d = mapXY(cv, MAP.maxX, gz);
      ctx.beginPath(); ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); ctx.stroke();
    }
    /* road + helipad */
    var r1 = mapXY(cv, -3.5, -41), r2 = mapXY(cv, 3.5, 41);
    ctx.fillStyle = 'rgba(255,255,255,.05)';
    ctx.fillRect(r1[0], r1[1], r2[0] - r1[0], r2[1] - r1[1]);
    var padC = mapXY(cv, 0, 32);
    ctx.strokeStyle = 'rgba(216,221,226,.7)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(padC[0], padC[1], 7.5 / 62 * cv.width, 0, Math.PI * 2); ctx.stroke();
    /* obstacles */
    L.OBSTACLES.forEach(function (o) {
      var p1 = mapXY(cv, o.x - o.w / 2, o.z - o.d / 2);
      var p2 = mapXY(cv, o.x + o.w / 2, o.z + o.d / 2);
      ctx.fillStyle = o.type === 'building' ? '#33506e' : (o.type === 'tower' ? '#4a5e46' : '#3c4a3a');
      ctx.fillRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
      ctx.strokeStyle = 'rgba(160,200,240,.5)'; ctx.lineWidth = 1;
      ctx.strokeRect(p1[0], p1[1], p2[0] - p1[0], p2[1] - p1[1]);
    });
    /* perimeter */
    var w1 = mapXY(cv, -30.5, -40.5), w2 = mapXY(cv, 30.5, 40.5);
    ctx.strokeStyle = 'rgba(200,220,245,.65)'; ctx.lineWidth = 3;
    ctx.strokeRect(w1[0], w1[1], w2[0] - w1[0], w2[1] - w1[1]);
    /* current path */
    var rem = sim.remainingPath();
    if (rem && rem.length > 1) {
      ctx.strokeStyle = '#8fd8ff'; ctx.lineWidth = 3; ctx.setLineDash([8, 6]);
      ctx.beginPath();
      rem.forEach(function (p, i) {
        var q = mapXY(cv, p.x, p.z);
        if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      });
      ctx.stroke(); ctx.setLineDash([]);
    }
    /* objective */
    var obj = sim.currentObjective();
    if (obj) {
      var oc = mapXY(cv, obj.x, obj.z);
      ctx.strokeStyle = '#5ea8e6'; ctx.lineWidth = 2.5;
      ctx.beginPath(); ctx.arc(oc[0], oc[1], obj.radius / 62 * cv.width, 0, Math.PI * 2); ctx.stroke();
    }
    /* nav points */
    ctx.font = '700 17px system-ui,sans-serif'; ctx.textAlign = 'center';
    L.NAV_POINTS.forEach(function (np) {
      var q = mapXY(cv, np.x, np.z);
      ctx.fillStyle = '#ffd98a';
      ctx.beginPath(); ctx.arc(q[0], q[1], 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(232,238,244,.92)';
      ctx.fillText(np.name, q[0], q[1] - 11);
    });
    /* commander: green arrow = facing (your look direction, body turns
       with your turn); small blue arrow = movement direction when walking */
    var cp = mapXY(cv, sim.pos.x, sim.pos.z);
    if (sim.mode === 'moving' || sim.mode === 'halted') {
      ctx.save();
      ctx.translate(cp[0], cp[1]);
      ctx.rotate(Math.atan2(Math.sin(sim.heading), -Math.cos(sim.heading)));
      ctx.fillStyle = '#5ea8e6';
      ctx.beginPath(); ctx.moveTo(0, -19); ctx.lineTo(5, -8); ctx.lineTo(-5, -8); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    ctx.save();
    ctx.translate(cp[0], cp[1]);
    ctx.rotate(Math.atan2(Math.sin(look.yaw), -Math.cos(look.yaw)));
    ctx.fillStyle = '#9fd08a';
    ctx.beginPath(); ctx.moveTo(0, -13); ctx.lineTo(8, 10); ctx.lineTo(-8, 10); ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.fillStyle = 'rgba(232,238,244,.95)';
    ctx.font = '900 20px system-ui,sans-serif'; ctx.textAlign = 'left';
    ctx.fillText('N ↑', 12, 28);
  }
  function bindMapTap() {
    var cv = $('#map-canvas'); if (!cv) return;
    cv.addEventListener('pointerdown', function (ev) {
      var rect = cv.getBoundingClientRect();
      var fx = (ev.clientX - rect.left) / rect.width;
      var fz = (ev.clientY - rect.top) / rect.height;
      var x = MAP.minX + fx * (MAP.maxX - MAP.minX);
      var z = MAP.minZ + fz * (MAP.maxZ - MAP.minZ);
      var plan = issueMove(x, z, 'نقطة من الخريطة');
      if (plan.ok) closePanel(); else drawMap();
    });
  }

  /* ---------------- Look-around + tap-to-move ------------------------- */
  /* View direction is ABSOLUTE and user-owned (Nabil's rule 2026-12-29):
     it changes ONLY from his drag, or the manual «وجّه النظر» button.
     Walking/turning the body never moves the aim. */
  var look = { yaw: Math.PI, pitch: -0.04 }; // input target (user-owned)
  /* Rendered look: fast exponential follow (tau ~14ms) of the target.
     Touch/gyro events arrive off-frame; drawing the raw target made
     the view tremble. 14ms is below perception as lag, kills jitter.
     Aim still never moves by itself: no input = target = render. */
  var renderLook = { yaw: Math.PI, pitch: -0.04 };
  var lookAnim = null; // manual face-heading animation only
  function angleWrap(a) { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
  function faceWalkDirection() {
    lookAnim = { from: look.yaw, delta: angleWrap(sim.heading - look.yaw), t: 0, dur: 0.45 };
  }
  var drag = null;
  var lastTapDebug = null;
  canvas.addEventListener('pointerdown', function (ev) {
    if (pcMode && !inspect.on) return; /* PC: pointer lock, never drag-look */
    if (drag) return; /* second finger may be on the joystick */
    drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, t: performance.now(), moved: 0 };
    gyro.rebase = true; /* touch wins; gyro re-baselines after drag */
    try { canvas.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  canvas.addEventListener('pointermove', function (ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    drag.x = ev.clientX; drag.y = ev.clientY;
    drag.lastMove = performance.now();
    /* forgiving threshold: tap jitter never rotates the aim */
    if (drag.moved < 8) return;
    lookAnim = null; // user's hand always wins
    if (inspect.on) {
      inspect.angle -= dx * 0.008;
      inspect.height = Math.max(0.4, Math.min(3.2, inspect.height + dy * 0.01));
      return;
    }
    look.yaw -= dx * 0.0042 * settings.aimSens;
    look.pitch -= dy * 0.0034 * settings.aimSens;
    look.pitch = Math.max(-1.40, Math.min(1.22, look.pitch)); /* -80deg down: see your legs */
  });
  canvas.addEventListener('pointerup', function (ev) {
    if (!drag || ev.pointerId !== drag.id) return;
    var wasTap = drag.moved < 14 && performance.now() - drag.t < 1000;
    lastTapDebug = { moved: drag.moved, dt: Math.round(performance.now() - drag.t), wasTap: wasTap };
    drag = null;
    if (!wasTap || !started || openPanelName) return;
    /* tap on the ground = set a custom destination (raycast) */
    var ndc = new THREE.Vector2(
      (ev.clientX / window.innerWidth) * 2 - 1,
      -(ev.clientY / window.innerHeight) * 2 + 1);
    var ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    var t = -ray.ray.origin.y / ray.ray.direction.y;
    lastTapDebug.rayT = t;
    if (t > 0 && t < 160) {
      var hit = ray.ray.origin.clone().add(ray.ray.direction.clone().multiplyScalar(t));
      lastTapDebug.hit = { x: hit.x, z: hit.z };
      var plan = setPendingDest(hit.x, hit.z); /* preview only — confirm to move */
      lastTapDebug.planOk = plan.ok;
      lastTapDebug.planReason = plan.reason || null;
    }
  });
  canvas.addEventListener('pointercancel', function (ev) {
    if (drag && ev.pointerId === drag.id) drag = null;
  });

  /* ---------------- Virtual joystick (left thumb) ---------------------
     Fine manual movement for tight places. Multi-touch: its own
     pointerId, look drag on the canvas works simultaneously.
     Touching it cancels auto-destination (COMMS says so honestly);
     release = smooth stop through physics decel. */
  var joy = { id: null, x: 0, z: 0 };
  var joyEl = $('#joystick'), joyKnob = $('#joy-knob'), joyLabel = $('#joy-label');
  function joyZoneUI() {
    var zone = sim.manual.zone;
    joyEl.classList.toggle('run', zone === 'run');
    joyEl.classList.toggle('walk', zone === 'walk' || zone === 'slow');
    joyLabel.textContent = zone === 'run' ? 'ركض'
      : zone === 'walk' ? 'مشي' : zone === 'slow' ? 'مشي بطيء' : '';
  }
  function joySet(ev) {
    var r = joyEl.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var dx = ev.clientX - cx, dy = ev.clientY - cy;
    var maxR = 36; /* knob (r28) stays inside base (r64) at full push */
    var d = Math.hypot(dx, dy);
    if (d > maxR) { dx = dx / d * maxR; dy = dy / d * maxR; d = maxR; }
    joyKnob.style.transform = 'translate(calc(-50% + ' + dx + 'px), calc(-50% + ' + dy + 'px))';
    var mag = d / maxR;
    var dead = 0.12;
    if (mag <= dead) { joy.x = 0; joy.z = 0; }
    else {
      var scaled = (mag - dead) / (1 - dead);
      joy.x = dx / maxR / mag * scaled;   /* right + */
      joy.z = -dy / maxR / mag * scaled;  /* up = forward + */
    }
    sim.setManual(joy.x, joy.z);
    joyZoneUI();
    drainEvents(); refreshPathLine(); refreshHint();
  }
  function joyRelease() {
    joy.id = null; joy.x = 0; joy.z = 0;
    joyEl.classList.remove('active');
    joyKnob.style.transform = 'translate(-50%,-50%)';
    sim.setManual(0, 0);
    joyZoneUI();
    refreshHint();
  }
  joyEl.addEventListener('pointerdown', function (ev) {
    if (pcMode || joy.id !== null || !started || openPanelName || layoutEdit.on) return;
    joy.id = ev.pointerId;
    joyEl.classList.add('active');
    try { joyEl.setPointerCapture(ev.pointerId); } catch (e) {}
    ev.preventDefault();
    joySet(ev);
  });
  joyEl.addEventListener('pointermove', function (ev) {
    if (ev.pointerId === joy.id) joySet(ev);
  });
  joyEl.addEventListener('pointerup', function (ev) {
    if (ev.pointerId === joy.id) joyRelease();
  });
  joyEl.addEventListener('pointercancel', function (ev) {
    if (ev.pointerId === joy.id) joyRelease();
  });

  /* ---------------- HUD layout editor (v4) ----------------------------
     Drag any command button / joystick, resize selected 0.7-1.5x,
     reset to default, save persists (fractions of screen so it
     survives size changes) and applies immediately. */
  var layoutEdit = { on: false, work: null, sel: null, drag: null };
  function layoutElements() {
    var els = [{ key: 'joystick', el: joyEl, name: 'عصا الحركة', base: 128, h: 128 }];
    document.querySelectorAll('#command-bar button').forEach(function (b) {
      els.push({ key: b.dataset.panel, el: b,
        name: b.querySelector('span').textContent, base: 76, h: 66 });
    });
    els.push({ key: 'crouch', el: $('#btn-crouch'), name: 'جلوس', base: 76, h: 72 });
    els.push({ key: 'settings', el: $('#btn-settings'), name: 'الإعدادات', base: 46, h: 46 });
    return els;
  }
  function snapshotLayout() {
    var out = {};
    layoutElements().forEach(function (it) {
      var r = it.el.getBoundingClientRect();
      out[it.key] = { fx: r.left / window.innerWidth, fy: r.top / window.innerHeight,
        s: (settings.layout && settings.layout[it.key] && settings.layout[it.key].s) || 1 };
    });
    return out;
  }
  function applyLayout(layout) {
    var bar = $('#command-bar');
    if (!layout) {
      bar.classList.remove('custom-layout');
      layoutElements().forEach(function (it) {
        it.el.style.cssText = '';
        var sp = it.el.querySelector('span'); if (sp) sp.style.fontSize = '';
      });
      joyKnob.style.width = ''; joyKnob.style.height = '';
      return;
    }
    bar.classList.add('custom-layout');
    layoutElements().forEach(function (it) {
      var L2 = layout[it.key]; if (!L2) return;
      /* v10 audit: corrupt layout values (NaN/strings) must fall back,
         never produce NaNpx positions that strand a button */
      var scRaw = +L2.s, fx = +L2.fx, fy = +L2.fy;
      var sc = Math.max(0.7, Math.min(1.5, isFinite(scRaw) && scRaw > 0 ? scRaw : 1));
      var w = it.base * sc;
      var h = (it.h || 66) * sc;
      var x = Math.max(0, Math.min(window.innerWidth - w,
        (isFinite(fx) ? fx : 0) * window.innerWidth));
      var y = Math.max(0, Math.min(window.innerHeight - h,
        (isFinite(fy) ? fy : 0) * window.innerHeight));
      it.el.style.position = 'fixed';
      it.el.style.left = x + 'px'; it.el.style.top = y + 'px';
      it.el.style.right = 'auto'; it.el.style.bottom = 'auto';
      it.el.style.width = w + 'px';
      if (it.key === 'joystick') {
        it.el.style.height = h + 'px';
        joyKnob.style.width = (56 * sc) + 'px';
        joyKnob.style.height = (56 * sc) + 'px';
      } else if (it.key === 'settings') {
        it.el.style.height = h + 'px';
      } else {
        it.el.style.minHeight = h + 'px';
        var sp2 = it.el.querySelector('span');
        if (sp2) sp2.style.fontSize = (14 * sc) + 'px';
      }
    });
  }
  function selectLayoutItem(it) {
    layoutEdit.sel = it;
    layoutElements().forEach(function (o) {
      o.el.classList.toggle('layout-selected', o === it);
    });
    var sc = layoutEdit.work[it.key].s || 1;
    $('#layout-sel').textContent = it.name + ' · ' + sc.toFixed(1) + '×';
  }
  function startLayoutEditor() {
    if (pcMode) return; /* layout editor is phone-only */
    layoutEdit.on = true;
    layoutEdit.work = settings.layout
      ? JSON.parse(JSON.stringify(settings.layout)) : snapshotLayout();
    var snapNow = snapshotLayout();
    layoutElements().forEach(function (it) {
      if (!layoutEdit.work[it.key]) layoutEdit.work[it.key] = snapNow[it.key];
    });
    applyLayout(layoutEdit.work);
    document.body.classList.add('layout-editing');
    $('#layout-editor').hidden = false;
    selectLayoutItem(layoutElements()[3]); /* MOVE preselected */
    toast('اسحب أي زر أو العصا أو الجلوس أو الترس، وكبّر أو صغّر بـ + و −');
  }
  function endLayoutEditor() {
    layoutEdit.on = false; layoutEdit.drag = null;
    document.body.classList.remove('layout-editing');
    layoutElements().forEach(function (o) { o.el.classList.remove('layout-selected'); });
    $('#layout-editor').hidden = true;
  }
  layoutElements().forEach(function (it) {
    it.el.addEventListener('pointerdown', function (ev) {
      if (!layoutEdit.on) return;
      ev.preventDefault(); ev.stopPropagation();
      selectLayoutItem(it);
      var r = it.el.getBoundingClientRect();
      layoutEdit.drag = { it: it, id: ev.pointerId,
        ox: ev.clientX - r.left, oy: ev.clientY - r.top };
      try { it.el.setPointerCapture(ev.pointerId); } catch (e) {}
    }, true);
    it.el.addEventListener('pointermove', function (ev) {
      var d = layoutEdit.drag;
      if (!layoutEdit.on || !d || d.it !== it || ev.pointerId !== d.id) return;
      var L3 = layoutEdit.work[it.key];
      L3.fx = (ev.clientX - d.ox) / window.innerWidth;
      L3.fy = (ev.clientY - d.oy) / window.innerHeight;
      applyLayout(layoutEdit.work);
    }, true);
    it.el.addEventListener('pointerup', function (ev) {
      if (layoutEdit.drag && ev.pointerId === layoutEdit.drag.id) layoutEdit.drag = null;
    }, true);
    it.el.addEventListener('click', function (ev) {
      if (layoutEdit.on) { ev.preventDefault(); ev.stopPropagation(); }
    }, true);
  });
  function resizeSelected(delta) {
    if (!layoutEdit.sel) return;
    var L4 = layoutEdit.work[layoutEdit.sel.key];
    L4.s = Math.round(Math.max(0.7, Math.min(1.5, (L4.s || 1) + delta)) * 10) / 10;
    applyLayout(layoutEdit.work);
    selectLayoutItem(layoutEdit.sel);
  }
  $('#layout-plus').addEventListener('click', function () { resizeSelected(0.1); });
  $('#layout-minus').addEventListener('click', function () { resizeSelected(-0.1); });
  $('#layout-save').addEventListener('click', function () {
    settings.layout = layoutEdit.work;
    save();
    applyLayout(settings.layout);
    endLayoutEditor();
    toast('حُفظ ترتيب الأزرار');
  });
  $('#layout-cancel').addEventListener('click', function () {
    applyLayout(settings.layout);
    endLayoutEditor();
  });
  $('#layout-reset').addEventListener('click', function () {
    settings.layout = null;
    save();
    layoutEdit.work = null;
    applyLayout(null);
    endLayoutEditor();
    toast('رجع ترتيب الأزرار الافتراضي');
  });

  /* ---------------- Gyroscope aim (v4, OFF by default) ----------------
     Relative mode: incremental alpha/beta deltas add to look, so no
     compass drift fights the touch drag; drag + calibrate re-baseline
     (next sensor event is captured, not applied). HTTPS required by
     the platform; permission requested from the toggle tap where the
     API exists (iOS/new Chrome), Android Chrome fires directly. */
  var gyro = { active: false, rebase: true };
  var gyroFilter = L.createGyroFilter();
  function gyroHandler(e) {
    /* v7: beta+gamma are the real axes upright; alpha (compass) may
       be null/stuck and must not block yaw — logic handles null. */
    if (e.beta == null || e.gamma == null) return;
    if (gyro.rebase) { gyroFilter.rebase(); gyro.rebase = false; }
    var nowMs = (typeof e.timeStamp === 'number' && e.timeStamp > 0)
      ? e.timeStamp : performance.now();
    var apply = started && !openPanelName && !inspect.on;
    var d = gyroFilter.push(e.alpha, e.beta, e.gamma, nowMs,
      settings.gyroSensYaw, settings.gyroSensPitch, apply,
      settings.gyroInvertYaw, settings.gyroInvertPitch);
    if (!apply || (d.dyaw === 0 && d.dpitch === 0)) return;
    lookAnim = null;
    look.yaw += d.dyaw;      /* v8: sign per عكس أفقيًا toggle (default flipped vs v7) */
    look.pitch += d.dpitch;  /* v8: sign per عكس عموديًا toggle (default v7) */
    look.pitch = Math.max(-1.40, Math.min(1.22, look.pitch));
  }
  function gyroStart() {
    if (gyro.active) return;
    gyro.active = true;
    gyro.rebase = true;
    window.addEventListener('deviceorientation', gyroHandler);
  }
  function gyroStop() {
    gyro.active = false;
    gyroFilter.rebase();
    window.removeEventListener('deviceorientation', gyroHandler);
  }
  function gyroUnavailable(msg) {
    settings.gyroOn = false;
    gyroStop();
    save();
    toast(msg, 4200);
    if (openPanelName === 'pause') renderPanel('pause');
  }
  function enableGyro() {
    if (pcMode) return; /* gyro never runs in PC mode */
    if (typeof window.DeviceOrientationEvent === 'undefined') {
      gyroUnavailable('الجيروسكوب غير متاح في هذا المتصفح — النظر بالإصبع يعمل كالمعتاد');
      return;
    }
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission().then(function (res) {
        if (res === 'granted') { gyroStart(); toast('الجيروسكوب يعمل — حرّك هاتفك للنظر'); }
        else gyroUnavailable('رفض المتصفح إذن الجيروسكوب — فعّله من إعدادات الموقع أو العب بالإصبع');
      }).catch(function () {
        gyroUnavailable('تعذّر طلب إذن الجيروسكوب — النظر بالإصبع يعمل كالمعتاد');
      });
    } else {
      gyroStart();
      toast('الجيروسكوب يعمل — حرّك هاتفك للنظر');
    }
  }


  /* ---------------- v11 PC MODE: mouse + keyboard --------------------
     Registered ONLY in PC mode — phone mode has zero PC listeners.
     Real PC FPS conventions: click = Pointer Lock mouse look (raw
     movementX/Y), WASD-position cluster (ZQSD labels on AZERTY via
     e.code + layout map), Shift run, C crouch toggle (Ctrl avoided:
     Ctrl+Z/W are browser shortcuts and forward is Z on AZERTY),
     Alt hold / CapsLock toggle slow walk, panel keys, H help.
     Space is deliberately unbound: no fake jump. */
  var pcKeys = { forward: false, back: false, left: false, right: false };
  var pcRun = false, pcSlowHold = false, pcSlowToggle = false;
  var pcCrouchToggle = false, pcLocked = false, pcLockWanted = false;
  var pcMoveLabels = { forward: 'W', left: 'A', back: 'S', right: 'D' };
  function pcSlow() { return pcSlowHold || pcSlowToggle; }
  function pcApplyMove() {
    if (!pcMode) return;
    var v = L.pcMoveVector(pcKeys,
      { run: pcRun, slow: pcSlow(), crouched: sim.crouched });
    sim.setManual(v.x, v.z, 'pc');
    drainEvents(); refreshPathLine(); refreshHint();
  }
  function pcClearKeys() {
    pcKeys.forward = pcKeys.back = pcKeys.left = pcKeys.right = false;
    pcRun = false; pcSlowHold = false;
    if (started && sim.mode === 'manual') sim.setManual(0, 0, 'pc');
    refreshHint();
  }
  function pcSyncCrouch() {
    sim.setCrouch(pcCrouchToggle);
    syncCrouchButton(); drainEvents(); refreshHint(); save();
    pcApplyMove(); /* speed cap changes with crouch */
  }
  function pcRefreshPrompt() {
    var el = $('#pc-lock-prompt');
    if (!el) return;
    el.hidden = !(pcMode && started && !pcLocked && !openPanelName &&
      !inspect.on && $('#tutorial').hidden && $('#report').hidden);
  }
  function pcExitLock() {
    pcLockWanted = false;
    if (document.pointerLockElement) {
      try { document.exitPointerLock(); } catch (e) {}
    }
    pcLocked = false;
    pcRefreshPrompt();
  }
  function pcRequestLock() {
    if (!pcMode || !started || openPanelName || inspect.on) return;
    if (document.pointerLockElement === canvas) return;
    pcLockWanted = true;
    try {
      var r = canvas.requestPointerLock({ unadjustedMovement: true });
      if (r && r.catch) r.catch(function () {
        try {
          var r2 = canvas.requestPointerLock();
          if (r2 && r2.catch) r2.catch(function () { pcLockFailed(); });
        } catch (e2) { pcLockFailed(); }
      });
    } catch (e) {
      try {
        var r3 = canvas.requestPointerLock();
        if (r3 && r3.catch) r3.catch(function () { pcLockFailed(); });
      } catch (e3) { pcLockFailed(); }
    }
  }
  function pcLockFailed() {
    pcLockWanted = false; pcLocked = false;
    toast('تعذّر قفل الماوس في هذا المتصفح — انقر على الشاشة للمحاولة من جديد', 4200);
    pcRefreshPrompt();
  }
  function pcMouseLook(dx, dy) {
    var d = L.mouseLookDelta(dx, dy, settings.mouseSens, settings.mouseInvertY);
    lookAnim = null;
    look.yaw += d.dyaw;
    look.pitch = Math.max(-1.40, Math.min(1.22, look.pitch + d.dpitch));
  }
  function pcGroundPointCentre() {
    var ray = new THREE.Raycaster();
    ray.setFromCamera(new THREE.Vector2(0, 0), camera);
    if (ray.ray.direction.y >= -0.02) return null;
    var t = -ray.ray.origin.y / ray.ray.direction.y;
    if (!(t > 0 && t < 160)) return null;
    var hit = ray.ray.origin.clone()
      .add(ray.ray.direction.clone().multiplyScalar(t));
    return { x: hit.x, z: hit.z };
  }
  function pcConfirmPending() {
    if (!pendingDest) return false;
    var d = pendingDest;
    clearPendingDest(); click();
    issueMove(d.x, d.z, 'نقطة محددة');
    return true;
  }
  if (pcMode) {
    if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
      navigator.keyboard.getLayoutMap().then(function (map) {
        [['KeyW', 'forward'], ['KeyA', 'left'],
         ['KeyS', 'back'], ['KeyD', 'right']].forEach(function (pair) {
          var label = map.get(pair[0]);
          if (label) pcMoveLabels[pair[1]] = label.toUpperCase();
        });
        pcApplyKeyLabels();
      }).catch(function () {});
    }
    document.addEventListener('pointerlockchange', function () {
      pcLocked = document.pointerLockElement === canvas;
      if (!pcLocked) pcLockWanted = false;
      pcRefreshPrompt(); refreshHint();
    });
    document.addEventListener('pointerlockerror', function () { pcLockFailed(); });
    document.addEventListener('mousemove', function (ev) {
      if (!pcLocked || !started || openPanelName || inspect.on) return;
      pcMouseLook(ev.movementX || 0, ev.movementY || 0);
    });
    canvas.addEventListener('mousedown', function (ev) {
      if (!started || openPanelName || inspect.on) return;
      if (!pcLocked) { if (ev.button === 0) pcRequestLock(); return; }
      if (ev.button === 0) {
        var hit = pcGroundPointCentre();
        if (hit) setPendingDest(hit.x, hit.z);
        else toast('وجّه نظرك للأرض أولًا لتحديد وجهة', 2600);
      } else if (ev.button === 2) {
        if (pendingDest) { clearPendingDest(); click(); }
      }
    });
    $('#pc-lock-prompt').addEventListener('mousedown', function (ev) {
      ev.preventDefault(); pcRequestLock();
    });
    document.addEventListener('contextmenu', function (ev) {
      if (started) ev.preventDefault();
    });
    document.addEventListener('wheel', function (ev) {
      if (!started || openPanelName || inspect.on || !pcLocked) return;
      ev.preventDefault();
      settings.pcFov = Math.max(70, Math.min(100,
        settings.pcFov + (ev.deltaY < 0 ? 2 : -2)));
      camera.fov = settings.pcFov;
      camera.updateProjectionMatrix();
      save();
      toast('توسيع الرؤية: ' + settings.pcFov.toFixed(0) + '°', 1200);
    }, { passive: false });
    window.addEventListener('blur', pcClearKeys);
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pcClearKeys();
    });
    document.addEventListener('keydown', function (ev) {
      var act = L.pcKeyAction(ev.code, ev.key);
      var typing = ev.target && (ev.target.tagName === 'INPUT' &&
        ev.target.type !== 'range');
      if (typing) return;
      if (!started) {
        if (act === 'confirm' || ev.code === 'Space') {
          ev.preventDefault(); startGame();
        }
        return;
      }
      if (!$('#tutorial').hidden) {
        if (act === 'confirm' || act === 'escape' || act === 'help' ||
            ev.code === 'Space') {
          ev.preventDefault(); $('#btn-tutorial-done').click();
        }
        return;
      }
      if (!$('#report').hidden) {
        if (act === 'escape' || act === 'confirm') {
          ev.preventDefault(); $('#report').hidden = true; pcRefreshPrompt();
        }
        return;
      }
      var gameKey = act || ev.code === 'Space' ||
        ev.code.indexOf('Arrow') === 0;
      if (gameKey) ev.preventDefault();
      if (!act) return;
      if (act === 'forward' || act === 'back' ||
          act === 'left' || act === 'right') {
        if (openPanelName || inspect.on) return;
        if (!pcKeys[act]) { pcKeys[act] = true; pcApplyMove(); }
        return;
      }
      if (act === 'run') {
        if (openPanelName || inspect.on) return;
        if (!pcRun) { pcRun = true; pcApplyMove(); }
        return;
      }
      if (act === 'slow') {
        if (openPanelName || inspect.on) return;
        if (!pcSlowHold) { pcSlowHold = true; pcApplyMove(); }
        return;
      }
      if (ev.repeat) return;
      if (act === 'slow-toggle') {
        pcSlowToggle = !pcSlowToggle;
        toast('المشي البطيء: ' + (pcSlowToggle ? 'يعمل' : 'متوقف'), 1600);
        pcApplyMove();
      } else if (act === 'crouch') {
        if (openPanelName || inspect.on) return;
        pcCrouchToggle = !pcCrouchToggle;
        click(); pcSyncCrouch();
      } else if (act === 'confirm') {
        if (pendingDest && !openPanelName) pcConfirmPending();
      } else if (act === 'cancel') {
        if (pendingDest) { clearPendingDest(); click(); }
      } else if (act === 'escape') {
        if (inspect.on) { setInspect(false); pcRefreshPrompt(); }
        else if (openPanelName) closePanel();
        else if (!pcLocked) openPanel('pause');
      } else if (act === 'help') {
        pcClearKeys(); pcExitLock(); closePanel(); showTutorial();
      } else if (['team', 'command', 'move', 'map', 'objectives',
                  'comms', 'pause'].indexOf(act) >= 0) {
        openPanel(act);
      }
    });
    document.addEventListener('keyup', function (ev) {
      var act = L.pcKeyAction(ev.code, ev.key);
      if (!act) return;
      if (act === 'forward' || act === 'back' ||
          act === 'left' || act === 'right') {
        if (pcKeys[act]) { pcKeys[act] = false; pcApplyMove(); }
      } else if (act === 'run') {
        if (pcRun) { pcRun = false; pcApplyMove(); }
      } else if (act === 'slow') {
        if (pcSlowHold) { pcSlowHold = false; pcApplyMove(); }
      }
    });
  }
  function pcApplyKeyLabels() {
    var order = pcMoveLabels.forward + ' ' + pcMoveLabels.left + ' ' +
      pcMoveLabels.back + ' ' + pcMoveLabels.right;
    var el = $('#pc-move-keys'); if (el) el.textContent = order;
    [['#kb-fwd', 'forward'], ['#kb-left', 'left'],
     ['#kb-back', 'back'], ['#kb-right', 'right']].forEach(function (pair) {
      var k = $(pair[0]); if (k) k.textContent = pcMoveLabels[pair[1]];
    });
  }
  function pcHelpHTML() {
    var mv = pcMoveLabels;
    function row(k, ar) {
      return '<div><kbd>' + k + '</kbd><span>' + ar + '</span></div>';
    }
    return '<div class="pc-help-grid">' +
      row(mv.forward + mv.left + mv.back + mv.right + ' / الأسهم', 'الحركة') +
      row('الماوس', 'النظر (انقر لقفل الماوس)') +
      row('Shift', 'الركض (للأمام)') +
      row('C', 'الجلوس / الوقوف') +
      row('Alt / Caps', 'مشي بطيء') +
      row('نقر أيسر', 'تحديد وجهة عند علامة التصويب') +
      row('Enter', 'تأكيد الوجهة') +
      row('نقر أيمن', 'إلغاء الوجهة') +
      row('F', 'قائمة التحرك') + row('M', 'الخريطة') +
      row('G', 'الأوامر') + row('T', 'الفريق') +
      row('O / Tab', 'الأهداف') + row('B', 'الاتصال') +
      row('P / Esc', 'الإعدادات') + row('H', 'هذه القائمة') +
      row('عجلة الماوس', 'توسيع الرؤية') +
      row('Esc', 'تحرير الماوس') +
      '</div><p class="info-line">على لوحة AZERTY الحركة بـ ' +
      mv.forward + mv.left + mv.back + mv.right +
      ' (نفس أماكن WASD). كل مفتاح هنا يعمل فعليًا.</p>';
  }

  /* ---------------- Compass + HUD ------------------------------------- */
  var compassCtx = $('#compass').getContext('2d');
  function bearingDeg() {
    var h = look.yaw;
    var deg = Math.atan2(Math.sin(h), -Math.cos(h)) * 180 / Math.PI;
    return (deg + 360) % 360;
  }
  function drawCompass() {
    var cv = $('#compass'), ctx = compassCtx;
    var W = cv.width, H = cv.height, cx = W / 2;
    ctx.clearRect(0, 0, W, H);
    var bear = bearingDeg();
    var pxPerDeg = W / 110;
    ctx.textAlign = 'center';
    var labels = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    for (var d = -60; d <= 60; d += 5) {
      var deg = Math.round((bear + d) / 5) * 5;
      var off = ((deg - bear + 540) % 360) - 180;
      var x = cx + off * pxPerDeg;
      var norm = ((deg % 360) + 360) % 360;
      if (labels[norm]) {
        ctx.fillStyle = norm === 0 ? '#ffd98a' : '#cfe0f4';
        ctx.font = '900 21px system-ui,sans-serif';
        ctx.fillText(labels[norm], x, 27);
      } else {
        ctx.fillStyle = 'rgba(180,205,230,.55)';
        ctx.fillRect(x - 1, norm % 30 === 0 ? 14 : 20, 2, norm % 30 === 0 ? 16 : 10);
      }
    }
    ctx.fillStyle = '#7fd08a';
    ctx.beginPath(); ctx.moveTo(cx - 7, 2); ctx.lineTo(cx + 7, 2); ctx.lineTo(cx, 12); ctx.closePath(); ctx.fill();
    /* movement-direction marker: green arrow, clamped to compass edge */
    if (sim.mode === 'moving' || sim.mode === 'halted') {
      var mDeg = (Math.atan2(Math.sin(sim.heading), -Math.cos(sim.heading)) * 180 / Math.PI + 360) % 360;
      var mOff = ((mDeg - bear + 540) % 360) - 180;
      var mClamped = Math.max(-54, Math.min(54, mOff));
      var mx = cx + mClamped * pxPerDeg;
      ctx.fillStyle = '#9fd08a';
      ctx.save(); ctx.translate(mx, 36);
      if (mOff > 54) ctx.rotate(Math.PI / 2); else if (mOff < -54) ctx.rotate(-Math.PI / 2);
      ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(5, 5); ctx.lineTo(-5, 5); ctx.closePath(); ctx.fill();
      ctx.restore();
    }
    var obj = sim.currentObjective();
    if (obj) {
      var oh = Math.atan2(obj.x - sim.pos.x, obj.z - sim.pos.z);
      var oDeg = (Math.atan2(Math.sin(oh), -Math.cos(oh)) * 180 / Math.PI + 360) % 360;
      var oOff = ((oDeg - bear + 540) % 360) - 180;
      if (Math.abs(oOff) < 55) {
        ctx.fillStyle = '#5ea8e6';
        var ox = cx + oOff * pxPerDeg;
        ctx.save(); ctx.translate(ox, 36); ctx.rotate(Math.PI / 4); ctx.fillRect(-4, -4, 8, 8); ctx.restore();
      }
    }
  }
  var fpsNow = 0;
  function refreshHUD() {
    $('#chip-status').textContent = statusText();
    $('#chip-coords').textContent = 'X ' + sim.pos.x.toFixed(0) + ' · Z ' + sim.pos.z.toFixed(0);
    $('#chip-speed').textContent = sim.speed.toFixed(1) + ' m/s';
    $('#chip-clock').textContent = fmtClock(sim.clock);
    $('#chip-fps').textContent = fpsNow.toFixed(0) + ' FPS';
    var locoArrows = { 'forward': '↑', 'forward-left': '↖', 'forward-right': '↗',
      'strafe-left': '←', 'strafe-right': '→', 'back-left': '↙', 'back-right': '↘',
      'backpedal': '↓', 'idle': '·' };
    $('#chip-loco').textContent =
      (locoArrows[sim.locomotion.state] || '↑') + ' ' + sim.locomotion.labelAr;
    var obj = sim.currentObjective();
    if (obj) {
      $('#objective-text').textContent = obj.name;
      $('#objective-dist').textContent = L.dist(sim.pos.x, sim.pos.z, obj.x, obj.z).toFixed(0) + ' m';
      objMarker.visible = true;
      objMarker.position.set(obj.x, L.groundHeightAt(obj.x, obj.z) + 2.6 + Math.sin(performance.now() / 480) * 0.3, obj.z);
    } else {
      $('#objective-text').textContent = 'اكتملت جميع الأهداف';
      $('#objective-dist').textContent = '';
      objMarker.visible = false;
    }
  }

  /* ---------------- Hint line + tutorial ------------------------------ */
  var hintFlash = null; // {text, until} transient truthful guidance
  var PANEL_HINTS = {
    move: 'اختر وجهة من القائمة واضغط «اذهب» — القائد يمشي لها وحده',
    command: 'اختر أمرًا: توجيه النظر، إيقاف، استئناف، أو السرعة',
    map: 'انقر على الخريطة في المكان اللي تريد القائد يروح له',
    team: 'هذا فريقك — اضغط أي زر تحت للرجوع للعب',
    objectives: 'أهدافك بالترتيب — الهدف الحالي مضيء بالأزرق',
    comms: 'تقارير العملية — اضغط أي زر تحت للرجوع للعب',
    pause: 'الإعدادات مفتوحة والعملية متوقفة — اضغط «استئناف العملية» للمتابعة'
  };
  function hintText() {
    if (!started) return '';
    if (pendingDest) return pcMode
      ? 'حددت وجهة — Enter للتأكيد أو النقر الأيمن للإلغاء'
      : 'حددت وجهة — اضغط «اذهب هنا» للتأكيد أو «إلغاء»';
    if (openPanelName && PANEL_HINTS[openPanelName]) return PANEL_HINTS[openPanelName];
    if (hintFlash && performance.now() < hintFlash.until) return hintFlash.text;
    if (sim.paused) return pcMode
      ? 'متوقف مؤقتًا — P أو Esc للإعدادات ثم «استئناف العملية»'
      : 'متوقف مؤقتًا — افتح ترس الإعدادات فوق يسار ثم «استئناف العملية»';
    if (sim.mode === 'manual') {
      if (pcMode) return sim.crouched
        ? 'تمشي جالسًا — اترك مفاتيح الحركة للوقوف، وC للقيام'
        : sim.manual.running
          ? 'ركض — اترك Shift للمشي'
          : 'مشي — Shift للركض، وC للجلوس';
      return sim.crouched
        ? 'تمشي جالسًا — اترك العصا للوقوف، و«جلوس» للقيام'
        : sim.manual.running
          ? 'ركض — خفّف دفع العصا للمشي، واتركها للوقوف'
          : 'مشي — ادفع العصا للآخر للركض، واتركها للوقوف';
    }
    if (sim.mode === 'moving')
      return 'القائد يتحرك' + (sim.crouched ? ' جالسًا' : '') + ' نحو ' +
        (sim.destination ? sim.destination.name : 'الوجهة') +
        (pcMode ? ' — حرّك الماوس للنظر، وأي مفتاح حركة يلغي الأمر'
                : ' — اسحب للنظر');
    if (sim.mode === 'halted') return pcMode
      ? 'القائد متوقف — G ثم «استئناف التحرك»'
      : 'القائد متوقف — اضغط «أوامر» ثم «استئناف التحرك»';
    if (sim.crouched) return pcMode
      ? 'جالس — مفاتيح الحركة للمشي جالسًا، وC للوقوف'
      : 'جالس — العصا للمشي جالسًا، أو «تحرّك» لوجهة، و«جلوس» للوقوف';
    if (sim.missionDone) return pcMode
      ? 'اكتملت العملية — F لوجهة جديدة أو أعد من الأهداف O'
      : 'اكتملت العملية — تحرّك بحرية بـ«تحرّك» أو أعد من «الأهداف»';
    var obj = sim.currentObjective();
    if (pcMode && !pcLocked) return 'انقر للتحكم بالماوس — ' +
      pcMoveLabels.forward + pcMoveLabels.left + pcMoveLabels.back +
      pcMoveLabels.right + ' للحركة وH لكل المفاتيح';
    return pcMode
      ? pcMoveLabels.forward + pcMoveLabels.left + pcMoveLabels.back +
        pcMoveLabels.right + ' للحركة، Shift ركض، نقر أيسر لوجهة، F للقائمة'
      : '«تحرّك» لوجهة، أو العصا اليسرى (ادفعها للآخر للركض)، و«جلوس» تحت يمين';
  }
  function refreshHint() {
    var el = $('#hint');
    if (!started) { el.hidden = true; return; }
    el.hidden = false;
    var t = hintText();
    if ($('#hint-text').textContent !== t) $('#hint-text').textContent = t;
  }
  function showTutorial() {
    if (pcMode) {
      var card = $('#tutorial .tut-card');
      card.querySelector('.brief-logo').textContent = 'المفاتيح والتحكم — بيسي';
      card.querySelector('.tut-steps').innerHTML = pcHelpHTML();
      $('#btn-tutorial-done').textContent = 'فهمت، ابدأ';
    }
    $('#tutorial').hidden = false;
    if (pcMode) pcRefreshPrompt();
  }
  $('#btn-tutorial-done').addEventListener('click', function () {
    $('#tutorial').hidden = true;
    settings.tutorialSeen = true;
    save(); click(); refreshHint();
    if (pcMode) pcRefreshPrompt();
  });

  /* ---------------- Events from simulation ---------------------------- */
  var reportShown = false;
  function drainEvents() {
    while (sim.events.length) {
      var e = sim.events.shift();
      pushComms(e);
      if (e.type === 'arrived') { toast('وصلنا: ' + e.message.replace('وصلنا: ', '')); save(); }
      else if (e.type === 'order-rejected') toast(e.message, 3800);
      else if (e.type === 'objective') {
        toast(e.message); save();
        var nextObj = sim.currentObjective();
        hintFlash = { until: performance.now() + 9000,
          text: nextObj ? 'أحسنت، وصلت — الهدف التالي: ' + nextObj.name + '. اضغط «تحرّك» واختر وجهة'
                        : 'أحسنت — اكتملت جميع الأهداف' };
      }
      else if (e.type === 'mission-complete') {
        save();
        if (!reportShown) { reportShown = true; setTimeout(showReport, 700); }
      }
      if (e.type === 'order' || e.type === 'arrived' || e.type === 'halt' || e.type === 'resume')
        refreshPathLine();
    }
  }
  function showReport() {
    var rows = '';
    L.OBJECTIVES.forEach(function (o, i) {
      rows += '<div><span>' + o.name + '</span><b>' + fmtClock(sim.objectiveTimes[i] || 0) + '</b></div>';
    });
    rows += '<div><span>الوقت الكلي</span><b>' + fmtClock(sim.clock) + '</b></div>';
    rows += '<div><span>المسافة المقطوعة</span><b>' + sim.stats.distanceWalked.toFixed(0) + 'م</b></div>';
    rows += '<div><span>أوامر منفذة / مرفوضة</span><b dir="ltr">' + sim.stats.ordersIssued +
      ' / ' + sim.stats.ordersRejected + '</b></div>';
    $('#report-rows').innerHTML = rows;
    $('#report').hidden = false;
  }
  $('#btn-report-close').addEventListener('click', function () { $('#report').hidden = true; });
  $('#btn-report-restart').addEventListener('click', function () {
    $('#report').hidden = true;
    reportShown = false;
    sim.restart(); comms = []; syncCrouchButton(); refreshPathLine(); save();
  });

  /* ---------------- Start --------------------------------------------- */
  if (saved && saved.sim && (saved.sim.objectiveIndex > 0 || saved.sim.clock > 5)) {
    $('#btn-start').textContent = 'متابعة العملية';
    $('#btn-reset-save').hidden = false;
  }
  $('#btn-reset-save').addEventListener('click', function () {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    sim.restart(); gait.reset(sim.pos, look.yaw); comms = []; reportShown = false;
    $('#btn-start').textContent = 'بدء العملية';
    $('#btn-reset-save').hidden = true;
    toast('بدأنا من الصفر');
  });
  function startGame() {
    if (started) return;
    started = true;
    $('#briefing').hidden = true;
    $('#hud').hidden = false;
    $('#command-bar').hidden = false;
    $('#crosshair').hidden = false;
    if (pcMode) {
      $('#pc-keybar').hidden = false;
    } else {
      $('#joystick').hidden = false;
      $('#btn-crouch').hidden = false;
    }
    $('#btn-settings').hidden = false;
    syncCrouchButton();
    if (!pcMode) applyLayout(settings.layout);
    refreshHint();
    if (!settings.tutorialSeen) showTutorial();
    ensureAudio(); click();
    if (settings.gyroOn && !pcMode) enableGyro();
    if (pcMode) pcRefreshPrompt();
    sim.emit('info', pcMode
      ? 'العملية بدأت — انقر للتحكم بالماوس، أو F لوجهة، أو M للخريطة'
      : 'العملية بدأت — القائد في الميدان. اختر وجهة من MOVE أو الخريطة أو انقر على الأرض');
    drainEvents();
  }
  $('#btn-start').addEventListener('click', startGame);
  if (pcMode) {
    var briefRows = document.querySelectorAll('#briefing .brief-rows > div b');
    if (briefRows[3]) briefRows[3].textContent =
      'ماوس وكيبورد: انقر لقفل الماوس، WASD/ZQSD للحركة، Shift ركض، C جلوس، H للمفاتيح';
    pcApplyKeyLabels();
  }

  /* ---------------- Main loop ----------------------------------------- */
  var lastT = performance.now(), hudAt = 0, saveAt = 0;
  var lastDrawCalls = 0, lastTriangles = 0;
  var frameTimes = [];
  var qualityFrames = 0, qualityAccum = 0;
  /* v5 fixed-timestep accumulator + render interpolation (anti-tremor):
     physics always steps exactly 1/60; rendering interpolates between
     the last two physics states by alpha. Variable-dt stepping made
     apparent speed oscillate +-45% frame-to-frame on real pacing. */
  var simAccum = 0, simAlpha = 1, FIXED_STEP = 1 / 60;
  function applyQuality() { resize(); } /* pixel-ratio steps only */
  function loop(now) {
    requestAnimationFrame(loop);
    var frameMs = now - lastT;
    lastT = now;
    /* v10 audit: clamp both ends — negative/NaN frame time must not
       drive the accumulator or render alpha below zero */
    var dt = isFinite(frameMs) ? Math.max(0, Math.min(frameMs / 1000, 0.25)) : 0;
    if (started) {
      frameTimes.push(frameMs);
      if (frameTimes.length > 600) frameTimes.shift();
      fpsNow = fpsNow * 0.92 + (1000 / Math.max(frameMs, 0.01)) * 0.08;
      /* adaptive quality: protect frame pacing, step down only */
      qualityFrames++; qualityAccum += frameMs;
      if (qualityAccum >= 2500 && qualityFrames >= 20) {
        var avg = qualityAccum / qualityFrames;
        qualityFrames = 0; qualityAccum = 0;
        if (avg > 27 && qualityStep < QUALITY.length - 1) {
          qualityStep++;
          applyQuality();
          pushComms({ type: 'info', t: sim.clock,
            message: 'خُفّضت جودة العرض إلى «' + QUALITY[qualityStep].label + '» لحماية السلاسة' });
        }
      }
      /* fixed 1/60 steps only; leftover time becomes render alpha.
         Clamp accum so a hitch never spirals into catch-up steps. */
      simAccum = Math.min(simAccum + dt, 0.25);
      var guard = 0;
      while (simAccum >= FIXED_STEP && guard++ < 16) {
        sim.setFacing(renderLook.yaw); /* body facing = camera yaw */
        sim.update(FIXED_STEP);
        simAccum -= FIXED_STEP;
      }
      simAlpha = sim.paused ? 1 : Math.max(0, Math.min(1, simAccum / FIXED_STEP));
      drainEvents();
      /* NO automatic camera movement: yaw/pitch change only from the
         user's drag or the manual face-heading animation below. */
      if (lookAnim) {
        lookAnim.t += dt;
        var k = Math.min(lookAnim.t / lookAnim.dur, 1);
        var ease = 1 - Math.pow(1 - k, 3);
        look.yaw = lookAnim.from + lookAnim.delta * ease;
        if (k >= 1) lookAnim = null;
      }
      if (now - hudAt > 120) { hudAt = now; refreshHUD(); drawCompass(); refreshHint(); if (openPanelName === 'map') drawMap(); }
      if (now - saveAt > 4000) { saveAt = now; save(); }
    }
    /* rendered look follows input target fast + smooth (see renderLook) */
    var kLook = 1 - Math.exp(-Math.max(dt, 0.0001) / 0.014);
    var dYaw = angleWrap(look.yaw - renderLook.yaw);
    renderLook.yaw += dYaw * kLook;
    renderLook.pitch += (look.pitch - renderLook.pitch) * kLook;
    if (Math.abs(angleWrap(look.yaw - renderLook.yaw)) < 0.0002) renderLook.yaw = look.yaw;
    if (Math.abs(look.pitch - renderLook.pitch) < 0.0002) renderLook.pitch = look.pitch;
    renderPosCur = sim.renderPos(started ? simAlpha : 1);
    updateCharacter(started && !sim.paused ? dt : 0.0001, renderPosCur);
    /* camera: first-person in the head (head hidden via layer 2),
       body/weapon visible looking down; or inspection orbit.
       Crosshair = exact screen centre = this camera ray. */
    if (inspect.on) {
      var ia = inspect.angle;
      camera.position.set(
        renderPosCur.x + Math.sin(ia) * inspect.dist,
        renderPosCur.y + inspect.height,
        renderPosCur.z + Math.cos(ia) * inspect.dist);
      camera.lookAt(renderPosCur.x, renderPosCur.y + 0.95 - 0.34 * sim.crouchK, renderPosCur.z);
    } else {
      var yaw = renderLook.yaw;
      var eyeY = renderPosCur.y + sim.eyeHeight() + smoothBob * 0.22 * (1 - 0.5 * sim.crouchK); /* v5 calmer head, v6 crouch eye */
      var camX = renderPosCur.x + Math.sin(yaw) * 0.08;
      var camZ = renderPosCur.z + Math.cos(yaw) * 0.08;
      /* camera collision: keep the eye out of obstacle AABBs */
      var eye = { x: camX, z: camZ };
      L.resolveCollision(eye, 0.16);
      camX = eye.x; camZ = eye.z;
      camera.position.set(camX, eyeY, camZ);
      camera.lookAt(
        camX + Math.sin(yaw) * Math.cos(renderLook.pitch),
        eyeY + Math.sin(renderLook.pitch),
        camZ + Math.cos(yaw) * Math.cos(renderLook.pitch));
    }
    objMarker.rotation.y += dt * 1.6;
    var pulse = 1 + Math.sin(now / 260) * 0.16;
    destRing.scale.set(pulse, pulse, 1);
    /* beams fade out when close so they never fill the screen */
    if (destMarker.visible) {
      var dd = Math.hypot(destMarker.position.x - sim.pos.x, destMarker.position.z - sim.pos.z);
      destBeam.material.opacity = 0.4 * Math.max(0, Math.min(1, (dd - 2.5) / 5));
    }
    if (previewMarker.visible) {
      previewRing.scale.set(pulse, pulse, 1);
      var pd = Math.hypot(previewMarker.position.x - sim.pos.x, previewMarker.position.z - sim.pos.z);
      previewBeam.material.opacity = 0.45 * Math.max(0, Math.min(1, (pd - 2) / 4));
    }
    beacon.material.emissiveIntensity = (Math.sin(now / 420) > 0.55) ? 2.6 : 0.15;
    renderer.render(scene, camera);
    lastDrawCalls = renderer.info.render.calls;
    lastTriangles = renderer.info.render.triangles;
  }
  requestAnimationFrame(loop);
  refreshPathLine();

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* PWA optional */ });
  }

  /* Project weapon optic/muzzle to screen px (QA: crosshair alignment).
     Crosshair centre must be the exact viewport centre; ready optic
     sits just right of it, muzzle line converging toward it. */
  var _projV = new THREE.Vector3();
  function projectLocal(x, y, z) {
    character.weapon.updateWorldMatrix(true, false);
    _projV.set(x, y, z);
    character.weapon.localToWorld(_projV);
    _projV.project(camera);
    return { x: (_projV.x * 0.5 + 0.5) * window.innerWidth,
             y: (-_projV.y * 0.5 + 0.5) * window.innerHeight };
  }
  function weaponScreen() {
    return { optic: projectLocal(0, 0.165, 0.03),
             muzzle: projectLocal(0, 0.012, 0.85) };
  }
  function crosshairCenter() {
    var r = $('#crosshair').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2,
             vw: window.innerWidth, vh: window.innerHeight };
  }

  /* QA / debug handle (read-only state + same public order API) */
  window.__NG7OP__ = {
    sim: sim,
    start: startGame,
    orderMove: issueMove,
    openPanel: openPanel,
    closePanel: closePanel,
    pcMouseLook: pcMouseLook, pcRequestLock: pcRequestLock,
    pcClearKeys: pcClearKeys,
    look: look,
    setInspect: setInspect,
    gait: gait, character: character, physics: physics,
    state: function () {
      return {
        started: started, mode: sim.mode, paused: sim.paused,
        x: sim.pos.x, z: sim.pos.z, heading: sim.heading, speed: sim.speed,
        gait: sim.gait, clock: sim.clock, objectiveIndex: sim.objectiveIndex,
        missionDone: sim.missionDone, panel: openPanelName,
        lookYaw: look.yaw, lookPitch: look.pitch, quality: QUALITY[qualityStep].label,
        hint: $('#hint-text').textContent, tutorialVisible: !$('#tutorial').hidden,
        facingYaw: sim.facingYaw, locomotion: sim.locomotion, fov: camera.fov, shadowsEnabled: renderer.shadowMap.enabled,
        pendingDest: pendingDest ? { x: pendingDest.x, z: pendingDest.z } : null, lastTap: lastTapDebug,
        y: sim.pos.y, vel: sim.vel, grounded: physics.grounded,
        groundY: L.groundHeightAt(sim.pos.x, sim.pos.z),
        footsteps: footstepCount, inspect: inspect.on,
        aimSens: settings.aimSens, sprintK: sprintK,
        crouched: sim.crouched, crouchK: sim.crouchK, eyeHeight: sim.eyeHeight(),
        capsuleTop: physics.capsuleTop(), baseSpeed: sim.baseSpeed(),
        gyroVelYaw: gyroFilter.velYawDegS, gyroVelPitch: gyroFilter.velPitchDegS,
        gyroOn: settings.gyroOn, gyroActive: gyro.active,
        gyroSensYaw: settings.gyroSensYaw, gyroSensPitch: settings.gyroSensPitch,
        gyroInvertYaw: settings.gyroInvertYaw, gyroInvertPitch: settings.gyroInvertPitch,
        manual: { x: sim.manual.x, z: sim.manual.z, active: sim.manual.active,
                  zone: sim.manual.zone, running: sim.manual.running,
                  targetSpeed: sim.manual.targetSpeed },
        layout: settings.layout, layoutEditing: layoutEdit.on,
        inputMode: inputMode, pcMode: pcMode, pcLocked: pcLocked,
        pcKeys: { forward: pcKeys.forward, back: pcKeys.back,
          left: pcKeys.left, right: pcKeys.right, run: pcRun,
          slow: pcSlow(), crouchToggle: pcCrouchToggle },
        mouseSens: settings.mouseSens, mouseInvertY: settings.mouseInvertY,
        pcMoveLabels: pcMoveLabels,
        bob: gait.bob, duty: gait.duty, stride: gait.stride,
        renderX: renderPosCur.x, renderY: renderPosCur.y, renderZ: renderPosCur.z,
        simAlpha: simAlpha, renderYaw: renderLook.yaw, renderPitch: renderLook.pitch,
        camX: camera.position.x, camY: camera.position.y, camZ: camera.position.z,
        weaponScreen: weaponScreen(), crosshairCenter: crosshairCenter(),
        character: character.debug(),
        feet: gait.feet.map(function (f) { return { side: f.side, planted: f.planted,
          x: f.pos.x, y: f.pos.y, z: f.pos.z }; }),
        drawCalls: lastDrawCalls,
        triangles: lastTriangles,
        stats: sim.stats
      };
    },
    fastForward: function (seconds) {
      var steps = Math.round(seconds * 60);
      for (var i = 0; i < steps; i++) {
        sim.setFacing(look.yaw);
        sim.update(1 / 60); drainEvents(); updateCharacter(1 / 60);
      }
      simAlpha = 1; simAccum = 0; renderPosCur = sim.renderPos(1);
      renderLook.yaw = look.yaw; renderLook.pitch = look.pitch;
      updateCharacter(1 / 60, renderPosCur);
      refreshPathLine(); refreshHUD();
      return this.state();
    },
    frameStats: function () {
      if (!frameTimes.length) return null;
      var sorted = frameTimes.slice().sort(function (a, b) { return a - b; });
      var sum = sorted.reduce(function (a, b) { return a + b; }, 0);
      return {
        frames: sorted.length,
        avgMs: sum / sorted.length,
        p95Ms: sorted[Math.floor(sorted.length * 0.95)],
        maxMs: sorted[sorted.length - 1],
        avgFps: 1000 / (sum / sorted.length),
        memoryMB: (performance.memory && performance.memory.usedJSHeapSize)
          ? performance.memory.usedJSHeapSize / 1048576 : null
      };
    }
  };
})();
