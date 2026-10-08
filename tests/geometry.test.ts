// Viewer meshes must be closed and outward-wound, or faces disappear under back-face culling.
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { createDesign } from "../src/model/defaults";
import { resolve } from "../src/engine/resolver";
import { profileMoment } from "../src/engine/mass";
import { ringGeometry } from "../src/viewer/geometry";

/** Signed volume by the divergence theorem: positive and exact only for a closed, outward-wound mesh. */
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

/** Stored vertex normals must agree with the triangle winding. */
function normalsAgree(g: THREE.BufferGeometry) {
  const p = g.getAttribute("position");
  const n = g.getAttribute("normal");
  let bad = 0;
  for (let i = 0; i < p.count; i += 3) {
    const a = new THREE.Vector3().fromBufferAttribute(p, i);
    const fn = new THREE.Vector3().fromBufferAttribute(p, i + 1).sub(a).cross(new THREE.Vector3().fromBufferAttribute(p, i + 2).sub(a));
    if (fn.length() < 1e-9) continue;
    if (fn.dot(new THREE.Vector3().fromBufferAttribute(n, i)) < 0) bad++;
  }
  return bad;
}

describe("ring meshes", () => {
  for (const kind of ["spherical-band", "rectangular", "flat-tube", "channel"] as const)
    for (const coverage of [360, 250])
      it(`${kind}, ${coverage}° with square ends: closed and outward (volume matches)`, () => {
        const d = createDesign(2);
        d.rings[0].profile.kind = kind;
        d.rings[0].arc.coverage = coverage;
        d.rings[0].arc.endStyle = "square";
        const r = resolve(d).rings[0];
        const exact = profileMoment(r.poly, 1, 0) * (r.arc.end - r.arc.start);
        const g = ringGeometry(r);
        expect(signedVolume(g) / exact).toBeGreaterThan(0.995);
        expect(signedVolume(g) / exact).toBeLessThan(1.005);
        expect(normalsAgree(g)).toBe(0);
      });

  it("rounded C-ring ends add volume (outward) and window walls agree with their normals", () => {
    const d = createDesign(2);
    d.rings[0].arc.coverage = 250;
    d.rings[0].arc.endStyle = "round";
    d.rings[0].decoration = { windows: { enabled: true, count: 4, angularWidth: 20, heightFraction: 0.5 }, minLigament: 1.6, pivotKeepOut: 3 };
    const r = resolve(d).rings[0];
    const g = ringGeometry(r);
    expect(normalsAgree(g)).toBe(0);
    d.rings[0].arc.endStyle = "square";
    const square = ringGeometry(resolve(d).rings[0]);
    expect(signedVolume(g)).toBeGreaterThan(signedVolume(square) + 10);
  });
});
