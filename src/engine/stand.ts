// Stand generation, matched to the anchor style and sized from ring 0's swept envelope.
import { MATERIALS } from "../model/defaults";
import type { AnchorSpec, AnchorStyle, ProcessProfile, StandKind, StandSpec } from "../model/schema";
import { boxMass, combineMass, cylinderMass, fdmDensityFactor, transformMass } from "./mass";
import type { MassProps, StandPrimitive, StandResolved } from "./types";
import type { Mat3, Vec3 } from "./vec";
import { cross, DEG, fromCols, I3, mulMV, norm, rotZ } from "./vec";

export const DEFAULT_STAND_FOR: Record<AnchorStyle, StandKind> = {
  "side-trunnion": "u-yoke",
  "center-vertical": "c-meridian",
  "bottom-spindle": "pedestal-post",
  "tilted-axis": "c-meridian",
  "side-cantilever": "l-arm",
  "fixed-outer": "legs",
  pendant: "hanger",
  "wall-mount": "wall-plate",
  "double-meridian": "full-meridian",
};

/** Stand kinds that make sense for each anchor style (first = default). */
export const STAND_OPTIONS: Record<AnchorStyle, StandKind[]> = {
  "side-trunnion": ["u-yoke", "fork-pedestal", "twin-l-arms"],
  "center-vertical": ["c-meridian", "full-meridian"],
  "bottom-spindle": ["pedestal-post"],
  "tilted-axis": ["c-meridian", "full-meridian"],
  "side-cantilever": ["l-arm"],
  "fixed-outer": ["legs"],
  pendant: ["hanger"],
  "wall-mount": ["wall-plate"],
  "double-meridian": ["full-meridian"],
};

export function standKindFor(anchor: AnchorSpec, stand: StandSpec): StandKind {
  if (stand.kind !== "auto" && STAND_OPTIONS[anchor.style].includes(stand.kind)) return stand.kind;
  return DEFAULT_STAND_FOR[anchor.style];
}

export const isMeridian = (k: StandKind) => k === "c-meridian" || k === "full-meridian";

export interface StandInput {
  anchor: AnchorSpec;
  spec: StandSpec;
  process: ProcessProfile;
  kind: StandKind;
  anchorFrame: Mat3;
  /** stand inner face distance along the anchor axis */
  innerAlongAxis: number;
  /** per-side overrides (asymmetric arms, e.g. two different crescents): [-X side, +X side] */
  innerBySide?: [number, number];
  armThicknessBySide?: [number, number];
  armThickness: number;
  armWidth: number;
  gap: number;
  /** ring 0 swept sphere */
  E0: number;
  /** envelope of ring 1 (for fixed-outer frames), else 0 */
  E1: number;
  ring0: { Rmid: number; zMin: number; t: number };
  cgHeightEstimate: number | null;
  sculptureMass: number;
  /** space needed outside the stand pivot for a collar (single-pivot anchors) */
  collarSpace: number;
  collarRadius: number;
}

export function resolveStand(inp: StandInput): StandResolved {
  const { kind, spec, anchor } = inp;
  const mat = MATERIALS[spec.material];
  const prims: StandPrimitive[] = [];
  const notes: string[] = [];
  const g = inp.gap;
  const Rsi = inp.innerAlongAxis;
  const ta = inp.armThickness;
  const wa = inp.armWidth;
  const az = anchor.axisAngle * DEG;
  const Raz = rotZ(az);
  // helper: place in the azimuth-rotated frame (x' = horizontal axis direction)
  const P = (x: number, y: number, z: number): Vec3 => mulMV(Raz, [x, y, z]);
  const box = (name: string, c: Vec3, s: Vec3, R: Mat3 = Raz) => prims.push({ kind: "box", name, center: c, size: s, R });
  const cyl = (name: string, c: Vec3, r: number, h: number, R: Mat3 = I3) =>
    prims.push({ kind: "cylinder", name, center: c, size: [r, h, 0], R });

  const baseH = spec.base.height;
  const inSide = (s: number) => (inp.innerBySide ? inp.innerBySide[s < 0 ? 0 : 1] : Rsi);
  const taSide = (s: number) => (inp.armThicknessBySide ? inp.armThicknessBySide[s < 0 ? 0 : 1] : ta);
  let centerHeight = 0;
  let span = 20;
  let hasBase = true;
  let pedestal = 0;
  const barT = 8;

  switch (kind) {
    case "u-yoke":
    case "fork-pedestal": {
      const zBar = -(inp.E0 + g);
      const armTop = wa / 2;
      const armH = armTop - zBar;
      for (const s of [1, -1]) box(`Yoke arm ${s > 0 ? "+" : "-"}`, P(s * (inSide(s) + taSide(s) / 2), 0, (armTop + zBar) / 2), [taSide(s), wa, armH]);
      const xl = -(inSide(-1) + taSide(-1));
      const xr = inSide(1) + taSide(1);
      box("Yoke bridge", P((xl + xr) / 2, 0, zBar - barT / 2), [xr - xl, wa, barT]);
      const neck =
        spec.pedestalHeight !== "auto"
          ? (spec.pedestalHeight as number)
          : kind === "fork-pedestal"
            ? Math.max(25, inp.E0 * 0.5)
            : 10;
      const neckTop = zBar - barT;
      cyl("Neck", [0, 0, neckTop - neck / 2], kind === "fork-pedestal" ? 7 : 9, neck);
      pedestal = neck;
      centerHeight = baseH + neck + barT + inp.E0 + g;
      span = Math.max(inSide(-1) + taSide(-1), inSide(1) + taSide(1));
      break;
    }
    case "twin-l-arms": {
      // two separate posts from a shared base, one at each end of the axis: open below the sculpture
      const zBottom = -(inp.E0 + g + 4);
      const top = wa / 2;
      for (const s of [1, -1])
        box(`Post ${s > 0 ? "+" : "-"}`, P(s * (inSide(s) + taSide(s) / 2), 0, (top + zBottom) / 2), [taSide(s), wa, top - zBottom]);
      centerHeight = baseH + inp.E0 + g + 4;
      span = Math.max(inSide(-1) + taSide(-1), inSide(1) + taSide(1));
      break;
    }
    case "c-meridian":
    case "full-meridian": {
      const a = mulMV(inp.anchorFrame, [1, 0, 0]);
      // meridian plane: spanned by x' and world z (contains the axis)
      const xp = mulMV(Raz, [1, 0, 0]);
      const zp: Vec3 = [0, 0, 1];
      const thTop = Math.atan2(a[2], a[0] * xp[0] + a[1] * xp[1]);
      const arcDeg = kind === "full-meridian" ? 360 : Math.min(330, Math.max(180, spec.meridianArc));
      const e = ((arcDeg - 180) / 2) * DEG;
      const start = kind === "full-meridian" ? 0 : thTop - e;
      const X = norm([Math.cos(start) * xp[0] + Math.sin(start) * zp[0], Math.cos(start) * xp[1], Math.sin(start)]);
      const Y = norm([-Math.sin(start) * xp[0] + Math.cos(start) * zp[0], -Math.sin(start) * xp[1], Math.cos(start)]);
      const R = fromCols(X, Y, cross(X, Y));
      prims.push({
        kind: "torus-arc",
        name: kind === "full-meridian" ? "Meridian ring" : "Meridian arc",
        center: [0, 0, 0],
        size: [Rsi + ta / 2, ta, arcDeg * DEG],
        R,
      });
      // armWidth is the meridian's width perpendicular to its plane
      prims[prims.length - 1].size = [Rsi + ta / 2, ta, arcDeg * DEG];
      const neck = spec.pedestalHeight !== "auto" ? (spec.pedestalHeight as number) : 15;
      const bottom = -(Rsi + ta);
      cyl("Neck", [0, 0, bottom - neck / 2 + 1], 7, neck + 2);
      pedestal = neck;
      centerHeight = baseH + neck + Rsi + ta;
      span = (Rsi + ta) * 0.7;
      break;
    }
    case "pedestal-post": {
      const postTop = -Rsi - ta; // bushing housing occupies [Rsi, Rsi + ta] below the center
      const auto = Math.max(20, inp.E0 + g - Rsi - ta + 8);
      const postH = spec.pedestalHeight !== "auto" ? (spec.pedestalHeight as number) : auto;
      cyl("Bushing housing", [0, 0, -Rsi - ta / 2], wa / 2, ta);
      cyl("Post", [0, 0, postTop - postH / 2], Math.max(5, wa / 2 - 1), postH);
      pedestal = postH;
      centerHeight = baseH + postH + Rsi + ta;
      span = wa;
      break;
    }
    case "l-arm": {
      const zBottom = -(inp.E0 + g + 4);
      const top = wa / 2;
      box("Arm column", P(-(Rsi + ta / 2), 0, (top + zBottom) / 2), [ta, wa, top - zBottom]);
      centerHeight = baseH + inp.E0 + g + 4;
      span = Rsi + ta;
      notes.push("Base is centered under the sculpture; the column sits at its edge.");
      break;
    }
    case "hanger": {
      const top = Rsi + ta;
      cyl("Hanger block", P(0, 0, Rsi + ta / 2), wa / 2, ta);
      // a bridge over the collar so the pin can be reached, then the eye
      const cs = Math.max(inp.collarSpace, 0) + 1.5;
      const px = inp.collarRadius + 2.5;
      for (const s of [1, -1]) box(`Hanger bridge post ${s > 0 ? "+" : "-"}`, P(s * px, 0, top + cs / 2), [3, wa * 0.8, cs]);
      box("Hanger bridge", P(0, 0, top + cs + 1.5), [2 * px + 3, wa * 0.8, 3]);
      prims.push({
        kind: "torus-arc",
        name: "Hanging eye",
        center: [0, 0, top + cs + 3 + 7.5],
        size: [6, 3, 2 * Math.PI],
        R: fromCols(mulMV(Raz, [1, 0, 0]), [0, 0, 1], mulMV(Raz, [0, -1, 0])),
      });
      hasBase = false;
      centerHeight = inp.E0 + 60;
      notes.push("Pendant: hang from a ceiling hook or arm. No base, tip-over not applicable.");
      break;
    }
    case "wall-plate": {
      const back = inp.E0 + g + 6;
      for (const s of [1, -1]) box(`Wall arm ${s > 0 ? "+" : "-"}`, P(s * (Rsi + ta / 2), -back / 2, 0), [ta, back + wa / 2, wa]);
      box("Wall plate", P(0, -back - 3, 0), [2 * (Rsi + ta) + 20, 6, wa * 2 + 30]);
      hasBase = false;
      centerHeight = inp.E0 + 80;
      notes.push("Wall plate: two keyhole slots for M4 screws. Tip-over not applicable.");
      break;
    }
    case "legs": {
      const F = inp.anchorFrame;
      const below = -(Math.max(inp.E1, 0) + g);
      const z0 = Math.min(below, -inp.ring0.t);
      for (const al of [90, 210, 330]) {
        const p = mulMV(F, [inp.ring0.Rmid * Math.cos(al * DEG), inp.ring0.Rmid * Math.sin(al * DEG), inp.ring0.zMin]);
        const h = p[2] - z0;
        cyl(`Leg ${al}`, [p[0], p[1], (p[2] + z0) / 2], 3, Math.max(h, 1));
      }
      centerHeight = baseH - z0;
      span = inp.ring0.Rmid + 4;
      break;
    }
  }
  if (spec.rotatingBase) notes.push("Rotating base adds a lazy-susan joint (pin + bushing + thrust washer) under the stand.");

  // ---- base
  let base: StandResolved["base"] = null;
  let footprintRadius = 0;
  const shapeFactor = spec.base.shape === "round" ? 1 : spec.base.shape === "square" ? 1 : Math.cos(30 * DEG);
  if (hasBase) {
    const cgH = inp.cgHeightEstimate ?? centerHeight;
    const forTip = (cgH * Math.tan(25 * DEG)) / shapeFactor;
    const radius = spec.base.diameter !== "auto" ? (spec.base.diameter as number) / 2 : Math.max(span + 8, forTip, 30);
    base = { shape: spec.base.shape, radius, height: baseH };
    footprintRadius = radius * shapeFactor;
    const zTop = -centerHeight + baseH;
    if (spec.base.shape === "round") cyl("Base", [0, 0, zTop - baseH / 2], radius, baseH);
    else if (spec.base.shape === "square") box("Base", [0, 0, zTop - baseH / 2], [2 * radius, 2 * radius, baseH], Raz);
    else prims.push({ kind: "cylinder", name: "Base (hex)", center: [0, 0, zTop - baseH / 2], size: [radius, baseH, 6], R: Raz });
  }

  // ---- mass
  const items: MassProps[] = [];
  const thick = Math.min(ta, wa);
  const dens =
    mat.density *
    (inp.process.infill.shell > 0 ? fdmDensityFactor(thick, thick * 2, inp.process.infill.shell, inp.process.infill.fraction) : 1);
  const baseDens =
    mat.density * (inp.process.infill.shell > 0 ? fdmDensityFactor(baseH, 60, inp.process.infill.shell, inp.process.infill.fraction) : 1);
  let maxDim = 0;
  for (const p of prims) {
    let vol = 0;
    let mp: MassProps;
    const isBase = p.name.startsWith("Base");
    const d = isBase ? baseDens : dens;
    if (p.kind === "box") {
      vol = p.size[0] * p.size[1] * p.size[2];
      mp = boxMass((vol * d) / 1000, p.size[0], p.size[1], p.size[2]);
      maxDim = Math.max(maxDim, ...p.size);
    } else if (p.kind === "cylinder") {
      const sides = p.size[2];
      vol = sides === 6 ? ((3 * Math.sqrt(3)) / 2) * p.size[0] ** 2 * p.size[1] : Math.PI * p.size[0] ** 2 * p.size[1];
      mp = cylinderMass((vol * d) / 1000, p.size[0], p.size[1]);
      maxDim = Math.max(maxDim, 2 * p.size[0], p.size[1]);
    } else if (p.kind === "torus-arc") {
      const [Rm, tube, ang] = p.size;
      vol = ang * Rm * tube * (p.name.includes("eye") ? tube : wa);
      // centroid of an arc of radius Rm spanning [0, ang] in local XY
      const cx = ang >= 2 * Math.PI - 1e-6 ? 0 : (Rm * Math.sin(ang)) / ang;
      const cy = ang >= 2 * Math.PI - 1e-6 ? 0 : (Rm * (1 - Math.cos(ang))) / ang;
      const m = (vol * d) / 1000;
      mp = { m, c: mulMV(p.R, [cx, cy, 0]), I: [(m * Rm * Rm) / 2, 0, 0, 0, (m * Rm * Rm) / 2, 0, 0, 0, m * Rm * Rm] };
      mp = { ...mp, c: [mp.c[0] + p.center[0], mp.c[1] + p.center[1], mp.c[2] + p.center[2]] };
      items.push(mp);
      maxDim = Math.max(maxDim, 2 * (Rm + tube / 2));
      continue;
    } else continue;
    items.push(transformMass(mp, p.kind === "box" ? p.R : I3, p.center));
  }
  const mass = combineMass(items);
  const bv = inp.process.buildVolume;
  const buildMax = Math.max(bv.x, bv.y);
  const buildFits = maxDim <= Math.min(buildMax, Math.hypot(bv.x, bv.y) * 0.95) && (base ? 2 * base.radius <= Math.min(bv.x, bv.y) : true);
  if (!buildFits) notes.push("Stand exceeds the build volume: it will be auto-split with 3 mm dowel alignment holes and a glue gap.");

  return {
    kind,
    innerAlongAxis: Rsi,
    armThickness: ta,
    armWidth: wa,
    gap: g,
    centerHeight,
    pedestalHeight: pedestal,
    base,
    primitives: prims,
    mass,
    footprintRadius,
    buildFits,
    maxDimension: Math.max(maxDim, base ? 2 * base.radius : 0),
    notes,
  };
}
