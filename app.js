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
  var settings = { sound: !!(saved && saved.settings && saved.settings.sound) };
  var started = false;
  function save() {
    try {
      localStorage.setItem(SAVE_KEY, JSON.stringify({ sim: sim.serialize(), settings: settings }));
    } catch (e) { /* storage full/blocked: game continues without save */ }
  }

  /* ---------------- Three.js scene ------------------------------------ */
  var canvas = $('#gl');
  var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, powerPreference: 'high-performance' });
  var QUALITY = [
    { pr: Math.min(window.devicePixelRatio || 1, 2), shadows: true, label: 'عالية' },
    { pr: 1.5, shadows: true, label: 'متوسطة' },
    { pr: 1.25, shadows: true, label: 'منخفضة' },
    { pr: 1, shadows: false, label: 'أداء أقصى' }
  ];
  var qualityStep = 0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  if ('outputEncoding' in renderer && THREE.sRGBEncoding) renderer.outputEncoding = THREE.sRGBEncoding;

  var scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x1b2838, 55, 190);
  var camera = new THREE.PerspectiveCamera(68, 9 / 16, 0.1, 400);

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
      fragmentShader: 'varying vec3 vP; void main(){ float t=clamp(normalize(vP).y*1.6+0.12,0.0,1.0);' +
        'vec3 horizon=vec3(0.78,0.45,0.28); vec3 mid=vec3(0.16,0.24,0.38); vec3 top=vec3(0.03,0.06,0.12);' +
        'vec3 c=mix(horizon,mid,smoothstep(0.0,0.35,t)); c=mix(c,top,smoothstep(0.3,0.9,t));' +
        'gl_FragColor=vec4(c,1.0); }'
    }));
  scene.add(sky);

  scene.add(new THREE.HemisphereLight(0x8fb4d8, 0x2a2f26, 0.55));
  var sun = new THREE.DirectionalLight(0xffb37a, 1.15);
  sun.position.set(-70, 38, -25);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.camera.left = -55; sun.shadow.camera.right = 55;
  sun.shadow.camera.top = 65; sun.shadow.camera.bottom = -65;
  sun.shadow.camera.far = 220;
  sun.shadow.bias = -0.0006;
  scene.add(sun);
  scene.add(new THREE.AmbientLight(0x33455c, 0.32));

  /* procedural canvas textures */
  function makeTex(w, h, draw, repeat) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    var t = new THREE.CanvasTexture(c);
    if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
    t.anisotropy = 4;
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
    noise(ctx, w, h, '#33373c', ['#31363b', '#474d52', '#2c3034', '#4d5348'], 900);
    ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 3;
    for (var i = 0; i <= 4; i++) {
      ctx.beginPath(); ctx.moveTo(i * w / 4, 0); ctx.lineTo(i * w / 4, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * h / 4); ctx.lineTo(w, i * h / 4); ctx.stroke();
    }
  }, [18, 24]);
  var dirtTex = makeTex(256, 256, function (ctx, w, h) {
    noise(ctx, w, h, '#4a4438', ['#3d382e', '#574f3e', '#332f26'], 700);
  }, [40, 40]);
  function buildingTex(wall, litRatio) {
    return makeTex(256, 256, function (ctx, w, h) {
      noise(ctx, w, h, wall, ['rgba(0,0,0,.25)', 'rgba(255,255,255,.08)'], 260);
      for (var r = 0; r < 3; r++) for (var col = 0; col < 5; col++) {
        var lit = Math.random() < litRatio;
        ctx.fillStyle = lit ? '#ffd98a' : '#141d28';
        ctx.fillRect(18 + col * 47, 26 + r * 74, 30, 44);
        ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 3;
        ctx.strokeRect(18 + col * 47, 26 + r * 74, 30, 44);
        ctx.beginPath();
        ctx.moveTo(33 + col * 47, 26 + r * 74); ctx.lineTo(33 + col * 47, 70 + r * 74);
        ctx.stroke();
      }
    });
  }
  var crateTex = makeTex(128, 128, function (ctx, w, h) {
    noise(ctx, w, h, '#5c5a44', ['#4c4a38', '#6a6850'], 160);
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
    noise(ctx, w, h, '#33383d', ['#2b2f34', '#3d4248'], 500);
    ctx.strokeStyle = '#d8dde2'; ctx.lineWidth = 12;
    ctx.beginPath(); ctx.arc(w / 2, h / 2, w * 0.42, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#d8dde2'; ctx.font = '900 240px system-ui,sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('H', w / 2, h / 2 + 8);
  });

  var MAT = {
    roof: new THREE.MeshStandardMaterial({ color: 0x2e3438, roughness: 0.95 }),
    dark: new THREE.MeshStandardMaterial({ color: 0x1c242e, roughness: 0.9 }),
    metal: new THREE.MeshStandardMaterial({ color: 0x5a646e, roughness: 0.55, metalness: 0.5 }),
    wall: new THREE.MeshStandardMaterial({ color: 0x8a8d84, roughness: 0.95 }),
    crate: new THREE.MeshStandardMaterial({ map: crateTex, roughness: 0.9 }),
    barrier: new THREE.MeshStandardMaterial({ map: barrierTex, roughness: 0.9 }),
    lamp: new THREE.MeshStandardMaterial({ color: 0xffe2b0, emissive: 0xffc46a, emissiveIntensity: 2.2 })
  };
  function box(w, h, d, mat, x, y, z, parent) {
    var m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = true; m.receiveShadow = true;
    (parent || scene).add(m);
    return m;
  }

  /* ground */
  var outer = new THREE.Mesh(new THREE.PlaneGeometry(500, 500),
    new THREE.MeshStandardMaterial({ map: dirtTex, roughness: 1 }));
  outer.rotation.x = -Math.PI / 2; outer.position.y = -0.05; outer.receiveShadow = true;
  scene.add(outer);
  var inner = new THREE.Mesh(new THREE.PlaneGeometry(62, 82),
    new THREE.MeshStandardMaterial({ map: groundTex, roughness: 0.96 }));
  inner.rotation.x = -Math.PI / 2; inner.receiveShadow = true;
  scene.add(inner);
  /* main road strip + helipad */
  var road = new THREE.Mesh(new THREE.PlaneGeometry(7, 82),
    new THREE.MeshStandardMaterial({ color: 0x2c3034, roughness: 1 }));
  road.rotation.x = -Math.PI / 2; road.position.y = 0.012; road.receiveShadow = true;
  scene.add(road);
  var pad = new THREE.Mesh(new THREE.CircleGeometry(7.5, 40),
    new THREE.MeshStandardMaterial({ map: helipadTex, roughness: 0.95 }));
  pad.rotation.x = -Math.PI / 2; pad.position.set(0, 0.025, 32); pad.receiveShadow = true;
  scene.add(pad);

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
    warehouse: new THREE.MeshStandardMaterial({ map: buildingTex('#6b6f66', 0.25), roughness: 0.92 }),
    barracks: new THREE.MeshStandardMaterial({ map: buildingTex('#707a72', 0.55), roughness: 0.92 }),
    hq: new THREE.MeshStandardMaterial({ map: buildingTex('#5d6a78', 0.65), roughness: 0.9 }),
    garage: new THREE.MeshStandardMaterial({ map: buildingTex('#666a60', 0.15), roughness: 0.95 })
  };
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
      door.castShadow = false;
      var lampM = new THREE.Mesh(new THREE.SphereGeometry(0.16, 10, 8), MAT.lamp);
      lampM.position.set(doorX + (o.x < 0 ? 0.25 : -0.25), 3, o.z);
      g.add(lampM);
    } else if (o.type === 'tower') {
      var tg = new THREE.Group(); scene.add(tg);
      [[-1.7, -1.7], [1.7, -1.7], [-1.7, 1.7], [1.7, 1.7]].forEach(function (c) {
        box(0.4, 8.4, 0.4, MAT.dark, o.x + c[0], 4.2, o.z + c[1], tg);
      });
      box(4.2, 0.4, 4.2, MAT.dark, o.x, 8.4, o.z, tg);
      var cabinMat = new THREE.MeshStandardMaterial({ map: buildingTex('#4c5a52', 0.8), roughness: 0.9 });
      box(3.8, 2.4, 3.8, cabinMat, o.x, 9.8, o.z, tg);
      var roofCone = new THREE.Mesh(new THREE.ConeGeometry(3.4, 1.6, 4), MAT.roof);
      roofCone.position.set(o.x, 11.8, o.z); roofCone.rotation.y = Math.PI / 4;
      roofCone.castShadow = true; tg.add(roofCone);
      var tl = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8), MAT.lamp);
      tl.position.set(o.x, 8.1, o.z); tg.add(tl);
    } else if (o.type === 'tanks') {
      for (var i = 0; i < 3; i++) {
        var tank = new THREE.Mesh(new THREE.CylinderGeometry(1.5, 1.5, 3.4, 18), MAT.metal);
        tank.position.set(o.x, 1.7, o.z - 3 + i * 3);
        tank.castShadow = tank.receiveShadow = true;
        scene.add(tank);
        var cap = new THREE.Mesh(new THREE.SphereGeometry(1.5, 18, 8, 0, Math.PI * 2, 0, Math.PI / 2), MAT.metal);
        cap.position.set(o.x, 3.4, o.z - 3 + i * 3); cap.castShadow = true;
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
      pole.position.set(p[0], 2.8, p[1]); pole.castShadow = true; scene.add(pole);
      var lamp = new THREE.Mesh(new THREE.SphereGeometry(0.24, 12, 10), MAT.lamp);
      lamp.position.set(p[0], 5.7, p[1]); scene.add(lamp);
      if (p[2]) {
        var pl = new THREE.PointLight(0xffc98a, 0.85, 30, 1.6);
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
  var destBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 7, 8),
    new THREE.MeshBasicMaterial({ color: 0x7fd08a, transparent: true, opacity: 0.35 }));
  destBeam.position.y = 3.5;
  destMarker.add(destRing); destMarker.add(destBeam);
  destMarker.visible = false;
  scene.add(destMarker);

  var pathLine = null;
  function refreshPathLine() {
    if (pathLine) { scene.remove(pathLine); pathLine.geometry.dispose(); pathLine = null; }
    var rem = sim.remainingPath();
    if (!rem || rem.length < 2) { destMarker.visible = false; return; }
    var pts = rem.map(function (p) { return new THREE.Vector3(p.x, 0.14, p.z); });
    var geo = new THREE.BufferGeometry().setFromPoints(pts);
    pathLine = new THREE.Line(geo, new THREE.LineDashedMaterial({
      color: 0x8fd8ff, dashSize: 0.9, gapSize: 0.55, transparent: true, opacity: 0.9
    }));
    pathLine.computeLineDistances();
    scene.add(pathLine);
    var d = rem[rem.length - 1];
    destMarker.position.set(d.x, 0, d.z);
    destMarker.visible = true;
  }
  var objMarker = new THREE.Mesh(new THREE.OctahedronGeometry(0.55),
    new THREE.MeshStandardMaterial({ color: 0x5ea8e6, emissive: 0x2a6aa8, emissiveIntensity: 1.4 }));
  scene.add(objMarker);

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
  function footstep() {
    var ctx = ensureAudio(); if (!ctx) return;
    var len = ctx.sampleRate * 0.09;
    var buf = ctx.createBuffer(1, len, ctx.sampleRate);
    var ch = buf.getChannelData(0);
    for (var i = 0; i < len; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / len);
    var src = ctx.createBufferSource(); src.buffer = buf;
    var f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420;
    var g = ctx.createGain(); g.gain.value = 0.12;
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
    comms: ['الاتصالات', 'COMMS'], pause: ['إيقاف مؤقت', 'PAUSE']
  };

  function statusText() {
    if (sim.paused) return 'متوقف مؤقتًا';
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
        (sim.gait === 'jog' ? 'هرولة' : 'مشي تكتيكي') + '</span></div>' +
        '<div class="st">' + statusText() + '<br>' + sim.speed.toFixed(1) + ' م/ث</div></div>';
      OPERATORS.forEach(function (op) {
        html += '<div class="team-card"><div class="who"><b>' + op.name + '</b><span>' + op.role +
          '</span></div><div class="st wait">غير منتشر بعد<br>المرحلة 2</div></div>';
      });
      html += '<p class="info-line">الفرقة الخماسية تنتشر بذكاء اصطناعي حقيقي في <b>المرحلة 2</b>. ' +
        'في المرحلة 1 أنت وحدك في الميدان — لا نمثّل وجودهم.</p>';
    } else if (name === 'command') {
      html += '<button class="row-btn" data-act="halt" ' + (sim.mode === 'moving' ? '' : 'disabled') +
        '><span>إيقاف فوري<span class="code">HALT</span></span><small>' +
        (sim.mode === 'moving' ? 'متاح' : 'لست متحركًا') + '</small></button>';
      html += '<button class="row-btn" data-act="resume" ' + (sim.mode === 'halted' ? '' : 'disabled') +
        '><span>استئناف التحرك<span class="code">RESUME</span></span><small>' +
        (sim.mode === 'halted' && sim.destination ? 'إلى ' + sim.destination.name : 'لا أمر متوقف') + '</small></button>';
      html += '<button class="row-btn" data-act="gait"><span>السرعة: ' +
        (sim.gait === 'jog' ? 'هرولة' : 'مشي تكتيكي') +
        '<span class="code">PACE</span></span><small>' + L.GAITS[sim.gait].toFixed(1) + ' m/s</small></button>';
      html += '<button class="row-btn" data-act="return"><span>عودة إلى منطقة الهبوط<span class="code">RETURN TO LZ</span></span><small></small></button>';
      html += '<p class="info-line">الأوامر المعطّلة معطّلة فعلًا — لا زر زينة في هذه اللعبة.</p>';
    } else if (name === 'move') {
      html += '<p class="info-line">اختر وجهة، والقائد يحسب المسار ويمشي وحده حول العوائق. ' +
        'تقدر أيضًا <b>تنقر على الأرض</b> مباشرة أو على الخريطة.</p>';
      L.NAV_POINTS.forEach(function (np) {
        var plan = L.planRoute(sim.pos.x, sim.pos.z, np.x, np.z, L.GAITS[sim.gait]);
        html += '<button class="row-btn" data-nav="' + np.id + '"><span>' + np.name +
          '<span class="code">' + np.code + '</span></span><small>' +
          (plan.ok ? plan.distance.toFixed(0) + ' m · ' + Math.round(plan.eta) + ' s' : 'محجوب') +
          '</small></button>';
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
      html += '<button class="row-btn" data-act="sound"><span>الصوت: ' + (settings.sound ? 'يعمل' : 'صامت') +
        '<span class="code">SOUND</span></span><small>نقرات وخطوات فقط</small></button>';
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
    if (openPanelName === 'pause' && name !== 'pause') sim.setPaused(false);
    openPanelName = name;
    $('#sheet-title').innerHTML = PANEL_TITLES[name][0] + '<small>' + PANEL_TITLES[name][1] + '</small>';
    $('#sheet').hidden = false;
    document.querySelectorAll('#command-bar button').forEach(function (b) {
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
    document.querySelectorAll('#command-bar button').forEach(function (b) { b.classList.remove('active'); });
  }
  document.querySelectorAll('#command-bar button').forEach(function (b) {
    b.addEventListener('click', function () { openPanel(b.dataset.panel); });
  });
  $('#sheet-close').addEventListener('click', closePanel);

  $('#sheet-body').addEventListener('click', function (ev) {
    var navBtn = ev.target.closest('[data-nav]');
    if (navBtn) {
      var np = L.NAV_POINTS.filter(function (n) { return n.id === navBtn.dataset.nav; })[0];
      if (np) { issueMove(np.x, np.z, np.name); closePanel(); }
      return;
    }
    var btn = ev.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    var act = btn.dataset.act;
    click();
    if (act === 'halt') { sim.halt(); renderPanel('command'); }
    else if (act === 'resume') { sim.resume(); closePanel(); }
    else if (act === 'gait') { sim.toggleGait(); renderPanel('command'); }
    else if (act === 'return') { sim.returnToStart(); refreshPathLine(); closePanel(); }
    else if (act === 'unpause') { closePanel(); }
    else if (act === 'sound') {
      settings.sound = !settings.sound;
      if (settings.sound) ensureAudio();
      save(); renderPanel('pause');
    } else if (act === 'restart') {
      sim.restart(); comms = []; refreshPathLine(); save(); closePanel();
      toast('عملية جديدة — أنت في منطقة الهبوط');
    } else if (act === 'wipe') {
      try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
      sim.restart(); comms = []; refreshPathLine(); closePanel();
      toast('مُسح التقدم المحفوظ وبدأنا من الصفر');
    }
  });

  function issueMove(x, z, name) {
    var plan = sim.orderMove(x, z, name);
    refreshPathLine();
    return plan;
  }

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
    /* commander */
    var cp = mapXY(cv, sim.pos.x, sim.pos.z);
    ctx.save();
    ctx.translate(cp[0], cp[1]);
    ctx.rotate(Math.atan2(Math.sin(sim.heading), -Math.cos(sim.heading)));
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
  var look = { yaw: 0, pitch: -0.04 };
  var drag = null;
  canvas.addEventListener('pointerdown', function (ev) {
    drag = { x: ev.clientX, y: ev.clientY, t: performance.now(), moved: 0 };
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener('pointermove', function (ev) {
    if (!drag) return;
    var dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    drag.moved += Math.abs(dx) + Math.abs(dy);
    look.yaw -= dx * 0.0042;
    look.pitch -= dy * 0.0034;
    look.pitch = Math.max(-0.85, Math.min(0.65, look.pitch));
    drag.x = ev.clientX; drag.y = ev.clientY;
    drag.lastMove = performance.now();
  });
  canvas.addEventListener('pointerup', function (ev) {
    if (!drag) return;
    var wasTap = drag.moved < 9 && performance.now() - drag.t < 350;
    drag = null;
    if (!wasTap || !started || openPanelName) return;
    /* tap on the ground = set a custom destination (raycast) */
    var ndc = new THREE.Vector2(
      (ev.clientX / window.innerWidth) * 2 - 1,
      -(ev.clientY / window.innerHeight) * 2 + 1);
    var ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, camera);
    var t = -ray.ray.origin.y / ray.ray.direction.y;
    if (t > 0 && t < 160) {
      var hit = ray.ray.origin.clone().add(ray.ray.direction.clone().multiplyScalar(t));
      issueMove(hit.x, hit.z, 'نقطة محددة');
    }
  });
  canvas.addEventListener('pointercancel', function () { drag = null; });

  /* ---------------- Compass + HUD ------------------------------------- */
  var compassCtx = $('#compass').getContext('2d');
  function bearingDeg() {
    var h = sim.heading + look.yaw;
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
    var obj = sim.currentObjective();
    if (obj) {
      $('#objective-text').textContent = obj.name;
      $('#objective-dist').textContent = L.dist(sim.pos.x, sim.pos.z, obj.x, obj.z).toFixed(0) + ' m';
      objMarker.visible = true;
      objMarker.position.set(obj.x, 2.6 + Math.sin(performance.now() / 480) * 0.3, obj.z);
    } else {
      $('#objective-text').textContent = 'اكتملت جميع الأهداف';
      $('#objective-dist').textContent = '';
      objMarker.visible = false;
    }
  }

  /* ---------------- Events from simulation ---------------------------- */
  var reportShown = false;
  function drainEvents() {
    while (sim.events.length) {
      var e = sim.events.shift();
      pushComms(e);
      if (e.type === 'arrived') { toast('وصلنا: ' + e.message.replace('وصلنا: ', '')); save(); }
      else if (e.type === 'order-rejected') toast(e.message, 3800);
      else if (e.type === 'objective') { toast(e.message); save(); }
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
    sim.restart(); comms = []; refreshPathLine(); save();
  });

  /* ---------------- Start --------------------------------------------- */
  if (saved && saved.sim && (saved.sim.objectiveIndex > 0 || saved.sim.clock > 5)) {
    $('#btn-start').textContent = 'متابعة العملية';
    $('#btn-reset-save').hidden = false;
  }
  $('#btn-reset-save').addEventListener('click', function () {
    try { localStorage.removeItem(SAVE_KEY); } catch (e) {}
    sim.restart(); comms = []; reportShown = false;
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
    ensureAudio(); click();
    sim.emit('info', 'العملية بدأت — القائد في الميدان. اختر وجهة من MOVE أو الخريطة أو انقر على الأرض');
    drainEvents();
    toast('اختر وجهة من MOVE — القائد يتحرك وحده', 4200);
  }
  $('#btn-start').addEventListener('click', startGame);

  /* ---------------- Main loop ----------------------------------------- */
  var lastT = performance.now(), hudAt = 0, saveAt = 0, bobPhase = 0, stepDist = 0;
  var frameTimes = [];
  var qualityFrames = 0, qualityAccum = 0;
  function applyQuality() {
    renderer.shadowMap.enabled = QUALITY[qualityStep].shadows;
    sun.castShadow = QUALITY[qualityStep].shadows;
    scene.traverse(function (o) { if (o.material) o.material.needsUpdate = true; });
    resize();
  }
  function loop(now) {
    requestAnimationFrame(loop);
    var frameMs = now - lastT;
    lastT = now;
    var dt = Math.min(frameMs / 1000, 0.25);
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
      /* sub-step so simulation stays real-time even if frames are slow */
      var remaining = dt;
      while (remaining > 0) {
        var step = Math.min(remaining, 1 / 30);
        sim.update(step);
        remaining -= step;
      }
      drainEvents();
      /* footsteps by distance actually walked */
      if (sim.speed > 0.4) {
        stepDist += sim.speed * dt;
        var stride = sim.gait === 'jog' ? 2.4 : 1.7;
        if (stepDist > stride) { stepDist = 0; footstep(); }
      }
      /* look offset recentres gently while walking (never snaps) */
      if (sim.mode === 'moving' && !drag) look.yaw *= Math.pow(0.55, dt);
      if (now - hudAt > 120) { hudAt = now; refreshHUD(); drawCompass(); if (openPanelName === 'map') drawMap(); }
      if (now - saveAt > 4000) { saveAt = now; save(); }
    }
    /* camera */
    bobPhase += sim.speed * dt * 1.9;
    var bob = Math.sin(bobPhase) * 0.032 * Math.min(sim.speed / 2.2, 1.4);
    camera.position.set(sim.pos.x, 1.7 + bob, sim.pos.z);
    var yaw = sim.heading + look.yaw;
    var lookTarget = new THREE.Vector3(
      sim.pos.x + Math.sin(yaw) * Math.cos(look.pitch),
      1.7 + bob + Math.sin(look.pitch),
      sim.pos.z + Math.cos(yaw) * Math.cos(look.pitch));
    camera.lookAt(lookTarget);
    objMarker.rotation.y += dt * 1.6;
    var pulse = 1 + Math.sin(now / 260) * 0.16;
    destRing.scale.set(pulse, pulse, 1);
    beacon.material.emissiveIntensity = (Math.sin(now / 420) > 0.55) ? 2.6 : 0.15;
    renderer.render(scene, camera);
  }
  requestAnimationFrame(loop);
  refreshPathLine();

  if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* PWA optional */ });
  }

  /* QA / debug handle (read-only state + same public order API) */
  window.__NG7OP__ = {
    sim: sim,
    start: startGame,
    orderMove: issueMove,
    openPanel: openPanel,
    closePanel: closePanel,
    look: look,
    state: function () {
      return {
        started: started, mode: sim.mode, paused: sim.paused,
        x: sim.pos.x, z: sim.pos.z, heading: sim.heading, speed: sim.speed,
        gait: sim.gait, clock: sim.clock, objectiveIndex: sim.objectiveIndex,
        missionDone: sim.missionDone, panel: openPanelName,
        lookYaw: look.yaw, lookPitch: look.pitch, quality: QUALITY[qualityStep].label,
        stats: sim.stats
      };
    },
    fastForward: function (seconds) {
      var steps = Math.round(seconds * 60);
      for (var i = 0; i < steps; i++) { sim.update(1 / 60); drainEvents(); }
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
