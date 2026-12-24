import { useState } from "react";
import { mmIn, overallDimensions } from "../engine/dimensions";
import { RULES, type Finding } from "../engine/drc";
import { poseAngles, satPoseAngles } from "../viewer/Scene";
import { CONFIG_LABEL } from "../engine/resolver";
import type { StackResult } from "../engine/types";
import { MATERIALS } from "../model/defaults";
import { downloadText, useStore } from "../store/designStore";

type Tab = "drc" | "fit" | "mass" | "size" | "bom";

const f = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? "—" : x.toFixed(d));

export function RightPanel({ initial = "drc" as Tab }) {
  const [tab, setTab] = useState<Tab>(initial);
  const drc = useStore((s) => s.drc);
  return (
    <div className="panel right">
      <div className="tabs">
        <button className={tab === "drc" ? "on" : ""} onClick={() => setTab("drc")}>
          DRC {drc.errors > 0 ? <span className="badge err">{drc.errors}</span> : drc.warnings > 0 ? <span className="badge warn">{drc.warnings}</span> : <span className="badge ok">✓</span>}
        </button>
        <button className={tab === "fit" ? "on" : ""} onClick={() => setTab("fit")}>
          Fit report
        </button>
        <button className={tab === "mass" ? "on" : ""} onClick={() => setTab("mass")}>
          Mass & balance
        </button>
        <button className={tab === "size" ? "on" : ""} onClick={() => setTab("size")}>
          Size
        </button>
        <button className={tab === "bom" ? "on" : ""} onClick={() => setTab("bom")}>
          BOM
        </button>
      </div>
      <div className="tab-body">
        {tab === "drc" && <DrcTab />}
        {tab === "fit" && <FitTab />}
        {tab === "mass" && <MassTab />}
        {tab === "size" && <SizeTab />}
        {tab === "bom" && <BomTab />}
      </div>
    </div>
  );
}

function partLabel(id: string, names: Map<string, string>) {
  return names.get(id) ?? id;
}

export function DrcTab() {
  const drc = useStore((s) => s.drc);
  const model = useStore((s) => s.model);
  const update = useStore((s) => s.update);
  const focusOn = useStore((s) => s.focusOn);
  const select = useStore((s) => s.select);
  const [showPassed, setShowPassed] = useState(false);
  const names = new Map<string, string>();
  model.rings.forEach((r) => names.set(`ring:${r.id}`, r.name));
  model.joints.forEach((j) => names.set(`joint:${j.index}`, j.label));
  names.set("platform", "Platform");
  names.set("stand", "Stand");

  const groups: { sev: Finding["severity"]; title: string }[] = [
    { sev: "error", title: "Errors" },
    { sev: "warning", title: "Warnings" },
    { sev: "info", title: "Info" },
  ];
  const zoom = (fd: Finding) => {
    const p = fd.parts.find((x) => x.startsWith("ring:") || x === "platform" || x === "stand");
    if (p) select(p);
    if (fd.focus) focusOn(fd.focus);
    else if (p?.startsWith("ring:")) {
      const r = model.rings.find((q) => `ring:${q.id}` === p);
      if (r) focusOn([0, -r.Ro, 0]);
    }
  };
  const allClear = drc.errors === 0 && drc.warnings === 0;
  return (
    <div className="drc">
      <div className={`drc-summary ${drc.blocking ? "bad" : allClear ? "good" : "ok"}`}>
        <div className="big">{drc.blocking ? "✕" : "✓"}</div>
        <div>
          <b>{drc.blocking ? `${drc.blocking} error${drc.blocking > 1 ? "s" : ""} block export` : allClear ? "All checks pass" : "Passes with warnings"}</b>
          <div className="muted">
            {drc.errors} errors · {drc.warnings} warnings · {drc.infos} info · {drc.passed.length}/{RULES.length} rules clean
          </div>
        </div>
      </div>
      {groups.map((g) => {
        const list = drc.findings.filter((x) => x.severity === g.sev);
        if (!list.length) return null;
        return (
          <div key={g.sev} className="drc-group">
            <div className={`drc-group-title ${g.sev}`}>
              {g.title} ({list.length})
            </div>
            {list.map((fd) => (
              <div key={fd.key} className={`finding ${fd.severity} ${fd.overridden ? "overridden" : ""}`}>
                <div className="finding-head">
                  <span className="rule" title={RULES.find((r) => r.id === fd.rule)?.rule}>
                    {fd.rule}
                  </span>
                  <span className="parts">{fd.parts.map((p) => partLabel(p, names)).join(", ")}</span>
                  {fd.overridden && <span className="badge muted">overridden</span>}
                </div>
                <div className="msg">{fd.message}</div>
                {(fd.measured || fd.limit) && (
                  <div className="ml">
                    {fd.measured && <span>measured {fd.measured}</span>}
                    {fd.limit && <span>limit {fd.limit}</span>}
                  </div>
                )}
                <div className="actions">
                  {fd.fix && (
                    <button className="chip primary" onClick={() => update((d) => fd.fix!.apply(d as never))}>
                      {fd.fix.label}
                    </button>
                  )}
                  {(fd.focus || fd.parts.length > 0) && (
                    <button className="chip" onClick={() => zoom(fd)}>
                      Zoom
                    </button>
                  )}
                  {fd.severity === "error" && <OverrideButton fd={fd} />}
                </div>
              </div>
            ))}
          </div>
        );
      })}
      <div className="drc-group">
        <div className="drc-group-title passed" onClick={() => setShowPassed(!showPassed)}>
          {showPassed ? "▾" : "▸"} Clean rules ({drc.passed.length})
        </div>
        {showPassed &&
          RULES.filter((r) => drc.passed.includes(r.id)).map((r) => (
            <div key={r.id} className="passed-rule">
              <span className="rule ok">{r.id}</span> {r.rule}
            </div>
          ))}
      </div>
    </div>
  );
}

function OverrideButton({ fd }: { fd: Finding }) {
  const update = useStore((s) => s.update);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (fd.overridden)
    return (
      <button className="chip" onClick={() => update((d) => void (d.drcOverrides = d.drcOverrides.filter((o) => o.key !== fd.key)))}>
        Remove override
      </button>
    );
  if (!open)
    return (
      <button className="chip" onClick={() => setOpen(true)}>
        Override…
      </button>
    );
  const ok = text.trim().length >= 12;
  return (
    <div className="override">
      <input autoFocus placeholder="Why is this acceptable? (recorded in README)" value={text} onChange={(e) => setText(e.target.value)} />
      <button
        className="chip danger"
        disabled={!ok}
        title={ok ? undefined : "Write at least 12 characters"}
        onClick={() => update((d) => void d.drcOverrides.push({ key: fd.key, acknowledgement: text.trim(), date: new Date().toISOString() }))}
      >
        Acknowledge
      </button>
    </div>
  );
}

function Stack({ s, unit = "mm", digits = 3 }: { s: StackResult; unit?: string; digits?: number }) {
  return (
    <div className="stack">
      <div className="stack-row">
        <span>nominal {f(s.nominal, digits)}</span>
        <span>
          worst {f(s.worstMin, digits)} … {f(s.worstMax, digits)}
        </span>
        <span className="muted">
          RSS {f(s.rssMin, digits)} … {f(s.rssMax, digits)} {unit}
        </span>
      </div>
      <div className="contrib">
        {s.contributors.map((c, i) => {
          const tot = s.contributors.reduce((a, b) => a + Math.abs(b.halfRange), 0) || 1;
          return (
            <div key={i} className="contrib-row">
              <span className="cname">{c.name}</span>
              <span className="cbar">
                <span style={{ width: `${(100 * Math.abs(c.halfRange)) / tot}%` }} />
              </span>
              <span className="cval">±{f(c.halfRange, 4)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function FitTab() {
  const model = useStore((s) => s.model);
  const d = model.design;
  const fit = model.fit;
  return (
    <div className="fit">
      <div className="card">
        <div className="card-title">Running fit: pin in bushing</div>
        <table className="kv">
          <tbody>
            <tr>
              <td>Pocket</td>
              <td>
                {d.process.pocket.style === "crush-ribs"
                  ? `Ø${f(fit.pocketBoreNominal, 3)} bore, ${d.process.pocket.ribCount} ribs to Ø${f(fit.ribTipDiameter, 3)} (modeled Ø${f(fit.ribTipModeled, 3)})`
                  : `Ø${f(fit.pocketBoreNominal, 3)} (modeled Ø${f(fit.pocketBoreModeled, 3)})`}
              </td>
            </tr>
            <tr>
              <td>Interference</td>
              <td>
                {f(fit.interferenceMin, 3)} … {f(fit.interferenceMax, 3)} mm{fit.ribContactFraction < 1 ? ` · rib contact ${f(fit.ribContactFraction * 100, 0)}%` : ""}
              </td>
            </tr>
            <tr>
              <td>Bore after press</td>
              <td>
                {f(fit.boreAfterPress.min, 4)} … {f(fit.boreAfterPress.max, 4)} mm {fit.ream ? "(reamed)" : `(closure ${f(fit.closure, 4)})`}
              </td>
            </tr>
            <tr>
              <td>Slip hole</td>
              <td>
                Ø{f(fit.slipHoleNominal, 3)} (modeled Ø{f(fit.slipHoleModeled, 3)}) · clearance {f(fit.slipClearance.worstMin, 3)} … {f(fit.slipClearance.worstMax, 3)}
              </td>
            </tr>
          </tbody>
        </table>
        <div className="card-sub">Running clearance (FIT-01, needs ≥ 0.005 worst case)</div>
        <Stack s={fit.runningClearance} digits={4} />
      </div>
      {model.joints.map((j) => {
        const pv = j.pivots[0];
        return (
          <div key={j.index} className="card">
            <div className="card-title">
              {j.label} <span className="muted">· {CONFIG_LABEL[j.config]}</span>
            </div>
            {pv ? (
              <>
                <table className="kv">
                  <tbody>
                    <tr>
                      <td>Pivots</td>
                      <td>
                        {j.pivotCount} ({j.pivotSignsKept.map((s) => (s > 0 ? "+X" : "−X")).join(", ")}) · {j.bushingsPerPivot} bushing{j.bushingsPerPivot === 1 ? "" : "s"} per pivot
                      </td>
                    </tr>
                    <tr>
                      <td>Axial gap</td>
                      <td>
                        {f(j.axialGapAtAxis)} = pads {f(pv.parentPadH)} + {f(pv.childPadH)}
                        {pv.washer ? ` + washer ${f(model.hw.washerT - model.hw.washerRecess)}` : ""} + face gap {f(j.faceGap, 3)}
                      </td>
                    </tr>
                    <tr>
                      <td>Pin</td>
                      <td>
                        {j.pin.stockLength ? `${model.hw.d} x ${j.pin.stockLength} mm` : "none fits"} · needs {f(Math.max(0, j.pin.requiredMin), 2)}–{f(j.pin.requiredMax, 2)}
                      </td>
                    </tr>
                    {pv.floorThickness !== null && (
                      <tr>
                        <td>Pocket floor</td>
                        <td>{f(pv.floorThickness)} mm</td>
                      </tr>
                    )}
                    {pv.cap && (
                      <tr>
                        <td>Cap</td>
                        <td>
                          Ø{f(pv.cap.diameter, 1)} x {f(pv.cap.to - pv.cap.from)} mm (absorbs the stock-length difference)
                        </td>
                      </tr>
                    )}
                    {pv.collar && (
                      <tr>
                        <td>Collar</td>
                        <td>
                          Ø{f(pv.collar.od, 1)} x {f(pv.collar.to - pv.collar.from, 1)} mm
                        </td>
                      </tr>
                    )}
                    {pv.hub && (
                      <tr>
                        <td>Hub</td>
                        <td>{f(pv.hub.to - pv.hub.from)} mm beyond the parent's outer face</td>
                      </tr>
                    )}
                  </tbody>
                </table>
                <div className="card-sub">Axial float (FIT-02, 0.10–0.60 worst case)</div>
                <Stack s={j.axialFloat} />
                <div className="card-sub">Envelope clearance (ENV-01)</div>
                <Stack s={j.envelopeClearance} />
              </>
            ) : (
              <div className="muted">{j.config === "frame" ? "Fixed frame: no pivots." : "No pivots."}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function MassTab() {
  const model = useStore((s) => s.model);
  return (
    <div className="mass">
      <div className="kpis">
        <div className="kpi">
          <div className="v">{f(model.totalMass, 0)} g</div>
          <div className="l">Total mass</div>
        </div>
        <div className="kpi">
          <div className="v">{f(model.totalCgHeight, 0)} mm</div>
          <div className="l">CG height</div>
        </div>
        <div className="kpi">
          <div className="v">{model.tipOverAngle === null ? "n/a" : `${f(model.tipOverAngle, 1)}°`}</div>
          <div className="l">Tip-over angle</div>
        </div>
        <div className="kpi">
          <div className="v">{f(model.restPose.platformTilt, 1)}°</div>
          <div className="l">Platform tilt at rest</div>
        </div>
      </div>
      <div className="card">
        <div className="card-title">Subassemblies (each joint and everything inside it)</div>
        <table className="grid">
          <thead>
            <tr>
              <th>Joint</th>
              <th>Mass g</th>
              <th>CG below axis</th>
              <th>Period s</th>
              <th>Rest</th>
              <th>State</th>
            </tr>
          </thead>
          <tbody>
            {model.subassemblies.map((s) => (
              <tr key={s.joint}>
                <td>{model.joints[s.joint].label}</td>
                <td>{f(s.mass, 1)}</td>
                <td>{s.axisVertical ? "—" : `${f(s.dBelow, 2)} mm`}</td>
                <td>{f(s.period, 2)}</td>
                <td>{f(s.restAngle, 1)}°</td>
                <td>
                  <span className={`badge ${s.status === "stable" ? "ok" : s.status === "top-heavy" ? "err" : "muted"}`}>{s.status}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="note">
          Restoring stiffness m·g·d, pendulum period T = 2π √(I / (m g d)). {model.platform.ballast.note}
        </div>
      </div>
      <div className="card">
        <div className="card-title">Parts</div>
        <table className="grid">
          <thead>
            <tr>
              <th>Part</th>
              <th>Material</th>
              <th>Mass g</th>
            </tr>
          </thead>
          <tbody>
            {model.rings.map((r) => (
              <tr key={r.id}>
                <td>{r.name}</td>
                <td>
                  {MATERIALS[r.material as keyof typeof MATERIALS]?.label} ({f(r.densityFactor * 100, 0)}% dense)
                </td>
                <td>{f(r.mass.m, 1)}</td>
              </tr>
            ))}
            <tr>
              <td>Platform (+ ballast {f(model.platform.ballast.mass, 1)} g)</td>
              <td>{MATERIALS[model.design.platform.material].label}</td>
              <td>{f(model.platform.mass.m, 1)}</td>
            </tr>
            <tr>
              <td>Ball</td>
              <td>—</td>
              <td>{f(model.platform.ballMass.m, 1)}</td>
            </tr>
            <tr>
              <td>Stand ({model.stand.kind})</td>
              <td>{MATERIALS[model.design.stand.material].label}</td>
              <td>{f(model.stand.mass.m, 1)}</td>
            </tr>
          </tbody>
        </table>
        <div className="note">
          Estimated from the geometry with a shell + infill model; your slicer's figures will differ a little.
        </div>
      </div>
    </div>
  );
}

export function SizeTab() {
  const model = useStore((s) => s.model);
  const view = useStore((s) => s.view);
  const dim = overallDimensions(model, poseAngles(model, view), satPoseAngles(model, view));
  const row = (label: string, mm: number | null, hint?: string) => (
    <tr key={label} title={hint}>
      <td>{label}</td>
      <td>{mm === null ? "—" : mmIn(mm)}</td>
    </tr>
  );
  return (
    <div className="mass">
      <div className="card">
        <div className="card-title">Overall, as displayed (stand included)</div>
        <table className="kv">
          <tbody>
            {row("Width (X)", dim.size[0], "Left to right in the front view")}
            {row("Depth (Y)", dim.size[1], "Front to back")}
            {row("Height (Z)", dim.size[2], "Base to the highest point")}
          </tbody>
        </table>
        <div className="note">Follows the pose shown in the viewport (joint angles panel).</div>
      </div>
      <div className="card">
        <div className="card-title">Room to spin (every ring and crescent free to turn)</div>
        <table className="kv">
          <tbody>
            {row("Width (X)", dim.spinSize[0])}
            {row("Depth (Y)", dim.spinSize[1])}
            {row("Height (Z)", dim.spinSize[2])}
          </tbody>
        </table>
        <div className="note">The space to leave on a shelf: the stand plus the sphere the moving parts sweep.</div>
      </div>
      <div className="card">
        <div className="card-title">Key dimensions</div>
        <table className="kv">
          <tbody>
            {row("Outer diameter", model.outerDiameter, "Largest ring or crescent outer diameter")}
            {row("Moving parts sweep", dim.sweepDiameter, "Diameter of the sphere the moving parts sweep")}
            {row("Center height", dim.centerHeight, "Gyroscope center above the base")}
            {row("Base diameter", dim.baseDiameter)}
            {model.rings.map((r) => row(`${r.name} Ø`, 2 * r.Ro))}
            {(model.moon?.crescents ?? []).map((c) => row(`${c.name} back Ø`, 2 * c.ring.Ro, "Twice the crescent's back radius"))}
            {row("Ball", 2 * model.platform.ballRadius)}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function bomCsv(): string {
  const { model } = useStore.getState();
  const rows = [["Part", "Qty", "Material", "Stock", "Supplier", "Unit cost", "Total cost"]];
  for (const l of model.bom)
    rows.push([l.item, String(l.qty), l.material, l.stock, l.supplierUrl ?? "", l.unitCost !== undefined ? l.unitCost.toFixed(2) : "", l.totalCost !== undefined ? l.totalCost.toFixed(2) : ""]);
  return rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");
}

export function BomTab() {
  const model = useStore((s) => s.model);
  const total = model.bom.reduce((s, l) => s + (l.totalCost ?? 0), 0);
  return (
    <div className="bom">
      <table className="grid">
        <thead>
          <tr>
            <th>Part</th>
            <th>Qty</th>
            <th>Stock</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {model.bom.map((l, i) => (
            <tr key={i} className={l.purchased ? "purchased" : ""}>
              <td>
                {l.item.replace(/^PURCHASED_/, "")}
                {l.purchased && <span className="badge muted">buy</span>}
              </td>
              <td>{l.qty}</td>
              <td>{l.stock}</td>
              <td>{l.totalCost !== undefined ? `$${l.totalCost.toFixed(2)}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="bom-foot">
        <span>Hardware total ${total.toFixed(2)}</span>
        <button className="chip" onClick={() => downloadText(`${model.design.meta.name.replace(/[^\p{L}\p{N}]+/gu, "_")}_BOM.csv`, bomCsv(), "text/csv")}>
          Download BOM.csv
        </button>
      </div>
    </div>
  );
}
