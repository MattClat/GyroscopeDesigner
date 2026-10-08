// Kinematic chain: anchor frame, joint frames and world transforms for any set of joint angles.
import type { AnchorSpec, AnchorStyle } from "../model/schema";
import type { Mat3, Vec3, Xform } from "./vec";
import { axisAngle, composeX, cross, DEG, dot, EX, EZ, fromCols, len, norm, rotX, rotY, rotZ, scale, sub, mulMM } from "./vec";

export const VERTICAL_STYLES: AnchorStyle[] = [
  "center-vertical",
  "bottom-spindle",
  "pendant",
  "double-meridian",
  "tilted-axis",
];

/** Ring 0's orientation in world at zero joint angle (columns = ring 0 X (pivot axis), Y, Z (ring normal)). */
export function anchorFrame(a: AnchorSpec): Mat3 {
  const vertical = VERTICAL_STYLES.includes(a.style);
  const B: Mat3 = vertical
    ? fromCols([0, 0, 1], [1, 0, 0], [0, 1, 0])
    : fromCols([1, 0, 0], [0, 1, 0], [0, 0, 1]);
  return mulMM(rotZ(a.axisAngle * DEG), mulMM(rotY(a.tilt * DEG), B));
}

/** Which of ring 0's own pivot sides the anchor style provides. */
export function anchorPivotSigns(style: AnchorStyle): (1 | -1)[] {
  switch (style) {
    case "bottom-spindle":
    case "side-cantilever":
      return [-1];
    case "pendant":
      return [1];
    case "fixed-outer":
      return [];
    default:
      return [1, -1];
  }
}

/** Joint axis in the parent's frame for an in-plane angle phi and out-of-plane tilt (degrees). */
export function jointAxis(phiDeg: number, tiltDeg: number): Vec3 {
  const p = phiDeg * DEG;
  const t = tiltDeg * DEG;
  return [Math.cos(t) * Math.cos(p), Math.cos(t) * Math.sin(p), Math.sin(t)];
}

/** Child frame at zero angle: X = axis, Z = parent's Z made perpendicular to the axis. */
export function childFrame(axis: Vec3): Mat3 {
  const a = norm(axis);
  let z = sub(EZ, scale(a, dot(EZ, a)));
  if (len(z) < 1e-6) z = sub(EX, scale(a, dot(EX, a)));
  z = norm(z);
  const y = cross(z, a);
  return fromCols(a, y, z);
}

export interface ChainJoint {
  frameInParent: Mat3;
  fixed: boolean;
  /** angle a fixed (locked) joint is held at, radians */
  fixedAngle?: number;
}

/** Chain for resolved joints: locked joints hold their set angle (stored as the initial angle). */
export function chainOf(joints: { frameInParent: Mat3; type: string; initialAngle: number }[]): ChainJoint[] {
  return joints.map((j) => ({ frameInParent: j.frameInParent, fixed: j.type === "fixed", fixedAngle: j.initialAngle * DEG }));
}

/**
 * World rotations of the gyro bodies for given joint angles (radians).
 * Joint 0's frameInParent is the anchor frame (its parent is the world/stand); the origin is the gyro center.
 */
export function bodyTransforms(joints: ChainJoint[], angles: number[]): Xform[] {
  const out: Xform[] = [];
  let parent: Xform = { R: fromCols(EX, [0, 1, 0], EZ), t: [0, 0, 0] };
  joints.forEach((j, i) => {
    const local: Xform = { R: mulMM(j.frameInParent, rotX(j.fixed ? (j.fixedAngle ?? 0) : (angles[i] ?? 0))), t: [0, 0, 0] };
    const world = composeX(parent, local);
    out.push(world);
    parent = world;
  });
  return out;
}

export const rotAbout = axisAngle;
