// three.js geometry built from the resolved model (display only; true B-rep comes from OCCT in milestone 2).
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { clipPolyZ } from "../engine/mass";
import type { P2 } from "../engine/profiles";
import type { ResolvedRing, StandPrimitive } from "../engine/types";
import type { Mat3, Vec3 } from "../engine/vec";

export const v = (p: Vec3) => new THREE.Vector3(p[0], p[1], p[2]);

export function mat3ToQuat(R: Mat3) {
  const m = new THREE.Matrix4().set(R[0], R[1], R[2], 0, R[3], R[4], R[5], 0, R[6], R[7], R[8], 0, 0, 0, 0, 1);
  return new THREE.Quaternion().setFromRotationMatrix(m);
}

/** Split a closed polygon into open runs at sharp corners so each run gets smooth normals. */
function sharpRuns(poly: P2[], angleDeg = 35): P2[][] {
  const n = poly.length;
  const sharp: boolean[] = poly.map((p, i) => {
    const a = poly[(i - 1 + n) % n];
    const b = poly[(i + 1) % n];
    const u = [p[0] - a[0], p[1] - a[1]];
    const w = [b[0] - p[0], b[1] - p[1]];
    const cos = (u[0] * w[0] + u[1] * w[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(w[0], w[1]) || 1);
    return cos < Math.cos((angleDeg * Math.PI) / 180);
  });
  let start = sharp.findIndex((s) => s);
  if (start < 0) return [[...poly, poly[0]]];
  const runs: P2[][] = [];
  let cur: P2[] = [poly[start]];
  for (let k = 1; k <= n; k++) {
    const i = (start + k) % n;
    cur.push(poly[i]);
    if (sharp[i]) {
      runs.push(cur);
      cur = [poly[i]];
    }
  }
  return runs.filter((r) => r.length >= 2);
}

/** Lathe a closed (r, z) polygon about local Z from angle a0 to a1 (radians, ring-local angle from +X). */
export function latheZ(poly: P2[], a0: number, a1: number, segPerRad = 24): THREE.BufferGeometry {
  const span = a1 - a0;
  const segs = Math.max(8, Math.ceil(Math.abs(span) * segPerRad));
  const parts = sharpRuns(poly).map((run) => {
    // LatheGeometry revolves (x = r, y = z) about Y; phi = alpha + pi/2 once rotated so Y -> Z
    const g = new THREE.LatheGeometry(
      run.map(([r, z]) => new THREE.Vector2(Math.max(r, 1e-4), z)),
      segs,
      a0 + Math.PI / 2,
      span,
    );
    g.rotateX(Math.PI / 2);
    return g;
  });
  const merged = mergeGeometries(
    parts.map((p) => {
      const q = p.toNonIndexed();
      q.deleteAttribute("uv");
      return q;
    }),
    false,
  );
  parts.forEach((p) => p.dispose());
  merged.computeBoundingSphere();
  return merged;
}

/** Reverse every triangle's winding and negate its normals (non-indexed geometry). */
function flipFaces(g: THREE.BufferGeometry) {
  const pos = g.getAttribute("position") as THREE.BufferAttribute;
  const nrm = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
  for (let i = 0; i < pos.count; i += 3) {
    for (const attr of [pos, nrm]) {
      if (!attr) continue;
      const x = attr.getX(i + 1), y = attr.getY(i + 1), z = attr.getZ(i + 1);
      attr.setXYZ(i + 1, attr.getX(i + 2), attr.getY(i + 2), attr.getZ(i + 2));
      attr.setXYZ(i + 2, x, y, z);
    }
  }
  if (nrm) for (let i = 0; i < nrm.count; i++) nrm.setXYZ(i, -nrm.getX(i), -nrm.getY(i), -nrm.getZ(i));
  pos.needsUpdate = true;
  if (nrm) nrm.needsUpdate = true;
  return g;
}

/**
 * Flat cap of a profile polygon at ring-local angle a. `outward` is the side the cap faces:
 * +1 = increasing angle (the end of an arc), -1 = decreasing angle (the start of an arc).
 */
function profileCap(poly: P2[], a: number, outward: 1 | -1): THREE.BufferGeometry {
  const shape = new THREE.Shape(poly.map(([r, z]) => new THREE.Vector2(r, z)));
  const g = new THREE.ShapeGeometry(shape);
  // right-handed basis: shape X -> radial, shape Y -> Z, shape normal -> radial x Z = -tangent
  const radial = new THREE.Vector3(Math.cos(a), Math.sin(a), 0);
  const up = new THREE.Vector3(0, 0, 1);
  g.applyMatrix4(new THREE.Matrix4().makeBasis(radial, up, radial.clone().cross(up)));
  const out = g.toNonIndexed();
  out.deleteAttribute("uv");
  return outward > 0 ? flipFaces(out) : out;
}

/**
 * Rounded end: the outer half of the profile (r >= Rm) swept a half turn about the vertical line at r = Rm,
 * giving a plan-view semicircle. Sweeping the whole profile would trace the surface twice with opposite
 * winding, so only the outer half is used; the flat profile cap at the arc end closes the solid.
 */
function roundEnd(poly: P2[], a: number, dir: 1 | -1, Rm: number): THREE.BufferGeometry {
  // clip to r >= Rm and open the polygon into a chain that starts and ends on r = Rm
  const clipped: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const A = poly[i];
    const B = poly[(i + 1) % poly.length];
    const ka = A[0] >= Rm;
    const kb = B[0] >= Rm;
    if (ka) clipped.push(A);
    if (ka !== kb) {
      const u = (Rm - A[0]) / (B[0] - A[0]);
      clipped.push([Rm, A[1] + u * (B[1] - A[1])]);
    }
  }
  const n = clipped.length;
  let cut = -1;
  for (let i = 0; i < n; i++) {
    const A = clipped[i];
    const B = clipped[(i + 1) % n];
    if (Math.abs(A[0] - Rm) < 1e-9 && Math.abs(B[0] - Rm) < 1e-9) cut = i;
  }
  const chain: P2[] = cut < 0 ? [...clipped, clipped[0]] : Array.from({ length: n }, (_, k) => clipped[(cut + 1 + k) % n]);
  const steps = 14;
  const pos: number[] = [];
  const pt = (p: P2, psi: number) => {
    const d = p[0] - Rm;
    const radial = Rm + d * Math.cos(psi);
    const tang = d * Math.sin(psi) * dir;
    return [radial * Math.cos(a) - tang * Math.sin(a), radial * Math.sin(a) + tang * Math.cos(a), p[1]];
  };
  for (let s = 0; s < steps; s++) {
    const p0 = (s / steps) * Math.PI;
    const p1 = ((s + 1) / steps) * Math.PI;
    for (let i = 0; i + 1 < chain.length; i++) {
      const A = chain[i];
      const B = chain[i + 1];
      const q = [pt(A, p0), pt(B, p0), pt(B, p1), pt(A, p1)];
      pos.push(...q[0], ...q[1], ...q[2], ...q[0], ...q[2], ...q[3]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  // a CCW profile swept toward increasing angle winds inward; sweeping the other way winds outward
  if (dir > 0) flipFaces(g);
  g.computeVertexNormals();
  return g;
}

/** Flat-faced crescent: the plan outline extruded between zMin and zMax. */
function crescentGeometry(r: ResolvedRing): THREE.BufferGeometry {
  const shape = new THREE.Shape(r.plan!.map(([x, y]) => new THREE.Vector2(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: r.zMax - r.zMin, bevelEnabled: false, curveSegments: 1 });
  g.translate(0, 0, r.zMin);
  const out = g.index ? g.toNonIndexed() : g;
  if (out.getAttribute("uv")) out.deleteAttribute("uv");
  out.computeVertexNormals();
  return out;
}

/** Full ring solid for display, with C-ring ends and window cut-outs. */
export function ringGeometry(r: ResolvedRing): THREE.BufferGeometry {
  if (r.plan) return crescentGeometry(r);
  const parts: THREE.BufferGeometry[] = [];
  const a0 = r.arc.start;
  const a1 = r.arc.end;
  const wins = [...r.windows].sort((x, y) => x.center - y.center);
  // angular intervals: full profile outside windows, clipped (top + bottom) inside them
  const cuts: { from: number; to: number; win?: (typeof wins)[number] }[] = [];
  let cursor = a0;
  const norm = (t: number) => {
    let x = t;
    while (x < a0) x += 2 * Math.PI;
    while (x > a0 + 2 * Math.PI) x -= 2 * Math.PI;
    return x;
  };
  const ws = wins
    .map((w) => ({ w, from: norm(w.center - w.halfAngle), to: norm(w.center - w.halfAngle) + 2 * w.halfAngle }))
    .filter((x) => x.to <= a1 + 1e-9)
    .sort((x, y) => x.from - y.from);
  for (const x of ws) {
    if (x.from > cursor) cuts.push({ from: cursor, to: x.from });
    cuts.push({ from: x.from, to: x.to, win: x.w });
    cursor = x.to;
  }
  if (cursor < a1) cuts.push({ from: cursor, to: a1 });
  for (const c of cuts) {
    if (!c.win) parts.push(latheZ(r.poly, c.from, c.to));
    else {
      const below = clipPolyZ(r.poly, -1e6, c.win.zMin);
      const above = clipPolyZ(r.poly, c.win.zMax, 1e6);
      const mid = clipPolyZ(r.poly, c.win.zMin, c.win.zMax);
      if (below.length >= 3) parts.push(latheZ(below, c.from, c.to));
      if (above.length >= 3) parts.push(latheZ(above, c.from, c.to));
      if (mid.length >= 3) parts.push(profileCap(mid, c.from, 1), profileCap(mid, c.to, -1));
    }
  }
  if (!r.arc.full) {
    if (r.arc.endStyle === "round") {
      parts.push(profileCap(r.poly, a0, -1), profileCap(r.poly, a1, 1));
      parts.push(roundEnd(r.poly, a0, -1, r.Rmid), roundEnd(r.poly, a1, 1, r.Rmid));
    } else {
      parts.push(profileCap(r.poly, a0, -1), profileCap(r.poly, a1, 1));
    }
  }
  const g = mergeGeometries(
    parts.map((p) => {
      const q = p.index ? p.toNonIndexed() : p;
      if (!q.getAttribute("normal")) q.computeVertexNormals();
      if (q.getAttribute("uv")) q.deleteAttribute("uv");
      return q;
    }),
    false,
  );
  parts.forEach((p) => p.dispose());
  return g;
}

/** Cylinder (optionally a tube) between two points. */
export function cylinderBetween(a: Vec3, b: Vec3, r: number, ri = 0, seg = 28): THREE.BufferGeometry {
  const A = v(a);
  const B = v(b);
  const L = A.distanceTo(B);
  let g: THREE.BufferGeometry;
  if (ri > 0) {
    const pts = [
      new THREE.Vector2(ri, -L / 2),
      new THREE.Vector2(r, -L / 2),
      new THREE.Vector2(r, L / 2),
      new THREE.Vector2(ri, L / 2),
      new THREE.Vector2(ri, -L / 2),
    ];
    g = new THREE.LatheGeometry(pts, seg);
  } else g = new THREE.CylinderGeometry(r, r, Math.max(L, 1e-3), seg);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize());
  g.applyQuaternion(q);
  g.translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2);
  return g;
}

/** Disc (or ring) seat etc. along an axis `u` between heights z0..z1. */
export function axialCylinder(u: Vec3, z0: number, z1: number, r: number, ri = 0) {
  return cylinderBetween([u[0] * z0, u[1] * z0, u[2] * z0], [u[0] * z1, u[1] * z1, u[2] * z1], r, ri, 40);
}

/** Spherical cup: inner radius R about center c along u, from the bottom up to polar angle beta. */
export function cupGeometry(u: Vec3, zb: number, R: number, thick: number, beta: number) {
  const pts: THREE.Vector2[] = [];
  const n = 18;
  for (let i = 0; i <= n; i++) {
    const t = (beta * i) / n;
    pts.push(new THREE.Vector2(Math.max(1e-3, (R + thick) * Math.sin(t)), zb - (R + thick) * Math.cos(t)));
  }
  for (let i = n; i >= 0; i--) {
    const t = (beta * i) / n;
    pts.push(new THREE.Vector2(Math.max(1e-3, R * Math.sin(t)), zb - R * Math.cos(t)));
  }
  const g = new THREE.LatheGeometry(pts, 48);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v(u).normalize()));
  return g;
}

export function standPrimitiveGeometry(p: StandPrimitive, armWidth: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry;
  if (p.kind === "box") {
    g = new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2]);
    g.applyQuaternion(mat3ToQuat(p.R));
  } else if (p.kind === "cylinder") {
    const sides = p.size[2] === 6 ? 6 : 64;
    g = new THREE.CylinderGeometry(p.size[0], p.size[0], p.size[1], sides);
    g.rotateX(Math.PI / 2); // Y -> Z
    g.applyQuaternion(mat3ToQuat(p.R));
  } else if (p.kind === "torus-arc") {
    const [Rm, tube, ang] = p.size;
    if (p.name.includes("eye")) {
      g = new THREE.TorusGeometry(Rm, tube / 2, 16, 48, ang);
    } else {
      const h = armWidth / 2;
      const poly: P2[] = [
        [Rm - tube / 2, -h],
        [Rm + tube / 2, -h],
        [Rm + tube / 2, h],
        [Rm - tube / 2, h],
      ];
      g = latheZ(poly, 0, ang, 20);
      if (ang < 2 * Math.PI - 1e-6) {
        g = mergeGeometries([g, profileCap(poly, 0, -1), profileCap(poly, ang, 1)]);
      }
    }
    g.applyQuaternion(mat3ToQuat(p.R));
  } else g = new THREE.SphereGeometry(p.size[0], 24, 16);
  g.translate(p.center[0], p.center[1], p.center[2]);
  return g;
}
