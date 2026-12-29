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
 * What is NOT here (Phase 1, stated honestly): rigid-body physics,
 * ragdolls, vehicles, squad AI (Phase 2), weapons/combat.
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

  var GAITS = { walk: 2.2, jog: 4.4 }; // m/s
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
        grid[gz * GW + gx] = pointInObstacle(x, z, COMMANDER_RADIUS) ? 1 : 0;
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
      pos: { x: START.x, z: START.z },
      heading: START.heading,
      speed: 0,
      gait: 'walk',
      mode: 'idle',            // idle | moving | halted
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

    sim.orderMove = function (x, z, name) {
      var plan = planRoute(sim.pos.x, sim.pos.z, x, z, GAITS[sim.gait]);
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
    sim.toggleGait = function () {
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

    sim.update = function (dt) {
      if (sim.paused || dt <= 0) return;
      dt = Math.min(dt, 0.05); // stable integration step cap
      sim.clock += dt;
      var targetSpeed = 0;
      if (sim.mode === 'moving' && sim.path) {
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
            var maxTurn = TURN_RATE * dt;
            sim.heading = angleWrap(sim.heading + clamp(dh, -maxTurn, maxTurn));
            // slow for sharp turns and for final approach (real decel)
            var turnFactor = clamp(1 - Math.abs(dh) / 1.6, 0.25, 1);
            targetSpeed = GAITS[sim.gait] * turnFactor;
            if (isFinal) targetSpeed = Math.min(targetSpeed, Math.max(0.5, d * 0.9));
          }
        }
      }
      // acceleration / deceleration
      if (sim.speed < targetSpeed) sim.speed = Math.min(targetSpeed, sim.speed + ACCEL * dt);
      else sim.speed = Math.max(targetSpeed, sim.speed - ACCEL * 1.6 * dt);
      if (sim.speed > 0.001) {
        var step = sim.speed * dt;
        var nx = sim.pos.x + Math.sin(sim.heading) * step;
        var nz = sim.pos.z + Math.cos(sim.heading) * step;
        var before = { x: sim.pos.x, z: sim.pos.z };
        sim.pos.x = nx; sim.pos.z = nz;
        resolveCollision(sim.pos);
        sim.stats.distanceWalked += dist(before.x, before.z, sim.pos.x, sim.pos.z);
      }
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
        pos: sim.pos, heading: sim.heading, gait: sim.gait, clock: sim.clock,
        objectiveIndex: sim.objectiveIndex, objectiveTimes: sim.objectiveTimes,
        missionDone: sim.missionDone, stats: sim.stats
      };
    };
    sim.restart = function () {
      var fresh = createSim();
      sim.pos = fresh.pos; sim.heading = fresh.heading; sim.speed = 0;
      sim.mode = 'idle'; sim.path = null; sim.pathIndex = 0; sim.destination = null;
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
        sim.pos = { x: s.pos.x, z: s.pos.z };
      }
      if (typeof s.heading === 'number') sim.heading = s.heading;
      if (s.gait === 'jog' || s.gait === 'walk') sim.gait = s.gait;
      if (typeof s.clock === 'number') sim.clock = s.clock;
      if (typeof s.objectiveIndex === 'number') {
        sim.objectiveIndex = clamp(s.objectiveIndex | 0, 0, OBJECTIVES.length);
        sim.missionDone = sim.objectiveIndex >= OBJECTIVES.length;
      }
      if (Array.isArray(s.objectiveTimes)) sim.objectiveTimes = s.objectiveTimes.slice();
      if (s.stats) sim.stats = {
        distanceWalked: +s.stats.distanceWalked || 0,
        ordersIssued: +s.stats.ordersIssued || 0,
        ordersRejected: +s.stats.ordersRejected || 0
      };
    } catch (e) { /* corrupt save -> fresh start, never crash */ }
  }

  var api = {
    BOUNDS: BOUNDS, OBSTACLES: OBSTACLES, NAV_POINTS: NAV_POINTS,
    OBJECTIVES: OBJECTIVES, START: START, GAITS: GAITS,
    COMMANDER_RADIUS: COMMANDER_RADIUS,
    createSim: createSim, planRoute: planRoute, findPath: findPath,
    pathLength: pathLength, segmentClear: segmentClear,
    pointInObstacle: pointInObstacle, insideBounds: insideBounds,
    resolveCollision: resolveCollision, angleWrap: angleWrap, dist: dist
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NG7OP_LOGIC = api;
})(typeof window !== 'undefined' ? window : globalThis);
