// Double-cup seat: the ball is captured (cap + bands), the walls clear the ball, and the meshes are closed.
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { runDrc } from "../src/engine/drc";
import { CUP_WALL, shellPieceVolume, shellPolygon } from "../src/engine/platform";
import { resolve } from "../src/engine/resolver";
import { runSweep } from "../src/engine/sweep";
import { presetById } from "../src/model/presets";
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
  it("captures the ball: retention at any tilt, no PHY-02, clean checks", () => {
    const m = resolve(doubleCup());
    const cs = m.platform.cupShell!;
    expect(cs.top).toBe(true);
    expect(m.platform.retentionAngle).toBe(180);
    expect(cs.pieces.filter((p) => p.part === "cap").length).toBe(4); // cap + 3 tabs
    expect(cs.pieces.filter((p) => p.name === "band").length).toBe(3);
    // envelope reaches the cap tabs
    expect(m.platform.envelope).toBeGreaterThanOrEqual(cs.Rd + 2 * CUP_WALL - 1e-6);
    const drc = runDrc(m, runSweep(m));
    expect(drc.findings.filter((f) => f.rule === "PHY-02")).toEqual([]);
    expect(drc.findings.filter((f) => f.severity === "error").map((f) => f.message)).toEqual([]);
  });

  it("walls stay outside the ball and the cap tabs clear the bands", () => {
    const m = resolve(doubleCup());
    const pl = m.platform;
    const cs = pl.cupShell!;
    for (const pc of cs.pieces)
      for (const [rho, z] of shellPolygon(pc, pl.ballCenter)) expect(Math.hypot(rho, z - pl.ballCenter)).toBeGreaterThanOrEqual(pl.ballDesignRadius - 1e-6);
    // the tab's inner face below the cap rim sits outside the band's outer face
    const tab = cs.pieces.find((p) => p.name === "tab")!;
    expect(tab.pts[0][0]).toBeGreaterThan(cs.Rd + cs.t);
    // ball design radius exceeds the largest ball
    expect(pl.ballDesignRadius).toBeGreaterThan(m.design.platform.ballMaxDiameter / 2);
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

  it("a single cup is unchanged: one piece, retention from the contact angle", () => {
    const d = doubleCup();
    d.platform.seat = "cup";
    const m = resolve(d);
    expect(m.platform.cupShell!.pieces.length).toBe(1);
    expect(m.platform.retentionAngle).toBeLessThan(90);
  });
});
