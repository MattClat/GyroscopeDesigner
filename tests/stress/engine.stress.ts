// Stress test: hundreds of random designs through the whole engine (resolve, checks and their quick
// fixes, sweep, size, assembly guide, README). Run with `npm run test:stress` (SEED / N to vary).
//
// Fails on: a crash anywhere, NaN in the model, a limited joint resting past its stops, a locked joint
// moving, a ring with no material, and a quick fix that crashes when applied.
// Reports (doesn't fail): quick fixes that don't clear their finding. A few are best guesses on
// unusual designs (very long moon axle pins, a connector ring with nowhere to pin, a crescent shrunk
// against its parent).
import { expect, it } from "vitest";
import { assemblySequence } from "../../src/engine/assembly";
import { overallDimensions } from "../../src/engine/dimensions";
import { runDrc } from "../../src/engine/drc";
import { readme } from "../../src/engine/report";
import { resolve } from "../../src/engine/resolver";
import { runSweep } from "../../src/engine/sweep";
import { randomDesign, seeded } from "./randomDesign";

/** NaN anywhere in the model (Infinity is used on purpose, e.g. "the crescents never overlap"). */
function nanPaths(o: unknown, path: string, out: string[], depth = 0) {
  if (out.length > 5 || depth > 6) return;
  if (typeof o === "number") {
    if (Number.isNaN(o)) out.push(path);
    return;
  }
  if (Array.isArray(o)) return o.slice(0, 50).forEach((x, i) => nanPaths(x, `${path}[${i}]`, out, depth + 1));
  if (o && typeof o === "object")
    for (const [k, v] of Object.entries(o)) if (k !== "design" && k !== "provenance" && typeof v !== "function") nanPaths(v, `${path}.${k}`, out, depth + 1);
}

it("random designs: no crashes, no NaN, joints behave, quick fixes apply", () => {
  const N = Number(process.env.N ?? 300);
  const rnd = seeded();
  const failures: string[] = [];
  const weakFixes = new Map<string, number>();
  for (let k = 0; k < N; k++) {
    const { design: d, log } = randomDesign(rnd);
    const where = log.join(", ");
    try {
      const m = resolve(d);
      const drc = runDrc(m, k % 15 === 0 ? runSweep(m) : null);
      overallDimensions(m);
      assemblySequence(m);
      readme(m, drc);
      const nan: string[] = [];
      nanPaths(m, "model", nan);
      if (nan.length) failures.push(`NaN at ${nan[0]} :: ${where}`);
      m.joints.forEach((jt, i) => {
        const a = m.restPose.angles[i];
        const spec = i === 0 ? d.anchor.joint : i < d.rings.length ? d.rings[i].joint : d.platform.joint;
        if (spec.type === "limited" && spec.limits && spec.limits.min < spec.limits.max && (a < spec.limits.min - 0.5 || a > spec.limits.max + 0.5))
          failures.push(`${jt.label} rests at ${a}°, outside ${spec.limits.min}…${spec.limits.max}° :: ${where}`);
        if (spec.type === "fixed" && Math.abs(((a - spec.initialAngle + 540) % 360) - 180) > 0.1)
          failures.push(`${jt.label} is locked at ${spec.initialAngle}° but rests at ${a}° :: ${where}`);
      });
      for (const r of m.rings) if (!(r.Ri > 0 && r.t > 0 && r.w > 0)) failures.push(`${r.name} has Ri ${r.Ri}, t ${r.t}, w ${r.w} :: ${where}`);
      for (const f of drc.findings) {
        if (!f.fix) continue;
        try {
          const x = structuredClone(d);
          f.fix.apply(x);
          const m2 = resolve(x);
          if (f.severity !== "info" && !f.key.startsWith("ENV-02") && runDrc(m2, null).findings.some((g) => g.key === f.key)) {
            const label = `${f.rule} "${f.fix.label.replace(/[0-9.]+/g, "#")}"`;
            weakFixes.set(label, (weakFixes.get(label) ?? 0) + 1);
          }
        } catch (e) {
          failures.push(`fix "${f.fix.label}" for ${f.rule} crashed: ${(e as Error).message} :: ${where}`);
        }
      }
    } catch (e) {
      failures.push(`crash: ${(e as Error).message} :: ${where}`);
    }
  }
  for (const [label, n] of weakFixes) console.log(`quick fix didn't clear its finding x${n}: ${label}`);
  expect(failures.slice(0, 10)).toEqual([]);
}, 600_000);
