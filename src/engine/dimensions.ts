// Overall size of the whole sculpture (stand included): a bounding box at a pose, and the room the
// moving parts need when they spin. World frame: base of the stand at z = 0.
import { bodyTransforms, chainOf } from "./kinematics";
import { shellPolygon } from "./platform";
import type { ResolvedModel, ResolvedRing, StandPrimitive } from "./types";
import type { Mat3, Vec3 } from "./vec";
import { add, cross, DEG, mulMM, mulMV, perpendicular, rotX, scale } from "./vec";

export interface Box {
  min: Vec3;
  max: Vec3;
}

export interface Dimensions {
  /** bounding box at the pose */
  box: Box;
  size: Vec3; // x (width), y (depth), z (height)
  /** everything allowed to turn: stand box united with the moving parts' sweep sphere */
  spinBox: Box;
  spinSize: Vec3;
  /** sphere the moving parts sweep, centered at the gyro center */
  sweepDiameter: number;
  centerHeight: number;
  /** stand base footprint diameter (null if no base) */
  baseDiameter: number | null;
}

const empty = (): Box => ({ min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] });
function grow(b: Box, p: Vec3) {
  for (let i = 0; i < 3; i++) {
    if (p[i] < b.min[i]) b.min[i] = p[i];
    if (p[i] > b.max[i]) b.max[i] = p[i];
  }
}

/** Sample points on a ring body in its own frame. */
function ringPoints(r: ResolvedRing): Vec3[] {
  const pts: Vec3[] = [];
  if (r.plan) {
    for (const [x, y] of r.plan) pts.push([x, y, r.zMin], [x, y, r.zMax]);
    return pts;
  }
  const step = 3 * DEG;
  for (let a = r.arc.start; a <= r.arc.end + 1e-9; a += step)
    for (const [rr, z] of r.poly) pts.push([rr * Math.cos(a), rr * Math.sin(a), z]);
  return pts;
}

/** Points on a circle of radius r around axis u at center c. */
function circle(c: Vec3, u: Vec3, r: number, n = 24): Vec3[] {
  const t1 = perpendicular(u);
  const t2 = cross(u, t1);
  return Array.from({ length: n }, (_, k) => {
    const th = (k / n) * 2 * Math.PI;
    return add(c, add(scale(t1, r * Math.cos(th)), scale(t2, r * Math.sin(th))));
  });
}

function primitivePoints(p: StandPrimitive): Vec3[] {
  const out: Vec3[] = [];
  const place = (v: Vec3) => add(mulMV(p.R, v), p.center);
  if (p.kind === "box") {
    const [sx, sy, sz] = p.size.map((s) => s / 2);
    for (const x of [-sx, sx]) for (const y of [-sy, sy]) for (const z of [-sz, sz]) out.push(place([x, y, z]));
  } else if (p.kind === "cylinder") {
    const [r, h] = p.size;
    for (const z of [-h / 2, h / 2]) for (const q of circle([0, 0, z], [0, 0, 1], r, p.size[2] === 6 ? 6 : 36)) out.push(place(q));
  } else if (p.kind === "torus-arc") {
    const [Rm, tube, ang] = p.size;
    const n = Math.max(8, Math.ceil(ang / (5 * DEG)));
    for (let k = 0; k <= n; k++) {
      const a = (ang * k) / n;
      for (const dr of [-tube / 2, tube / 2]) for (const dz of [-tube / 2, tube / 2]) out.push(place([(Rm + dr) * Math.cos(a), (Rm + dr) * Math.sin(a), dz]));
    }
  } else out.push(place([p.size[0], 0, 0]), place([-p.size[0], 0, 0]));
  return out;
}

export function overallDimensions(m: ResolvedModel, anglesDeg?: number[], satAnglesDeg?: number[]): Dimensions {
  const H = m.centerHeight;
  const lift = (p: Vec3): Vec3 => [p[0], p[1], p[2] + H];
  const box = empty();
  const ang = (anglesDeg ?? m.restPose.angles).map((a) => a * DEG);
  const X = bodyTransforms(chainOf(m.joints), ang);
  const crescents = m.moon?.crescents ?? [];
  const satR: Mat3[] = crescents.map((c, i) => mulMM(m.anchorFrame, rotX(((satAnglesDeg ?? [])[i] ?? c.restAngle) * DEG)));

  // stand (fixed)
  for (const p of m.stand.primitives) for (const q of primitivePoints(p)) grow(box, lift(q));
  // rings and crescents at the pose
  m.rings.forEach((r, i) => ringPoints(r).forEach((q) => grow(box, lift(mulMV(X[i].R, q)))));
  crescents.forEach((c, i) => ringPoints(c.ring).forEach((q) => grow(box, lift(mulMV(satR[i], q)))));
  // pins, caps, collars and hubs sticking out at the pivots
  const pivotEnds = (dir: Vec3, R: Mat3, s: number, r: number) => circle(mulMV(R, scale(dir, s)), mulMV(R, dir), r, 8).forEach((q) => grow(box, lift(q)));
  for (const jt of m.joints)
    for (const pv of jt.pivots) {
      const childR = X[jt.child]?.R ?? X[X.length - 1].R;
      pivotEnds(pv.dirChild, childR, Math.max(pv.pin.to, pv.collar?.to ?? 0), pv.collar ? pv.collar.od / 2 : m.hw.d / 2);
    }
  for (const c of crescents) {
    const pv = c.pivot;
    pivotEnds(pv.dirParent, [1, 0, 0, 0, 1, 0, 0, 0, 1], Math.max(pv.pin.to, pv.collar?.to ?? 0), pv.collar ? pv.collar.od / 2 : m.hw.d / 2);
  }
  // platform and ball
  const pl = m.platform;
  const Rp = X[pl.body].R;
  const ballC = mulMV(Rp, scale(pl.up, pl.ballCenter));
  for (const s of [-1, 1]) for (let i = 0; i < 3; i++) {
    const p: Vec3 = [...ballC];
    p[i] += s * pl.ballRadius;
    grow(box, lift(p));
  }
  for (const pc of pl.cupShell?.pieces ?? []) {
    const [a0, a1] = pc.phi ?? [0, 2 * Math.PI];
    const n = Math.max(2, Math.ceil((a1 - a0) / (5 * DEG)));
    for (const [rho, z] of shellPolygon(pc, pl.ballCenter, 5))
      for (let k = 0; k <= n; k++) {
        const a = a0 + ((a1 - a0) * k) / n;
        const q = add(add(scale(pl.e1, rho * Math.cos(a)), scale(pl.e2, rho * Math.sin(a))), scale(pl.up, z));
        grow(box, lift(mulMV(Rp, q)));
      }
  }
  for (const [z, r] of [
    [pl.plate.z0, pl.plate.r],
    [pl.seat.z1, pl.seat.outerR],
    ...(pl.pocket ? [[pl.pocket.z0, pl.pocket.r + pl.pocket.wall] as [number, number]] : []),
    ...(pl.topSeat ? [[pl.topSeat.plate.z0, pl.topSeat.plate.r], [pl.topSeat.plate.z1, pl.topSeat.plate.r]] as [number, number][] : []),
  ] as [number, number][])
    for (const q of circle(scale(pl.up, z), pl.up, r, 16)) grow(box, lift(mulMV(Rp, q)));

  // room to spin: the moving parts sweep a sphere around the center
  const sweepR = Math.max(
    ...m.rings.map((r) => r.envelope),
    m.moon?.sweepRadius ?? 0,
    pl.envelope,
    ...m.joints.flatMap((j) => j.pivots.map((pv) => Math.max(pv.pin.to, pv.collar?.to ?? 0) + (pv.collar ? pv.collar.od / 2 : 0))),
  );
  const spinBox: Box = { min: [...box.min] as Vec3, max: [...box.max] as Vec3 };
  // stand only + sphere (the stand never moves; the pose-dependent parts are replaced by their sweep)
  const standBox = empty();
  for (const p of m.stand.primitives) for (const q of primitivePoints(p)) grow(standBox, lift(q));
  for (let i = 0; i < 3; i++) {
    spinBox.min[i] = Math.min(Number.isFinite(standBox.min[i]) ? standBox.min[i] : Infinity, (i === 2 ? H : 0) - sweepR, box.min[i]);
    spinBox.max[i] = Math.max(Number.isFinite(standBox.max[i]) ? standBox.max[i] : -Infinity, (i === 2 ? H : 0) + sweepR, box.max[i]);
  }
  const size = (b: Box): Vec3 => [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  return {
    box,
    size: size(box),
    spinBox,
    spinSize: size(spinBox),
    sweepDiameter: 2 * sweepR,
    centerHeight: H,
    baseDiameter: m.stand.base ? 2 * m.stand.base.radius : null,
  };
}

/** "123.4 mm (4.86 in)" */
export const mmIn = (mm: number, dMm = 1) => `${mm.toFixed(dMm)} mm (${(mm / 25.4).toFixed(2)} in)`;
