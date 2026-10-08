// Resolver: user intent (GyroDesign) -> every dependent dimension (ResolvedModel), with provenance.
// Pure and synchronous; runs on every edit.
import { BUSHING_ALLOW_PRESSURE, HARDWARE_DENSITY, MATERIALS } from "../model/defaults";
import type { GyroDesign, JointSpec, RingSpec } from "../model/schema";
import { resolveFits, snapPinLength, stack, thalf } from "./fits";
import { anchorFrame, anchorPivotSigns, bodyTransforms, childFrame, jointAxis } from "./kinematics";
import {
  clipPolyZ,
  combineMass,
  extrudedMass,
  fdmDensityFactor,
  inertiaAbout,
  pointMass,
  revolvedMass,
  subtractMass,
  transformMass,
} from "./mass";
import { crescentGeom, type CrescentGeom } from "./crescent";
import { hasMaterialAt, resolvePlatform } from "./platform";
import type { P2, ProfileGeom } from "./profiles";
import { analyzeProfile, effectiveAxialWidth, solveOuterRadius } from "./profiles";
import { isMeridian, resolveStand, standKindFor } from "./stand";
import type {
  ArcResolved,
  BomLine,
  JointConfig,
  MassProps,
  PinChoice,
  PivotHardware,
  PlatformResolved,
  ResolvedJoint,
  ResolvedModel,
  ResolvedRing,
  StackContributor,
  Subassembly,
  WindowCut,
} from "./types";
import type { Mat3, Vec3 } from "./vec";
import { col, cross, DEG, dot, EZ, fromCols, len, mulMM, mulMV, norm, rotX, round, scale, sub, transpose, wrapPi } from "./vec";

export const G_ACC = 9810; // mm/s^2
const BALLAST_GUESS = 6;

const fmt = (x: number, d = 2) => round(x, d).toFixed(d);

// ---------------------------------------------------------------- helpers

/** Distances along a ray at elevation `tau` (radians) in the (r, z) half-plane where it is inside the polygon. */
export function rayExtent(poly: P2[], tau: number): [number, number] | null {
  const dx = Math.cos(tau);
  const dz = Math.sin(tau);
  const hits: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ex = b[0] - a[0];
    const ez = b[1] - a[1];
    const den = dx * ez - dz * ex;
    if (Math.abs(den) < 1e-12) continue;
    const s = (a[0] * ez - a[1] * ex) / den;
    const u = (a[0] * dz - a[1] * dx) / den;
    if (u >= -1e-9 && u <= 1 + 1e-9 && s > 0) hits.push(s);
  }
  if (hits.length < 2) return null;
  return [Math.min(...hits), Math.max(...hits)];
}

function resolveArc(r: RingSpec): ArcResolved {
  const c = Math.min(360, Math.max(10, r.arc.coverage));
  const oc = r.arc.openingCenter * DEG;
  if (c >= 360) return { full: true, coverage: 360, start: 0, end: 2 * Math.PI, openingCenter: oc, endStyle: r.arc.endStyle };
  const gapHalf = ((360 - c) / 2) * DEG;
  const start = oc + gapHalf;
  return { full: false, coverage: c, start, end: start + c * DEG, openingCenter: oc, endStyle: r.arc.endStyle };
}

function configFor(spec: JointSpec, pivotCount: number, isAnchor: boolean, stacked: boolean, frame: boolean): JointConfig {
  if (frame) return "frame";
  if (pivotCount === 0) return "none";
  if (pivotCount === 1) return "cantilever";
  if (isAnchor && stacked) return "pin-in-child";
  if (spec.bushingSide === "both") return "double-bushing";
  if (spec.bushingSide === "parent") return "pin-in-child";
  if (spec.pinRetention === "glue" || spec.pinRetention === "press") return "glued-pin";
  return "captured";
}

export const CONFIG_LABEL: Record<JointConfig, string> = {
  captured: "Captured pin",
  "glued-pin": "Glued pin",
  "double-bushing": "Double bushing",
  "pin-in-child": "Pin in child",
  cantilever: "Cantilever (1-pin)",
  frame: "Fixed frame",
  none: "No pivot possible",
};

interface Consts {
  Lb: number;
  ODb: number;
  boreB: number;
  d: number;
  bossR: number;
  capD: number;
  capMin: number;
  capGap: number;
  tipGap: number;
  collarT: number;
  collarOD: number;
  washerT: number;
  washerOD: number;
  washerRecess: number;
  engageMin: number;
  floorMin: number;
}

interface SideGeom {
  inner: number;
  outer: number;
  /** radius of curvature of the parent's inner face at the pad (0 = flat) */
  sagR: number;
}

interface JointHW {
  stations: Omit<PivotHardware, "sign" | "dirParent" | "dirChild">;
  axialGap: number;
  faceGap: number;
  padsFit: boolean;
  pin: PinChoice;
  protrusion: number;
  floatStack: StackContributor[];
  floatNominal: number;
  bushingsPerPivot: number;
  washersPerPivot: number;
  notes: string[];
}

/** Axial stations and pin length for one pivot (both pivots of a joint are mirror images). */
function solveJointHardware(
  cfg: JointConfig,
  spec: JointSpec,
  parent: SideGeom,
  child: SideGeom,
  k: Consts,
  pinLengths: number[],
  stackedParent: number,
  surfaceTol: number,
  scaleTol: number,
  washerHalf: number,
  withCollar = true,
): JointHW {
  const notes: string[] = [];
  const float = spec.axialFloat;
  const axialGap = parent.inner - child.outer;
  const useWasher = spec.thrust === "washer";
  const washerEff = useWasher ? Math.max(0, k.washerT - k.washerRecess) : 0;
  const parentPadR = useWasher ? Math.max(k.bossR, k.washerOD / 2 + 0.5) : k.bossR;
  const childPadR = k.bossR;
  let hp = 0;
  let hc = 0;
  let padsFit = true;
  if (spec.thrust !== "none" && cfg !== "frame" && cfg !== "none") {
    const sag = parent.sagR > 0 ? parent.sagR - Math.sqrt(Math.max(0, parent.sagR ** 2 - parentPadR ** 2)) : 0;
    const hpMin = sag + 0.2;
    const hcMin = 0.2;
    const avail = axialGap - washerEff - float / 2;
    if (avail >= hpMin + hcMin) {
      const extra = avail - hpMin - hcMin;
      hp = hpMin + extra / 2;
      hc = hcMin + extra / 2;
    } else {
      padsFit = false;
      hp = hpMin;
      hc = hcMin;
      notes.push(
        `Gap at the pivot (${fmt(axialGap)} mm) is too small for thrust pads (${fmt(hpMin + hcMin)}) + washer (${fmt(washerEff)}) + half the float (${fmt(float / 2)}).`,
      );
    }
  }
  const faceGap = axialGap - hp - hc - washerEff;
  const spf = parent.inner - hp;
  const scf = child.outer + hc;
  const Lb = k.Lb;
  const bushings: PivotHardware["bushings"] = [];
  let pin = { from: 0, to: 0, length: 0 };
  let cap: PivotHardware["cap"] = null;
  let collar: PivotHardware["collar"] = null;
  let hub: PivotHardware["hub"] = null;
  let floorThickness: number | null = null;
  let childPinHole: PivotHardware["childPinHole"] = null;
  let protrusion = 0;
  let pinChoice: PinChoice = { stockLength: null, requiredMin: 0, requiredMax: 0, ideal: 0, ok: true, note: "No pin." };
  let bushingsPerPivot = 0;
  const lengths = [...pinLengths].sort((a, b) => a - b);

  const childPocket = () => {
    bushings.push({ owner: "child", from: scf - Lb, to: scf });
    floorThickness = scf - Lb - child.inner;
    bushingsPerPivot += 1;
    return scf - Lb + k.tipGap;
  };
  const choose = (tip: number, endMin: number, endMax: number, what: string) => {
    const lo = endMin - tip;
    const hi = endMax - tip;
    const L = snapPinLength(lengths, lo, hi, "max");
    pinChoice = {
      stockLength: L,
      requiredMin: lo,
      requiredMax: hi,
      ideal: hi,
      ok: L !== null,
      note:
        L !== null
          ? `${what}: needs ${fmt(Math.max(lo, 0), 1)}–${fmt(hi, 1)} mm, stocked ${L} mm chosen.`
          : `${what}: needs ${fmt(Math.max(lo, 0), 1)}–${fmt(hi, 1)} mm; no stocked length fits.`,
    };
    return L;
  };

  switch (cfg) {
    case "captured":
    case "glued-pin":
    case "double-bushing": {
      const tip = childPocket();
      let endMin: number;
      let endMax: number;
      if (cfg === "captured") {
        endMin = spf + k.engageMin;
        endMax = parent.outer - k.capMin - k.capGap;
      } else if (cfg === "glued-pin") {
        endMin = Math.max(parent.outer - 1.0, spf + 1.5 * k.d);
        endMax = parent.outer;
      } else {
        bushings.push({ owner: "parent", from: spf, to: spf + Lb });
        bushingsPerPivot += 1;
        endMin = spf + Lb;
        endMax = parent.outer - k.capMin - k.capGap;
        if (parent.outer - spf < Lb + k.capMin + k.capGap)
          notes.push("Parent wall too thin for a through bushing plus cap.");
      }
      const L = choose(tip, endMin, endMax, CONFIG_LABEL[cfg]);
      const end = tip + (L ?? Math.max(endMax - tip, 1));
      pin = { from: tip, to: end, length: L ?? 0 };
      if (cfg !== "glued-pin") cap = { from: end + k.capGap, to: parent.outer, diameter: k.capD };
      break;
    }
    case "pin-in-child": {
      for (let i = 0; i < stackedParent; i++) bushings.push({ owner: "parent", from: spf + i * Lb, to: spf + (i + 1) * Lb });
      bushingsPerPivot += stackedParent;
      const need = stackedParent * Lb;
      const hubOuter = Math.max(parent.outer, spf + need);
      if (hubOuter > parent.outer + 1e-6) hub = { from: parent.outer, to: hubOuter, radius: k.bossR };
      const LeMin = 1.5 * k.d;
      const LeMax = scf - child.inner - k.floorMin;
      const endMin = hubOuter - 0.3;
      const endMax = hubOuter + 1.0;
      const endPref = hubOuter;
      const lo = endMin - scf + LeMin;
      const hi = endMax - scf + LeMax;
      const ideal = endPref - scf + (LeMin + LeMax) / 2;
      const L = LeMax >= LeMin ? snapPinLength(lengths, lo, hi, "closest", ideal) : null;
      pinChoice = {
        stockLength: L,
        requiredMin: lo,
        requiredMax: hi,
        ideal,
        ok: L !== null,
        note:
          L !== null
            ? `Pin pressed ${fmt(LeMin, 1)}–${fmt(LeMax, 1)} mm into the child, end flush to +1 mm outside: stocked ${L} mm.`
            : LeMax < LeMin
              ? `Child wall too thin for a ${fmt(LeMin, 1)} mm blind pin hole.`
              : `Needs ${fmt(lo, 1)}–${fmt(hi, 1)} mm; no stocked length fits.`,
      };
      const Lp = L ?? ideal;
      const end = Math.min(Math.max(endPref, Math.max(endMin, scf - LeMax + Lp)), Math.min(endMax, scf - LeMin + Lp));
      const tip = end - Lp;
      pin = { from: tip, to: end, length: L ?? 0 };
      childPinHole = { from: tip, to: scf };
      protrusion = Math.max(0, end - parent.outer, hubOuter - parent.outer);
      break;
    }
    case "cantilever": {
      const nb = Math.max(2, stackedParent);
      for (let i = 0; i < nb; i++) bushings.push({ owner: "parent", from: spf + i * Lb, to: spf + (i + 1) * Lb });
      bushingsPerPivot += nb;
      const hubOuter = Math.max(parent.outer, spf + nb * Lb);
      if (hubOuter > parent.outer + 1e-6) hub = { from: parent.outer, to: hubOuter, radius: k.bossR };
      const cFrom = hubOuter + float / 2;
      const LeMin = Math.max(1.5 * k.d, 4.5);
      const LeMax = scf - child.inner - k.floorMin;
      // with a collar the pin ends inside it; without one (gravity-retained spindle) it ends inside the stack
      const endMin = withCollar ? cFrom + 1.0 : spf + nb * Lb * 0.6;
      const endMax = withCollar ? cFrom + k.collarT : Math.min(hubOuter, spf + nb * Lb) - 0.5;
      if (withCollar) collar = { from: cFrom, to: cFrom + k.collarT, od: k.collarOD };
      const lo = endMin - scf + LeMin;
      const hi = endMax - scf + LeMax;
      const ideal = endMax - 0.3 - scf + (LeMin + LeMax) / 2;
      const L = LeMax >= LeMin ? snapPinLength(lengths, lo, hi, "closest", ideal) : null;
      pinChoice = {
        stockLength: L,
        requiredMin: lo,
        requiredMax: hi,
        ideal,
        ok: L !== null,
        note:
          L !== null
            ? `Cantilever: pin fixed ${fmt(LeMin, 1)}+ mm in the child, ${nb} stacked bushings${withCollar ? ", collar outside" : ", gravity-retained"}: stocked ${L} mm.`
            : LeMax < LeMin
              ? `Child wall too thin for a ${fmt(LeMin, 1)} mm blind pin hole.`
              : `Needs ${fmt(lo, 1)}–${fmt(hi, 1)} mm; no stocked length fits.`,
      };
      const Lp = L ?? ideal;
      const end = Math.min(Math.max(endMax - 0.3, endMin, scf - LeMax + Lp), Math.min(endMax, scf - LeMin + Lp));
      const tip = end - Lp;
      pin = { from: tip, to: end, length: L ?? 0 };
      childPinHole = { from: tip, to: scf };
      protrusion = collar ? collar.to - parent.outer : Math.max(0, hubOuter - parent.outer);
      if (!withCollar) notes.push("Gravity holds the child down on the thrust face; no collar.");
      break;
    }
    case "frame":
    case "none":
      break;
  }

  const washer = useWasher && cfg !== "frame" && cfg !== "none" ? { from: scf, to: scf + k.washerT } : null;
  // ---- axial float stack (total end play)
  const floatStack: StackContributor[] = [];
  let floatNominal = 0;
  if (cfg === "cantilever") {
    floatNominal = faceGap + float / 2;
    floatStack.push(
      { name: "Parent pad face", halfRange: surfaceTol },
      { name: "Child pad face", halfRange: surfaceTol },
      { name: "Hub outer face", halfRange: surfaceTol },
      { name: "Collar placement (set with a shim)", halfRange: 0.05 },
    );
    if (useWasher) floatStack.push({ name: "Washer thickness", halfRange: washerHalf });
  } else if (cfg !== "frame" && cfg !== "none") {
    floatNominal = 2 * faceGap;
    floatStack.push(
      { name: "Parent pad faces (2)", halfRange: 2 * surfaceTol },
      { name: "Child pad faces (2)", halfRange: 2 * surfaceTol },
      // pads scale with their ring, so a correlated scale error only acts on the face gap itself
      { name: "Printer scale on the face gaps", halfRange: scaleTol * 2 * Math.max(faceGap, 0) },
    );
    if (useWasher) floatStack.push({ name: "Washer thickness (2)", halfRange: 2 * washerHalf });
  }

  return {
    stations: {
      parentInner: parent.inner,
      parentOuter: parent.outer,
      childInner: child.inner,
      childOuter: child.outer,
      parentPadH: hp,
      childPadH: hc,
      parentPadFace: spf,
      childPadFace: scf,
      parentPadR,
      childPadR,
      washer,
      bushings,
      pin,
      floorThickness,
      cap,
      collar,
      hub,
      parentProtrusion: protrusion,
      childPinHole,
    },
    axialGap,
    faceGap,
    padsFit,
    pin: pinChoice,
    protrusion,
    floatStack,
    floatNominal,
    bushingsPerPivot,
    washersPerPivot: washer ? 1 : 0,
    notes,
  };
}

// ---------------------------------------------------------------- main

interface IterState {
  rMid: number[];
  Ro: number[];
  /** gravity rest pose (radians); the platform is made level here */
  restAng: number[];
  protrusion: number[];
  ballast: number;
  cgHeight: number | null;
}

export function resolve(design: GyroDesign): ResolvedModel {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const N = Math.max(1, design.rings.length);
  let st: IterState = {
    rMid: Array.from({ length: N }, (_, i) => 60 - i * 8),
    Ro: Array.from({ length: N }, (_, i) => 64 - i * 8),
    restAng: initialAngles(design),
    protrusion: Array(N).fill(0),
    ballast: BALLAST_GUESS,
    cgHeight: null,
  };
  let model: ResolvedModel | null = null;
  for (let it = 0; it < 6; it++) {
    const res = resolveOnce(design, st);
    model = res.model;
    const conv =
      res.next.rMid.every((r, i) => Math.abs(r - st.rMid[i]) < 0.01) &&
      Math.abs(res.next.ballast - st.ballast) < 0.02 &&
      res.next.protrusion.every((p, i) => Math.abs(p - st.protrusion[i]) < 0.01) &&
      res.next.restAng.every((a, i) => Math.abs(a - (st.restAng[i] ?? 0)) < 0.002);
    st = res.next;
    if (conv && it > 0) break;
  }
  const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
  model!.resolveMs = t1 - t0;
  return model!;
}

/** Design initial joint angles (radians), joint 0 = anchor, last = jointed platform. */
function initialAngles(design: GyroDesign): number[] {
  const out = [design.anchor.joint.initialAngle];
  for (let i = 1; i < design.rings.length; i++) out.push(design.rings[i].joint.initialAngle);
  if (design.platform.mount === "joint") out.push(design.platform.joint.initialAngle);
  return out.map((a) => a * DEG);
}

function resolveOnce(design: GyroDesign, st: IterState): { model: ResolvedModel; next: IterState } {
  const proc = design.process;
  const hwSpec = design.hardware;
  const prov: Record<string, string> = {};
  const warnings: string[] = [];
  const specs = design.rings.length > 0 ? design.rings : [];
  const N = specs.length;
  const platformJoint = design.platform.mount === "joint";
  const J = N + (platformJoint ? 1 : 0);
  const L = proc.overhangLimit;

  const k: Consts = {
    Lb: hwSpec.bushing.length.nominal,
    ODb: hwSpec.bushing.od.nominal,
    boreB: hwSpec.bushing.bore.nominal,
    d: hwSpec.pin.diameter.nominal,
    bossR: hwSpec.bushing.od.nominal / 2 + proc.minWall,
    capD: hwSpec.bushing.od.nominal,
    capMin: 1.0,
    capGap: 0.1,
    tipGap: 0.2,
    collarT: 2.0,
    collarOD: hwSpec.pin.diameter.nominal + 4,
    washerT: hwSpec.washer.thickness.nominal,
    washerOD: hwSpec.washer.od,
    washerRecess: Math.min(0.25, hwSpec.washer.thickness.nominal / 2),
    engageMin: Math.max(hwSpec.pin.diameter.nominal, 3),
    floorMin: proc.floorMin,
  };
  prov["hw.bossR"] = `Boss radius = bushing OD/2 ${fmt(k.ODb / 2)} + process min wall ${fmt(proc.minWall)} = ${fmt(k.bossR)} mm`;

  const fit = resolveFits(hwSpec, proc);

  // ---- joints: specs, axes, frames
  const jointSpecs: JointSpec[] = [];
  for (let j = 0; j < J; j++) {
    if (j === 0) jointSpecs.push(design.anchor.joint);
    else if (j < N) jointSpecs.push(specs[j].joint);
    else jointSpecs.push(design.platform.joint);
  }
  const A0 = anchorFrame(design.anchor);
  const axes: Vec3[] = [];
  const frames: Mat3[] = [];
  for (let j = 0; j < J; j++) {
    if (j === 0) {
      axes.push(col(A0, 0));
      frames.push(A0);
    } else {
      const a = jointAxis(jointSpecs[j].axisAngleInParent, jointSpecs[j].axisTiltOutOfPlane ?? 0);
      axes.push(a);
      frames.push(childFrame(a));
    }
  }
  const arcs = specs.map(resolveArc);
  const isCres = specs.map((r) => r.shape === "crescent");
  const cresT = (i: number, R: number, minT: number) =>
    specs[i].radialThickness !== "auto" ? (specs[i].radialThickness as number) : Math.max(minT, specs[i].crescent.thicknessRatio * R);
  const cresGeom = (i: number, R: number, t: number, back: number) => {
    const c = specs[i].crescent;
    return crescentGeom(R, t, c.coverage, back, c.tipWidth, c.offset ?? 0);
  };
  const cresArc = (g: CrescentGeom): ArcResolved => ({
    full: false,
    coverage: (2 * g.psiTip) / DEG,
    start: g.back - g.psiTip,
    end: g.back + g.psiTip,
    openingCenter: g.back + Math.PI,
    endStyle: "round",
  });
  // wall a pivot needs on a crescent: a bushing pocket (own pivot) or a pin hole + cap (child's pivot)
  const ownWall = k.Lb + k.floorMin;
  const ownWall1 = Math.max(1.5 * k.d, 4.5) + k.floorMin;
  const childWall = k.engageMin + k.capMin + k.capGap;

  /** Which pivots each joint keeps for given crescent back angles (radians). */
  const evalPivots = (backAngles: number[]) => {
    const geoms = specs.map((_, i) => (isCres[i] ? cresGeom(i, st.Ro[i], cresT(i, st.Ro[i], 0), backAngles[i]) : null));
    const arcOf = (i: number) => (geoms[i] ? cresArc(geoms[i]!) : arcs[i]);
    const keptAll: (1 | -1)[][] = [];
    const lostAll: { sign: 1 | -1; reason: string }[][] = [];
    let score = 0;
    for (let j = 0; j < J; j++) {
      const spec = jointSpecs[j];
      const allowed: (1 | -1)[] = j === 0 ? anchorPivotSigns(design.anchor.style) : [1, -1];
      const ks: (1 | -1)[] = [];
      const ls: { sign: 1 | -1; reason: string }[] = [];
      if (j === 0 && allowed.length < 2 && design.anchor.style !== "fixed-outer")
        ls.push({ sign: allowed[0] === 1 ? -1 : 1, reason: "Anchor style uses a single stand pivot" });
      const check = (i: number, ang: number, wall: number, what: string) => {
        const m = (k.bossR + specs[i].arc.endMarginFromBoss) / Math.max(st.rMid[i], 5);
        const g = geoms[i];
        if (g ? !(g.thicknessAt(ang - m) > 0 && g.thicknessAt(ang + m) > 0) : !hasMaterialAt(arcOf(i), ang, m))
          return `${specs[i].name} has no material at ${what}`;
        if (g && g.thicknessAt(ang) < wall) return `${specs[i].name} is only ${fmt(g.thicknessAt(ang), 1)} mm thick at ${what} (needs ${fmt(wall, 1)})`;
        return null;
      };
      const attempt = (wallOwn: number) => {
        ks.length = 0;
        const reasons: { sign: 1 | -1; reason: string }[] = [];
        for (const sgn of allowed) {
          let why: string | null = null;
          if (j < N) why = check(j, sgn > 0 ? 0 : Math.PI, wallOwn, `its ${sgn > 0 ? "+X" : "-X"} pivot`);
          if (!why && j > 0) {
            const ang = Math.atan2(axes[j][1], axes[j][0]) + (sgn < 0 ? Math.PI : 0);
            why = check(j - 1, ang, childWall, `${fmt(((wrapPi(ang) / DEG) + 360) % 360, 0)}°`);
          }
          if (why) reasons.push({ sign: sgn, reason: why });
          else ks.push(sgn);
        }
        return reasons;
      };
      let reasons = attempt(ownWall);
      if (ks.length === 1 && j < N && isCres[j]) reasons = attempt(ownWall1); // single pin: cantilever needs more wall
      ls.push(...reasons);
      let use = [...ks];
      if (spec.pivotCount === 1 && ks.length > 1) {
        use = [ks[0]];
        ls.push({ sign: ks[1], reason: "Joint forced to a single pin" });
      }
      keptAll.push(use);
      lostAll.push(ls);
      score += use.length === 2 ? 3 : use.length === 1 ? 1 : j === 0 && design.anchor.style === "fixed-outer" ? 0 : -10;
    }
    // look: adjacent crescents face each other (backs on opposite sides at the zero pose)
    for (let i = 1; i < N; i++) {
      if (!isCres[i] || !isCres[i - 1]) continue;
      const bc = mulMV(frames[i], [Math.cos(backAngles[i]), Math.sin(backAngles[i]), 0]);
      const bp: Vec3 = [Math.cos(backAngles[i - 1]), Math.sin(backAngles[i - 1]), 0];
      score += -0.5 * dot(bc, bp);
    }
    return { kept: keptAll, lost: lostAll, score };
  };

  // crescent orientation: fixed by the user, or the best of the four quarter turns
  const backs: number[] = specs.map((r) => (r.shape === "crescent" && r.crescent.backAngle !== "auto" ? (r.crescent.backAngle as number) * DEG : 0));
  const autoIdx = specs.map((r, i) => (isCres[i] && r.crescent.backAngle === "auto" ? i : -1)).filter((i) => i >= 0);
  if (autoIdx.length) {
    const quarter = [0, 90, 180, 270].map((x) => x * DEG);
    let best = { score: -Infinity, backs: [...backs] };
    const combos = Math.pow(4, autoIdx.length);
    for (let c = 0; c < combos; c++) {
      const trial = [...backs];
      let q = c;
      for (const i of autoIdx) {
        trial[i] = quarter[q % 4];
        q = Math.floor(q / 4);
      }
      const sc = evalPivots(trial).score;
      if (sc > best.score + 1e-9) best = { score: sc, backs: trial };
    }
    for (const i of autoIdx) backs[i] = best.backs[i];
  }
  const pivotEval = evalPivots(backs);
  const kept = pivotEval.kept;
  const lost = pivotEval.lost;
  const configs: JointConfig[] = kept.map((use, j) =>
    configFor(jointSpecs[j], use.length, j === 0, design.anchor.stackedBushings, j === 0 && design.anchor.style === "fixed-outer"),
  );

  // ---- ring wall / width
  const tVals: number[] = [];
  const wVals: number[] = [];
  const minTs: number[] = [];
  const minWs: number[] = [];
  const gaps: number[] = [];
  for (let i = 0; i < N; i++) {
    const r = specs[i];
    const cChild = configs[i];
    const cParent = i + 1 < J ? configs[i + 1] : null;
    const reasons: string[] = [];
    let minT = Math.max(3, 2 * proc.minWall);
    const add = (v: number, why: string) => {
      if (v > minT + 1e-9) {
        minT = v;
        reasons.length = 0;
        reasons.push(why);
      }
    };
    if (cChild === "captured" || cChild === "glued-pin" || cChild === "double-bushing")
      add(k.Lb + k.floorMin, `bushing length ${fmt(k.Lb)} + floor ${fmt(k.floorMin)}`);
    if (cChild === "pin-in-child") add(1.5 * k.d + k.floorMin, `blind pin hole 1.5 x d ${fmt(1.5 * k.d)} + floor ${fmt(k.floorMin)}`);
    if (cChild === "cantilever")
      add(Math.max(1.5 * k.d, 4.5) + k.floorMin, `cantilever pin engagement ${fmt(Math.max(1.5 * k.d, 4.5))} + floor ${fmt(k.floorMin)}`);
    if (cParent === "double-bushing") add(k.Lb + k.capMin + k.capGap, `through bushing ${fmt(k.Lb)} + cap ${fmt(k.capMin + k.capGap)}`);
    if (cParent === "pin-in-child") add(k.Lb, `through bushing ${fmt(k.Lb)}`);
    if (cParent === "captured") add(k.engageMin + k.capMin + k.capGap, `pin engagement ${fmt(k.engageMin)} + cap ${fmt(k.capMin + k.capGap)}`);
    const hasPivots = cChild !== "none" && cChild !== "frame" ? true : cParent !== null && cParent !== "none";
    const tau = i + 1 < J ? Math.abs(jointSpecs[i + 1].axisTiltOutOfPlane ?? 0) * DEG : 0;
    const zoff = Math.sin(tau) * (st.rMid[i] + 5);
    const minW = hasPivots || i === 0 ? 2 * (k.bossR + zoff) : 4;
    if (r.profile.kind === "flat-tube") {
      const tube = (2 * (k.bossR + zoff)) / Math.sin(L * DEG);
      add(tube, `flat-bottom tube: boss radius ${fmt(k.bossR)} must fit above the print flat`);
    }
    minTs.push(minT);
    minWs.push(minW);
    const t = r.radialThickness === "auto" ? minT : r.radialThickness;
    let w = r.axialWidth === "auto" ? minW : r.axialWidth;
    if (r.profile.kind === "flat-tube") w = effectiveAxialWidth(r.profile, t, w, L);
    tVals.push(t);
    wVals.push(w);
    prov[`ring.${i}.t`] =
      r.radialThickness === "auto"
        ? `${r.name} wall = ${reasons[0] ?? "process minimum"} = ${fmt(t)} mm`
        : `${r.name} wall locked at ${fmt(t)} mm (minimum ${fmt(minT)})`;
    prov[`ring.${i}.w`] =
      r.profile.kind === "flat-tube"
        ? `Tube axial width derived from diameter ${fmt(t)} and ${L}° overhang limit = ${fmt(w)} mm`
        : r.axialWidth === "auto"
          ? `${r.name} width = boss diameter 2 x ${fmt(k.bossR)}${zoff > 0 ? ` + tilt offset 2 x ${fmt(zoff)}` : ""} = ${fmt(w)} mm`
          : `${r.name} width locked at ${fmt(w)} mm (minimum ${fmt(minW)})`;
    const g = r.gapToChild === "auto" ? design.layout.defaultRadialGap : r.gapToChild;
    gaps.push(g);
    prov[`ring.${i}.gap`] =
      r.gapToChild === "auto" ? `Layout default running gap ${fmt(g)} mm` : `Gap locked at ${fmt(g)} mm`;
  }

  const RECT = { kind: "rectangular" as const, fillet: 0, channelWidth: 0.4, channelDepth: 1 };
  const tOf = (i: number, R: number) => (isCres[i] ? cresT(i, R, minTs[i]) : tVals[i]);
  // crescents use their back section (flat faces) for the radius chain: inner clearance R - t_back
  const mkProf = (i: number, Ro: number): ProfileGeom =>
    analyzeProfile({ section: isCres[i] ? RECT : specs[i].profile, Ro, t: tOf(i, Ro), w: wVals[i], overhangLimitDeg: L });
  const cres: (CrescentGeom | null)[] = Array(N).fill(null);
  const finalizeRing = (i: number) => {
    tVals[i] = tOf(i, Ro[i]);
    if (isCres[i]) {
      cres[i] = cresGeom(i, Ro[i], tVals[i], backs[i]);
      arcs[i] = cresArc(cres[i]!);
      const c = specs[i].crescent;
      prov[`ring.${i}.t`] =
        specs[i].radialThickness === "auto"
          ? `Crescent back thickness = max(${fmt(c.thicknessRatio, 2)} x R ${fmt(Ro[i])}, pivot minimum ${fmt(minTs[i])}) = ${fmt(tVals[i])} mm`
          : `Crescent back thickness locked at ${fmt(tVals[i])} mm`;
      prov[`ring.${i}.back`] = `${c.backAngle === "auto" ? "Auto" : "Set"}: back at ${fmt(backs[i] / DEG, 0)}° from the ring's own pivot axis. ${cres[i]!.note}`;
    }
  };

  // zero-pose world rotations of every body
  const worldR: Mat3[] = [];
  for (let j = 0; j < J; j++) worldR.push(j === 0 ? frames[0] : mulMM(worldR[j - 1], frames[j]));
  const platformBody = platformJoint ? N : N - 1;
  // the platform is made level at the gravity rest pose (from the previous pass; starts at the initial angles),
  // so lopsided rings such as crescents still leave the ball level where the sculpture actually settles
  const restGuess = bodyTransforms(
    frames.map((F, j) => ({ frameInParent: F, fixed: jointSpecs[j].type === "fixed" })),
    st.restAng,
  );
  const upBody = mulMV(transpose(restGuess[platformBody].R), EZ);

  // platform core (no spokes) for its envelope
  const platCore = resolvePlatform({
    spec: design.platform,
    ballast: hwSpec.ballast,
    process: proc,
    ballastMass: st.ballast,
    up: upBody,
    body: platformBody,
    ring: null,
    arm: null,
  });
  const Ep = platCore.envelope;
  prov["platform.envelope"] = `Platform envelope = max(ball top ${fmt(Math.abs(platCore.ballCenter) + platCore.ballDesignRadius)}, seat, ballast pocket) = ${fmt(Ep)} mm from center`;

  // platform-as-child geometry (own joint)
  const armT = k.Lb + k.floorMin;
  const platChildOuterMin = Math.max(Ep, platCore.ballDesignRadius + 0.5 + armT);

  // ---- radius chain
  const Ro: number[] = Array(N).fill(0);
  const prof: ProfileGeom[] = Array(N);
  const envelopes: number[] = Array(N).fill(0);
  const jointHW: (JointHW | null)[] = Array(J).fill(null);

  const jointHWBy: Map<number, JointHW>[] = Array.from({ length: J }, () => new Map());

  /** Radial stations of ring i along ring-local angle `ang` (and elevation tau for tilted axes). */
  const ringSide = (i: number, tau: number, side: "parent" | "child", ang = 0): SideGeom => {
    const p = prof[i];
    const g = cres[i];
    if (g) {
      const outer = g.outerAt(ang) ?? Ro[i];
      const inner = g.innerAt(ang) ?? outer - g.tipWidth;
      return { inner, outer, sagR: side === "parent" ? g.r : 0 };
    }
    if (side === "child") return { inner: p.innerAtAxis, outer: p.outerAtAxis, sagR: 0 };
    const ext = tau === 0 ? ([p.innerAtAxis, p.outerAtAxis] as [number, number]) : (rayExtent(p.poly, tau) ?? [p.innerAtAxis, p.outerAtAxis]);
    const outer = specs[i].profile.kind === "channel" && tau === 0 ? Ro[i] : ext[1];
    return { inner: ext[0], outer, sagR: ext[0] };
  };
  const platformChild = (outer: number): SideGeom => ({ inner: outer - armT, outer, sagR: 0 });
  /** The pivot that governs the joint summary: a failing one first, else the tightest. */
  const pickPrimary = (m: Map<number, JointHW>): JointHW => {
    const list = [...m.values()];
    return list.find((h) => !h.pin.ok) ?? list.find((h) => !h.padsFit) ?? list.reduce((a, b) => (b.faceGap < a.faceGap ? b : a));
  };

  const solveChildJoint = (j: number) => {
    // joint j: parent ring j-1, child ring j or platform; each kept pivot solved on its own side
    const p = j - 1;
    const tau = (jointSpecs[j].axisTiltOutOfPlane ?? 0) * DEG;
    const base = Math.atan2(axes[j][1], axes[j][0]);
    const m = new Map<number, JointHW>();
    for (const sgn of kept[j].length ? kept[j] : [1 as const]) {
      const parent = ringSide(p, tau, "parent", base + (sgn < 0 ? Math.PI : 0));
      const child = j < N ? ringSide(j, 0, "child", sgn > 0 ? 0 : Math.PI) : platformChild(parent.inner - gaps[p]);
      m.set(
        sgn,
        solveJointHardware(configs[j], jointSpecs[j], parent, child, k, hwSpec.pin.availableLengths, 1, proc.surfaceTol, proc.scaleTol, thalf(hwSpec.washer.thickness)),
      );
    }
    jointHWBy[j] = m;
    jointHW[j] = pickPrimary(m);
  };
  const envelopeOfRing = (i: number) => {
    let e = prof[i].envelope;
    if (i + 1 < J) for (const hw of jointHWBy[i + 1].values()) e = Math.max(e, hw.stations.parentOuter + hw.protrusion);
    return e;
  };

  const outsideIn = design.layout.sizingMode === "outside-in" && design.layout.outerDiameter !== "auto";
  if (!outsideIn) {
    let reqInner = (platformJoint ? platChildOuterMin : Ep) + gaps[N - 1];
    prov["chain.start"] = platformJoint
      ? `Inside-out: innermost ring inner radius = platform arm outer ${fmt(platChildOuterMin)} + gap ${fmt(gaps[N - 1])}`
      : `Inside-out: innermost ring inner radius = platform envelope ${fmt(Ep)} + gap ${fmt(gaps[N - 1])}`;
    for (let i = N - 1; i >= 0; i--) {
      if (isCres[i] && specs[i].radialThickness === "auto")
        Ro[i] = Math.max(reqInner + minTs[i], reqInner / (1 - Math.min(0.9, specs[i].crescent.thicknessRatio)));
      else Ro[i] = reqInner + tVals[i];
      prof[i] = mkProf(i, Ro[i]);
      if (prof[i].innerClearance < reqInner - 1e-6) {
        Ro[i] += reqInner - prof[i].innerClearance;
        prof[i] = mkProf(i, Ro[i]);
      }
      finalizeRing(i);
      if (i + 1 < J) solveChildJoint(i + 1);
      envelopes[i] = envelopeOfRing(i);
      prov[`ring.${i}.Ro`] =
        i === N - 1
          ? `${specs[i].name} outer radius = inner clearance ${fmt(reqInner)} + ${isCres[i] ? "back thickness" : "wall"} ${fmt(tVals[i])} = ${fmt(Ro[i])} mm`
          : `${specs[i].name} outer radius = child envelope ${fmt(envelopes[i + 1])} + gap ${fmt(gaps[i])} + ${isCres[i] ? "back thickness" : "wall"} ${fmt(tVals[i])} = ${fmt(Ro[i])} mm`;
      if (i > 0) reqInner = envelopes[i] + gaps[i - 1];
    }
  } else {
    Ro[0] = (design.layout.outerDiameter as number) / 2;
    prof[0] = mkProf(0, Ro[0]);
    finalizeRing(0);
    prov["ring.0.Ro"] = `Outside-in: ring 0 outer radius = outer diameter / 2 = ${fmt(Ro[0])} mm`;
    for (let i = 1; i < N; i++) {
      const target = prof[i - 1].innerClearance - gaps[i - 1];
      const pr = st.protrusion[i];
      Ro[i] = solveOuterRadius(
        target,
        (r) => {
          const p = mkProf(i, r);
          return Math.max(p.envelope, p.outerAtAxis + pr);
        },
        tVals[i] + 0.5,
      );
      const sizeTo = isCres[i] ? specs[i].crescent.sizeToParent : "auto";
      if (sizeTo !== "auto") Ro[i] = sizeTo * Ro[i - 1];
      prof[i] = mkProf(i, Ro[i]);
      finalizeRing(i);
      const formula =
        specs[i].profile.kind === "spherical-band"
          ? "R_o = R_i,parent - g (spherical band)"
          : specs[i].profile.kind === "rectangular"
            ? "R_o = sqrt((R_i,parent - g)^2 - (w/2)^2) (rectangular)"
            : "largest R_o whose envelope clears R_i,parent - g";
      prov[`ring.${i}.Ro`] = `${formula}: parent inner ${fmt(prof[i - 1].innerClearance)} - gap ${fmt(gaps[i - 1])} -> ${fmt(Ro[i])} mm`;
    }
    for (let i = N - 1; i >= 0; i--) {
      if (i + 1 < J) solveChildJoint(i + 1);
      envelopes[i] = envelopeOfRing(i);
    }
  }
  // crescents sized relative to their parent: grow (or shrink) them after the chain. Rings inside were
  // sized from the natural fit, so growing only adds clearance; overlapping the parent's thickest
  // point is allowed and then relies on a limited swing (ENV-01 / ENV-02).
  if (!outsideIn) {
    let changed = false;
    for (let i = 1; i < N; i++) {
      const sizeTo = isCres[i] ? specs[i].crescent.sizeToParent : "auto";
      if (sizeTo === "auto") continue;
      const natural = Ro[i];
      Ro[i] = sizeTo * Ro[i - 1];
      prof[i] = mkProf(i, Ro[i]);
      finalizeRing(i);
      prov[`ring.${i}.Ro`] = `${specs[i].name} outer radius = ${fmt(sizeTo, 2)} x parent ${fmt(Ro[i - 1])} = ${fmt(Ro[i])} mm (a full-spin fit would be ${fmt(natural)} mm)`;
      changed = true;
    }
    if (changed)
      for (let i = N - 1; i >= 0; i--) {
        if (i + 1 < J) solveChildJoint(i + 1);
        envelopes[i] = envelopeOfRing(i);
      }
  }
  for (let i = 0; i < N; i++)
    prov[`ring.${i}.envelope`] =
      envelopes[i] > prof[i].envelope + 1e-6
        ? `Swept envelope = pivot hardware outside the ring at ${fmt(envelopes[i])} mm (profile alone ${fmt(prof[i].envelope)})`
        : `Swept envelope = farthest profile point from center = ${fmt(envelopes[i])} mm`;

  // ---- stand + anchor joint
  const standKind = standKindFor(design.anchor, design.stand);
  const gS = design.stand.standGap === "auto" ? design.layout.defaultRadialGap : design.stand.standGap;
  const p0 = prof[0];
  let maxX0 = p0.maxRadius;
  if (J > 1) {
    const phi = jointSpecs[1].axisAngleInParent * DEG;
    for (const hw of jointHWBy[1].values()) maxX0 = Math.max(maxX0, (hw.stations.parentOuter + hw.protrusion) * Math.abs(Math.cos(phi)));
  }
  const Rsi = (isMeridian(standKind) ? Math.max(maxX0, envelopes[0]) : maxX0) + gS;
  prov["stand.inner"] = `Stand inner face along the anchor axis = ring 0 extent ${fmt(isMeridian(standKind) ? Math.max(maxX0, envelopes[0]) : maxX0)} + stand gap ${fmt(gS)} = ${fmt(Rsi)} mm`;
  const stackN = configs[0] === "cantilever" ? 2 : design.anchor.stackedBushings ? 2 : 1;
  const armWidth = design.stand.armWidth === "auto" ? Math.max(12, 2 * k.bossR + 4) : design.stand.armWidth;
  let armThickness = 6;
  const solveAnchor = (ta: number) => {
    const m = new Map<number, JointHW>();
    for (const sgn of kept[0].length ? kept[0] : [1 as const])
      m.set(
        sgn,
        solveJointHardware(
          configs[0],
          jointSpecs[0],
          { inner: Rsi, outer: Rsi + ta, sagR: isMeridian(standKind) ? Rsi : 0 },
          ringSide(0, 0, "child", sgn > 0 ? 0 : Math.PI),
          k,
          hwSpec.pin.availableLengths,
          stackN,
          proc.surfaceTol,
          proc.scaleTol,
          thalf(hwSpec.washer.thickness),
          design.anchor.style !== "bottom-spindle",
        ),
      );
    return m;
  };
  const allOk = (m: Map<number, JointHW>) => [...m.values()].every((h) => h.pin.ok);
  if (design.stand.armThickness !== "auto") {
    armThickness = design.stand.armThickness;
    jointHWBy[0] = solveAnchor(armThickness);
  } else {
    let ta = configs[0] === "cantilever" || stackN > 1 ? Math.max(6, stackN * k.Lb + 1) : 6;
    let m = solveAnchor(ta);
    for (let n = 0; n < 40 && !allOk(m) && configs[0] !== "frame" && configs[0] !== "none"; n++) {
      ta += 0.5;
      m = solveAnchor(ta);
    }
    armThickness = ta;
    jointHWBy[0] = m;
  }
  jointHW[0] = pickPrimary(jointHWBy[0]);
  prov["stand.armThickness"] =
    design.stand.armThickness === "auto"
      ? `Stand arm thickness = thinnest (>= 6 mm) that fits a stocked pin and cap: ${fmt(armThickness)} mm`
      : `Stand arm thickness locked at ${fmt(armThickness)} mm`;

  // ---- rings resolved (with arc, windows, mass)
  const hwDens = HARDWARE_DENSITY;
  const bushingMass =
    (hwDens[hwSpec.bushing.material] * Math.PI * (k.ODb ** 2 - k.boreB ** 2) * k.Lb) / 4 / 1000;
  const pinMassPerMm = (hwDens[hwSpec.pin.material] * Math.PI * k.d ** 2) / 4 / 1000;
  const washerMass =
    (hwDens[hwSpec.washer.material === "PTFE" ? "PTFE" : hwSpec.washer.material === "brass" ? "brass" : "stainless"] *
      Math.PI *
      (k.washerOD ** 2 - hwSpec.washer.id_ ** 2) *
      k.washerT) /
    4 /
    1000;

  /** Crescent thickness at each pivot it carries (own and its child's), for the readout. */
  const pivotThicknesses = (i: number, g: CrescentGeom) => {
    const out: { angle: number; thickness: number; role: "own" | "child" }[] = [];
    for (const sgn of kept[i] ?? []) out.push({ angle: sgn > 0 ? 0 : 180, thickness: g.thicknessAt(sgn > 0 ? 0 : Math.PI), role: "own" });
    if (i + 1 < J)
      for (const sgn of kept[i + 1]) {
        const a = Math.atan2(axes[i + 1][1], axes[i + 1][0]) + (sgn < 0 ? Math.PI : 0);
        out.push({ angle: ((wrapPi(a) / DEG) + 360) % 360, thickness: g.thicknessAt(a), role: "child" });
      }
    return out;
  };

  const rings: ResolvedRing[] = [];
  for (let i = 0; i < N; i++) {
    const r = specs[i];
    const p = prof[i];
    const mat = MATERIALS[r.material];
    const densityFactor =
      mat.printed && proc.infill.shell > 0 ? fdmDensityFactor(tVals[i], wVals[i], proc.infill.shell, proc.infill.fraction) : 1;
    const arc = arcs[i];
    const g = cres[i];
    // crescents: flat-faced prism of the plan outline; everything else: revolved profile
    let mass = g ? extrudedMass(g.plan, p.zMin, p.zMax, mat.density * densityFactor) : revolvedMass(p.poly, arc.start, arc.end, mat.density * densityFactor);
    // decoration windows (full and C rings only)
    const windows: WindowCut[] = [];
    const deco = r.decoration;
    if (!g && deco?.windows.enabled && deco.windows.count > 0) {
      const n = deco.windows.count;
      const half = (deco.windows.angularWidth * DEG) / 2;
      const hz = ((p.zMax - p.zMin) * Math.min(0.9, Math.max(0.1, deco.windows.heightFraction))) / 2;
      const zc = (p.zMax + p.zMin) / 2;
      for (let q = 0; q < n; q++) {
        const c = Math.PI / 4 + (q * 2 * Math.PI) / n;
        if (!arc.full && !hasMaterialAt(arc, c, half)) continue;
        windows.push({ center: c, halfAngle: half, zMin: zc - hz, zMax: zc + hz });
        const clip = clipPolyZ(p.poly, zc - hz, zc + hz);
        if (clip.length >= 3) mass = subtractMass(mass, revolvedMass(clip, c - half, c + half, mat.density * densityFactor));
      }
    }
    // counterweight for C-rings
    let counterweight: ResolvedRing["counterweight"] = null;
    if (!g && !arc.full && r.arc.balance === "counterweighted" && mass.m > 0) {
      const cxy = Math.hypot(mass.c[0], mass.c[1]);
      const Rm = Ro[i] - tVals[i] / 2;
      const delta = (k.bossR + r.arc.endMarginFromBoss + 4) / Rm;
      const e1 = arc.start + delta;
      const e2 = arc.end - delta;
      const mid = (e1 + e2) / 2 + Math.PI; // direction between the two ends, on the gap side
      const cosPsi = Math.cos((e2 - e1) / 2);
      // two end masses at angles e1, e2: resultant along 'mid' direction (gap side) of magnitude 2 m Rm |cos(psi)|
      const towardGap = Math.cos(wrapPi(mid - arc.openingCenter)) > 0;
      if (Math.abs(cosPsi) > 0.05 && towardGap) {
        const mcw = (mass.m * cxy) / (2 * Rm * Math.abs(cosPsi));
        counterweight = { mass: 2 * mcw, pos: [Rm * Math.cos(mid) * Math.abs(cosPsi), Rm * Math.sin(mid) * Math.abs(cosPsi), 0] };
        mass = combineMass([mass, pointMass(mcw, [Rm * Math.cos(e1), Rm * Math.sin(e1), 0]), pointMass(mcw, [Rm * Math.cos(e2), Rm * Math.sin(e2), 0])]);
        prov[`ring.${i}.counterweight`] = `${fmt(2 * mcw)} g of steel in pockets near both arc ends to center the C-ring's CG.`;
      } else warnings.push(`${r.name}: coverage too low to counterweight from the arc ends.`);
    }
    rings.push({
      index: i,
      id: r.id,
      name: r.name,
      profileKind: r.profile.kind,
      Ro: Ro[i],
      Ri: Ro[i] - tVals[i],
      t: tVals[i],
      w: wVals[i],
      Rmid: Ro[i] - tVals[i] / 2,
      poly: p.poly,
      zMin: p.zMin,
      zMax: p.zMax,
      profileEnvelope: p.envelope,
      envelope: envelopes[i],
      innerClearance: p.innerClearance,
      openingRadius: p.openingRadius,
      maxRadius: p.maxRadius,
      innerAtAxis: p.innerAtAxis,
      outerAtAxis: p.outerAtAxis,
      arc,
      bossR: k.bossR,
      minT: minTs[i],
      minW: minWs[i],
      windows,
      densityFactor,
      mass,
      color: design.appearance.partColors[r.id] ?? "#c8893a",
      material: r.material,
      counterweight,
      gapToChild: gaps[i],
      plan: g ? g.plan : null,
      crescent: g
        ? {
            back: g.back / DEG,
            e: g.e,
            r: g.r,
            psiTip: g.psiTip / DEG,
            tipWidth: g.tipWidth,
            valid: g.valid,
            note: g.note,
            thicknessAtPivots: pivotThicknesses(i, g),
          }
        : null,
    });
  }

  // ---- joints resolved
  const joints: ResolvedJoint[] = [];
  for (let j = 0; j < J; j++) {
    const hw = jointHW[j]!;
    const spec = jointSpecs[j];
    const a = axes[j];
    const childDirFor = (s: 1 | -1): Vec3 => [s, 0, 0];
    const pivots: PivotHardware[] = kept[j].map((s) => ({
      ...(jointHWBy[j].get(s) ?? hw).stations,
      sign: s,
      dirParent: scale(a, s),
      dirChild: childDirFor(s),
    }));
    // envelope clearance (child envelope vs parent inner surface)
    let envNom: number;
    if (j === 0) envNom = (isMeridian(standKind) ? Rsi : Rsi) - (isMeridian(standKind) ? envelopes[0] : maxX0);
    else envNom = (j - 1 >= 0 ? rings[j - 1].innerClearance : 0) - (j < N ? envelopes[j] : platformJoint ? platChildOuterMin : 0);
    const envelopeClearance = stack(envNom, [
      { name: "Parent inner surface", halfRange: proc.surfaceTol },
      { name: "Child outer surface", halfRange: proc.surfaceTol },
      { name: "Printer scale", halfRange: proc.scaleTol * Math.max(envNom, 0) },
    ]);
    const parentName = j === 0 ? "Stand" : specs[j - 1].name;
    const childName = j < N ? specs[j].name : "Platform";
    const limits = spec.type === "limited" && spec.limits ? spec.limits : null;
    const notes = [...hw.notes];
    if (configs[j] === "cantilever") notes.push("Single-pin joint: stacked bushings in a hub, pin fixed in the child, collar outside.");
    joints.push({
      index: j,
      key: j === 0 ? "anchor" : j < N ? specs[j].id : "platform",
      parent: j - 1,
      child: j,
      label: `${parentName} → ${childName}`,
      type: spec.type,
      config: configs[j],
      axisParent: a,
      frameInParent: frames[j],
      pivotSignsKept: kept[j],
      pivotSignsLost: lost[j],
      pivotCount: kept[j].length,
      pivots,
      axialGapAtAxis: hw.axialGap,
      faceGap: hw.faceGap,
      padsFit: hw.padsFit,
      pin: hw.pin,
      axialFloat: stack(hw.floatNominal, hw.floatStack),
      envelopeClearance,
      limits,
      initialAngle: spec.initialAngle,
      bushingsPerPivot: hw.bushingsPerPivot,
      washersPerPivot: hw.washersPerPivot,
      notes,
    });
    prov[`joint.${j}.pin`] = hw.pin.note;
    prov[`joint.${j}.pads`] =
      configs[j] === "frame" || configs[j] === "none"
        ? "No pivot hardware."
        : `Axial gap ${fmt(hw.axialGap)} = parent pad ${fmt(hw.stations.parentPadH)} + child pad ${fmt(hw.stations.childPadH)}${hw.washersPerPivot ? ` + washer ${fmt(k.washerT - k.washerRecess)}` : ""} + face gap ${fmt(hw.faceGap)} (half the ${fmt(spec.axialFloat)} float)`;
  }

  // ---- platform (final, with spokes / arms)
  const innermost = rings[N - 1];
  const platform: PlatformResolved = resolvePlatform({
    spec: design.platform,
    ballast: hwSpec.ballast,
    process: proc,
    ballastMass: st.ballast,
    up: upBody,
    body: platformBody,
    ring: platformJoint
      ? null
      : {
          innerAtAxis: innermost.innerAtAxis,
          innerAt: cres[N - 1] ? cres[N - 1]!.innerAt : undefined,
          Rmid: innermost.Rmid,
          arc: innermost.arc,
          avoidAngles: [0, Math.PI],
          bossR: k.bossR,
        },
    arm: platformJoint ? { outer: jointHW[N]!.stations.childOuter, inner: jointHW[N]!.stations.childInner, bossR: k.bossR } : null,
  });
  prov["platform.ballast"] = platform.ballast.note;
  prov["platform.retention"] = `Ball stays seated below asin(a / R) = asin(${fmt(platform.contactRadius)} / ${fmt(design.platform.ballMaxDiameter / 2)}) = ${fmt(platform.retentionAngle, 1)}° of tilt`;

  // ---- hardware masses per body (frames: stand = world-relative-to-center; ring/platform local)
  const bodyItems: MassProps[][] = Array.from({ length: J }, () => []);
  const standItems: MassProps[] = [];
  const capDens = MATERIALS[design.stand.material].density;
  for (let i = 0; i < N; i++) bodyItems[i].push(rings[i].mass);
  for (const jt of joints) {
    for (const pv of jt.pivots) {
      const toParent = (s: number) => scale(pv.dirParent, s);
      const toChild = (s: number) => scale(pv.dirChild, s);
      const addParent = (m: MassProps) => {
        if (jt.parent < 0) standItems.push(transformMass(m, I3_, [0, 0, 0]));
        else bodyItems[jt.parent].push(m);
      };
      for (const b of pv.bushings) {
        const mid = (b.from + b.to) / 2;
        if (b.owner === "child") bodyItems[jt.child].push(pointMass(bushingMass, toChild(mid)));
        else addParent(pointMass(bushingMass, toParent(mid)));
      }
      if (pv.pin.length > 0) {
        const pm = pointMass(pinMassPerMm * pv.pin.length, toParent((pv.pin.from + pv.pin.to) / 2));
        if (jt.config === "pin-in-child" || jt.config === "cantilever")
          bodyItems[jt.child].push(pointMass(pm.m, toChild((pv.pin.from + pv.pin.to) / 2)));
        else addParent(pm);
      }
      if (pv.washer) addParent(pointMass(washerMass, toParent((pv.washer.from + pv.washer.to) / 2)));
      if (pv.cap) addParent(pointMass(((capDens * Math.PI * pv.cap.diameter ** 2) / 4 / 1000) * (pv.cap.to - pv.cap.from), toParent((pv.cap.from + pv.cap.to) / 2)));
      if (pv.collar)
        bodyItems[jt.child].push(
          pointMass((hwDens.brass * Math.PI * (pv.collar.od ** 2 - k.d ** 2) * (pv.collar.to - pv.collar.from)) / 4 / 1000, toChild((pv.collar.from + pv.collar.to) / 2)),
        );
      // thrust pads
      const pd = MATERIALS[jt.child < N ? specs[jt.child].material : design.platform.material].density * 0.9;
      if (pv.childPadH > 0)
        bodyItems[jt.child].push(pointMass((pd * Math.PI * pv.childPadR ** 2 * pv.childPadH) / 1000, toChild(pv.childOuter + pv.childPadH / 2)));
    }
  }
  // rings alone: their rest pose is an exact equilibrium of the whole sculpture once the platform is
  // made level there (its weight then hangs straight below the center and exerts no torque)
  const ringsOnlyMass = bodyItems.map((items) => combineMass(items));
  bodyItems[platformBody].push(platform.mass, platform.ballMass);
  const bodyMass = bodyItems.map((items) => combineMass(items));

  // ---- balance per joint (zero pose, world)
  const subassemblies: Subassembly[] = [];
  // balance is evaluated at the gravity rest pose (where the platform is level), not the zero pose
  const poseR = restGuess.map((x) => x.R);
  const worldBody = bodyMass.map((m, b) => transformMass(m, poseR[b], [0, 0, 0]));
  let ballastNext = st.ballast;
  for (let j = 0; j < J; j++) {
    const sub_ = combineMass(worldBody.slice(j));
    const aW = j === 0 ? axes[0] : norm(mulMV(poseR[j - 1], axes[j]));
    const c = sub_.c;
    const cPar = scale(aW, dot(c, aW));
    const cPerp = sub(c, cPar);
    const A = dot(EZ, cPerp);
    const B = dot(EZ, cross(aW, cPerp));
    const upPerp = len(sub(EZ, scale(aW, dot(EZ, aW))));
    const axisVertical = upPerp < 0.05;
    const h = Math.hypot(A, B);
    const rest = h > 1e-6 ? Math.atan2(-B, -A) : 0;
    const I = inertiaAbout(sub_, aW, [0, 0, 0]);
    const kStiff = sub_.m * G_ACC * h;
    let status: Subassembly["status"];
    if (axisVertical) status = "vertical-axis";
    else if (h < 0.05) status = "neutral";
    else if (A > 0.05 && Math.abs(rest) > Math.PI / 2) status = "top-heavy";
    else status = "stable";
    subassemblies.push({
      joint: j,
      mass: sub_.m,
      cgWorld: c,
      axisWorld: aW,
      dBelow: -A,
      offAxis: len(cPerp),
      axisVertical,
      restAngle: wrapPi((st.restAng[j] ?? 0) + rest) / DEG,
      inertiaAxis: I,
      period: !axisVertical && kStiff > 1e-9 && jointSpecs[j].type !== "fixed" ? 2 * Math.PI * Math.sqrt(I / kStiff) : null,
      status,
    });
  }
  // auto ballast: sized on the joint that directly carries the platform. Outer joints carry heavier
  // rings whose inertia would demand absurd ballast, so they are left to the platform's own offset.
  if (design.platform.ballast.enabled && design.platform.ballast.mass === "auto") {
    const T = design.platform.ballast.targetPeriod;
    const kappa = G_ACC * (T / (2 * Math.PI)) ** 2;
    const target = subassemblies[platformBody];
    if (!target || target.axisVertical || jointSpecs[platformBody].type === "fixed") {
      ballastNext = 0;
      prov["platform.ballastSolve"] = "The platform's own joint has a vertical (or no) axis, so no ballast is needed for leveling; the platform's weight below the center keeps the outer joints stable.";
    }
    for (let j = platformBody; j >= platformBody && target && !target.axisVertical && jointSpecs[platformBody].type !== "fixed"; j--) {
      const s = subassemblies[j];
      // remove the current ballast from the subassembly, then solve for the mass that gives period T
      const ballastPosBody = scale(platform.up, -platform.ballast.offsetBelowCenter);
      const pW = mulMV(poseR[platformBody], ballastPosBody);
      const mb0 = platform.ballast.mass;
      const sub_ = combineMass(worldBody.slice(j));
      const without = subtractMass(sub_, pointMass(mb0, pW));
      const aW = s.axisWorld;
      const I0 = inertiaAbout(without, aW, [0, 0, 0]);
      const cPerp0 = sub(without.c, scale(aW, dot(without.c, aW)));
      const S0 = without.m * -dot(EZ, cPerp0);
      const pPerp = sub(pW, scale(aW, dot(pW, aW)));
      const db = -dot(EZ, pPerp);
      const rho2 = dot(pPerp, pPerp);
      const den = kappa * db - rho2;
      let mb = den > 1e-6 ? (I0 - kappa * S0) / den : 60;
      if (!Number.isFinite(mb)) mb = 60;
      ballastNext = Math.min(60, Math.max(0, mb));
      prov["platform.ballastSolve"] = `m_b = (I0 - kappa*S0) / (kappa*d_b - rho_b^2), kappa = g (T/2pi)^2 = ${fmt(kappa, 1)} mm: I0 ${fmt(I0, 0)} g mm², S0 ${fmt(S0, 1)} g mm, d_b ${fmt(db, 1)} mm -> ${fmt(ballastNext)} g (joint ${j})`;
      break;
    }
  }

  // ---- gravity rest pose (coordinate descent on potential energy)
  const chain = frames.map((F, j) => ({ frameInParent: F, fixed: jointSpecs[j].type === "fixed" }));
  const energy = (ang: number[]) => {
    const X = bodyTransforms(chain, ang);
    let U = 0;
    for (let b = 0; b < J; b++) U += ringsOnlyMass[b].m * mulMV(X[b].R, ringsOnlyMass[b].c)[2];
    return U;
  };
  // continue from the previous rest pose (starts at the initial angles, so neutral joints keep them)
  const restAng = st.restAng.slice(0, J);
  while (restAng.length < J) restAng.push(0);
  // If the initial pose is already a stable equilibrium of the whole sculpture with the platform level
  // there (e.g. symmetric rings, or rings a hair top-heavy that the hanging platform keeps upright),
  // keep it. Only lopsided designs (crescents, C-rings) need the rings-only search below.
  const init = initialAngles(design).slice(0, J);
  while (init.length < J) init.push(0);
  const platMass = combineMass([platform.mass, platform.ballMass]);
  const pDrop = Math.max(0, -dot(platform.up, platMass.c)); // platform CG distance below the center, along -up
  const X0 = bodyTransforms(chain, init);
  const platC0 = mulMV(transpose(X0[platformBody].R), [0, 0, -pDrop]); // body-frame CG if made level at the initial pose
  const fullEnergy = (ang: number[]) => {
    const X = bodyTransforms(chain, ang);
    return energy(ang) + platMass.m * mulMV(X[platformBody].R, platC0)[2];
  };
  const hStep = 0.01;
  const scaleE = Math.max(1, bodyMass.reduce((acc, bm) => acc + bm.m, 0) * 10);
  const initStable = init.every((_, j) => {
    if (jointSpecs[j].type === "fixed") return true;
    const a = [...init];
    const e0 = fullEnergy(a);
    a[j] = init[j] + hStep;
    const ep = fullEnergy(a);
    a[j] = init[j] - hStep;
    const em = fullEnergy(a);
    const torque = (ep - em) / (2 * hStep);
    const curv = (ep - 2 * e0 + em) / (hStep * hStep);
    return Math.abs(torque) < 1e-4 * scaleE && curv > -1e-3 * scaleE;
  });
  if (initStable) for (let j = 0; j < J; j++) restAng[j] = init[j];
  for (let sweep = 0; sweep < (initStable ? 0 : 3); sweep++) {
    for (let j = 0; j < J; j++) {
      if (jointSpecs[j].type === "fixed") continue;
      const lim = jointSpecs[j].type === "limited" && jointSpecs[j].limits ? jointSpecs[j].limits! : null;
      const lo = lim ? lim.min * DEG : -Math.PI;
      const hi = lim ? lim.max * DEG : Math.PI;
      let best = restAng[j];
      let bestU = energy(restAng);
      const trial = [...restAng];
      for (let q = 0; q <= 72; q++) {
        trial[j] = lo + ((hi - lo) * q) / 72;
        const U = energy(trial);
        if (U < bestU - 1e-6) {
          bestU = U;
          best = trial[j];
        }
      }
      // golden-section refine around the best sample
      let a = best - (hi - lo) / 72;
      let b = best + (hi - lo) / 72;
      for (let it = 0; it < 30; it++) {
        const m1 = b - (b - a) * 0.618;
        const m2 = a + (b - a) * 0.618;
        trial[j] = m1;
        const u1 = energy(trial);
        trial[j] = m2;
        const u2 = energy(trial);
        if (u1 < u2) b = m2;
        else a = m1;
      }
      trial[j] = (a + b) / 2;
      if (energy(trial) < bestU - 1e-6) best = trial[j];
      restAng[j] = best;
    }
  }
  const restX = bodyTransforms(chain, restAng);
  const upRest = mulMV(restX[platformBody].R, platform.up);
  const restPose = {
    angles: restAng.map((x) => round(x / DEG, 2)),
    platformTilt: Math.acos(Math.max(-1, Math.min(1, upRest[2]))) / DEG,
  };

  // ---- stand
  const ringMassTotal = bodyMass.reduce((s, m) => s + m.m, 0);
  const stand = resolveStand({
    anchor: design.anchor,
    spec: design.stand,
    process: proc,
    kind: standKind,
    anchorFrame: A0,
    innerAlongAxis: Rsi,
    armThickness,
    armWidth,
    gap: gS,
    E0: envelopes[0],
    E1: N > 1 ? envelopes[1] : platform.envelope,
    ring0: { Rmid: rings[0].Rmid, zMin: rings[0].zMin, t: rings[0].t },
    cgHeightEstimate: st.cgHeight,
    sculptureMass: ringMassTotal,
    collarSpace: jointHW[0]?.stations.collar ? jointHW[0].stations.collar.to - jointHW[0].stations.parentOuter : 0,
    collarRadius: k.collarOD / 2,
  });
  let centerHeight = stand.centerHeight;
  if (design.layout.centerHeight !== "auto") {
    if (design.layout.centerHeight < stand.centerHeight)
      warnings.push(`Center height ${fmt(design.layout.centerHeight)} is below the ${fmt(stand.centerHeight)} mm the stand needs; using the stand value.`);
    centerHeight = Math.max(design.layout.centerHeight, stand.centerHeight);
  }
  prov["layout.centerHeight"] = `Center height = base + stand + ring 0 clearance = ${fmt(centerHeight)} mm`;
  const standHw = combineMass(standItems);
  const standAll = combineMass([stand.mass, standHw]);
  const total = combineMass([...worldBody, standAll]);
  const totalCgHeight = total.c[2] + centerHeight;
  const tipOverAngle = stand.base ? Math.atan(stand.footprintRadius / Math.max(totalCgHeight, 1)) / DEG : null;

  // ---- BOM
  const bom = buildBom(design, rings, joints, platform, stand, platformJoint, N);

  const outerDiameter = 2 * Math.max(...rings.map((r) => r.Ro));
  prov["layout.outerDiameter"] = outsideIn
    ? `Outer diameter locked at ${fmt(outerDiameter)} mm`
    : `Outer diameter = 2 x ring 0 outer radius = ${fmt(outerDiameter)} mm (result of the inside-out chain)`;

  const model: ResolvedModel = {
    design,
    ringCount: design.rings.length,
    rings,
    joints,
    platform,
    stand,
    fit,
    subassemblies,
    totalMass: total.m,
    totalCgHeight,
    tipOverAngle,
    outerDiameter,
    centerHeight,
    anchorFrame: A0,
    restPose,
    bodyMass,
    bom,
    provenance: prov,
    warnings,
    hw: {
      Lb: k.Lb,
      ODb: k.ODb,
      boreB: k.boreB,
      d: k.d,
      bossR: k.bossR,
      capD: k.capD,
      capMin: k.capMin,
      capGap: k.capGap,
      tipGap: k.tipGap,
      collarT: k.collarT,
      collarOD: k.collarOD,
      washerT: k.washerT,
      washerOD: k.washerOD,
      washerRecess: k.washerRecess,
    },
    resolveMs: 0,
  };
  return {
    model,
    next: {
      rMid: rings.map((r) => r.Rmid),
      Ro: rings.map((r) => r.Ro),
      restAng,
      protrusion: rings.map((r, i) => (i + 1 < J && jointHW[i + 1] ? Math.max(0, jointHW[i + 1]!.stations.parentOuter + jointHW[i + 1]!.protrusion - r.outerAtAxis) : 0)),
      ballast: ballastNext,
      cgHeight: totalCgHeight,
    },
  };
}

const I3_: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

// ---------------------------------------------------------------- BOM

function buildBom(
  design: GyroDesign,
  rings: ResolvedRing[],
  joints: ResolvedJoint[],
  platform: PlatformResolved,
  stand: { kind: string; base: { radius: number } | null },
  platformJoint: boolean,
  N: number,
): BomLine[] {
  const hw = design.hardware;
  const lines: BomLine[] = [];
  for (const r of rings)
    lines.push({
      item: r.name,
      qty: 1,
      material: MATERIALS[r.material as keyof typeof MATERIALS]?.label ?? r.material,
      stock: `Ø${fmt(2 * r.Ro, 1)} x ${fmt(r.w, 1)} mm${r.arc.full ? "" : `, ${fmt(r.arc.coverage, 0)}° arc`}${N - 1 === r.index && !platformJoint ? " (with platform)" : ""}`,
      purchased: false,
    });
  if (platformJoint) lines.push({ item: "Platform", qty: 1, material: MATERIALS[design.platform.material].label, stock: "with pivot arms", purchased: false });
  lines.push({ item: `Stand (${stand.kind})`, qty: 1, material: MATERIALS[design.stand.material].label, stock: stand.base ? `base Ø${fmt(2 * stand.base.radius, 0)} mm` : "", purchased: false });
  let bushings = 0;
  let washers = 0;
  let caps = 0;
  let collars = 0;
  const pins = new Map<number, number>();
  for (const j of joints) {
    for (const pv of j.pivots) {
      bushings += pv.bushings.length;
      if (pv.washer) washers += 1;
      if (pv.cap) caps += 1;
      if (pv.collar) collars += 1;
      if (pv.pin.length > 0) pins.set(pv.pin.length, (pins.get(pv.pin.length) ?? 0) + 1);
    }
  }
  if (caps) lines.push({ item: "Pivot cap (barbed plug)", qty: caps, material: MATERIALS[design.stand.material].label, stock: `Ø${fmt(hw.bushing.od.nominal, 1)} plug`, purchased: false });
  if (collars) lines.push({ item: "Pin collar", qty: collars, material: "Brass or printed", stock: `Ø${fmt(hw.pin.diameter.nominal + 4, 1)} x 2 mm`, purchased: false });
  const cost = (q: number, u?: number) => (u !== undefined ? q * u : undefined);
  if (bushings)
    lines.push({
      item: `PURCHASED_Bushing ${hw.bushing.label}`,
      qty: bushings,
      material: hw.bushing.material,
      stock: `${hw.bushing.bore.nominal} x ${hw.bushing.od.nominal} x ${hw.bushing.length.nominal} mm`,
      supplierUrl: hw.bushing.supplierUrl,
      unitCost: hw.bushing.unitCost,
      totalCost: cost(bushings, hw.bushing.unitCost),
      purchased: true,
    });
  for (const [Lp, q] of [...pins.entries()].sort((a, b) => a[0] - b[0]))
    lines.push({
      item: `PURCHASED_Pin_${hw.pin.diameter.nominal}x${Lp}`,
      qty: q,
      material: hw.pin.material,
      stock: `${hw.pin.diameter.nominal} x ${Lp} mm dowel`,
      supplierUrl: hw.pin.supplierUrl,
      unitCost: hw.pin.unitCost,
      totalCost: cost(q, hw.pin.unitCost),
      purchased: true,
    });
  if (washers)
    lines.push({
      item: `PURCHASED_Washer ${hw.washer.label}`,
      qty: washers,
      material: hw.washer.material,
      stock: `${hw.washer.id_} x ${hw.washer.od} x ${hw.washer.thickness.nominal} mm`,
      unitCost: hw.washer.unitCost,
      totalCost: cost(washers, hw.washer.unitCost),
      purchased: true,
    });
  if (platform.ballast.mass > 0.05 && hw.ballast.kind !== "dense-infill")
    lines.push({
      item: `PURCHASED_Ballast (${hw.ballast.kind})`,
      qty: 1,
      material: hw.ballast.kind,
      stock: `${fmt(platform.ballast.mass, 1)} g`,
      purchased: true,
    });
  const detents = joints.reduce((s, j) => s + (design.rings[j.index]?.joint.detents?.length ?? 0), 0);
  if (detents) lines.push({ item: "PURCHASED_Magnet 2 x 1 mm N52", qty: detents * 2, material: "NdFeB", stock: "2 x 1 mm disc", purchased: true });
  lines.push({ item: "Light machine oil", qty: 1, material: "", stock: "1 drop per bushing", purchased: true });
  return lines;
}

/** Bushing bearing pressure helper for DRC */
export const bushingAllow = (m: GyroDesign) => BUSHING_ALLOW_PRESSURE[m.hardware.bushing.material];

export { rotX, fromCols };
