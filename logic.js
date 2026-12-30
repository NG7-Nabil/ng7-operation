/* NG7 // OPERATION — Phase 1 core logic (pure JS, no DOM / no Three.js).
 *
 * This module is the real simulation core and is deliberately portable:
 * the same systems (navigation grid, A* pathfinding, AABB collision,
 * commander state machine, objective chain, mission statistics) can be
 * re-implemented 1:1 in a native engine (Unity/Godot) later, and are
 * unit-tested in Node (tests/regression.mjs) without a browser.
 *
 * What is REAL here:
 *  - A* pathfinding on a 1 m navigation grid (8-directional, corner-cut
 *    prevention) with line-of-sight path smoothing.
 *  - Circle-vs-AABB collision resolution: the commander physically cannot
 *    occupy or cross an obstacle footprint.
 *  - Acceleration / deceleration / turn-rate limited movement.
 *  - Objective completion only when the commander is actually inside the
 *    checkpoint radius.
 * Phase 1 redefined (Nabil 2026-12-29): COMMANDER FOUNDATION.
 * Rigid-body physics lives in physics.js (cannon-es) and is attached
 * to the sim; without it the sim falls back to kinematic steering
 * (Node unit tests for navigation). NOT here: ragdolls, vehicles,
 * squad AI (Phase 2), firing/combat.
 */
(function (global) {
  'use strict';

  /* ---------------- World definition (shared with renderer) ------------ */
  // Compound bounds in metres. North = -Z, East = +X.
  var BOUNDS = { minX: -29, maxX: 29, minZ: -39, maxZ: 39 };
  var COMMANDER_RADIUS = 0.45;
  var START = { x: 0, z: 32, heading: Math.PI }; // on the helipad, facing north (-Z)

  // heading convention: radians, 0 = +Z (south), PI = -Z (north),
  // direction vector = (sin(h), cos(h)) in (x, z).

  /* Obstacle footprints. x/z = centre, w/d = width/depth, h = height.
     type drives rendering only; collision uses the AABB for every type. */
  var OBSTACLES = [
    { id: 'warehouse', type: 'building', label: 'المستودع', x: -16, z: -12, w: 15, d: 11, h: 6 },
    { id: 'barracks',  type: 'building', label: 'الثكنة',   x: 16,  z: 8,   w: 13, d: 10, h: 5 },
    { id: 'hq',        type: 'building', label: 'المقر',    x: 17,  z: -23, w: 13, d: 10, h: 7 },
    { id: 'garage',    type: 'building', label: 'المرآب',   x: -17, z: 16,  w: 12, d: 9,  h: 4.5 },
    { id: 'tower',     type: 'tower',    label: 'برج المراقبة', x: -23, z: -31, w: 4.5, d: 4.5, h: 11 },
    { id: 'fuel',      type: 'tanks',    label: 'خزانات الوقود', x: 24, z: -6, w: 6, d: 9, h: 3.5 },
    // crates / barriers (cover)
    { id: 'crate1', type: 'crate', x: -5,  z: 18,  w: 2.4, d: 2.4, h: 1.6 },
    { id: 'crate2', type: 'crate', x: 6,   z: 20,  w: 2.4, d: 2.4, h: 1.6 },
    { id: 'crate3', type: 'crate', x: -7,  z: -2,  w: 2.4, d: 2.4, h: 1.6 },
    { id: 'crate4', type: 'crate', x: 7,   z: -12, w: 2.4, d: 2.4, h: 1.6 },
    { id: 'crate5', type: 'crate', x: 0,   z: -20, w: 3.2, d: 2.0, h: 1.4 },
    { id: 'crate6', type: 'crate', x: -12, z: 27,  w: 2.4, d: 2.4, h: 1.6 },
    { id: 'barrier1', type: 'barrier', x: -4, z: 6,   w: 5, d: 1, h: 1.1 },
    { id: 'barrier2', type: 'barrier', x: 5,  z: -4,  w: 1, d: 5, h: 1.1 },
    { id: 'barrier3', type: 'barrier', x: -6, z: -27, w: 5, d: 1, h: 1.1 },
    { id: 'barrier4', type: 'barrier', x: 12, z: 24,  w: 5, d: 1, h: 1.1 },
    { id: 'barrier5', type: 'barrier', x: -14, z: 2,  w: 1, d: 6, h: 1.1 }
  ];

  var NAV_POINTS = [
    { id: 'lz',        name: 'منطقة الهبوط',  code: 'LZ',         x: 0,   z: 32 },
    { id: 'gate',      name: 'البوابة',       code: 'GATE',       x: 0,   z: -35 },
    { id: 'warehouse', name: 'المستودع',      code: 'WAREHOUSE',  x: -7.5, z: -12 },
    { id: 'tower',     name: 'برج المراقبة',  code: 'TOWER',      x: -19, z: -27 },
    { id: 'plaza',     name: 'الساحة',        code: 'PLAZA',      x: 0,   z: 0 },
    { id: 'extraction',name: 'نقطة الاستخراج',code: 'EXTRACTION', x: 22,  z: 31 }
  ];

  /* Phase 1 training objective chain: reach 3 checkpoints in order. */
  var OBJECTIVES = [
    { id: 'obj-gate',      name: 'توجّه إلى البوابة الشمالية', x: 0,    z: -35, radius: 3 },
    { id: 'obj-warehouse', name: 'تفقّد مدخل المستودع',        x: -7.5, z: -12, radius: 3 },
    { id: 'obj-extract',   name: 'ارجع إلى نقطة الاستخراج',    x: 22,   z: 31,  radius: 3.5 }
  ];

  var GAITS = { walk: 2.2, jog: 4.4 }; // m/s, forward speed
  /* Crouch (Nabil v6 «ضيف زر الجلوس و للمشي جالسا»): toggle standard,
     crouch-walk ~59% of walk speed, eye 1.65 -> 1.12 m, jog disabled
     while crouched. Transition smoothed over ~0.28 s (crouchK 0..1). */
  var CROUCH_SPEED = 1.3;
  /* Joystick analog zones (v9, researched PUBG/CODM pattern: push
     further = faster, outer zone = run, no separate sprint button).
     Smoothstep-interpolated anchors, m/s vs magnitude 0..1:
     small push slow tactical, ~0.68 full walk 2.2, outer >0.85 run
     toward jog 4.4. Run flag hysteresis ON 0.85 / OFF 0.76 so the
     label/weapon never flicker at the threshold; speed itself is a
     continuous curve (no jump either way). Run excess only counts
     toward forward movement (strafe/backpedal keep their factors
     and never sprint sideways/backwards, mobile-FPS standard). */
  var JOY_ANCHORS = [[0,0],[0.25,0.75],[0.5,1.6],[0.68,2.2],
                     [0.78,2.75],[0.88,3.85],[1,4.4]];
  var JOY_RUN_ON = 0.85, JOY_RUN_OFF = 0.76;
  function joystickSpeed(mag, crouched) {
    mag = clamp(mag || 0, 0, 1);
    var sp = 0;
    for (var i = 1; i < JOY_ANCHORS.length; i++) {
      if (mag <= JOY_ANCHORS[i][0]) {
        var a = JOY_ANCHORS[i-1], b = JOY_ANCHORS[i];
        var t = (mag - a[0]) / (b[0] - a[0]);
        sp = a[1] + (b[1] - a[1]) * t * t * (3 - 2 * t);
        break;
      }
      sp = JOY_ANCHORS[JOY_ANCHORS.length-1][1];
    }
    /* crouched: analog up to walk zone, then hard crouch cap 1.3 */
    return crouched ? Math.min(sp, GAITS.walk) * (CROUCH_SPEED / GAITS.walk) : sp;
  }

  /* ---- v11 PC mode (pure, Node-tested) -------------------------------
     Same site, two cleanly separated modes. PC = mouse+keyboard like
     real PC FPS; phone mode is byte-for-byte the v10 behaviour.
     Movement keys use PHYSICAL position codes (e.code): on Nabil's
     French AZERTY the WASD cluster positions are labelled ZQSD, and
     they must work by position, not by letter. Letter commands
     (M/T/G/F/H/O/P/C) use the typed letter (e.key) because e.g. the
     M letter sits at a different physical position on AZERTY
     (Semicolon code) — pressing the key labelled M must open the map
     on both layouts. */
  function detectInputMode(o) {
    o = o || {};
    if (o.query === 'pc' || o.query === 'phone') return o.query;
    if (o.saved === 'pc' || o.saved === 'phone') return o.saved;
    /* PC only with a fine pointer + hover and NO coarse touch;
       any touch-first device stays phone (modes never mix) */
    return (o.fine && o.hover && !o.coarse) ? 'pc' : 'phone';
  }
  var PC_MOVE_CODES = { KeyW: 'forward', ArrowUp: 'forward',
    KeyS: 'back', ArrowDown: 'back',
    KeyA: 'left', ArrowLeft: 'left',
    KeyD: 'right', ArrowRight: 'right' };
  var PC_LETTER_ACTIONS = { m: 'map', t: 'team', g: 'command',
    f: 'move', o: 'objectives', b: 'comms', p: 'pause', h: 'help',
    c: 'crouch' };
  function pcKeyAction(code, key) {
    if (PC_MOVE_CODES[code]) return PC_MOVE_CODES[code];
    if (code === 'ShiftLeft' || code === 'ShiftRight') return 'run';
    if (code === 'AltLeft' || code === 'AltRight') return 'slow';
    if (code === 'CapsLock') return 'slow-toggle';
    if (code === 'Tab') return 'objectives';
    if (code === 'Escape') return 'escape';
    if (code === 'Enter' || code === 'NumpadEnter') return 'confirm';
    if (code === 'Backspace') return 'cancel';
    var letter = (typeof key === 'string' && key.length === 1)
      ? key.toLowerCase() : null;
    if (letter && PC_LETTER_ACTIONS[letter]) return PC_LETTER_ACTIONS[letter];
    /* no key char (synthetic/IME): fall back to QWERTY code letters,
       except KeyM whose AZERTY label is not M — never guess that one */
    if (!letter && code && code.indexOf('Key') === 0 && code !== 'KeyM') {
      var l2 = code.slice(3).toLowerCase();
      if (PC_LETTER_ACTIONS[l2]) return PC_LETTER_ACTIONS[l2];
    }
    return null;
  }
  /* Keyboard vector -> same facing-relative manual vector the joystick
     feeds setManual(), so speeds/gait/collision are identical systems.
     Walk magnitude 0.68 = full walk 2.2 on the joystick curve; run
     (Shift, forward component only) = 1.0 -> 4.4; slow (Alt/Caps) =
     0.30 -> ~0.9 tactical; crouch caps in the curve at 1.3. Diagonal
     normalized (no diagonal speed bonus). Shift strafe/back stays
     walk magnitude: no sideways/backwards sprint. */
  var PC_MAG = { slow: 0.30, walk: 0.68, run: 1.0 };
  function pcMoveVector(keys, opts) {
    opts = opts || {};
    var f = (keys.forward ? 1 : 0) - (keys.back ? 1 : 0);
    var r = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    if (!f && !r) return { x: 0, z: 0, mag: 0, zone: 'idle' };
    var mag = PC_MAG.walk, zone = 'walk';
    if (opts.slow) { mag = PC_MAG.slow; zone = 'slow'; }
    else if (opts.run && f > 0) { mag = PC_MAG.run; zone = 'run'; }
    if (opts.crouched && zone === 'run') { mag = PC_MAG.walk; zone = 'walk'; }
    var len = Math.hypot(r, f);
    return { x: r / len * mag, z: f / len * mag, mag: mag, zone: zone };
  }
  /* Pointer-lock mouse look: raw movementX/Y, ~0.126 deg/px at 1x.
     Mouse right = look right (yaw decreases in our convention, same
     sign as drag-look), mouse up (dy<0) = look up. Invert Y flips
     pitch only. */
  function mouseLookDelta(dx, dy, sens, invertY) {
    var k = 0.0022 * (isFinite(sens) && sens > 0 ? sens : 1);
    return { dyaw: -(dx || 0) * k,
             dpitch: (invertY ? 1 : -1) * (dy || 0) * k };
  }
  var EYE_STAND = 1.65, EYE_CROUCH = 1.12;

  /* Training terrain (Phase 1 physics tests in-world): a ramp +
     platform on the west strip and an uneven gravel patch east.
     groundHeightAt is the single source of truth shared by physics
     colliders, feet planting, camera and renderer meshes. */
  var RAMP = { minX: -28, maxX: -24, minZ: -8, platMinZ: -2,
               platMaxZ: 2, maxZ: 8, height: 1.2, run: 6 };
  var UNEVEN = { minX: 8, maxX: 16, minZ: -19, maxZ: -13 };
  function groundHeightAt(x, z) {
    if (x >= RAMP.minX && x <= RAMP.maxX && z >= RAMP.minZ && z <= RAMP.maxZ) {
      if (z < RAMP.platMinZ) return RAMP.height * (z - RAMP.minZ) / RAMP.run;
      if (z > RAMP.platMaxZ) return RAMP.height * (RAMP.maxZ - z) / RAMP.run;
      return RAMP.height;
    }
    if (x >= UNEVEN.minX && x <= UNEVEN.maxX && z >= UNEVEN.minZ && z <= UNEVEN.maxZ) {
      var cx = (UNEVEN.minX + UNEVEN.maxX) / 2, cz = (UNEVEN.minZ + UNEVEN.maxZ) / 2;
      var dx = (x - cx) / 4.4, dz = (z - cz) / 3.4;
      var fall = Math.exp(-(dx * dx + dz * dz) * 1.6);
      var bump = 0.62 + 0.38 * Math.sin(x * 2.1 + 1.3) * Math.cos(z * 1.9);
      return 0.24 * fall * bump;
    }
    return 0;
  }

  /* Directional locomotion (researched standard, Nabil 2026-12-29):
     facing tracks the view/aim; velocity goes to the destination.
     Angle between facing and movement classifies 8 directions and scales
     speed smoothly: forward 1.00, strafe 0.80, backpedal 0.60
     (scale = 0.80 + 0.20*cos(rel)). ETA assumes forward-facing. */
  var LOCO_LABELS = {
    'forward': 'أمام', 'forward-left': 'أمام-يسار', 'forward-right': 'أمام-يمين',
    'strafe-left': 'جانبي يسار', 'strafe-right': 'جانبي يمين',
    'back-left': 'للخلف-يسار', 'back-right': 'للخلف-يمين',
    'backpedal': 'للخلف', 'idle': 'ثابت'
  };
  function locomotionFor(facingYaw, moveHeading) {
    var rel = angleWrap(moveHeading - facingYaw); // >0 = movement left of facing
    var deg = rel * 180 / Math.PI;
    var a = Math.abs(deg);
    var side = deg > 0 ? 'left' : 'right';
    var state;
    if (a < 22.5) state = 'forward';
    else if (a < 67.5) state = 'forward-' + side;
    else if (a < 112.5) state = 'strafe-' + side;
    else if (a < 157.5) state = 'back-' + side;
    else state = 'backpedal';
    return {
      state: state, labelAr: LOCO_LABELS[state], relDeg: deg,
      scale: 0.80 + 0.20 * Math.cos(rel)
    };
  }
  var ACCEL = 2.6;        // m/s^2
  var TURN_RATE = 2.4;    // rad/s

  /* ---------------- Geometry helpers ----------------------------------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function dist(ax, az, bx, bz) { var dx = bx - ax, dz = bz - az; return Math.sqrt(dx * dx + dz * dz); }
  function angleWrap(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  function pointInObstacle(x, z, pad) {
    pad = pad || 0;
    for (var i = 0; i < OBSTACLES.length; i++) {
      var o = OBSTACLES[i];
      if (x > o.x - o.w / 2 - pad && x < o.x + o.w / 2 + pad &&
          z > o.z - o.d / 2 - pad && z < o.z + o.d / 2 + pad) return o;
    }
    return null;
  }
  function insideBounds(x, z, pad) {
    pad = pad || 0;
    return x >= BOUNDS.minX + pad && x <= BOUNDS.maxX - pad &&
           z >= BOUNDS.minZ + pad && z <= BOUNDS.maxZ - pad;
  }
  /* Segment vs expanded AABBs (slab test). True if the straight walk is clear. */
  function segmentClear(ax, az, bx, bz, pad) {
    pad = (pad == null ? COMMANDER_RADIUS : pad);
    /* ramp: only the centre corridor (x=-26) is walkable; side walls
       block any segment crossing the ramp footprint elsewhere */
    var segLen = dist(ax, az, bx, bz), samples = Math.max(2, Math.ceil(segLen / 0.4));
    for (var si = 1; si < samples; si++) {
      var sx = ax + (bx - ax) * si / samples, sz = az + (bz - az) * si / samples;
      if (sx >= RAMP.minX - 0.3 && sx <= RAMP.maxX + 0.3 &&
          sz >= RAMP.minZ && sz <= RAMP.maxZ && Math.abs(sx + 26) > 0.85)
        return false;
    }
    var dx = bx - ax, dz = bz - az;
    for (var i = 0; i < OBSTACLES.length; i++) {
      var o = OBSTACLES[i];
      var minX = o.x - o.w / 2 - pad, maxX = o.x + o.w / 2 + pad;
      var minZ = o.z - o.d / 2 - pad, maxZ = o.z + o.d / 2 + pad;
      var t0 = 0, t1 = 1, ok = true;
      if (Math.abs(dx) < 1e-9) { if (ax < minX || ax > maxX) ok = false; }
      else {
        var ta = (minX - ax) / dx, tb = (maxX - ax) / dx;
        if (ta > tb) { var t = ta; ta = tb; tb = t; }
        t0 = Math.max(t0, ta); t1 = Math.min(t1, tb);
        if (t0 > t1) ok = false;
      }
      if (ok) {
        if (Math.abs(dz) < 1e-9) { if (az < minZ || az > maxZ) ok = false; }
        else {
          var tc = (minZ - az) / dz, td = (maxZ - az) / dz;
          if (tc > td) { var t2 = tc; tc = td; td = t2; }
          t0 = Math.max(t0, tc); t1 = Math.min(t1, td);
          if (t0 > t1) ok = false;
        }
      }
      if (ok) return false;
    }
    return true;
  }
  /* Push a circle out of every obstacle AABB; clamp to compound bounds. */
  function resolveCollision(pos, radius) {
    radius = radius || COMMANDER_RADIUS;
    for (var iter = 0; iter < 3; iter++) {
      var moved = false;
      for (var i = 0; i < OBSTACLES.length; i++) {
        var o = OBSTACLES[i];
        var minX = o.x - o.w / 2, maxX = o.x + o.w / 2;
        var minZ = o.z - o.d / 2, maxZ = o.z + o.d / 2;
        var cx = clamp(pos.x, minX, maxX), cz = clamp(pos.z, minZ, maxZ);
        var dx = pos.x - cx, dz = pos.z - cz;
        var d2 = dx * dx + dz * dz;
        if (d2 < radius * radius) {
          if (d2 > 1e-9) {
            var d = Math.sqrt(d2);
            pos.x = cx + dx / d * radius;
            pos.z = cz + dz / d * radius;
          } else {
            // centre inside the box: exit through the nearest face
            var left = pos.x - minX, right = maxX - pos.x;
            var top = pos.z - minZ, bottom = maxZ - pos.z;
            var m = Math.min(left, right, top, bottom);
            if (m === left) pos.x = minX - radius;
            else if (m === right) pos.x = maxX + radius;
            else if (m === top) pos.z = minZ - radius;
            else pos.z = maxZ + radius;
          }
          moved = true;
        }
      }
      if (!moved) break;
    }
    pos.x = clamp(pos.x, BOUNDS.minX + radius, BOUNDS.maxX - radius);
    pos.z = clamp(pos.z, BOUNDS.minZ + radius, BOUNDS.maxZ - radius);
    return pos;
  }

  /* ---------------- Navigation grid + A* -------------------------------- */
  var CELL = 1;
  var GW = Math.floor(BOUNDS.maxX - BOUNDS.minX) + 1; // 59
  var GH = Math.floor(BOUNDS.maxZ - BOUNDS.minZ) + 1; // 79
  var grid = new Uint8Array(GW * GH); // 1 = blocked
  (function buildGrid() {
    for (var gz = 0; gz < GH; gz++) {
      for (var gx = 0; gx < GW; gx++) {
        var x = BOUNDS.minX + gx * CELL, z = BOUNDS.minZ + gz * CELL;
        var inRamp = x >= RAMP.minX && x <= RAMP.maxX && z >= RAMP.minZ && z <= RAMP.maxZ;
        grid[gz * GW + gx] = (pointInObstacle(x, z, COMMANDER_RADIUS) ||
          (inRamp && x !== -26)) ? 1 : 0;
      }
    }
  })();
  function cellOf(x, z) {
    return {
      gx: clamp(Math.round((x - BOUNDS.minX) / CELL), 0, GW - 1),
      gz: clamp(Math.round((z - BOUNDS.minZ) / CELL), 0, GH - 1)
    };
  }
  function cellCentre(gx, gz) {
    return { x: BOUNDS.minX + gx * CELL, z: BOUNDS.minZ + gz * CELL };
  }
  function cellFree(gx, gz) {
    return gx >= 0 && gz >= 0 && gx < GW && gz < GH && grid[gz * GW + gx] === 0;
  }
  function nearestFreeCell(gx, gz, maxRing) {
    if (cellFree(gx, gz)) return { gx: gx, gz: gz };
    for (var r = 1; r <= (maxRing || 6); r++) {
      var best = null, bestD = 1e9;
      for (var dz = -r; dz <= r; dz++) {
        for (var dx = -r; dx <= r; dx++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
          if (cellFree(gx + dx, gz + dz)) {
            var d = dx * dx + dz * dz;
            if (d < bestD) { bestD = d; best = { gx: gx + dx, gz: gz + dz }; }
          }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /* A* over the grid. Returns array of {x,z} waypoints (smoothed) or null. */
  function findPath(ax, az, bx, bz) {
    var s = nearestFreeCell(cellOf(ax, az).gx, cellOf(ax, az).gz);
    var g = nearestFreeCell(cellOf(bx, bz).gx, cellOf(bx, bz).gz);
    if (!s || !g) return null;
    var startIdx = s.gz * GW + s.gx, goalIdx = g.gz * GW + g.gx;
    var gScore = new Float64Array(GW * GH).fill(Infinity);
    var came = new Int32Array(GW * GH).fill(-1);
    var closed = new Uint8Array(GW * GH);
    // binary heap of [f, idx]
    var heapF = [], heapI = [];
    function push(f, i) {
      heapF.push(f); heapI.push(i);
      var c = heapF.length - 1;
      while (c > 0) {
        var p = (c - 1) >> 1;
        if (heapF[p] <= heapF[c]) break;
        var tf = heapF[p]; heapF[p] = heapF[c]; heapF[c] = tf;
        var ti = heapI[p]; heapI[p] = heapI[c]; heapI[c] = ti;
        c = p;
      }
    }
    function pop() {
      var top = heapI[0];
      var lf = heapF.pop(), li = heapI.pop();
      if (heapF.length) {
        heapF[0] = lf; heapI[0] = li;
        var c = 0;
        for (;;) {
          var l = c * 2 + 1, r = l + 1, m = c;
          if (l < heapF.length && heapF[l] < heapF[m]) m = l;
          if (r < heapF.length && heapF[r] < heapF[m]) m = r;
          if (m === c) break;
          var tf = heapF[m]; heapF[m] = heapF[c]; heapF[c] = tf;
          var ti = heapI[m]; heapI[m] = heapI[c]; heapI[c] = ti;
          c = m;
        }
      }
      return top;
    }
    function heuristic(gx, gz) {
      var dx = Math.abs(gx - g.gx), dz = Math.abs(gz - g.gz);
      return Math.max(dx, dz) + 0.4142 * Math.min(dx, dz);
    }
    gScore[startIdx] = 0;
    push(heuristic(s.gx, s.gz), startIdx);
    var DIRS = [[1,0,1],[-1,0,1],[0,1,1],[0,-1,1],
                [1,1,1.4142],[1,-1,1.4142],[-1,1,1.4142],[-1,-1,1.4142]];
    var found = false;
    while (heapF.length) {
      var cur = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === goalIdx) { found = true; break; }
      var cx = cur % GW, cz = (cur / GW) | 0;
      for (var k = 0; k < 8; k++) {
        var nx = cx + DIRS[k][0], nz = cz + DIRS[k][1];
        if (!cellFree(nx, nz)) continue;
        if (k >= 4 && (!cellFree(cx + DIRS[k][0], cz) || !cellFree(cx, cz + DIRS[k][1]))) continue; // no corner cutting
        var ni = nz * GW + nx;
        var ng = gScore[cur] + DIRS[k][2] * CELL;
        if (ng < gScore[ni]) {
          gScore[ni] = ng;
          came[ni] = cur;
          push(ng + heuristic(nx, nz), ni);
        }
      }
    }
    if (!found) return null;
    var cells = [], cur2 = goalIdx;
    while (cur2 !== -1) { cells.push(cur2); cur2 = came[cur2]; }
    cells.reverse();
    var pts = cells.map(function (i) { return cellCentre(i % GW, (i / GW) | 0); });
    // Replace first/last with exact endpoints when the walk is clear.
    pts[0] = { x: ax, z: az };
    if (segmentClear(pts[pts.length - 2] ? pts[pts.length - 2].x : ax,
                     pts[pts.length - 2] ? pts[pts.length - 2].z : az, bx, bz)) {
      pts[pts.length - 1] = { x: bx, z: bz };
    } else {
      pts.push({ x: bx, z: bz });
    }
    // String-pulling smoothing with real collision checks.
    var smooth = [pts[0]], anchor = 0;
    for (var i = 2; i < pts.length; i++) {
      if (!segmentClear(pts[anchor].x, pts[anchor].z, pts[i].x, pts[i].z)) {
        smooth.push(pts[i - 1]);
        anchor = i - 1;
      }
    }
    smooth.push(pts[pts.length - 1]);
    return smooth;
  }
  function pathLength(path) {
    var L = 0;
    for (var i = 1; i < path.length; i++) L += dist(path[i-1].x, path[i-1].z, path[i].x, path[i].z);
    return L;
  }

  /* Validate + plan a destination without changing state.
     Returns {ok, reason?, path?, distance?, eta?}. */
  function planRoute(fromX, fromZ, toX, toZ, speed) {
    if (!insideBounds(toX, toZ, COMMANDER_RADIUS)) {
      return { ok: false, reason: 'outside', message: 'الوجهة خارج حدود المجمع' };
    }
    var hit = pointInObstacle(toX, toZ, 0);
    if (hit) {
      return { ok: false, reason: 'blocked', obstacle: hit,
               message: 'الوجهة داخل عائق' + (hit.label ? ' (' + hit.label + ')' : '') + ' — أمر مرفوض' };
    }
    var path = findPath(fromX, fromZ, toX, toZ);
    if (!path) {
      return { ok: false, reason: 'unreachable', message: 'لا يوجد مسار صالح إلى الوجهة — أمر مرفوض' };
    }
    var d = pathLength(path);
    return { ok: true, path: path, distance: d, eta: d / (speed || GAITS.walk) };
  }

  /* ---------------- Simulation ----------------------------------------- */
  function createSim(saved) {
    var sim = {
      pos: { x: START.x, y: 0, z: START.z },
      vel: { x: 0, z: 0 },       // actual horizontal velocity (physics)
      physics: null,             // cannon-es adapter (physics.js)
      heading: START.heading,   // movement (velocity) direction
      facingYaw: START.heading, // body facing = camera yaw (user-owned)
      locomotion: { state: 'idle', labelAr: LOCO_LABELS.idle, relDeg: 0, scale: 1 },
      speed: 0,
      gait: 'walk',
      crouched: false,
      crouchK: 0,              // 0 standing .. 1 fully crouched (smoothstepped)
      crouchPhase: 0,          // linear phase; crouchK = smoothstep(phase)
      mode: 'idle',            // idle | moving | halted | manual
      manual: { x: 0, z: 0, tx: 0, tz: 0, active: false,
                zone: 'idle', running: false, targetSpeed: 0 }, // joystick
      prevPos: { x: START.x, y: 0, z: START.z }, // state before last fixed step (render interpolation)
      paused: false,
      path: null,
      pathIndex: 0,
      destination: null,       // {x,z,name}
      clock: 0,                // simulation seconds (frozen while paused)
      objectiveIndex: 0,
      objectiveTimes: [],      // sim-clock time each objective completed
      missionDone: false,
      stats: { distanceWalked: 0, ordersIssued: 0, ordersRejected: 0 },
      events: []               // drained by the UI layer
    };
    if (saved) restore(sim, saved);

    function emit(type, message, data) {
      var e = { type: type, message: message, t: sim.clock };
      if (data) for (var k in data) e[k] = data[k];
      sim.events.push(e);
    }
    sim.emit = emit;
    sim.setFacing = function (yaw) { sim.facingYaw = yaw; };
    sim.attachPhysics = function (phys) {
      sim.physics = phys;
      phys.teleport(sim.pos.x, groundHeightAt(sim.pos.x, sim.pos.z), sim.pos.z);
      if (phys.setCrouch) phys.setCrouch(sim.crouchK);
    };

    sim.baseSpeed = function () {
      return sim.crouched ? CROUCH_SPEED : GAITS[sim.gait];
    };
    sim.eyeHeight = function () {
      return EYE_STAND + (EYE_CROUCH - EYE_STAND) * sim.crouchK;
    };
    sim.setCrouch = function (on) {
      on = !!on;
      if (sim.crouched === on) return sim.crouched;
      sim.crouched = on;
      if (sim.crouched) { sim.manual.running = false; }
      if (sim.crouched && sim.gait === 'jog') sim.gait = 'walk';
      emit('crouch', sim.crouched
        ? 'جالس — امشِ أو اختر وجهة، والهرولة متوقفة أثناء الجلوس'
        : 'وقوف — رجعنا للوضع الطبيعي');
      return sim.crouched;
    };
    sim.toggleCrouch = function () { return sim.setCrouch(!sim.crouched); };
    sim.orderMove = function (x, z, name) {
      var plan = planRoute(sim.pos.x, sim.pos.z, x, z, sim.baseSpeed());
      if (!plan.ok) {
        sim.stats.ordersRejected++;
        emit('order-rejected', plan.message, { reason: plan.reason });
        return plan;
      }
      sim.path = plan.path;
      sim.pathIndex = 1;
      sim.destination = { x: x, z: z, name: name || 'نقطة محددة' };
      sim.mode = 'moving';
      sim.stats.ordersIssued++;
      emit('order', 'أمر تحرك: ' + sim.destination.name +
        ' — المسار ' + plan.distance.toFixed(0) + 'م، الوصول التقريبي ' +
        Math.round(plan.eta) + 'ث', { distance: plan.distance, eta: plan.eta });
      return plan;
    };
    sim.halt = function () {
      if (sim.mode !== 'moving') return false;
      sim.mode = 'halted';
      emit('halt', 'توقف فوري — بانتظار أوامر جديدة');
      return true;
    };
    sim.resume = function () {
      if (sim.mode !== 'halted' || !sim.path) return false;
      sim.mode = 'moving';
      emit('resume', 'استئناف التحرك نحو ' + (sim.destination ? sim.destination.name : 'الوجهة'));
      return true;
    };
    /* Virtual joystick (v4 fine control; v9 analog walk+run zones).
       Vector facing-relative: x = strafe right, z = forward,
       magnitude = push depth -> joystickSpeed() curve. Touching it
       cancels auto-move. */
    sim.setManual = function (x, z, source) {
      /* v10 audit: non-finite input must not poison smoothed manual.x/z */
      if (!isFinite(x)) x = 0;
      if (!isFinite(z)) z = 0;
      var mag = Math.hypot(x, z);
      if (mag > 1) { x /= mag; z /= mag; mag = 1; }
      var wasActive = sim.manual.active;
      sim.manual.tx = x; sim.manual.tz = z; // smoothed toward in update()
      sim.manual.active = mag > 0.12;
      var fwd = mag > 0.0001 ? z / mag : 0; // forwardness -1..1
      if (sim.crouched || !sim.manual.active) sim.manual.running = false;
      else if (mag >= JOY_RUN_ON && fwd > 0.5) sim.manual.running = true;
      else if (mag < JOY_RUN_OFF || fwd <= 0.35) sim.manual.running = false;
      sim.manual.zone = !sim.manual.active ? 'idle'
        : sim.manual.running ? 'run'
        : mag >= 0.55 ? 'walk' : 'slow';
      if (sim.manual.active && !wasActive) {
        if (sim.mode === 'moving' || sim.mode === 'halted') {
          sim.path = null; sim.pathIndex = 0; sim.destination = null;
          emit('manual', source === 'pc'
            ? 'تحكم يدوي بلوحة المفاتيح — أُلغي أمر التحرك التلقائي'
            : 'تحكم يدوي بالعصا — أُلغي أمر التحرك التلقائي');
        } else emit('manual', source === 'pc'
          ? 'تحكم يدوي بلوحة المفاتيح' : 'تحكم يدوي بالعصا');
        sim.mode = 'manual';
      } else if (!sim.manual.active && sim.mode === 'manual') {
        sim.mode = 'idle';
      }
      return sim.manual;
    };
    sim.toggleGait = function () {
      if (sim.crouched) {
        emit('crouch', 'الهرولة متوقفة أثناء الجلوس — قف أولًا بزر «جلوس»');
        return sim.gait;
      }
      sim.gait = sim.gait === 'walk' ? 'jog' : 'walk';
      emit('gait', sim.gait === 'jog' ? 'السرعة: هرولة' : 'السرعة: مشي تكتيكي');
      return sim.gait;
    };
    sim.returnToStart = function () {
      return sim.orderMove(START.x, START.z, 'منطقة الهبوط');
    };
    sim.setPaused = function (p) {
      if (sim.paused === p) return;
      sim.paused = p;
      emit(p ? 'pause' : 'unpause', p ? 'إيقاف مؤقت للمحاكاة' : 'استئناف المحاكاة');
    };

    function checkObjective() {
      if (sim.missionDone || sim.objectiveIndex >= OBJECTIVES.length) return;
      var o = OBJECTIVES[sim.objectiveIndex];
      if (dist(sim.pos.x, sim.pos.z, o.x, o.z) <= o.radius) {
        sim.objectiveTimes.push(sim.clock);
        emit('objective', 'هدف مكتمل: ' + o.name, { index: sim.objectiveIndex });
        sim.objectiveIndex++;
        if (sim.objectiveIndex >= OBJECTIVES.length) {
          sim.missionDone = true;
          emit('mission-complete', 'اكتملت جميع الأهداف — بانتظار تقرير الأداء');
        }
      }
    }

    /* Render interpolation (v5 anti-tremor): physics advances in exact
       fixed 1/60 steps; the renderer draws between prevPos and pos by
       alpha, so display pacing (11-23ms frames) never quantizes motion
       into alternating small/large jumps (measured +-45% apparent-speed
       deviation before, the «رعشة» Nabil filmed). */
    sim.renderPos = function (alpha) {
      var a = Math.max(0, Math.min(1, alpha == null ? 1 : alpha));
      return {
        x: sim.prevPos.x + (sim.pos.x - sim.prevPos.x) * a,
        y: sim.prevPos.y + (sim.pos.y - sim.prevPos.y) * a,
        z: sim.prevPos.z + (sim.pos.z - sim.prevPos.z) * a
      };
    };
    sim.update = function (dt) {
      /* v10 audit: NaN dt slips past dt<=0 and poisons clock/pos */
      if (sim.paused || !(dt > 0) || !isFinite(dt)) return;
      dt = Math.min(dt, 0.05); // stable integration step cap
      sim.prevPos.x = sim.pos.x; sim.prevPos.y = sim.pos.y; sim.prevPos.z = sim.pos.z;
      sim.clock += dt;
      /* crouch transition 0.42 s smoothstep: eye/body velocity is
         zero at both ends — chained smooth, no jump/rebound (v6
         smoothness priority). Toggling mid-way reverses the phase. */
      var crouchTarget = sim.crouched ? 1 : 0;
      if (sim.crouchPhase !== crouchTarget) {
        sim.crouchPhase = clamp(sim.crouchPhase +
          clamp(crouchTarget - sim.crouchPhase, -dt / 0.42, dt / 0.42), 0, 1);
        var cp = sim.crouchPhase;
        sim.crouchK = cp * cp * (3 - 2 * cp);
        if (sim.physics && sim.physics.setCrouch) sim.physics.setCrouch(sim.crouchK);
      }
      /* joystick magnitude/direction smoothing (fast exponential,
         tau ~60ms): thumb noise never reaches the physics steering */
      var mk = 1 - Math.exp(-dt * 16);
      sim.manual.x += (sim.manual.tx - sim.manual.x) * mk;
      sim.manual.z += (sim.manual.tz - sim.manual.z) * mk;
      var targetSpeed = 0;
      var desiredVx = 0, desiredVz = 0;
      if (sim.mode !== 'moving' && sim.mode !== 'manual')
        sim.locomotion = { state: 'idle', labelAr: LOCO_LABELS.idle, relDeg: 0, scale: 1 };
      if (sim.mode === 'manual' && sim.manual.active) {
        var mx = sim.manual.x, mz = sim.manual.z;
        var mag = Math.max(0.0001, Math.min(1, Math.hypot(mx, mz)));
        /* facing-relative -> world: forward (sin,cos), right (-cos,sin) */
        var sy = Math.sin(sim.facingYaw), cy = Math.cos(sim.facingYaw);
        var dx = sy * mz - cy * mx, dz = cy * mz + sy * mx;
        var mHeading = Math.atan2(dx, dz);
        sim.locomotion = locomotionFor(sim.facingYaw, mHeading);
        var curve = joystickSpeed(mag, sim.crouched);
        var fwdK = clamp(mz / mag, 0, 1);
        var cap = sim.crouched ? CROUCH_SPEED : GAITS.walk;
        /* run excess above walk only toward forward (see anchors) */
        var dirSpeed = curve <= cap ? curve
          : cap + (curve - cap) * fwdK;
        targetSpeed = dirSpeed * sim.locomotion.scale;
        sim.manual.targetSpeed = targetSpeed;
        desiredVx = dx / mag * targetSpeed;
        desiredVz = dz / mag * targetSpeed;
      } else if (sim.mode === 'moving' && sim.path) {
        var wp = sim.path[sim.pathIndex];
        if (!wp) { arrive(); }
        else {
          var d = dist(sim.pos.x, sim.pos.z, wp.x, wp.z);
          var isFinal = sim.pathIndex === sim.path.length - 1;
          if (d < (isFinal ? 0.35 : 0.6)) {
            sim.pathIndex++;
            if (sim.pathIndex >= sim.path.length) arrive();
          } else {
            var desired = Math.atan2(wp.x - sim.pos.x, wp.z - sim.pos.z);
            var dh = angleWrap(desired - sim.heading);
            /* slow for sharp turns and for final approach (real decel) */
            var turnFactor = clamp(1 - Math.abs(dh) / 1.6, 0.25, 1);
            sim.locomotion = locomotionFor(sim.facingYaw, desired);
            targetSpeed = sim.baseSpeed() * turnFactor * sim.locomotion.scale;
            if (isFinal) targetSpeed = Math.min(targetSpeed, Math.max(0.45, d * 0.9));
            desiredVx = Math.sin(desired) * targetSpeed;
            desiredVz = Math.cos(desired) * targetSpeed;
          }
        }
      }
      var before = { x: sim.pos.x, z: sim.pos.z };
      if (sim.physics) {
        /* REAL physics: momentum-bounded velocity steering, gravity and
           contacts owned by cannon-es. Accel 5.2, decel 7.0 m/s^2. */
        var curSpeed = Math.hypot(sim.vel.x, sim.vel.z);
        var accel = targetSpeed > curSpeed ? 5.2 : 7.0; // snappy, gameplay-first
        sim.physics.step(dt, desiredVx, desiredVz, accel);
        var pp = sim.physics.pos(), pv = sim.physics.vel();
        sim.pos.x = pp.x; sim.pos.y = pp.y; sim.pos.z = pp.z;
        sim.vel.x = pv.x; sim.vel.z = pv.z;
        sim.speed = Math.hypot(pv.x, pv.z);
        if (sim.speed > 0.15) sim.heading = Math.atan2(pv.x, pv.z);
      } else {
        /* kinematic fallback (navigation unit tests only) */
        var maxTurn = TURN_RATE * dt;
        if (sim.mode === 'manual' && sim.manual.active) {
          sim.heading = Math.atan2(desiredVx, desiredVz);
        } else if (sim.mode === 'moving' && sim.path && sim.path[sim.pathIndex]) {
          var wp2 = sim.path[sim.pathIndex];
          var des2 = Math.atan2(wp2.x - sim.pos.x, wp2.z - sim.pos.z);
          sim.heading = angleWrap(sim.heading +
            clamp(angleWrap(des2 - sim.heading), -maxTurn, maxTurn));
          desiredVx = Math.sin(sim.heading) * targetSpeed;
          desiredVz = Math.cos(sim.heading) * targetSpeed;
        }
        if (sim.speed < targetSpeed) sim.speed = Math.min(targetSpeed, sim.speed + ACCEL * dt);
        else sim.speed = Math.max(targetSpeed, sim.speed - ACCEL * 1.6 * dt);
        sim.vel.x = Math.sin(sim.heading) * sim.speed;
        sim.vel.z = Math.cos(sim.heading) * sim.speed;
        if (sim.speed > 0.001) {
          sim.pos.x += sim.vel.x * dt;
          sim.pos.z += sim.vel.z * dt;
          resolveCollision(sim.pos);
        }
        sim.pos.y = groundHeightAt(sim.pos.x, sim.pos.z);
      }
      sim.stats.distanceWalked += dist(before.x, before.z, sim.pos.x, sim.pos.z);
      /* stuck detection: moving order but physics body not progressing
         (e.g. pressed against a wall) -> replan once, else halt honestly */
      if (sim.mode === 'moving' && sim.speed < 0.08 && sim.clock > 1) {
        sim.stuckTime = (sim.stuckTime || 0) + dt;
        if (sim.stuckTime > 2.5 && sim.destination) {
          sim.stuckTime = 0;
          var dest = sim.destination;
          var replan = sim.orderMove(dest.x, dest.z, dest.name);
          if (!replan.ok) { sim.mode = 'halted'; }
          else emit('info', 'المسار مسدود — أعيد حساب الطريق');
        }
      } else sim.stuckTime = 0;
      checkObjective();
    };
    function arrive() {
      sim.mode = 'idle';
      var name = sim.destination ? sim.destination.name : 'الوجهة';
      sim.path = null; sim.pathIndex = 0;
      emit('arrived', 'وصلنا: ' + name);
      sim.destination = null;
      checkObjective();
    }

    sim.currentObjective = function () {
      return sim.objectiveIndex < OBJECTIVES.length ? OBJECTIVES[sim.objectiveIndex] : null;
    };
    sim.remainingPath = function () {
      if (!sim.path) return null;
      return [{ x: sim.pos.x, z: sim.pos.z }].concat(sim.path.slice(sim.pathIndex));
    };
    sim.serialize = function () {
      return {
        pos: sim.pos, heading: sim.heading, gait: sim.gait, crouched: sim.crouched, clock: sim.clock,
        objectiveIndex: sim.objectiveIndex, objectiveTimes: sim.objectiveTimes,
        missionDone: sim.missionDone, stats: sim.stats
      };
    };
    sim.restart = function () {
      var fresh = createSim();
      sim.pos = fresh.pos; sim.heading = fresh.heading; sim.speed = 0;
      sim.crouched = false; sim.crouchK = 0; sim.crouchPhase = 0; sim.gait = 'walk';
      if (sim.physics && sim.physics.setCrouch) sim.physics.setCrouch(0);
      sim.vel = { x: 0, z: 0 };
      if (sim.physics) sim.physics.teleport(START.x, 0, START.z);
      sim.mode = 'idle'; sim.path = null; sim.pathIndex = 0; sim.destination = null;
      sim.manual = { x: 0, z: 0, tx: 0, tz: 0, active: false };
      sim.clock = 0; sim.objectiveIndex = 0; sim.objectiveTimes = [];
      sim.missionDone = false;
      sim.stats = { distanceWalked: 0, ordersIssued: 0, ordersRejected: 0 };
      emit('restart', 'أعيد ضبط العملية — القائد في منطقة الهبوط');
    };
    return sim;
  }
  function restore(sim, s) {
    try {
      if (s.pos && insideBounds(s.pos.x, s.pos.z, 0) && !pointInObstacle(s.pos.x, s.pos.z, 0)) {
        sim.pos = { x: s.pos.x, y: groundHeightAt(s.pos.x, s.pos.z), z: s.pos.z };
      }
      /* v10 audit: finite-only restore — NaN/Infinity in a corrupt or
         hand-edited save must never poison heading/clock/stats. */
      function fin(v, dflt, lo, hi) {
        v = +v;
        return isFinite(v) ? clamp(v, lo, hi) : dflt;
      }
      if (typeof s.heading === 'number') sim.heading = fin(s.heading, sim.heading, -1e4, 1e4);
      if (s.gait === 'jog' || s.gait === 'walk') sim.gait = s.gait;
      if (s.crouched) { sim.crouched = true; sim.crouchK = 1; sim.crouchPhase = 1; if (sim.gait === 'jog') sim.gait = 'walk'; }
      if (typeof s.clock === 'number') sim.clock = fin(s.clock, 0, 0, 1e7);
      if (typeof s.objectiveIndex === 'number' && isFinite(s.objectiveIndex)) {
        sim.objectiveIndex = clamp(s.objectiveIndex | 0, 0, OBJECTIVES.length);
        sim.missionDone = sim.objectiveIndex >= OBJECTIVES.length;
      }
      if (Array.isArray(s.objectiveTimes)) {
        sim.objectiveTimes = s.objectiveTimes
          .filter(function (t) { return typeof t === 'number' && isFinite(t) && t >= 0; })
          .slice(0, OBJECTIVES.length);
      }
      if (s.stats) sim.stats = {
        distanceWalked: fin(s.stats.distanceWalked, 0, 0, 1e9),
        ordersIssued: fin(s.stats.ordersIssued, 0, 0, 1e9) | 0,
        ordersRejected: fin(s.stats.ordersRejected, 0, 0, 1e9) | 0
      };
    } catch (e) { /* corrupt save -> fresh start, never crash */ }
  }

  /* Gyroscope aim (pure, Node-tested).
     v7 ROOT-CAUSE FIX (Nabil: «الجيرو ما يتحرك لما الف محور هاتفي
     يمين و يسار، فوق و تحت يتشغل عادي»): v4-v6 read alpha/beta
     Euler deltas only. Held upright in portrait, turning the phone
     left/right is rotation about the device long axis (gamma), and
     alpha (compass spin about the screen normal) may barely move or
     be null — so yaw was dead while beta pitch worked.
     Correct conversion: q = qz(alpha)*qx(beta)*qy(gamma) (intrinsic
     Z-X'-Y'' per spec), view direction f = q*(0,0,-1) (into the
     screen), heading = atan2(f.x, f.y), elevation = asin(f.z).
     Deltas of heading/elevation are the true yaw/pitch of the phone
     however the Euler angles couple. Screen-orientation rotation is
     about device z, which leaves f unchanged, so heading/elevation
     need no portrait/landscape compensation. alpha may be null
     (no compass) — treated as 0, gamma still yields yaw.
     Sign continuity: dyaw = +dHeading equals v6's -dAlpha exactly
     (alpha up -> heading down), so his inverted left/right stays;
     dpitch = +dElevation equals v6's +dBeta (up/down unchanged).
     Chain: rebase -> delta -> deadzone -> sensitivity (separate
     horizontal/vertical, v7) -> low-pass tau 38ms -> snap tail.
     v8 (Nabil POCO verdict: «الجيرو معكوس في اليسار و اليمين»):
     independent invert toggles per axis. push(..., invertYaw,
     invertPitch) flips only that axis' output sign; omitted/false
     = exact v7 sign. App defaults: invertYaw ON (flipped vs v7,
     correct for him out of the box), invertPitch OFF (v7 up/down
     was normal). */
  var GYRO_TAU = 0.038;        // low-pass time constant, seconds
  var GYRO_DEAD_DEG_S = 0.8;   // velocity deadzone, deg/s
  function quatAxis(ax, ay, az, deg) {
    var r = deg * Math.PI / 360, s = Math.sin(r);
    return { w: Math.cos(r), x: ax * s, y: ay * s, z: az * s };
  }
  function quatMul(a, b) {
    return {
      w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w
    };
  }
  function quatFromDeviceEuler(alpha, beta, gamma) {
    return quatMul(quatMul(quatAxis(0, 0, 1, alpha || 0),
      quatAxis(1, 0, 0, beta || 0)), quatAxis(0, 1, 0, gamma || 0));
  }
  function deviceViewAngles(alpha, beta, gamma) {
    var q = quatFromDeviceEuler(alpha, beta, gamma);
    /* f = q * (0,0,-1) * q^-1, expanded (third column of R, negated) */
    var fx = -2 * (q.x * q.z + q.w * q.y);
    var fy = -2 * (q.y * q.z - q.w * q.x);
    var fz = -(1 - 2 * (q.x * q.x + q.y * q.y));
    var horiz = Math.hypot(fx, fy);
    return {
      headingDeg: horiz < 0.02 ? null
        : Math.atan2(fx, fy) * 180 / Math.PI,
      elevationDeg: Math.asin(clamp(fz, -1, 1)) * 180 / Math.PI
    };
  }
  function createGyroFilter() {
    var last = null, lastT = 0, velH = 0, velE = 0, needRebase = true;
    return {
      rebase: function () { needRebase = true; velH = 0; velE = 0; },
      get velYawDegS() { return velH; },
      get velPitchDegS() { return velE; },
      /* apply=false: track baseline only (panel open / inspecting),
         velocity decays to zero so resuming never jumps. */
      push: function (alpha, beta, gamma, nowMs, sensYaw, sensPitch, apply, invertYaw, invertPitch) {
        if (beta == null || gamma == null ||
            !isFinite(beta) || !isFinite(gamma) ||
            (alpha != null && !isFinite(alpha)))
          return { dyaw: 0, dpitch: 0 };
        var ang = deviceViewAngles(alpha || 0, beta, gamma);
        if (needRebase || !last) {
          last = ang; lastT = nowMs;
          needRebase = false; velH = 0; velE = 0;
          return { dyaw: 0, dpitch: 0 };
        }
        var dt = (nowMs - lastT) / 1000;
        var dH = 0;
        if (ang.headingDeg != null && last.headingDeg != null) {
          dH = ang.headingDeg - last.headingDeg;
          while (dH > 180) dH -= 360;
          while (dH < -180) dH += 360;
          dH = clamp(dH, -30, 30);
        }
        var dE = clamp(ang.elevationDeg - last.elevationDeg, -30, 30);
        last = ang; lastT = nowMs;
        if (dt > 0.30) { velH = 0; velE = 0; return { dyaw: 0, dpitch: 0 }; }
        dt = clamp(dt, 0.004, 0.10);
        if (apply === false) { velH = 0; velE = 0; return { dyaw: 0, dpitch: 0 }; }
        var rawH = dH / dt, rawE = dE / dt;
        if (Math.abs(rawH) < GYRO_DEAD_DEG_S) rawH = 0;
        if (Math.abs(rawE) < GYRO_DEAD_DEG_S) rawE = 0;
        var k = 1 - Math.exp(-dt / GYRO_TAU);
        velH += (rawH - velH) * k;
        velE += (rawE - velE) * k;
        /* snap tail: phone still -> velocity zeroed, NOT applied
           (exactly zero creep, crisp stop — v6 measured). */
        if (rawH === 0) velH = 0;
        if (rawE === 0) velE = 0;
        var rad = Math.PI / 180;
        return {
          dyaw: velH * dt * rad * (sensYaw || 1) * (invertYaw ? -1 : 1),
          dpitch: velE * dt * rad * (sensPitch || 1) * (invertPitch ? -1 : 1)
        };
      }
    };
  }

  var api = {
    BOUNDS: BOUNDS, OBSTACLES: OBSTACLES, NAV_POINTS: NAV_POINTS,
    OBJECTIVES: OBJECTIVES, START: START, GAITS: GAITS,
    CROUCH_SPEED: CROUCH_SPEED, EYE_STAND: EYE_STAND, EYE_CROUCH: EYE_CROUCH,
    joystickSpeed: joystickSpeed, JOY_RUN_ON: JOY_RUN_ON, JOY_RUN_OFF: JOY_RUN_OFF,
    detectInputMode: detectInputMode, pcKeyAction: pcKeyAction,
    pcMoveVector: pcMoveVector, mouseLookDelta: mouseLookDelta, PC_MAG: PC_MAG,
    createGyroFilter: createGyroFilter, GYRO_TAU: GYRO_TAU,
    quatFromDeviceEuler: quatFromDeviceEuler, deviceViewAngles: deviceViewAngles,
    COMMANDER_RADIUS: COMMANDER_RADIUS,
    createSim: createSim, planRoute: planRoute, findPath: findPath,
    pathLength: pathLength, segmentClear: segmentClear,
    pointInObstacle: pointInObstacle, insideBounds: insideBounds,
    resolveCollision: resolveCollision, angleWrap: angleWrap, dist: dist,
    locomotionFor: locomotionFor, LOCO_LABELS: LOCO_LABELS,
    RAMP: RAMP, UNEVEN: UNEVEN, groundHeightAt: groundHeightAt
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NG7OP_LOGIC = api;
})(typeof window !== 'undefined' ? window : globalThis);
