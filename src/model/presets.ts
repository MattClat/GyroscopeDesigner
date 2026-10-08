// Starting-point designs. Every preset must pass DRC with no errors (tests/presets.test.ts).
import { createDesign, defaultJoint, defaultProfile } from "./defaults";
import type { GyroDesign } from "./schema";

export interface Preset {
  id: string;
  name: string;
  description: string;
  make: () => GyroDesign;
}

export const PRESETS: Preset[] = [
  {
    id: "classic-3",
    name: "Classic 3-axis gimbal",
    description: "Three spherical-band rings, orthogonal axes, side trunnion on a U-yoke.",
    make: () => {
      const d = createDesign(3, "Classic 3-axis gimbal");
      d.rings.forEach((r, i) => (r.name = ["Outer ring", "Middle ring", "Inner ring"][i]));
      return d;
    },
  },
  {
    id: "armillary",
    name: "Armillary",
    description: "Polar axis tilted 23.4° on a C-meridian, like a globe.",
    make: () => {
      const d = createDesign(3, "Armillary");
      d.anchor.style = "tilted-axis";
      d.anchor.tilt = 23.4;
      d.rings.forEach((r, i) => (r.name = ["Meridian ring", "Equator ring", "Ecliptic ring"][i]));
      return d;
    },
  },
  {
    id: "minimal-2",
    name: "Minimal 2-ring",
    description: "Two flat-bottom tube rings on a fork pedestal.",
    make: () => {
      const d = createDesign(2, "Minimal 2-ring");
      d.rings.forEach((r) => (r.profile = defaultProfile("flat-tube")));
      d.rings.forEach((r, i) => (r.name = ["Outer hoop", "Inner hoop"][i]));
      d.stand.kind = "fork-pedestal";
      return d;
    },
  },
  {
    id: "tri-axis",
    name: "Tri-axis 60/120",
    description: "Three rings with 60° and 120° pivot axes for a tri-axis look.",
    make: () => {
      const d = createDesign(3, "Tri-axis 60/120");
      d.rings[1].joint = defaultJoint({ axisAngleInParent: 60 });
      d.rings[2].joint = defaultJoint({ axisAngleInParent: 120 });
      d.rings.forEach((r, i) => (r.name = ["Ring A", "Ring B", "Ring C"][i]));
      return d;
    },
  },
  {
    id: "pendant",
    name: "Pendant",
    description: "Hung from a single top pivot; gravity keeps it centered.",
    make: () => {
      const d = createDesign(3, "Pendant");
      d.anchor.style = "pendant";
      d.anchor.joint.thrust = "washer";
      return d;
    },
  },
  {
    id: "bottom-spindle",
    name: "Bottom spindle",
    description: "Open top; ring 0 turns on a single bottom pivot on a pedestal post.",
    make: () => {
      const d = createDesign(3, "Bottom spindle");
      d.anchor.style = "bottom-spindle";
      d.anchor.joint.thrust = "washer";
      return d;
    },
  },
];

export const presetById = (id: string) => PRESETS.find((p) => p.id === id);
