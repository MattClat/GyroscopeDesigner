// Stress test: random designs through the OpenCascade CAD export (about 3 s each).
// Run with `npm run test:stress` (SEED / N_CAD to vary).
//
// Fails on: a crash, any export warning (a hole, pocket or rib left out), and a printed part that is
// empty or fails OpenCascade's validity check.
import path from "node:path";
import { beforeAll, expect, it } from "vitest";
import opencascade from "replicad-opencascadejs";
import { measureVolume, setOC } from "replicad";
import { assemblySTEP, buildCad, isValidShape } from "../../src/cad/build";
import { resolve } from "../../src/engine/resolver";
import { PRESETS } from "../../src/model/presets";
import { seeded } from "./randomDesign";

beforeAll(async () => {
  const oc = await (opencascade as unknown as (o: object) => Promise<unknown>)({
    locateFile: () => path.resolve("node_modules/replicad-opencascadejs/dist/replicad_single.wasm"),
    print: () => undefined,
    printErr: () => undefined,
  });
  setOC(oc as Parameters<typeof setOC>[0]);
}, 60_000);

it("random designs export complete, valid parts", async () => {
  const N = Number(process.env.N_CAD ?? 25);
  const rnd = seeded();
  const pick = <T,>(a: readonly T[]) => a[Math.floor(rnd() * a.length)];
  const failures: string[] = [];
  for (let k = 0; k < N; k++) {
    // printable variations of the presets (the engine stress test covers the wilder edits)
    const pre = pick(PRESETS);
    const d = structuredClone(pre.make());
    const log: string[] = [pre.id];
    if (rnd() < 0.4) log.push((d.platform.seat = pick(["ring", "cup", "double-cup", "tripod", "caged"] as const)));
    if (rnd() < 0.3) {
      const r = pick(d.rings);
      log.push((r.profile.kind = pick(["spherical-band", "rectangular", "d-round", "flat-tube", "channel"] as const)));
    }
    if (rnd() < 0.3) {
      const r = pick(d.rings);
      r.arc.coverage = 200 + rnd() * 150;
      r.arc.endStyle = pick(["round", "square"] as const);
      log.push(`C-ring ${r.arc.coverage.toFixed(0)}° ${r.arc.endStyle}`);
    }
    if (rnd() < 0.2) {
      pick(d.rings).decoration = { windows: { enabled: true, count: 4, angularWidth: 20, heightFraction: 0.5 }, pivotKeepOut: 4, minLigament: 2 } as never;
      log.push("windows");
    }
    if (rnd() < 0.2) log.push((d.platform.mount = pick(["spokes-to-inner-ring", "joint", "stem"] as const)));
    if (rnd() < 0.2) {
      pick(d.rings).joint.thrust = "washer";
      log.push("washer");
    }
    const where = log.join(", ");
    try {
      const warnings: string[] = [];
      const parts = buildCad(resolve(d), { mode: pick(["compensated", "nominal"] as const), pose: pick(["rest", "zero"] as const), warn: (w) => warnings.push(w) });
      for (const w of warnings) failures.push(`${w} :: ${where}`);
      for (const p of parts.filter((x) => !x.purchased)) {
        if (!(measureVolume(p.shape) > 1)) failures.push(`${p.name} is empty :: ${where}`);
        else if (!isValidShape(p.shape)) failures.push(`${p.name} fails the validity check :: ${where}`);
      }
      await assemblySTEP(parts).text();
    } catch (e) {
      failures.push(`crash: ${(e as Error).message} :: ${where}`);
    }
  }
  expect(failures.slice(0, 10)).toEqual([]);
}, 1_800_000);
