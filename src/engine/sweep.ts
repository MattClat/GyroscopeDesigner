// ENV-02 sampled sweep: every joint stepped through its range (5° steps for single joints, quasi-random
// combined poses for multi-joint relative motion), surface samples of one body tested against the
// signed distance field of another. Radius culling keeps it fast enough to run in a worker on demand.
import { bodyTransforms, chainOf } from "./kinematics";
import { planSdf } from "./crescent";
import { polygonSdf } from "./profiles";
import type { ResolvedModel, ResolvedRing, StandPrimitive } from "./types";
import type { Mat3, Vec3, Xform } from "./vec";
import { add, applyX, composeX, DEG, dot, invertX, len, mulMM, mulMV, norm, rotX, scale, sub, transpose, wrapPi } from "./vec";

type Sdf = (p: Vec3) => number;

interface CylFeature {
  a: Vec3; // start point (local)
  b: Vec3; // end point
  r: number;
}

export interface CollisionBody {
  id: string;
  name: string;
  /** index in the joint chain (-1 = stand) */
  body: number;
  /** moon crescent index: turns about the anchor axis on its own (body is then -2) */
  sat?: number;
  points: Vec3[];
  sdf: Sdf;
  rMin: number;
  rMax: number;
}

export interface Collision {
  a: string;
  b: string;
  aName: string;
  bName: string;
  depth: number;
  angles: number[];
  point: Vec3;
}

export interface SweepResult {
  collisions: Collision[];
  poses: number;
  checks: number;
  ms: number;
}

const TOL = 0.02; // mm penetration tolerated (sampling noise)

function capsuleSdf(p: Vec3, f: CylFeature) {
  const ab = sub(f.b, f.a);
  const ap = sub(p, f.a);
  const t = Math.max(0, Math.min(1, dot(ap, ab) / Math.max(dot(ab, ab), 1e-9)));
  return len(sub(ap, scale(ab, t))) - f.r;
}

/** Flat-ended cylinder from a to b. */
function cylSdf(p: Vec3, f: CylFeature) {
  const ab = sub(f.b, f.a);
  const L = len(ab);
  const u = scale(ab, 1 / Math.max(L, 1e-9));
  const ap = sub(p, f.a);
  const h = dot(ap, u);
  const radial = len(sub(ap, scale(u, h)));
  const dx = radial - f.r;
  const dy = Math.max(-h, h - L);
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  return outside + Math.min(Math.max(dx, dy), 0);
}

function cylPoints(f: CylFeature, step: number, out: Vec3[]) {
  const ab = sub(f.b, f.a);
  const L = len(ab);
  const u = norm(ab);
  const t1 = norm(Math.abs(u[2]) < 0.9 ? [u[1], -u[0], 0] : [0, u[2], -u[1]]);
  const t2: Vec3 = [u[1] * t1[2] - u[2] * t1[1], u[2] * t1[0] - u[0] * t1[2], u[0] * t1[1] - u[1] * t1[0]];
  const nA = Math.max(8, Math.ceil((2 * Math.PI * f.r) / step));
  const nL = Math.max(1, Math.ceil(L / step));
  for (let i = 0; i <= nL; i++)
    for (let k = 0; k < nA; k++) {
      const th = (k / nA) * 2 * Math.PI;
      out.push(add(add(f.a, scale(u, (L * i) / nL)), add(scale(t1, f.r * Math.cos(th)), scale(t2, f.r * Math.sin(th)))));
    }
  // end discs
  for (const c of [f.a, f.b])
    for (let rr = step; rr < f.r; rr += step)
      for (let k = 0; k < nA; k++) {
        const th = (k / nA) * 2 * Math.PI;
        out.push(add(c, add(scale(t1, rr * Math.cos(th)), scale(t2, rr * Math.sin(th)))));
      }
}

/** Build collision bodies (in their own frames) from the resolved model. */
export function buildCollisionBodies(m: ResolvedModel, step = 1.2): CollisionBody[] {
  const bodies: CollisionBody[] = [];
  const J = m.joints.length;
  const N = m.rings.length;
  // features owned by each body (pads, hubs, caps, collars, pin ends sticking out), in body frames
  const feats: CylFeature[][] = Array.from({ length: J }, () => []);
  const standFeats: CylFeature[] = [];
  const satFeats = new Map<string, CylFeature[]>();
  const satList = (id: string) => {
    const l = satFeats.get(id) ?? [];
    satFeats.set(id, l);
    return l;
  };
  for (const jt of m.joints) {
    for (const pv of jt.pivots) {
      const dp: Vec3 = pv.parentBody ? [pv.sign, 0, 0] : pv.dirParent;
      const dc = pv.dirChild;
      const P = (s: number) => scale(dp, s);
      const C = (s: number) => scale(dc, s);
      const parentList = pv.parentBody ? satList(pv.parentBody) : jt.parent >= 0 ? feats[jt.parent] : standFeats;
      if (pv.parentPadH > 0) parentList.push({ a: P(pv.parentPadFace), b: P(pv.parentInner + 0.3), r: pv.parentPadR });
      if (pv.childPadH > 0) feats[jt.child].push({ a: C(pv.childOuter - 0.3), b: C(pv.childPadFace), r: pv.childPadR });
      if (pv.hub) parentList.push({ a: P(pv.hub.from - 0.2), b: P(pv.hub.to), r: pv.hub.radius });
      if (pv.collar) feats[jt.child].push({ a: C(pv.collar.from), b: C(pv.collar.to), r: pv.collar.od / 2 });
      const outside = Math.max(pv.parentOuter, pv.hub?.to ?? 0) + 0.05;
      if ((jt.config === "pin-in-child" || jt.config === "cantilever") && pv.pin.to > outside)
        feats[jt.child].push({ a: C(outside), b: C(pv.pin.to), r: m.hw.d / 2 });
      if (jt.child >= m.rings.length)
        feats[jt.child].push({ a: C(pv.childInner), b: C(pv.childOuter), r: m.hw.bossR });
    }
  }
  // rings (and moon crescents, which use the same plan-prism path)
  const ringBody = (r: ResolvedRing, f: CylFeature[], id: string, body: number, sat?: number): CollisionBody => {
    const arc = r.arc;
    const inArc = (th: number) => {
      if (arc.full) return true;
      const gapHalf = ((360 - arc.coverage) / 2) * DEG;
      return Math.abs(wrapPi(th - arc.openingCenter)) >= gapHalf;
    };
    const inWindow = (th: number, z: number) =>
      r.windows.some((w) => Math.abs(wrapPi(th - w.center)) < w.halfAngle && z > w.zMin && z < w.zMax);
    const profLo = r.innerClearance - 0.5;
    const profHi = r.profileEnvelope + 0.5;
    const bounded = f.map((c) => ({ c, mid: scale(add(c.a, c.b), 0.5), R: len(sub(c.b, c.a)) / 2 + c.r + 0.5 }));
    const plan = r.plan;
    // crescents are flat-faced prisms of their plan outline; other rings are revolved profiles
    const bodySdf = (p: Vec3) => {
      if (plan) {
        const dx = planSdf(plan, p[0], p[1]);
        const dz = Math.max(r.zMin - p[2], p[2] - r.zMax);
        return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0);
      }
      const th = Math.atan2(p[1], p[0]);
      return inArc(th) && !inWindow(th, p[2]) ? polygonSdf(r.poly, Math.hypot(p[0], p[1]), p[2]) : Infinity;
    };
    const sdf: Sdf = (p) => {
      let d = Infinity;
      const rr = len(p);
      if (rr >= profLo && rr <= profHi) d = bodySdf(p);
      for (const b of bounded) if (len(sub(p, b.mid)) <= b.R) d = Math.min(d, cylSdf(p, b.c));
      return d;
    };
    const pts: Vec3[] = [];
    if (plan) {
      // side walls: outline x height; faces: interior grid on top and bottom
      const nz = Math.max(2, Math.ceil((r.zMax - r.zMin) / step));
      for (let e = 0; e < plan.length; e++) {
        const a = plan[e];
        const b = plan[(e + 1) % plan.length];
        const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
        for (let q = 0; q < n; q++) {
          const x = a[0] + ((b[0] - a[0]) * q) / n;
          const y = a[1] + ((b[1] - a[1]) * q) / n;
          for (let iz = 0; iz <= nz; iz++) pts.push([x, y, r.zMin + ((r.zMax - r.zMin) * iz) / nz]);
        }
      }
      for (let x = -r.Ro; x <= r.Ro; x += step * 1.6)
        for (let y = -r.Ro; y <= r.Ro; y += step * 1.6)
          if (planSdf(plan, x, y) < 0) pts.push([x, y, r.zMin], [x, y, r.zMax]);
    }
    // profile edge samples x angle samples
    const prof: [number, number][] = [];
    for (let e = 0; e < r.poly.length; e++) {
      const a = r.poly[e];
      const b = r.poly[(e + 1) % r.poly.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const n = Math.max(1, Math.ceil(L / step));
      for (let q = 0; q < n; q++) prof.push([a[0] + ((b[0] - a[0]) * q) / n, a[1] + ((b[1] - a[1]) * q) / n]);
    }
    const dth = Math.min(2 * DEG, step / r.Ro);
    for (let th = arc.start; !plan && th < arc.end - 1e-9; th += dth) {
      const c = Math.cos(th);
      const s = Math.sin(th);
      for (const [rr, z] of prof) if (!inWindow(th, z)) pts.push([rr * c, rr * s, z]);
    }
    for (const c of f) cylPoints(c, step, pts);
    let rMin = r.innerClearance;
    let rMax = r.envelope;
    for (const c of f) {
      rMin = Math.min(rMin, len(c.a) - c.r, len(c.b) - c.r);
      rMax = Math.max(rMax, len(c.a) + c.r, len(c.b) + c.r);
    }
    return { id, name: r.name, body, sat, points: pts, sdf, rMin: Math.max(0, rMin), rMax };
  };
  for (let i = 0; i < N; i++) {
    // a C-ring's rounded ends reach past its arc: half-wall cylinders at both ends (as the CAD builds them)
    const r = m.rings[i];
    if (!r.arc.full && !r.plan && r.arc.endStyle === "round")
      for (const a of [r.arc.start, r.arc.end]) {
        const c = [r.Rmid * Math.cos(a), r.Rmid * Math.sin(a)];
        feats[i].push({ a: [c[0], c[1], r.zMin], b: [c[0], c[1], r.zMax], r: r.t / 2 });
      }
    bodies.push(ringBody(r, feats[i], `ring:${m.design.rings[i].id}`, i));
  }
  // platform
  const pl = m.platform;
  const u = pl.up;
  const at = (z: number) => scale(u, z);
  const platFeats: CylFeature[] = [
    { a: at(pl.seat.z0), b: at(pl.seat.z1), r: pl.seat.outerR },
    { a: at(pl.plate.z0), b: at(pl.plate.z1), r: pl.plate.r },
  ];
  if (pl.pocket) platFeats.push({ a: at(pl.pocket.z0), b: at(pl.pocket.z1), r: pl.pocket.r + pl.pocket.wall });
  if (pl.topSeat) {
    // double cup: the seat mirrored above the ball
    const mz = (z: number) => 2 * pl.ballCenter - z;
    platFeats.push({ a: at(mz(pl.seat.z1)), b: at(mz(pl.seat.z0)), r: pl.seat.outerR }, { a: at(pl.topSeat.plate.z0), b: at(pl.topSeat.plate.z1), r: pl.topSeat.plate.r });
  }
  const caps: CylFeature[] = [...pl.prongs, ...pl.arms].map((p) => ({ a: p.from, b: p.to, r: p.r }));
  const ballC = at(pl.ballCenter);
  const ballR = pl.ballDesignRadius;
  const platSdf: Sdf = (p) => {
    let d = len(sub(p, ballC)) - ballR;
    for (const c of platFeats) d = Math.min(d, cylSdf(p, c));
    for (const c of caps) d = Math.min(d, capsuleSdf(p, c));
    return d;
  };
  const platPts: Vec3[] = [];
  for (const c of platFeats) cylPoints(c, step * 1.5, platPts);
  for (const c of caps) cylPoints(c, step * 1.5, platPts);
  const nb = 24;
  for (let a = 0; a < nb; a++)
    for (let b = 1; b < nb; b++) {
      const th = (a / nb) * 2 * Math.PI;
      const ph = (b / nb) * Math.PI;
      platPts.push(add(ballC, scale([Math.sin(ph) * Math.cos(th), Math.sin(ph) * Math.sin(th), Math.cos(ph)], ballR)));
    }
  const platformOwn = m.design.platform.mount === "joint";
  if (platformOwn) {
    // own-joint platform: pivot bosses on the arms
    for (const c of feats[N] ?? []) platFeats.push(c);
    bodies.push({ id: "platform", name: "Platform", body: N, points: platPts, sdf: platSdf, rMin: 0, rMax: pl.envelope + 30 });
  } else {
    // platform rides with the innermost ring: merge into that body
    const inner = bodies[N - 1];
    const ringSdf = inner.sdf;
    const ringMin = inner.rMin;
    const platMax = pl.envelope + 2;
    const spokeMax = Math.max(0, ...pl.spokes.map((s) => Math.max(len(s.from), len(s.to)) + s.r));
    inner.sdf = (p) => {
      const r = len(p);
      let d = r >= ringMin - 0.5 ? ringSdf(p) : Infinity;
      if (r <= platMax) d = Math.min(d, platSdf(p));
      if (r <= spokeMax + 0.5) for (const s of pl.spokes) d = Math.min(d, capsuleSdf(p, { a: s.from, b: s.to, r: s.r }));
      return d;
    };
    for (const s of pl.spokes) cylPoints({ a: s.from, b: s.to, r: s.r }, step * 1.5, platPts);
    inner.points = inner.points.concat(platPts);
    inner.rMin = 0;
  }
  // moon crescents: own frame (local X = anchor axis); arm pads and hubs belong to the stand
  const moonBodies: CollisionBody[] = [];
  (m.moon?.crescents ?? []).forEach((c, idx) => {
    const pv = c.pivot;
    const f = satList(c.id);
    const L = (x: number): Vec3 => [c.side * x, 0, 0];
    const W = (x: number) => scale(pv.dirParent, x);
    if (pv.childPadH > 0) f.push({ a: L(pv.childOuter - 0.3), b: L(pv.childPadFace), r: pv.childPadR });
    if (pv.collar) f.push({ a: L(pv.collar.from), b: L(pv.collar.to), r: pv.collar.od / 2 });
    const pinOut = Math.max(pv.parentOuter, pv.hub?.to ?? 0) + 0.05;
    if (pv.pin.to > pinOut) f.push({ a: L(pinOut), b: L(pv.pin.to), r: m.hw.d / 2 });
    if (pv.parentPadH > 0) standFeats.push({ a: W(pv.parentPadFace), b: W(pv.parentInner + 0.3), r: pv.parentPadR });
    if (pv.hub) standFeats.push({ a: W(pv.hub.from - 0.2), b: W(pv.hub.to), r: pv.hub.radius });
    moonBodies.push(ringBody(c.ring, f, c.id, -2, idx));
  });
  bodies.push(...moonBodies);
  // stand (fixed, world frame relative to gyro center)
  const prims = m.stand.primitives;
  const standBounded = standFeats.map((c) => ({ c, mid: scale(add(c.a, c.b), 0.5), R: len(sub(c.b, c.a)) / 2 + c.r + 0.5 }));
  const standSdf: Sdf = (p) => {
    let d = Infinity;
    for (const pr of prims) d = Math.min(d, primSdf(pr, p, m.stand.armWidth));
    for (const b of standBounded) if (len(sub(p, b.mid)) <= b.R) d = Math.min(d, cylSdf(p, b.c));
    return d;
  };
  // nearest stand material to the center (SDF at the origin), for radius culling
  const standRMin = Math.max(0, standSdf([0, 0, 0]));
  bodies.push({ id: "stand", name: "Stand", body: -1, points: [], sdf: standSdf, rMin: standRMin, rMax: Infinity });
  return bodies;
}

function primSdf(pr: StandPrimitive, pw: Vec3, armWidth: number): number {
  const Rt: Mat3 = transpose(pr.R);
  const p = mulMV(Rt, sub(pw, pr.center));
  if (pr.kind === "box") {
    const q = [Math.abs(p[0]) - pr.size[0] / 2, Math.abs(p[1]) - pr.size[1] / 2, Math.abs(p[2]) - pr.size[2] / 2];
    const o = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0));
    return o + Math.min(Math.max(q[0], q[1], q[2]), 0);
  }
  if (pr.kind === "cylinder") {
    const dx = Math.hypot(p[0], p[1]) - pr.size[0];
    const dy = Math.abs(p[2]) - pr.size[1] / 2;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
  }
  if (pr.kind === "torus-arc") {
    const [Rm, tube, ang] = pr.size;
    let th = Math.atan2(p[1], p[0]);
    if (th < 0) th += 2 * Math.PI;
    const half = pr.name.includes("eye") ? tube / 2 : armWidth / 2;
    if (ang < 2 * Math.PI - 1e-6 && th > ang) {
      // nearest end cap
      const e1: Vec3 = [Rm, 0, 0];
      const e2: Vec3 = [Rm * Math.cos(ang), Rm * Math.sin(ang), 0];
      return Math.min(len(sub(p, e1)), len(sub(p, e2))) - tube / 2;
    }
    const dx = Math.abs(Math.hypot(p[0], p[1]) - Rm) - tube / 2;
    const dz = Math.abs(p[2]) - half;
    return Math.hypot(Math.max(dx, 0), Math.max(dz, 0)) + Math.min(Math.max(dx, dz), 0);
  }
  return Infinity;
}

// Halton sequence for quasi-random combined poses
function halton(i: number, base: number) {
  let f = 1;
  let r = 0;
  let n = i;
  while (n > 0) {
    f /= base;
    r += f * (n % base);
    n = Math.floor(n / base);
  }
  return r;
}
const PRIMES = [2, 3, 5, 7, 11, 13, 17];

/** A pose: chain joint angles and moon crescent angles (radians). */
export interface Pose {
  chain: number[];
  sat: number[];
}

/** World transform of a collision body at a pose. */
export function bodyXform(m: ResolvedModel, b: CollisionBody, pose: Pose, chainX?: Xform[]): Xform {
  if (b.sat !== undefined) return { R: mulMM(m.anchorFrame, rotX(pose.sat[b.sat] ?? 0)), t: [0, 0, 0] };
  if (b.body < 0) return { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
  const X = chainX ?? bodyTransforms(chainOf(m.joints), pose.chain);
  return X[b.body];
}

export function restPoseRad(m: ResolvedModel): Pose {
  return {
    chain: m.restPose.angles.map((a) => a * DEG),
    sat: (m.moon?.crescents ?? []).map((c) => c.restAngle * DEG),
  };
}

export function runSweep(m: ResolvedModel, opts: { step?: number; combined?: number } = {}): SweepResult {
  const t0 = Date.now();
  const bodies = buildCollisionBodies(m, opts.step ?? 1.2);
  const chain = chainOf(m.joints);
  // degrees of freedom: chain joints 0..J-1, then crescents J..
  const J = m.joints.length;
  const range = (dof: number): [number, number] => {
    if (dof >= J) {
      const c = m.moon!.crescents[dof - J];
      if (c.type === "fixed") return [0, 0];
      if (c.limits) return [c.limits.min * DEG, c.limits.max * DEG];
      return [-Math.PI, Math.PI];
    }
    const jt = m.joints[dof];
    if (jt.type === "fixed" || jt.config === "frame") return [0, 0];
    if (jt.limits) return [jt.limits.min * DEG, jt.limits.max * DEG];
    return [-Math.PI, Math.PI];
  };
  const base = restPoseRad(m);
  const collisions: Collision[] = [];
  let poses = 0;
  let checks = 0;
  /** the DOFs that move body b relative to the world */
  const dofsOf = (b: CollisionBody): number[] =>
    b.sat !== undefined ? [J + b.sat] : b.body < 0 ? [] : Array.from({ length: b.body + 1 }, (_, i) => i);

  // Every body transform is a rotation about the gyro center, so |p| is pose-invariant:
  // radius-cull each body's samples once per pair instead of once per pose.
  const relevant = (A: CollisionBody, B: CollisionBody) =>
    A.points.filter((p) => {
      const r = len(p);
      return r >= B.rMin - 0.5 && r <= B.rMax + 0.5;
    });
  const testPair = (pts: Vec3[], A: CollisionBody, XA: Xform, B: CollisionBody, XB: Xform, angles: number[]) => {
    const T = composeX(invertX(XB), XA);
    let worst = 0;
    let wp: Vec3 | null = null;
    for (const p of pts) {
      const q = applyX(T, p);
      checks++;
      const d = B.sdf(q);
      if (d < -TOL && -d > worst) {
        worst = -d;
        wp = applyX(XB, q);
      }
    }
    if (wp)
      collisions.push({ a: A.id, b: B.id, aName: A.name, bName: B.name, depth: worst, angles: angles.map((x) => Math.round(x / DEG)), point: wp });
    return !!wp;
  };

  for (let ia = 0; ia < bodies.length; ia++)
    for (let ib = ia + 1; ib < bodies.length; ib++) {
      const A = bodies[ia];
      const B = bodies[ib];
      // never compare a body with itself; chain neighbours only move by the joints between them
      let dofs: number[];
      const isStand = (b: CollisionBody) => b.sat === undefined && b.body < 0;
      if (A.sat === undefined && B.sat === undefined && A.body >= 0 && B.body >= 0) {
        const lo = Math.min(A.body, B.body);
        const hi = Math.max(A.body, B.body);
        dofs = Array.from({ length: hi - lo }, (_, i) => lo + 1 + i);
      } else if (isStand(A) || isStand(B)) dofs = [...new Set([...dofsOf(A), ...dofsOf(B)])];
      else {
        // crescents and ring 0 all turn about the anchor axis: only their difference matters, so
        // turning one crescent fully covers the other side too. A locked or limited one doesn't:
        // then the other crescent (or ring 0) has to turn as well
        const sat = A.sat !== undefined ? A : B;
        const other = sat === A ? B : A;
        const turns = (dof: number) => range(dof)[1] - range(dof)[0] >= 2 * Math.PI - 1e-9;
        const otherDof = other.sat !== undefined ? J + other.sat : 0;
        const spin = turns(J + sat.sat!) ? [J + sat.sat!] : turns(otherDof) ? [otherDof] : [J + sat.sat!, otherDof];
        dofs = [...spin, ...(other.sat === undefined ? Array.from({ length: other.body }, (_, i) => i + 1) : [])];
      }
      dofs = dofs.filter((d) => range(d)[1] > range(d)[0]);
      const poseList: Pose[] = [];
      const mk = (vals: Map<number, number>): Pose => ({
        chain: base.chain.map((a, i) => vals.get(i) ?? a),
        sat: base.sat.map((a, i) => vals.get(J + i) ?? a),
      });
      if (dofs.length === 0) poseList.push(base);
      else if (dofs.length === 1) {
        const [r0, r1] = range(dofs[0]);
        for (let s = 0; s <= 72; s++) poseList.push(mk(new Map([[dofs[0], r0 + ((r1 - r0) * s) / 72]])));
      } else {
        const n = opts.combined ?? 240;
        for (let s = 1; s <= n; s++) {
          const vals = new Map<number, number>();
          dofs.forEach((d, q) => {
            const [r0, r1] = range(d);
            vals.set(d, r0 + (r1 - r0) * halton(s, PRIMES[q % PRIMES.length]));
          });
          poseList.push(mk(vals));
        }
      }
      const ptsA = relevant(A, B);
      const ptsB = relevant(B, A);
      if (ptsA.length === 0 && ptsB.length === 0) continue;
      for (const pose of poseList) {
        poses++;
        const X = bodyTransforms(chain, pose.chain);
        const XA = bodyXform(m, A, pose, X);
        const XB = bodyXform(m, B, pose, X);
        const angles = [...pose.chain, ...pose.sat];
        let hit = false;
        if (ptsA.length) hit = testPair(ptsA, A, XA, B, XB, angles);
        if (!hit && ptsB.length) hit = testPair(ptsB, B, XB, A, XA, angles);
        if (hit) break; // one pose per pair is enough to report
      }
    }
  return { collisions, poses, checks, ms: Date.now() - t0 };
}

/**
 * Collision-free swing of joint j around its rest angle, other joints at rest: steps outward both ways
 * until the child's side of the chain hits anything outside it. Returns degrees, already shrunk by a margin
 * for safety, or null if the rest pose itself collides.
 */
export function freeSwingRange(m: ResolvedModel, j: number, stepDeg = 2, marginDeg = 5): { min: number; max: number; full: boolean } | null {
  const bodies = buildCollisionBodies(m, 2);
  const chain = chainOf(m.joints);
  const inner = bodies.filter((b) => b.sat === undefined && b.body >= j);
  const outer = bodies.filter((b) => b.sat !== undefined || b.body < j);
  const pairs: { A: CollisionBody; B: CollisionBody; pts: Vec3[] }[] = [];
  for (const A of inner)
    for (const B of outer) {
      const cull = (X: CollisionBody, Y: CollisionBody) =>
        X.points.filter((p) => {
          const r = len(p);
          return r >= Y.rMin - 0.5 && r <= Y.rMax + 0.5;
        });
      pairs.push({ A, B, pts: cull(A, B) }, { A: B, B: A, pts: cull(B, A) });
    }
  const base = restPoseRad(m);
  const hits = (deg: number) => {
    const pose: Pose = { chain: [...base.chain], sat: base.sat };
    pose.chain[j] = deg * DEG;
    const X = bodyTransforms(chain, pose.chain);
    const xf = (b: CollisionBody): Xform => bodyXform(m, b, pose, X);
    for (const { A, B, pts } of pairs) {
      const T = composeX(invertX(xf(B)), xf(A));
      for (const p of pts) if (B.sdf(applyX(T, p)) < -0.05) return true;
    }
    return false;
  };
  const a0 = m.restPose.angles[j] ?? 0;
  if (hits(a0)) return null;
  let hi = a0;
  while (hi < a0 + 180 && !hits(hi + stepDeg)) hi += stepDeg;
  let lo = a0;
  while (lo > a0 - 180 && !hits(lo - stepDeg)) lo -= stepDeg;
  const full = hi >= a0 + 180 && lo <= a0 - 180;
  if (full) return { min: -180, max: 180, full };
  // keep the safety margin only while some swing is left inside it
  const m_ = Math.min(marginDeg, Math.max(0, (hi - lo) / 2 - 1));
  return hi - lo >= 2 ? { min: lo + m_, max: hi - m_, full } : null;
}

/** Quick collision check at a single pose (viewer live monitor). Returns colliding body ids. */
export function collisionsAtPose(bodies: CollisionBody[], m: ResolvedModel, anglesRad: number[], stride = 4, satRad: number[] = []): Set<string> {
  const chain = chainOf(m.joints);
  const X = bodyTransforms(chain, anglesRad);
  const hits = new Set<string>();
  const pose: Pose = { chain: anglesRad, sat: satRad };
  const xf = (b: CollisionBody): Xform => bodyXform(m, b, pose, X);
  for (let i = 0; i < bodies.length; i++)
    for (let k = 0; k < bodies.length; k++) {
      if (i === k) continue;
      const A = bodies[i];
      const B = bodies[k];
      if (!A.points.length) continue;
      if (A.body === B.body && A.sat === B.sat) continue;
      const T = composeX(invertX(xf(B)), xf(A));
      for (let p = 0; p < A.points.length; p += stride) {
        const q = applyX(T, A.points[p]);
        const r = len(q);
        if (r < B.rMin - 0.5 || r > B.rMax + 0.5) continue;
        if (B.sdf(q) < -0.05) {
          hits.add(A.id);
          hits.add(B.id);
          break;
        }
      }
    }
  return hits;
}
