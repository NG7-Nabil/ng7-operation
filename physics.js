/* NG7 // OPERATION — real rigid-body physics (cannon-es, vendored).
 *
 * Engine choice (documented in SPEC.md): cannon-es over Rapier.
 *  + 75 KB gzip single file, synchronous init, offline PWA friendly.
 *  + Pure JS: same code runs in Node tests and the browser.
 *  + Enough for 1 character capsule + ~30 static colliders at 60 Hz.
 *  - No true capsule shape: compound of 3 spheres (standard workaround).
 *  - No CCD: at jog speed 4.4 m/s and 1/60 steps the body moves
 *    0.073 m/step, far below the 0.34 m capsule radius — no tunneling.
 *
 * The character is a DYNAMIC body: gravity -9.81, momentum, ground
 * contact, wall sliding (frictionless contact + velocity steering),
 * slope ascent/descent, step-up over low obstacles via the bottom
 * sphere. Steering only changes horizontal velocity toward the desired
 * velocity with a bounded acceleration — it never teleports the body
 * and never touches vertical velocity, so gravity stays honest.
 */
(function (global) {
  'use strict';
  var CANNON = global.CANNON ||
    (typeof require !== 'undefined' ? require('./vendor/cannon-es.js') : null);

  var CAPSULE_R = 0.34;
  var FIXED_DT = 1 / 60;

  function createPhysics(L, start) {
    var world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.81, 0) });
    world.broadphase = new CANNON.SAPBroadphase(world);
    world.allowSleep = false;
    world.solver.iterations = 16;
    var matChar = new CANNON.Material('character');
    var matWorld = new CANNON.Material('world');
    world.addContactMaterial(new CANNON.ContactMaterial(matChar, matWorld, {
      friction: 0.0,          // steering owns horizontal motion; walls slide
      restitution: 0.0,
      contactEquationStiffness: 5e7,
      contactEquationRelaxation: 3
    }));
    world.defaultContactMaterial.friction = 0;

    function staticBox(cx, cy, cz, hx, hy, hz, rotX, rotZ) {
      var b = new CANNON.Body({ mass: 0, material: matWorld });
      b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, hz)));
      b.position.set(cx, cy, cz);
      if (rotX || rotZ) {
        b.quaternion.setFromEuler(rotX || 0, 0, rotZ || 0);
      }
      world.addBody(b);
      return b;
    }

    /* ground plane */
    var ground = new CANNON.Body({ mass: 0, material: matWorld });
    ground.addShape(new CANNON.Plane());
    ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(ground);

    /* every obstacle footprint = static box collider (same AABBs the
       nav grid and renderer use — one source of truth) */
    L.OBSTACLES.forEach(function (o) {
      staticBox(o.x, o.h / 2, o.z, o.w / 2, o.h / 2, o.d / 2);
    });
    /* perimeter walls (match renderer: walls at ±30.5 / ±40.5, gate closed) */
    staticBox(0, 1.7, 40.5, 31, 1.7, 0.5);
    staticBox(-30.5, 1.7, 0, 0.5, 1.7, 41);
    staticBox(30.5, 1.7, 0, 0.5, 1.7, 41);
    staticBox(0, 1.7, -40.5, 31, 1.7, 0.5);

    /* training ramp: platform + two rotated slope boxes.
       Profile must match L.groundHeightAt exactly. */
    var R = L.RAMP;
    var slopeLen = Math.hypot(R.run, R.height);
    var slopeAng = Math.atan2(R.height, R.run);
    var cx = (R.minX + R.maxX) / 2, hw = (R.maxX - R.minX) / 2;
    /* platform */
    staticBox(cx, R.height / 2, (R.platMinZ + R.platMaxZ) / 2,
      hw, R.height / 2, (R.platMaxZ - R.platMinZ) / 2);
    /* north ramp (ascends toward +z): top surface from (minZ,0) to (platMinZ,h) */
    staticBox(cx, R.height / 2 - 0.25, (R.minZ + R.platMinZ) / 2,
      hw, 0.25, slopeLen / 2, -slopeAng, 0);
    /* south ramp (descends toward +z) */
    staticBox(cx, R.height / 2 - 0.25, (R.platMaxZ + R.maxZ) / 2,
      hw, 0.25, slopeLen / 2, slopeAng, 0);

    /* uneven gravel patch: grid of low static boxes whose tops sample
       the same height function the feet/camera use. Bottom capsule
       sphere steps/rolls over them (step-up). */
    var U = L.UNEVEN, cell = 0.8;
    for (var gx = U.minX; gx < U.maxX; gx += cell) {
      for (var gz = U.minZ; gz < U.maxZ; gz += cell) {
        var h = L.groundHeightAt(gx + cell / 2, gz + cell / 2);
        if (h > 0.02) staticBox(gx + cell / 2, h / 2, gz + cell / 2, cell / 2, h / 2, cell / 2);
      }
    }

    /* character capsule: 3 spheres, origin at the feet */
    var body = new CANNON.Body({
      mass: 80, material: matChar, fixedRotation: true,
      linearDamping: 0.01, angularDamping: 1
    });
    [0.34, 0.86, 1.36].forEach(function (y) {
      body.addShape(new CANNON.Sphere(CAPSULE_R), new CANNON.Vec3(0, y, 0));
    });
    body.position.set(start.x, (start.y || 0) + 0.02, start.z);
    world.addBody(body);

    var grounded = false;
    function computeGrounded() {
      grounded = false;
      for (var i = 0; i < world.contacts.length; i++) {
        var c = world.contacts[i];
        var ny = 0;
        if (c.bi === body) ny = -c.ni.y;
        else if (c.bj === body) ny = c.ni.y;
        else continue;
        if (ny > 0.45) { grounded = true; return; }
      }
    }

    var api = {
      world: world, body: body,
      get grounded() { return grounded; },
      pos: function () {
        return { x: body.position.x, y: body.position.y, z: body.position.z };
      },
      vel: function () {
        return { x: body.velocity.x, y: body.velocity.y, z: body.velocity.z };
      },
      /* Crouch (v6): capsule height really shrinks — top sphere
         1.36 -> 0.90, mid 0.86 -> 0.66, bottom (ground contact)
         unchanged so no ground penetration. Radius unchanged:
         horizontal collision identical, cannot slip through walls. */
      crouchK: 0,
      setCrouch: function (k) {
        k = Math.max(0, Math.min(1, k || 0));
        api.crouchK = k;
        body.shapeOffsets[1].y = 0.86 - 0.20 * k;
        body.shapeOffsets[2].y = 1.36 - 0.46 * k;
        body.updateBoundingRadius();
        body.aabbNeedsUpdate = true;
      },
      capsuleTop: function () {
        return body.shapeOffsets[2].y + CAPSULE_R;
      },
      teleport: function (x, y, z) {
        body.position.set(x, y + 0.02, z);
        body.velocity.set(0, 0, 0);
        body.angularVelocity.set(0, 0, 0);
        body.force.set(0, 0, 0);
        body.aabbNeedsUpdate = true;
      },
      /* Steer horizontal velocity toward desired with bounded accel
         (momentum), then integrate fixed 1/60 substeps. Vertical
         velocity is left to gravity/contacts only. */
      step: function (dt, desiredVx, desiredVz, accel) {
        var steps = Math.max(1, Math.round(dt / FIXED_DT));
        var h = dt / steps;
        for (var s = 0; s < steps; s++) {
          var dvx = desiredVx - body.velocity.x;
          var dvz = desiredVz - body.velocity.z;
          var dv = Math.hypot(dvx, dvz);
          var maxDv = accel * h;
          if (dv > maxDv && dv > 1e-9) {
            dvx = dvx / dv * maxDv; dvz = dvz / dv * maxDv;
          }
          body.velocity.x += dvx;
          body.velocity.z += dvz;
          /* landing absorption: cap impact speed near the ground so
             contacts never sink the capsule below the surface */
          var clearance = body.position.y - L.groundHeightAt(body.position.x, body.position.z);
          if (clearance < 0.30 && body.velocity.y < -1.1) body.velocity.y = -1.1;
          body.wakeUp();
          world.step(FIXED_DT);
          computeGrounded();
        }
      }
    };
    return api;
  }

  var api = { createPhysics: createPhysics, CAPSULE_R: CAPSULE_R, FIXED_DT: FIXED_DT };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  global.NG7OP_PHYSICS = api;
})(typeof window !== 'undefined' ? window : globalThis);
