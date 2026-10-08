import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { crescentGeom, planSdf } from "../src/engine/crescent";
import { runDrc } from "../src/engine/drc";
import { extrudedMass } from "../src/engine/mass";
import { resolve } from "../src/engine/resolver";
import { runSweep } from "../src/engine/sweep";
import { presetById } from "../src/model/presets";
import { ringGeometry } from "../src/viewer/geometry";

describe("crescent geometry", () => {
  const g = crescentGeom(60, 16, 250, Math.PI, 2);
  it("is t thick at the back and has no material opposite it", () => {
    expect(g.thicknessAt(Math.PI)).toBeCloseTo(16, 6);
    expect(g.innerAt(0)).toBeNull();
  });
  it("inner circle passes through the untruncated tips (span = coverage)", () => {
    const tipAngle = Math.PI - (250 / 2) * (Math.PI / 180);
    const tip = [60 * Math.cos(tipAngle), 60 * Math.sin(tipAngle)];
    const c = [-g.e * Math.cos(Math.PI), -g.e * Math.sin(Math.PI)];
    expect(Math.hypot(tip[0] - c[0], tip[1] - c[1])).toBeCloseTo(g.r, 6);
  });
  it("truncates the tips at the minimum tip width", () => {
    expect(g.thicknessAt(Math.PI + g.psiTip)).toBeCloseTo(2, 3);
    expect(g.psiTip).toBeLessThan((125 * Math.PI) / 180);
  });
  it("plan outline is closed and centered on the back", () => {
    expect(planSdf(g.plan, -52, 0)).toBeLessThan(0); // inside the back
    expect(planSdf(g.plan, 52, 0)).toBeGreaterThan(0); // in the opening
  });
  it("prism mass matches a fine numerical integration", () => {
    const mp = extrudedMass(g.plan, -4, 4, 1);
    let m = 0;
    let cx = 0;
    const h = 0.25;
    for (let x = -60; x <= 60; x += h)
      for (let y = -60; y <= 60; y += h)
        if (planSdf(g.plan, x, y) < 0) {
          m += h * h * 8 * 1e-3;
          cx += x * h * h * 8 * 1e-3;
        }
    expect(mp.m / m).toBeCloseTo(1, 2);
    expect(mp.c[0]).toBeCloseTo(cx / m, 0);
    expect(mp.c[0]).toBeLessThan(-30); // heavy at the back
  });
});

describe("moon presets", () => {
  it("offset preset: small crescent pushed out, swing limited, still clean", () => {
    const natural = resolve(presetById("moon")!.make()).rings[1];
    const d = presetById("moon-offset")!.make();
    const m = resolve(d);
    const drc = runDrc(m, runSweep(m));
    expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    expect(m.rings[1].Ro).toBeGreaterThan(natural.Ro + 8);
    expect(m.joints[1].type).toBe("limited");
    expect(m.joints[1].limits!.max).toBeGreaterThan(90);
    expect(m.restPose.platformTilt).toBeLessThan(1);
  });

  it("an eccentric crescent keeps its back thickness and its pins tucked in", () => {
    const g = crescentGeom(50, 16, 250, 0, 2, 0.1);
    expect(g.thicknessAt(0)).toBeCloseTo(16, 3);
    expect(g.outerAt(0)).toBeCloseTo(50, 3);
    expect(g.outerAt(Math.PI / 2)!).toBeLessThan(46);
  });

  for (const id of ["moon", "moon-pendant"])
    it(`${id}: pins automatically, passes DRC and the sweep, platform level at rest`, () => {
      const m = resolve(presetById(id)!.make());
      const drc = runDrc(m, runSweep(m));
      expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
      expect(m.restPose.platformTilt).toBeLessThan(1);
      // big crescent held at its back (one pin), small crescent pinned at the big one's sides (two pins)
      expect(m.joints[0].pivotCount).toBe(1);
      expect(m.joints[1].pivotCount).toBe(2);
      const [big, small] = m.rings;
      expect(big.crescent && small.crescent).toBeTruthy();
      for (const p of [...big.crescent!.thicknessAtPivots, ...small.crescent!.thicknessAtPivots]) expect(p.thickness).toBeGreaterThanOrEqual(4.1);
      // facing: the backs point opposite ways at the zero pose
      const bigBack = big.crescent!.back * (Math.PI / 180);
      const smallBackLocal = small.crescent!.back * (Math.PI / 180);
      const F = m.joints[1].frameInParent;
      const sb = [F[0] * Math.cos(smallBackLocal) + F[1] * Math.sin(smallBackLocal), F[3] * Math.cos(smallBackLocal) + F[4] * Math.sin(smallBackLocal)];
      expect(Math.cos(bigBack) * sb[0] + Math.sin(bigBack) * sb[1]).toBeLessThan(-0.9);
    });

  it("a thin small crescent cannot take side pins and is offered a connector ring", () => {
    const d = presetById("moon")!.make();
    d.rings[1].crescent.coverage = 160;
    d.rings[1].crescent.backAngle = 90;
    const drc = runDrc(resolve(d));
    const f = drc.findings.find((x) => x.rule === "ARC-01" && x.severity === "error");
    expect(f?.fix?.label).toMatch(/Insert a full ring/);
  });

  it("crescent mesh is a closed, outward-wound prism", () => {
    const r = resolve(presetById("moon")!.make()).rings[0];
    const g = ringGeometry(r);
    const p = g.getAttribute("position");
    let v = 0;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    for (let i = 0; i < p.count; i += 3) {
      a.fromBufferAttribute(p, i);
      b.fromBufferAttribute(p, i + 1);
      c.fromBufferAttribute(p, i + 2);
      v += a.dot(b.clone().cross(c)) / 6;
    }
    const exact = extrudedMass(r.plan!, r.zMin, r.zMax, 1000).m; // density 1000 g/cm3 -> mass = volume in mm3
    expect(v / exact).toBeCloseTo(1, 3);
  });
});

describe("moon crescents on the anchor axis", () => {
  it("preset: crescents pinned at their backs, inner gimbal levels the ball, DRC and sweep clean", () => {
    const m = resolve(presetById("moon-axis")!.make());
    const drc = runDrc(m, runSweep(m));
    expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    expect(m.moon!.crescents.length).toBe(2);
    // backs on opposite sides of the axis, each pinned once, ring A carried by both crescents
    expect(m.moon!.crescents.map((c) => c.side).sort()).toEqual([-1, 1]);
    for (const c of m.moon!.crescents) {
      expect(c.pin.ok).toBe(true);
      expect(c.ring.innerClearance).toBeGreaterThanOrEqual(m.rings[0].envelope + m.design.layout.defaultRadialGap - 1e-6);
    }
    expect(m.joints[0].pivots.map((p) => p.parentBody).sort()).toEqual(["moon-big", "moon-small"]);
    expect(m.restPose.platformTilt).toBeLessThan(1);
  });

  it("1 to 3 inner rings all resolve cleanly; a 4th is refused", () => {
    for (const n of [1, 2, 3]) {
      const d = presetById("moon-axis")!.make();
      d.rings = d.rings.slice(0, 1);
      while (d.rings.length < n) d.rings.push({ ...structuredClone(d.rings[0]), id: `r${d.rings.length}` });
      const drc = runDrc(resolve(d));
      expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.rule)).toEqual([]);
    }
    const d = presetById("moon-axis")!.make();
    while (d.rings.length < 4) d.rings.push({ ...structuredClone(d.rings[0]), id: `x${d.rings.length}` });
    expect(runDrc(resolve(d)).findings.some((f) => f.rule === "LIM-01")).toBe(true);
  });

  it("crescents whose tips overlap at similar radii are caught", () => {
    const d = presetById("moon-axis")!.make();
    d.moon!.big.radius = 58;
    d.moon!.small.radius = 57;
    d.moon!.big.coverage = 260;
    d.moon!.small.coverage = 260;
    const m = resolve(d);
    expect(m.moon!.clearance.min).toBeLessThan(1);
    expect(runDrc(m).findings.some((f) => f.rule === "ENV-04")).toBe(true);
  });
});

describe("locking a ring at an angle", () => {
  it("ring B locked at 45° is held there, the ball stays level, and the leveling note appears", () => {
    const d = presetById("moon-axis")!.make();
    d.rings[1].joint.type = "fixed";
    d.rings[1].joint.initialAngle = 45;
    const m = resolve(d);
    expect(m.restPose.angles[1]).toBeCloseTo(45, 6);
    expect(m.restPose.platformTilt).toBeLessThan(1);
    const drc = runDrc(m, runSweep(m));
    expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
    expect(drc.findings.some((f) => f.key === "LOCK:1")).toBe(true);
    expect(drc.findings.find((f) => f.key === "LOCK:leveling")?.message).toMatch(/1 axis/);
  });
});
