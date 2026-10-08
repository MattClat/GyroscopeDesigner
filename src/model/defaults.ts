// Built-in libraries (materials, process profiles, hardware) and the default design factory.
import type {
  AnchorSpec,
  ArcSpec,
  BushingSpec,
  CrossSection,
  GyroDesign,
  MoonCrescentSpec,
  MoonSpec,
  HardwareSet,
  JointSpec,
  MaterialId,
  PinSpec,
  PlatformSpec,
  ProcessProfile,
  RingSpec,
  StandSpec,
  WasherSpec,
} from "./schema";
import { DEFAULT_CRESCENT, SCHEMA_VERSION } from "./schema";

// ---------------------------------------------------------------- materials

export interface MaterialProps {
  label: string;
  /** g/cm^3 */
  density: number;
  /** Young's modulus, MPa */
  E: number;
  /** Allowable long-term bearing / edge pressure for a printed or machined housing, MPa */
  allowPressure: number;
  creepWarning?: string;
  printed: boolean;
}

export const MATERIALS: Record<MaterialId, MaterialProps> = {
  PLA: {
    label: "PLA",
    density: 1.24,
    E: 3500,
    allowPressure: 8,
    creepWarning: "PLA creeps under constant load at room temperature; PETG or ASA recommended for permanent display.",
    printed: true,
  },
  PETG: { label: "PETG", density: 1.27, E: 2100, allowPressure: 7, printed: true },
  ASA: { label: "ASA", density: 1.07, E: 2000, allowPressure: 7, printed: true },
  PA12: { label: "PA12 (SLS/MJF)", density: 1.01, E: 1700, allowPressure: 6, printed: true },
  "resin-tough": { label: "Tough resin", density: 1.15, E: 2000, allowPressure: 6, printed: true },
  "Al-6061": { label: "Aluminum 6061", density: 2.7, E: 69000, allowPressure: 80, printed: false },
  "brass-360": { label: "Brass C360", density: 8.5, E: 97000, allowPressure: 100, printed: false },
};

export const HARDWARE_DENSITY = {
  "sintered-bronze": 6.6,
  brass: 8.5,
  PTFE: 2.2,
  other: 7.8,
  "304-ss": 7.9,
  "316-ss": 8.0,
  "hardened-steel": 7.85,
  stainless: 7.9,
} as const;

/** Allowable static bearing pressure on the bushing, MPa */
export const BUSHING_ALLOW_PRESSURE: Record<BushingSpec["material"], number> = {
  "sintered-bronze": 14,
  brass: 20,
  PTFE: 5,
  other: 10,
};

/** Yield strength of pin materials, MPa */
export const PIN_YIELD: Record<PinSpec["material"], number> = {
  "304-ss": 215,
  "316-ss": 205,
  "hardened-steel": 1200,
  brass: 300,
  other: 200,
};

// ---------------------------------------------------------------- process profiles

export const PROCESS_PROFILES: ProcessProfile[] = [
  {
    id: "fdm-h2d-petg",
    name: "FDM · Bambu H2D class · PETG 0.4 mm",
    kind: "fdm",
    holeCompXY: 0.1,
    holeTol: 0.05,
    surfaceTol: 0.035,
    scaleTol: 0.002,
    minWall: 1.6,
    floorMin: 0.6,
    layerHeight: 0.2,
    elephantFootChamfer: 0.3,
    overhangLimit: 50,
    buildVolume: { x: 325, y: 320, z: 325 },
    gapRange: [1.0, 2.0],
    horizontalHoles: "teardrop",
    pocket: { style: "crush-ribs", boreClearance: 0.1, ribCount: 5, ribTipWidth: 0.4, ribInterference: 0.15 },
    slipFit: [0.05, 0.1],
    pinPress: 0.1,
    closureFactor: 0.3,
    capInterference: 0.1,
    infill: { shell: 1.2, fraction: 0.25 },
  },
  {
    id: "fdm-h2d-pla",
    name: "FDM · Bambu H2D class · PLA 0.4 mm",
    kind: "fdm",
    holeCompXY: 0.1,
    holeTol: 0.05,
    surfaceTol: 0.035,
    scaleTol: 0.002,
    minWall: 1.6,
    floorMin: 0.6,
    layerHeight: 0.2,
    elephantFootChamfer: 0.3,
    overhangLimit: 50,
    buildVolume: { x: 325, y: 320, z: 325 },
    gapRange: [1.0, 2.0],
    horizontalHoles: "teardrop",
    pocket: { style: "crush-ribs", boreClearance: 0.1, ribCount: 5, ribTipWidth: 0.4, ribInterference: 0.15 },
    slipFit: [0.05, 0.1],
    pinPress: 0.1,
    closureFactor: 0.3,
    capInterference: 0.1,
    infill: { shell: 1.2, fraction: 0.25 },
  },
  {
    id: "sla-tough",
    name: "Resin (SLA/MSLA) · tough resin",
    kind: "sla",
    holeCompXY: 0.05,
    holeTol: 0.03,
    surfaceTol: 0.03,
    scaleTol: 0.002,
    minWall: 1.2,
    floorMin: 0.5,
    layerHeight: 0.05,
    elephantFootChamfer: 0,
    overhangLimit: 30,
    buildVolume: { x: 200, y: 125, z: 210 },
    gapRange: [0.5, 1.0],
    horizontalHoles: "none",
    pocket: { style: "plain-press", boreClearance: 0, ribCount: 0, ribTipWidth: 0, ribInterference: 0.04 },
    slipFit: [0.03, 0.08],
    pinPress: 0.05,
    closureFactor: 0.3,
    capInterference: 0.05,
    infill: { shell: 0, fraction: 1 },
  },
  {
    id: "cnc-al",
    name: "CNC · aluminum 6061",
    kind: "cnc",
    holeCompXY: 0,
    holeTol: 0.006,
    surfaceTol: 0.02,
    scaleTol: 0.0002,
    minWall: 1.0,
    floorMin: 0.5,
    layerHeight: 0,
    elephantFootChamfer: 0,
    overhangLimit: 90,
    buildVolume: { x: 400, y: 300, z: 150 },
    gapRange: [0.5, 1.0],
    horizontalHoles: "none",
    pocket: { style: "iso-fit", boreClearance: 0, ribCount: 0, ribTipWidth: 0, ribInterference: 0.02 },
    slipFit: [0.01, 0.03],
    pinPress: 0.01,
    closureFactor: 0.8,
    capInterference: 0.02,
    infill: { shell: 0, fraction: 1 },
  },
  {
    id: "sls-pa12",
    name: "SLS / MJF · PA12",
    kind: "sls",
    holeCompXY: 0.15,
    holeTol: 0.1,
    surfaceTol: 0.08,
    scaleTol: 0.003,
    minWall: 1.5,
    floorMin: 0.8,
    layerHeight: 0.1,
    elephantFootChamfer: 0,
    overhangLimit: 90,
    buildVolume: { x: 340, y: 340, z: 380 },
    gapRange: [1.2, 2.5],
    horizontalHoles: "none",
    pocket: { style: "crush-ribs", boreClearance: 0.15, ribCount: 5, ribTipWidth: 0.5, ribInterference: 0.2 },
    slipFit: [0.08, 0.15],
    pinPress: 0.12,
    closureFactor: 0.3,
    capInterference: 0.1,
    infill: { shell: 0, fraction: 1 },
  },
];

export const defaultMaterialForProcess = (kind: ProcessProfile["kind"]): MaterialId =>
  kind === "cnc" ? "Al-6061" : kind === "sla" ? "resin-tough" : kind === "sls" ? "PA12" : "PETG";

// ---------------------------------------------------------------- hardware

export const DEFAULT_BUSHING: BushingSpec = {
  id: "bush-sb-3x5x4",
  label: "Sintered bronze 3 x 5 x 4 mm, plain",
  // As-supplied sintered bores run slightly large so they close toward size when pressed.
  bore: { nominal: 3.0, plus: 0.03, minus: -0.015 },
  od: { nominal: 5.0, plus: 0.023, minus: -0.015 },
  length: { nominal: 4.0, plus: 0.1, minus: 0.1 },
  chamferOD: 0.3,
  chamferBore: 0.2,
  type: "plain",
  material: "sintered-bronze",
  oilImpregnated: true,
  unitCost: 0.25,
  measured: false,
};

export const FLANGED_BUSHING: BushingSpec = {
  id: "bush-sb-3x5x6-fl",
  label: "Sintered bronze 3 x 5 x 6 mm, flanged 8 x 1",
  bore: { nominal: 3.0, plus: 0.03, minus: -0.015 },
  od: { nominal: 5.0, plus: 0.023, minus: -0.015 },
  length: { nominal: 6.0, plus: 0.1, minus: 0.1 },
  chamferOD: 0.3,
  chamferBore: 0.2,
  type: "flanged",
  flange: { od: 8, thickness: 1 },
  material: "sintered-bronze",
  oilImpregnated: true,
  unitCost: 0.4,
  measured: false,
};

export const DEFAULT_PIN: PinSpec = {
  id: "pin-304-3-h6",
  label: "304 stainless dowel 3 mm (h6)",
  diameter: { nominal: 3.0, plus: 0, minus: 0.006 },
  // common 3 mm dowel stock (longer sizes carry the moon crescents' axle pins)
  availableLengths: [4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 25, 26, 28, 30, 32, 35, 36, 40],
  endChamfer: 0.3,
  material: "304-ss",
  unitCost: 0.12,
  measured: false,
};

export const M6_PIN: PinSpec = {
  ...DEFAULT_PIN,
  id: "pin-304-3-m6",
  label: "304 stainless dowel 3 mm (m6, ground over)",
  diameter: { nominal: 3.0, plus: 0.008, minus: -0.002 },
};

export const DEFAULT_WASHER: WasherSpec = {
  id: "washer-m3-ss",
  label: "M3 flat washer 3.2 x 7 x 0.5 stainless",
  id_: 3.2,
  od: 7,
  thickness: { nominal: 0.5, plus: 0.03, minus: 0.03 },
  material: "stainless",
  unitCost: 0.03,
};

export const HARDWARE_LIBRARY = {
  bushings: [DEFAULT_BUSHING, FLANGED_BUSHING],
  pins: [DEFAULT_PIN, M6_PIN],
  washers: [
    DEFAULT_WASHER,
    { ...DEFAULT_WASHER, id: "washer-m3-ptfe", label: "PTFE washer 3.2 x 7 x 0.5", material: "PTFE" as const },
    { ...DEFAULT_WASHER, id: "washer-m3-brass", label: "Brass washer 3.2 x 7 x 0.5", material: "brass" as const },
  ],
};

export function defaultHardware(): HardwareSet {
  return {
    bushing: structuredClone(DEFAULT_BUSHING),
    pin: structuredClone(DEFAULT_PIN),
    washer: structuredClone(DEFAULT_WASHER),
    ballast: { kind: "steel-balls", density: 7.85, packing: 0.6 },
    ream: { enabled: false, min: 3.01, max: 3.02 },
  };
}

// ---------------------------------------------------------------- design parts

export function defaultJoint(over: Partial<JointSpec> = {}): JointSpec {
  return {
    type: "revolute",
    axisAngleInParent: 90,
    axisTiltOutOfPlane: 0,
    pivotCount: "auto",
    bushingSide: "child",
    pinRetention: "captured",
    thrust: "boss-face",
    axialFloat: 0.3,
    initialAngle: 0,
    ...over,
  };
}

export const defaultProfile = (kind: CrossSection["kind"] = "spherical-band"): CrossSection => ({
  kind,
  fillet: 1.0,
  channelWidth: 0.4,
  channelDepth: 1.0,
});

export const defaultArc = (): ArcSpec => ({
  coverage: 360,
  openingCenter: 90,
  endStyle: "round",
  endMarginFromBoss: 3,
  balance: "natural",
});

let idCounter = 0;
export function newId(prefix: string) {
  idCounter += 1;
  return `${prefix}-${Date.now().toString(36)}${idCounter.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

export const RING_PALETTE = ["#c8893a", "#3f7cac", "#8c5fa8", "#4f9a6a", "#b5484d"];

export function defaultRing(index: number, over: Partial<RingSpec> = {}): RingSpec {
  return {
    id: newId("ring"),
    name: `Ring ${index}`,
    shape: "annulus",
    crescent: { ...DEFAULT_CRESCENT },
    profile: defaultProfile(),
    radialThickness: "auto",
    axialWidth: "auto",
    gapToChild: "auto",
    joint: defaultJoint(),
    arc: defaultArc(),
    material: "PETG",
    ...over,
  };
}

export function defaultPlatform(): PlatformSpec {
  return {
    ballDiameter: 40.0,
    ballMaxDiameter: 40.6,
    ballClearance: 0.3,
    ballMass: 2.7,
    placement: "ball-centered",
    seat: "ring",
    seatContactAngle: 48,
    mount: "spokes-to-inner-ring",
    spokeCount: 3,
    spokeWidth: 3,
    joint: defaultJoint(),
    ballast: { enabled: true, offsetBelowCenter: "auto", mass: "auto", targetPeriod: 1.25 },
    material: "PETG",
  };
}

export function defaultAnchor(over: Partial<AnchorSpec> = {}): AnchorSpec {
  return {
    style: "side-trunnion",
    axisAngle: 0,
    tilt: 0,
    joint: defaultJoint({ axisAngleInParent: 0 }),
    stackedBushings: false,
    ...over,
  };
}

export function defaultStand(): StandSpec {
  return {
    kind: "auto",
    armThickness: "auto",
    armWidth: "auto",
    standGap: "auto",
    meridianArc: 240,
    pedestalHeight: "auto",
    base: {
      shape: "round",
      diameter: "auto",
      height: 12,
      chamfer: 1.5,
      feetRecesses: true,
      ballastCavity: false,
      nameplate: "",
    },
    rotatingBase: false,
    material: "PETG",
  };
}

export function defaultMoon(): MoonSpec {
  const c = (name: string, thicknessRatio: number, coverage: number, offset: number): MoonCrescentSpec => ({
    name,
    radius: "auto",
    thicknessRatio,
    coverage,
    offset,
    tipWidth: 2,
    type: "revolute",
    initialAngle: 0,
    axialFloat: 0.3,
    material: "PETG",
  });
  return {
    enabled: false,
    big: c("Big crescent", 0.28, 200, 0),
    small: c("Small crescent", 0.28, 160, 0),
    bigSide: "-X",
    // each crescent hangs off a single pin in its arm: two stacked bushings take the moment
    standBushings: 2,
  };
}

export function createDesign(ringCount = 3, name = "Untitled gyroscope"): GyroDesign {
  const now = new Date().toISOString();
  const rings = Array.from({ length: ringCount }, (_, i) => defaultRing(i));
  const partColors: Record<string, string> = { stand: "#5b5f66", platform: "#d9d4c7", ball: "#f4f1ea" };
  rings.forEach((r, i) => (partColors[r.id] = RING_PALETTE[i % RING_PALETTE.length]));
  return {
    schemaVersion: SCHEMA_VERSION,
    meta: { name, created: now, modified: now },
    units: "mm",
    process: structuredClone(PROCESS_PROFILES[0]),
    hardware: defaultHardware(),
    layout: { sizingMode: "inside-out", outerDiameter: "auto", defaultRadialGap: 1.5, centerHeight: "auto" },
    rings,
    platform: defaultPlatform(),
    anchor: defaultAnchor(),
    stand: defaultStand(),
    simulation: {
      muRadial: 0.1,
      muThrust: 0.25,
      viscous: 2e-5,
      stictionBand: 0.02,
      substepHz: 1000,
      expectedMaxTilt: 30,
      shockFactor: 3,
    },
    appearance: { partColors, amsSlots: {}, hardwareColor: "#b08d57" },
    drcOverrides: [],
  };
}
