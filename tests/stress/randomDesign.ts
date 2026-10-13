// Random designs for the stress tests: a preset plus a few random edits, reproducible from a seed.
import { defaultRing } from "../../src/model/defaults";
import { PRESETS } from "../../src/model/presets";
import type { GyroDesign } from "../../src/model/schema";

/** Small deterministic random generator (SEED env var picks the sequence). */
export function seeded(seed = Number(process.env.SEED ?? 12345)) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
}

/** A random design: a random preset with random edits. */
export function randomDesign(rnd: () => number): { design: GyroDesign; log: string[] } {
  const pre = PRESETS[Math.floor(rnd() * PRESETS.length)];
  const design = structuredClone(pre.make());
  return { design, log: [pre.id, ...mutate(design, rnd)] };
}


/** Apply 1-6 random edits (the kind a user can make in the UI); returns a log of what changed. */
export function mutate(d: GyroDesign, rnd: () => number) {
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  const range = (a: number, b: number) => a + rnd() * (b - a);
  const nMut = 1 + Math.floor(rnd() * 6);
  const ops: (() => string)[] = [
    () => { d.platform.seat = pick(["ring", "cup", "double-cup", "tripod", "caged"] as const); return "seat " + d.platform.seat; },
    () => { d.platform.mount = pick(["spokes-to-inner-ring", "joint", "stem"] as const); return "mount " + d.platform.mount; },
    () => { d.platform.placement = pick(["ball-centered", "seat-centered"] as const); return "placement"; },
    () => { d.platform.seatContactAngle = range(5, 85); return "contact " + d.platform.seatContactAngle; },
    () => { d.platform.spokeCount = 1 + Math.floor(rnd() * 5); return "spokes"; },
    () => { d.platform.ballast.enabled = rnd() < 0.5; return "ballast"; },
    () => { d.platform.ballast.mass = rnd() < 0.5 ? "auto" : range(0, 80); return "ballast mass"; },
    () => { d.anchor.style = pick(["side-trunnion", "center-vertical", "bottom-spindle", "tilted-axis", "side-cantilever", "fixed-outer", "pendant", "wall-mount", "double-meridian"] as const); return "anchor " + d.anchor.style; },
    () => { d.anchor.tilt = range(-30, 30); return "tilt"; },
    () => { d.anchor.stackedBushings = rnd() < 0.5; return "stacked"; },
    () => { d.stand.kind = pick(["auto", "u-yoke", "fork-pedestal", "c-meridian", "full-meridian", "pedestal-post", "l-arm", "hanger", "wall-plate", "legs", "twin-l-arms"] as const); return "stand " + d.stand.kind; },
    () => { d.layout.sizingMode = pick(["outside-in", "inside-out"] as const); d.layout.outerDiameter = rnd() < 0.5 ? "auto" : range(60, 300); return "sizing " + d.layout.sizingMode + " " + d.layout.outerDiameter; },
    () => { if (d.rings.length < 5) d.rings.push(defaultRing(d.rings.length)); return "add ring"; },
    () => { if (d.rings.length > 1) d.rings.pop(); return "drop ring"; },
    () => { const r = pick(d.rings); r.profile.kind = pick(["spherical-band", "rectangular", "d-round", "flat-tube", "channel"] as const); return "profile " + r.profile.kind; },
    () => { const r = pick(d.rings); r.arc.coverage = rnd() < 0.5 ? 360 : range(30, 359); return "coverage " + r.arc.coverage; },
    () => { const r = pick(d.rings); r.shape = pick(["annulus", "crescent"] as const); return "shape " + r.shape; },
    () => { const r = pick(d.rings); r.joint.type = pick(["revolute", "fixed", "limited"] as const); if (r.joint.type === "limited") r.joint.limits = { min: range(-90, 0), max: range(0, 90) }; return "jtype " + r.joint.type; },
    () => { const r = pick(d.rings); r.joint.initialAngle = range(-180, 180); return "init angle"; },
    () => { const r = pick(d.rings); r.joint.axisAngleInParent = range(0, 180); return "axis angle " + r.joint.axisAngleInParent; },
    () => { const r = pick(d.rings); r.joint.pivotCount = pick(["auto", 1, 2] as const); return "pivots " + r.joint.pivotCount; },
    () => { const r = pick(d.rings); r.joint.bushingSide = pick(["parent", "child", "both"] as const); return "bside " + r.joint.bushingSide; },
    () => { const r = pick(d.rings); r.joint.thrust = pick(["boss-face", "washer", "none"] as const); return "thrust " + r.joint.thrust; },
    () => { const r = pick(d.rings); r.radialThickness = rnd() < 0.5 ? "auto" : range(1, 20); return "t " + r.radialThickness; },
    () => { const r = pick(d.rings); r.axialWidth = rnd() < 0.5 ? "auto" : range(1, 30); return "w " + r.axialWidth; },
    () => { const r = pick(d.rings); r.gapToChild = rnd() < 0.5 ? "auto" : range(0, 15); return "gap " + r.gapToChild; },
    () => { const r = pick(d.rings); r.crescent.coverage = range(60, 340); r.crescent.thicknessRatio = range(0.05, 0.6); return "cres"; },
    () => { const r = pick(d.rings); r.crescent.offset = range(0, 0.3); r.crescent.sizeToParent = rnd() < 0.5 ? "auto" : range(0.5, 1.1); return "cres offs"; },
    () => { const r = pick(d.rings); r.decoration = { windows: { enabled: true, count: 1 + Math.floor(rnd() * 8), angularWidth: range(5, 40), heightFraction: range(0, 1) } } as never; return "windows"; },
    () => { const r = pick(d.rings); r.arc.balance = pick(["natural", "counterweighted"] as const); r.arc.endStyle = pick(["round", "square"] as const); return "arc bal"; },
    () => { if (d.moon) { d.moon.enabled = rnd() < 0.5; } return "moon"; },
    () => { d.platform.joint.type = pick(["revolute", "fixed", "limited"] as const); if (d.platform.joint.type === "limited") d.platform.joint.limits = { min: -30, max: 30 }; return "pjoint"; },
    () => { d.anchor.joint.type = pick(["revolute", "fixed", "limited"] as const); if (d.anchor.joint.type === "limited") d.anchor.joint.limits = { min: -45, max: 10 }; return "ajoint"; },
  ];
  const log: string[] = [];
  for (let i = 0; i < nMut; i++) log.push(pick(ops)());
  return log;
}

