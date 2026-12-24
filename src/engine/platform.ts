// Center platform: ball seat, ballast pocket, spokes / stem / own-joint arms.
import { MATERIALS } from "../model/defaults";
import type { BallastSpec, PlatformSpec, ProcessProfile } from "../model/schema";
import { combineMass, cylinderMass, fdmDensityFactor, sphereShellMass, transformMass } from "./mass";
import type { ArcResolved, CupShell, MassProps, PlatformResolved, ShellPiece } from "./types";
import type { Vec3 } from "./vec";
import { add, cross, DEG, dot, EX, EY, EZ, fromCols, len, norm, perpendicular, scale, sub, wrapPi } from "./vec";

export interface PlatformInput {
  spec: PlatformSpec;
  ballast: BallastSpec;
  process: ProcessProfile;
  ballastMass: number;
  /** "up" of the platform in its body frame */
  up: Vec3;
  body: number;
  /** innermost ring, to attach spokes; null for an own-joint platform */
  ring: {
    innerAtAxis: number;
    /** inner edge distance by angle for non-circular (crescent) rings */
    innerAt?: (a: number) => number | null;
    Rmid: number;
    arc: ArcResolved;
    avoidAngles: number[];
    bossR: number;
  } | null;
  /** own-joint platform: radial stations of the pivot boss along +/-X */
  arm: { outer: number; inner: number; bossR: number } | null;
}

const BALLAST_MAX = 60; // g

/** Cup wall thickness */
export const CUP_WALL = 1.6;

/**
 * Cup walls around the ball. A double cup repeats the cup upside down above the ball (its own part,
 * with its own plate and spokes), so the ball is captured between the two.
 */
export function cupShell(Rd: number, betaIn: number, top: boolean): CupShell {
  const t = CUP_WALL;
  // the two cups of a double cup must not meet at the equator
  const beta = top ? Math.min(betaIn, 80 * DEG) : betaIn;
  const pieces: ShellPiece[] = [{ name: "cup", part: "platform", phi: null, pts: [[Rd, 0], [Rd + t, 0], [Rd + t, beta], [Rd, beta]] }];
  if (top) pieces.push({ name: "top cup", part: "top", phi: null, pts: [[Rd, Math.PI - beta], [Rd + t, Math.PI - beta], [Rd + t, Math.PI], [Rd, Math.PI]] });
  return { Rd, t, beta, top, pieces };
}

/** A shell piece's profile as a counter-clockwise (rho, z) polygon, arcs split into short chords. */
export function shellPolygon(piece: ShellPiece, zb: number, stepDeg = 3): [number, number][] {
  const out: [number, number][] = [];
  const P = (r: number, th: number): [number, number] => [Math.max(0, r * Math.sin(th)), zb - r * Math.cos(th)];
  const n = piece.pts.length;
  for (let i = 0; i < n; i++) {
    const [r0, a0] = piece.pts[i];
    const [r1, a1] = piece.pts[(i + 1) % n];
    out.push(P(r0, a0));
    if (Math.abs(r0 - r1) < 1e-9) {
      const k = Math.ceil(Math.abs(a1 - a0) / (stepDeg * DEG));
      for (let j = 1; j < k; j++) out.push(P(r0, a0 + ((a1 - a0) * j) / k));
    }
  }
  let area = 0;
  for (let i = 0; i < out.length; i++) {
    const [x0, y0] = out[i];
    const [x1, y1] = out[(i + 1) % out.length];
    area += x0 * y1 - x1 * y0;
  }
  return area < 0 ? out.reverse() : out;
}

/** Volume (mm^3) and centroid (rho, z) of a revolved shell piece (Pappus). */
export function shellPieceVolume(piece: ShellPiece, zb: number) {
  const poly = shellPolygon(piece, zb, 1);
  let A = 0;
  let Sx = 0;
  let Sy = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    const c = x0 * y1 - x1 * y0;
    A += c;
    Sx += (x0 + x1) * c;
    Sy += (y0 + y1) * c;
  }
  A /= 2;
  const rho = Sx / (6 * A);
  const z = Sy / (6 * A);
  const span = piece.phi ? piece.phi[1] - piece.phi[0] : 2 * Math.PI;
  return { volume: A * rho * span, rho, z, poly };
}

export function hasMaterialAt(arc: ArcResolved, alpha: number, margin: number) {
  if (arc.full) return true;
  const gapHalf = ((360 - arc.coverage) / 2) * DEG;
  const d = Math.abs(wrapPi(alpha - arc.openingCenter));
  return d >= gapHalf + margin;
}

export function resolvePlatform(inp: PlatformInput): PlatformResolved {
  const { spec, process } = inp;
  const mat = MATERIALS[spec.material];
  const dens =
    mat.density * (process.infill.shell > 0 ? fdmDensityFactor(3, 8, process.infill.shell, process.infill.fraction) : 1);
  const u = norm(inp.up);
  const e1 = Math.abs(dot(u, EX)) < 0.9 ? norm(sub(EX, scale(u, dot(EX, u)))) : perpendicular(u);
  const e2 = cross(u, e1);
  const toBody = (x: number, y: number, z: number): Vec3 => add(add(scale(e1, x), scale(e2, y)), scale(u, z));

  const Rn = spec.ballDiameter / 2;
  const Rmax = spec.ballMaxDiameter / 2;
  const Rd = Rmax + spec.ballClearance / 2;
  const beta = spec.seatContactAngle * DEG;
  const a = Rn * Math.sin(beta);
  const zb = spec.placement === "ball-centered" ? 0 : Rn * Math.cos(beta);
  const zc = zb - Rn * Math.cos(beta);
  const doubleCup = spec.seat === "double-cup";
  // a double cup captures the ball: it stays put upside down
  const retentionAngle = doubleCup ? 180 : Math.asin(Math.min(1, a / Rmax)) / DEG;
  const shell = spec.seat === "cup" || doubleCup ? cupShell(Rd, beta, doubleCup) : null;

  let seat: PlatformResolved["seat"];
  let plate: PlatformResolved["plate"];
  const prongs: PlatformResolved["prongs"] = [];
  const pr = 1.3;
  if (spec.seat === "ring") {
    seat = { innerR: Math.max(1, a - 0.8), outerR: a + 2.5, z0: zc - 2.4, z1: zc + 0.6 };
    plate = { r: a + 2.5, z1: seat.z0, z0: seat.z0 - 2 };
  } else if (spec.seat === "cup" || spec.seat === "double-cup") {
    seat = { innerR: 0, outerR: a + 1.6, z0: zb - Rd - 1.6, z1: zc + 0.6 };
    plate = { r: Math.max(8, a * 0.6), z1: seat.z0 + 0.4, z0: seat.z0 - 1.6 };
  } else {
    seat = { innerR: 0, outerR: 6, z0: zb - Rd - 3, z1: zb - Rd - 0.6 };
    plate = { r: a + 2, z1: seat.z0, z0: seat.z0 - 2 };
    const n = spec.seat === "caged" ? 4 : 3;
    const tipAngle = spec.seat === "caged" ? 100 * DEG : beta;
    const rr = Rd + pr;
    for (let i = 0; i < n; i++) {
      const th = (i * 2 * Math.PI) / n + Math.PI / 6;
      const dir = (r: number, z: number) => toBody(r * Math.cos(th), r * Math.sin(th), z);
      const base = dir(plate.r - pr, plate.z1);
      const tip = dir(rr * Math.sin(tipAngle), zb - rr * Math.cos(tipAngle));
      if (spec.seat === "caged") {
        const mid = dir(rr, zb - rr * 0.35);
        prongs.push({ from: base, to: mid, r: pr }, { from: mid, to: tip, r: pr });
      } else prongs.push({ from: base, to: tip, r: pr });
    }
  }

  // ---- ballast pocket
  let pocket: PlatformResolved["pocket"] = null;
  let ballastMass = 0;
  let ballastZ = plate.z0;
  let volume = 0;
  let ballastNote = "Ballast disabled.";
  const autoMass = spec.ballast.mass === "auto";
  if (spec.ballast.enabled) {
    ballastMass = autoMass ? Math.min(BALLAST_MAX, Math.max(0, inp.ballastMass)) : (spec.ballast.mass as number);
    const kind = inp.ballast.kind;
    const density =
      kind === "dense-infill" ? mat.density * (1 - process.infill.fraction) : inp.ballast.density * inp.ballast.packing;
    const rp = Math.max(4, Math.min(plate.r - 1.2, 10));
    // the pocket stays compact under the seat: cap its depth and the ballast that fits
    const maxDepth = 12;
    const maxMass = (Math.PI * rp * rp * maxDepth * Math.max(density, 0.05)) / 1000;
    const capped = ballastMass > maxMass + 1e-9;
    if (capped) ballastMass = maxMass;
    volume = (ballastMass / Math.max(density, 0.05)) * 1000; // mm^3
    const h = Math.max(1, volume / (Math.PI * rp * rp));
    const wall = 1.2;
    // a set offset lowers the ballast; the pocket's wall still runs up to the plate it hangs from
    let fillTop = plate.z0;
    if (spec.ballast.offsetBelowCenter !== "auto") {
      const want = -(spec.ballast.offsetBelowCenter as number) + h / 2;
      fillTop = Math.min(plate.z0, want);
    }
    const z0 = fillTop - h - 1.0;
    pocket = { r: rp, z0, z1: plate.z0, fillTop, wall };
    ballastZ = fillTop - h / 2;
    ballastNote = capped
      ? `Ballast capped at ${ballastMass.toFixed(1)} g (what fits a ${maxDepth} mm pocket).`
      : autoMass
      ? `Auto ballast ${ballastMass.toFixed(1)} g sized for a ${spec.ballast.targetPeriod.toFixed(2)} s platform period.`
      : `Ballast ${ballastMass.toFixed(1)} g (fixed).`;
  }

  // ---- spokes / stem (and, for a double cup, the same again from the top plate)
  const spokes: PlatformResolved["spokes"] = [];
  const arms: PlatformResolved["arms"] = [];
  // mirror across the plane through the ball center, normal to up
  const zMirror = (z: number) => 2 * zb - z;
  const topSeat: PlatformResolved["topSeat"] = doubleCup ? { plate: { r: plate.r, z0: zMirror(plate.z1), z1: zMirror(plate.z0) } } : null;
  const seats: { uDir: Vec3; zS: number; top: boolean }[] = [{ uDir: u, zS: plate.z1 - 1, top: false }];
  if (topSeat) seats.push({ uDir: scale(u, -1), zS: zMirror(plate.z1 - 1), top: true });
  if (inp.ring && spec.mount !== "joint") {
    const ring = inp.ring;
    const Ri = ring.innerAtAxis + 0.6;
    const margin = (spec.spokeWidth / 2 + 1) / Math.max(ring.Rmid, 1);
    const avoid = (al: number) =>
      ring.avoidAngles.every((p) => Math.abs(wrapPi(al - p)) > (ring.bossR + 6) / Math.max(Ri, 1));
    const ringPlaneParallel = Math.abs(dot(u, EZ)) > 0.9;
    const wantStem = spec.mount === "stem";
    for (const seatAt of seats) {
      let candidates: number[];
      if (ringPlaneParallel) {
        const n = wantStem ? 1 : Math.max(2, Math.min(4, spec.spokeCount));
        candidates = Array.from({ length: n }, (_, i) => Math.PI / 2 + (i * 2 * Math.PI) / n);
        if (!ring.arc.full) {
          // put spokes on the arc: spread over the solid span
          const span = ring.arc.end - ring.arc.start;
          candidates = Array.from({ length: n }, (_, i) => ring.arc.start + (span * (i + 0.5)) / n);
        }
      } else {
        const down = Math.atan2(-dot(seatAt.uDir, EY), -dot(seatAt.uDir, EX));
        candidates = wantStem ? [down] : [down - 35 * DEG, down + 35 * DEG];
      }
      let ok = candidates.filter((al) => hasMaterialAt(ring.arc, al, margin));
      ok = ok.map((al) => (avoid(al) ? al : al + 25 * DEG));
      const stem = wantStem || ok.length < 2;
      if (stem && ok.length === 0) ok = [candidates[0]];
      const use = stem ? [ok[0]] : ok;
      const sr = stem ? Math.max(2.5, spec.spokeWidth / 2 + 1) : spec.spokeWidth / 2;
      for (const al of use) {
        const rIn = ring.innerAt ? (ring.innerAt(al) ?? ring.innerAtAxis) + 0.6 : Ri;
        const P: Vec3 = [rIn * Math.cos(al), rIn * Math.sin(al), 0];
        const horiz = sub(P, scale(u, dot(P, u)));
        const dir = len(horiz) > 1e-6 ? norm(horiz) : e1;
        const S = add(scale(dir, Math.max(plate.r - 1, 2)), scale(u, seatAt.zS));
        spokes.push({ from: S, to: P, r: sr, ...(seatAt.top ? { top: true } : {}) });
      }
    }
  }
  if (inp.arm) {
    for (const seatAt of seats)
      for (const s of [1, -1]) {
        const bossC: Vec3 = [s * (inp.arm.inner + inp.arm.outer) / 2, 0, 0];
        const horiz = sub(bossC, scale(u, dot(bossC, u)));
        const dir = len(horiz) > 1e-6 ? norm(horiz) : e1;
        const S = add(scale(dir, Math.max(plate.r - 1, 2)), scale(u, seatAt.zS));
        arms.push({ from: S, to: [s * inp.arm.inner, 0, 0], r: Math.max(2, spec.spokeWidth / 2 + 0.5), ...(seatAt.top ? { top: true } : {}) });
      }
  }

  // ---- envelope (the ball can be the largest size; spokes / arms belong to the parent ring's space)
  const pts: number[] = [
    Math.abs(zb) + Rd,
    Math.hypot(seat.outerR, seat.z0),
    Math.hypot(seat.outerR, seat.z1),
    Math.hypot(plate.r, plate.z0),
  ];
  if (pocket) pts.push(Math.hypot(pocket.r + pocket.wall, pocket.z0));
  if (topSeat) pts.push(Math.hypot(topSeat.plate.r, topSeat.plate.z0), Math.hypot(topSeat.plate.r, topSeat.plate.z1));
  for (const p of prongs) pts.push(len(p.to) + p.r, len(p.from) + p.r);
  for (const pc of shell?.pieces ?? []) for (const [x, z] of shellPolygon(pc, zb)) pts.push(Math.hypot(x, z));
  const envelope = Math.max(...pts);

  // ---- mass (platform frame -> body frame)
  const R = fromCols(e1, e2, u);
  const part = (m: number, r: number, h: number, zMid: number, ri = 0) =>
    transformMass(cylinderMass(m, r, h, ri), R, scale(u, zMid));
  const vol = (r: number, h: number, ri = 0) => (Math.PI * (r * r - ri * ri) * h) / 1000; // cm^3
  const items: MassProps[] = [];
  const seatH = seat.z1 - seat.z0;
  if (shell) {
    for (const pc of shell.pieces) {
      const { volume: v, rho, z } = shellPieceVolume(pc, zb);
      const mPiece = (v / 1000) * dens;
      if (!pc.phi) items.push(part(mPiece, Math.max(rho * 1.4, 1), 2 * CUP_WALL, z, rho * 0.8));
      else {
        const mid = (pc.phi[0] + pc.phi[1]) / 2;
        items.push({ m: mPiece, c: toBody(rho * Math.cos(mid), rho * Math.sin(mid), z), I: [0, 0, 0, 0, 0, 0, 0, 0, 0] });
      }
    }
  } else items.push(part(vol(seat.outerR, seatH, seat.innerR) * dens, seat.outerR, seatH, (seat.z0 + seat.z1) / 2, seat.innerR));
  items.push(part(vol(plate.r, plate.z1 - plate.z0) * dens, plate.r, plate.z1 - plate.z0, (plate.z0 + plate.z1) / 2));
  if (topSeat) {
    const tp = topSeat.plate;
    items.push(part(vol(tp.r, tp.z1 - tp.z0) * dens, tp.r, tp.z1 - tp.z0, (tp.z0 + tp.z1) / 2));
  }
  if (pocket) {
    const h = pocket.z1 - pocket.z0;
    items.push(part(vol(pocket.r + pocket.wall, h, pocket.r) * dens, pocket.r + pocket.wall, h, (pocket.z0 + pocket.z1) / 2, pocket.r));
    items.push(part(vol(pocket.r + pocket.wall, 1.0) * dens, pocket.r + pocket.wall, 1.0, pocket.z0 + 0.5));
    if (ballastMass > 0) items.push(part(ballastMass, pocket.r, Math.max(1, pocket.fillTop - pocket.z0 - 1), ballastZ));
  }
  const rod = (from: Vec3, to: Vec3, r: number) => {
    const L = len(sub(to, from));
    const m = (Math.PI * r * r * L * dens) / 1000;
    return { m, c: scale(add(from, to), 0.5), I: [0, 0, 0, 0, 0, 0, 0, 0, 0] } as MassProps;
  };
  for (const p of [...prongs, ...spokes, ...arms]) items.push(rod(p.from, p.to, p.r));
  const mass = combineMass(items);
  const ballMass = transformMass(sphereShellMass(spec.ballMass, Rn), R, scale(u, zb));

  return {
    ballRadius: Rn,
    ballDesignRadius: Rd,
    ballCenter: zb,
    contactRadius: a,
    contactHeight: zc,
    retentionAngle,
    up: u,
    e1,
    e2,
    body: inp.body,
    seat,
    cupShell: shell,
    topSeat,
    plate,
    pocket,
    prongs,
    spokes,
    arms,
    ballast: {
      mass: ballastMass,
      offsetBelowCenter: -ballastZ,
      volume,
      auto: autoMass,
      note: ballastNote,
    },
    envelope,
    mass,
    ballMass,
  };
}
