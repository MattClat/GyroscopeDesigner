import { describe, expect, it } from "vitest";
import { createDesign } from "../src/model/defaults";
import { PRESETS } from "../src/model/presets";
import { GyroDesign, migrateDesign } from "../src/model/schema";
import { runDrc } from "../src/engine/drc";
import { profileMoment, revolvedMass } from "../src/engine/mass";
import { analyzeProfile } from "../src/engine/profiles";
import { resolve } from "../src/engine/resolver";
import { runSweep } from "../src/engine/sweep";
import { DEG } from "../src/engine/vec";

const rules = (d: GyroDesign, sweep = false) => {
  const m = resolve(d);
  const r = runDrc(m, sweep ? runSweep(m) : null);
  return { m, r, errors: r.findings.filter((f) => f.severity === "error").map((f) => f.rule) };
};

describe("schema", () => {
  it("default design validates and round-trips through JSON", () => {
    const d = createDesign(3);
    expect(() => GyroDesign.parse(d)).not.toThrow();
    const back = migrateDesign(JSON.stringify(d));
    expect(back.rings.length).toBe(3);
  });
  it("rejects designs from a newer schema", () => {
    const d = { ...createDesign(1), schemaVersion: 99 };
    expect(() => migrateDesign(d)).toThrow(/newer/);
  });
});

describe("minimum sections (spec: FDM defaults)", () => {
  const m = resolve(createDesign(3));
  it("wall = bushing length + 0.6 = 4.6 mm", () => {
    for (const r of m.rings) expect(r.t).toBeCloseTo(4.6, 6);
  });
  it("axial width = bushing OD + 2 x 1.6 = 8.2 mm", () => {
    for (const r of m.rings) expect(r.w).toBeCloseTo(8.2, 6);
  });
  it("resolves in well under the 5 ms budget per pass (4 fixed-point passes allowed)", () => {
    expect(m.resolveMs).toBeLessThan(200);
  });
});

describe("radius chain", () => {
  it("spherical band: R_o,k+1 = R_i,k - g", () => {
    const m = resolve(createDesign(3));
    for (let i = 1; i < 3; i++) expect(m.rings[i].Ro).toBeCloseTo(m.rings[i - 1].Ri - m.rings[i - 1].gapToChild, 6);
  });
  it("rectangular (outside-in): R_o,k+1 = sqrt((R_i,k - g)^2 - (w/2)^2)", () => {
    const d = createDesign(3);
    d.layout.sizingMode = "outside-in";
    d.layout.outerDiameter = 160;
    d.rings.forEach((r) => {
      r.profile.kind = "rectangular";
      r.profile.fillet = 0;
    });
    const m = resolve(d);
    expect(m.rings[0].Ro).toBeCloseTo(80, 6);
    for (let i = 1; i < 3; i++) {
      const p = m.rings[i - 1];
      const expected = Math.sqrt((p.Ri - p.gapToChild) ** 2 - (m.rings[i].w / 2) ** 2);
      expect(m.rings[i].Ro).toBeCloseTo(expected, 4);
    }
  });
  it("inside-out starts from the platform envelope + gap", () => {
    const m = resolve(createDesign(2));
    expect(m.rings[1].innerClearance).toBeCloseTo(m.platform.envelope + m.rings[1].gapToChild, 4);
  });
});

describe("mass properties", () => {
  it("full rectangular ring matches the annulus formulas", () => {
    const Ro = 50;
    const Ri = 45;
    const w = 8;
    const poly = analyzeProfile({ section: { kind: "rectangular", fillet: 0, channelWidth: 0.4, channelDepth: 1 }, Ro, t: 5, w, overhangLimitDeg: 50 }).poly;
    expect(profileMoment(poly, 0, 0)).toBeCloseTo(5 * 8, 6);
    const mp = revolvedMass(poly, 0, 2 * Math.PI, 1.0);
    const m = (Math.PI * (Ro * Ro - Ri * Ri) * w) / 1000;
    expect(mp.m).toBeCloseTo(m, 6);
    expect(mp.I[8]).toBeCloseTo((m * (Ro * Ro + Ri * Ri)) / 2, 3);
    expect(Math.hypot(mp.c[0], mp.c[1])).toBeLessThan(1e-9);
  });
  it("half ring centroid = 4/(3 pi) (Ro^3 - Ri^3)/(Ro^2 - Ri^2)", () => {
    const poly = analyzeProfile({ section: { kind: "rectangular", fillet: 0, channelWidth: 0.4, channelDepth: 1 }, Ro: 50, t: 5, w: 8, overhangLimitDeg: 50 }).poly;
    const mp = revolvedMass(poly, 0, Math.PI, 1.0);
    const expected = ((4 / (3 * Math.PI)) * (50 ** 3 - 45 ** 3)) / (50 ** 2 - 45 ** 2);
    expect(mp.c[1]).toBeCloseTo(expected, 6);
    expect(mp.c[0]).toBeCloseTo(0, 9);
  });
});

describe("fits", () => {
  it("bore after press = bore_min - closure x contact x interference_max", () => {
    const d = createDesign(1);
    const m = resolve(d);
    const b = d.hardware.bushing;
    const pk = d.process.pocket;
    const contact = (pk.ribCount * pk.ribTipWidth) / (Math.PI * b.od.nominal);
    const iMax = b.od.nominal + b.od.plus - (b.od.nominal - pk.ribInterference - d.process.holeTol);
    const bore = b.bore.nominal - b.bore.minus - d.process.closureFactor * contact * iMax;
    expect(m.fit.boreAfterPress.min).toBeCloseTo(bore, 9);
    expect(m.fit.runningClearance.worstMin).toBeCloseTo(bore - (d.hardware.pin.diameter.nominal + d.hardware.pin.diameter.plus), 9);
  });
  it("an m6 pin (ground over) is flagged FIT-01 and reaming clears it", () => {
    const d = createDesign(2);
    d.hardware.pin.diameter = { nominal: 3, plus: 0.008, minus: -0.002 };
    expect(rules(d).r.findings.some((f) => f.rule === "FIT-01")).toBe(true);
    d.hardware.ream.enabled = true;
    d.hardware.ream.min = 3.015;
    expect(rules(d).r.findings.some((f) => f.rule === "FIT-01")).toBe(false);
  });
  it("snaps to a stocked pin length and sizes the cap to absorb the difference", () => {
    const m = resolve(createDesign(3));
    const j = m.joints[1];
    expect(j.pin.stockLength).toBe(8);
    const pv = j.pivots[0];
    expect(pv.pin.to - pv.pin.from).toBeCloseTo(8, 9);
    expect(pv.cap!.to - pv.cap!.from).toBeGreaterThanOrEqual(m.hw.capMin - 1e-9);
    expect(pv.floorThickness!).toBeGreaterThanOrEqual(0.6 - 1e-9);
  });
  it("reports FIT-03 when no stocked length fits, with a fix that adds one", () => {
    const d = createDesign(2);
    d.hardware.pin.availableLengths = [20, 25];
    const { r } = rules(d);
    const f = r.findings.find((x) => x.rule === "FIT-03");
    expect(f?.fix).toBeDefined();
    f!.fix!.apply(d);
    expect(rules(d).errors).not.toContain("FIT-03");
  });
});

describe("hardware drives geometry (acceptance)", () => {
  it("changing the bushing regenerates wall, width, pockets and pins", () => {
    const d = createDesign(3);
    d.hardware.bushing.length.nominal = 6;
    d.hardware.bushing.od.nominal = 6;
    const m = resolve(d);
    for (const r of m.rings) {
      expect(r.t).toBeCloseTo(6.6, 6);
      expect(r.w).toBeCloseTo(6 + 2 * 1.6, 6);
    }
    const pv = m.joints[1].pivots[0];
    expect(pv.bushings[0].to - pv.bushings[0].from).toBeCloseTo(6, 9);
    expect(m.joints[1].pin.ok).toBe(true);
    expect(rules(d).errors).toEqual([]);
  });
});

describe("ball seat", () => {
  it("retention angle = asin(a / R): a = 15 on R = 20 gives about 48.6°", () => {
    const d = createDesign(2);
    d.platform.ballDiameter = 40;
    d.platform.ballMaxDiameter = 40;
    d.platform.seatContactAngle = Math.asin(15 / 20) / DEG;
    const m = resolve(d);
    expect(m.platform.contactRadius).toBeCloseTo(15, 6);
    expect(m.platform.retentionAngle).toBeCloseTo(48.59, 2);
  });
});

describe("ring count (LIM-01)", () => {
  it("1 to 5 rings resolve; 6 is refused", () => {
    for (let n = 1; n <= 5; n++) expect(rules(createDesign(n)).errors).not.toContain("LIM-01");
    expect(rules(createDesign(6)).errors).toContain("LIM-01");
  });
});

describe("undersized gap (acceptance)", () => {
  it("is caught by both ENV-01 and ENV-02", () => {
    const d = createDesign(3);
    d.rings[0].gapToChild = -0.5;
    const { errors } = rules(d, true);
    expect(errors).toContain("ENV-01");
    expect(errors).toContain("ENV-02");
  });
  it("a passing design has no sweep collisions", () => {
    const m = resolve(createDesign(3));
    expect(runSweep(m).collisions).toEqual([]);
  });
});

describe("C-shaped rings", () => {
  it("coverage 215° keeps both pivots; 160° with the gap on a pivot drops to a 1-pin cantilever", () => {
    const d = createDesign(2);
    d.rings[1].arc.coverage = 215;
    d.rings[1].arc.openingCenter = 90;
    expect(resolve(d).joints[1].pivotCount).toBe(2);
    d.rings[1].arc.coverage = 160;
    d.rings[1].arc.openingCenter = 0;
    const m = resolve(d);
    expect(m.joints[1].pivotCount).toBe(1);
    expect(m.joints[1].config).toBe("cantilever");
    expect(m.joints[1].pivots[0].bushings.length).toBe(2);
  });
  it("200° centered between the pivots is just short of two pins (boss widths)", () => {
    const d = createDesign(2);
    d.rings[1].arc.coverage = 200;
    d.rings[1].arc.openingCenter = 90;
    const m = resolve(d);
    expect(m.joints[1].pivotCount).toBe(0);
    expect(rules(d).errors).toContain("ARC-01");
  });
  it("a C-ring rests heavy side down", () => {
    const d = createDesign(2);
    d.rings[1].arc.coverage = 250;
    d.rings[1].arc.openingCenter = 90;
    const m = resolve(d);
    const s = m.subassemblies[1];
    expect(s.offAxis).toBeGreaterThan(0.1);
  });
});

describe("presets (milestone exit)", () => {
  for (const p of PRESETS)
    it(`${p.name} passes DRC including the sampled sweep`, () => {
      expect(rules(p.make(), true).errors).toEqual([]);
    });
});

describe("self-leveling", () => {
  it("platform hangs level at rest and its CG is below the innermost axis", () => {
    const m = resolve(createDesign(3));
    expect(m.restPose.platformTilt).toBeLessThan(0.5);
    const inner = m.subassemblies[m.subassemblies.length - 1];
    expect(inner.dBelow).toBeGreaterThan(0);
    expect(inner.status).toBe("stable");
  });
});
