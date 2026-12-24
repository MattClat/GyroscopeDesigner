// Regressions from the review after 1.0: undo across loads, stale results, list fields, export names, honesty checks.
import { beforeEach, describe, expect, it } from "vitest";
import { runDrc } from "../src/engine/drc";
import { resolve } from "../src/engine/resolver";
import { runSweep } from "../src/engine/sweep";
import { createDesign } from "../src/model/defaults";
import { PRESETS } from "../src/model/presets";
import { partFileNames } from "../src/store/cadRunner";
import { sameGeometry } from "../src/store/designKey";
import { useStore } from "../src/store/designStore";
import { parseNumList } from "../src/ui/fields";

const S = () => useStore.getState();
const preset = (id: string) => PRESETS.find((p) => p.id === id)!.make();

describe("loading a design is one undo step", () => {
  beforeEach(() => {
    S().load(createDesign(3, "Mine"));
    useStore.setState({ past: [], future: [] });
  });
  it("undo walks back through the load into the earlier edits, redo walks forward again", () => {
    const original = JSON.stringify(S().design);
    S().update((d) => void d.rings.splice(0, 1));
    const edited = JSON.stringify(S().design);
    S().load(preset("classic-3"));
    S().update((d) => void (d.rings[0].name = "Changed"));
    const last = JSON.stringify(S().design);
    S().undo();
    expect(S().design.meta.name).toBe("Classic 3-axis gimbal");
    S().undo();
    expect(JSON.stringify(S().design)).toBe(edited);
    S().undo();
    expect(JSON.stringify(S().design)).toBe(original);
    S().redo();
    S().redo();
    S().redo();
    expect(JSON.stringify(S().design)).toBe(last);
  });
});

describe("sweep results stay valid while the geometry is unchanged", () => {
  it("renaming, recoloring and DRC overrides keep them; a size change doesn't", () => {
    S().load(preset("moon-offset"));
    S().update((d) => void (d.rings[1].joint.limits = { min: -180, max: 180 }));
    const swept = S().design;
    S().setSweep({ status: "done", result: runSweep(S().model), forDesign: swept });
    const hit = S().drc.findings.find((f) => f.rule === "ENV-02")!;
    expect(hit.severity).toBe("error");
    expect(S().drc.blocking).toBeGreaterThan(0);
    S().update((d) => void d.drcOverrides.push({ key: hit.key, acknowledgement: "checked by hand", date: "2026-01-01" }));
    S().update((d) => void (d.meta.name = "Renamed"));
    S().update((d) => void (d.appearance.partColors.stand = "#ffffff"));
    expect(S().drc.findings.find((f) => f.key === hit.key)?.overridden).toBe(true);
    expect(S().drc.blocking).toBe(0);
    S().update((d) => void (d.layout.defaultRadialGap = 1.8));
    expect(sameGeometry(swept, S().design)).toBe(false);
    expect(S().drc.findings.some((f) => f.key === "ENV-02:pending")).toBe(true);
  });
});

describe("small inputs", () => {
  it("an empty or trailing-comma list adds no zero", () => {
    expect(parseNumList("")).toEqual([]);
    expect(parseNumList(" 0, 90, ")).toEqual([0, 90]);
    expect(parseNumList("4 x 5;6")).toEqual([4, 5, 6]);
  });
  it("parts with the same name get their own files, and other alphabets survive", () => {
    expect(partFileNames(["Ring 2", "Ring 2", "ring 2", "Ring 2_2", "月", ""])).toEqual(["Ring_2", "Ring_2_2", "ring_2_3", "Ring_2_2_2", "月", "part"]);
  });
});

describe("engine", () => {
  it("a lowered ballast pocket still hangs from the plate", () => {
    const d = createDesign(3);
    d.platform.ballast.offsetBelowCenter = 45;
    const pl = resolve(d).platform;
    expect(pl.pocket!.z1).toBeCloseTo(pl.plate.z0, 9);
    expect(pl.pocket!.fillTop).toBeLessThan(pl.plate.z0 - 10);
    expect(pl.ballast.offsetBelowCenter).toBeCloseTo(45, 6);
  });
  it("the ream fix fits the pin in use", () => {
    const d = createDesign(3);
    d.hardware.pin.diameter = { nominal: 4, plus: 0, minus: 0.006 };
    d.hardware.bushing.bore = { nominal: 4, plus: 0, minus: 0 };
    d.hardware.bushing.od.nominal = 6;
    runDrc(resolve(d)).findings.find((f) => f.key === "FIT-01")!.fix!.apply(d);
    expect(d.hardware.ream).toEqual({ enabled: true, min: 4.01, max: 4.02 });
    expect(runDrc(resolve(d)).findings.some((f) => f.key === "FIT-01")).toBe(false);
  });
  it("swing limits are reported as missing from the exported parts", () => {
    const rules = (id: string) => runDrc(resolve(preset(id))).findings.filter((f) => f.rule === "CAD-01").length;
    expect(rules("moon-offset")).toBe(1);
    expect(rules("moon-axis")).toBe(0);
  });
  it("the sweep turns the free crescent when the other one is locked", () => {
    const d = preset("moon-axis");
    // tips reach far past each other: they meet at some angle, but not where they rest
    for (const c of [d.moon!.big, d.moon!.small]) Object.assign(c, { radius: 62, coverage: 290 });
    d.moon!.big.initialAngle = 90;
    d.moon!.small.initialAngle = -90;
    d.moon!.big.type = "fixed";
    const hits = runSweep(resolve(d)).collisions.map((c) => [c.a, c.b].sort().join());
    expect(hits).toContain("moon-big,moon-small");
  });
});

describe("no accepted value freezes the page", () => {
  it("the largest walls, gaps and hardware resolve quickly", () => {
    const tries: ((d: ReturnType<typeof preset>) => void)[] = [
      (d) => void (d.process.minWall = 10),
      (d) => void (d.process.floorMin = 10),
      (d) => void (d.layout.defaultRadialGap = 20),
      (d) => void (d.rings[0].radialThickness = 80),
      (d) => void (d.rings[0].gapToChild = 50),
      (d) => void (d.hardware.bushing.length.nominal = 50),
      (d) => void (d.hardware.bushing.od.nominal = 50),
      (d) => void (d.hardware.pin.diameter.nominal = 40),
      (d) => void (d.platform.ballMaxDiameter = 320),
      (d) => void (d.platform.ballast.offsetBelowCenter = 150),
      (d) => void (d.moon!.big.radius = 500),
    ];
    const ms = tries.map((fn) => {
      const d = preset("moon-axis");
      fn(d);
      const t = performance.now();
      runDrc(resolve(d));
      return Math.round(performance.now() - t);
    });
    console.log("resolve ms at the limits:", ms.join(", "));
    expect(Math.max(...ms)).toBeLessThan(5000);
  }, 60000);
});
