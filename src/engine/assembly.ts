// Inside-out assembly sequence derived from the resolved model.
import { CONFIG_LABEL } from "./resolver";
import type { ResolvedModel } from "./types";

export interface AssemblyStep {
  title: string;
  detail: string[];
  /** bodies shown at this step (ring indices, N = jointed platform) */
  visible: number[];
  showStand: boolean;
  showBall: boolean;
  /** body being inserted at this step (drawn lifted, then lowered by the step animation) */
  moving: number | null;
  hardware: { bushings: number; pins: number; washers: number; caps: number; collars: number };
}

export function assemblySequence(m: ResolvedModel): AssemblyStep[] {
  const N = m.rings.length;
  const J = m.joints.length;
  const allBodies = Array.from({ length: J }, (_, i) => i);
  const count = (j: number) => {
    const jt = m.joints[j];
    const h = { bushings: 0, pins: 0, washers: 0, caps: 0, collars: 0 };
    for (const p of jt.pivots) {
      h.bushings += p.bushings.length;
      h.pins += p.pin.length > 0 ? 1 : 0;
      h.washers += p.washer ? 1 : 0;
      h.caps += p.cap ? 1 : 0;
      h.collars += p.collar ? 1 : 0;
    }
    return h;
  };
  const totalBushings = m.joints.reduce((s, _, j) => s + count(j).bushings, 0);
  const steps: AssemblyStep[] = [];
  const zero = { bushings: 0, pins: 0, washers: 0, caps: 0, collars: 0 };
  steps.push({
    title: "Prepare parts",
    detail: [
      "Remove brims and clean every pocket and hole.",
      "Check fits against your calibration coupon results.",
      "Put one drop of light machine oil on each bushing.",
    ],
    visible: allBodies,
    showStand: true,
    showBall: false,
    moving: null,
    hardware: zero,
  });
  steps.push({
    title: "Press bushings on the bench",
    detail: [
      `Press all ${totalBushings} bushings into their open pockets before any nesting, backed by the press anvil for each ring.`,
      m.design.hardware.ream.enabled
        ? `Ream every bushing to ${m.design.hardware.ream.min.toFixed(3)}–${m.design.hardware.ream.max.toFixed(3)} mm after pressing.`
        : "Check each with a pin: it must spin freely. Ream to 3.01–3.02 mm if not.",
    ],
    visible: allBodies,
    showStand: true,
    showBall: false,
    moving: null,
    hardware: { ...zero, bushings: totalBushings },
  });
  const platformJoint = m.design.platform.mount === "joint";
  steps.push({
    title: "Build the platform",
    detail: [
      m.platform.ballast.mass > 0.05
        ? `Fill the ballast pocket with ${m.platform.ballast.mass.toFixed(1)} g of ${m.design.hardware.ballast.kind.replace("-", " ")} and snap on the cover.`
        : "No ballast needed.",
      platformJoint ? "The platform has its own joint; it is nested like a ring in the next step." : `The platform is printed with ${m.rings[N - 1].name}.`,
    ],
    visible: [platformJoint ? N : N - 1],
    showStand: false,
    showBall: false,
    moving: null,
    hardware: zero,
  });
  // nest inside-out: joint j (parent j-1, child j) for j = J-1 .. 1
  for (let j = J - 1; j >= 1; j--) {
    const jt = m.joints[j];
    const h = count(j);
    const visible = Array.from({ length: J - (j - 1) }, (_, i) => j - 1 + i);
    const pinHow =
      jt.config === "captured"
        ? "Insert pins from outside through the parent's slip hole into the child's bushing until they stop near the pocket floor; push in the caps."
        : jt.config === "cantilever"
          ? "Insert the pin from outside through the stacked bushings, glue it into the child's blind hole, and set the collar with a shim for the end play."
          : jt.config === "pin-in-child"
            ? "Press or glue the pin through the parent's bushing into the child's blind hole, supported by the assembly cradle."
            : jt.config === "glued-pin"
              ? "Insert pins from outside and glue them into the parent's hole."
              : "Insert pins through both bushings and fit the caps.";
    steps.push({
      title: `Nest ${jt.label.split(" → ")[1]} into ${jt.label.split(" → ")[0]}`,
      detail: [
        "Turn the child so its pads clear the parent's pads, drop it into the parent's opening, then rotate it to line up the pivots.",
        h.washers ? `Place ${h.washers} thrust washer(s) in the washer seats with a dab of oil.` : "",
        `${pinHow} (${CONFIG_LABEL[jt.config]}, ${h.pins} x ${jt.pin.stockLength ?? "?"} mm pin${h.pins === 1 ? "" : "s"}).`,
        "Spin-test the joint and feel for end play.",
      ].filter(Boolean),
      visible,
      showStand: false,
      showBall: false,
      moving: j,
      hardware: h,
    });
  }
  const j0 = m.joints[0];
  if (m.moon) {
    const cs = m.moon.crescents;
    steps.push({
      title: `Mount ${m.rings[0].name} between the crescents`,
      detail: [
        `Press ${cs.reduce((s, c) => s + c.pivot.bushings.length, 0)} bushings into the stand arms (they carry the crescents).`,
        `Hold ${cs.map((c) => c.name).join(" and ")} against their arms with ${m.rings[0].name} between them, all pivots lined up on the axis.`,
        ...cs.map(
          (c) =>
            `${c.name}: push a ${m.hw.d} x ${c.pin.stockLength ?? "?"} mm pin from outside through the arm bushing(s), glue it through the crescent's back, and on into ${m.rings[0].name}'s bushing. Fit the collar with a ${m.design.moon![c.key].axialFloat.toFixed(2)} mm shim.`,
        ),
        "Spin each crescent and the inner gimbal separately: all three turn on the same axis.",
      ],
      visible: allBodies,
      showStand: true,
      showBall: false,
      moving: 0,
      hardware: {
        bushings: cs.reduce((s, c) => s + c.pivot.bushings.length, 0),
        pins: cs.length,
        washers: 0,
        caps: 0,
        collars: cs.filter((c) => c.pivot.collar).length,
      },
    });
  } else
  steps.push({
    title: `Mount ${m.rings[0].name} in the stand`,
    detail: [
      j0.config === "frame"
        ? "Glue or screw the frame ring onto the legs."
        : `Same method: ${CONFIG_LABEL[j0.config].toLowerCase()}, ${j0.pivotCount} x ${j0.pin.stockLength ?? "?"} mm pin${j0.pivotCount === 1 ? "" : "s"}${j0.bushingsPerPivot > 1 ? `, ${j0.bushingsPerPivot} stacked bushings per pivot` : ""}.`,
    ],
    visible: allBodies,
    showStand: true,
    showBall: false,
    moving: 0,
    hardware: count(0),
  });
  steps.push({
    title: "Place the ball",
    detail: [
      m.design.platform.seat === "caged"
        ? "Flex the cage prongs to insert the ball."
        : m.design.platform.seat === "double-cup"
          ? "Set the ball in the bottom cup, then press the ball cap on: its three tabs lap over the band tips. Glue the tabs once the spin checks out."
          : "Set the ball in its seat.",
      "Final check: free spin on every axis, axial play felt at each joint, platform level at rest.",
      "Leave caps unglued for a week of display; glue only if all is well.",
    ],
    visible: allBodies,
    showStand: true,
    showBall: true,
    moving: null,
    hardware: zero,
  });
  return steps;
}
