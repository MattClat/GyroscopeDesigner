// ResolvedModel: every derived dimension, never saved. Each value the UI shows carries provenance.
import type { GyroDesign, ProfileKind, StandKind } from "../model/schema";
import type { P2 } from "./profiles";
import type { Mat3, Vec3 } from "./vec";

export interface MassProps {
  /** grams */
  m: number;
  /** center of mass, mm, in the body's frame */
  c: Vec3;
  /** inertia tensor about the center of mass, g*mm^2, in the body's frame */
  I: Mat3;
}

export type JointConfig =
  | "captured"
  | "glued-pin"
  | "double-bushing"
  | "pin-in-child"
  | "cantilever"
  | "frame"
  | "none";

export interface Range {
  min: number;
  max: number;
}

export interface StackContributor {
  name: string;
  /** +/- contribution to the result (sensitivity x half tolerance) */
  halfRange: number;
}

export interface StackResult {
  nominal: number;
  worstMin: number;
  worstMax: number;
  rssMin: number;
  rssMax: number;
  contributors: StackContributor[];
}

export interface PivotHardware {
  sign: 1 | -1;
  /** the body physically holding the parent-side features when it isn't the kinematic parent (moon crescents) */
  parentBody?: string;
  /** Unit direction of this pivot from the center, in the parent body's frame. */
  dirParent: Vec3;
  /** Same direction in the child body's frame (always +/-X). */
  dirChild: Vec3;
  /** Axial stations measured from the center along dir (mm). */
  parentInner: number;
  parentOuter: number;
  childInner: number;
  childOuter: number;
  parentPadH: number;
  childPadH: number;
  parentPadFace: number;
  childPadFace: number;
  parentPadR: number;
  childPadR: number;
  washer: { from: number; to: number } | null;
  /** Each bushing occupies [from, to] along dir; owner tells which body holds it. */
  bushings: { owner: "parent" | "child"; from: number; to: number }[];
  pin: { from: number; to: number; length: number };
  /** Blind pocket floor in the child (captured / glued / double) */
  floorThickness: number | null;
  cap: { from: number; to: number; diameter: number } | null;
  collar: { from: number; to: number; od: number } | null;
  /** Radial hub on the parent when bushings run past its outer face */
  hub: { from: number; to: number; radius: number } | null;
  /** Things sticking out beyond the parent's outer face at this pivot (counts toward its envelope) */
  parentProtrusion: number;
  /** Blind pin hole in the child (pin-in-child / cantilever) */
  childPinHole: { from: number; to: number } | null;
}

export interface PinChoice {
  stockLength: number | null;
  requiredMin: number;
  requiredMax: number;
  ideal: number;
  ok: boolean;
  note: string;
}

export interface ResolvedJoint {
  /** child body index (ring index, or N for a jointed platform) */
  index: number;
  key: string;
  parent: number; // -1 = stand
  child: number;
  label: string;
  type: "revolute" | "fixed" | "limited";
  config: JointConfig;
  axisParent: Vec3;
  /** child frame at zero joint angle, in the parent frame (columns = child X,Y,Z) */
  frameInParent: Mat3;
  pivotSignsKept: (1 | -1)[];
  pivotSignsLost: { sign: 1 | -1; reason: string }[];
  pivotCount: number;
  pivots: PivotHardware[];
  axialGapAtAxis: number;
  faceGap: number;
  padsFit: boolean;
  pin: PinChoice;
  axialFloat: StackResult;
  envelopeClearance: StackResult;
  limits: { min: number; max: number } | null;
  initialAngle: number;
  bushingsPerPivot: number;
  washersPerPivot: number;
  notes: string[];
}

export interface ArcResolved {
  full: boolean;
  coverage: number;
  /** material spans [start, end] radians in the ring's local frame (end > start), or full */
  start: number;
  end: number;
  openingCenter: number;
  endStyle: string;
}

export interface WindowCut {
  center: number; // radians
  halfAngle: number;
  zMin: number;
  zMax: number;
}

export interface ResolvedRing {
  index: number;
  id: string;
  name: string;
  profileKind: ProfileKind;
  Ro: number;
  Ri: number;
  t: number;
  w: number;
  Rmid: number;
  poly: P2[];
  zMin: number;
  zMax: number;
  profileEnvelope: number;
  envelope: number;
  innerClearance: number;
  openingRadius: number;
  maxRadius: number;
  innerAtAxis: number;
  outerAtAxis: number;
  arc: ArcResolved;
  bossR: number;
  minT: number;
  minW: number;
  windows: WindowCut[];
  densityFactor: number;
  mass: MassProps;
  color: string;
  material: string;
  counterweight: { mass: number; pos: Vec3 } | null;
  gapToChild: number;
  /** crescent rings: plan outline (x, y) extruded between zMin and zMax; null for revolved rings */
  plan: P2[] | null;
  crescent: {
    back: number; // degrees, ring-local direction of the thickest point
    e: number;
    r: number;
    psiTip: number; // degrees from the back to each tip
    tipWidth: number;
    valid: boolean;
    note: string;
    thicknessAtPivots: { angle: number; thickness: number; role: "own" | "child" }[];
  } | null;
}

/** Wall pieces of a cup seat: (r, polar angle from the bottom pole) profiles revolved about "up". */
export interface ShellPiece {
  /** closed profile; consecutive vertices at the same r are joined by an arc about the ball center, others by a line */
  pts: [number, number][];
  /** azimuth range about up, from e1 (radians); null = full turn */
  phi: [number, number] | null;
  /** printed part it belongs to: the platform, or the top cup of a double cup */
  part: "platform" | "top";
  name: string;
}

export interface CupShell {
  /** ball design radius (inner wall radius) and wall thickness */
  Rd: number;
  t: number;
  /** polar angle each cup covers from its pole (radians) */
  beta: number;
  /** double cup: the cup repeated upside down above the ball */
  top: boolean;
  pieces: ShellPiece[];
}

/** Spoke / arm rod; `top` marks the rods of a double cup's top seat */
export interface Rod {
  from: Vec3;
  to: Vec3;
  r: number;
  top?: boolean;
}

export interface PlatformResolved {
  ballRadius: number;
  ballDesignRadius: number;
  ballCenter: number; // along up
  contactRadius: number;
  contactHeight: number;
  retentionAngle: number;
  /** Unit "up" of the platform, in the frame of the body it belongs to */
  up: Vec3;
  e1: Vec3;
  e2: Vec3;
  /** Body index the platform is fixed to (N-1 for spokes / stem, N for own joint) */
  body: number;
  seat: { innerR: number; outerR: number; z0: number; z1: number };
  /** spherical cup walls (cup / double cup), around the ball center; null for other seats */
  cupShell: CupShell | null;
  /** double cup: the top seat's plate (along up); its cup is in cupShell, its spokes / arms are flagged `top` */
  topSeat: { plate: { r: number; z0: number; z1: number } } | null;
  plate: { r: number; z0: number; z1: number };
  pocket: { r: number; z0: number; z1: number; /** top of the ballast (the pocket itself runs up to z1) */ fillTop: number; wall: number } | null;
  prongs: Rod[];
  spokes: Rod[];
  arms: Rod[];
  ballast: { mass: number; offsetBelowCenter: number; volume: number; auto: boolean; note: string };
  envelope: number;
  mass: MassProps; // in its body frame, without the ball
  ballMass: MassProps;
}

export interface StandPrimitive {
  kind: "box" | "cylinder" | "torus-arc" | "sphere";
  /** world-space placement relative to the gyro center (stand frame = world rotated by anchor azimuth) */
  center: Vec3;
  /** box: size [x,y,z]; cylinder: [radius, height, 0]; torus-arc: [majorR, tubeR, arcRadians] */
  size: Vec3;
  /** rotation (columns) */
  R: Mat3;
  name: string;
}

export interface StandResolved {
  kind: StandKind;
  innerAlongAxis: number;
  armThickness: number;
  armWidth: number;
  gap: number;
  centerHeight: number;
  pedestalHeight: number;
  base: { shape: string; radius: number; height: number } | null;
  primitives: StandPrimitive[];
  mass: MassProps; // world frame relative to base origin
  footprintRadius: number;
  buildFits: boolean;
  maxDimension: number;
  notes: string[];
}

export interface Subassembly {
  joint: number;
  mass: number;
  cgWorld: Vec3; // zero pose, relative to gyro center
  axisWorld: Vec3;
  /** CG distance below the axis at the zero pose (positive = below, stable) */
  dBelow: number;
  /** distance of the CG from the axis (perpendicular) */
  offAxis: number;
  axisVertical: boolean;
  restAngle: number; // degrees
  inertiaAxis: number; // g mm^2
  period: number | null; // s
  status: "stable" | "neutral" | "top-heavy" | "vertical-axis";
}

export interface BomLine {
  item: string;
  qty: number;
  material: string;
  stock: string;
  supplierUrl?: string;
  unitCost?: number;
  totalCost?: number;
  purchased: boolean;
}

export interface FitSummary {
  pocketBoreNominal: number;
  pocketBoreModeled: number;
  ribTipDiameter: number;
  ribTipModeled: number;
  ribContactFraction: number;
  interferenceMax: number;
  interferenceMin: number;
  closure: number;
  boreAfterPress: Range;
  runningClearance: StackResult;
  ream: boolean;
  slipHoleNominal: number;
  slipHoleModeled: number;
  slipClearance: StackResult;
  pinPressHole: number;
  capBore: number;
}

export interface ResolvedMoonCrescent {
  key: "big" | "small";
  /** part id, also the appearance color key */
  id: string;
  name: string;
  /** side of the anchor axis its back sits on */
  side: 1 | -1;
  /** geometry and mass in the crescent's own frame (local X = anchor axis, Z = its normal at zero angle) */
  ring: ResolvedRing;
  autoRadius: number;
  /** the crescent's pivot in the stand arm (parent = stand, child = crescent) */
  pivot: PivotHardware;
  pin: PinChoice;
  armThickness: number;
  type: "revolute" | "limited" | "fixed";
  limits: { min: number; max: number } | null;
  initialAngle: number;
  restAngle: number;
  /** crescent + its pin, collar and pads, in its own frame */
  mass: MassProps;
  axialFloat: StackResult;
  notes: string[];
}

export interface ResolvedMoon {
  crescents: ResolvedMoonCrescent[];
  /** smallest gap between the two crescents' swept volumes about the axis (they turn independently) */
  clearance: { min: number; x: number };
  /** what the stand must clear below/around the axis */
  sweepRadius: number;
}

export interface ResolvedModel {
  design: GyroDesign;
  ringCount: number;
  rings: ResolvedRing[];
  joints: ResolvedJoint[];
  platform: PlatformResolved;
  stand: StandResolved;
  fit: FitSummary;
  subassemblies: Subassembly[];
  totalMass: number;
  totalCgHeight: number; // above base
  tipOverAngle: number | null;
  outerDiameter: number;
  centerHeight: number;
  anchorFrame: Mat3;
  /** two crescents on the anchor axis with the gimbal rings inside, when enabled */
  moon: ResolvedMoon | null;
  /** Gravity rest pose (joint angles in degrees) and the platform tilt there */
  restPose: { angles: number[]; platformTilt: number };
  /** Mass properties of each moving body in its own frame (ring k, platform when jointed) */
  bodyMass: MassProps[];
  bom: BomLine[];
  provenance: Record<string, string>;
  warnings: string[];
  /** hardware constants used everywhere */
  hw: {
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
  };
  resolveMs: number;
}
