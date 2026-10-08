// Moon layout: two crescents turning independently on the anchor (red) axis, with the gimbal rings inside.
//
// Along the axis on each side, from the center out:
//   ring 0 (bushing in its pocket) | face gap | crescent back (pin glued through it) | face gap |
//   stand arm (bushing(s)) | collar
// One pin per side is fixed in the crescent: it turns in the arm's bushing on the outside and carries
// ring 0's bushing on the inside, so the crescent turns on the stand and ring 0 turns on the crescents.
import { MATERIALS } from "../model/defaults";
import type { GyroDesign, JointSpec, MoonCrescentSpec, ProcessProfile } from "../model/schema";
import { crescentGeom, planSdf, type CrescentGeom } from "./crescent";
import { snapPinLength, stack, thalf } from "./fits";
import { solveJointHardware, type Consts, type JointHW, type SideGeom } from "./joints";
import { combineMass, extrudedMass, fdmDensityFactor, pointMass } from "./mass";
import { analyzeProfile } from "./profiles";
import type { MassProps, PinChoice, PivotHardware, ResolvedMoon, ResolvedMoonCrescent, ResolvedRing } from "./types";
import type { Mat3, Vec3 } from "./vec";
import { col, DEG, round, scale } from "./vec";

const fmt = (x: number, d = 2) => round(x, d).toFixed(d);

export interface MoonInput {
  design: GyroDesign;
  k: Consts;
  proc: ProcessProfile;
  anchorFrame: Mat3;
  /** ring 0 radial stations along the axis (it is a full ring, same on both sides) */
  ring0: SideGeom;
  /** ring 0's swept sphere */
  E0: number;
  gap: number;
  standGap: number;
  lockedArmThickness: number | null;
}

export interface MoonOutput {
  moon: ResolvedMoon;
  /** joint 0 (ring 0 about the axis) hardware by side, with the parent being the crescent on that side */
  ring0HW: Map<number, JointHW>;
  standInner: [number, number];
  armThickness: [number, number];
  prov: Record<string, string>;
}

function crescentJointSpec(c: MoonCrescentSpec): JointSpec {
  return {
    type: c.type,
    axisAngleInParent: 0,
    axisTiltOutOfPlane: 0,
    pivotCount: 1,
    bushingSide: "parent",
    pinRetention: "glue",
    thrust: "boss-face",
    axialFloat: c.axialFloat,
    limits: c.limits,
    initialAngle: c.initialAngle,
  };
}

/** Coaxial clearance: both crescents turn about the same axis, so compare their swept (x, rho) regions. */
export function coaxialClearance(a: { plan: [number, number][]; w: number }, b: { plan: [number, number][]; w: number }) {
  const xr = (c: { plan: [number, number][] }) => [Math.min(...c.plan.map((p) => p[0])), Math.max(...c.plan.map((p) => p[0]))];
  const [a0, a1] = xr(a);
  const [b0, b1] = xr(b);
  const lo = Math.max(a0, b0) - 1;
  const hi = Math.min(a1, b1) + 1;
  // the crescents can only meet where their spans along the axis overlap
  if (lo > hi) return { min: Infinity, x: 0 };
  const bins = (c: { plan: [number, number][]; w: number }) => {
    const m = new Map<number, [number, number][]>();
    const addPt = (x: number, y: number) => {
      if (x < lo || x > hi) return;
      const key = Math.round(x);
      const list = m.get(key) ?? [];
      list.push([Math.abs(y), Math.hypot(y, c.w / 2)]);
      m.set(key, list);
    };
    const ys = c.plan.map((p) => p[1]);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    for (let e = 0; e < c.plan.length; e++) {
      const p = c.plan[e];
      const q = c.plan[(e + 1) % c.plan.length];
      const n = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / 0.5));
      for (let i = 0; i < n; i++) addPt(p[0] + ((q[0] - p[0]) * i) / n, p[1] + ((q[1] - p[1]) * i) / n);
    }
    for (let x = Math.ceil(lo); x <= hi; x += 1)
      for (let y = Math.floor(y0); y <= y1; y += 1) if (planSdf(c.plan, x, y) < 0) addPt(x, y);
    for (const [key, list] of m) {
      list.sort((p, q) => p[0] - q[0]);
      const merged: [number, number][] = [];
      for (const iv of list) {
        const last = merged[merged.length - 1];
        if (last && iv[0] <= last[1] + 1.1) last[1] = Math.max(last[1], iv[1]);
        else merged.push([...iv]);
      }
      m.set(key, merged);
    }
    return m;
  };
  const A = bins(a);
  const B = bins(b);
  let min = Infinity;
  let at = 0;
  for (const [x, la] of A)
    for (const dx of [-1, 0, 1]) {
      const lb = B.get(x + dx);
      if (!lb) continue;
      for (const p of la)
        for (const q of lb) {
          const g = Math.max(p[0] - q[1], q[0] - p[1]);
          if (g < min) {
            min = g;
            at = x;
          }
        }
    }
  return { min, x: at };
}

export function solveMoon(inp: MoonInput): MoonOutput {
  const { design, k, proc } = inp;
  const ms = design.moon!;
  const prov: Record<string, string> = {};
  const w = 2 * k.bossR;
  const bigSide: 1 | -1 = ms.bigSide === "-X" ? -1 : 1;
  const axisW = col(inp.anchorFrame, 0);
  const lengths = design.hardware.pin.availableLengths;
  const washerHalf = thalf(design.hardware.washer.thickness);

  // ---- sizes: each crescent's back must clear the gimbal inside it
  const minR = (c: MoonCrescentSpec) => (inp.E0 + inp.gap) / (1 - Math.min(0.85, Math.max(0.05, c.thicknessRatio)));
  const smallAuto = minR(ms.small);
  const Rsmall = ms.small.radius === "auto" ? smallAuto : (ms.small.radius as number);
  const bigAuto = Math.max(minR(ms.big), Rsmall * 1.1);
  const Rbig = ms.big.radius === "auto" ? bigAuto : (ms.big.radius as number);
  prov["moon.small.R"] =
    ms.small.radius === "auto"
      ? `Small crescent back radius = (gimbal envelope ${fmt(inp.E0)} + gap ${fmt(inp.gap)}) / (1 - ${fmt(ms.small.thicknessRatio)}) = ${fmt(Rsmall)} mm, so its thick back just clears the inner rings`
      : `Small crescent back radius locked at ${fmt(Rsmall)} mm (minimum ${fmt(smallAuto)})`;
  prov["moon.big.R"] =
    ms.big.radius === "auto"
      ? `Big crescent back radius = max(clearance minimum ${fmt(minR(ms.big))}, 1.1 x small ${fmt(Rsmall)}) = ${fmt(Rbig)} mm`
      : `Big crescent back radius locked at ${fmt(Rbig)} mm (minimum ${fmt(minR(ms.big))})`;

  const crescents: ResolvedMoonCrescent[] = [];
  const ring0HW = new Map<number, JointHW>();
  const standInner: [number, number] = [0, 0];
  const armThickness: [number, number] = [6, 6];
  const geoms: { g: CrescentGeom; w: number }[] = [];

  for (const key of ["big", "small"] as const) {
    const spec = ms[key];
    const side: 1 | -1 = key === "big" ? bigSide : (-bigSide as 1 | -1);
    const R = key === "big" ? Rbig : Rsmall;
    const t = Math.max(spec.thicknessRatio * R, k.Lb + k.floorMin);
    const back = side > 0 ? 0 : Math.PI;
    const g = crescentGeom(R, t, spec.coverage, back, spec.tipWidth, spec.offset);
    geoms.push({ g, w });
    const aIn = g.innerAt(back) ?? R - t;
    const aOut = g.outerAt(back) ?? R;
    const id = `moon-${key}`;
    const jspec = crescentJointSpec(spec);

    // inner interface: crescent (parent) <-> ring 0 (child), ring 0 holds the bushing
    const inner = solveJointHardware(
      "captured",
      design.anchor.joint,
      { inner: aIn, outer: aOut, sagR: g.r },
      inp.ring0,
      k,
      lengths,
      1,
      proc.surfaceTol,
      proc.scaleTol,
      washerHalf,
    );
    const Rsi = aOut + inp.standGap;
    const nb = ms.standBushings;
    // outer interface: stand arm (parent, bushings) <-> crescent (child), collar outside the arm
    const outerAt = (ta: number) =>
      solveJointHardware("cantilever", jspec, { inner: Rsi, outer: Rsi + ta, sagR: 0 }, { inner: aIn, outer: aOut, sagR: 0 }, k, lengths, nb, proc.surfaceTol, proc.scaleTol, washerHalf, true, 1);
    // one pin through everything: tip in ring 0's bushing, end inside the collar
    const scf0 = inner.stations.childPadFace;
    const pinFor = (outer: JointHW) => {
      const tipMin = scf0 - k.Lb + k.tipGap;
      const tipMax = scf0 - 0.6 * k.Lb;
      const collar = outer.stations.collar!;
      const endMin = collar.from + 1.0;
      const endMax = collar.to;
      const lo = endMin - tipMax;
      const hi = endMax - tipMin;
      const L = snapPinLength(lengths, lo, hi, "closest", (lo + hi) / 2);
      const choice: PinChoice = {
        stockLength: L,
        requiredMin: lo,
        requiredMax: hi,
        ideal: (lo + hi) / 2,
        ok: L !== null,
        note:
          L !== null
            ? `Axle pin glued through the crescent's back: ${fmt(lo, 1)}–${fmt(hi, 1)} mm needed, stocked ${L} mm chosen.`
            : `Axle pin needs ${fmt(lo, 1)}–${fmt(hi, 1)} mm; no stocked length fits.`,
      };
      const Lp = L ?? (lo + hi) / 2;
      const end = Math.min(endMax, tipMax + Lp);
      return { choice, pin: { from: end - Lp, to: end, length: L ?? 0 } };
    };
    let ta = inp.lockedArmThickness ?? Math.max(6, nb * k.Lb + 1);
    let outer = outerAt(ta);
    let pin = pinFor(outer);
    for (let n = 0; inp.lockedArmThickness === null && n < 40 && !pin.choice.ok; n++) {
      ta += 0.5;
      outer = outerAt(ta);
      pin = pinFor(outer);
    }
    standInner[side < 0 ? 0 : 1] = Rsi;
    armThickness[side < 0 ? 0 : 1] = ta;

    ring0HW.set(side, {
      ...inner,
      stations: { ...inner.stations, pin: pin.pin, cap: null, parentBody: id, parentProtrusion: 0 },
      pin: pin.choice,
      protrusion: 0,
    });
    const pivot: PivotHardware = {
      ...outer.stations,
      pin: pin.pin,
      childPinHole: { from: aIn - inner.stations.parentPadH, to: aOut + outer.stations.childPadH },
      sign: side,
      dirParent: scale(axisW, side),
      dirChild: [side, 0, 0],
    };

    // ---- mass in the crescent's own frame
    const mat = MATERIALS[spec.material];
    const dens = mat.density * (mat.printed && proc.infill.shell > 0 ? fdmDensityFactor(t, w, proc.infill.shell, proc.infill.fraction) : 1);
    const body = extrudedMass(g.plan, -w / 2, w / 2, dens);
    const along = (s: number): Vec3 => [side * s, 0, 0];
    const pinMass = (design.hardware.pin.material === "brass" ? 8.5 : 7.9) * ((Math.PI * k.d ** 2) / 4) * (pin.pin.length / 1000);
    const items: MassProps[] = [body, pointMass(pinMass, along((pin.pin.from + pin.pin.to) / 2))];
    const pad = (h: number, r: number, at: number) => pointMass((dens * Math.PI * r * r * h) / 1000, along(at));
    if (inner.stations.parentPadH > 0) items.push(pad(inner.stations.parentPadH, inner.stations.parentPadR, aIn - inner.stations.parentPadH / 2));
    if (outer.stations.childPadH > 0) items.push(pad(outer.stations.childPadH, outer.stations.childPadR, aOut + outer.stations.childPadH / 2));
    const c = outer.stations.collar;
    if (c) items.push(pointMass((8.5 * Math.PI * (c.od ** 2 - k.d ** 2) * (c.to - c.from)) / 4 / 1000, along((c.from + c.to) / 2)));
    const mass = combineMass(items);

    // rest: a crescent's weight lies along its back direction (on the axis), so it stays where it is put
    const A = inp.anchorFrame;
    const rowZ: Vec3 = [A[6], A[7], A[8]];
    const cy = mass.c[1];
    const cz = mass.c[2];
    const off = Math.hypot(cy, cz);
    const free =
      off < 0.2 || spec.type === "fixed"
        ? spec.initialAngle * DEG
        : Math.atan2(-(rowZ[2] * cy - rowZ[1] * cz), -(rowZ[1] * cy + rowZ[2] * cz));
    // a limited crescent rests against the nearer stop when gravity pulls it past one
    const stop = spec.type === "limited" && spec.limits && spec.limits.min < spec.limits.max ? spec.limits : null;
    const restRad = stop ? clampAngle(free, stop.min * DEG, stop.max * DEG) : free;

    const prof = analyzeProfile({ section: { kind: "rectangular", fillet: 0, channelWidth: 0.4, channelDepth: 1 }, Ro: R, t, w, overhangLimitDeg: proc.overhangLimit });
    const ring: ResolvedRing = {
      index: -1,
      id,
      name: spec.name,
      profileKind: "rectangular",
      Ro: R,
      Ri: R - t,
      t,
      w,
      Rmid: R - t / 2,
      poly: prof.poly,
      zMin: -w / 2,
      zMax: w / 2,
      profileEnvelope: prof.envelope,
      envelope: prof.envelope,
      innerClearance: R - t,
      openingRadius: R - t,
      maxRadius: R,
      innerAtAxis: aIn,
      outerAtAxis: aOut,
      arc: { full: false, coverage: (2 * g.psiTip) / DEG, start: back - g.psiTip, end: back + g.psiTip, openingCenter: back + Math.PI, endStyle: "round" },
      bossR: k.bossR,
      minT: k.Lb + k.floorMin,
      minW: w,
      windows: [],
      densityFactor: dens / mat.density,
      mass: body,
      color: design.appearance.partColors[id] ?? (key === "big" ? "#d4a94f" : "#c9c4b8"),
      material: spec.material,
      counterweight: null,
      gapToChild: inp.gap,
      plan: g.plan,
      crescent: {
        back: back / DEG,
        e: g.e,
        r: g.r,
        psiTip: g.psiTip / DEG,
        tipWidth: g.tipWidth,
        valid: g.valid,
        note: g.note,
        thicknessAtPivots: [{ angle: back / DEG, thickness: aOut - aIn, role: "own" }],
      },
    };
    crescents.push({
      key,
      id,
      name: spec.name,
      side,
      ring,
      autoRadius: key === "big" ? bigAuto : smallAuto,
      pivot,
      pin: pin.choice,
      armThickness: ta,
      type: spec.type,
      limits: spec.type === "limited" && spec.limits ? spec.limits : null,
      initialAngle: spec.initialAngle,
      restAngle: restRad / DEG,
      mass,
      axialFloat: stack(outer.floatNominal, outer.floatStack),
      notes: [...inner.notes, ...outer.notes],
    });
    prov[`moon.${key}.pin`] = pin.choice.note;
    prov[`moon.${key}.arm`] =
      inp.lockedArmThickness === null
        ? `Stand arm on the ${side < 0 ? "-X" : "+X"} side: thinnest (>= ${fmt(Math.max(6, nb * k.Lb + 1), 1)} mm) that fits a stocked axle pin = ${fmt(ta)} mm`
        : `Stand arm thickness locked at ${fmt(ta)} mm`;
  }

  const clearance = coaxialClearance({ plan: geoms[0].g.plan, w: geoms[0].w }, { plan: geoms[1].g.plan, w: geoms[1].w });
  let sweepRadius = 0;
  for (const { g, w: ww } of geoms) for (const [, y] of g.plan) sweepRadius = Math.max(sweepRadius, Math.hypot(y, ww / 2));
  return { moon: { crescents, clearance, sweepRadius }, ring0HW, standInner, armThickness, prov };
}

/** Clamp an angle into [lo, hi] (radians, lo < hi), taking it the short way round to the nearer stop. */
function clampAngle(a: number, lo: number, hi: number): number {
  const mid = (lo + hi) / 2;
  const x = mid + Math.atan2(Math.sin(a - mid), Math.cos(a - mid));
  return Math.min(hi, Math.max(lo, x));
}
