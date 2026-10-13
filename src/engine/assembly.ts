// Assembly guide derived from the resolved model: inside-out steps, each naming the parts it needs,
// the hardware it installs (so the viewer can show exactly that hardware going in) and how to do it.
import type { PivotHardware, ResolvedJoint, ResolvedModel } from "./types";

export type HwKind = "bush" | "pin" | "cap" | "collar" | "washer";

/** Hardware a step installs: the pieces of one pivot (viewer key: `j<joint>-<pivot index>` or a crescent id). */
export interface StepInstall {
  pivot: string;
  kinds: HwKind[];
}

export interface NeedItem {
  qty: number;
  text: string;
  kind: "printed" | "bronze" | "steel" | "brass" | "other";
}

export interface AssemblyStep {
  title: string;
  /** one sentence: what this step achieves */
  goal: string;
  /** numbered actions */
  actions: string[];
  /** how to tell it went right */
  check?: string;
  /** parts and hardware used in this step */
  need: NeedItem[];
  /** bodies shown (ring indices, N = jointed platform) and those drawn at full strength (others faded) */
  visible: number[];
  focus: number[];
  showStand: boolean;
  focusStand: boolean;
  /** moon crescents */
  showSats: boolean;
  focusSats: boolean;
  showBall: boolean;
  /** 0 = assembled, 1 = parts spread apart */
  explode: number;
  /** body lowered into place by the step animation */
  moving: number | null;
  /** hardware put in at this step (shown sliding in); later steps' hardware is hidden */
  install: StepInstall[];
  /** printed extras put in at this step: "ballast" (ballast + cover), "top-cup" */
  installTags: string[];
  /** hardware callouts shown at this step */
  labels: string[];
}

const f1 = (x: number) => (Math.round(x * 10) / 10).toString();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Viewer key of pivot q of joint j. */
export const pivotKey = (j: number, q: number) => `j${j}-${q}`;

/** Can the child be put into the parent: coplanar inside it, turned 90 deg, or through a C opening (as ASM-01)? */
function nestMethod(m: ResolvedModel, jt: ResolvedJoint): "coplanar" | "turned" | "gap" | "none" {
  const j = jt.index;
  const N = m.rings.length;
  const parent = m.rings[j - 1];
  const pv = jt.pivots[0];
  if (!parent || !pv) return "none";
  const child = j < N ? m.rings[j] : null;
  const grand = j + 1 < m.joints.length ? m.joints[j + 1] : null;
  const extent = Math.max(child ? child.maxRadius : pv.childOuter, pv.childPadFace, grand?.pivots[0] ? grand.pivots[0].parentOuter + grand.pivots[0].parentProtrusion : 0);
  if (extent <= parent.openingRadius - 0.1 && jt.faceGap > 0) return "coplanar";
  if (jt.faceGap > 0 && pv.childPadFace <= Math.min(pv.parentPadFace, parent.openingRadius + 10) - 0.05) return "turned";
  if (!parent.arc.full && child) {
    const gap = (360 - parent.arc.coverage) * (Math.PI / 180);
    if (2 * parent.Rmid * Math.sin(Math.min(Math.PI, gap) / 2) >= child.w + 1) return "gap";
  }
  return "none";
}

export function assemblySequence(m: ResolvedModel): AssemblyStep[] {
  const N = m.rings.length;
  const J = m.joints.length;
  const d = m.design;
  const hw = d.hardware;
  const all = Array.from({ length: J }, (_, i) => i);
  const crescents = m.moon?.crescents ?? [];
  const moon = crescents.length > 0;
  const platformJoint = d.platform.mount === "joint";
  const nameOf = (b: number) => (b < N ? m.rings[b].name : "the platform");
  const bushingText = `Bushing ${f1(m.hw.boreB)}×${f1(m.hw.ODb)}×${f1(m.hw.Lb)} mm`;
  const pinText = (L: number) => `Pin Ø${f1(m.hw.d)} × ${f1(L)} mm`;
  const floatOf = (j: number) => (j === 0 ? d.anchor.joint : j < N ? d.rings[j].joint : d.platform.joint).axialFloat;

  /** Parts used by a set of installs (the moon axle pin is counted once, on its crescent). */
  const needFor = (installs: StepInstall[]): NeedItem[] => {
    let bushings = 0;
    let caps = 0;
    let collars = 0;
    let washers = 0;
    const pins = new Map<number, number>();
    for (const ins of installs) {
      const c = crescents.find((x) => x.id === ins.pivot);
      const mt = /^j(\d+)-(\d+)$/.exec(ins.pivot);
      const jt = mt ? m.joints[+mt[1]] : null;
      const pv: PivotHardware | undefined = c ? c.pivot : jt?.pivots[+mt![2]];
      if (!pv) continue;
      if (ins.kinds.includes("bush")) bushings += pv.bushings.length;
      if (ins.kinds.includes("pin") && pv.pin.length > 0 && !(moon && jt?.index === 0)) pins.set(pv.pin.length, (pins.get(pv.pin.length) ?? 0) + 1);
      if (ins.kinds.includes("cap") && pv.cap) caps++;
      if (ins.kinds.includes("collar") && pv.collar) collars++;
      if (ins.kinds.includes("washer") && pv.washer) washers++;
    }
    const out: NeedItem[] = [];
    if (bushings) out.push({ qty: bushings, kind: "bronze", text: bushingText });
    for (const [L, q] of [...pins.entries()].sort((a, b) => a[0] - b[0])) out.push({ qty: q, kind: "steel", text: pinText(L) });
    if (washers) out.push({ qty: washers, kind: "steel", text: `Thrust washer ${f1(hw.washer.id_)}×${f1(hw.washer.od)}×${f1(hw.washer.thickness.nominal)} mm` });
    if (caps) out.push({ qty: caps, kind: "printed", text: `Cap plug Ø${f1(m.hw.capD)} (printed)` });
    if (collars) out.push({ qty: collars, kind: "brass", text: `Collar Ø${f1(m.hw.collarOD)} × ${f1(m.hw.collarT)} mm` });
    return out;
  };
  const jointInstalls = (j: number, kinds: HwKind[]): StepInstall[] => m.joints[j].pivots.map((_, q) => ({ pivot: pivotKey(j, q), kinds }));

  /** How the pin goes in for a joint (parent / child names as the reader sees them). */
  const pinActions = (jt: ResolvedJoint, parent: string, child: string): string[] => {
    const pv = jt.pivots[0];
    const L = pv?.pin.length ?? 0;
    const pin = `a ${pinText(L).replace("Pin", "pin")}`;
    const two = jt.pivots.length > 1;
    const each = two ? "At each pivot, slide" : "Slide";
    const out: string[] = [];
    if (pv?.washer) out.push(`Before the pin goes in, set a thrust washer in the recess on ${parent}'s pad${two ? "s" : ""}; a dab of oil holds it in place.`);
    switch (jt.config) {
      case "captured":
        out.push(`${each} ${pin} in from the outside, through the hole in ${parent} and into ${child}'s bushing, until it stops.`);
        if (pv?.cap) out.push(`Press a cap plug into the hole in ${parent} to trap the pin.`);
        break;
      case "glued-pin":
        out.push(`${each} ${pin} in from the outside, through ${parent} and into ${child}'s bushing.`);
        out.push(`Glue the pin in ${parent}'s hole only; keep glue away from the bushing.`);
        break;
      case "double-bushing":
        out.push(`${each} ${pin} in from the outside, through ${parent}'s bushing and into ${child}'s bushing.`);
        if (pv?.cap) out.push(`Press a cap plug into ${parent}'s hole to trap the pin.`);
        break;
      case "pin-in-child":
        out.push(`${each} ${pin} in from the outside, through ${parent}'s bushing, into the pin hole in ${child}.`);
        out.push(`Press or glue it into ${child}: the pin turns with ${child} inside ${parent}'s bushing. Support ${child} behind the hole while pressing.`);
        if (pv?.cap) out.push(`Press a cap plug into ${parent}'s hole.`);
        break;
      case "cantilever":
        out.push(`Slide ${pin} in from the outside, through the stacked bushings in ${parent}, and glue it into the pin hole in ${child}.`);
        if (pv?.collar)
          out.push(`Slide the collar onto the outer end of the pin, with a ${f1(floatOf(jt.index))} mm shim (paper or a feeler gauge) against ${parent}. Lock it with glue, then pull the shim out.`);
        break;
      case "frame":
        out.push(`Glue or screw ${child} onto the stand.`);
        break;
      default:
        break;
    }
    if (jt.type === "fixed")
      out.push(`This joint is locked at ${f1(jt.initialAngle)}°. Turn ${child} to that angle and, once everything else checks out, glue the pins (or put a drop of glue between the thrust pads).`);
    return out;
  };

  const steps: AssemblyStep[] = [];
  const base = {
    visible: all,
    focus: all,
    showStand: true,
    focusStand: true,
    showSats: true,
    focusSats: true,
    showBall: false,
    explode: 0,
    moving: null,
    install: [] as StepInstall[],
    installTags: [] as string[],
    labels: [] as string[],
  };

  // ---- 1. lay out the parts
  const printed: NeedItem[] = [
    ...m.rings.map((r, i) => ({ qty: 1, kind: "printed" as const, text: `${r.name}${i === N - 1 && !platformJoint ? " (with the platform)" : ""}` })),
    ...crescents.map((c) => ({ qty: 1, kind: "printed" as const, text: c.name })),
    ...(platformJoint ? [{ qty: 1, kind: "printed" as const, text: "Platform" }] : []),
    ...(m.platform.topSeat ? [{ qty: 1, kind: "printed" as const, text: "Top cup" }] : []),
    ...(m.platform.pocket ? [{ qty: 1, kind: "printed" as const, text: "Ballast cover" }] : []),
    { qty: 1, kind: "printed" as const, text: `Stand (${m.stand.kind})` },
  ];
  // every piece of hardware in the sculpture (the moon axle pins counted once)
  const everything: StepInstall[] = [
    ...m.joints.flatMap((jt) => jointInstalls(jt.index, ["bush", "pin", "cap", "collar", "washer"])),
    ...crescents.map((c) => ({ pivot: c.id, kinds: ["bush", "pin", "collar"] as HwKind[] })),
  ];
  const magnets = m.bom.find((l) => l.item.includes("Magnet"));
  const ballastKind = { "steel-balls": "steel BBs", "m3-nuts": "M3 nuts", "lead-shot": "lead shot", "dense-infill": "" }[hw.ballast.kind];
  const bought: NeedItem[] = [
    ...needFor(everything),
    ...(m.platform.ballast.mass > 0.05 && hw.ballast.kind !== "dense-infill" ? [{ qty: 1, kind: "other" as const, text: `${f1(m.platform.ballast.mass)} g ${ballastKind} (ballast)` }] : []),
    ...(magnets ? [{ qty: magnets.qty, kind: "other" as const, text: "Magnet 2 × 1 mm N52 (detents)" }] : []),
    { qty: 1, kind: "other", text: `Ball Ø${f1(2 * m.platform.ballRadius)} mm` },
    { qty: 1, kind: "other", text: "Light machine oil (a drop per bushing)" },
  ];
  steps.push({
    ...base,
    title: "Lay out the parts",
    goal: "Check you have everything, and clean up the prints before anything goes together.",
    actions: [
      "Remove brims, supports and stringing, especially inside the pockets and holes.",
      `Test each pin hole with a ${f1(m.hw.d)} mm pin: it should slide in by hand. Open up tight holes with a ${f1(m.hw.d)} mm drill bit turned by hand.`,
      "Put one drop of light machine oil on each bushing.",
    ],
    need: [...printed, ...bought],
    explode: 1,
  });

  // ---- 2. press every bushing on the bench
  const allBush: StepInstall[] = [...m.joints.flatMap((jt) => jointInstalls(jt.index, ["bush"])), ...crescents.map((c) => ({ pivot: c.id, kinds: ["bush"] as HwKind[] }))].filter((ins) => needFor([ins]).length > 0);
  const totalBush = needFor(allBush)[0]?.qty ?? 0;
  if (totalBush)
    steps.push({
      ...base,
      title: "Press in the bushings",
      goal: `All ${totalBush} bronze bushings go into their pockets now, while every part is still separate and easy to hold.`,
      actions: [
        "Press each bushing straight into its pocket with a vise or a clamp, using a flat block on both sides. Don't hammer it.",
        "Push until it sits flush with the pocket mouth (or the floor of a blind pocket). The crush ribs inside the pocket hold it.",
        hw.ream.enabled
          ? `Ream every bushing to ${hw.ream.min.toFixed(3)}–${hw.ream.max.toFixed(3)} mm after pressing.`
          : `Check each one with a pin: it must turn freely. If it's tight, the press squeezed the bore: run a ${f1(m.hw.boreB)} mm reamer through it.`,
      ],
      check: "A pin pushed into each bushing spins freely with no wobble.",
      need: needFor(allBush),
      explode: 1,
      install: allBush,
    });

  // ---- 3. ballast
  if (m.platform.pocket && m.platform.ballast.mass > 0.05 && hw.ballast.kind !== "dense-infill") {
    const kind = ballastKind;
    const pb = platformJoint ? N : N - 1;
    steps.push({
      ...base,
      title: "Add the ballast",
      goal: `Weight under the ball keeps the platform level: ${f1(m.platform.ballast.mass)} g in the pocket below the seat.`,
      actions: [
        `Weigh out ${f1(m.platform.ballast.mass)} g of ${kind} and fill the pocket under the ball seat${platformJoint ? "" : ` (on ${m.rings[N - 1].name})`}.`,
        "Lock it in with a few drops of thin glue or a dab of hot glue so nothing rattles.",
        "Glue the ballast cover over the pocket.",
      ],
      need: [{ qty: 1, kind: "other", text: `${f1(m.platform.ballast.mass)} g ${kind}` }, { qty: 1, kind: "printed", text: "Ballast cover" }],
      visible: [pb],
      focus: [pb],
      showStand: false,
      showSats: false,
      installTags: ["ballast"],
    });
  }

  // ---- 4. nest the rings, inside-out
  for (let j = J - 1; j >= 1; j--) {
    const jt = m.joints[j];
    const parent = nameOf(j - 1);
    const child = nameOf(j);
    const how = nestMethod(m, jt);
    const visible = Array.from({ length: J - (j - 1) }, (_, i) => j - 1 + i);
    const inner = j + 1 < J ? ` (with ${plural(J - 1 - j, "part")} already inside)` : "";
    const nestAction =
      how === "coplanar"
        ? `Lay ${parent} flat and set ${child}${inner} inside it in the same plane. Turn ${child} until its pivot pads line up with ${parent}'s pivot holes.`
        : how === "gap"
          ? `Slide ${child}${inner} into ${parent} through the gap in its C opening, then turn it so its pivot pads line up with ${parent}'s pivot holes.`
          : `Hold ${child}${inner} at 90° to ${parent}, pass it through ${parent}'s opening, then turn it back so its pivot pads line up with ${parent}'s pivot holes.`;
    const kinds: HwKind[] = ["pin", "cap", "collar", "washer"];
    const installs = jointInstalls(j, kinds);
    steps.push({
      ...base,
      title: `Fit ${child} into ${parent}`,
      goal: `${child} gets ${plural(jt.pivotCount, "pin")} that ${jt.pivotCount === 1 ? "lets" : "let"} it swing inside ${parent}.`,
      actions: [nestAction, ...pinActions(jt, parent, child)],
      check: `${child} swings freely all the way round${jt.limits ? ` its ${jt.limits.min}…${jt.limits.max}° range` : ""}, with a hair of end play (about ${f1(jt.axialFloat.nominal)} mm) and no binding.`,
      need: [{ qty: 1, kind: "printed", text: `${child}${inner}` }, ...needFor(installs)],
      visible,
      focus: [j - 1, j],
      showStand: false,
      showSats: false,
      moving: j,
      install: installs,
      labels: jt.pivots.map((_, q) => pivotKey(j, q)),
    });
  }

  // ---- 5. mount on the stand
  const ring0 = m.rings[0].name;
  if (moon) {
    const installs: StepInstall[] = [
      ...crescents.map((c) => ({ pivot: c.id, kinds: ["pin", "collar"] as HwKind[] })),
      ...jointInstalls(0, ["pin", "cap", "collar", "washer"]),
    ];
    steps.push({
      ...base,
      title: `Hang ${ring0} and the crescents on the stand`,
      goal: `One axle pin per side runs through the stand arm, the crescent's back and into ${ring0}: the crescents and the inner gimbal all turn on the same axis.`,
      actions: [
        `Set ${ring0} (with everything inside) between the stand arms, its pivot holes on the axis.`,
        ...crescents.map((c) => `Slip ${c.name} in between the ${c.side < 0 ? "left (−X)" : "right (+X)"} arm and ${ring0}, its back hole on the axis.`),
        ...crescents.map(
          (c) => `${c.side < 0 ? "Left" : "Right"} side: slide a ${pinText(c.pivot.pin.length).replace("Pin", "pin")} in from the outside, through the arm's bushing${c.pivot.bushings.length > 1 ? "s" : ""}, through ${c.name}'s back and into ${ring0}'s bushing.`,
        ),
        ...(crescents.some((c) => c.pivot.collar)
          ? [`Slide a collar onto each pin's outer end with a ${f1(Math.min(...crescents.map((c) => d.moon![c.key].axialFloat)))} mm shim against the arm. Lock it with glue, then pull the shim out.`]
          : []),
        "When everything turns freely, wick a drop of thin glue where each pin passes through its crescent's back: the crescent turns with its pin, and the inner gimbal turns on it.",
      ],
      check: `Each crescent and ${ring0} swing on their own, all on the same axis, without touching each other.`,
      need: [{ qty: 1, kind: "printed", text: `${ring0} (with everything inside)` }, ...crescents.map((c) => ({ qty: 1, kind: "printed" as const, text: c.name })), ...needFor(installs)],
      focus: [0],
      moving: 0,
      install: installs,
      labels: crescents.map((c) => c.id),
    });
  } else {
    const j0 = m.joints[0];
    const installs = jointInstalls(0, ["pin", "cap", "collar", "washer"]);
    steps.push({
      ...base,
      title: `Mount ${ring0} on the stand`,
      goal: `${ring0}, with everything inside it, hangs on the stand on ${plural(j0.pivotCount, "pin")}.`,
      actions: [
        j0.config === "frame" ? `Set ${ring0} on the stand.` : `Set ${ring0} (with everything inside) into the stand with its pivot holes lined up with the stand's.`,
        ...pinActions(j0, "the stand", ring0),
      ],
      check: j0.config === "frame" ? undefined : `The whole gimbal swings freely in the stand, with a hair of end play.`,
      need: [{ qty: 1, kind: "printed", text: `${ring0} (with everything inside)` }, ...needFor(installs)],
      focus: [0],
      moving: 0,
      install: installs,
      labels: j0.pivots.map((_, q) => pivotKey(0, q)),
    });
  }

  // ---- 6. the ball
  const seat = d.platform.seat;
  steps.push({
    ...base,
    title: m.platform.topSeat ? "Add the ball and the top cup" : "Add the ball",
    goal: m.platform.topSeat ? "The ball sits in the bottom cup; the top cup closes over it so it can't fall out." : "The ball sits in its seat on the platform.",
    actions:
      seat === "caged"
        ? ["Flex the cage prongs apart and pop the ball in."]
        : m.platform.topSeat
          ? [
              "Set the ball in the bottom cup.",
              `Fit the top cup over it, its spokes against ${nameOf(N - 1)}.`,
              "Spin-test everything first, then glue the top cup's spoke tips in place.",
            ]
          : ["Set the ball in its seat."],
    need: [{ qty: 1, kind: "other", text: `Ball Ø${f1(2 * m.platform.ballRadius)} mm` }, ...(m.platform.topSeat ? [{ qty: 1, kind: "printed" as const, text: "Top cup" }] : [])],
    focus: [m.platform.body],
    focusStand: false,
    focusSats: false,
    showBall: true,
    installTags: ["top-cup"],
  });

  // ---- 7. final checks
  steps.push({
    ...base,
    title: "Final checks",
    goal: "Make sure every joint runs freely before any glue goes on the caps.",
    actions: [
      "Swing each ring through its full range by hand. Nothing should catch or rub.",
      "Push each ring along its pins: you should feel a tiny bit of end play, not a clunk.",
      "Let it settle: the ball platform should come to rest level.",
      "Leave the cap plugs unglued for a week of display; glue them only if all is well.",
    ],
    check: "If a joint binds, the usual cause is a squeezed bushing (ream it) or a pin pushed too far (pull it back slightly).",
    need: [],
    showBall: true,
  });
  return steps;
}
