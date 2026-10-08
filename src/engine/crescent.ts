// Crescent ("moon") ring plan shape: the region between the outer circle (radius R, centered on the
// gyro center) and an inner circle offset toward the opening. Thickest at the back, tapering to the
// tips, which are truncated at a minimum width and rounded. Flat faces: the plan is extruded along Z.
import type { P2 } from "./profiles";

export interface CrescentGeom {
  R: number;
  /** back thickness */
  t: number;
  back: number; // radians, ring-local direction of the thickest point
  /** offset and radius of the inner circle */
  e: number;
  r: number;
  /** half-angle from the back to each (truncated) tip, radians */
  psiTip: number;
  tipWidth: number;
  plan: P2[]; // counter-clockwise (x, y)
  valid: boolean;
  note: string;
  /** outer circle shift toward the back (mm); 0 = concentric */
  offset: number;
  /** distance from the gyro center to the inner edge along ring-local angle a, or null where there is no material */
  innerAt: (a: number) => number | null;
  /** distance to the outer edge along angle a (equals R everywhere for a concentric crescent) */
  outerAt: (a: number) => number | null;
  thicknessAt: (a: number) => number;
}

/** Entry/exit distances of the ray from the origin at angle a through a closed polygon. */
function rayHits(plan: P2[], a: number): [number, number] | null {
  const dx = Math.cos(a);
  const dy = Math.sin(a);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    const q = plan[(i + 1) % plan.length];
    const ex = q[0] - p[0];
    const ey = q[1] - p[1];
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-12) continue;
    const s = (p[0] * ey - p[1] * ex) / den;
    const u = (p[0] * dy - p[1] * dx) / den;
    if (u >= 0 && u <= 1 && s > 0) {
      lo = Math.min(lo, s);
      hi = Math.max(hi, s);
    }
  }
  return lo < hi ? [lo, hi] : null;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * R is the outer radius measured at the back (the farthest point from the gyro center). With offsetFrac > 0
 * the outer circle (radius R - offset) is shifted toward the back by offset = offsetFrac * R.
 */
export function crescentGeom(R: number, t: number, coverageDeg: number, back: number, tipWidth: number, offsetFrac = 0): CrescentGeom {
  const off = Math.max(0, Math.min(0.3, offsetFrac)) * R;
  const local = concentricCrescent(R - off, t, coverageDeg, back, tipWidth);
  const bx = off * Math.cos(back);
  const by = off * Math.sin(back);
  const plan: P2[] = local.plan.map(([x, y]) => [x + bx, y + by]);
  if (off === 0) return { ...local, R, offset: 0 };
  const innerAt = (a: number) => rayHits(plan, a)?.[0] ?? null;
  const outerAt = (a: number) => rayHits(plan, a)?.[1] ?? null;
  const thicknessAt = (a: number) => {
    const h = rayHits(plan, a);
    return h ? h[1] - h[0] : 0;
  };
  return { ...local, R, offset: off, plan, innerAt, outerAt, thicknessAt };
}

function concentricCrescent(R: number, t: number, coverageDeg: number, back: number, tipWidth: number): CrescentGeom {
  let note = "";
  let valid = true;
  const tt = Math.min(Math.max(t, 0.5), R * 0.95);
  let C = (Math.min(Math.max(coverageDeg, 60), 350) * Math.PI) / 180;
  // inner circle through the tips: cos(theta_tip) = k, theta measured from the opening direction
  let k = -Math.cos(C / 2);
  let den = 2 * (R - tt + R * k);
  if (den <= 1e-6) {
    // too thick for this little coverage: widen to the smallest coverage that works
    valid = false;
    k = (tt - R) / R + 1e-3;
    C = 2 * Math.acos(-k);
    den = 2 * (R - tt + R * k);
    note = `Coverage raised to ${((C * 180) / Math.PI).toFixed(0)}° for this thickness.`;
  }
  const e = (tt * (2 * R - tt)) / den;
  const r = e + R - tt;
  const cx = -e * Math.cos(back);
  const cy = -e * Math.sin(back);
  const innerAt = (a: number): number | null => {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const b = dx * cx + dy * cy;
    const disc = r * r - e * e + b * b;
    const s = b + Math.sqrt(Math.max(0, disc));
    return s >= R - 1e-9 ? null : s;
  };
  const thicknessAt = (a: number) => {
    const s = innerAt(a);
    return s === null ? 0 : R - s;
  };
  // truncate the tips where the crescent gets thinner than tipWidth
  const tw = Math.min(tipWidth, tt * 0.9);
  let lo = 0;
  let hi = Math.PI;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (thicknessAt(back + mid) >= tw) lo = mid;
    else hi = mid;
  }
  const psiTip = lo;
  // plan polygon: outer arc, rounded tip, inner arc back, rounded tip
  const plan: P2[] = [];
  const nArc = Math.max(24, Math.ceil(psiTip * 40));
  for (let i = 0; i <= nArc; i++) {
    const a = back - psiTip + (2 * psiTip * i) / nArc;
    plan.push([R * Math.cos(a), R * Math.sin(a)]);
  }
  const tip = (a: number, sign: 1 | -1, outerToInner: boolean) => {
    const w = R - (innerAt(a) ?? R - tw);
    const rc = R - w / 2;
    const cxT = rc * Math.cos(a);
    const cyT = rc * Math.sin(a);
    const rad = [Math.cos(a), Math.sin(a)];
    const tan = [-Math.sin(a) * sign, Math.cos(a) * sign];
    const n = 10;
    for (let i = 1; i < n; i++) {
      const beta = (Math.PI * (outerToInner ? i : n - i)) / n;
      plan.push([cxT + (w / 2) * (Math.cos(beta) * rad[0] + Math.sin(beta) * tan[0]), cyT + (w / 2) * (Math.cos(beta) * rad[1] + Math.sin(beta) * tan[1])]);
    }
  };
  tip(back + psiTip, 1, true);
  for (let i = nArc; i >= 0; i--) {
    const a = back - psiTip + (2 * psiTip * i) / nArc;
    const s = innerAt(a) ?? R - tw;
    plan.push([s * Math.cos(a), s * Math.sin(a)]);
  }
  tip(back - psiTip, -1, false);
  const outerAt = (a: number) => (innerAt(a) === null ? null : R);
  return { R, t: tt, back: wrap(back), e, r, psiTip, tipWidth: tw, plan, valid, note, offset: 0, innerAt, outerAt, thicknessAt };
}

/** Plan polygon signed distance (negative inside); exact for the boundary polyline. */
export function planSdf(plan: P2[], x: number, y: number) {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = plan.length - 1; i < plan.length; j = i++) {
    const a = plan[i];
    const b = plan[j];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    let u = l2 < 1e-12 ? 0 : ((x - a[0]) * dx + (y - a[1]) * dy) / l2;
    u = Math.max(0, Math.min(1, u));
    d = Math.min(d, Math.hypot(x - (a[0] + u * dx), y - (a[1] + u * dy)));
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside ? -d : d;
}
