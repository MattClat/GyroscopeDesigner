// B-rep build with OpenCascade (WASM) for the moon preset: solids build, volumes agree with the
// analytic model, and the STEP assembly carries named parts and purchased hardware.
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import opencascade from "replicad-opencascadejs";
import { makeSphere, measureVolume, setOC } from "replicad";
import { assemblySTEP, buildCad, isValidShape, placed } from "../src/cad/build";
import { overallDimensions } from "../src/engine/dimensions";
import { resolve } from "../src/engine/resolver";
import { createDesign, MATERIALS } from "../src/model/defaults";
import { presetById } from "../src/model/presets";

beforeAll(async () => {
  const oc = await (opencascade as unknown as (o: object) => Promise<unknown>)({
    locateFile: () => path.resolve("node_modules/replicad-opencascadejs/dist/replicad_single.wasm"),
    print: () => undefined,
    printErr: () => undefined,
  });
  setOC(oc as Parameters<typeof setOC>[0]);
}, 60000);

describe("CAD export", () => {
  it("moon on the axis: parts match the analytic volumes and the STEP names every part", async () => {
    const m = resolve(presetById("moon-axis")!.make());
    const parts = buildCad(m, { mode: "compensated", pose: "rest" });
    const vol = (name: string) => measureVolume(parts.find((p) => p.name === name)!.shape);
    const analytic = (mass: number, material: string, factor: number) => (mass / (MATERIALS[material as "PETG"].density * factor)) * 1000;
    // pads add and pockets/holes remove a little material: within 5 %
    for (const r of m.rings) expect(vol(r.name) / analytic(r.mass.m, r.material, r.densityFactor)).toBeGreaterThan(0.95);
    for (const c of m.moon!.crescents) {
      const ratio = vol(c.name) / analytic(c.ring.mass.m, c.ring.material, c.ring.densityFactor);
      expect(ratio).toBeGreaterThan(0.95);
      expect(ratio).toBeLessThan(1.05);
    }
    const step = await assemblySTEP(parts).text();
    for (const name of ["Ring A", "Ring B", "Big crescent", "Small crescent", "PURCHASED_Bushing", "PURCHASED_Pin_3x"]) expect(step).toContain(name);
    // two axle pins, ring A's two bushings, ring B's bushings, two stand arms x 2 stacked
    expect(parts.filter((p) => p.name.startsWith("PURCHASED_Bushing")).length).toBe(m.bom.find((l) => l.item.startsWith("PURCHASED_Bushing"))!.qty);
  }, 120000);

  it("C-rings with rounded ends export as full solids for every profile (regression: tangent end caps)", () => {
    for (const kind of ["spherical-band", "rectangular", "flat-tube"] as const) {
      const d = createDesign(3);
      d.rings.forEach((r) => (r.profile.kind = kind));
      d.rings[1].arc.coverage = 250;
      d.rings[1].arc.endStyle = "round";
      const m = resolve(d);
      const warnings: string[] = [];
      const parts = buildCad(m, { mode: "compensated", pose: "rest", warn: (w) => warnings.push(w) });
      const r = m.rings[1];
      const v = measureVolume(parts.find((p) => p.name === r.name)!.shape);
      const analytic = (r.mass.m / (MATERIALS[r.material as "PETG"].density * r.densityFactor)) * 1000;
      expect(v / analytic).toBeGreaterThan(0.95);
      expect(v / analytic).toBeLessThan(1.1);
      expect(warnings, kind).toEqual([]);
    }
  }, 180000);

  it("full flat-tube rings keep every pivot feature (regression: invalid solid after a cap counterbore)", () => {
    const m = resolve(presetById("minimal-2")!.make());
    for (const mode of ["compensated", "nominal"] as const) {
      const warnings: string[] = [];
      const parts = buildCad(m, { mode, pose: "rest", warn: (w) => warnings.push(w) });
      expect(warnings, mode).toEqual([]);
      for (const p of parts.filter((x) => !x.purchased)) expect(isValidShape(p.shape), p.name).toBe(true);
    }
  }, 120000);

  it("viewer CAD detail: every printed part meshes with its holes (more triangles than a plain ring)", () => {
    const m = resolve(presetById("moon-axis")!.make());
    const parts = buildCad(m, { mode: "nominal", pose: "zero" });
    const printed = parts.filter((p) => !p.purchased && !p.key.startsWith("hw:"));
    expect(printed.map((p) => p.key)).toEqual(expect.arrayContaining(["ring:0", "ring:1", "platform", "stand", "moon-big", "moon-small"]));
    for (const p of printed) {
      const ms = p.shape.mesh({ tolerance: 0.04, angularTolerance: 0.15 });
      expect(ms.triangles.length, p.key).toBeGreaterThan(30);
      expect(ms.vertices.length % 3, p.key).toBe(0);
      expect(ms.normals.length, p.key).toBe(ms.vertices.length);
    }
  }, 120000);

  it("overall dimensions (Size tab) match the CAD assembly's bounding box", () => {
    const m = resolve(presetById("moon-axis")!.make());
    const parts = buildCad(m, { mode: "nominal", pose: "rest" });
    const mn = [Infinity, Infinity, Infinity];
    const mx = [-Infinity, -Infinity, -Infinity];
    for (const p of parts) {
      const b = (placed(p) as unknown as { boundingBox: { bounds: number[][] } }).boundingBox.bounds;
      for (let i = 0; i < 3; i++) {
        mn[i] = Math.min(mn[i], b[0][i]);
        mx[i] = Math.max(mx[i], b[1][i]);
      }
    }
    const d = overallDimensions(m);
    for (let i = 0; i < 3; i++) expect(Math.abs(d.size[i] - (mx[i] - mn[i]))).toBeLessThan(0.5);
  }, 120000);

  it("double cup: the top cup is its own part, and the ball, platform and top cup do not overlap", async () => {
    const d = presetById("moon-axis")!.make();
    d.platform.seat = "double-cup";
    const m = resolve(d);
    const warnings: string[] = [];
    const parts = buildCad(m, { mode: "nominal", pose: "rest", warn: (w) => warnings.push(w) });
    expect(warnings).toEqual([]);
    const top = parts.find((p) => p.key === "platform-top")!;
    const plat = parts.find((p) => p.key === "platform")!;
    expect(top.name).toBe("Top cup");
    const pl = m.platform;
    // both in the platform body's frame: the ball (max size) and the two parts must not overlap
    const up = pl.up;
    const ball = makeSphere(d.platform.ballMaxDiameter / 2).translate(up[0] * pl.ballCenter, up[1] * pl.ballCenter, up[2] * pl.ballCenter);
    type S = Parameters<typeof measureVolume>[0];
    const overlap = (a: S, b: S) => measureVolume((a as unknown as { intersect: (o: unknown) => S }).intersect(b));
    expect(overlap(top.shape, ball.clone())).toBeLessThan(0.5);
    expect(overlap(plat.shape, ball.clone())).toBeLessThan(0.5);
    expect(overlap(top.shape, plat.shape)).toBeLessThan(0.5);
    // the top cup mirrors the bottom seat (no ballast pocket): close to the platform without its pocket
    expect(measureVolume(top.shape)).toBeGreaterThan(0.3 * measureVolume(plat.shape));
    const step = await assemblySTEP(parts).text();
    expect(step).toContain("Top cup");
  }, 120000);
});
