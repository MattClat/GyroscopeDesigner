// Design rule checks on the resolved model. Errors block export unless overridden with a typed acknowledgement.
import { BUSHING_ALLOW_PRESSURE, defaultRing, MATERIALS, PIN_YIELD, RING_PALETTE } from "../model/defaults";
import type { GyroDesign, JointSpec } from "../model/schema";
import { MAX_RINGS, MIN_RINGS } from "../model/schema";
import { G_ACC } from "./resolver";
import { freeSwingRange, type SweepResult } from "./sweep";
import type { ResolvedJoint, ResolvedModel } from "./types";
import type { Vec3 } from "./vec";
import { cross, DEG, dot, len, mulMV, scale, sub, wrapPi } from "./vec";

export type Severity = "error" | "warning" | "info";

export interface RuleDef {
  id: string;
  rule: string;
  severity: Severity | "error/warning";
}

export const RULES: RuleDef[] = [
  { id: "ENV-01", rule: "Child envelope clears the parent's inner surface by the running gap at all angles (analytic)", severity: "error" },
  { id: "ENV-02", rule: "Sampled sweep: every joint stepped through its range, interference test", severity: "error" },
  { id: "ENV-04", rule: "Moon crescents clear each other and the inner gimbal at every angle about the shared axis", severity: "error" },
  { id: "ENV-03", rule: "Features inside a joint's axis zone are bodies of revolution about that axis", severity: "error" },
  { id: "FIT-01", rule: "Pin-to-bore running clearance after bushing press >= 0.005 mm worst case", severity: "error/warning" },
  { id: "FIT-02", rule: "Axial float within 0.1 to 0.6 mm worst case", severity: "warning" },
  { id: "FIT-03", rule: "A stocked pin length satisfies engagement and cap depth", severity: "error" },
  { id: "FIT-04", rule: "Bushing keeps positive interference in its pocket worst case", severity: "warning" },
  { id: "FIT-05", rule: "Pin slips into its through hole without force worst case", severity: "warning" },
  { id: "MFG-01", rule: "Wall around every bushing pocket and pin hole >= process minimum", severity: "error" },
  { id: "MFG-02", rule: "Ring wall >= bushing length + floor or lip allowance", severity: "error" },
  { id: "MFG-03", rule: "Each part has a flat print face and no overhang beyond the profile limit", severity: "warning" },
  { id: "MFG-04", rule: "Part fits the printer build volume", severity: "error" },
  { id: "MFG-05", rule: "Decoration cutouts keep minimum ligament and pivot keep-out", severity: "error" },
  { id: "ASM-01", rule: "Each child, with bushings fitted, passes into its parent (coplanar, turned 90°, or through a C opening)", severity: "error" },
  { id: "ASM-02", rule: "Every pin is insertable along a clear straight path from outside at its assembly step", severity: "error" },
  { id: "ASM-03", rule: "Bushing press access: tool path to each pocket is open before nesting", severity: "error" },
  { id: "PHY-01", rule: "Each subassembly CG at or below its pivot axis (unless intentionally neutral)", severity: "warning" },
  { id: "PHY-02", rule: "Ball stays seated at the maximum expected platform tilt", severity: "warning" },
  { id: "PHY-03", rule: "Ring diameter change under load < half the axial float", severity: "warning" },
  { id: "PHY-04", rule: "Sculpture tip-over angle >= 20 degrees", severity: "warning" },
  { id: "PHY-05", rule: "Pin bending and bushing bearing pressure under weight x shock factor", severity: "info" },
  { id: "ARC-01", rule: "Every joint keeps at least one pivot on both rings' arcs", severity: "error" },
  { id: "ARC-02", rule: "C-ring ends keep at least the end margin of material past the nearest pivot boss", severity: "error" },
  { id: "ARC-03", rule: "Single-pin joints use stacked bushings, a collar, and pass bending / edge-pressure checks", severity: "error" },
  { id: "GEO-01", rule: "Pivot bosses on the same ring don't overlap", severity: "error" },
  { id: "GEO-02", rule: "Moon crescents need a two-sided horizontal anchor (side trunnion)", severity: "error" },
  { id: "CAD-01", rule: "Everything the design relies on is in the exported CAD", severity: "warning" },
  { id: "LIM-01", rule: "Ring count is between 1 and 5", severity: "error" },
  { id: "LIM-02", rule: "Swing limits are in order and contain the joint's initial angle", severity: "warning" },
];

export interface Fix {
  label: string;
  apply: (d: GyroDesign) => void;
}

export interface Finding {
  key: string;
  rule: string;
  severity: Severity;
  message: string;
  measured?: string;
  limit?: string;
  parts: string[];
  /** world-space point (relative to gyro center, zero pose) to zoom to */
  focus?: Vec3;
  fix?: Fix;
  overridden?: boolean;
}

export interface DrcResult {
  findings: Finding[];
  errors: number;
  warnings: number;
  infos: number;
  blocking: number;
  passed: string[];
}

const f2 = (x: number, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : "—");

export function jointSpecRef(d: GyroDesign, j: number): JointSpec {
  if (j === 0) return d.anchor.joint;
  if (j < d.rings.length) return d.rings[j].joint;
  return d.platform.joint;
}

function jointWorldAxis(m: ResolvedModel, j: number): Vec3 {
  return m.subassemblies[j]?.axisWorld ?? [1, 0, 0];
}

function pivotWorld(m: ResolvedModel, jt: ResolvedJoint, s: number): Vec3 {
  return scale(jointWorldAxis(m, jt.index), s * (jt.pivots[0]?.childPadFace ?? 0));
}

export function runDrc(m: ResolvedModel, sweep?: SweepResult | null): DrcResult {
  const d = m.design;
  const proc = d.process;
  const out: Finding[] = [];
  const N = m.rings.length;
  const add = (f: Finding) => out.push(f);
  const partRing = (i: number) => `ring:${d.rings[i]?.id ?? i}`;
  const partJoint = (j: number) => `joint:${j}`;

  // ---------------- LIM-01
  if (d.rings.length < MIN_RINGS || d.rings.length > MAX_RINGS)
    add({
      key: "LIM-01",
      rule: "LIM-01",
      severity: "error",
      message: `Design has ${d.rings.length} rings; the designer supports ${MIN_RINGS} to ${MAX_RINGS}.`,
      measured: `${d.rings.length}`,
      limit: `${MIN_RINGS}–${MAX_RINGS}`,
      parts: [],
      fix: d.rings.length > MAX_RINGS ? { label: `Remove rings beyond ${MAX_RINGS}`, apply: (x) => void x.rings.splice(MAX_RINGS) } : undefined,
    });

  // ---------------- LIM-02: swing limits
  {
    const named: { key: string; label: string; spec: { type: string; limits?: { min: number; max: number }; initialAngle: number }; part: string; fix: (x: GyroDesign) => { limits?: { min: number; max: number }; initialAngle: number } }[] = [
      ...m.joints.map((jt) => ({ key: `joint:${jt.index}`, label: jt.label, spec: jointSpecRef(d, jt.index), part: partJoint(jt.index), fix: (x: GyroDesign) => jointSpecRef(x, jt.index) })),
      ...(d.moon?.enabled
        ? (["big", "small"] as const).map((w) => ({ key: `moon:${w}`, label: d.moon![w].name, spec: d.moon![w], part: `moon-${w}`, fix: (x: GyroDesign) => x.moon![w] }))
        : []),
    ];
    for (const n of named) {
      const lim = n.spec.type === "limited" ? n.spec.limits : undefined;
      if (!lim) continue;
      if (!(lim.min < lim.max))
        add({
          key: `LIM-02:${n.key}:order`,
          rule: "LIM-02",
          severity: "error",
          message: `${n.label}: swing limits ${f2(lim.min, 0)}…${f2(lim.max, 0)}° are reversed or empty, so the joint can't move.`,
          parts: [n.part],
          fix: { label: "Swap the limits", apply: (x) => { const s = n.fix(x); if (s.limits) s.limits = { min: Math.min(lim.min, lim.max), max: Math.max(lim.min, lim.max) }; } },
        });
      else if (n.spec.initialAngle < lim.min || n.spec.initialAngle > lim.max)
        add({
          key: `LIM-02:${n.key}:initial`,
          rule: "LIM-02",
          severity: "warning",
          message: `${n.label}: initial angle ${f2(n.spec.initialAngle, 0)}° is outside its ${f2(lim.min, 0)}…${f2(lim.max, 0)}° swing; it rests against the nearer stop.`,
          parts: [n.part],
          fix: {
            label: "Move the initial angle inside the limits",
            apply: (x) => { const s = n.fix(x); s.initialAngle = Math.min(lim.max, Math.max(lim.min, s.initialAngle)); },
          },
        });
    }
  }

  // ---------------- moon crescents on the anchor axis
  const moon = m.moon;
  if (moon) {
    if (d.rings.length > 3)
      add({
        key: "LIM-01:moon",
        rule: "LIM-01",
        severity: "error",
        message: `With the moon crescents, the inner gimbal takes 1 to 3 rings (has ${d.rings.length}).`,
        measured: `${d.rings.length}`,
        limit: "1–3",
        parts: [],
        fix: { label: "Keep the inner 3 rings", apply: (x) => void x.rings.splice(0, x.rings.length - 3) },
      });
    if (d.anchor.style !== "side-trunnion")
      add({
        key: "GEO-02",
        rule: "GEO-02",
        severity: "error",
        message: "The crescents are pinned at both ends of the anchor axis, which needs the side-trunnion anchor.",
        parts: ["stand"],
        fix: { label: "Use the side-trunnion anchor", apply: (x) => void ((x.anchor.style = "side-trunnion"), (x.stand.kind = "auto")) },
      });
    const g = d.layout.defaultRadialGap;
    if (moon.clearance.min < Math.max(proc.gapRange[0] / 2, Math.min(g, 1)))
      add({
        key: "ENV-04:tips",
        rule: "ENV-04",
        severity: "error",
        message: `The two crescents can touch near x = ${moon.clearance.x} mm as they turn (gap ${f2(moon.clearance.min)} mm): their tips overlap along the axis at similar radii.`,
        measured: `${f2(moon.clearance.min)} mm`,
        limit: `≥ ${f2(Math.max(proc.gapRange[0] / 2, Math.min(g, 1)))} mm`,
        parts: moon.crescents.map((c) => c.id),
        fix: { label: "Shorten the small crescent's tip span by 15°", apply: (x) => void (x.moon!.small.coverage = Math.max(120, x.moon!.small.coverage - 15)) },
      });
    for (const c of moon.crescents) {
      const spec = d.moon![c.key];
      const inner = c.ring.innerClearance;
      const need = m.rings[0].envelope + g;
      if (inner < need - 0.01)
        add({
          key: `ENV-04:${c.key}`,
          rule: "ENV-04",
          severity: "error",
          message: `${c.name}: its back (inner edge ${f2(inner)} mm from center) doesn't clear the inner gimbal's ${f2(m.rings[0].envelope)} mm envelope by the ${f2(g)} mm gap.`,
          measured: `${f2(inner)} mm`,
          limit: `≥ ${f2(need)} mm`,
          parts: [c.id],
          fix: { label: "Let its radius size itself", apply: (x) => void (x.moon![c.key].radius = "auto") },
        });
      const cWant = c.pin.ok ? null : pinLengthToStock(c.pin);
      if (!c.pin.ok)
        add({
          key: `FIT-03:${c.key}`,
          rule: "FIT-03",
          severity: "error",
          message: `${c.name}: ${c.pin.note}`,
          parts: [c.id],
          fix:
            cWant !== null
              ? {
                  label: `Add ${cWant} mm pins to the stocked lengths`,
                  apply: (x) => {
                    if (!x.hardware.pin.availableLengths.includes(cWant)) x.hardware.pin.availableLengths.push(cWant);
                    x.hardware.pin.availableLengths.sort((a, b) => a - b);
                  },
                }
              : undefined,
        });
      const fl = c.axialFloat;
      if (fl.worstMin < 0.1 - 1e-9 || fl.worstMax > 0.6 + 1e-9)
        add({
          key: `FIT-02:${c.key}`,
          rule: "FIT-02",
          severity: "warning",
          message: `${c.name} on its stand arm: axial float ${f2(fl.worstMin)}–${f2(fl.worstMax)} mm worst case.`,
          measured: `${f2(fl.worstMin)}–${f2(fl.worstMax)} mm`,
          limit: "0.10–0.60 mm",
          parts: [c.id],
        });
      const bv = proc.buildVolume;
      if (2 * c.ring.Ro > Math.max(bv.x, bv.y))
        add({
          key: `MFG-04:${c.key}`,
          rule: "MFG-04",
          severity: "error",
          message: `${c.name} (R${f2(c.ring.Ro, 1)}) may not fit the ${bv.x} x ${bv.y} mm bed.`,
          parts: [c.id],
        });
      if (spec.thicknessRatio * c.ring.Ro < m.hw.Lb + proc.floorMin)
        add({
          key: `MFG-02:${c.key}`,
          rule: "MFG-02",
          severity: "info",
          message: `${c.name}: back thickness raised to ${f2(c.ring.t)} mm so the axle pin has room.`,
          parts: [c.id],
        });
    }
  }

  // ---------------- ENV-01 / gap range
  for (const jt of m.joints) {
    if (jt.config === "frame") continue;
    if (moon && jt.index === 0) continue; // ring 0 sits between the crescents: ENV-04 above
    const c = jt.envelopeClearance;
    const gap = jt.index === 0 ? m.stand.gap : m.rings[jt.index - 1]?.gapToChild ?? d.layout.defaultRadialGap;
    const floor = proc.gapRange[0] / 2;
    const limited = jt.type === "limited" || jt.type === "fixed";
    if (limited && c.nominal < gap - 0.01) {
      add({
        key: `ENV-01:limited:${jt.index}`,
        rule: "ENV-01",
        severity: "info",
        message:
          jt.type === "fixed"
            ? `${jt.label}: the child reaches into the parent's opening (would hit at full spin); it is locked at ${f2(jt.initialAngle, 0)}°, which the sampled sweep checks.`
            : `${jt.label}: the child reaches into the parent's opening (would hit at full spin); it relies on the ${jt.limits?.min ?? "?"}…${jt.limits?.max ?? "?"}° swing limits, which the sampled sweep checks.`,
        parts: [partJoint(jt.index)],
      });
    } else if (c.nominal < gap - 0.01 || c.nominal < floor) {
      const deficit = Math.max(gap, floor) - c.nominal;
      const swing = jt.index > 0 && m.rings[jt.index]?.crescent && d.rings[jt.index]?.crescent.sizeToParent !== "auto" ? freeSwingRange(m, jt.index) : null;
      add({
        key: `ENV-01:${jt.index}`,
        rule: "ENV-01",
        severity: "error",
        message: `${jt.label}: the child's swept envelope clears the parent by ${f2(c.nominal)} mm, less than ${c.nominal < floor ? `the ${f2(floor)} mm process floor` : `the ${f2(gap)} mm running gap`}.`,
        measured: `${f2(c.nominal)} mm`,
        limit: `≥ ${f2(Math.max(gap, floor))} mm`,
        parts: [partJoint(jt.index)],
        focus: pivotWorld(m, jt, 1),
        fix:
          swing && !swing.full && Math.floor(swing.max) > Math.ceil(swing.min)
            ? {
                label: `Limit the swing to ${Math.ceil(swing.min)}…${Math.floor(swing.max)}° (collision-free)`,
                apply: (x) => {
                  const spec = jointSpecRef(x, jt.index);
                  spec.type = "limited";
                  spec.limits = { min: Math.ceil(swing.min), max: Math.floor(swing.max) };
                },
              }
            : gap < floor && jt.index > 0
            ? { label: `Set running gap to the layout default`, apply: (x) => void (x.rings[jt.index - 1].gapToChild = "auto") }
            : d.layout.sizingMode === "outside-in" && d.layout.outerDiameter !== "auto"
            ? {
                label: `Grow outer diameter by ${f2(2 * deficit + 0.5, 1)} mm`,
                apply: (x) => {
                  if (x.layout.outerDiameter !== "auto") x.layout.outerDiameter = round1((x.layout.outerDiameter as number) + 2 * deficit + 0.5);
                },
              }
            : undefined,
      });
    }
    const [gMin, gMax] = proc.gapRange;
    if (jt.index > 0 && (gap < gMin - 1e-9 || gap > gMax + 1e-9))
      add({
        key: `ENV-01:gap:${jt.index}`,
        rule: "ENV-01",
        severity: "warning",
        message: `${jt.label}: running gap ${f2(gap)} mm is outside the ${proc.name} range ${gMin}–${gMax} mm.`,
        measured: `${f2(gap)} mm`,
        limit: `${gMin}–${gMax} mm`,
        parts: [partJoint(jt.index)],
      });
  }
  // platform fits inside the innermost ring
  if (d.platform.mount !== "joint" && N > 0) {
    const inner = m.rings[N - 1];
    const clear = inner.innerClearance - m.platform.envelope;
    if (clear < inner.gapToChild - 0.01)
      add({
        key: "ENV-01:platform",
        rule: "ENV-01",
        severity: "error",
        message: `Platform envelope (ball + seat + ballast, ${f2(m.platform.envelope)} mm) clears ${inner.name} by ${f2(clear)} mm; needs ${f2(inner.gapToChild)} mm.`,
        measured: `${f2(clear)} mm`,
        limit: `≥ ${f2(inner.gapToChild)} mm`,
        parts: ["platform", partRing(N - 1)],
        fix:
          d.layout.sizingMode === "outside-in"
            ? { label: "Switch to inside-out sizing", apply: (x) => void (x.layout.sizingMode = "inside-out") }
            : undefined,
      });
  }
  // rings collapsed by outside-in sizing
  m.rings.forEach((r, i) => {
    if (r.Ri <= r.w / 2 + 1 || r.Ro <= r.t + 0.5)
      add({
        key: `ENV-01:size:${i}`,
        rule: "ENV-01",
        severity: "error",
        message: `${r.name} has no room: inner radius ${f2(r.Ri)} mm. Too many rings for this outer diameter.`,
        parts: [partRing(i)],
        fix:
          d.layout.outerDiameter !== "auto"
            ? { label: "Let the outer diameter size itself (inside-out)", apply: (x) => void ((x.layout.sizingMode = "inside-out"), (x.layout.outerDiameter = "auto")) }
            : undefined,
      });
  });

  // ---------------- ENV-02
  if (!sweep)
    add({
      key: "ENV-02:pending",
      rule: "ENV-02",
      severity: "info",
      message: "Sampled sweep not run since the last edit. Run the sweep test (viewport toolbar); it also runs before export.",
      parts: [],
    });
  else if (sweep.collisions.length > 0) {
    const pairs = new Map<string, (typeof sweep.collisions)[number]>();
    for (const c of sweep.collisions) {
      const key = `${c.a}|${c.b}`;
      const prev = pairs.get(key);
      if (!prev || c.depth > prev.depth) pairs.set(key, c);
    }
    for (const [key, c] of pairs)
      add({
        key: `ENV-02:${key}`,
        rule: "ENV-02",
        severity: "error",
        message: `${c.aName} hits ${c.bName} by ${f2(c.depth)} mm at joint angles [${c.angles.map((a) => a.toFixed(0)).join(", ")}]°.`,
        measured: `${f2(c.depth)} mm penetration`,
        limit: "0",
        parts: [c.a, c.b],
        focus: c.point,
      });
  }

  // ---------------- ENV-03 + MFG-05 decoration
  m.rings.forEach((r, i) => {
    const deco = d.rings[i].decoration;
    if (!deco?.windows.enabled || r.windows.length === 0) return;
    const pivotAngles = pivotsOnRing(m, i).map((p) => p.angle);
    const keep = (r.bossR + deco.pivotKeepOut) / r.Rmid;
    for (const w of r.windows) {
      for (const pa of pivotAngles) {
        const dist = Math.abs(wrapPi(w.center - pa)) - w.halfAngle;
        if (dist < keep)
          add({
            key: `ENV-03:${i}:${w.center.toFixed(2)}`,
            rule: "ENV-03",
            severity: "error",
            message: `${r.name}: a window cuts into the axis zone of the pivot at ${f2(pa / DEG, 0)}°.`,
            measured: `${f2(Math.max(0, dist) * r.Rmid)} mm from boss`,
            limit: `≥ ${f2(deco.pivotKeepOut)} mm`,
            parts: [partRing(i)],
            fix: { label: "Trim windows (narrower)", apply: (x) => trimWindows(x, i) },
          });
      }
    }
    const n = deco.windows.count;
    const lig = r.Rmid * ((2 * Math.PI) / n - 2 * r.windows[0].halfAngle);
    const rim = Math.min(r.windows[0].zMin - r.zMin, r.zMax - r.windows[0].zMax);
    if (lig < deco.minLigament || rim < deco.minLigament)
      add({
        key: `MFG-05:${i}`,
        rule: "MFG-05",
        severity: "error",
        message: `${r.name}: window ligament ${f2(Math.min(lig, rim))} mm is below the ${f2(deco.minLigament)} mm minimum.`,
        measured: `${f2(Math.min(lig, rim))} mm`,
        limit: `≥ ${f2(deco.minLigament)} mm`,
        parts: [partRing(i)],
        fix: { label: "Trim windows", apply: (x) => trimWindows(x, i) },
      });
  });

  // ---------------- FIT-01 / FIT-04 / FIT-05
  const fit = m.fit;
  const rc = fit.runningClearance;
  const anyBushing = m.joints.some((j) => j.pivots.some((p) => p.bushings.length > 0));
  if (anyBushing) {
    if (rc.worstMin < 0.005) {
      const sev: Severity = rc.worstMin < 0 ? "error" : "warning";
      add({
        key: "FIT-01",
        rule: "FIT-01",
        severity: sev,
        message:
          sev === "error"
            ? `Pin will bind worst case: bore after press ${f2(fit.boreAfterPress.min, 4)} mm vs pin max ${f2(d.hardware.pin.diameter.nominal + d.hardware.pin.diameter.plus, 4)} mm.`
            : `Joints may bind: worst-case running clearance ${f2(rc.worstMin, 4)} mm. Dominant: ${rc.contributors[0]?.name}.`,
        measured: `${f2(rc.worstMin, 4)} mm`,
        limit: "≥ 0.005 mm",
        parts: m.joints.filter((j) => j.pivots.length).map((j) => partJoint(j.index)),
        fix: !d.hardware.ream.enabled
          ? (() => {
              // a running fit on this pin, whatever its size
              const min = round2(d.hardware.pin.diameter.nominal + 0.01);
              const max = round2(d.hardware.pin.diameter.nominal + 0.02);
              return { label: `Plan reaming to ${f2(min, 3)}–${f2(max, 3)} mm after pressing`, apply: (x: GyroDesign) => void (x.hardware.ream = { enabled: true, min, max }) };
            })()
          : d.process.pocket.style === "crush-ribs" && d.process.pocket.ribInterference > 0.06
            ? { label: "Lower rib interference by 0.05 mm", apply: (x) => void (x.process.pocket.ribInterference = round2(x.process.pocket.ribInterference - 0.05)) }
            : undefined,
      });
    }
    if (fit.interferenceMin <= 0 && !d.hardware.ream.enabled)
      add({
        key: "FIT-04",
        rule: "FIT-04",
        severity: "warning",
        message: `Bushing may be loose in its pocket worst case (interference ${f2(fit.interferenceMin, 3)} mm). Use retaining compound or raise rib interference.`,
        measured: `${f2(fit.interferenceMin, 3)} mm`,
        limit: "> 0",
        parts: [],
        fix: {
          label: `Raise rib interference by ${f2(-fit.interferenceMin + 0.03, 2)} mm`,
          apply: (x) => void (x.process.pocket.ribInterference = round2(x.process.pocket.ribInterference - fit.interferenceMin + 0.03)),
        },
      });
    if (fit.slipClearance.worstMin < 0)
      add({
        key: "FIT-05",
        rule: "FIT-05",
        severity: "warning",
        message: `Slip hole may grip the pin worst case (${f2(fit.slipClearance.worstMin, 3)} mm).`,
        measured: `${f2(fit.slipClearance.worstMin, 3)} mm`,
        limit: "≥ 0",
        parts: [],
        fix: { label: "Widen slip fit by 0.03 mm", apply: (x) => void (x.process.slipFit = [x.process.slipFit[0] + 0.03, x.process.slipFit[1] + 0.03]) },
      });
  }

  // ---------------- per joint: FIT-02, FIT-03, ARC-01, ASM, PHY-05
  for (const jt of m.joints) {
    const j = jt.index;
    const spec = jointSpecRef(d, j);
    if (jt.config === "frame") continue;
    if (jt.config === "none" || jt.pivotCount === 0) {
      add({
        key: `ARC-01:${j}`,
        rule: "ARC-01",
        severity: "error",
        message: `${jt.label}: no pivot position has material on both rings. ${jt.pivotSignsLost.map((l) => l.reason).join("; ")}.`,
        parts: [partJoint(j)],
        fix: crescentJoint(m, j) ? insertFullRingFix(m, j) : snapOpeningFix(m, j),
      });
      continue;
    }
    if (spec.pivotCount === 2 && jt.pivotCount < 2)
      add({
        key: `ARC-01:2:${j}`,
        rule: "ARC-01",
        severity: "error",
        message: `${jt.label}: two pins requested but only one pivot keeps material on both rings (${jt.pivotSignsLost.map((l) => l.reason).join("; ")}).`,
        parts: [partJoint(j)],
        fix: snapOpeningFix(m, j) ?? { label: "Switch joint to 1-pin", apply: (x) => void (jointSpecRef(x, j).pivotCount = "auto") },
      });
    else if (jt.pivotCount === 1)
      add({
        key: `ARC-01:1pin:${j}`,
        rule: "ARC-01",
        severity: "info",
        message: `${jt.label}: 1-pin joint (${jt.pivotSignsLost.map((l) => l.reason).join("; ") || "single pivot"}). Built as a cantilever with stacked bushings and a collar.`,
        parts: [partJoint(j)],
      });

    // FIT-02 pads + float
    if (!jt.padsFit || jt.faceGap <= 0) {
      const deficit = Math.max(0, spec.axialFloat / 2 - jt.faceGap);
      const need = Math.ceil(((m.rings[j - 1]?.gapToChild ?? 0) + deficit + 0.1) * 10) / 10;
      add({
        key: `FIT-02:pads:${j}`,
        rule: "FIT-02",
        severity: "error",
        message: `${jt.label}: ${jt.notes[0] ?? "thrust pads don't fit in the gap"}`,
        measured: `face gap ${f2(jt.faceGap)} mm`,
        limit: `≥ ${f2(spec.axialFloat / 2)} mm`,
        parts: [partJoint(j)],
        focus: pivotWorld(m, jt, jt.pivotSignsKept[0]),
        fix:
          // a crescent sized against its parent ignores the running gap: shrink it instead
          j < N && d.rings[j].shape === "crescent" && d.rings[j].crescent.sizeToParent !== "auto"
            ? (() => {
                const ratio = Math.floor(((m.rings[j].Ro - 1.2 * (deficit + 0.15)) / m.rings[j - 1].Ro) * 1000) / 1000;
                return { label: `Shrink ${m.rings[j].name} to ${f2(ratio, 3)} x its parent`, apply: (x: GyroDesign) => void (x.rings[j].crescent.sizeToParent = ratio) };
              })()
            : j > 0 && j - 1 < d.rings.length
              ? {
                  label: `Increase running gap to ${f2(need, 1)} mm`,
                  apply: (x) => void (x.rings[j - 1].gapToChild = need),
                }
              : undefined,
      });
    } else {
      const fl = jt.axialFloat;
      if (fl.worstMin < 0.1 - 1e-9 || fl.worstMax > 0.6 + 1e-9) {
        const wc = fl.nominal - fl.worstMin;
        const target = Math.min(Math.max(spec.axialFloat, 0.1 + wc + 0.01), 0.6 - wc);
        add({
          key: `FIT-02:${j}`,
          rule: "FIT-02",
          severity: "warning",
          message: `${jt.label}: axial float ${f2(fl.worstMin)}–${f2(fl.worstMax)} mm worst case (RSS ${f2(fl.rssMin)}–${f2(fl.rssMax)}). Dominant: ${fl.contributors[0]?.name}.`,
          measured: `${f2(fl.worstMin)}–${f2(fl.worstMax)} mm`,
          limit: "0.10–0.60 mm",
          parts: [partJoint(j)],
          fix:
            spec.thrust === "none"
              ? { label: "Add thrust pads (boss faces) to set the end play", apply: (x) => void (jointSpecRef(x, j).thrust = "boss-face") }
              : 0.1 + wc < 0.6 - wc
                ? { label: `Set axial float to ${f2(target)} mm`, apply: (x) => void (jointSpecRef(x, j).axialFloat = round2(target)) }
                : undefined,
        });
      }
    }

    // FIT-03
    if (!jt.pin.ok) {
      const want = pinLengthToStock(jt.pin) ?? 0;
      const feasible = want > 0;
      add({
        key: `FIT-03:${j}`,
        rule: "FIT-03",
        severity: "error",
        message: `${jt.label}: ${jt.pin.note}`,
        measured: `needs ${f2(Math.max(0, jt.pin.requiredMin), 1)}–${f2(jt.pin.requiredMax, 1)} mm`,
        limit: `stock: ${d.hardware.pin.availableLengths.join(", ")}`,
        parts: [partJoint(j)],
        fix: feasible
          ? {
              label: `Add ${want} mm pins to the stocked lengths`,
              apply: (x) => {
                if (!x.hardware.pin.availableLengths.includes(want)) x.hardware.pin.availableLengths.push(want);
                x.hardware.pin.availableLengths.sort((a, b) => a - b);
              },
            }
          : undefined,
      });
    }

    // ASM-01 (ring or platform children only)
    if (j > 0) {
      const parent = m.rings[j - 1];
      const pv = jt.pivots[0];
      const child = j < N ? m.rings[j] : null;
      const childGrand = j + 1 < m.joints.length ? m.joints[j + 1] : null;
      const extentA = Math.max(
        child ? child.maxRadius : pv.childOuter,
        pv.childPadFace,
        childGrand?.pivots[0] ? childGrand.pivots[0].parentOuter + childGrand.pivots[0].parentProtrusion : 0,
      );
      const passA = extentA <= parent.openingRadius - 0.1 && jt.faceGap > 0;
      const passB = jt.faceGap > 0 && pv.childPadFace <= Math.min(pv.parentPadFace, parent.openingRadius + 10) - 0.05;
      let passC = false;
      if (!parent.arc.full && child) {
        const gapAng = (360 - parent.arc.coverage) * DEG;
        const chord = 2 * parent.Rmid * Math.sin(Math.min(Math.PI, gapAng) / 2);
        passC = chord >= child.w + 1;
      }
      if (!(passA || passB || passC))
        add({
          key: `ASM-01:${j}`,
          rule: "ASM-01",
          severity: "error",
          message: `${jt.label}: the child (with bushings fitted, ${f2(extentA)} mm) cannot pass the parent's opening (${f2(parent.openingRadius)} mm) coplanar, turned 90°, or through a C opening.`,
          measured: `${f2(extentA)} mm`,
          limit: `< ${f2(parent.openingRadius - 0.1)} mm`,
          parts: [partJoint(j)],
        });
    }

    // ASM-02
    if (jt.config === "pin-in-child")
      add({
        key: `ASM-02:press:${j}`,
        rule: "ASM-02",
        severity: spec.pinRetention === "glue" ? "info" : "warning",
        message: `${jt.label}: pin-in-child needs the pin ${spec.pinRetention === "glue" ? "glued" : "pressed"} into the child through the parent bushing during final assembly (support the child behind the hole).`,
        parts: [partJoint(j)],
      });
    if (jt.config === "cantilever" && j === 0 && d.anchor.style === "bottom-spindle")
      add({
        key: `ASM-02:spindle`,
        rule: "ASM-02",
        severity: "info",
        message: "Bottom spindle: pin is glued into ring 0 first and lowered into the post bushings; gravity retains it (collar optional).",
        parts: [partJoint(0)],
      });

    // PHY-05 / ARC-03
    const ld = jointLoads(m, jt);
    if (ld) {
      const pinAllow = PIN_YIELD[d.hardware.pin.material] / 2;
      const bushAllow = BUSHING_ALLOW_PRESSURE[d.hardware.bushing.material];
      const housingMat = j === 0 ? MATERIALS[d.stand.material] : MATERIALS[d.rings[j - 1]?.material ?? "PETG"];
      const over = ld.pinStress > pinAllow || ld.bushingPressure > bushAllow || ld.housingPressure > housingMat.allowPressure;
      const msg = `${jt.label}: ${f2(ld.force, 2)} N per pivot x${d.simulation.shockFactor} shock → pin bending ${f2(ld.pinStress, 1)} MPa (allow ${f2(pinAllow, 0)}), bushing ${f2(ld.bushingPressure, 2)} MPa (allow ${f2(bushAllow, 0)}), printed housing ${f2(ld.housingPressure, 2)} MPa (allow ${f2(housingMat.allowPressure, 0)}).`;
      if (jt.config === "cantilever" && over)
        add({
          key: `ARC-03:${j}`,
          rule: "ARC-03",
          severity: "error",
          message: msg,
          parts: [partJoint(j)],
        });
      else
        add({
          key: `PHY-05:${j}`,
          rule: "PHY-05",
          severity: over ? "warning" : "info",
          message: msg,
          parts: [partJoint(j)],
        });
    }
  }

  // ---------------- ring-level: MFG-01/02/03/04, ARC-02, GEO-01, ASM-03, PHY-03
  m.rings.forEach((r, i) => {
    const spec = d.rings[i];
    const pk = pivotsOnRing(m, i);
    // MFG-02
    if (r.t < r.minT - 1e-6)
      add({
        key: `MFG-02:${i}`,
        rule: "MFG-02",
        severity: "error",
        message: `${r.name}: wall ${f2(r.t)} mm is thinner than the ${f2(r.minT)} mm its pivots need.`,
        measured: `${f2(r.t)} mm`,
        limit: `≥ ${f2(r.minT)} mm`,
        parts: [partRing(i)],
        fix: { label: "Set wall thickness to auto", apply: (x) => void (x.rings[i].radialThickness = "auto") },
      });
    // pocket floors
    for (const jt of m.joints) {
      if (jt.child !== i) continue;
      const pv = jt.pivots.reduce<(typeof jt.pivots)[number] | undefined>(
        (w, p) => (p.floorThickness !== null && (!w || (w.floorThickness ?? Infinity) > p.floorThickness) ? p : w),
        undefined,
      );
      if (pv?.floorThickness !== null && pv?.floorThickness !== undefined && pv.floorThickness < proc.floorMin - 1e-6)
        add({
          key: `MFG-02:floor:${i}`,
          rule: "MFG-02",
          severity: "error",
          message: `${r.name}: bushing pocket floor ${f2(pv.floorThickness)} mm (needs ${f2(proc.floorMin)}).`,
          measured: `${f2(pv.floorThickness)} mm`,
          limit: `≥ ${f2(proc.floorMin)} mm`,
          parts: [partRing(i)],
          fix: { label: "Set wall thickness to auto", apply: (x) => void (x.rings[i].radialThickness = "auto") },
        });
    }
    // MFG-01: band material around each pivot hole
    const half = Math.min(-r.zMin, r.zMax);
    for (const p of pk) {
      const wall = half - Math.abs(p.z) - m.hw.ODb / 2;
      if (wall < proc.minWall - 1e-6) {
        add({
          key: `MFG-01:${i}:${p.angle.toFixed(2)}`,
          rule: "MFG-01",
          severity: "error",
          message: `${r.name}: only ${f2(wall)} mm of wall around the pivot at ${f2(p.angle / DEG, 0)}°${p.z !== 0 ? ` (offset ${f2(p.z)} mm by axis tilt)` : ""}.`,
          measured: `${f2(wall)} mm`,
          limit: `≥ ${f2(proc.minWall)} mm`,
          parts: [partRing(i)],
          fix:
            spec.profile.kind === "flat-tube"
              ? { label: "Set tube diameter to auto", apply: (x) => void (x.rings[i].radialThickness = "auto") }
              : { label: "Set axial width to auto", apply: (x) => void (x.rings[i].axialWidth = "auto") },
        });
        break;
      }
    }
    // MFG-03: overhangs on the ring profile (prints flat)
    const oh = profileOverhang(r.poly, r.zMin);
    if (oh > proc.overhangLimit + 0.5)
      add({
        key: `MFG-03:${i}`,
        rule: "MFG-03",
        severity: "warning",
        message: `${r.name}: ${f2(oh, 0)}° overhang on the ${spec.profile.kind} profile exceeds the ${proc.overhangLimit}° limit for ${proc.name}.`,
        measured: `${f2(oh, 0)}°`,
        limit: `≤ ${proc.overhangLimit}°`,
        parts: [partRing(i)],
      });
    // MFG-04
    const bv = proc.buildVolume;
    if (2 * r.envelope > Math.min(bv.x, bv.y) || r.zMax - r.zMin > bv.z)
      add({
        key: `MFG-04:${i}`,
        rule: "MFG-04",
        severity: "error",
        message: `${r.name}: Ø${f2(2 * r.envelope, 1)} mm doesn't fit the ${bv.x} x ${bv.y} mm bed.`,
        measured: `Ø${f2(2 * r.envelope, 1)} mm`,
        limit: `≤ ${Math.min(bv.x, bv.y)} mm`,
        parts: [partRing(i)],
      });
    // ARC-02
    if (!r.arc.full) {
      for (const p of pk) {
        const dStart = wrapPi(p.angle - r.arc.start);
        const dEnd = wrapPi(r.arc.end - p.angle);
        const minAng = Math.min(Math.abs(dStart), Math.abs(dEnd));
        const mm = minAng * r.Rmid - r.bossR;
        if (mm < spec.arc.endMarginFromBoss - 0.05)
          add({
            key: `ARC-02:${i}:${p.angle.toFixed(2)}`,
            rule: "ARC-02",
            severity: "error",
            message: `${r.name}: only ${f2(mm)} mm of material between a ring end and the pivot boss at ${f2(p.angle / DEG, 0)}°.`,
            measured: `${f2(mm)} mm`,
            limit: `≥ ${f2(spec.arc.endMarginFromBoss)} mm`,
            parts: [partRing(i)],
            fix: { label: "Increase coverage by 10°", apply: (x) => void (x.rings[i].arc.coverage = Math.min(360, x.rings[i].arc.coverage + 10)) },
          });
      }
    }
    // GEO-01 own vs child pivots overlap
    const own = pk.filter((p) => p.role === "own");
    const kids = pk.filter((p) => p.role === "child");
    for (const a of own)
      for (const b of kids) {
        const sep = Math.abs(wrapPi(a.angle - b.angle)) * r.Rmid;
        if (sep < 2 * r.bossR + 1)
          add({
            key: `GEO-01:${i}`,
            rule: "GEO-01",
            severity: "error",
            message: `${r.name}: its own pivot and its child's pivot are ${f2(sep)} mm apart; bosses overlap.`,
            measured: `${f2(sep)} mm`,
            limit: `≥ ${f2(2 * r.bossR + 1)} mm`,
            parts: [partRing(i)],
            fix: i + 1 < d.rings.length ? { label: "Set child axis angle to 90°", apply: (x) => void (x.rings[i + 1].joint.axisAngleInParent = 90) } : undefined,
          });
      }
    // PHY-03 ring stiffness
    const jt = m.joints[i + 1];
    if (jt && jt.pivotCount === 2) {
      const sub = m.subassemblies[i + 1];
      const P = (sub?.mass ?? 0) * 9.81e-3; // N
      const E = MATERIALS[spec.material].E;
      // crescents bend at their thinner sections near the child's pivots
      const tEff = r.crescent ? Math.min(r.t, ...r.crescent.thicknessAtPivots.filter((p) => p.role === "child").map((p) => p.thickness)) : r.t;
      const I = (r.w * tEff ** 3) / 12;
      const coef = r.arc.full ? Math.PI / 4 - 2 / Math.PI : Math.PI / 2;
      const delta = (coef * P * r.Rmid ** 3) / (E * I);
      const fl = jointSpecRef(d, i + 1).axialFloat;
      if (delta > fl / 2)
        add({
          key: `PHY-03:${i}`,
          rule: "PHY-03",
          severity: "warning",
          message: `${r.name}: diameter changes ${f2(delta, 3)} mm at its child's pivots under the child's weight (${r.arc.full ? "closed ring, 0.149" : "open C-ring, π/2"} PR³/EI).`,
          measured: `${f2(delta, 3)} mm`,
          limit: `< ${f2(fl / 2, 3)} mm`,
          parts: [partRing(i)],
          fix: (() => {
            const tNew = Math.ceil(r.t * Math.cbrt((delta / (fl / 2)) * 1.3) * 2) / 2;
            return { label: `Thicken wall to ${f2(tNew, 1)} mm`, apply: (x: GyroDesign) => void (x.rings[i].radialThickness = tNew) };
          })(),
        });
    }
    if (MATERIALS[spec.material].creepWarning && i === 0)
      add({
        key: `PHY-03:creep`,
        rule: "PHY-03",
        severity: "info",
        message: MATERIALS[spec.material].creepWarning!,
        parts: [],
      });
  });

  // ASM-03: spokes keep clear of the innermost ring's own bushing pockets
  if (N > 0 && d.platform.mount !== "joint") {
    const inner = m.rings[N - 1];
    const own = m.joints[N - 1].pivotSignsKept.map((s) => (s > 0 ? 0 : Math.PI));
    for (const sp of m.platform.spokes) {
      const al = Math.atan2(sp.to[1], sp.to[0]);
      for (const pa of own) {
        const sep = Math.abs(wrapPi(al - pa)) * inner.innerAtAxis;
        if (sep < inner.bossR + 4 + sp.r)
          add({
            key: `ASM-03:${pa.toFixed(2)}`,
            rule: "ASM-03",
            severity: "error",
            message: `A platform spoke blocks the press anvil for ${inner.name}'s bushing at ${f2(pa / DEG, 0)}°.`,
            measured: `${f2(sep)} mm`,
            limit: `≥ ${f2(inner.bossR + 4 + sp.r)} mm`,
            parts: ["platform", partRing(N - 1)],
          });
      }
    }
  }

  // ---------------- locked joints
  const lockedJoints = m.joints.filter((j) => j.type === "fixed" && j.config !== "frame" && j.pivots.length > 0);
  for (const jt of lockedJoints)
    add({
      key: `LOCK:${jt.index}`,
      rule: "PHY-01",
      severity: "info",
      message: `${jt.label} is locked at ${f2(jt.initialAngle, 0)}°: set it with an angle gauge, then glue the pins in both parts (or add a drop of glue between the thrust pads).`,
      parts: [partJoint(jt.index)],
    });
  if (lockedJoints.length) {
    const pb = m.platform.body;
    const leveling = m.subassemblies.filter((s) => s.joint <= pb && !s.axisVertical && m.joints[s.joint].type !== "fixed").length;
    add({
      key: "LOCK:leveling",
      rule: "PHY-02",
      severity: leveling === 0 ? "warning" : "info",
      message:
        leveling === 0
          ? "With these joints locked, nothing lets the ball platform swing level: it is only level while the stand is."
          : `With ${lockedJoints.map((j) => j.label.split(" → ")[1]).join(", ")} locked, the ball platform self-levels about ${leveling} axis${leveling > 1 ? "es" : ""}.`,
      parts: ["platform"],
    });
  }

  // ---------------- CAD-01: things the design relies on that the export doesn't contain
  {
    const limited = [
      ...m.joints.filter((j) => j.limits && j.pivots.length > 0).map((j) => ({ label: j.label, part: partJoint(j.index), lim: j.limits! })),
      ...(moon?.crescents ?? []).filter((c) => c.limits).map((c) => ({ label: c.name, part: c.id, lim: c.limits! })),
    ];
    for (const l of limited)
      add({
        key: `CAD-01:stops:${l.part}`,
        rule: "CAD-01",
        severity: "warning",
        message: `${l.label}: the ${f2(l.lim.min, 0)}…${f2(l.lim.max, 0)}° swing limit is only used for the checks. The exported parts have no stops, so add them in your CAD or the joint will turn past it.`,
        parts: [l.part],
      });
    m.rings.forEach((r, i) => {
      if (r.counterweight)
        add({
          key: `CAD-01:counterweight:${i}`,
          rule: "CAD-01",
          severity: "warning",
          message: `${r.name}: its balance counts on ${f2(r.counterweight.mass, 1)} g of steel near the two arc ends. The exported ring has no pockets for it, so add them in your CAD.`,
          parts: [partRing(i)],
        });
    });
    for (const jt of m.joints)
      if (jt.pivots.length > 0 && jointSpecRef(d, jt.index).detents?.length)
        add({
          key: `CAD-01:detents:${jt.index}`,
          rule: "CAD-01",
          severity: "info",
          message: `${jt.label}: the parts list includes detent magnets, but the exported parts have no pockets for them.`,
          parts: [partJoint(jt.index)],
        });
    if (d.hardware.bushing.type === "flanged")
      add({
        key: "CAD-01:flange",
        rule: "CAD-01",
        severity: "warning",
        message: `The bushing's${d.hardware.bushing.flange ? ` Ø${d.hardware.bushing.flange.od} x ${d.hardware.bushing.flange.thickness} mm` : ""} flange isn't modeled: pockets are cut for a plain sleeve. Use a plain bushing, or add room for the flange in your CAD.`,
        parts: [],
      });
    if (m.stand.kind === "wall-plate")
      add({ key: "CAD-01:wall", rule: "CAD-01", severity: "info", message: "The wall plate is exported without screw holes: drill it, or add them in your CAD.", parts: ["stand"] });
  }

  // ---------------- PHY-01
  for (const s of m.subassemblies) {
    if (s.status === "top-heavy") {
      add({
        key: `PHY-01:${s.joint}`,
        rule: "PHY-01",
        severity: "warning",
        message: `Subassembly on ${m.joints[s.joint].label} is top-heavy: CG ${f2(-s.dBelow)} mm above its axis, it will flop over.`,
        measured: `${f2(s.dBelow)} mm below`,
        limit: "≥ 0",
        parts: [partJoint(s.joint)],
        fix: !d.platform.ballast.enabled ? { label: "Enable platform ballast", apply: (x) => void (x.platform.ballast.enabled = true) } : undefined,
      });
    } else if (Math.abs(((s.restAngle - jointSpecRef(d, s.joint).initialAngle + 540) % 360) - 180) > 2 && s.status === "stable" && s.offAxis > 0.2)
      add({
        key: `PHY-01:rest:${s.joint}`,
        rule: "PHY-01",
        severity: "info",
        message: `${m.joints[s.joint].label} settles at ${f2(s.restAngle, 1)}°, not its ${f2(jointSpecRef(d, s.joint).initialAngle, 0)}° initial angle (CG off-center${m.rings[s.joint] && !m.rings[s.joint].arc.full ? ", heavy side down" : ""}). The platform is made level there.`,
        parts: [partJoint(s.joint)],
        fix:
          s.joint < d.rings.length && d.rings[s.joint].arc.coverage < 360 && d.rings[s.joint].arc.balance !== "counterweighted"
            ? { label: "Counterweight the C-ring", apply: (x) => void (x.rings[s.joint].arc.balance = "counterweighted") }
            : undefined,
      });
  }

  // ---------------- PHY-02
  const tilt = platformTiltAtRest(m);
  const need = d.simulation.expectedMaxTilt;
  if (m.platform.retentionAngle < need || tilt > m.platform.retentionAngle - 5) {
    const targetAngle = Math.min(80, Math.max(need + 5, tilt + 10));
    add({
      key: "PHY-02",
      rule: "PHY-02",
      severity: "warning",
      message:
        tilt > m.platform.retentionAngle - 5
          ? `Platform rests tilted ${f2(tilt, 1)}°, close to or past the seat's ${f2(m.platform.retentionAngle, 1)}° retention.`
          : `Seat holds the ball to ${f2(m.platform.retentionAngle, 1)}° of tilt, below the ${need}° expected disturbance.`,
      measured: `${f2(m.platform.retentionAngle, 1)}°`,
      limit: `≥ ${need}°`,
      parts: ["platform"],
      fix:
        d.platform.seat !== "caged" && targetAngle < 70
          ? { label: `Raise seat contact angle to ${f2(targetAngle, 0)}°`, apply: (x) => void (x.platform.seatContactAngle = Math.round(targetAngle)) }
          : { label: "Use a double cup (captures the ball)", apply: (x) => void (x.platform.seat = "double-cup") },
    });
  }

  // ---------------- PHY-04
  if (m.tipOverAngle !== null && m.tipOverAngle < 20) {
    const shape = d.stand.base.shape === "hexagon" ? Math.cos(30 * DEG) : 1;
    const wantR = (Math.tan(25 * DEG) * m.totalCgHeight) / shape;
    add({
      key: "PHY-04",
      rule: "PHY-04",
      severity: "warning",
      message: `Tip-over angle ${f2(m.tipOverAngle, 1)}° (CG ${f2(m.totalCgHeight, 0)} mm high over a ${f2(m.stand.footprintRadius, 0)} mm footprint).`,
      measured: `${f2(m.tipOverAngle, 1)}°`,
      limit: "≥ 20°",
      parts: ["stand"],
      fix: { label: `Widen base to Ø${f2(2 * wantR, 0)} mm`, apply: (x) => void (x.stand.base.diameter = Math.ceil(2 * wantR)) },
    });
  }
  if (!m.stand.buildFits)
    add({
      key: "MFG-04:stand",
      rule: "MFG-04",
      severity: "info",
      message: `Stand (${f2(m.stand.maxDimension, 0)} mm) exceeds the build volume; split it in your slicer or CAD and glue the halves.`,
      parts: ["stand"],
    });

  // ---------------- overrides + summary
  const ov = new Set(d.drcOverrides.map((o) => o.key));
  for (const f of out) if (ov.has(f.key)) f.overridden = true;
  const firing = new Set(out.filter((f) => f.severity !== "info").map((f) => f.rule));
  const passed = RULES.map((r) => r.id).filter((id) => !firing.has(id) && !(id === "ENV-02" && !sweep));
  const order: Record<Severity, number> = { error: 0, warning: 1, info: 2 };
  out.sort((a, b) => order[a.severity] - order[b.severity] || a.rule.localeCompare(b.rule));
  return {
    findings: out,
    errors: out.filter((f) => f.severity === "error").length,
    warnings: out.filter((f) => f.severity === "warning").length,
    infos: out.filter((f) => f.severity === "info").length,
    blocking: out.filter((f) => f.severity === "error" && !f.overridden).length,
    passed,
  };
}

// ---------------------------------------------------------------- helpers

const round1 = (x: number) => Math.round(x * 10) / 10;

/** A whole-millimetre pin length inside the required range, nearest the ideal (null if none fits). */
function pinLengthToStock(p: { requiredMin: number; requiredMax: number; ideal: number }): number | null {
  const lo = Math.ceil(Math.max(1, p.requiredMin) - 1e-9);
  const hi = Math.floor(p.requiredMax + 1e-9);
  if (hi < lo) return null;
  return Math.min(hi, Math.max(lo, Math.round(p.ideal)));
}
const round2 = (x: number) => Math.round(x * 100) / 100;

function trimWindows(x: GyroDesign, i: number) {
  const w = x.rings[i].decoration?.windows;
  if (!w) return;
  w.angularWidth = Math.max(5, w.angularWidth * 0.75);
  w.heightFraction = Math.max(0.2, w.heightFraction * 0.85);
}

interface PivotOnRing {
  angle: number;
  z: number;
  role: "own" | "child";
}

/** Pivot positions on ring i (local angles, and z offset from tilt). */
export function pivotsOnRing(m: ResolvedModel, i: number): PivotOnRing[] {
  const res: PivotOnRing[] = [];
  const own = m.joints[i];
  if (own && own.config !== "frame") for (const s of own.pivotSignsKept) res.push({ angle: s > 0 ? 0 : Math.PI, z: 0, role: "own" });
  const ch = m.joints[i + 1];
  if (ch) {
    const a = ch.axisParent;
    for (const s of ch.pivotSignsKept) {
      const s0 = ch.pivots[0]?.parentOuter ?? 0;
      res.push({ angle: Math.atan2(s * a[1], s * a[0]), z: s * a[2] * s0, role: "child" });
    }
  }
  return res;
}

const crescentJoint = (m: ResolvedModel, j: number) => !!(m.rings[j]?.crescent || m.rings[j - 1]?.crescent);

/** Insert a plain full ring between the parent and child of joint j (when crescents can't be pinned directly). */
function insertFullRingFix(m: ResolvedModel, j: number): Fix | undefined {
  if (j <= 0 || j >= m.rings.length || m.rings.length >= MAX_RINGS) return undefined;
  return {
    label: `Insert a full ring between ${m.rings[j - 1].name} and ${m.rings[j].name}`,
    apply: (x) => {
      const r = defaultRing(j, { name: "Connector ring" });
      r.profile.kind = "rectangular";
      x.rings.splice(j, 0, r);
      x.appearance.partColors[r.id] = RING_PALETTE[j % RING_PALETTE.length];
    },
  };
}

function snapOpeningFix(m: ResolvedModel, j: number) {
  // the ring that lost a pivot: child j or parent j-1
  for (const i of [j, j - 1]) {
    const r = m.rings[i];
    if (!r || r.arc.full) continue;
    const pk = pivotsOnRing(m, i).map((p) => p.angle);
    const all = [0, Math.PI];
    const ch = m.joints[i + 1];
    if (ch) {
      const base = Math.atan2(ch.axisParent[1], ch.axisParent[0]);
      all.push(base, base + Math.PI);
    }
    const angs = [...new Set([...all, ...pk].map((a) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)))].sort((a, b) => a - b);
    let best = 0;
    let bestGap = -1;
    for (let q = 0; q < angs.length; q++) {
      const a = angs[q];
      const b = q + 1 < angs.length ? angs[q + 1] : angs[0] + 2 * Math.PI;
      if (b - a > bestGap) {
        bestGap = b - a;
        best = (a + b) / 2;
      }
    }
    const deg = Math.round(((best / DEG) % 360) * 10) / 10;
    const need = 360 - ((bestGap / DEG) - (2 * (r.bossR + 3)) / r.Rmid / DEG);
    return {
      label: `Snap ${r.name}'s opening to ${deg.toFixed(0)}°${need > r.arc.coverage ? ` and coverage ${Math.ceil(need)}°` : ""}`,
      apply: (x: GyroDesign) => {
        x.rings[i].arc.openingCenter = deg;
        if (need > x.rings[i].arc.coverage) x.rings[i].arc.coverage = Math.min(360, Math.ceil(need));
      },
    };
  }
  return undefined;
}

/** Max overhang (degrees from vertical) on downward-facing edges, excluding the bed face. */
export function profileOverhang(poly: [number, number][], zMin: number) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  const ccw = area > 0;
  let worst = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dr = b[0] - a[0];
    const dz = b[1] - a[1];
    const L = Math.hypot(dr, dz);
    if (L < 1e-6) continue;
    // outward normal of a CCW polygon edge = (dz, -dr)/L
    const nz = (ccw ? -dr : dr) / L;
    const onBed = Math.max(a[1], b[1]) - zMin < 1.2;
    if (nz < -1e-6 && !onBed) worst = Math.max(worst, Math.asin(Math.min(1, -nz)) / DEG);
  }
  return worst;
}

export interface JointLoad {
  force: number;
  pinStress: number;
  bushingPressure: number;
  housingPressure: number;
}

/** Static load per pivot (N) x shock factor, pin bending stress (MPa) and bearing pressures (MPa). */
export function jointLoads(m: ResolvedModel, jt: ResolvedJoint): JointLoad | null {
  if (jt.pivots.length === 0) return null;
  const sub = m.subassemblies[jt.index];
  if (!sub) return null;
  const shock = m.design.simulation.shockFactor;
  const W = sub.mass * 9.81e-3 * shock; // N
  const a = sub.axisWorld;
  const Fv: Vec3 = [0, 0, -W];
  const Fperp = len(sub3(Fv, scale(a, dot(Fv, a))));
  const pv = jt.pivots[0];
  const d = m.hw.d;
  const Lb = m.hw.Lb;
  const nb = Math.max(1, pv.bushings.length);
  const lever = Math.max(0.3, jt.faceGap + (pv.washer ? m.hw.washerT : 0) + 0.5);
  const OD = m.hw.ODb;
  if (jt.pivotCount === 2) {
    const s = pv.childPadFace;
    const M = cross(sub.cgWorld, Fv);
    const Mperp = len(sub3(M, scale(a, dot(M, a))));
    const F = Fperp / 2 + Mperp / (2 * Math.max(s, 1));
    const Mpin = F * lever;
    return {
      force: F,
      pinStress: (32 * Mpin) / (Math.PI * d ** 3),
      bushingPressure: F / (d * Lb),
      housingPressure: F / (OD * Lb),
    };
  }
  const sgn = jt.pivotSignsKept[0];
  const pivotPos = scale(a, sgn * pv.childPadFace);
  const r = sub3(sub.cgWorld, pivotPos);
  const M = cross(r, Fv);
  const Mperp = len(sub3(M, scale(a, dot(M, a))));
  const Ls = nb * Lb;
  const Mpin = Mperp + Fperp * lever;
  return {
    force: Fperp,
    pinStress: (32 * Mpin) / (Math.PI * d ** 3),
    bushingPressure: Fperp / (d * Ls) + (6 * Mperp) / (d * Ls * Ls),
    housingPressure: Fperp / (OD * Ls) + (6 * Mperp) / (OD * Ls * Ls),
  };
}
const sub3 = sub;

/** Platform tilt (degrees) at the gravity rest pose. */
export function platformTiltAtRest(m: ResolvedModel): number {
  const pose = m.restPose;
  if (!pose) return 0;
  return pose.platformTilt;
}

export { G_ACC, mulMV };
