// Pivot hardware: pads, bushings, pin length, caps, collars and the axial float stack for one pivot.
import type { JointSpec } from "../model/schema";
import { snapPinLength } from "./fits";
import type { JointConfig, PinChoice, PivotHardware, StackContributor } from "./types";
import { round } from "./vec";

const fmt = (x: number, d = 2) => round(x, d).toFixed(d);

export const CONFIG_LABEL: Record<JointConfig, string> = {
  captured: "Captured pin",
  "glued-pin": "Glued pin",
  "double-bushing": "Double bushing",
  "pin-in-child": "Pin in child",
  cantilever: "Cantilever (1-pin)",
  frame: "Fixed frame",
  none: "No pivot possible",
};

export interface Consts {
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

export interface SideGeom {
  inner: number;
  outer: number;
  /** radius of curvature of the parent's inner face at the pad (0 = flat) */
  sagR: number;
}

export interface JointHW {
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
export function solveJointHardware(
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
  /** fewest bushings a single-pin (cantilever) pivot may use; stacked by default for the moment load */
  minCantileverStack = 2,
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
      const nb = Math.max(minCantileverStack, stackedParent);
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

