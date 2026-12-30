/* NG7 // OPERATION — procedural locomotion with foot planting.
 *
 * Invariant (researched standard): a planted foot's world position is
 * written ONCE at touchdown and held fixed through stance; two-bone IK
 * solves the leg to reach it. No foot sliding by construction.
 * Gait phase advances by ground distance / stride. Duty factor
 * (stance fraction of cycle): walk 0.66 -> run 0.46 (flight phase).
 *
 * Pure JS (no DOM/Three): unit-tested in Node, driven by the renderer.
 * Coordinates: heading yaw convention matches logic.js —
 * direction = (sin(yaw), cos(yaw)) in (x,z), yaw=PI is north (-Z).
 */
(function (global) {
  'use strict';

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function wrap(a) {
    while (a > Math.PI) a -= Math.PI * 2;
    while (a < -Math.PI) a += Math.PI * 2;
    return a;
  }
  function smooth(t) { return t * t * (3 - 2 * t); }

  /* Analytic two-bone IK: knee position for hip->ankle with segment
     lengths l1/l2 and pole direction (where the knee points). */
  function solveKnee(hip, ankle, l1, l2, pole, out) {
    var dx = ankle.x - hip.x, dy = ankle.y - hip.y, dz = ankle.z - hip.z;
    var d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    var maxD = (l1 + l2) * 0.999;
    if (d > maxD) { var s = maxD / d; dx *= s; dy *= s; dz *= s; d = maxD; }
    if (d < 1e-6) { out.x = hip.x; out.y = hip.y - l1; out.z = hip.z; return out; }
    var ux = dx / d, uy = dy / d, uz = dz / d;
    var a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
    var h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    /* pole component perpendicular to leg axis */
    var px = pole.x, py = pole.y, pz = pole.z;
    var pd = px * ux + py * uy + pz * uz;
    px -= pd * ux; py -= pd * uy; pz -= pd * uz;
    var pl = Math.sqrt(px * px + py * py + pz * pz);
    if (pl < 1e-6) { px = 0; py = 0; pz = 1; pl = 1; }
    out.x = hip.x + ux * a + px / pl * h;
    out.y = hip.y + uy * a + py / pl * h;
    out.z = hip.z + uz * a + pz / pl * h;
    return out;
  }

  var HIP_HALF = 0.115;   // lateral hip offset (m)
  var THIGH = 0.46, SHIN = 0.46, ANKLE_H = 0.09;

  function createGait(groundHeightAt) {
    var ground = groundHeightAt || function () { return 0; };
    function makeFoot(side) {
      return {
        side: side, planted: true,
        pos: { x: 0, y: 0, z: 0 },       // current world foot (ankle ground point)
        from: { x: 0, y: 0, z: 0 }, to: { x: 0, y: 0, z: 0 },
        t: 0, dur: 0.3, yaw: Math.PI, pitch: 0, age: 0
      };
    }
    var feet = [makeFoot(-1), makeFoot(1)]; // left(+?) side -1, right +1 (lateral sign)
    var state = {
      feet: feet, hipYaw: Math.PI, bob: 0, lean: 0, roll: 0,
      phaseDist: 0, stepCount: 0, duty: 0.66, stride: 0.8,
      events: [], initialized: false, speed: 0
    };
    var lastRoot = { x: 0, z: 0 };

    function stanceTarget(root, hipYaw, side, out) {
      /* lateral axis: right of facing dir (sin,cos) is (cos,-sin);
         crouch stance widens slightly for stability */
      var lx = Math.cos(hipYaw), lz = -Math.sin(hipYaw);
      var wide = HIP_HALF * 1.35 * (1 + 0.30 * (state.crouchK || 0));
      out.x = root.x + lx * side * wide;
      out.z = root.z + lz * side * wide;
      out.y = ground(out.x, out.z);
      return out;
    }
    var _t = { x: 0, y: 0, z: 0 };

    function startSwing(foot, root, vel, hipYaw, dur, lead) {
      foot.planted = false;
      foot.t = 0; foot.dur = Math.max(0.12, dur); foot.age = 0;
      foot.from.x = foot.pos.x; foot.from.y = foot.pos.y; foot.from.z = foot.pos.z;
      var lx = Math.cos(hipYaw), lz = -Math.sin(hipYaw);
      var wide2 = HIP_HALF * 1.35 * (1 + 0.30 * (state.crouchK || 0));
      foot.to.x = root.x + vel.x * lead + lx * foot.side * wide2;
      foot.to.z = root.z + vel.z * lead + lz * foot.side * wide2;
      foot.to.y = ground(foot.to.x, foot.to.z);
    }

    /* root {x,y,z} feet-level body position; vel {x,z}; facingYaw.
       Returns state with feet world positions + touchdown events. */
    state.update = function (dt, root, vel, facingYaw, crouchK) {
      state.crouchK = crouchK || 0;
      state.events.length = 0;
      if (dt <= 0) return state;
      var speed = Math.hypot(vel.x, vel.z);
      state.speed = speed;
      var moving = speed > 0.25;
      var moveHeading = moving ? Math.atan2(vel.x, vel.z) : facingYaw;
      var rel = wrap(moveHeading - facingYaw);
      /* hips turn part-way toward movement (strafe/backpedal gait),
         chest keeps facing the view */
      var hipTarget = facingYaw + clamp(rel, -1.15, 1.15) * 0.55;
      var dHip = wrap(hipTarget - state.hipYaw);
      var maxTurn = (moving ? 6.5 : 4.5) * dt;
      state.hipYaw = wrap(state.hipYaw + clamp(dHip, -maxTurn, maxTurn));

      if (!state.initialized) {
        feet.forEach(function (f) {
          stanceTarget(root, state.hipYaw, f.side, f.pos);
          f.yaw = state.hipYaw;
        });
        state.initialized = true;
        lastRoot.x = root.x; lastRoot.z = root.z;
        return state;
      }

      var groundDist = Math.hypot(root.x - lastRoot.x, root.z - lastRoot.z);
      lastRoot.x = root.x; lastRoot.z = root.z;
      if (moving) state.phaseDist += groundDist;

      /* stride/duty by speed: walk 2.2 -> jog 4.4. v4 (Nabil: jog
         «تقفز وكأنها في الفضاء», tactical walk good): walk values
         untouched; jog stride capped 2.05->1.60 (higher step
         frequency), duty 0.46->0.54 (less flight), lower foot lift. */
      var runK = clamp((speed - 2.4) / 1.8, 0, 1);
      state.runK = runK;
      state.duty = 0.66 - 0.12 * runK + 0.07 * state.crouchK;
      state.stride = Math.min(clamp(0.55 + speed * 0.34, 0.62, 2.05),
        1.30 + Math.max(0, speed - 2.4) * 0.15) * (1 - 0.34 * state.crouchK); // crouch: shorter steps
      var stepTime = moving ? state.stride / speed : 0.4;
      var swingDur = clamp(stepTime * 2 * (1 - state.duty), 0.16, 0.55);
      var lift = (0.06 + 0.07 * runK + clamp(speed * 0.012, 0, 0.05)) * (1 - 0.45 * state.crouchK); // crouch: low quiet steps

      var mvx = moving ? vel.x / speed : Math.sin(state.hipYaw);
      var mvz = moving ? vel.z / speed : Math.cos(state.hipYaw);

      feet.forEach(function (foot, i) {
        var other = feet[1 - i];
        foot.age += dt;
        if (foot.planted) {
          /* PLANTED: pos is never written here — the no-slide invariant */
          var relX = foot.pos.x - root.x, relZ = foot.pos.z - root.z;
          var along = relX * mvx + relZ * mvz;         // + ahead, - behind
          stanceTarget(root, state.hipYaw, foot.side, _t);
          var stanceErr = Math.hypot(foot.pos.x - _t.x, foot.pos.z - _t.z);
          var needStep = false;
          if (moving) {
            /* step when the planted foot falls behind the stride window,
               or is far from where the hip wants it (direction change) */
            if (along < -state.stride * 0.52) needStep = true;
            if (stanceErr > state.stride * 0.95 && along < 0.05) needStep = true;
          } else if (stanceErr > 0.20) {
            needStep = true; // idle re-plant / turn in place
          }
          /* alternate feet; running allows brief flight (both swinging) */
          var canStep = other.planted || runK > 0.35 || !moving;
          if (needStep && canStep) {
            var lead = moving ? swingDur + stepTime * 0.42 : 0;
            startSwing(foot, root, vel, state.hipYaw,
              moving ? swingDur : 0.30, lead);
          }
        }
        if (!foot.planted) {
          foot.t += dt / foot.dur;
          var t = Math.min(foot.t, 1);
          var e = smooth(t);
          foot.pos.x = foot.from.x + (foot.to.x - foot.from.x) * e;
          foot.pos.z = foot.from.z + (foot.to.z - foot.from.z) * e;
          var gy = ground(foot.pos.x, foot.pos.z);
          var arc = Math.sin(t * Math.PI) * lift;
          foot.pos.y = Math.max(gy, foot.from.y + (foot.to.y - foot.from.y) * e + arc);
          foot.pitch = -0.5 + t * 0.85; // toe-up reach -> plant flat
          if (t >= 1) {
            foot.planted = true;
            foot.pos.x = foot.to.x; foot.pos.z = foot.to.z;
            foot.pos.y = ground(foot.pos.x, foot.pos.z);
            foot.pitch = 0;
            state.stepCount++;
            state.events.push({
              type: 'touchdown', side: foot.side, speed: speed,
              x: foot.pos.x, y: foot.pos.y, z: foot.pos.z
            });
          }
        } else {
          /* stance heel-toe roll by root passing over the foot */
          var relX2 = foot.pos.x - root.x, relZ2 = foot.pos.z - root.z;
          var along2 = relX2 * mvx + relZ2 * mvz;
          foot.pitch = clamp(-along2 * 0.55, -0.42, 0.42);
          foot.pos.y = ground(foot.pos.x, foot.pos.z);
        }
        foot.yaw = state.hipYaw + foot.side * 0.05;
      });

      /* vertical bob + lean from gait phase (distance-based) */
      var cyc = state.phaseDist / Math.max(state.stride, 0.01);
      /* v4: bob amp capped at walk level (was 1.6x at jog = 7.5cm
         peak-to-peak float); jog coefficients grounded (~3cm pp).
         Walk bob identical to v3. */
      var amp = clamp(speed / 2.2, 0, 1);
      state.bob = moving
        ? (-Math.abs(Math.sin(cyc * Math.PI)) * (0.032 - 0.012 * runK) +
           runK * Math.sin(cyc * Math.PI * 2) * 0.005) * amp * (1 - 0.55 * state.crouchK)
        : Math.sin(performanceNow() * 0.0016) * 0.006; // idle breathing
      state.roll = moving ? Math.sin(cyc * Math.PI) * 0.045 * amp : 0;
      state.lean = clamp(speed * 0.028, 0, 0.14);
      return state;
    };
    function performanceNow() {
      return (typeof performance !== 'undefined' ? performance.now() : Date.now());
    }
    state.reset = function (root, facingYaw) {
      state.initialized = false;
      state.hipYaw = facingYaw;
      state.phaseDist = 0; state.stepCount = 0;
      if (root) state.update(0.016, root, { x: 0, z: 0 }, facingYaw);
    };
    return state;
  }

  var api = {
    createGait: createGait, solveKnee: solveKnee,
    HIP_HALF: HIP_HALF, THIGH: THIGH, SHIN: SHIN, ANKLE_H: ANKLE_H,
    clamp: clamp, wrap: wrap
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NG7OP_GAIT = api;
})(typeof window !== 'undefined' ? window : globalThis);
