// Assembly guide: every piece of hardware goes in exactly once, and the parts list agrees with the BOM.
import { describe, expect, it } from "vitest";
import { assemblySequence, pivotKey, type HwKind } from "../src/engine/assembly";
import { resolve } from "../src/engine/resolver";
import { createDesign } from "../src/model/defaults";
import { PRESETS, presetById } from "../src/model/presets";

const bomQty = (m: ReturnType<typeof resolve>, re: RegExp) => m.bom.filter((l) => re.test(l.item)).reduce((s, l) => s + l.qty, 0);
const needQty = (items: { qty: number; text: string }[], re: RegExp) => items.filter((n) => re.test(n.text)).reduce((s, n) => s + n.qty, 0);

describe("assembly guide", () => {
  for (const p of PRESETS)
    it(`${p.id}: hardware installed once; parts list matches the BOM`, () => {
      const m = resolve(p.make());
      const steps = assemblySequence(m);
      // every existing piece is installed by exactly one step
      const seen = new Map<string, number>();
      for (const s of steps) for (const ins of s.install) for (const k of ins.kinds) seen.set(`${ins.pivot}|${k}`, (seen.get(`${ins.pivot}|${k}`) ?? 0) + 1);
      const has = (pv: (typeof m.joints)[number]["pivots"][number], k: HwKind) =>
        k === "bush" ? pv.bushings.length > 0 : k === "pin" ? pv.pin.length > 0 : k === "cap" ? !!pv.cap : k === "collar" ? !!pv.collar : !!pv.washer;
      for (const jt of m.joints)
        jt.pivots.forEach((pv, q) => {
          for (const k of ["bush", "pin", "cap", "collar", "washer"] as HwKind[])
            if (has(pv, k)) expect(seen.get(`${pivotKey(jt.index, q)}|${k}`), `${jt.label} ${k}`).toBe(1);
        });
      for (const c of m.moon?.crescents ?? []) for (const k of ["bush", "pin"] as HwKind[]) if (has(c.pivot, k)) expect(seen.get(`${c.id}|${k}`), `${c.name} ${k}`).toBe(1);
      // the first step's list agrees with the BOM
      const need = steps[0].need;
      expect(needQty(need, /^Bushing/)).toBe(bomQty(m, /Bushing/));
      expect(needQty(need, /^Pin Ø/)).toBe(bomQty(m, /^PURCHASED_Pin_/));
      expect(needQty(need, /^Cap plug/)).toBe(bomQty(m, /^Pivot cap/));
      expect(needQty(need, /^Collar/)).toBe(bomQty(m, /^Pin collar/));
      // steps say something and end with the checks
      for (const s of steps) expect(s.actions.length, s.title).toBeGreaterThan(0);
      expect(steps[steps.length - 1].title).toBe("Final checks");
    });

  it("a design with ballast and a double cup gets a ballast step and installs the top cup with the ball", () => {
    const d = presetById("classic-3")!.make();
    d.platform.seat = "double-cup";
    d.platform.ballast.mass = 8;
    const steps = assemblySequence(resolve(d));
    expect(steps.some((s) => s.title === "Add the ballast" && s.installTags.includes("ballast"))).toBe(true);
    const ball = steps.find((s) => s.showBall && s.installTags.includes("top-cup"))!;
    expect(ball.title).toMatch(/top cup/);
  });

  it("thrust washers and joint-specific pin instructions appear where they belong", () => {
    const d = createDesign(3);
    d.rings[1].joint.thrust = "washer";
    const steps = assemblySequence(resolve(d));
    const fit = steps.find((s) => s.title.startsWith(`Fit ${d.rings[1].name}`))!;
    expect(fit.actions.join(" ")).toMatch(/thrust washer/);
    expect(fit.need.some((n) => /Thrust washer/.test(n.text))).toBe(true);
  });
});
