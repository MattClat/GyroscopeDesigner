// Design schema: user intent only. Everything derived lives in ResolvedModel (engine/types.ts).
// Versioned with Zod so imported / shared designs are validated and migrated.
import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

const num = z.number().finite();
export const AutoNum = z.union([num, z.literal("auto")]);
export type Auto<T> = T | "auto";

/** Tolerance band. max = nominal + plus, min = nominal - minus (minus may be negative for bands above nominal). */
export const Tol = z.object({ nominal: num, plus: num, minus: num });
export type Tol = z.infer<typeof Tol>;

export const MaterialId = z.enum(["PLA", "PETG", "ASA", "PA12", "resin-tough", "Al-6061", "brass-360"]);
export type MaterialId = z.infer<typeof MaterialId>;

// ---------------------------------------------------------------- process

export const ProcessKind = z.enum(["fdm", "sla", "cnc", "sls"]);
export type ProcessKind = z.infer<typeof ProcessKind>;

export const ProcessProfile = z.object({
  id: z.string(),
  name: z.string(),
  kind: ProcessKind,
  /** Added to every modeled hole diameter in process-compensated geometry (printers print holes small). */
  holeCompXY: num,
  /** +/- on as-printed hole diameters, used in stack-ups. */
  holeTol: num,
  /** +/- on the position of a printed functional face (thrust pads, ring faces). */
  surfaceTol: num,
  /** +/- fractional scale error, correlated across all parts printed on the same machine. */
  scaleTol: num,
  /** Minimum wall around a bushing pocket or pin hole. */
  minWall: num,
  /** Pocket floor / lip allowance left behind a bushing. */
  floorMin: num,
  layerHeight: num,
  elephantFootChamfer: num,
  /** Max overhang measured from vertical, degrees. */
  overhangLimit: num,
  buildVolume: z.object({ x: num, y: num, z: num }),
  gapRange: z.tuple([num, num]),
  horizontalHoles: z.enum(["teardrop", "flat-top", "none"]),
  pocket: z.object({
    style: z.enum(["crush-ribs", "plain-press", "iso-fit"]),
    /** Diametral clearance of the pocket bore over bushing OD max (ribbed pockets). */
    boreClearance: num,
    ribCount: z.number().int(),
    ribTipWidth: num,
    /** Diametral interference at the rib tips against bushing OD nominal (or plain-press interference). */
    ribInterference: num,
  }),
  /** Slip fit of the pin in its through hole: clearance range over pin max. */
  slipFit: z.tuple([num, num]),
  /** Diametral interference for a pin pressed into a blind hole. */
  pinPress: num,
  /** Fraction of bushing interference that closes the bore (0.3 printed, 0.8 metal). */
  closureFactor: num,
  capInterference: num,
  infill: z.object({ shell: num, fraction: num }),
  calibration: z
    .object({
      printer: z.string(),
      material: z.string(),
      nozzle: num,
      date: z.string(),
      ribInterferenceBest: num.optional(),
      pinHoleOffsetBest: num.optional(),
    })
    .optional(),
});
export type ProcessProfile = z.infer<typeof ProcessProfile>;

// ---------------------------------------------------------------- hardware

export const BushingSpec = z.object({
  id: z.string(),
  label: z.string(),
  bore: Tol,
  od: Tol,
  length: Tol,
  chamferOD: num,
  chamferBore: num,
  type: z.enum(["plain", "flanged"]),
  flange: z.object({ od: num, thickness: num }).optional(),
  material: z.enum(["sintered-bronze", "brass", "PTFE", "other"]),
  oilImpregnated: z.boolean(),
  supplierUrl: z.string().optional(),
  unitCost: num.optional(),
  measured: z.boolean().default(false),
});
export type BushingSpec = z.infer<typeof BushingSpec>;

export const PinSpec = z.object({
  id: z.string(),
  label: z.string(),
  diameter: Tol,
  availableLengths: z.array(num),
  endChamfer: num,
  material: z.enum(["304-ss", "316-ss", "hardened-steel", "brass", "other"]),
  supplierUrl: z.string().optional(),
  unitCost: num.optional(),
  measured: z.boolean().default(false),
});
export type PinSpec = z.infer<typeof PinSpec>;

export const WasherSpec = z.object({
  id: z.string(),
  label: z.string(),
  id_: num, // inner diameter
  od: num,
  thickness: Tol,
  material: z.enum(["stainless", "brass", "PTFE"]),
  unitCost: num.optional(),
});
export type WasherSpec = z.infer<typeof WasherSpec>;

export const BallastSpec = z.object({
  kind: z.enum(["steel-balls", "m3-nuts", "lead-shot", "dense-infill"]),
  /** g/cm^3 of the ballast material */
  density: num,
  /** packing fraction in the pocket */
  packing: num,
});
export type BallastSpec = z.infer<typeof BallastSpec>;

export const HardwareSet = z.object({
  bushing: BushingSpec,
  pin: PinSpec,
  washer: WasherSpec,
  ballast: BallastSpec,
  /** Plan to ream every bushing after pressing; the running fit then uses the ream range. */
  ream: z.object({ enabled: z.boolean(), min: num, max: num }),
});
export type HardwareSet = z.infer<typeof HardwareSet>;

// ---------------------------------------------------------------- joints, rings

export const JointSpec = z.object({
  type: z.enum(["revolute", "fixed", "limited"]),
  axisAngleInParent: num,
  axisTiltOutOfPlane: num.default(0),
  /** "auto" derives the count from where both rings have material. Forcing 1 builds a cantilever joint. */
  pivotCount: z.union([z.literal("auto"), z.literal(1), z.literal(2)]).default("auto"),
  bushingSide: z.enum(["parent", "child", "both"]),
  pinRetention: z.enum(["press", "glue", "cap", "captured"]),
  thrust: z.enum(["boss-face", "washer", "none"]),
  axialFloat: num,
  limits: z.object({ min: num, max: num }).optional(),
  detents: z.array(num).optional(),
  initialAngle: num,
});
export type JointSpec = z.infer<typeof JointSpec>;

export const ProfileKind = z.enum(["spherical-band", "rectangular", "d-round", "flat-tube", "channel"]);
export type ProfileKind = z.infer<typeof ProfileKind>;

export const CrossSection = z.object({
  kind: ProfileKind,
  /** corner fillet radius for rectangular / channel */
  fillet: num,
  /** channel groove width as a fraction of axial width, and depth in mm */
  channelWidth: num,
  channelDepth: num,
});
export type CrossSection = z.infer<typeof CrossSection>;

export const ArcSpec = z.object({
  coverage: num,
  openingCenter: num,
  endStyle: z.enum(["round", "square", "chamfer", "taper", "finial"]),
  endMarginFromBoss: num,
  balance: z.enum(["natural", "counterweighted"]),
});
export type ArcSpec = z.infer<typeof ArcSpec>;

export const DecorationSpec = z.object({
  windows: z.object({
    enabled: z.boolean(),
    count: z.number().int(),
    /** angular width of each window, degrees */
    angularWidth: num,
    /** window height as a fraction of axial width */
    heightFraction: num,
  }),
  minLigament: num,
  pivotKeepOut: num,
});
export type DecorationSpec = z.infer<typeof DecorationSpec>;

/**
 * Crescent ("moon") ring: flat faces, outer edge concentric with the gyro center, inner edge an
 * offset circle, so the ring is thickest at its back and tapers to rounded tips.
 */
export const CrescentSpec = z.object({
  /** back (thickest) radial thickness as a fraction of the outer radius */
  thicknessRatio: num,
  /** angular span between the tips, degrees, measured at the outer edge */
  coverage: num,
  /** direction of the back in the ring's local frame (0 = own pivot axis); auto picks the best pin layout */
  backAngle: AutoNum,
  /** minimum tip width; tips are truncated where the crescent gets thinner and rounded */
  tipWidth: num,
  /**
   * Outer radius as a fraction of the parent ring's. "auto" nests it inside the parent's thickest point so
   * it can spin 360°; a larger value pushes it out into the parent's opening, which needs a limited swing.
   */
  sizeToParent: AutoNum.default("auto"),
  /**
   * Shift of the crescent's outer circle toward its back, as a fraction of its outer radius. The back moves
   * out while the parts on the pivot axis (pins, tips) stay tucked in: an eccentric moon.
   */
  offset: num.default(0),
});
export type CrescentSpec = z.infer<typeof CrescentSpec>;

export const DEFAULT_CRESCENT: CrescentSpec = { thicknessRatio: 0.28, coverage: 250, backAngle: "auto", tipWidth: 2, sizeToParent: "auto", offset: 0 };

export const RingSpec = z.object({
  id: z.string(),
  name: z.string(),
  shape: z.enum(["annulus", "crescent"]).default("annulus"),
  crescent: CrescentSpec.default(DEFAULT_CRESCENT),
  profile: CrossSection,
  radialThickness: AutoNum,
  axialWidth: AutoNum,
  gapToChild: AutoNum,
  joint: JointSpec,
  arc: ArcSpec,
  decoration: DecorationSpec.optional(),
  material: MaterialId,
});
export type RingSpec = z.infer<typeof RingSpec>;

// ---------------------------------------------------------------- platform, anchor, stand

export const PlatformSpec = z.object({
  ballDiameter: num,
  ballMaxDiameter: num,
  ballClearance: num,
  ballMass: num,
  placement: z.enum(["ball-centered", "seat-centered"]),
  seat: z.enum(["ring", "cup", "double-cup", "tripod", "caged"]),
  /** Contact angle from the bottom of the ball, degrees; equals the tilt at which the ball rolls out. */
  seatContactAngle: num,
  mount: z.enum(["spokes-to-inner-ring", "joint", "stem"]),
  spokeCount: z.number().int(),
  spokeWidth: num,
  joint: JointSpec,
  ballast: z.object({
    enabled: z.boolean(),
    offsetBelowCenter: AutoNum,
    mass: AutoNum,
    /** pendulum period the auto ballast aims for, seconds */
    targetPeriod: num,
  }),
  material: MaterialId,
});
export type PlatformSpec = z.infer<typeof PlatformSpec>;

export const AnchorStyle = z.enum([
  "side-trunnion",
  "center-vertical",
  "bottom-spindle",
  "tilted-axis",
  "side-cantilever",
  "fixed-outer",
  "pendant",
  "wall-mount",
  "double-meridian",
]);
export type AnchorStyle = z.infer<typeof AnchorStyle>;

export const AnchorSpec = z.object({
  style: AnchorStyle,
  axisAngle: num,
  tilt: num,
  joint: JointSpec,
  /** Heavier hardware on the stand pivots: two bushings stacked. Forced on single-pivot anchors. */
  stackedBushings: z.boolean(),
});
export type AnchorSpec = z.infer<typeof AnchorSpec>;

export const StandKind = z.enum([
  "u-yoke",
  "fork-pedestal",
  "c-meridian",
  "full-meridian",
  "pedestal-post",
  "l-arm",
  "hanger",
  "wall-plate",
  "legs",
  "twin-l-arms",
]);
export type StandKind = z.infer<typeof StandKind>;

export const StandSpec = z.object({
  kind: z.union([StandKind, z.literal("auto")]),
  armThickness: AutoNum,
  armWidth: AutoNum,
  standGap: AutoNum,
  meridianArc: num,
  pedestalHeight: AutoNum,
  base: z.object({
    shape: z.enum(["round", "square", "hexagon"]),
    diameter: AutoNum,
    height: num,
    chamfer: num,
    feetRecesses: z.boolean(),
    ballastCavity: z.boolean(),
    nameplate: z.string(),
  }),
  rotatingBase: z.boolean(),
  material: MaterialId,
});
export type StandSpec = z.infer<typeof StandSpec>;

export const SimParams = z.object({
  muRadial: num,
  muThrust: num,
  viscous: num,
  stictionBand: num,
  substepHz: num,
  /** Platform tilt the ball must survive (PHY-02), degrees */
  expectedMaxTilt: num,
  shockFactor: num,
});
export type SimParams = z.infer<typeof SimParams>;

export const AppearanceSpec = z.object({
  partColors: z.record(z.string()),
  amsSlots: z.record(z.number().int()),
  hardwareColor: z.string(),
});
export type AppearanceSpec = z.infer<typeof AppearanceSpec>;

export const LayoutParams = z.object({
  sizingMode: z.enum(["outside-in", "inside-out"]),
  outerDiameter: AutoNum,
  defaultRadialGap: num,
  centerHeight: AutoNum,
});
export type LayoutParams = z.infer<typeof LayoutParams>;

export const DrcOverride = z.object({
  key: z.string(),
  acknowledgement: z.string(),
  date: z.string(),
});
export type DrcOverride = z.infer<typeof DrcOverride>;

/**
 * One of the two moon crescents mounted on the anchor (red) axis. It is pinned at its back: a single pin,
 * glued through the crescent's back, turns in the stand arm's bushing on the outside and carries the
 * first inner gimbal ring's bushing on the inside.
 */
export const MoonCrescentSpec = z.object({
  name: z.string(),
  /** outer radius at the back (farthest point from the center); auto = just clears the inner gimbal */
  radius: AutoNum,
  thicknessRatio: num,
  coverage: num,
  offset: num,
  tipWidth: num,
  type: z.enum(["revolute", "limited", "fixed"]),
  limits: z.object({ min: num, max: num }).optional(),
  initialAngle: num,
  axialFloat: num,
  material: MaterialId,
});
export type MoonCrescentSpec = z.infer<typeof MoonCrescentSpec>;

/** Two crescents turning independently on the anchor axis, with the gimbal rings inside them. */
export const MoonSpec = z.object({
  enabled: z.boolean(),
  big: MoonCrescentSpec,
  small: MoonCrescentSpec,
  /** which side of the axis the big crescent's back sits on (the small one takes the other) */
  bigSide: z.enum(["-X", "+X"]),
  /** bushings per stand-arm pivot */
  standBushings: z.union([z.literal(1), z.literal(2)]),
});
export type MoonSpec = z.infer<typeof MoonSpec>;

export const GyroDesign = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  meta: z.object({
    name: z.string(),
    notes: z.string().optional(),
    created: z.string(),
    modified: z.string(),
  }),
  units: z.literal("mm"),
  process: ProcessProfile,
  hardware: HardwareSet,
  layout: LayoutParams,
  rings: z.array(RingSpec),
  platform: PlatformSpec,
  anchor: AnchorSpec,
  stand: StandSpec,
  moon: MoonSpec.optional(),
  simulation: SimParams,
  appearance: AppearanceSpec,
  drcOverrides: z.array(DrcOverride),
});
export type GyroDesign = z.infer<typeof GyroDesign>;

/** Migrate any older design JSON to the current schema, then validate. */
export function migrateDesign(raw: unknown): GyroDesign {
  const obj = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>;
  if (!obj || typeof obj !== "object") throw new Error("Design file is not a JSON object");
  const v = obj.schemaVersion;
  if (v === undefined) throw new Error("Missing schemaVersion");
  if (typeof v !== "number" || v > SCHEMA_VERSION)
    throw new Error(`Design schema v${String(v)} is newer than this app supports (v${SCHEMA_VERSION})`);
  // v1 is current; future migrations chain here: if (v === 1) obj = v1to2(obj) ...
  return GyroDesign.parse(obj);
}

export const MAX_RINGS = 5;
export const MIN_RINGS = 1;
