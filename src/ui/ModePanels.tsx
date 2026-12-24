import { useEffect, useMemo, useState } from "react";
import { assemblySequence, type NeedItem } from "../engine/assembly";
import { readme } from "../engine/report";
import { deleteSnapshot, downloadText, loadSnapshots, saveSnapshot, shareUrl, useStore, type Snapshot } from "../store/designStore";
import { exportCad, useExport, type CadExportKind } from "../store/cadRunner";
import { sameGeometry } from "../store/designKey";
import { migrateDesign } from "../model/schema";
import { runSweepTest } from "../store/sweepRunner";
import { bomCsv } from "./RightPanel";
import { inControl } from "./keys";
import { saveJson } from "./TopBar";

const NEED_COLOR: Record<NeedItem["kind"], string> = {
  printed: "#8fa3b8",
  bronze: "#b98a4b",
  steel: "#c9ced6",
  brass: "#d4b052",
  other: "#6f7a87",
};

export function AssemblePanel() {
  const model = useStore((s) => s.model);
  const step = useStore((s) => s.assembleStep);
  const setStep = useStore((s) => s.setAssembleStep);
  const steps = useMemo(() => assemblySequence(model), [model]);
  const cur = Math.min(step, steps.length - 1);
  const s = steps[cur];
  // left / right arrow keys step through the guide (not while typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inControl(e)) return;
      if (e.key === "ArrowRight") setStep(Math.min(steps.length - 1, cur + 1));
      if (e.key === "ArrowLeft") setStep(Math.max(0, cur - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cur, steps.length, setStep]);
  return (
    <div className="panel left mode-panel asm">
      <div className="asm-head">
        <h3>Assembly guide</h3>
        <span className="muted">
          Step {cur + 1} of {steps.length}
        </span>
      </div>
      <div className="asm-nav">
        <button className="chip" disabled={cur === 0} onClick={() => setStep(cur - 1)} title="Previous step (←)">
          ◀ Back
        </button>
        <div className="asm-dots">
          {steps.map((x, i) => (
            <button key={i} className={i === cur ? "on" : i < cur ? "done" : ""} onClick={() => setStep(i)} title={`${i + 1}. ${x.title}`} aria-label={`Step ${i + 1}: ${x.title}`} />
          ))}
        </div>
        <button className="chip primary" disabled={cur === steps.length - 1} onClick={() => setStep(cur + 1)} title="Next step (→)">
          Next ▶
        </button>
      </div>

      <div className="asm-card">
        <div className="asm-title">
          <span className="asm-num">{cur + 1}</span>
          {s.title}
        </div>
        <div className="asm-goal">{s.goal}</div>
        {s.need.length > 0 && (
          <>
            <div className="card-sub">You need</div>
            <ul className="asm-need">
              {s.need.map((n, k) => (
                <li key={k}>
                  <i style={{ background: NEED_COLOR[n.kind] }} />
                  <b>{n.qty} ×</b> {n.text}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="card-sub">How</div>
        <ol className="asm-actions">
          {s.actions.map((t, k) => (
            <li key={k}>{t}</li>
          ))}
        </ol>
        {s.check && (
          <div className="asm-check">
            <span>✓</span>
            {s.check}
          </div>
        )}
      </div>

      <div className="card-sub">All steps</div>
      <ol className="asm-list">
        {steps.map((x, i) => (
          <li key={i} className={i === cur ? "on" : i < cur ? "done" : ""} onClick={() => setStep(i)}>
            <span className="asm-li-num">{i < cur ? "✓" : i + 1}</span>
            {x.title}
          </li>
        ))}
      </ol>
      <div className="note">
        The view shows only what this step needs: new hardware glows orange and slides into place; parts from earlier steps are faded. Use ← / → to step through.
      </div>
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
        <div className="muted">How the sculpture settles and balances. There's no motion simulation: this is the resting state.</div>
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
        <div className="card-title">Ball retention</div>
        <div>
          {model.platform.topSeat ? "The double cup holds the ball at any tilt" : `Seat holds to ${model.platform.retentionAngle.toFixed(1)}° of tilt`}; platform rests at {model.restPose.platformTilt.toFixed(1)}°.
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
  const busy = useExport((s) => s.busy);
  const runCad = (kind: CadExportKind) => {
    void exportCad(kind, geom, pose);
  };
  const [snaps, setSnaps] = useState<Snapshot[]>([]);
  const [snapName, setSnapName] = useState("");
  useEffect(() => {
    loadSnapshots().then(setSnaps);
  }, []);
  const sweepCurrent = sweep.status === "done" && sameGeometry(sweep.forDesign, design);
  const blocked = drc.blocking > 0;
  const base = design.meta.name.replace(/[^\p{L}\p{N}]+/gu, "_") || "design";
  const items: { name: string; desc: string; action: () => void; cad?: boolean; label?: string }[] = [
    {
      name: "Full package (.zip)",
      desc: "assembly.step + parts/*.step + print/*.stl + BOM, README and design.json",
      cad: true,
      label: "Export",
      action: () => runCad("package"),
    },
    { name: "assembly.step", desc: "STEP AP214 assembly: named, colored solids with pockets, ribs and holes; hardware as separate PURCHASED_ bodies", cad: true, label: "Export", action: () => runCad("assembly") },
    { name: "design.json", desc: "Source design for reloading", action: saveJson },
    { name: "BOM.csv", desc: "Parts, stock sizes, suppliers and cost", action: () => downloadText(`${base}_BOM.csv`, bomCsv(), "text/csv") },
    { name: "README.md", desc: "Summary, process profile, warnings and overrides", action: () => downloadText(`${base}_README.md`, readme(model, drc), "text/markdown") },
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
          <div key={it.name} className="export-item">
            <div>
              <div className="ei-name">{it.name}</div>
              <div className="muted">{it.desc}</div>
            </div>
            <button
              className="chip primary"
              onClick={it.action}
              disabled={!!it.cad && (blocked || !!busy)}
              title={it.cad && blocked ? "Fix or override the DRC errors first" : undefined}
            >
              {it.label ?? "Download"}
            </button>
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
              try {
                setSnaps(await saveSnapshot(snapName || `${design.meta.name} ${new Date().toLocaleString()}`, design));
                setSnapName("");
                notify("Snapshot saved.");
              } catch {
                notify("The snapshot could not be saved in this browser. Use File > Save instead.");
              }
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
              <button className="chip" onClick={() => {
                  try {
                    load(migrateDesign(s.design));
                    notify(`Restored "${s.name}". Undo (Ctrl+Z) goes back.`);
                  } catch (e) {
                    notify(`Could not restore "${s.name}": ${(e as Error).message.slice(0, 120)}`);
                  }
                }}
              >
                Restore
              </button>
              <button className="chip" onClick={async () => setSnaps(await deleteSnapshot(s.id))}>
                ✕
              </button>
            </span>
          </div>
        ))}
        {!snaps.length && <div className="muted">No snapshots yet. They are kept in this browser.</div>}
      </div>
      <div className="note">Model: {model.rings.length} rings, Ø{model.outerDiameter.toFixed(1)} mm.</div>
    </div>
  );
}
