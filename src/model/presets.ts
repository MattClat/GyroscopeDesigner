// Starting-point designs. Every preset must pass DRC with no errors (tests/presets.test.ts).
import { createDesign, defaultJoint, defaultMoon, defaultProfile } from "./defaults";
import { resolve } from "../engine/resolver";
import { freeSwingRange } from "../engine/sweep";
import type { GyroDesign } from "./schema";

export interface Preset {
  id: string;
  name: string;
  description: string;
  make: () => GyroDesign;
}

/** Two crescents: a big one held by its back, a small one pinned at the big one's sides, facing it. */
function moon(name: string, style: "side-cantilever" | "pendant"): GyroDesign {
  const d = createDesign(2, name);
  const [big, small] = d.rings;
  big.name = "Big crescent";
  small.name = "Small crescent";
  for (const [r, ratio] of [
    [big, 0.28],
    [small, 0.32],
  ] as const) {
    r.shape = "crescent";
    r.profile = defaultProfile("rectangular");
    r.profile.fillet = 0;
    r.crescent = { thicknessRatio: ratio, coverage: 250, backAngle: "auto", tipWidth: 2, sizeToParent: "auto", offset: 0 };
  }
  d.appearance.partColors[big.id] = "#d4a94f";
  d.appearance.partColors[small.id] = "#c9c4b8";
  d.anchor.style = style;
  d.anchor.joint.thrust = "washer";
  // side cantilever: stand the big crescent upright (it is balanced on its back, so it stays put)
  if (style === "side-cantilever") d.anchor.joint.initialAngle = 90;
  return d;
}

/** Moon with the small crescent pushed out into the big one's opening; its swing is limited to stay clear. */
function moonOffset(): GyroDesign {
  const d = moon("Moon gyroscope (offset)", "side-cantilever");
  // eccentric small crescent (logo proportions): back pushed out, pins and tips kept on the axis
  d.rings[1].crescent.sizeToParent = 0.9;
  d.rings[1].crescent.offset = 0.1;
  const m = resolve(d);
  const range = freeSwingRange(m, 1);
  if (range && !range.full) {
    d.rings[1].joint.type = "limited";
    d.rings[1].joint.limits = { min: Math.ceil(range.min), max: Math.floor(range.max) };
  }
  return d;
}

/** Crescents on the red axis, each pinned at its back; the gimbal rings inside level the ball. */
function moonAxis(rings = 2): GyroDesign {
  const d = createDesign(rings, "Moon on the axis");
  d.rings.forEach((r, i) => {
    r.name = ["Ring A", "Ring B", "Ring C"][i];
    r.profile = defaultProfile("rectangular");
  });
  d.moon = defaultMoon();
  d.moon.enabled = true;
  // stand everything upright in the display plane, like the sketch
  d.moon.big.initialAngle = 90;
  d.moon.small.initialAngle = 90;
  d.anchor.joint.initialAngle = 90;
  d.appearance.partColors["moon-big"] = "#d4a94f";
  d.appearance.partColors["moon-small"] = "#c9c4b8";
  d.rings.forEach((r) => (d.appearance.partColors[r.id] = "#7d8794"));
  return d;
}

export const PRESETS: Preset[] = [
  {
    id: "moon-axis",
    name: "Moon on the axis + inner gimbal",
    description: "Both crescents turn freely on the horizontal axis, pinned at their backs; two full rings inside keep the ball level.",
    make: () => moonAxis(2),
  },
  {
    id: "moon",
    name: "Moon (two crescents)",
    description: "Big crescent held by its back on an L-arm, small crescent pinned at its sides, facing it.",
    make: () => moon("Moon gyroscope", "side-cantilever"),
  },
  {
    id: "moon-offset",
    name: "Moon, small crescent pushed out",
    description: "Small crescent enlarged and shifted off-center into the big one's opening (logo look); it swings through a limited range, not a full turn.",
    make: moonOffset,
  },
  {
    id: "moon-pendant",
    name: "Moon pendant",
    description: "The two crescents hung from the big crescent's back.",
    make: () => moon("Moon pendant", "pendant"),
  },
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
