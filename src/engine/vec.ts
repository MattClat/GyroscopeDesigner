// Minimal 3D vector / 3x3 matrix helpers. Plain tuples keep the engine free of three.js
// so it can run in workers and in Node tests.

export type Vec3 = [number, number, number];
/** Row-major 3x3 matrix. Columns of a rotation matrix are the local basis vectors in the parent frame. */
export type Mat3 = [number, number, number, number, number, number, number, number, number];

export const DEG = Math.PI / 180;
export const deg = (r: number) => r / DEG;
export const rad = (d: number) => d * DEG;

export const v3 = (x = 0, y = 0, z = 0): Vec3 => [x, y, z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const norm = (a: Vec3): Vec3 => {
  const l = len(a);
  return l < 1e-12 ? [0, 0, 0] : scale(a, 1 / l);
};
export const EX: Vec3 = [1, 0, 0];
export const EY: Vec3 = [0, 1, 0];
export const EZ: Vec3 = [0, 0, 1];

export const I3: Mat3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];

export function fromCols(x: Vec3, y: Vec3, z: Vec3): Mat3 {
  return [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
}
export const col = (m: Mat3, i: number): Vec3 => [m[i], m[3 + i], m[6 + i]];

export function mulMV(m: Mat3, v: Vec3): Vec3 {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

export function mulMM(a: Mat3, b: Mat3): Mat3 {
  const r = new Array(9).fill(0) as Mat3;
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += a[i * 3 + k] * b[k * 3 + j];
      r[i * 3 + j] = s;
    }
  return r;
}

export function transpose(m: Mat3): Mat3 {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

export function addM(a: Mat3, b: Mat3): Mat3 {
  return a.map((x, i) => x + b[i]) as Mat3;
}
export function scaleM(a: Mat3, s: number): Mat3 {
  return a.map((x) => x * s) as Mat3;
}

/** Rotation about a unit axis by angle (radians), Rodrigues. */
export function axisAngle(axis: Vec3, a: number): Mat3 {
  const [x, y, z] = norm(axis);
  const c = Math.cos(a);
  const s = Math.sin(a);
  const t = 1 - c;
  return [
    t * x * x + c, t * x * y - s * z, t * x * z + s * y,
    t * x * y + s * z, t * y * y + c, t * y * z - s * x,
    t * x * z - s * y, t * y * z + s * x, t * z * z + c,
  ];
}

export const rotX = (a: number) => axisAngle(EX, a);
export const rotY = (a: number) => axisAngle(EY, a);
export const rotZ = (a: number) => axisAngle(EZ, a);

/** Rigid transform: p_parent = R * p_local + t */
export interface Xform {
  R: Mat3;
  t: Vec3;
}
export const XI: Xform = { R: I3, t: [0, 0, 0] };
export function composeX(a: Xform, b: Xform): Xform {
  return { R: mulMM(a.R, b.R), t: add(mulMV(a.R, b.t), a.t) };
}
export function applyX(x: Xform, p: Vec3): Vec3 {
  return add(mulMV(x.R, p), x.t);
}
export function invertX(x: Xform): Xform {
  const Rt = transpose(x.R);
  return { R: Rt, t: scale(mulMV(Rt, x.t), -1) };
}

/** Any unit vector perpendicular to a. */
export function perpendicular(a: Vec3): Vec3 {
  const t = Math.abs(a[2]) < 0.9 ? EZ : EX;
  return norm(cross(a, t));
}

export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/** Wrap an angle in radians to (-pi, pi]. */
export function wrapPi(a: number) {
  let r = a % (2 * Math.PI);
  if (r <= -Math.PI) r += 2 * Math.PI;
  if (r > Math.PI) r -= 2 * Math.PI;
  return r;
}

export const round = (x: number, d = 3) => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};
