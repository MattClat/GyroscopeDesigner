// B-rep CAD build with OpenCascade (replicad): real solids with pockets, ribs, holes and counterbores,
// purchased hardware as separate bodies, placed at a pose for the STEP assembly.
import {
  draw,
  drawCircle,
  drawPolysides,
  exportSTEP,
  makeBaseBox,
  makeCylinder,
  makeSphere,
  cast,
  getOC,
  measureVolume,
  type Shape3D,
} from "replicad";
import { chainOf, bodyTransforms } from "../engine/kinematics";
import { shellPieceVolume } from "../engine/platform";
import type { CupShell, PivotHardware, ResolvedModel, ResolvedRing, ShellPiece, StandPrimitive } from "../engine/types";
import type { Mat3, Vec3 } from "../engine/vec";
import { add, cross, DEG, fromCols, len, mulMM, norm, perpendicular, rotX, scale, sub, transpose } from "../engine/vec";
import type { CrossSection, ProfileKind } from "../model/schema";

export type GeometryMode = "compensated" | "nominal";
export type PoseMode = "rest" | "zero";

export interface CadPart {
  key: string;
  name: string;
  color: string;
  /** solid in the part's own frame (print orientation for printed parts) */
  shape: Shape3D;
  /** rotation of the part frame into the world, and its offset */
  R: Mat3;
  t: Vec3;
  purchased: boolean;
  qty: number;
}

type P3 = [number, number, number];
const p3 = (v: Vec3): P3 => [v[0], v[1], v[2]];
const ID: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

/** Rotate a shape by a rotation matrix (via axis-angle). */
export function applyRotation<T extends Shape3D>(s: T, R: Mat3): T {
  const tr = R[0] + R[4] + R[8];
  const c = Math.max(-1, Math.min(1, (tr - 1) / 2));
  const ang = Math.acos(c);
  if (ang < 1e-9) return s;
  let axis: Vec3;
  if (Math.PI - ang < 1e-6) {
    // 180 degrees: axis from the diagonal
    const xx = Math.sqrt(Math.max(0, (R[0] + 1) / 2));
    const yy = Math.sqrt(Math.max(0, (R[4] + 1) / 2));
    const zz = Math.sqrt(Math.max(0, (R[8] + 1) / 2));
    axis = xx >= yy && xx >= zz ? [xx, R[1] / (2 * xx), R[2] / (2 * xx)] : yy >= zz ? [R[1] / (2 * yy), yy, R[5] / (2 * yy)] : [R[2] / (2 * zz), R[5] / (2 * zz), zz];
  } else axis = [R[7] - R[5], R[2] - R[6], R[3] - R[1]];
  return s.rotate(ang / DEG, [0, 0, 0], p3(norm(axis))) as T;
}

const cylSeg = (dir: Vec3, s0: number, s1: number, r: number): Shape3D | null =>
  s1 - s0 > 1e-4 && r > 1e-4 ? makeCylinder(r, s1 - s0, p3(scale(dir, s0)), p3(dir)) : null;

function cylBetween(a: Vec3, b: Vec3, r: number): Shape3D | null {
  const d = sub(b, a);
  const L = len(d);
  return L > 1e-4 ? makeCylinder(r, L, p3(a), p3(norm(d))) : null;
}

function tubeSeg(dir: Vec3, s0: number, s1: number, ro: number, ri: number): Shape3D | null {
  const o = cylSeg(dir, s0, s1, ro);
  const i = cylSeg(dir, s0 - 0.01, s1 + 0.01, ri);
  return o && i ? o.cut(i) : o;
}

/**
 * Crush ribs inside a pocket: half-round ribs on the bore wall whose tips sit on the rib-tip circle.
 * Each rib comes with fallbacks turned a few degrees around the pocket, tried if its fuse fails.
 */
function ribs(dir: Vec3, s0: number, s1: number, boreR: number, tipR: number, count: number): Shape3D[][] {
  const h = boreR - tipR;
  if (h <= 0.01 || count <= 0 || s1 - s0 <= 0.1) return [];
  const t1 = perpendicular(dir);
  const t2 = cross(dir, t1);
  const at = (th: number) => {
    const off = add(scale(t1, boreR * Math.cos(th)), scale(t2, boreR * Math.sin(th)));
    return makeCylinder(h, s1 - s0, p3(add(off, scale(dir, s0))), p3(dir));
  };
  const out: Shape3D[][] = [];
  for (let k = 0; k < count; k++) {
    const th = ((k + 0.5) * 2 * Math.PI) / count;
    out.push([th, th + 4 * DEG, th - 4 * DEG, th + 9 * DEG].map(at));
  }
  return out;
}


// ---------------------------------------------------------------- ring profiles with true arcs

function filletRectPen(ri: number, ro: number, z0: number, z1: number, f: [number, number, number, number], groove?: { cw: number; cd: number }) {
  const maxF = Math.max(0, Math.min(ro - ri, z1 - z0) / 2 - 1e-3);
  const [fbo, fto, fti, fbi] = f.map((x) => Math.min(Math.max(0, x), maxF));
  const c45 = Math.SQRT1_2;
  let pen = draw([ri + fbi, z0]).lineTo([ro - fbo, z0]);
  if (fbo > 0) pen = pen.threePointsArcTo([ro, z0 + fbo], [ro - fbo + fbo * c45, z0 + fbo - fbo * c45]);
  if (groove) pen = pen.lineTo([ro, -groove.cw]).lineTo([ro - groove.cd, -groove.cw]).lineTo([ro - groove.cd, groove.cw]).lineTo([ro, groove.cw]);
  pen = pen.lineTo([ro, z1 - fto]);
  if (fto > 0) pen = pen.threePointsArcTo([ro - fto, z1], [ro - fto + fto * c45, z1 - fto + fto * c45]);
  pen = pen.lineTo([ri + fti, z1]);
  if (fti > 0) pen = pen.threePointsArcTo([ri, z1 - fti], [ri + fti - fti * c45, z1 - fti + fti * c45]);
  pen = pen.lineTo([ri, z0 + fbi]);
  if (fbi > 0) pen = pen.threePointsArcTo([ri + fbi, z0], [ri + fbi - fbi * c45, z0 + fbi - fbi * c45]);
  return pen.close();
}

function ringProfileDrawing(r: ResolvedRing, kind: ProfileKind, section: CrossSection, overhangDeg: number) {
  const Ro = r.Ro;
  const Ri = r.Ri;
  const w = r.zMax - r.zMin;
  switch (kind) {
    case "spherical-band": {
      const h = Math.min(w / 2, Ri - 1e-3);
      const ob = Math.sqrt(Ro * Ro - h * h);
      const ib = Math.sqrt(Ri * Ri - h * h);
      return draw([ob, -h])
        .threePointsArcTo([ob, h], [Ro, 0])
        .lineTo([ib, h])
        .threePointsArcTo([ib, -h], [Ri, 0])
        .close();
    }
    case "flat-tube": {
      const rho = r.t / 2;
      const rc = Ro - rho;
      const L = overhangDeg * DEG;
      return draw([rc + rho * Math.cos(L), -rho * Math.sin(L)])
        .threePointsArcTo([rc - rho * Math.cos(L), -rho * Math.sin(L)], [rc, rho])
        .close();
    }
    case "d-round": {
      const big = Math.min(r.t, w) * 0.9;
      return filletRectPen(Ri, Ro, r.zMin, r.zMax, [0.5, big, 0.5, 0.3]);
    }
    case "channel": {
      const f = section.fillet;
      const cw = Math.min(section.channelWidth * w, w - 2 * f - 0.4) / 2;
      const cd = Math.min(section.channelDepth, r.t - 1);
      return filletRectPen(Ri, Ro, r.zMin, r.zMax, [f, f, f, f], { cw, cd });
    }
    default: {
      const f = section.fillet;
      return filletRectPen(Ri, Ro, r.zMin, r.zMax, [f, f, f, f]);
    }
  }
}

function planDrawing(plan: [number, number][]) {
  // drop near-duplicate points (tips are finely sampled)
  const pts: [number, number][] = [];
  for (const p of plan) {
    const q = pts[pts.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.02) pts.push(p);
  }
  if (Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 0.02) pts.pop();
  let pen = draw(pts[0]);
  for (let i = 1; i < pts.length; i++) pen = pen.lineTo(pts[i]);
  return pen.close();
}

/** Volume of a shape, or 0 when OpenCascade can't evaluate it (a failed boolean). */
/** OpenCascade's own topology + geometry check (BRepCheck_Analyzer). */
export function isValidShape(s: Shape3D): boolean {
  try {
    type Analyzer = { IsValid_1?: () => boolean; IsValid?: () => boolean; delete: () => void };
    const oc = getOC() as unknown as { BRepCheck_Analyzer: new (s: unknown, geom: boolean, par: boolean, exact: boolean) => Analyzer };
    const an = new oc.BRepCheck_Analyzer((s as unknown as { wrapped: unknown }).wrapped, true, false, false);
    const ok = an.IsValid_1 ? an.IsValid_1() : !!an.IsValid?.();
    an.delete();
    return ok;
  } catch {
    return true; // checker unavailable: fall back to the volume test alone
  }
}

/**
 * Fuse / cut without replicad's SimplifyResult (ShapeUpgrade_UnifySameDomain), which merges faces lying
 * on the same surface after the boolean. On torus faces (flat-tube rings) that merge leaves solids that
 * fail OpenCascade's validity check, and later booleans on them come back empty.
 */
export function rawBoolean(op: "fuse" | "cut", a: Shape3D, b: Shape3D): Shape3D {
  type Builder = { Build: () => void; Shape: () => unknown; HasErrors?: () => boolean; delete: () => void };
  const oc = getOC() as unknown as { BRepAlgoAPI_Fuse: new (a: unknown, b: unknown) => Builder; BRepAlgoAPI_Cut: new (a: unknown, b: unknown) => Builder };
  const wa = (a as unknown as { wrapped: unknown }).wrapped;
  const wb = (b as unknown as { wrapped: unknown }).wrapped;
  const builder = op === "fuse" ? new oc.BRepAlgoAPI_Fuse(wa, wb) : new oc.BRepAlgoAPI_Cut(wa, wb);
  try {
    builder.Build();
    if (builder.HasErrors?.()) throw new Error(`${op} failed`);
    return cast(builder.Shape() as Parameters<typeof cast>[0]) as Shape3D;
  } finally {
    builder.delete();
  }
}

export function safeVolume(s: Shape3D | null | undefined): number {
  if (!s) return 0;
  try {
    const v = measureVolume(s);
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------- cup seats

/**
 * Spherical zone about a ball center at z = zb: radii r0..r1, polar angles th0..th1 from the bottom pole,
 * azimuth range phi (null = full turn). Built as a true sphere shell clipped by a revolved straight-line
 * wedge (cones and planes): OpenCascade intersects real spheres reliably, but not revolved arcs, whose
 * generic surfaces of revolution gave wrong volumes in booleans.
 */
function sphereZone(r0: number, r1: number, th0: number, th1: number, zb: number, phi: [number, number] | null): Shape3D {
  const shell = makeSphere(r1).cut(makeSphere(r0)) as Shape3D;
  const n = Math.max(2, Math.ceil((th1 - th0) / (25 * DEG)));
  const Rb = (r1 + 2) / Math.cos((th1 - th0) / n / 2);
  const P = (r: number, th: number): [number, number] => [Math.abs(Math.sin(th)) < 1e-12 ? 0 : r * Math.sin(th), -r * Math.cos(th)];
  let pen = draw([0, 0]);
  for (let k = 0; k <= n; k++) pen = pen.lineTo(P(Rb, th0 + ((th1 - th0) * k) / n));
  const sk = pen.close().sketchOnPlane("XZ");
  const wedge = phi
    ? (sk.revolve([0, 0, 1], { angle: (phi[1] - phi[0]) / DEG }) as Shape3D).rotate(phi[0] / DEG, [0, 0, 0], [0, 0, 1])
    : (sk.revolve([0, 0, 1]) as Shape3D);
  return (shell.intersect(wedge) as Shape3D).translate(0, 0, zb);
}

/** Cup seat solids in the platform's up-frame: the bottom cup and, for a double cup, the top cup. */
export function cupSolids(cs: CupShell, zb: number, warn?: (msg: string) => void): { cup: Shape3D; top: Shape3D | null } {
  const make = (p: ShellPiece) => {
    const s = sphereZone(p.pts[0][0], p.pts[1][0], p.pts[0][1], p.pts[2][1], zb, p.phi);
    const v = safeVolume(s);
    const e = shellPieceVolume(p, zb).volume;
    if (!(v > 0) || Math.abs(v - e) > 0.03 * e) warn?.(`${p.name}: volume ${v.toFixed(0)} mm³, expected about ${e.toFixed(0)} mm³.`);
    return s;
  };
  const topPiece = cs.pieces.find((p) => p.part === "top");
  return { cup: make(cs.pieces[0]), top: topPiece ? make(topPiece) : null };
}

/** Ring body in its own frame: revolved profile (full or C arc, round ends, windows) or crescent prism. */
export function ringBody(r: ResolvedRing, section: CrossSection, overhangDeg: number, warn?: (msg: string) => void): Shape3D {
  if (r.plan) return planDrawing(r.plan).sketchOnPlane("XY", r.zMin).extrude(r.zMax - r.zMin) as Shape3D;
  const prof = () => ringProfileDrawing(r, r.profileKind, section, overhangDeg).sketchOnPlane("XZ");
  let solid: Shape3D;
  // A full revolve has a seam face edge at 0 deg, right where pivots sit (0/90/180/270); booleans
  // on a seam are fragile, so turn the (symmetric) ring a few degrees to move the seam out of the way.
  if (r.arc.full) solid = (prof().revolve([0, 0, 1]) as Shape3D).rotate(13.7, [0, 0, 0], [0, 0, 1]);
  else {
    const span = (r.arc.end - r.arc.start) / DEG;
    solid = (prof().revolve([0, 0, 1], { angle: span }) as Shape3D).rotate(r.arc.start / DEG, [0, 0, 0], [0, 0, 1]);
    if (r.arc.endStyle === "round") {
      // A cylinder of exactly half the wall would touch the inner and outer faces tangentially, which
      // OpenCascade's booleans can't resolve. Make it a little larger and let the ring trim it.
      const square = solid;
      const squareVol = safeVolume(square);
      try {
        const full = prof().revolve([0, 0, 1]) as Shape3D;
        for (const a of [r.arc.start, r.arc.end]) {
          const cap = makeCylinder(r.t / 2 + 0.05, r.zMax - r.zMin + 2, [r.Rmid * Math.cos(a), r.Rmid * Math.sin(a), r.zMin - 1], [0, 0, 1]);
          solid = solid.fuse(cap.intersect(full) as Shape3D);
        }
        if (safeVolume(solid) < squareVol - 1e-6) throw new Error("round ends lost material");
      } catch {
        solid = square;
        warn?.(`${r.name}: rounded ends could not be built, exported with square ends.`);
      }
    }
  }
  for (const w of r.windows) {
    const wedge = draw([0, w.zMin])
      .lineTo([r.Ro + 5, w.zMin])
      .lineTo([r.Ro + 5, w.zMax])
      .lineTo([0, w.zMax])
      .close()
      .sketchOnPlane("XZ")
      .revolve([0, 0, 1], { angle: (2 * w.halfAngle) / DEG }) as Shape3D;
    solid = solid.cut(wedge.rotate((w.center - w.halfAngle) / DEG, [0, 0, 0], [0, 0, 1]));
  }
  return solid;
}

function standPrimitive(p: StandPrimitive, armWidth: number): Shape3D {
  let s: Shape3D;
  if (p.kind === "box") s = (makeBaseBox(p.size[0], p.size[1], p.size[2]) as Shape3D).translate(0, 0, -p.size[2] / 2);
  else if (p.kind === "cylinder") {
    s =
      p.size[2] === 6
        ? (drawPolysides(p.size[0], 6).sketchOnPlane("XY", -p.size[1] / 2).extrude(p.size[1]) as Shape3D)
        : makeCylinder(p.size[0], p.size[1], [0, 0, -p.size[1] / 2], [0, 0, 1]);
  } else if (p.kind === "torus-arc") {
    const [Rm, tube, ang] = p.size;
    if (p.name.includes("eye")) s = drawCircle(tube / 2).translate(Rm, 0).sketchOnPlane("XZ").revolve([0, 0, 1]) as Shape3D;
    else {
      const h = armWidth / 2;
      const sk = draw([Rm - tube / 2, -h]).lineTo([Rm + tube / 2, -h]).lineTo([Rm + tube / 2, h]).lineTo([Rm - tube / 2, h]).close().sketchOnPlane("XZ");
      s = (ang >= 2 * Math.PI - 1e-6 ? sk.revolve([0, 0, 1]) : sk.revolve([0, 0, 1], { angle: ang / DEG })) as Shape3D;
    }
  } else s = makeSphere(p.size[0]);
  return applyRotation(s, p.R).translate(p3(p.center));
}

// ---------------------------------------------------------------- full model

export interface BuildOptions {
  mode: GeometryMode;
  pose: PoseMode;
  log?: (msg: string) => void;
  /** problems worth telling the user (a feature dropped to keep a part valid) */
  warn?: (msg: string) => void;
}

interface PartAcc {
  key: string;
  name: string;
  color: string;
  base: Shape3D;
  fuse: (Shape3D | null)[];
  cut: (Shape3D | null)[];
  /** crush rib sets, one per pocket; each rib has alternative placements */
  after: Shape3D[][][];
  R: Mat3;
}

/**
 * Apply a part's features one boolean at a time, checking the solid after each step. A step that throws
 * or leaves an invalid solid is skipped and reported, so a part is never silently lost.
 */
function finishPart(p: PartAcc, warn: (msg: string) => void): Shape3D {
  let s = p.base;
  let vol = safeVolume(s);
  if (vol <= 0) {
    warn(`${p.name}: the base solid could not be built.`);
    return s;
  }
  const failed: string[] = [];
  const step = (tool: Shape3D | null | Shape3D[], op: "fuse" | "cut", what: string) => {
    if (!tool) return;
    if (Array.isArray(tool)) {
      // alternatives: keep the first that applies cleanly
      const before = failed.length;
      for (const t of tool) {
        step(t, op, what);
        if (failed.length === before) return;
        failed.length = before;
      }
      failed.push(`${what} (no placement applied cleanly)`);
      return;
    }
    // A boolean can return a solid with a plausible volume that OpenCascade itself flags as invalid;
    // every later boolean on it then fails. Booleans are numerically fragile near seams, so retry with
    // the tool turned a few hundredths of a degree about the part axis (<= 0.03 mm at the rim) and keep
    // the first valid result; an invalid one is used only when no attempt is valid.
    const tol = Math.max(0.5, vol * 1e-4);
    let fallback: { shape: Shape3D; v: number } | null = null;
    let lastErr = "boolean failed";
    for (const nudge of [0, 0.013, -0.017, 0.029]) {
      try {
        const t = nudge === 0 ? tool : (tool.clone().rotate(nudge, [0, 0, 0], [0, 0, 1]) as Shape3D);
        const next = rawBoolean(op, s, t);
        const v = safeVolume(next);
        // a fuse never removes material, a cut never adds it; anything else is a failed boolean
        // (with a tolerance for volume round-off: crush ribs add only a fraction of a mm3)
        const ok = v > 0 && (op === "fuse" ? v >= vol - tol : v <= vol + tol && v > vol * 0.3);
        if (!ok) {
          lastErr = `volume ${vol.toFixed(0)} -> ${v.toFixed(0)}`;
          continue;
        }
        if (isValidShape(next)) {
          s = next;
          vol = v;
          return;
        }
        fallback ??= { shape: next, v };
        lastErr = "result failed the OpenCascade validity check";
      } catch (e) {
        lastErr = e instanceof Error ? e.message : "boolean failed";
      }
    }
    if (fallback) {
      s = fallback.shape;
      vol = fallback.v;
      return;
    }
    failed.push(`${what} (${lastErr})`);
  };
  p.fuse.forEach((t, i) => step(t, "fuse", `pad/boss ${i + 1}`));
  p.cut.forEach((t, i) => step(t, "cut", `hole/pocket ${i + 1}`));
  p.after.forEach((set, i) => {
    // all ribs of a pocket as one tool first; if that fails, rib by rib with alternative placements
    const before = failed.length;
    let group: Shape3D | null = null;
    try {
      group = set.slice(1).reduce<Shape3D>((acc, alts) => acc.fuse(alts[0]), set[0][0]);
    } catch {
      group = null;
    }
    if (group) {
      step(group, "fuse", `crush ribs of pocket ${i + 1}`);
      if (failed.length === before) return;
      failed.length = before;
    }
    set.forEach((alts, k) => step(alts, "fuse", `crush rib ${k + 1} of pocket ${i + 1}`));
  });
  if (failed.length) warn(`${p.name}: ${failed.length} feature${failed.length > 1 ? "s" : ""} could not be applied and were left out: ${failed.join("; ")}.`);
  return s;
}

export function buildCad(m: ResolvedModel, opts: BuildOptions): CadPart[] {
  const log = opts.log ?? (() => undefined);
  const warn = opts.warn ?? (() => undefined);
  const d = m.design;
  const N = m.rings.length;
  const comp = opts.mode === "compensated" ? d.process.holeCompXY : 0;
  const fit = m.fit;
  const boreR = (fit.pocketBoreNominal + comp) / 2;
  const tipR = (fit.ribTipDiameter + comp) / 2;
  const ribbed = d.process.pocket.style === "crush-ribs";
  const pocketR = ribbed ? boreR : (fit.pocketBoreNominal + comp) / 2;
  const slipR = (fit.slipHoleNominal + comp) / 2;
  const pressR = (d.hardware.pin.diameter.nominal - d.process.pinPress + comp) / 2;
  const capBoreR = (m.hw.capD + comp) / 2;
  const ribCount = ribbed ? d.process.pocket.ribCount : 0;
  const H = m.centerHeight;

  // ---- world rotations at the export pose
  const chain = chainOf(m.joints);
  const ang = opts.pose === "rest" ? m.restPose.angles.map((a) => a * DEG) : m.joints.map((j) => (j.type === "fixed" ? j.initialAngle * DEG : 0));
  const X = bodyTransforms(chain, ang);
  const crescents = m.moon?.crescents ?? [];
  const satR = crescents.map((c) => mulMM(m.anchorFrame, rotX((opts.pose === "rest" || c.type === "fixed" ? (opts.pose === "rest" ? c.restAngle : c.initialAngle) : 0) * DEG)));

  // ---- printed parts
  const parts = new Map<string, PartAcc>();
  const sectionOf = (i: number) => d.rings[i].profile;
  m.rings.forEach((r, i) => {
    log(`Building ${r.name}`);
    parts.set(`ring:${i}`, {
      key: `ring:${i}`,
      name: r.name,
      color: r.color,
      base: ringBody(r, sectionOf(i), d.process.overhangLimit, warn),
      fuse: [],
      cut: [],
      after: [],
      R: X[i].R,
    });
  });
  crescents.forEach((c, ci) => {
    log(`Building ${c.name}`);
    parts.set(c.id, { key: c.id, name: c.name, color: c.ring.color, base: ringBody(c.ring, sectionOf(0), d.process.overhangLimit, warn), fuse: [], cut: [], after: [], R: satR[ci] });
  });
  // platform (built in its own up-frame, then turned into its body's frame)
  const pl = m.platform;
  log("Building platform");
  {
    const up: Vec3 = [0, 0, 1];
    const seg = (z0: number, z1: number, r: number, ri = 0) => (ri > 0 ? tubeSeg(up, z0, z1, r, ri) : cylSeg(up, z0, z1, r));
    let core: Shape3D = seg(pl.plate.z0, pl.plate.z1, pl.plate.r)!;
    let topCup: Shape3D | null = null;
    if (pl.cupShell) {
      const { cup, top } = cupSolids(pl.cupShell, pl.ballCenter, warn);
      core = core.fuse(cup);
      if (top && pl.topSeat) topCup = top.fuse(seg(pl.topSeat.plate.z0, pl.topSeat.plate.z1, pl.topSeat.plate.r)!);
    } else core = core.fuse(seg(pl.seat.z0, pl.seat.z1, pl.seat.outerR, pl.seat.innerR)!);
    if (pl.pocket) {
      core = core.fuse(seg(pl.pocket.z0 + 1, pl.pocket.z1, pl.pocket.r + pl.pocket.wall, pl.pocket.r)!);
    }
    const Rp = fromCols(pl.e1, pl.e2, pl.up);
    let platform = applyRotation(core, Rp);
    // rods are already in the body frame
    let topPart = topCup ? applyRotation(topCup, Rp) : null;
    for (const rod of [...pl.prongs, ...pl.spokes, ...pl.arms]) {
      const c = cylBetween(rod.from, rod.to, rod.r);
      if (!c) continue;
      if (rod.top && topPart) topPart = topPart.fuse(c);
      else platform = platform.fuse(c);
    }
    parts.set("platform", { key: "platform", name: d.platform.mount === "joint" ? "Platform" : `Platform (print with ${m.rings[N - 1].name})`, color: d.appearance.partColors.platform ?? "#d9d4c7", base: platform, fuse: [], cut: [], after: [], R: X[pl.body].R });
    if (topPart)
      parts.set("platform-top", { key: "platform-top", name: "Top cup", color: d.appearance.partColors.platform ?? "#d9d4c7", base: topPart, fuse: [], cut: [], after: [], R: X[pl.body].R });
    if (pl.pocket) {
      const cover = applyRotation(seg(pl.pocket.z0, pl.pocket.z0 + 1, pl.pocket.r + pl.pocket.wall)!, Rp);
      parts.set("ballast-cover", { key: "ballast-cover", name: "Ballast cover", color: d.appearance.partColors.platform ?? "#d9d4c7", base: cover, fuse: [], cut: [], after: [], R: X[pl.body].R });
    }
  }
  // stand (world frame, relative to the gyro center)
  log("Building stand");
  {
    const prims = m.stand.primitives.map((p) => standPrimitive(p, m.stand.armWidth));
    const base = prims.slice(1).reduce((a, s) => a.fuse(s), prims[0]);
    parts.set("stand", { key: "stand", name: `Stand (${m.stand.kind})`, color: d.appearance.partColors.stand ?? "#5b5f66", base, fuse: [], cut: [], after: [], R: ID });
  }

  // ---- hardware bodies, each in its owner's frame
  const hardware: { name: string; shape: Shape3D; owner: string; color: string }[] = [];
  const bushing = (dir: Vec3, s0: number, s1: number) => tubeSeg(dir, s0, s1, m.hw.ODb / 2, m.hw.boreB / 2);

  const partFor = (key: string) => parts.get(key)!;
  const pocketCut = (p: PartAcc, dir: Vec3, s0: number, s1: number, mouth: number) => {
    p.cut.push(cylSeg(dir, s0, mouth, pocketR));
    // ribs start just inside the floor: a rib end coplanar with the floor makes a fragile fuse
    const set = ribs(dir, s0 - 0.05, s1 - 0.4, boreR, tipR, ribCount);
    if (set.length) p.after.push(set);
  };

  const pivotFeatures = (pv: PivotHardware, parentKey: string, childKey: string, dirP: Vec3, cfg: string, parentHeld: boolean) => {
    const P = partFor(parentKey);
    const C = partFor(childKey);
    const dirC = pv.dirChild;
    // pads
    if (pv.parentPadH > 0) P.fuse.push(cylSeg(dirP, pv.parentPadFace, pv.parentInner + 0.6, pv.parentPadR));
    if (pv.childPadH > 0) C.fuse.push(cylSeg(dirC, pv.childOuter - 0.6, pv.childPadFace, pv.childPadR));
    if (pv.hub) P.fuse.push(cylSeg(dirP, pv.hub.from - 0.5, pv.hub.to, pv.hub.radius));
    if (childKey === "platform") C.fuse.push(cylSeg(dirC, pv.childInner, pv.childOuter, m.hw.bossR));
    if (pv.washer) P.cut.push(cylSeg(dirP, pv.parentPadFace - 0.05, pv.parentPadFace + m.hw.washerRecess, m.hw.washerOD / 2 + 0.15));
    // child side: pockets and pin holes
    for (const b of pv.bushings) if (b.owner === "child") pocketCut(C, dirC, b.from, b.to, pv.childPadFace + 0.3);
    if (pv.childPinHole) C.cut.push(cylSeg(dirC, pv.childPinHole.from, pv.childPadFace + 0.3, pressR));
    // parent side (a crescent holding the pivot gets its through hole from its own pivot below)
    if (!parentHeld) {
      const parentBush = pv.bushings.filter((b) => b.owner === "parent");
      const outer = Math.max(pv.parentOuter, pv.hub?.to ?? 0) + 0.3;
      if (parentBush.length) {
        for (const b of parentBush) pocketCut(P, dirP, b.from, b.to, b.to + 0.01);
        const last = Math.max(...parentBush.map((b) => b.to));
        P.cut.push(cylSeg(dirP, pv.parentPadFace - 0.3, parentBush[0].from + 0.01, pocketR));
        P.cut.push(cylSeg(dirP, last, outer, cfg === "double-bushing" ? slipR : pocketR));
      } else P.cut.push(cylSeg(dirP, pv.parentPadFace - 0.3, outer, slipR));
      if (pv.cap) P.cut.push(cylSeg(dirP, pv.cap.from, outer, capBoreR));
    }
    // hardware
    for (const b of pv.bushings) {
      const own = b.owner === "child" ? childKey : parentKey;
      const sh = bushing(b.owner === "child" ? dirC : dirP, b.from, b.to);
      if (sh) hardware.push({ name: `PURCHASED_Bushing_${m.hw.boreB}x${m.hw.ODb}x${m.hw.Lb}`, shape: sh, owner: own, color: "#b98a4b" });
    }
    if (pv.washer) {
      const sh = tubeSeg(dirP, pv.washer.from, pv.washer.to, m.hw.washerOD / 2, d.hardware.washer.id_ / 2);
      if (sh) hardware.push({ name: "PURCHASED_Washer", shape: sh, owner: parentKey, color: "#c9ced6" });
    }
    if (pv.cap) {
      const sh = cylSeg(dirP, pv.cap.from, pv.cap.to, (m.hw.capD + d.process.capInterference) / 2);
      if (sh) hardware.push({ name: "Cap", shape: sh, owner: parentKey, color: P.color });
    }
  };

  for (const jt of m.joints) {
    for (const pv of jt.pivots) {
      const parentKey = pv.parentBody ?? (jt.parent >= 0 ? `ring:${jt.parent}` : "stand");
      const childKey = jt.child < N ? `ring:${jt.child}` : "platform";
      const dirP: Vec3 = pv.parentBody ? [pv.sign, 0, 0] : pv.dirParent;
      pivotFeatures(pv, parentKey, childKey, dirP, jt.config, !!pv.parentBody);
      // pin (crescent axle pins are added with the crescent)
      if (pv.pin.length > 0 && !pv.parentBody) {
        const inChild = jt.config === "pin-in-child" || jt.config === "cantilever";
        const sh = cylSeg(inChild ? pv.dirChild : dirP, pv.pin.from, pv.pin.to, m.hw.d / 2);
        if (sh) hardware.push({ name: `PURCHASED_Pin_${m.hw.d}x${pv.pin.length}`, shape: sh, owner: inChild ? childKey : parentKey, color: "#c9ced6" });
      }
      if (pv.collar) {
        const sh = tubeSeg(pv.dirChild, pv.collar.from, pv.collar.to, pv.collar.od / 2, m.hw.d / 2);
        if (sh) hardware.push({ name: "PURCHASED_Collar", shape: sh, owner: childKey, color: "#d4b052" });
      }
    }
  }
  // moon crescents: pivot in the stand arm, axle pin glued through the back
  for (const c of crescents) {
    const pv = c.pivot;
    const L: Vec3 = [c.side, 0, 0];
    const C = partFor(c.id);
    const S = partFor("stand");
    if (pv.childPadH > 0) C.fuse.push(cylSeg(L, pv.childOuter - 0.6, pv.childPadFace, pv.childPadR));
    if (pv.childPinHole) C.cut.push(cylSeg(L, pv.childPinHole.from - 0.3, pv.childPinHole.to + 0.3, slipR));
    if (pv.parentPadH > 0) S.fuse.push(cylSeg(pv.dirParent, pv.parentPadFace, pv.parentInner + 0.6, pv.parentPadR));
    if (pv.hub) S.fuse.push(cylSeg(pv.dirParent, pv.hub.from - 0.5, pv.hub.to, pv.hub.radius));
    for (const b of pv.bushings) pocketCut(S, pv.dirParent, b.from, b.to, b.to + 0.01);
    S.cut.push(cylSeg(pv.dirParent, pv.parentPadFace - 0.3, pv.bushings[0]?.from ?? pv.parentOuter, pocketR));
    for (const b of pv.bushings) {
      const sh = bushing(pv.dirParent, b.from, b.to);
      if (sh) hardware.push({ name: `PURCHASED_Bushing_${m.hw.boreB}x${m.hw.ODb}x${m.hw.Lb}`, shape: sh, owner: "stand", color: "#b98a4b" });
    }
    const pin = cylSeg(L, pv.pin.from, pv.pin.to, m.hw.d / 2);
    if (pin) hardware.push({ name: `PURCHASED_Pin_${m.hw.d}x${pv.pin.length}`, shape: pin, owner: c.id, color: "#c9ced6" });
    if (pv.collar) {
      const sh = tubeSeg(L, pv.collar.from, pv.collar.to, pv.collar.od / 2, m.hw.d / 2);
      if (sh) hardware.push({ name: "PURCHASED_Collar", shape: sh, owner: c.id, color: "#d4b052" });
    }
  }

  // ---- booleans
  const out: CadPart[] = [];
  for (const p of parts.values()) {
    log(`Cutting pockets and holes: ${p.name}`);
    out.push({ key: p.key, name: p.name, color: p.color, shape: finishPart(p, warn), R: p.R, t: [0, 0, H], purchased: false, qty: 1 });
  }
  const ownerR = (key: string) => parts.get(key)?.R ?? ID;
  hardware.forEach((h, i) =>
    out.push({ key: `hw:${i}`, name: h.name, color: h.color, shape: h.shape, R: ownerR(h.owner), t: [0, 0, H], purchased: h.name.startsWith("PURCHASED_"), qty: 1 }),
  );
  // the ball, for reference
  const ball = makeSphere(pl.ballRadius).translate(p3(scale(pl.up, pl.ballCenter)));
  out.push({ key: "ball", name: `PURCHASED_Ball_${(2 * pl.ballRadius).toFixed(0)}mm`, color: d.appearance.partColors.ball ?? "#f4f1ea", shape: ball, R: X[pl.body].R, t: [0, 0, H], purchased: true, qty: 1 });
  return out;
}

/** Part placed in the assembly (world, base of the stand at z = 0). */
export const placed = (p: CadPart) => applyRotation(p.shape.clone(), p.R).translate(p3(p.t));

export function assemblySTEP(parts: CadPart[]): Blob {
  return exportSTEP(parts.map((p) => ({ shape: placed(p), name: p.name, color: p.color })), { unit: "MM", modelUnit: "MM" });
}

/** Printed parts in their own frames, ready to print or edit (platform turned upright). */
export function printableParts(m: ResolvedModel, parts: CadPart[]): { name: string; shape: Shape3D }[] {
  const seen = new Map<string, number>();
  const res: { name: string; shape: Shape3D }[] = [];
  for (const p of parts) {
    if (p.purchased) continue;
    if (p.name === "Cap") {
      // one cap file is enough: they are all the same
      if (seen.has("Cap")) continue;
      seen.set("Cap", 1);
    }
    let s = p.shape;
    if (p.key === "platform" || p.key === "platform-top" || p.key === "ballast-cover") s = applyRotation(s.clone(), transpose(fromCols(m.platform.e1, m.platform.e2, m.platform.up)));
    res.push({ name: p.name, shape: s });
  }
  return res;
}

export const safeName = (s: string) => s.replace(/[^A-Za-z0-9_.-]+/g, "_");
