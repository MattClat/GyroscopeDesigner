// Prints a resolver report for every preset (milestone 1 "spreadsheet check").
import { test } from "vitest";
import { PRESETS } from "../src/model/presets";
import { resolve } from "../src/engine/resolver";
import { runDrc } from "../src/engine/drc";
import { runSweep } from "../src/engine/sweep";

const f = (x: number, d = 2) => x.toFixed(d);

test("preset report", () => {
  for (const p of PRESETS) {
    const m = resolve(p.make());
    const sweep = runSweep(m);
    const drc = runDrc(m, sweep);
    const lines: string[] = [];
    lines.push(`\n=== ${p.name}  (resolve ${f(m.resolveMs, 1)} ms, sweep ${sweep.ms} ms / ${sweep.poses} poses)`);
    lines.push(`OD ${f(m.outerDiameter)}  center height ${f(m.centerHeight)}  mass ${f(m.totalMass, 1)} g  tip ${m.tipOverAngle?.toFixed(1)}°  rest ${m.restPose.angles.join(",")} tilt ${f(m.restPose.platformTilt,1)}`);
    for (const r of m.rings)
      lines.push(`  ${r.name.padEnd(14)} Ro ${f(r.Ro)} Ri ${f(r.Ri)} t ${f(r.t)} w ${f(r.w)} env ${f(r.envelope)} open ${f(r.openingRadius)} mass ${f(r.mass.m, 1)} g`);
    lines.push(`  platform env ${f(m.platform.envelope)} ballast ${f(m.platform.ballast.mass)} g @ ${f(m.platform.ballast.offsetBelowCenter)} retention ${f(m.platform.retentionAngle, 1)}°`);
    for (const j of m.joints) {
      const pv = j.pivots[0];
      lines.push(`  J${j.index} ${j.label.padEnd(28)} ${j.config.padEnd(14)} pins ${j.pivotCount} gap ${f(j.axialGapAtAxis)} pads ${pv ? f(pv.parentPadH) + "/" + f(pv.childPadH) : "-"} face ${f(j.faceGap)} pin ${j.pin.stockLength ?? "X"} (${f(j.pin.requiredMin,1)}-${f(j.pin.requiredMax,1)}) floor ${pv?.floorThickness?.toFixed(2) ?? "-"} cap ${pv?.cap ? f(pv.cap.to - pv.cap.from) : "-"} float ${f(j.axialFloat.worstMin)}..${f(j.axialFloat.worstMax)}`);
    }
    for (const s of m.subassemblies)
      lines.push(`  sub J${s.joint}: m ${f(s.mass, 1)} d ${f(s.dBelow)} ${s.status} T ${s.period?.toFixed(2) ?? "-"} rest ${f(s.restAngle, 1)}`);
    lines.push(`  fit: clearance worst ${f(m.fit.runningClearance.worstMin, 4)} nominal ${f(m.fit.runningClearance.nominal, 4)}; interference ${f(m.fit.interferenceMin, 3)}..${f(m.fit.interferenceMax, 3)}`);
    lines.push(`  stand ${m.stand.kind} inner ${f(m.stand.innerAlongAxis)} arm ${f(m.stand.armThickness)} base r ${m.stand.base?.radius.toFixed(1)}`);
    lines.push(`  DRC: ${drc.errors} errors, ${drc.warnings} warnings, ${drc.infos} info`);
    for (const x of drc.findings) lines.push(`    [${x.severity}] ${x.rule} ${x.message}`);
    console.log(lines.join("\n"));
  }
});
