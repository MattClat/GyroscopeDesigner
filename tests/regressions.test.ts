// Regressions from the full code scan: joint stops, rest-pose oscillation, BOM lookups, DRC fixes, store edits.
import { describe, expect, it, vi } from "vitest";
import { runDrc } from "../src/engine/drc";
import { resolve } from "../src/engine/resolver";
import { freeSwingRange } from "../src/engine/sweep";
import { createDesign } from "../src/model/defaults";
import { presetById } from "../src/model/presets";
import type { GyroDesign } from "../src/model/schema";

describe("joint stops", () => {
  it("a limited joint rests at its stop, not past it", () => {
    const d = createDesign(3);
    d.rings[1].arc.coverage = 200;
    d.rings[1].arc.openingCenter = 90;
    d.rings[1].joint.type = "limited";
    d.rings[1].joint.limits = { min: -20, max: 20 };
    const m = resolve(d);
    expect(m.restPose.angles[1]).toBeGreaterThanOrEqual(-20 - 1e-6);
    expect(m.restPose.angles[1]).toBeLessThanOrEqual(20 + 1e-6);
    expect(m.restPose.platformTilt).toBeLessThan(1);
  });

  it("an initial angle outside the limits rests at the nearer stop and is flagged (LIM-02)", () => {
    const d = presetById("moon-axis")!.make();
    d.anchor.joint.type = "limited";
    d.anchor.joint.limits = { min: -45, max: 10 };
    const m = resolve(d);
    expect(m.restPose.angles[0]).toBeLessThanOrEqual(10 + 1e-6);
    const f = runDrc(m, null).findings.find((x) => x.key === "LIM-02:joint:0:initial");
    expect(f?.severity).toBe("warning");
    // its fix moves the initial angle inside and clears the finding
    const x = structuredClone(d);
    f!.fix!.apply(x);
    expect(runDrc(resolve(x), null).findings.some((y) => y.key === "LIM-02:joint:0:initial")).toBe(false);
  });

  it("reversed limits are an error", () => {
    const d = createDesign(3);
    d.rings[1].joint.type = "limited";
    d.rings[1].joint.limits = { min: 30, max: -30 };
    const f = runDrc(resolve(d), null).findings.find((x) => x.key === "LIM-02:joint:1:order");
    expect(f?.severity).toBe("error");
  });

  it("freeSwingRange never returns reversed limits", () => {
    for (const id of ["moon-offset", "classic-3", "moon"]) {
      const m = resolve(presetById(id)!.make());
      for (let j = 1; j < m.joints.length; j++) {
        const r = freeSwingRange(m, j);
        if (r) expect(r.max).toBeGreaterThan(r.min);
      }
    }
  });
});

describe("rest pose", () => {
  it("settles instead of flip-flopping between equilibria, with the platform level", () => {
    // innermost ring of the armillary as a crescent: the rest pose used to alternate 0 / -180 deg each pass
    const d = presetById("armillary")!.make();
    d.rings[2].shape = "crescent";
    const m = resolve(d);
    expect(m.restPose.platformTilt).toBeLessThan(1);
  });
});

describe("BOM", () => {
  it("lists the double cup's top cup and the ballast cover", () => {
    const d = presetById("moon-axis")!.make();
    d.platform.seat = "double-cup";
    const items = resolve(d).bom.map((l) => l.item);
    expect(items).toContain("Top cup");
    expect(items).toContain("Ballast cover");
  });

  it("counts detent magnets from each joint's own spec (anchor and platform included)", () => {
    const d = createDesign(3);
    d.anchor.joint.detents = [0, 90];
    d.rings[0].joint.detents = [0, 45, 90, 135]; // unused: ring 0 hangs on the anchor joint
    const line = resolve(d).bom.find((l) => l.item.includes("Magnet"));
    expect(line?.qty).toBe(4); // 2 detents x 2 magnets
  });
});

describe("DRC fixes", () => {
  const fixes = (d: GyroDesign, key: string) => {
    const f = runDrc(resolve(d), null).findings.find((x) => x.key === key);
    expect(f?.fix, key).toBeTruthy();
    const x = structuredClone(d);
    f!.fix!.apply(x);
    return runDrc(resolve(x), null).findings.some((y) => y.key === key);
  };

  it("the pin-length fix picks a whole length inside the required range", () => {
    const d = createDesign(3);
    d.hardware.pin.availableLengths = [4];
    const m = resolve(d);
    const f = runDrc(m, null).findings.find((x) => x.rule === "FIT-03");
    expect(f).toBeTruthy();
    expect(fixes(d, f!.key)).toBe(false);
  });

  it("with no thrust pads, the float fix adds pads instead of changing the float target", () => {
    const d = createDesign(3);
    d.rings[1].joint.thrust = "none";
    const m = resolve(d);
    const f = runDrc(m, null).findings.find((x) => x.key === "FIT-02:1");
    expect(f?.fix?.label).toMatch(/thrust pads/);
    expect(fixes(d, "FIT-02:1")).toBe(false);
  });
});

describe("store", () => {
  it("keeps an edit made in the same millisecond as the previous one", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-08T12:00:00.000Z"));
    const { useStore } = await import("../src/store/designStore");
    const st = useStore.getState();
    st.update((d) => void (d.layout.defaultRadialGap = 2.1));
    st.update((d) => void (d.layout.defaultRadialGap = 2.2));
    expect(useStore.getState().design.layout.defaultRadialGap).toBe(2.2);
    vi.useRealTimers();
  });
});
