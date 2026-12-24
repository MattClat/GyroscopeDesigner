import { Canvas } from "@react-three/fiber";
import { useEffect, useMemo, useState } from "react";
import { overallDimensions } from "../engine/dimensions";
import { runSweepTest } from "../store/sweepRunner";
import { sameGeometry } from "../store/designKey";
import { cancelPreview, requestPreview, usePreview } from "../store/previewRunner";
import { jointSpecRef } from "../engine/drc";
import type { GyroDesign } from "../model/schema";
import { useStore } from "../store/designStore";
import { poseAngles, satPoseAngles, Scene } from "./Scene";
import { useViewerCmd, type StdView } from "./viewerCmd";

function LockButton({ locked, onClick }: { locked: boolean; onClick: () => void }) {
  return (
    <button
      className={`lockbtn ${locked ? "on" : ""}`}
      onClick={onClick}
      title={locked ? "Locked here. Click to let it turn again." : "Lock this ring at its current angle"}
      aria-label={locked ? "Unlock" : "Lock"}
    >
      <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="3" y="7" width="10" height="7.5" rx="1.5" fill="currentColor" />
        <path d={locked ? "M5 7V5a3 3 0 0 1 6 0v2" : "M5 7V5a3 3 0 0 1 5.8-1"} fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    </button>
  );
}

function Toggle({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button className={`chip ${on ? "on" : ""}`} onClick={onClick} title={title}>
      {children}
    </button>
  );
}

export function Viewport() {
  const previewDesign = useStore((s) => s.design);
  const cadDetailOn = useStore((s) => s.view.cadDetail);
  const preview = usePreview();
  useEffect(() => {
    if (cadDetailOn) requestPreview(previewDesign);
    else cancelPreview();
  }, [previewDesign, cadDetailOn]);
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const update = useStore((s) => s.update);
  const model = useStore((s) => s.model);
  const sweep = useStore((s) => s.sweep);
  const design = useStore((s) => s.design);
  const mode = useStore((s) => s.mode);
  const go = useViewerCmd((s) => s.go);
  const [showJoints, setShowJoints] = useState(true);
  const stale = sweep.status === "done" && !sameGeometry(sweep.forDesign, design);
  const angles = poseAngles(model, view);
  const satAngles = satPoseAngles(model, view);
  const dims = useMemo(() => overallDimensions(model, angles, satAngles), [model, angles.join(), satAngles.join()]);
  const R = model.outerDiameter / 2;

  return (
    <div className="viewport">
      <Canvas gl={{ localClippingEnabled: true, antialias: true, stencil: true }} dpr={[1, 2]} onPointerMissed={() => useStore.getState().select(null)}>
        <Scene />
      </Canvas>

      <div className="vp-toolbar">
        <div className="group">
          {(["iso", "front", "top", "right"] as StdView[]).map((v) => (
            <button key={v} className="chip" onClick={() => go(v)}>
              {v[0].toUpperCase() + v.slice(1)}
            </button>
          ))}
          <Toggle on={view.ortho} onClick={() => setView((s) => ({ ortho: !s.ortho }))} title="Perspective / orthographic">
            {view.ortho ? "Ortho" : "Persp"}
          </Toggle>
        </div>
        <div className="group">
          <Toggle on={view.showStand} onClick={() => setView((s) => ({ showStand: !s.showStand }))}>Stand</Toggle>
          <Toggle on={view.xray} onClick={() => setView((s) => ({ xray: !s.xray }))}>X-ray</Toggle>
          <Toggle on={view.hardwareOnly} onClick={() => setView((s) => ({ hardwareOnly: !s.hardwareOnly }))}>Hardware</Toggle>
          <Toggle on={view.showEnvelopes} onClick={() => setView((s) => ({ showEnvelopes: !s.showEnvelopes }))} title="Swept envelopes as translucent spheres">Envelopes</Toggle>
          <Toggle on={view.showCG} onClick={() => setView((s) => ({ showCG: !s.showCG }))} title="Subassembly centers of gravity">CG</Toggle>
          <Toggle on={view.showAxes} onClick={() => setView((s) => ({ showAxes: !s.showAxes }))}>Axes</Toggle>
          <Toggle
            on={view.cadDetail}
            onClick={() => setView((s) => ({ cadDetail: !s.cadDetail }))}
            title={
              view.cadDetail && preview.status === "error"
                ? `The CAD detail could not be built, so simplified parts are shown: ${preview.error ?? "unknown error"}`
                : "Show the exported CAD parts: pin holes, bushing pockets and crush ribs (built in the background after each edit)"
            }
          >
            {view.cadDetail && preview.status === "building" ? "Detail…" : view.cadDetail && preview.status === "error" ? "Detail ⚠" : "Detail"}
          </Toggle>
          <Toggle on={view.showLabels} onClick={() => setView((s) => ({ showLabels: !s.showLabels }))} title="Label the hardware at each pivot (hover a label to highlight its parts)">
            Labels
          </Toggle>
        </div>
        <div className="group">
          <Toggle on={view.section.enabled} onClick={() => setView((s) => ({ section: { ...s.section, enabled: !s.section.enabled } }))}>Section</Toggle>
          {view.section.enabled && (
            <>
              <select value={view.section.axis} onChange={(e) => setView((s) => ({ section: { ...s.section, axis: e.target.value as "x" | "y" | "z", offset: 0 } }))}>
                <option value="x">X</option>
                <option value="y">Y</option>
                <option value="z">Z</option>
              </select>
              <input
                type="range"
                min={-R * 1.2}
                max={R * 1.2}
                step={0.1}
                value={view.section.offset}
                onChange={(e) => setView((s) => ({ section: { ...s.section, offset: +e.target.value } }))}
                title={`${view.section.offset.toFixed(1)} mm`}
              />
              <Toggle on={view.section.flip} onClick={() => setView((s) => ({ section: { ...s.section, flip: !s.section.flip } }))}>Flip</Toggle>
            </>
          )}
        </div>
        {mode !== "assemble" && (
          <div className="group">
            <label className="mini">Explode</label>
            <input type="range" min={0} max={1} step={0.01} value={view.exploded} onChange={(e) => setView(() => ({ exploded: +e.target.value }))} />
          </div>
        )}
        <div className="group">
          <button className="chip primary" disabled={sweep.status === "running"} onClick={() => runSweepTest()} title="ENV-02: step every joint through its range and test for interference">
            {sweep.status === "running" ? "Sweeping…" : "Sweep test"}
          </button>
          {sweep.status === "done" && !stale && (
            <span className={`badge ${sweep.result?.collisions.length ? "err" : "ok"}`}>
              {sweep.result?.collisions.length ? `${sweep.result.collisions.length} hit` : "clear"}
            </span>
          )}
          {sweep.status === "error" && <span className="badge err" title={sweep.error}>failed</span>}
          {stale && <span className="badge muted">stale</span>}
          <Toggle on={view.animateSweep} onClick={() => setView((s) => ({ animateSweep: !s.animateSweep }))} title="Animate every joint and crescent through its range; collisions glow red">
            Animate
          </Toggle>
        </div>
      </div>

      {mode !== "assemble" && (
        <div className={`vp-joints ${showJoints ? "" : "collapsed"}`}>
          <div className="vp-joints-head" onClick={() => setShowJoints(!showJoints)}>
            <span>Joint angles</span>
            <span className="muted">{showJoints ? "▾" : "▸"}</span>
          </div>
          {showJoints && (
            <>
              <div className="seg">
                {(["initial", "rest", "zero"] as const).map((p) => (
                  <button key={p} className={view.poseMode === p ? "on" : ""} onClick={() => setView(() => ({ poseMode: p, angles: [] }))}>
                    {p === "initial" ? "Initial" : p === "rest" ? "Rest (gravity)" : "Zero"}
                  </button>
                ))}
              </div>
              {model.joints.map((jt, i) => {
                const frame = jt.config === "frame";
                const locked = jt.type === "fixed";
                const lo = jt.limits?.min ?? -180;
                const hi = jt.limits?.max ?? 180;
                return (
                  <div key={i} className={`joint-row ${locked ? "locked" : ""}`}>
                    <span className="jl" title={jt.label}>
                      {jt.label.split(" → ")[1]}
                    </span>
                    <input
                      type="range"
                      min={locked ? -180 : lo}
                      max={locked ? 180 : hi}
                      step={1}
                      disabled={frame}
                      value={angles[i] ?? 0}
                      title={locked ? "Locked: drag to move the lock position" : undefined}
                      onChange={(e) => {
                        const v = +e.target.value;
                        if (locked) update((d) => void (jointSpecRef(d as GyroDesign, i).initialAngle = v), `lock${i}`);
                        else {
                          const next = [...angles];
                          next[i] = v;
                          setView(() => ({ poseMode: "custom", angles: next, satAngles }));
                        }
                      }}
                    />
                    <span className="jv">{frame ? "frame" : `${(angles[i] ?? 0).toFixed(0)}°`}</span>
                    {!frame && (
                      <LockButton
                        locked={locked}
                        onClick={() =>
                          update((d) => {
                            const spec = jointSpecRef(d as GyroDesign, i);
                            if (locked) spec.type = spec.limits ? "limited" : "revolute";
                            else {
                              spec.type = "fixed";
                              spec.initialAngle = Math.round(angles[i] ?? 0);
                            }
                          })
                        }
                      />
                    )}
                  </div>
                );
              })}
              {(model.moon?.crescents ?? []).map((c, i) => {
                const locked = c.type === "fixed";
                const lo = c.limits?.min ?? -180;
                const hi = c.limits?.max ?? 180;
                return (
                  <div key={c.id} className={`joint-row ${locked ? "locked" : ""}`}>
                    <span className="jl" title={`${c.name} on the anchor axis`}>
                      {c.name}
                    </span>
                    <input
                      type="range"
                      min={locked ? -180 : lo}
                      max={locked ? 180 : hi}
                      step={1}
                      value={satAngles[i] ?? 0}
                      title={locked ? "Locked: drag to move the lock position" : undefined}
                      onChange={(e) => {
                        const v = +e.target.value;
                        if (locked) update((d) => void (d.moon![c.key].initialAngle = v), `slock${i}`);
                        else {
                          const next = [...satAngles];
                          next[i] = v;
                          setView(() => ({ poseMode: "custom", angles, satAngles: next }));
                        }
                      }}
                    />
                    <span className="jv">{`${(satAngles[i] ?? 0).toFixed(0)}°`}</span>
                    <LockButton
                      locked={locked}
                      onClick={() =>
                        update((d) => {
                          const spec = d.moon![c.key];
                          if (locked) spec.type = spec.limits ? "limited" : "revolute";
                          else {
                            spec.type = "fixed";
                            spec.initialAngle = Math.round(satAngles[i] ?? 0);
                          }
                        })
                      }
                    />
                  </div>
                );
              })}
              <div className="hint">Shift-drag a ring or crescent to turn it · click a part to select</div>
            </>
          )}
        </div>
      )}

      <div className="vp-status" title={`Recalculated in ${model.resolveMs.toFixed(1)} ms`}>
        overall {dims.size.map((x) => x.toFixed(0)).join(" × ")} mm ({dims.size.map((x) => (x / 25.4).toFixed(1)).join(" × ")} in) · Ø{model.outerDiameter.toFixed(1)} mm · {model.totalMass.toFixed(0)} g
      </div>
    </div>
  );
}
