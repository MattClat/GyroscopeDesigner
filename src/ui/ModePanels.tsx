import { useEffect, useMemo, useState } from "react";
import { assemblySequence } from "../engine/assembly";
import { readme } from "../engine/report";
import { deleteSnapshot, downloadText, loadSnapshots, saveSnapshot, shareUrl, useStore, type Snapshot } from "../store/designStore";
import { exportCad, type CadExportKind } from "../store/cadRunner";
import { runSweepTest } from "../store/sweepRunner";
import { bomCsv } from "./RightPanel";
import { saveJson } from "./TopBar";

export function AssemblePanel() {
  const model = useStore((s) => s.model);
  const step = useStore((s) => s.assembleStep);
  const setStep = useStore((s) => s.setAssembleStep);
  const steps = useMemo(() => assemblySequence(model), [model]);
  const cur = Math.min(step, steps.length - 1);
  return (
    <div className="panel left mode-panel">
      <div className="mode-head">
        <h3>Assembly sequence</h3>
        <div className="muted">Inside-out. Only bushings are pressed, on the bench, before nesting.</div>
      </div>
      <div className="stepper">
        <button className="chip" disabled={cur === 0} onClick={() => setStep(cur - 1)}>
          ◀ Prev
        </button>
        <input type="range" min={0} max={steps.length - 1} value={cur} onChange={(e) => setStep(+e.target.value)} />
        <button className="chip" disabled={cur === steps.length - 1} onClick={() => setStep(cur + 1)}>
          Next ▶
        </button>
      </div>
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={i} className={i === cur ? "on" : i < cur ? "done" : ""} onClick={() => setStep(i)}>
            <div className="step-title">{s.title}</div>
            {i === cur && (
              <>
                <ul>
                  {s.detail.map((t, k) => (
                    <li key={k}>{t}</li>
                  ))}
                </ul>
                <div className="hw-counts">
                  {Object.entries(s.hardware)
                    .filter(([, v]) => v > 0)
                    .map(([k, v]) => (
                      <span key={k} className="badge muted">
                        {v} {k}
                      </span>
                    ))}
                </div>
              </>
            )}
          </li>
        ))}
      </ol>
      <div className="note">Printable jigs (press anvils, pin drift guide, assembly cradle) and the PDF instructions come with milestone 4.</div>
    </div>
  );
}

export function SimulatePanel() {
  const model = useStore((s) => s.model);
  const setView = useStore((s) => s.setView);
  return (
    <div className="panel left mode-panel">
      <div className="mode-head">
        <h3>Simulation</h3>
        <div className="muted">The articulated-body solver with joint friction arrives in milestone 5. What's available now:</div>
      </div>
      <div className="card">
        <div className="card-title">Static balance</div>
        <table className="grid">
          <thead>
            <tr>
              <th>Joint</th>
              <th>Period</th>
              <th>Rest</th>
            </tr>
          </thead>
          <tbody>
            {model.subassemblies.map((s) => (
              <tr key={s.joint}>
                <td>{model.joints[s.joint].label}</td>
                <td>{s.period ? `${s.period.toFixed(2)} s` : s.axisVertical ? "vertical axis" : "neutral"}</td>
                <td>{s.restAngle.toFixed(1)}°</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="chips">
          <button className="chip" onClick={() => setView(() => ({ poseMode: "rest", angles: [] }))}>
            Show rest pose
          </button>
          <button className="chip" onClick={() => setView((v) => ({ animateSweep: !v.animateSweep }))}>
            Toggle sweep animation
          </button>
        </div>
      </div>
      <div className="card">
        <div className="card-title">Friction inputs (used by the solver)</div>
        <div className="muted">
          μ pin {model.design.simulation.muRadial} · μ thrust {model.design.simulation.muThrust} · edit under Design → Simulation.
        </div>
      </div>
      <div className="card">
        <div className="card-title">Ball retention</div>
        <div>
          Seat holds to {model.platform.retentionAngle.toFixed(1)}° of tilt; platform rests at {model.restPose.platformTilt.toFixed(1)}°.
        </div>
      </div>
    </div>
  );
}

export function ExportPanel() {
  const model = useStore((s) => s.model);
  const drc = useStore((s) => s.drc);
  const design = useStore((s) => s.design);
  const sweep = useStore((s) => s.sweep);
  const notify = useStore((s) => s.notify);
  const load = useStore((s) => s.load);
  const [geom, setGeom] = useState<"compensated" | "nominal">("compensated");
  const [pose, setPose] = useState<"rest" | "zero">("rest");
  const [busy, setBusy] = useState<string | null>(null);
  const runCad = (kind: CadExportKind) => {
    if (busy) return;
    setBusy("Starting");
    exportCad(kind, geom, pose, (msg) => setBusy(msg)).finally(() => setBusy(null));
  };
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const [snapName, setSnapName] = useState("");
  useEffect(() => {
    loadSnapshots().then(setSnaps);
  }, []);
  const sweepCurrent = sweep.status === "done" && sweep.forDesign === design;
  const blocked = drc.blocking > 0;
  const base = design.meta.name.replace(/\W+/g, "_") || "design";
  const items: { name: string; desc: string; ready: boolean; action?: () => void; milestone?: string; cad?: boolean; label?: string }[] = [
    {
      name: "Full package (.zip)",
      desc: "assembly.step + parts/*.step + print/*.stl + BOM, README and design.json",
      ready: true,
      cad: true,
      label: "Export",
      action: () => runCad("package"),
    },
    { name: "assembly.step", desc: "STEP AP214 assembly: named, colored solids with pockets, ribs and holes; hardware as separate PURCHASED_ bodies", ready: true, cad: true, label: "Export", action: () => runCad("assembly") },
    { name: "design.json", desc: "Source design for reloading", ready: true, action: saveJson },
    { name: "BOM.csv", desc: "Parts, stock sizes, suppliers and cost", ready: true, action: () => downloadText(`${base}_BOM.csv`, bomCsv(), "text/csv") },
    { name: "README.md", desc: "Summary, process profile, warnings and overrides", ready: true, action: () => downloadText(`${base}_README.md`, readme(model, drc), "text/markdown") },
    { name: "print/*.3mf plates", desc: "Print-ready plates with AMS colors and ballast modifiers (STL per part is in the package now)", ready: false, milestone: "later" },
    { name: "print/fit_coupon", desc: "Calibration coupon for this profile", ready: false, milestone: "next" },
    { name: "jigs/*", desc: "Press anvils, pin drift guide, assembly cradle, lock-angle jig", ready: false, milestone: "later" },
    { name: "instructions.pdf · fit_report.pdf", desc: "Illustrated steps, per-joint fit report", ready: false, milestone: "later" },
  ];
  return (
    <div className="panel left mode-panel">
      <div className="mode-head">
        <h3>Export package</h3>
        <div className={`note ${blocked ? "err" : "ok"}`}>
          {blocked
            ? `${drc.blocking} DRC error${drc.blocking > 1 ? "s" : ""} block the CAD export. Fix them or override with a typed acknowledgement (DRC tab).`
            : "DRC passes: the CAD export is unblocked. Exporting runs the sweep test first if needed, then builds the solids (a few seconds)."}
        </div>
        {busy && <div className="note">⏳ {busy}…</div>}
        {!sweepCurrent && !busy && (
          <div className="note warn">
            The sampled sweep (ENV-02) runs before export.{" "}
            <button className="chip" onClick={() => runSweepTest()}>
              Run now
            </button>
          </div>
        )}
      </div>
      <div className="row">
        <label>Geometry</label>
        <div className="ctl seg">
          <button className={geom === "compensated" ? "on" : ""} onClick={() => setGeom("compensated")}>
            Process-compensated
          </button>
          <button className={geom === "nominal" ? "on" : ""} onClick={() => setGeom("nominal")}>
            Nominal intent
          </button>
        </div>
      </div>
      <div className="row">
        <label>Pose</label>
        <div className="ctl seg">
          <button className={pose === "rest" ? "on" : ""} onClick={() => setPose("rest")} title="Rings as they settle (the viewer's Rest pose)">
            As displayed (rest)
          </button>
          <button className={pose === "zero" ? "on" : ""} onClick={() => setPose("zero")} title="All free joints at zero: rings coplanar">
            All joints at 0°
          </button>
        </div>
      </div>
      <div className="export-list">
        {items.map((it) => (
          <div key={it.name} className={`export-item ${it.ready ? "" : "pending"}`}>
            <div>
              <div className="ei-name">{it.name}</div>
              <div className="muted">{it.desc}</div>
            </div>
            {it.ready ? (
              <button
                className="chip primary"
                onClick={it.action}
                disabled={!!it.cad && (blocked || !!busy)}
                title={it.cad && blocked ? "Fix or override the DRC errors first" : undefined}
              >
                {it.label ?? "Download"}
              </button>
            ) : (
              <span className="badge muted">{it.milestone}</span>
            )}
          </div>
        ))}
      </div>
      <div className="card">
        <div className="card-title">Share</div>
        <button
          className="chip"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(shareUrl(design));
              notify("Share link copied to the clipboard.");
            } catch {
              window.prompt("Copy this link", shareUrl(design));
            }
          }}
        >
          Copy share link
        </button>
      </div>
      <div className="card">
        <div className="card-title">Version snapshots</div>
        <div className="row">
          <input className="text" placeholder="Snapshot name" value={snapName} onChange={(e) => setSnapName(e.target.value)} />
          <button
            className="chip"
            onClick={async () => {
              setSnaps(await saveSnapshot(snapName || `${design.meta.name} ${new Date().toLocaleString()}`, design));
              setSnapName("");
              notify("Snapshot saved.");
            }}
          >
            Save
          </button>
        </div>
        {snaps.map((s) => (
          <div key={s.id} className="snap">
            <span>
              {s.name} <span className="muted">· {new Date(s.date).toLocaleString()}</span>
            </span>
            <span>
              <button className="chip" onClick={() => load(s.design, true)}>
                Restore
              </button>
              <button className="chip" onClick={async () => setSnaps(await deleteSnapshot(s.id))}>
                ✕
              </button>
            </span>
          </div>
        ))}
        {!snaps.length && <div className="muted">No snapshots yet. Side-by-side comparison comes with milestone 6.</div>}
      </div>
      <div className="note">Model: {model.rings.length} rings, Ø{model.outerDiameter.toFixed(1)} mm.</div>
    </div>
  );
}
