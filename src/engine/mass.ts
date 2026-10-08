// Mass properties: exact integrals for bodies of revolution (rings, partial arcs) from their (r, z)
// profile polygon, simple primitives, and composition. Units: g, mm, g*mm^2.
import type { P2 } from "./profiles";
import { polygonArea } from "./profiles";
import type { MassProps } from "./types";
import type { Mat3, Vec3 } from "./vec";
import { add, addM, dot, mulMM, mulMV, scale, scaleM, transpose } from "./vec";

const ZERO3: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0];
export const EMPTY_MASS: MassProps = { m: 0, c: [0, 0, 0], I: ZERO3 };

// 3-point Gauss-Legendre on [0, 1] (exact to degree 5)
const GX = [0.5 - Math.sqrt(15) / 10, 0.5, 0.5 + Math.sqrt(15) / 10];
const GW = [5 / 18, 8 / 18, 5 / 18];

/** J(a,b) = integral of r^a z^b over the polygon area, via Green's theorem. */
export function profileMoment(poly: P2[], a: number, b: number): number {
  const sign = polygonArea(poly) >= 0 ? 1 : -1;
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    const q = poly[(i + 1) % poly.length];
    const dr = q[0] - p[0];
    const dz = q[1] - p[1];
    if (dz === 0) continue;
    let e = 0;
    for (let k = 0; k < 3; k++) {
      const r = p[0] + GX[k] * dr;
      const z = p[1] + GX[k] * dz;
      e += GW[k] * (Math.pow(r, a + 1) * Math.pow(z, b)) / (a + 1);
    }
    s += e * dz;
  }
  return s * sign;
}

/**
 * Body of revolution about local Z, swept from angle th1 to th2 (radians, th2 > th1).
 * density in g/cm^3 (converted to g/mm^3 here).
 */
export function revolvedMass(poly: P2[], th1: number, th2: number, densityGcc: number): MassProps {
  const rho = densityGcc / 1000;
  const dth = th2 - th1;
  const J10 = profileMoment(poly, 1, 0);
  const J20 = profileMoment(poly, 2, 0);
  const J30 = profileMoment(poly, 3, 0);
  const J11 = profileMoment(poly, 1, 1);
  const J12 = profileMoment(poly, 1, 2);
  const J21 = profileMoment(poly, 2, 1);
  const m = rho * dth * J10;
  if (m <= 0) return EMPTY_MASS;
  const S1 = Math.sin(th2) - Math.sin(th1);
  const C1 = Math.cos(th1) - Math.cos(th2);
  const Mx = rho * S1 * J20;
  const My = rho * C1 * J20;
  const Mz = rho * dth * J11;
  const s2 = Math.sin(2 * th2) - Math.sin(2 * th1);
  const xx = rho * (dth / 2 + s2 / 4) * J30;
  const yy = rho * (dth / 2 - s2 / 4) * J30;
  const xy = rho * ((Math.sin(th2) ** 2 - Math.sin(th1) ** 2) / 2) * J30;
  const zz = rho * dth * J12;
  const xz = rho * S1 * J21;
  const yz = rho * C1 * J21;
  // inertia about origin
  const Io: Mat3 = [yy + zz, -xy, -xz, -xy, xx + zz, -yz, -xz, -yz, xx + yy];
  const c: Vec3 = [Mx / m, My / m, Mz / m];
  return { m, c, I: shiftToCg(Io, m, c) };
}

/** Parallel-axis: inertia about origin -> about CG. */
function shiftToCg(Io: Mat3, m: number, c: Vec3): Mat3 {
  return addM(Io, scaleM(parallelTerm(c), -m));
}
function parallelTerm(c: Vec3): Mat3 {
  const c2 = dot(c, c);
  return [
    c2 - c[0] * c[0], -c[0] * c[1], -c[0] * c[2],
    -c[1] * c[0], c2 - c[1] * c[1], -c[1] * c[2],
    -c[2] * c[0], -c[2] * c[1], c2 - c[2] * c[2],
  ];
}

export function pointMass(m: number, p: Vec3): MassProps {
  return { m, c: p, I: ZERO3 };
}

/** Solid cylinder along local Z (or a tube with inner radius ri), centered at origin. */
export function cylinderMass(m: number, r: number, h: number, ri = 0): MassProps {
  const rr = r * r + ri * ri;
  const Ixx = (m * (3 * rr + h * h)) / 12;
  return { m, c: [0, 0, 0], I: [Ixx, 0, 0, 0, Ixx, 0, 0, 0, (m * rr) / 2] };
}

export function boxMass(m: number, sx: number, sy: number, sz: number): MassProps {
  return {
    m,
    c: [0, 0, 0],
    I: [(m * (sy * sy + sz * sz)) / 12, 0, 0, 0, (m * (sx * sx + sz * sz)) / 12, 0, 0, 0, (m * (sx * sx + sy * sy)) / 12],
  };
}

export function sphereShellMass(m: number, r: number): MassProps {
  const I = (2 / 3) * m * r * r;
  return { m, c: [0, 0, 0], I: [I, 0, 0, 0, I, 0, 0, 0, I] };
}

/** Express mass props in a parent frame: p_parent = R p_local + t */
export function transformMass(mp: MassProps, R: Mat3, t: Vec3): MassProps {
  return { m: mp.m, c: add(mulMV(R, mp.c), t), I: mulMM(mulMM(R, mp.I), transpose(R)) };
}

export function combineMass(list: MassProps[]): MassProps {
  const items = list.filter((x) => x.m > 0);
  const m = items.reduce((s, x) => s + x.m, 0);
  if (m <= 0) return EMPTY_MASS;
  let c: Vec3 = [0, 0, 0];
  for (const x of items) c = add(c, scale(x.c, x.m));
  c = scale(c, 1 / m);
  let I: Mat3 = ZERO3;
  for (const x of items) {
    const d = [x.c[0] - c[0], x.c[1] - c[1], x.c[2] - c[2]] as Vec3;
    I = addM(I, addM(x.I, scaleM(parallelTerm(d), x.m)));
  }
  return { m, c, I };
}

export function subtractMass(a: MassProps, b: MassProps): MassProps {
  if (b.m <= 0) return a;
  const m = a.m - b.m;
  if (m <= 1e-9) return EMPTY_MASS;
  const c = scale(add(scale(a.c, a.m), scale(b.c, -b.m)), 1 / m);
  // inertia about origin, then shift
  const Ia = addM(a.I, scaleM(parallelTerm(a.c), a.m));
  const Ib = addM(b.I, scaleM(parallelTerm(b.c), b.m));
  return { m, c, I: shiftToCg(addM(Ia, scaleM(Ib, -1)), m, c) };
}

/** Moment of inertia about an axis through `point` with unit direction `axis`. */
export function inertiaAbout(mp: MassProps, axis: Vec3, point: Vec3): number {
  const Icg = dot(axis, mulMV(mp.I, axis));
  const d = [mp.c[0] - point[0], mp.c[1] - point[1], mp.c[2] - point[2]] as Vec3;
  const along = dot(d, axis);
  const perp2 = dot(d, d) - along * along;
  return Icg + mp.m * perp2;
}

/** Clip a polygon to zLo <= z <= zHi (Sutherland-Hodgman on two half-planes). */
export function clipPolyZ(poly: P2[], zLo: number, zHi: number): P2[] {
  const clip = (pts: P2[], keep: (p: P2) => boolean, zc: number): P2[] => {
    const out: P2[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const ka = keep(a);
      const kb = keep(b);
      if (ka) out.push(a);
      if (ka !== kb) {
        const u = (zc - a[1]) / (b[1] - a[1]);
        out.push([a[0] + u * (b[0] - a[0]), zc]);
      }
    }
    return out;
  };
  let p = clip(poly, (q) => q[1] >= zLo, zLo);
  if (p.length < 3) return [];
  p = clip(p, (q) => q[1] <= zHi, zHi);
  return p.length < 3 ? [] : p;
}

/** Effective density factor for an FDM section (perimeter shell at full density plus infill). */
export function fdmDensityFactor(t: number, w: number, shell: number, infill: number) {
  if (shell <= 0 || infill >= 1) return 1;
  const core = Math.max(0, t - 2 * shell) * Math.max(0, w - 2 * shell);
  const total = t * w;
  if (total <= 0) return 1;
  const coreFrac = core / total;
  return 1 - coreFrac + coreFrac * infill;
}

/** Prism: a plan polygon (x, y) extruded from z0 to z1. density in g/cm^3. */
export function extrudedMass(plan: P2[], z0: number, z1: number, densityGcc: number): MassProps {
  let A = 0;
  let Sx = 0;
  let Sy = 0;
  let Ixx = 0; // integral x^2
  let Iyy = 0; // integral y^2
  let Ixy = 0; // integral x*y
  for (let i = 0; i < plan.length; i++) {
    const [x0, y0] = plan[i];
    const [x1, y1] = plan[(i + 1) % plan.length];
    const c = x0 * y1 - x1 * y0;
    A += c / 2;
    Sx += ((x0 + x1) * c) / 6;
    Sy += ((y0 + y1) * c) / 6;
    Ixx += ((x0 * x0 + x0 * x1 + x1 * x1) * c) / 12;
    Iyy += ((y0 * y0 + y0 * y1 + y1 * y1) * c) / 12;
    Ixy += ((x0 * y1 + 2 * x0 * y0 + 2 * x1 * y1 + x1 * y0) * c) / 24;
  }
  if (A < 0) {
    A = -A;
    Sx = -Sx;
    Sy = -Sy;
    Ixx = -Ixx;
    Iyy = -Iyy;
    Ixy = -Ixy;
  }
  const h = z1 - z0;
  const rho = (densityGcc / 1000) * h;
  const m = rho * A;
  if (m <= 0) return EMPTY_MASS;
  const zc = (z0 + z1) / 2;
  const c: Vec3 = [Sx / A, Sy / A, zc];
  const zz = (m * h * h) / 12; // about the mid-plane
  const xx = rho * Ixx;
  const yy = rho * Iyy;
  const xy = rho * Ixy;
  // inertia about (0, 0, zc), then to the CG
  const Io: Mat3 = [yy + zz, -xy, 0, -xy, xx + zz, 0, 0, 0, xx + yy];
  const Icg = shiftToCg(Io, m, [c[0], c[1], 0]);
  return { m, c, I: Icg };
}
