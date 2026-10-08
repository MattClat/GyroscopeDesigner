import { Canvas } from "@react-three/fiber";
import { useState } from "react";
import { runSweepTest } from "../store/sweepRunner";
import { useStore } from "../store/designStore";
import { poseAngles, satPoseAngles, Scene } from "./Scene";
import { useViewerCmd, type StdView } from "./viewerCmd";

function Toggle({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) {
  return (
    <button className={`chip ${on ? "on" : ""}`} onClick={onClick} title={title}>
      {children}
    </button>
  );
}

export function Viewport() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const model = useStore((s) => s.model);
  const sweep = useStore((s) => s.sweep);
  const design = useStore((s) => s.design);
  const mode = useStore((s) => s.mode);
  const go = useViewerCmd((s) => s.go);
  const [showJoints, setShowJoints] = useState(true);
  const stale = sweep.status === "done" && sweep.forDesign !== design;
  const angles = poseAngles(model, view);
  const satAngles = satPoseAngles(model, view);
  const R = model.outerDiameter / 2;

  return (
    <div className="viewport">
      <Canvas gl={{ localClippingEnabled: true, antialias: true }} dpr={[1, 2]} onPointerMissed={() => useStore.getState().select(null)}>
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
          {stale && <span className="badge muted">stale</span>}
          <Toggle on={view.animateSweep} onClick={() => setView((s) => ({ animateSweep: !s.animateSweep }))} title="Animate every joint through its range; collisions glow red">
            Animate
          </Toggle>
        </div>
      </div>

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
              const fixed = jt.type === "fixed" || jt.config === "frame";
              const lo = jt.limits?.min ?? -180;
              const hi = jt.limits?.max ?? 180;
              return (
                <div key={i} className="joint-row">
                  <span className="jl" title={jt.label}>
                    {jt.label.split(" → ")[1]}
                  </span>
                  <input
                    type="range"
                    min={lo}
                    max={hi}
                    step={1}
                    disabled={fixed}
                    value={angles[i] ?? 0}
                    onChange={(e) => {
                      const next = [...angles];
                      next[i] = +e.target.value;
                      setView(() => ({ poseMode: "custom", angles: next, satAngles }));
                    }}
                  />
                  <span className="jv">{fixed ? "fixed" : `${(angles[i] ?? 0).toFixed(0)}°`}</span>
                </div>
              );
            })}
            {(model.moon?.crescents ?? []).map((c, i) => {
              const lo = c.limits?.min ?? -180;
              const hi = c.limits?.max ?? 180;
              return (
                <div key={c.id} className="joint-row">
                  <span className="jl" title={`${c.name} on the anchor axis`}>
                    {c.name}
                  </span>
                  <input
                    type="range"
                    min={lo}
                    max={hi}
                    step={1}
                    disabled={c.type === "fixed"}
                    value={satAngles[i] ?? 0}
                    onChange={(e) => {
                      const next = [...satAngles];
                      next[i] = +e.target.value;
                      setView(() => ({ poseMode: "custom", angles, satAngles: next }));
                    }}
                  />
                  <span className="jv">{c.type === "fixed" ? "fixed" : `${(satAngles[i] ?? 0).toFixed(0)}°`}</span>
                </div>
              );
            })}
            <div className="hint">Shift-drag a ring to turn it · click a part to select</div>
          </>
        )}
      </div>

      <div className="vp-status">
        Ø{model.outerDiameter.toFixed(1)} mm · {model.totalMass.toFixed(0)} g · center {model.centerHeight.toFixed(0)} mm · resolve {model.resolveMs.toFixed(1)} ms
      </div>
    </div>
  );
}
