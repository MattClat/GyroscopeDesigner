// Ring cross-section profiles as closed (r, z) polygons in the ring's local frame.
// r = distance from the ring's symmetry axis (local Z), z = height along it. The pivot axes lie in z = 0.
import type { CrossSection } from "../model/schema";
import { DEG } from "./vec";

export type P2 = [number, number];

export interface ProfileGeom {
  poly: P2[]; // counter-clockwise in (r, z)
  zMin: number;
  zMax: number;
  /** Max distance of any profile point from the gyro center: the sphere the ring sweeps in any rotation. */
  envelope: number;
  /** Min distance from the gyro center to the ring material: the sphere a child must stay inside. */
  innerClearance: number;
  /** Smallest radius of the bore (what a coplanar child must pass through when dropped in along Z). */
  openingRadius: number;
  /** Largest radius in plan view. */
  maxRadius: number;
  /** Radial extent at z = 0, where the pivot axes are. */
  innerAtAxis: number;
  outerAtAxis: number;
  area: number;
}

const ARC_SEG = 8;

function arc(cx: number, cz: number, rad: number, a0: number, a1: number, n = ARC_SEG): P2[] {
  const pts: P2[] = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + ((a1 - a0) * i) / n;
    pts.push([cx + rad * Math.cos(a), cz + rad * Math.sin(a)]);
  }
  return pts;
}

/** Rectangle [ri, ro] x [z0, z1] with per-corner fillet radii (bottom-outer, top-outer, top-inner, bottom-inner). */
function filletRect(ri: number, ro: number, z0: number, z1: number, f: [number, number, number, number]): P2[] {
  const maxF = Math.max(0, Math.min(ro - ri, z1 - z0) / 2 - 1e-3);
  const [fbo, fto, fti, fbi] = f.map((x) => Math.min(Math.max(0, x), maxF));
  const pts: P2[] = [];
  const corner = (cx: number, cz: number, r: number, a0: number, a1: number, px: number, pz: number) => {
    if (r <= 1e-6) pts.push([px, pz]);
    else pts.push(...arc(cx, cz, r, a0, a1));
  };
  corner(ro - fbo, z0 + fbo, fbo, -Math.PI / 2, 0, ro, z0); // bottom-outer
  corner(ro - fto, z1 - fto, fto, 0, Math.PI / 2, ro, z1); // top-outer
  corner(ri + fti, z1 - fti, fti, Math.PI / 2, Math.PI, ri, z1); // top-inner
  corner(ri + fbi, z0 + fbi, fbi, Math.PI, 1.5 * Math.PI, ri, z0); // bottom-inner
  return pts;
}

export interface ProfileInput {
  section: CrossSection;
  Ro: number;
  t: number;
  w: number;
  overhangLimitDeg: number;
}

/** Axial width actually produced by a profile (the flat-bottom tube derives it from its diameter). */
export function effectiveAxialWidth(section: CrossSection, t: number, w: number, overhangLimitDeg: number) {
  if (section.kind === "flat-tube") {
    const rho = t / 2;
    return rho * (1 + Math.sin(overhangLimitDeg * DEG));
  }
  return w;
}

export function buildProfilePolygon({ section, Ro, t, w, overhangLimitDeg }: ProfileInput): P2[] {
  const Ri = Ro - t;
  switch (section.kind) {
    case "spherical-band": {
      const h = Math.min(w / 2, Ri - 1e-3);
      const n = 12;
      const pts: P2[] = [];
      for (let i = 0; i <= n; i++) {
        const z = -h + (2 * h * i) / n;
        pts.push([Math.sqrt(Ro * Ro - z * z), z]);
      }
      for (let i = n; i >= 0; i--) {
        const z = -h + (2 * h * i) / n;
        pts.push([Math.sqrt(Ri * Ri - z * z), z]);
      }
      return pts;
    }
    case "rectangular": {
      const f = section.fillet;
      return filletRect(Ri, Ro, -w / 2, w / 2, [f, f, f, f]);
    }
    case "d-round": {
      // Flat bottom (print face) and flat inner face, generously rounded outer/top corner.
      const big = Math.min(t, w) * 0.9;
      return filletRect(Ri, Ro, -w / 2, w / 2, [0.5, big, 0.5, 0.3]);
    }
    case "flat-tube": {
      // Circle of diameter t centered on z = 0, truncated flat at the bottom where the overhang
      // reaches the process limit so it prints without supports.
      const rho = t / 2;
      const rc = Ro - rho;
      const L = overhangLimitDeg * DEG;
      const cut = -rho * Math.sin(L);
      // from bottom cut (outer side) counter-clockwise around to bottom cut (inner side)
      const aStart = -L;
      const aEnd = Math.PI + L;
      const pts = arc(rc, 0, rho, aStart, aEnd, 28);
      pts[0] = [rc + rho * Math.cos(L), cut];
      pts[pts.length - 1] = [rc - rho * Math.cos(L), cut];
      return pts;
    }
    case "channel": {
      const f = section.fillet;
      const base = filletRect(Ri, Ro, -w / 2, w / 2, [f, f, f, f]);
      const cw = Math.min(section.channelWidth * w, w - 2 * f - 0.4) / 2;
      const cd = Math.min(section.channelDepth, t - 1);
      // splice a groove into the outer face (between the bottom-outer and top-outer corners)
      const idx = base.findIndex((p) => p[0] >= Ro - 1e-9 && p[1] > -cw);
      const groove: P2[] = [
        [Ro, -cw],
        [Ro - cd, -cw],
        [Ro - cd, cw],
        [Ro, cw],
      ];
      const out = [...base];
      out.splice(idx < 0 ? ARC_SEG + 1 : idx, 0, ...groove);
      return out;
    }
  }
}

function segDistToOrigin(a: P2, b: P2) {
  const dx = b[0] - a[0];
  const dz = b[1] - a[1];
  const l2 = dx * dx + dz * dz;
  let u = l2 < 1e-12 ? 0 : -(a[0] * dx + a[1] * dz) / l2;
  u = Math.max(0, Math.min(1, u));
  return Math.hypot(a[0] + u * dx, a[1] + u * dz);
}

/** r-extent of the polygon along the horizontal line z. */
export function radialExtentAtZ(poly: P2[], z: number): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    if ((a[1] - z) * (b[1] - z) > 0) continue;
    if (Math.abs(b[1] - a[1]) < 1e-12) {
      lo = Math.min(lo, a[0], b[0]);
      hi = Math.max(hi, a[0], b[0]);
    } else {
      const u = (z - a[1]) / (b[1] - a[1]);
      const r = a[0] + u * (b[0] - a[0]);
      lo = Math.min(lo, r);
      hi = Math.max(hi, r);
    }
  }
  return lo <= hi ? [lo, hi] : null;
}

export function polygonArea(poly: P2[]) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/** Signed distance from point (r, z) to the polygon (negative inside). */
export function polygonSdf(poly: P2[], r: number, z: number) {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const l2 = dx * dx + dz * dz;
    let u = l2 < 1e-12 ? 0 : ((r - a[0]) * dx + (z - a[1]) * dz) / l2;
    u = Math.max(0, Math.min(1, u));
    d = Math.min(d, Math.hypot(r - (a[0] + u * dx), z - (a[1] + u * dz)));
    if (a[1] > z !== b[1] > z && r < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside ? -d : d;
}

export function analyzeProfile(input: ProfileInput): ProfileGeom {
  const poly = buildProfilePolygon(input);
  let zMin = Infinity;
  let zMax = -Infinity;
  let envelope = 0;
  let innerClearance = Infinity;
  let openingRadius = Infinity;
  let maxRadius = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i];
    zMin = Math.min(zMin, p[1]);
    zMax = Math.max(zMax, p[1]);
    envelope = Math.max(envelope, Math.hypot(p[0], p[1]));
    openingRadius = Math.min(openingRadius, p[0]);
    maxRadius = Math.max(maxRadius, p[0]);
    innerClearance = Math.min(innerClearance, segDistToOrigin(p, poly[(i + 1) % poly.length]));
  }
  // circular faces are sampled as chords; use the exact radii where the profile defines them
  if (input.section.kind === "spherical-band" || input.section.kind === "flat-tube") {
    innerClearance = input.Ro - input.t;
    envelope = input.Ro;
  }
  const ext = radialExtentAtZ(poly, 0) ?? [input.Ro - input.t, input.Ro];
  // The channel groove is interrupted around the pivots, so the pad sits on the full outer face.
  const outerAtAxis = input.section.kind === "channel" ? input.Ro : ext[1];
  return {
    poly,
    zMin,
    zMax,
    envelope,
    innerClearance,
    openingRadius,
    maxRadius,
    innerAtAxis: ext[0],
    outerAtAxis,
    area: Math.abs(polygonArea(poly)),
  };
}

/**
 * Largest outer radius Ro such that envelopeOf(Ro) <= target.
 * The envelope is monotonic in Ro for every profile, so bisection is exact to tolerance.
 */
export function solveOuterRadius(target: number, envelopeOf: (Ro: number) => number, minRo: number): number {
  let lo = minRo;
  let hi = target + 1;
  if (envelopeOf(lo) > target) return lo;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (envelopeOf(mid) <= target) lo = mid;
    else hi = mid;
  }
  return lo;
}
