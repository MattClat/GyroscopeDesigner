// Double-cup seat: the seat repeated upside down above the ball captures it; the ring makes room.
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { runDrc } from "../src/engine/drc";
import { CUP_WALL, shellPieceVolume, shellPolygon } from "../src/engine/platform";
import { resolve } from "../src/engine/resolver";
import { runSweep } from "../src/engine/sweep";
import { presetById } from "../src/model/presets";
import { dot } from "../src/engine/vec";
import { shellPieceGeometry } from "../src/viewer/geometry";

function signedVolume(g: THREE.BufferGeometry) {
  const p = g.getAttribute("position");
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let v = 0;
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1);
    c.fromBufferAttribute(p, i + 2);
    v += a.dot(b.clone().cross(c)) / 6;
  }
  return v;
}

const doubleCup = () => {
  const d = presetById("moon-axis")!.make();
  d.platform.seat = "double-cup";
  return d;
};

describe("double-cup seat", () => {
  it("repeats the seat upside down above the ball: cup, plate and spokes to the same ring", () => {
    const m = resolve(doubleCup());
    const pl = m.platform;
    expect(pl.cupShell!.top).toBe(true);
    expect(pl.cupShell!.pieces.map((p) => p.part)).toEqual(["platform", "top"]);
    // the top plate mirrors the bottom one through the ball center
    expect(pl.topSeat!.plate.z0).toBeCloseTo(2 * pl.ballCenter - pl.plate.z1, 9);
    expect(pl.topSeat!.plate.z1).toBeCloseTo(2 * pl.ballCenter - pl.plate.z0, 9);
    const bottom = pl.spokes.filter((s) => !s.top);
    const top = pl.spokes.filter((s) => s.top);
    expect(top.length).toBe(bottom.length);
    expect(top.length).toBeGreaterThan(0);
    // top spokes start above the ball, bottom ones below
    for (const s of top) expect(dot(s.from, pl.up)).toBeGreaterThan(pl.ballCenter + pl.ballDesignRadius * 0.5);
    for (const s of bottom) expect(dot(s.from, pl.up)).toBeLessThan(pl.ballCenter - pl.ballDesignRadius * 0.5);
    // the ball stays in the center
    expect(pl.ballCenter).toBe(0);
  });

  it("captures the ball and the inner ring grows to clear the top seat; checks stay clean", () => {
    const single = doubleCup();
    single.platform.seat = "cup";
    const m1 = resolve(single);
    const m = resolve(doubleCup());
    expect(m.platform.retentionAngle).toBe(180);
    expect(m.platform.envelope).toBeGreaterThanOrEqual(Math.hypot(m.platform.topSeat!.plate.r, m.platform.topSeat!.plate.z1) - 1e-9);
    const N = m.rings.length;
    expect(m.rings[N - 1].innerClearance).toBeGreaterThan(m.platform.envelope);
    expect(m.rings[N - 1].Ro).toBeGreaterThanOrEqual(m1.rings[N - 1].Ro - 1e-6);
    const drc = runDrc(m, runSweep(m));
    expect(drc.findings.filter((f) => f.rule === "PHY-02")).toEqual([]);
    expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
  });

  it("cup walls stay outside the ball", () => {
    const m = resolve(doubleCup());
    const pl = m.platform;
    for (const pc of pl.cupShell!.pieces)
      for (const [rho, z] of shellPolygon(pc, pl.ballCenter)) expect(Math.hypot(rho, z - pl.ballCenter)).toBeGreaterThanOrEqual(pl.ballDesignRadius - 1e-6);
    expect(pl.ballDesignRadius).toBeGreaterThan(m.design.platform.ballMaxDiameter / 2);
    expect(CUP_WALL).toBeGreaterThan(1);
  });

  it("viewer meshes are closed, outward-wound and match the analytic volume", () => {
    const m = resolve(doubleCup());
    const pl = m.platform;
    for (const pc of pl.cupShell!.pieces) {
      const g = shellPieceGeometry(pc, pl.ballCenter, pl.e1, pl.e2, pl.up);
      const exact = shellPieceVolume(pc, pl.ballCenter).volume;
      const v = signedVolume(g);
      expect(v / exact, pc.name).toBeGreaterThan(0.97);
      expect(v / exact, pc.name).toBeLessThan(1.01);
    }
  });

  it("a single cup is unchanged: one piece, no top seat, retention from the contact angle", () => {
    const d = doubleCup();
    d.platform.seat = "cup";
    const m = resolve(d);
    expect(m.platform.cupShell!.pieces.length).toBe(1);
    expect(m.platform.topSeat).toBeNull();
    expect(m.platform.spokes.some((s) => s.top)).toBe(false);
    expect(m.platform.retentionAngle).toBeLessThan(90);
  });
});
