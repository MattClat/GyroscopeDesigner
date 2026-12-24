import type { Draft } from "immer";
import { useEffect } from "react";
import { hasMaterialAt } from "../engine/platform";
import { CONFIG_LABEL } from "../engine/resolver";
import { STAND_OPTIONS } from "../engine/stand";
import { freeSwingRange } from "../engine/sweep";
import type { ArcResolved, ResolvedModel } from "../engine/types";
import { DEG } from "../engine/vec";
import {
  defaultMoon,
  defaultRing,
  HARDWARE_LIBRARY,
  MATERIALS,
  PROCESS_PROFILES,
  RING_PALETTE,
} from "../model/defaults";
import { PRESETS } from "../model/presets";
import type { AnchorStyle, GyroDesign, JointSpec, MaterialId, MoonCrescentSpec, ProfileKind, RingSpec, StandKind } from "../model/schema";
import { MAX_RINGS } from "../model/schema";
import { useStore } from "../store/designStore";
import { AngleDial, AutoField, CheckField, NumField, NumInput, NumListInput, Row, Section, SelectField, Sub, TextField, TolField } from "./fields";
import { loadPreset } from "./TopBar";

type Upd = (fn: (d: Draft<GyroDesign>) => void, key?: string) => void;

const PROFILE_OPTS: { value: ProfileKind; label: string }[] = [
  { value: "spherical-band", label: "Spherical band" },
  { value: "rectangular", label: "Rectangular, filleted" },
  { value: "d-round", label: "D / rounded outer" },
  { value: "flat-tube", label: "Flat-bottom tube" },
  { value: "channel", label: "Channel (inlay groove)" },
];
const MATERIAL_OPTS = (Object.keys(MATERIALS) as MaterialId[]).map((k) => ({ value: k, label: MATERIALS[k].label }));
const ANCHOR_OPTS: { value: AnchorStyle; label: string }[] = [
  { value: "side-trunnion", label: "Side trunnion" },
  { value: "center-vertical", label: "Center vertical (polar)" },
  { value: "bottom-spindle", label: "Bottom spindle" },
  { value: "tilted-axis", label: "Tilted axis (armillary)" },
  { value: "side-cantilever", label: "Side cantilever" },
  { value: "fixed-outer", label: "Fixed outer ring" },
  { value: "pendant", label: "Pendant" },
  { value: "wall-mount", label: "Wall mount" },
  { value: "double-meridian", label: "Double meridian" },
];
const STAND_LABEL: Record<StandKind, string> = {
  "u-yoke": "U-yoke on base",
  "fork-pedestal": "Fork on pedestal",
  "c-meridian": "C-meridian",
  "full-meridian": "Full meridian ring",
  "pedestal-post": "Pedestal post",
  "l-arm": "L-arm",
  hanger: "Hanger",
  "wall-plate": "Wall plate",
  legs: "Legs / base socket",
  "twin-l-arms": "Twin L-arms",
};

/** Lock position: type an angle or pick a common one. The viewport slider moves it too. */
function LockAngle({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <>
      <NumField label="Locked at" value={value} unit="°" step={5} digits={1} min={-360} max={360} onChange={onChange} prov="The ring is held at this angle. You can also drag its slider in the viewport's joint panel." />
      <Row label="">
        <div className="lock-presets">
          {[-90, -45, 0, 45, 90, 135, 180].map((a) => (
            <button key={a} className={`chip ${Math.abs(value - a) < 0.05 ? "on" : ""}`} onClick={() => onChange(a)}>
              {a}°
            </button>
          ))}
        </div>
      </Row>
    </>
  );
}

function MoonCrescentFields({ which }: { which: "big" | "small" }) {
  const d = useStore((s) => s.design);
  const model = useStore((s) => s.model);
  const upd = useStore((s) => s.update);
  const spec = d.moon![which];
  const c = model.moon?.crescents.find((x) => x.key === which);
  const set = (fn: (x: Draft<MoonCrescentSpec>) => void, key?: string) => upd((x) => fn(x.moon![which]), key);
  const id = `moon-${which}`;
  return (
    <Sub title={spec.name}>
      <TextField label="Name" value={spec.name} onChange={(v) => set((x) => void (x.name = v), `mn${which}`)} />
      <AutoField
        label="Back radius"
        value={spec.radius}
        resolved={c?.ring.Ro ?? 0}
        step={0.5}
        min={10} max={500} onChange={(v) => set((x) => void (x.radius = v), `mr${which}`)}
        prov={model.provenance[`moon.${which}.R`]}
      />
      <NumField label="Back thickness" value={spec.thicknessRatio} unit="× R" step={0.01} digits={2} min={0.08} max={0.6} onChange={(v) => set((x) => void (x.thicknessRatio = v), `mt${which}`)} />
      <Row label="Tip span" unit="°">
        <input type="range" min={110} max={300} step={1} value={spec.coverage} onChange={(e) => set((x) => void (x.coverage = +e.target.value), `mc${which}`)} />
        <span className="val">{spec.coverage}</span>
      </Row>
      <NumField label="Offset" value={spec.offset} unit="× R" step={0.01} digits={2} min={0} max={0.3} onChange={(v) => set((x) => void (x.offset = v), `mo${which}`)} prov="Shifts the outer circle toward the back: an off-center moon." />
      <NumField label="Tip width" value={spec.tipWidth} unit="mm" step={0.25} digits={2} min={0.8} max={20} onChange={(v) => set((x) => void (x.tipWidth = v), `mw${which}`)} />
      <SelectField
        label="Motion"
        value={spec.type}
        options={[
          { value: "revolute", label: "Spins freely" },
          { value: "limited", label: "Limited swing" },
          { value: "fixed", label: "Locked at an angle" },
        ]}
        onChange={(v) =>
          set((x) => {
            x.type = v;
            if (v === "limited" && !x.limits) x.limits = { min: -90, max: 90 };
          })
        }
      />
      {spec.type === "fixed" && <LockAngle value={spec.initialAngle} onChange={(v) => set((x) => void (x.initialAngle = v), `mlock${which}`)} />}
      {spec.type === "limited" && spec.limits && (
        <Row label="Limits" unit="°">
          <NumInput value={spec.limits.min} step={1} digits={1} min={-360} max={360} onCommit={(v) => set((x) => void (x.limits!.min = v), `ml0${which}`)} />
          <NumInput value={spec.limits.max} step={1} digits={1} min={-360} max={360} onCommit={(v) => set((x) => void (x.limits!.max = v), `ml1${which}`)} />
        </Row>
      )}
      {spec.type !== "fixed" && (
        <NumField label="Initial angle" value={spec.initialAngle} unit="°" step={5} digits={1} min={-360} max={360} onChange={(v) => set((x) => void (x.initialAngle = v), `mi${which}`)} />
      )}
      <NumField label="Axial float" value={spec.axialFloat} unit="mm" step={0.05} digits={2} min={0} max={3} onChange={(v) => set((x) => void (x.axialFloat = v), `mf${which}`)} />
      <SelectField label="Material" value={spec.material} options={MATERIAL_OPTS} onChange={(v) => set((x) => void (x.material = v))} />
      <Row label="Color">
        <input type="color" value={d.appearance.partColors[id] ?? (which === "big" ? "#d4a94f" : "#c9c4b8")} onChange={(e) => upd((x) => void (x.appearance.partColors[id] = e.target.value), `mcol${which}`)} />
      </Row>
      {c && (
        <div className="readout">
          back R {c.ring.Ro.toFixed(1)} · t {c.ring.t.toFixed(1)} mm · axle pin {c.pin.stockLength ? `${model.hw.d}x${c.pin.stockLength}` : "none fits"} · arm {c.armThickness.toFixed(1)} mm · {c.mass.m.toFixed(1)} g
        </div>
      )}
    </Sub>
  );
}

function JointFields({ spec, set, j, model, isAnchor }: { spec: JointSpec; set: (fn: (s: Draft<JointSpec>) => void, key?: string) => void; j: number; model: ResolvedModel; isAnchor?: boolean }) {
  const jt = model.joints[j];
  return (
    <>
      {!isAnchor && (
        <>
          <AngleDial
            label="Axis angle φ"
            value={spec.axisAngleInParent}
            onChange={(v) => set((s) => void (s.axisAngleInParent = v), `phi${j}`)}
            prov="In-plane angle of this ring's pivot axis, measured in the parent ring's plane from the parent's own pivot axis. 90° = classic orthogonal gimbal."
            marks={[{ angle: 0, color: "#e0a030", title: "Parent's own pivot axis" }, { angle: 180, color: "#e0a030" }]}
          />
          <NumField label="Out-of-plane tilt" value={spec.axisTiltOutOfPlane ?? 0} unit="°" step={1} digits={1} min={-80} max={80} onChange={(v) => set((s) => void (s.axisTiltOutOfPlane = v), `tilt${j}`)} />
        </>
      )}
      <SelectField
        label="Joint type"
        value={spec.type}
        options={[
          { value: "revolute", label: "Revolute" },
          { value: "limited", label: "Limited swing" },
          { value: "fixed", label: "Locked at an angle" },
        ]}
        onChange={(v) =>
          set((s) => {
            s.type = v;
            if (v === "limited" && !s.limits) s.limits = { min: -45, max: 45 };
          })
        }
      />
      {spec.type === "fixed" && <LockAngle value={spec.initialAngle} onChange={(v) => set((s) => void (s.initialAngle = v), `lockat${j}`)} />}
      {spec.type === "limited" && spec.limits && (
        <Row label="Limits" unit="°">
          <NumInput value={spec.limits.min} step={1} digits={1} min={-360} max={360} onCommit={(v) => set((s) => void (s.limits!.min = v), `lmin${j}`)} />
          <NumInput value={spec.limits.max} step={1} digits={1} min={-360} max={360} onCommit={(v) => set((s) => void (s.limits!.max = v), `lmax${j}`)} />
        </Row>
      )}
      {!isAnchor && (
        <Row label="" hint="Find how far this ring can swing from rest before it hits anything, and limit its swing to that (5° margin)">
          <button
            className="chip"
            onClick={() => {
              const r = freeSwingRange(model, j);
              if (!r) {
                useStore.getState().notify("No collision-free swing around the rest pose: it collides there or within 2°.");
                return;
              }
              set((s) => {
                if (r.full) {
                  s.type = "revolute";
                  s.limits = undefined;
                } else {
                  s.type = "limited";
                  s.limits = { min: Math.ceil(r.min), max: Math.floor(r.max) };
                }
              });
              useStore.getState().notify(r.full ? "Free to spin 360°: no limits needed." : `Free swing ${Math.ceil(r.min)}° … ${Math.floor(r.max)}°: limits set.`);
            }}
          >
            Fit swing limits
          </button>
        </Row>
      )}
      <SelectField
        label="Pins"
        value={spec.pivotCount}
        options={[
          { value: "auto", label: `Auto (${jt?.pivotCount ?? "?"})` },
          { value: 2, label: "Two pins" },
          { value: 1, label: "One pin (cantilever)" },
        ]}
        onChange={(v) => set((s) => void (s.pivotCount = v))}
        prov={jt ? `${CONFIG_LABEL[jt.config]}. ${jt.pivotSignsLost.map((l) => l.reason).join("; ")}` : undefined}
      />
      <SelectField
        label="Bushing in"
        value={spec.bushingSide}
        options={[
          { value: "child", label: "Child (blind pocket)" },
          { value: "parent", label: "Parent (through)" },
          { value: "both", label: "Both (double bushing)" },
        ]}
        onChange={(v) => set((s) => void (s.bushingSide = v))}
      />
      <SelectField
        label="Pin retention"
        value={spec.pinRetention}
        options={[
          { value: "captured", label: "Captured (cap + floor)" },
          { value: "cap", label: "Cap" },
          { value: "glue", label: "Glue" },
          { value: "press", label: "Press" },
        ]}
        onChange={(v) => set((s) => void (s.pinRetention = v))}
      />
      <SelectField
        label="Thrust"
        value={spec.thrust}
        options={[
          { value: "boss-face", label: "Boss face (bronze on pad)" },
          { value: "washer", label: "Thrust washer" },
          { value: "none", label: "None" },
        ]}
        onChange={(v) => set((s) => void (s.thrust = v))}
      />
      <NumField label="Axial float (total)" value={spec.axialFloat} unit="mm" step={0.05} digits={3} min={0} max={3} onChange={(v) => set((s) => void (s.axialFloat = v), `float${j}`)} prov={model.provenance[`joint.${j}.pads`]} />
      {spec.type !== "fixed" && (
        <NumField label="Initial angle" value={spec.initialAngle} unit="°" step={5} digits={1} min={-360} max={360} onChange={(v) => set((s) => void (s.initialAngle = v), `init${j}`)} />
      )}
      <Row label="Detents" unit="°" hint="Rest angles held by 2 x 1 mm magnets, comma separated">
        <NumListInput
          placeholder="e.g. 0, 90"
          value={spec.detents ?? []}
          onCommit={(list) =>
            set((s) => {
              if (list.length) s.detents = list;
              else delete s.detents;
            })
          }
        />
      </Row>
      {jt && (
        <div className="readout">
          {CONFIG_LABEL[jt.config]} · {jt.pivotCount} pin{jt.pivotCount === 1 ? "" : "s"} · {jt.pin.stockLength ? `${model.hw.d}x${jt.pin.stockLength} mm` : "no stock pin"}
          {jt.bushingsPerPivot > 1 ? ` · ${jt.bushingsPerPivot} stacked bushings` : ""}
        </div>
      )}
    </>
  );
}

/** Coverage track: for each coverage value, does ring i keep its own and its child's pivots? */
function coverageZones(model: ResolvedModel, i: number, opening: number) {
  const r = model.rings[i];
  if (!r) return [];
  const own = model.joints[i];
  const ch = model.joints[i + 1];
  const margin = (r.bossR + model.design.rings[i].arc.endMarginFromBoss) / r.Rmid;
  const ownAngles = (own?.config === "frame" ? [] : [1, -1]).map((s) => (s > 0 ? 0 : Math.PI));
  const childBase = ch ? Math.atan2(ch.axisParent[1], ch.axisParent[0]) : null;
  const childAngles = childBase === null ? [] : [childBase, childBase + Math.PI];
  const zones: { c: number; status: "ok" | "warn" | "bad" }[] = [];
  for (let c = 90; c <= 360; c += 3) {
    const arc: ArcResolved = { full: c >= 360, coverage: c, start: 0, end: 0, openingCenter: opening * DEG, endStyle: "round" };
    const keptOwn = ownAngles.filter((a) => hasMaterialAt(arc, a, margin)).length;
    const keptChild = childAngles.filter((a) => hasMaterialAt(arc, a, margin)).length;
    const bad = (ownAngles.length && keptOwn === 0) || (childAngles.length && keptChild === 0);
    const warn = keptOwn < ownAngles.length || keptChild < childAngles.length;
    zones.push({ c, status: bad ? "bad" : warn ? "warn" : "ok" });
  }
  return zones;
}

function RingNode({ ring, i, model, upd, count }: { ring: RingSpec; i: number; model: ResolvedModel; upd: Upd; count: number }) {
  const r = model.rings[i];
  const design = useStore((s) => s.design);
  const selected = useStore((s) => s.selected);
  const isSel = selected === `ring:${ring.id}`;
  const setR = (fn: (r: Draft<RingSpec>) => void, key?: string) =>
    upd((d) => {
      const x = d.rings.find((q) => q.id === ring.id);
      if (x) fn(x);
    }, key);
  const jt = model.joints[i];
  const zones = coverageZones(model, i, ring.arc.openingCenter);
  const isCres = ring.shape === "crescent";
  const isTube = !isCres && ring.profile.kind === "flat-tube";
  const innermost = i === count - 1;
  const badge = (
    <>
      {jt && jt.pivotCount === 1 && <span className="badge warn">1-pin</span>}
      {isCres ? <span className="badge muted">crescent</span> : !r?.arc.full && <span className="badge muted">C {ring.arc.coverage.toFixed(0)}°</span>}
      <span className="swatch" style={{ background: design.appearance.partColors[ring.id] ?? RING_PALETTE[i % 5] }} />
    </>
  );
  useEffect(() => {
    if (isSel) document.getElementById(`ring-node-${ring.id}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [isSel, ring.id]);
  return (
    <div className={`ring-node ${isSel ? "selected" : ""}`} id={`ring-node-${ring.id}`}>
      <Section
        title={`${i}. ${ring.name}`}
        badge={badge}
        defaultOpen={isSel}
        key={isSel ? "sel" : "nosel"}
        right={
          <span className="ring-actions">
            <button title="Move outward" disabled={i === 0} onClick={() => upd((d) => void d.rings.splice(i - 1, 2, d.rings[i], d.rings[i - 1]))}>
              ↑
            </button>
            <button title="Move inward" disabled={i === count - 1} onClick={() => upd((d) => void d.rings.splice(i, 2, d.rings[i + 1], d.rings[i]))}>
              ↓
            </button>
            <button
              title="Remove ring"
              disabled={count <= 1}
              onClick={() =>
                upd((d) => {
                  d.rings.splice(i, 1);
                  delete d.appearance.partColors[ring.id];
                })
              }
            >
              ✕
            </button>
          </span>
        }
      >
        <TextField label="Name" value={ring.name} onChange={(v) => setR((x) => void (x.name = v), `name${ring.id}`)} />
        <SelectField
          label="Shape"
          value={ring.shape}
          options={[
            { value: "annulus", label: "Full / C ring" },
            { value: "crescent", label: "Crescent (moon)" },
          ]}
          onChange={(v) =>
            setR((x) => {
              x.shape = v;
              if (v === "crescent") x.radialThickness = "auto";
            })
          }
        />
        {isCres && r?.crescent && (
          <>
            <NumField
              label="Back thickness"
              value={ring.crescent.thicknessRatio}
              unit="× R"
              step={0.01}
              digits={2}
              min={0.08}
              max={0.6}
              onChange={(v) => setR((x) => void (x.crescent.thicknessRatio = v), `cr${ring.id}`)}
              prov={model.provenance[`ring.${i}.t`]}
            />
            <Row label="Tip span" unit="°" prov="Angular span between the tips at the outer edge. Larger spans keep the crescent thick enough for pins further from its back.">
              <input type="range" min={120} max={340} step={1} value={ring.crescent.coverage} onChange={(e) => setR((x) => void (x.crescent.coverage = +e.target.value), `cc${ring.id}`)} />
              <span className="val">{ring.crescent.coverage}</span>
            </Row>
            <AutoField
              label="Back direction"
              value={ring.crescent.backAngle}
              resolved={r.crescent.back}
              unit="°"
              step={15}
              digits={0}
              onChange={(v) => setR((x) => void (x.crescent.backAngle = v), `cb${ring.id}`)}
              prov={`${model.provenance[`ring.${i}.back`] ?? ""} Auto tries the four quarter turns and keeps the one that pins best (two pins where the crescent is thick enough), preferring the crescents to face each other.`}
            />
            {i > 0 && (
              <AutoField
                label="Size vs parent"
                value={ring.crescent.sizeToParent ?? "auto"}
                resolved={r.Ro / (model.rings[i - 1]?.Ro || 1)}
                unit="× R"
                step={0.01}
                digits={3}
                min={0.3} max={1.2} onChange={(v) => setR((x) => void (x.crescent.sizeToParent = v), `cs${ring.id}`)}
                prov={`${model.provenance[`ring.${i}.Ro`] ?? ""} Auto nests it inside the parent's thickest point so it can spin 360°. Larger pushes it out into the parent's opening; then use "Fit swing limits" on its joint.`}
              />
            )}
            <NumField
              label="Offset"
              value={ring.crescent.offset ?? 0}
              unit="× R"
              step={0.01}
              digits={2}
              min={0}
              max={0.3}
              onChange={(v) => setR((x) => void (x.crescent.offset = v), `co${ring.id}`)}
              prov="Shifts the crescent's outer circle toward its back. The back moves out while the pins and tips on the pivot axis stay tucked in, like a moon drawn off-center."
            />
            <NumField label="Tip width" value={ring.crescent.tipWidth} unit="mm" step={0.25} digits={2} min={0.8} max={20} onChange={(v) => setR((x) => void (x.crescent.tipWidth = v), `ct${ring.id}`)} />
            <div className="readout">
              Thickness at pins:{" "}
              {r.crescent.thicknessAtPivots.length
                ? r.crescent.thicknessAtPivots.map((p) => `${p.thickness.toFixed(1)} mm @ ${p.angle.toFixed(0)}° (${p.role === "own" ? "own" : "child's"})`).join(" · ")
                : "no pins"}
            </div>
          </>
        )}
        {!isCres && <SelectField label="Profile" value={ring.profile.kind} options={PROFILE_OPTS} onChange={(v) => setR((x) => void (x.profile.kind = v))} />}
        {!isCres && (ring.profile.kind === "rectangular" || ring.profile.kind === "channel") && (
          <NumField label="Fillet" value={ring.profile.fillet} unit="mm" step={0.1} digits={2} min={0} max={20} onChange={(v) => setR((x) => void (x.profile.fillet = v), `fil${ring.id}`)} />
        )}
        {!isCres && ring.profile.kind === "channel" && (
          <>
            <NumField label="Channel width" value={ring.profile.channelWidth} unit="× w" step={0.05} digits={2} min={0.1} max={0.8} onChange={(v) => setR((x) => void (x.profile.channelWidth = v), `cw${ring.id}`)} />
            <NumField label="Channel depth" value={ring.profile.channelDepth} unit="mm" step={0.1} digits={2} min={0.2} max={20} onChange={(v) => setR((x) => void (x.profile.channelDepth = v), `cd${ring.id}`)} />
          </>
        )}
        <AutoField
          label={isTube ? "Tube diameter" : isCres ? "Back thickness (mm)" : "Wall (radial)"}
          value={ring.radialThickness}
          resolved={r?.t ?? 0}
          min={0.5} max={80} onChange={(v) => setR((x) => void (x.radialThickness = v), `t${ring.id}`)}
          prov={model.provenance[`ring.${i}.t`]}
        />
        <AutoField
          label="Axial width"
          value={isTube ? "auto" : ring.axialWidth}
          resolved={r?.w ?? 0}
          disabled={isTube}
          min={1} max={100} onChange={(v) => setR((x) => void (x.axialWidth = v), `w${ring.id}`)}
          prov={model.provenance[`ring.${i}.w`]}
        />
        <AutoField
          label={innermost ? "Gap to platform" : "Gap to child"}
          value={ring.gapToChild}
          resolved={r?.gapToChild ?? 0}
          step={0.1}
          min={0} max={50} onChange={(v) => setR((x) => void (x.gapToChild = v), `g${ring.id}`)}
          prov={model.provenance[`ring.${i}.gap`]}
        />
        <SelectField label="Material" value={ring.material} options={MATERIAL_OPTS} onChange={(v) => setR((x) => void (x.material = v))} />
        <Row label="Color">
          <input type="color" value={design.appearance.partColors[ring.id] ?? "#c8893a"} onChange={(e) => upd((d) => void (d.appearance.partColors[ring.id] = e.target.value), `col${ring.id}`)} />
        </Row>
        {r && (
          <div className="readout">
            R<sub>o</sub> {r.Ro.toFixed(2)} · R<sub>i</sub> {r.Ri.toFixed(2)} · envelope {r.envelope.toFixed(2)} mm · {r.mass.m.toFixed(1)} g
            <span className="muted" title={model.provenance[`ring.${i}.Ro`]}>
              {" "}
              ⓘ
            </span>
          </div>
        )}
        {i > 0 && (
          <Sub title="Joint to parent">
            <JointFields spec={ring.joint} j={i} model={model} set={(fn, key) => setR((x) => fn(x.joint), key)} />
          </Sub>
        )}
        {!isCres && (
        <Sub title="Arc (C-shape)">
          <Row label="Coverage" unit="°" prov="360° = full ring. The track shows where pivots would be lost: green keeps all, amber drops to a 1-pin joint, red loses a joint.">
            <div className="coverage">
              <div className="zones">
                {zones.map((z) => (
                  <span key={z.c} className={z.status} />
                ))}
              </div>
              <input type="range" min={90} max={360} step={1} value={ring.arc.coverage} onChange={(e) => setR((x) => void (x.arc.coverage = +e.target.value), `cov${ring.id}`)} />
            </div>
            <span className="val">{ring.arc.coverage}</span>
          </Row>
          {ring.arc.coverage < 360 && (
            <>
              <AngleDial
                label="Opening center"
                value={ring.arc.openingCenter}
                onChange={(v) => setR((x) => void (x.arc.openingCenter = v), `open${ring.id}`)}
                snaps={openingSnaps(model, i)}
                marks={pivotMarks(model, i)}
                prov="Where the gap sits, in the ring's local frame. Snaps to angles midway between pivots."
              />
              <SelectField
                label="End style"
                value={ring.arc.endStyle}
                options={[
                  { value: "round", label: "Rounded" },
                  { value: "square", label: "Square" },
                  // older designs may carry chamfer/taper/finial; they build as square
                  ...(ring.arc.endStyle !== "round" && ring.arc.endStyle !== "square"
                    ? [{ value: ring.arc.endStyle, label: `${ring.arc.endStyle} (builds as square)` }]
                    : []),
                ]}
                onChange={(v) => setR((x) => void (x.arc.endStyle = v))}
              />
              <NumField label="End margin" value={ring.arc.endMarginFromBoss} unit="mm" step={0.5} digits={1} min={0} max={50} onChange={(v) => setR((x) => void (x.arc.endMarginFromBoss = v), `em${ring.id}`)} />
              <SelectField
                label="Balance"
                value={ring.arc.balance}
                options={[
                  { value: "natural", label: "Natural (heavy side down)" },
                  { value: "counterweighted", label: "Counterweighted" },
                ]}
                onChange={(v) => setR((x) => void (x.arc.balance = v))}
                prov={model.provenance[`ring.${i}.counterweight`]}
              />
            </>
          )}
        </Sub>
        )}
        {!isCres && (
        <Sub title="Decoration">
          <CheckField
            label="Window cut-outs"
            value={!!ring.decoration?.windows.enabled}
            onChange={(v) =>
              setR((x) => {
                if (!x.decoration)
                  x.decoration = { windows: { enabled: v, count: 4, angularWidth: 30, heightFraction: 0.45 }, minLigament: 1.6, pivotKeepOut: 3 };
                else x.decoration.windows.enabled = v;
              })
            }
          />
          {ring.decoration?.windows.enabled && (
            <>
              <NumField label="Count" value={ring.decoration.windows.count} step={1} digits={0} min={1} max={24} onChange={(v) => setR((x) => void (x.decoration!.windows.count = Math.round(v)), `wc${ring.id}`)} />
              <NumField label="Window width" value={ring.decoration.windows.angularWidth} unit="°" step={1} digits={1} min={2} max={180} onChange={(v) => setR((x) => void (x.decoration!.windows.angularWidth = v), `ww${ring.id}`)} />
              <NumField label="Window height" value={ring.decoration.windows.heightFraction} unit="× w" step={0.05} digits={2} min={0.1} max={0.9} onChange={(v) => setR((x) => void (x.decoration!.windows.heightFraction = v), `wh${ring.id}`)} />
              <NumField label="Min ligament" value={ring.decoration.minLigament} unit="mm" step={0.1} digits={2} min={0} max={20} onChange={(v) => setR((x) => void (x.decoration!.minLigament = v), `wl${ring.id}`)} />
              <NumField label="Pivot keep-out" value={ring.decoration.pivotKeepOut} unit="mm" step={0.5} digits={1} min={0} max={50} onChange={(v) => setR((x) => void (x.decoration!.pivotKeepOut = v), `wk${ring.id}`)} />
            </>
          )}
        </Sub>
        )}
      </Section>
    </div>
  );
}

function pivotAnglesDeg(model: ResolvedModel, i: number) {
  const out: { a: number; own: boolean }[] = [];
  const own = model.joints[i];
  if (own && own.config !== "frame") out.push({ a: 0, own: true }, { a: 180, own: true });
  const ch = model.joints[i + 1];
  if (ch) {
    const b = (Math.atan2(ch.axisParent[1], ch.axisParent[0]) / DEG + 360) % 360;
    out.push({ a: b, own: false }, { a: (b + 180) % 360, own: false });
  }
  return out;
}
function pivotMarks(model: ResolvedModel, i: number) {
  return pivotAnglesDeg(model, i).map((p) => ({ angle: p.a, color: p.own ? "#e0a030" : "#5aa9e6", title: p.own ? "Own pivot" : "Child's pivot" }));
}
function openingSnaps(model: ResolvedModel, i: number) {
  const angs = [...new Set(pivotAnglesDeg(model, i).map((p) => Math.round(p.a * 10) / 10))].sort((a, b) => a - b);
  const snaps: number[] = [];
  for (let k = 0; k < angs.length; k++) {
    const a = angs[k];
    const b = k + 1 < angs.length ? angs[k + 1] : angs[0] + 360;
    snaps.push(((a + b) / 2) % 360);
  }
  return snaps;
}

export function LeftPanel() {
  const design = useStore((s) => s.design);
  const model = useStore((s) => s.model);
  const upd = useStore((s) => s.update);
  const d = design;
  const n = d.rings.length;
  const standOpts = STAND_OPTIONS[d.anchor.style].map((k) => ({ value: k as StandKind | "auto", label: STAND_LABEL[k] }));
  const hwMeasured = d.hardware.bushing.measured && d.hardware.pin.measured;

  return (
    <div className="panel left">
      <Section title="Presets" defaultOpen={false}>
        <div className="preset-list">
          {PRESETS.map((p) => (
            <button key={p.id} className="preset" onClick={() => loadPreset(p)} title={p.description}>
              <b>{p.name}</b>
              <span>{p.description}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title="Layout" defaultOpen>
        <SelectField
          label="Sizing"
          value={d.layout.sizingMode}
          options={[
            { value: "inside-out", label: "Inside-out (from platform)" },
            { value: "outside-in", label: "Outside-in (from diameter)" },
          ]}
          onChange={(v) =>
            upd((x) => {
              x.layout.sizingMode = v;
              if (v === "outside-in" && x.layout.outerDiameter === "auto") x.layout.outerDiameter = Math.round(model.outerDiameter);
            })
          }
        />
        <AutoField
          label="Outer diameter"
          value={d.layout.sizingMode === "outside-in" ? d.layout.outerDiameter : "auto"}
          resolved={model.outerDiameter}
          step={1}
          disabled={d.layout.sizingMode === "inside-out"}
          min={20} max={1000} onChange={(v) => upd((x) => void (x.layout.outerDiameter = v), "od")}
          prov={model.provenance["layout.outerDiameter"]}
        />
        <NumField label="Running gap" value={d.layout.defaultRadialGap} unit="mm" step={0.1} digits={2} min={0} max={20} onChange={(v) => upd((x) => void (x.layout.defaultRadialGap = v), "gap")} prov={`Default gap between nested rings. ${d.process.name}: ${d.process.gapRange[0]}–${d.process.gapRange[1]} mm.`} />
        <AutoField label="Center height" value={d.layout.centerHeight} resolved={model.centerHeight} step={1} min={0} max={1500} onChange={(v) => upd((x) => void (x.layout.centerHeight = v), "ch")} prov={model.provenance["layout.centerHeight"]} />
      </Section>

      <Section
        title="Moon crescents"
        defaultOpen={!!d.moon?.enabled}
        badge={d.moon?.enabled ? <span className="badge ok">on</span> : undefined}
      >
        <CheckField
          label="Use crescents"
          value={!!d.moon?.enabled}
          prov="Two crescents turning independently on the anchor axis, each pinned at its back between a stand arm and the first gimbal ring. The gimbal rings inside do the leveling."
          onChange={(v) =>
            upd((x) => {
              if (!x.moon) x.moon = defaultMoon();
              x.moon.enabled = v;
              if (v) {
                x.anchor.style = "side-trunnion";
                x.anchor.tilt = 0;
                if (x.stand.kind !== "u-yoke" && x.stand.kind !== "twin-l-arms") x.stand.kind = "auto";
                if (x.rings.length > 3) x.rings.splice(0, x.rings.length - 3);
                x.rings.forEach((r) => {
                  if (r.shape === "crescent") {
                    r.shape = "annulus";
                    r.radialThickness = "auto";
                  }
                });
                x.appearance.partColors["moon-big"] ??= "#d4a94f";
                x.appearance.partColors["moon-small"] ??= "#c9c4b8";
              }
            })
          }
        />
        {d.moon?.enabled && (
          <>
            <SelectField
              label="Big crescent side"
              value={d.moon.bigSide}
              options={[
                { value: "-X", label: "Left (-X)" },
                { value: "+X", label: "Right (+X)" },
              ]}
              onChange={(v) => upd((x) => void (x.moon!.bigSide = v))}
            />
            <SelectField
              label="Stand"
              value={d.stand.kind === "twin-l-arms" ? "twin-l-arms" : "u-yoke"}
              options={[
                { value: "u-yoke", label: "U-yoke" },
                { value: "twin-l-arms", label: "Twin L-arms" },
              ]}
              onChange={(v) => upd((x) => void (x.stand.kind = v))}
            />
            <SelectField
              label="Bushings per arm"
              value={d.moon.standBushings}
              options={[
                { value: 2, label: "2 stacked (recommended)" },
                { value: 1, label: "1" },
              ]}
              onChange={(v) => upd((x) => void (x.moon!.standBushings = v))}
            />
            <MoonCrescentFields which="big" />
            <MoonCrescentFields which="small" />
            {model.moon && (
              <div className="readout">
                Crescent-to-crescent clearance as they turn:{" "}
                {Number.isFinite(model.moon.clearance.min) ? `${model.moon.clearance.min.toFixed(1)} mm (near x = ${model.moon.clearance.x} mm)` : "they never overlap along the axis"}
              </div>
            )}
          </>
        )}
      </Section>

      <Section
        title={d.moon?.enabled ? `Inner gimbal rings (${n})` : `Rings (${n})`}
        defaultOpen
        right={
          <button
            className="add"
            disabled={n >= (d.moon?.enabled ? 3 : MAX_RINGS)}
            title={n >= (d.moon?.enabled ? 3 : MAX_RINGS) ? `Maximum ${d.moon?.enabled ? 3 : 5} rings` : "Add an inner ring"}
            onClick={() =>
              upd((x) => {
                // a name no other ring has: after removing a ring, its number may still be in use further in
                let k = x.rings.length;
                while (x.rings.some((q) => q.name === `Ring ${k}`)) k++;
                const r = defaultRing(k);
                x.rings.push(r);
                x.appearance.partColors[r.id] = RING_PALETTE[(x.rings.length - 1) % RING_PALETTE.length];
              })
            }
          >
            + ring
          </button>
        }
      >
        {d.rings.map((r, i) => (
          <RingNode key={r.id} ring={r} i={i} model={model} upd={upd} count={n} />
        ))}
      </Section>

      <Section title="Platform">
        <NumField
          label="Ball diameter"
          value={d.platform.ballDiameter}
          unit="mm"
          step={0.1}
          digits={2}
          min={5}
          max={300}
          onChange={(v) =>
            upd((x) => {
              // the largest-ball size moves along: seat and rings are built around it
              const allowance = Math.max(0, x.platform.ballMaxDiameter - x.platform.ballDiameter);
              x.platform.ballDiameter = v;
              x.platform.ballMaxDiameter = Math.round((v + allowance) * 1000) / 1000;
            }, "bd")
          }
        />
        <NumField label="Ball max diameter" value={d.platform.ballMaxDiameter} unit="mm" step={0.1} digits={2} min={d.platform.ballDiameter} max={320} onChange={(v) => upd((x) => void (x.platform.ballMaxDiameter = v), "bmd")} prov="40+ balls run 40.0–40.6 mm; the seat and envelope are designed to the max plus clearance." />
        <NumField label="Ball clearance" value={d.platform.ballClearance} unit="mm" step={0.05} digits={2} min={0} max={10} onChange={(v) => upd((x) => void (x.platform.ballClearance = v), "bc")} />
        <NumField label="Ball mass" value={d.platform.ballMass} unit="g" step={0.1} digits={2} min={0} max={5000} onChange={(v) => upd((x) => void (x.platform.ballMass = v), "bm")} />
        <SelectField
          label="Placement"
          value={d.platform.placement}
          options={[
            { value: "ball-centered", label: "Ball-centered" },
            { value: "seat-centered", label: "Seat-centered" },
          ]}
          onChange={(v) => upd((x) => void (x.platform.placement = v))}
        />
        <SelectField
          label="Seat"
          value={d.platform.seat}
          options={[
            { value: "ring", label: "Ring seat" },
            { value: "cup", label: "Cup" },
            { value: "double-cup", label: "Double cup (captive ball)" },
            { value: "tripod", label: "Tripod prongs" },
            { value: "caged", label: "Caged" },
          ]}
          onChange={(v) => upd((x) => void (x.platform.seat = v))}
        />
        <NumField label={d.platform.seat === "double-cup" ? "Cup coverage" : "Contact angle"} value={d.platform.seatContactAngle} unit="°" step={1} digits={1} min={5} max={85} onChange={(v) => upd((x) => void (x.platform.seatContactAngle = v), "sca")} prov={model.provenance["platform.retention"]} />
        <SelectField
          label="Mount"
          value={d.platform.mount}
          options={[
            { value: "spokes-to-inner-ring", label: "Spokes to innermost ring" },
            { value: "joint", label: "Own joint" },
            { value: "stem", label: "Stem" },
          ]}
          onChange={(v) => upd((x) => void (x.platform.mount = v))}
        />
        {d.platform.mount === "spokes-to-inner-ring" && (
          <>
            <NumField label="Spokes" value={d.platform.spokeCount} step={1} digits={0} min={2} max={4} onChange={(v) => upd((x) => void (x.platform.spokeCount = Math.round(v)), "sc")} />
            <NumField label="Spoke width" value={d.platform.spokeWidth} unit="mm" step={0.5} digits={1} min={1.5} max={20} onChange={(v) => upd((x) => void (x.platform.spokeWidth = v), "sw")} />
          </>
        )}
        <Sub title="Self-leveling ballast">
          <CheckField label="Ballast pocket" value={d.platform.ballast.enabled} onChange={(v) => upd((x) => void (x.platform.ballast.enabled = v))} />
          {d.platform.ballast.enabled && (
            <>
              <AutoField label="Ballast mass" value={d.platform.ballast.mass} resolved={model.platform.ballast.mass} unit="g" min={0} max={60} onChange={(v) => upd((x) => void (x.platform.ballast.mass = v), "bmass")} prov={model.provenance["platform.ballastSolve"] ?? model.provenance["platform.ballast"]} />
              <AutoField label="Offset below center" value={d.platform.ballast.offsetBelowCenter} resolved={model.platform.ballast.offsetBelowCenter} min={0} max={150} onChange={(v) => upd((x) => void (x.platform.ballast.offsetBelowCenter = v), "boff")} />
              <NumField label="Target period" value={d.platform.ballast.targetPeriod} unit="s" step={0.05} digits={2} min={0.3} max={5} onChange={(v) => upd((x) => void (x.platform.ballast.targetPeriod = v), "tp")} />
            </>
          )}
        </Sub>
        {d.platform.mount === "joint" && (
          <Sub title="Platform joint">
            <JointFields spec={d.platform.joint} j={n} model={model} set={(fn, key) => upd((x) => fn(x.platform.joint), key)} />
          </Sub>
        )}
        <SelectField label="Material" value={d.platform.material} options={MATERIAL_OPTS} onChange={(v) => upd((x) => void (x.platform.material = v))} />
      </Section>

      <Section title="Anchor and stand">
        <SelectField
          label="Anchor style"
          value={d.anchor.style}
          options={ANCHOR_OPTS}
          onChange={(v) =>
            upd((x) => {
              x.anchor.style = v;
              x.stand.kind = "auto";
              if (v === "tilted-axis" && x.anchor.tilt === 0) x.anchor.tilt = 23.4;
              if (v !== "tilted-axis") x.anchor.tilt = 0;
              x.anchor.joint.type = v === "fixed-outer" ? "fixed" : x.anchor.joint.type === "fixed" ? "revolute" : x.anchor.joint.type;
              if (v === "bottom-spindle" || v === "pendant") x.anchor.joint.thrust = "washer";
            })
          }
        />
        <NumField label="Axis azimuth" value={d.anchor.axisAngle} unit="°" step={5} digits={1} min={-360} max={360} onChange={(v) => upd((x) => void (x.anchor.axisAngle = v), "aa")} />
        <NumField label="Axis tilt" value={d.anchor.tilt} unit="°" step={0.5} digits={1} min={-90} max={90} onChange={(v) => upd((x) => void (x.anchor.tilt = v), "at")} />
        <CheckField label="Stacked bushings" value={d.anchor.stackedBushings} onChange={(v) => upd((x) => void (x.anchor.stackedBushings = v))} prov="The stand pivots carry the whole sculpture; two bushings per pivot in the stand. Forced on single-pivot anchors." />
        <SelectField label="Stand" value={d.stand.kind} options={[{ value: "auto", label: `Auto (${STAND_LABEL[model.stand.kind]})` }, ...standOpts]} onChange={(v) => upd((x) => void (x.stand.kind = v))} />
        <AutoField label="Stand gap" value={d.stand.standGap} resolved={model.stand.gap} min={0} max={50} onChange={(v) => upd((x) => void (x.stand.standGap = v), "sg")} prov={model.provenance["stand.inner"]} />
        <AutoField label="Arm thickness" value={d.stand.armThickness} resolved={model.stand.armThickness} min={2} max={60} onChange={(v) => upd((x) => void (x.stand.armThickness = v), "sat")} prov={model.provenance["stand.armThickness"]} />
        <AutoField label="Arm width" value={d.stand.armWidth} resolved={model.stand.armWidth} min={4} max={100} onChange={(v) => upd((x) => void (x.stand.armWidth = v), "saw")} />
        {(model.stand.kind === "c-meridian") && <NumField label="Meridian arc" value={d.stand.meridianArc} unit="°" step={5} digits={0} min={180} max={330} onChange={(v) => upd((x) => void (x.stand.meridianArc = v), "ma")} />}
        <AutoField label="Pedestal / neck" value={d.stand.pedestalHeight} resolved={model.stand.pedestalHeight} min={0} max={500} onChange={(v) => upd((x) => void (x.stand.pedestalHeight = v), "ph")} />
        <Sub title="Base">
          <SelectField
            label="Shape"
            value={d.stand.base.shape}
            options={[
              { value: "round", label: "Round" },
              { value: "square", label: "Square" },
              { value: "hexagon", label: "Hexagon" },
            ]}
            onChange={(v) => upd((x) => void (x.stand.base.shape = v))}
          />
          <AutoField label="Diameter" value={d.stand.base.diameter} resolved={(model.stand.base?.radius ?? 0) * 2} step={1} min={10} max={1000} onChange={(v) => upd((x) => void (x.stand.base.diameter = v), "bdia")} />
          <NumField label="Height" value={d.stand.base.height} unit="mm" step={1} digits={1} min={1} max={100} onChange={(v) => upd((x) => void (x.stand.base.height = v), "bh")} />
        </Sub>
        <SelectField label="Material" value={d.stand.material} options={MATERIAL_OPTS} onChange={(v) => upd((x) => void (x.stand.material = v))} />
        <Sub title="Stand pivot joint">
          <JointFields isAnchor spec={d.anchor.joint} j={0} model={model} set={(fn, key) => upd((x) => fn(x.anchor.joint), key)} />
        </Sub>
      </Section>

      <Section title="Hardware" badge={!hwMeasured ? <span className="badge warn">measure</span> : undefined}>
        {!hwMeasured && <div className="note warn">Enter measured bushing and pin dimensions before export. Supplier tolerances are a starting point.</div>}
        <Sub title="Bushing">
          <SelectField
            label="Library"
            value={HARDWARE_LIBRARY.bushings.some((b) => b.id === d.hardware.bushing.id) ? d.hardware.bushing.id : "custom"}
            options={[...HARDWARE_LIBRARY.bushings.map((b) => ({ value: b.id, label: b.label })), { value: "custom", label: "Custom" }]}
            onChange={(id) => {
              const b = HARDWARE_LIBRARY.bushings.find((x) => x.id === id);
              if (b) upd((x) => void (x.hardware.bushing = structuredClone(b)));
            }}
          />
          <TolField label="Bore" min={0.5} max={40} value={d.hardware.bushing.bore} onChange={(t) => upd((x) => void ((x.hardware.bushing.bore = t), (x.hardware.bushing.id = "custom")), "bbore")} />
          <TolField label="OD" min={1} max={50} value={d.hardware.bushing.od} onChange={(t) => upd((x) => void ((x.hardware.bushing.od = t), (x.hardware.bushing.id = "custom")), "bod")} />
          <TolField label="Length" min={0.5} max={50} value={d.hardware.bushing.length} onChange={(t) => upd((x) => void ((x.hardware.bushing.length = t), (x.hardware.bushing.id = "custom")), "blen")} />
          <SelectField
            label="Material"
            value={d.hardware.bushing.material}
            options={[
              { value: "sintered-bronze", label: "Sintered bronze" },
              { value: "brass", label: "Brass" },
              { value: "PTFE", label: "PTFE" },
              { value: "other", label: "Other" },
            ]}
            onChange={(v) => upd((x) => void (x.hardware.bushing.material = v))}
          />
          <CheckField label="Values measured" value={d.hardware.bushing.measured} onChange={(v) => upd((x) => void (x.hardware.bushing.measured = v))} />
          <NumField label="Unit cost" value={d.hardware.bushing.unitCost ?? 0} unit="$" step={0.05} digits={2} min={0} max={1000} onChange={(v) => upd((x) => void (x.hardware.bushing.unitCost = v), "bcost")} />
          <TextField label="Supplier URL" value={d.hardware.bushing.supplierUrl ?? ""} onChange={(v) => upd((x) => void (x.hardware.bushing.supplierUrl = v || undefined), "burl")} />
        </Sub>
        <Sub title="Pin">
          <SelectField
            label="Library"
            value={HARDWARE_LIBRARY.pins.some((b) => b.id === d.hardware.pin.id) ? d.hardware.pin.id : "custom"}
            options={[...HARDWARE_LIBRARY.pins.map((b) => ({ value: b.id, label: b.label })), { value: "custom", label: "Custom" }]}
            onChange={(id) => {
              const b = HARDWARE_LIBRARY.pins.find((x) => x.id === id);
              if (b) upd((x) => void (x.hardware.pin = structuredClone(b)));
            }}
          />
          <TolField label="Diameter" min={0.5} max={40} value={d.hardware.pin.diameter} onChange={(t) => upd((x) => void ((x.hardware.pin.diameter = t), (x.hardware.pin.id = "custom")), "pdia")} />
          <Row label="Stock lengths" unit="mm">
            <NumListInput
              value={d.hardware.pin.availableLengths}
              onCommit={(all) => {
                const list = all.filter((q) => q > 0 && q <= 500);
                if (list.length) upd((x) => void (x.hardware.pin.availableLengths = [...new Set(list)].sort((a, b) => a - b)));
              }}
            />
          </Row>
          <SelectField
            label="Material"
            value={d.hardware.pin.material}
            options={[
              { value: "304-ss", label: "304 stainless" },
              { value: "316-ss", label: "316 stainless" },
              { value: "hardened-steel", label: "Hardened steel" },
              { value: "brass", label: "Brass" },
              { value: "other", label: "Other" },
            ]}
            onChange={(v) => upd((x) => void (x.hardware.pin.material = v))}
          />
          <CheckField label="Values measured" value={d.hardware.pin.measured} onChange={(v) => upd((x) => void (x.hardware.pin.measured = v))} />
          <NumField label="Unit cost" value={d.hardware.pin.unitCost ?? 0} unit="$" step={0.05} digits={2} min={0} max={1000} onChange={(v) => upd((x) => void (x.hardware.pin.unitCost = v), "pcost")} />
        </Sub>
        <Sub title="Thrust washer">
          <SelectField
            label="Library"
            value={d.hardware.washer.id}
            options={HARDWARE_LIBRARY.washers.map((w) => ({ value: w.id, label: w.label }))}
            onChange={(id) => {
              const w = HARDWARE_LIBRARY.washers.find((x) => x.id === id);
              if (w) upd((x) => void (x.hardware.washer = structuredClone(w)));
            }}
          />
          <NumField label="ID" value={d.hardware.washer.id_} unit="mm" step={0.1} digits={2} min={0.5} max={50} onChange={(v) => upd((x) => void (x.hardware.washer.id_ = v), "wid")} />
          <NumField label="OD" value={d.hardware.washer.od} unit="mm" step={0.1} digits={2} min={1} max={60} onChange={(v) => upd((x) => void (x.hardware.washer.od = v), "wod")} />
          <TolField label="Thickness" min={0.05} max={10} value={d.hardware.washer.thickness} onChange={(t) => upd((x) => void (x.hardware.washer.thickness = t), "wt")} />
        </Sub>
        <Sub title="Ballast and finishing">
          <SelectField
            label="Ballast"
            value={d.hardware.ballast.kind}
            options={[
              { value: "steel-balls", label: "Steel balls (BB)" },
              { value: "m3-nuts", label: "M3 nuts" },
              { value: "lead-shot", label: "Lead shot" },
              { value: "dense-infill", label: "100% infill region" },
            ]}
            onChange={(v) =>
              upd((x) => {
                x.hardware.ballast.kind = v;
                x.hardware.ballast.density = v === "lead-shot" ? 11.3 : 7.85;
                x.hardware.ballast.packing = v === "m3-nuts" ? 0.45 : v === "dense-infill" ? 1 : 0.6;
              })
            }
          />
          <CheckField label="Ream after pressing" value={d.hardware.ream.enabled} onChange={(v) => upd((x) => void (x.hardware.ream.enabled = v))} prov="Plan to ream every bushing after pressing; FIT-01 then uses the ream range." />
          {d.hardware.ream.enabled && (
            <Row label="Ream range" unit="mm">
              <NumInput min={0.5} max={40} value={d.hardware.ream.min} step={0.001} digits={3} onCommit={(v) => upd((x) => void (x.hardware.ream.min = v), "rmin")} />
              <NumInput min={0.5} max={40} value={d.hardware.ream.max} step={0.001} digits={3} onCommit={(v) => upd((x) => void (x.hardware.ream.max = v), "rmax")} />
            </Row>
          )}
        </Sub>
      </Section>

      <Section title="Process">
        <SelectField
          label="Profile"
          value={PROCESS_PROFILES.some((p) => p.id === d.process.id) ? d.process.id : "custom"}
          options={[...PROCESS_PROFILES.map((p) => ({ value: p.id, label: p.name })), { value: "custom", label: "Custom" }]}
          onChange={(id) => {
            const p = PROCESS_PROFILES.find((x) => x.id === id);
            if (p)
              upd((x) => {
                const cal = x.process.calibration;
                x.process = structuredClone(p);
                if (cal) x.process.calibration = cal;
              });
          }}
        />
        <NumField label="Hole compensation" value={d.process.holeCompXY} unit="mm" step={0.01} digits={3} min={-1} max={1} onChange={(v) => upd((x) => void (x.process.holeCompXY = v), "hc")} prov="Added to every modeled hole diameter in process-compensated geometry." />
        <NumField label="Hole tolerance ±" value={d.process.holeTol} unit="mm" step={0.005} digits={3} min={0} max={1} onChange={(v) => upd((x) => void (x.process.holeTol = v), "ht")} />
        <NumField label="Face tolerance ±" value={d.process.surfaceTol} unit="mm" step={0.005} digits={3} min={0} max={1} onChange={(v) => upd((x) => void (x.process.surfaceTol = v), "st")} />
        <NumField label="Min wall" value={d.process.minWall} unit="mm" step={0.1} digits={2} min={0.4} max={10} onChange={(v) => upd((x) => void (x.process.minWall = v), "mw")} />
        <NumField label="Pocket floor" value={d.process.floorMin} unit="mm" step={0.1} digits={2} min={0} max={10} onChange={(v) => upd((x) => void (x.process.floorMin = v), "fm")} />
        <NumField label="Overhang limit" value={d.process.overhangLimit} unit="°" step={1} digits={0} min={10} max={90} onChange={(v) => upd((x) => void (x.process.overhangLimit = v), "ol")} />
        <SelectField
          label="Bushing pocket"
          value={d.process.pocket.style}
          options={[
            { value: "crush-ribs", label: "Crush ribs" },
            { value: "plain-press", label: "Plain press" },
            { value: "iso-fit", label: "ISO fit (machined)" },
          ]}
          onChange={(v) => upd((x) => void (x.process.pocket.style = v))}
        />
        <NumField label="Rib / press interference" value={d.process.pocket.ribInterference} unit="mm" step={0.01} digits={3} min={0} max={1} onChange={(v) => upd((x) => void (x.process.pocket.ribInterference = v), "ri")} prov="How much smaller than the bushing the ribs (or bore) are. Print one pocket and press a bushing in to tune it for your printer." />
        {d.process.pocket.style === "crush-ribs" && (
          <>
            <NumField label="Rib count" value={d.process.pocket.ribCount} step={1} digits={0} min={3} max={8} onChange={(v) => upd((x) => void (x.process.pocket.ribCount = Math.round(v)), "rc")} />
            <NumField label="Rib tip width" value={d.process.pocket.ribTipWidth} unit="mm" step={0.05} digits={2} min={0.1} max={3} onChange={(v) => upd((x) => void (x.process.pocket.ribTipWidth = v), "rtw")} />
          </>
        )}
        <NumField label="Bore closure factor" value={d.process.closureFactor} step={0.05} digits={2} min={0} max={1} onChange={(v) => upd((x) => void (x.process.closureFactor = v), "cf")} prov="Fraction of press interference that closes the bushing bore: 0.3 printed, 0.8 metal. Calibratable." />
        <Row label="Slip fit" unit="mm">
          <NumInput min={-1} max={2} value={d.process.slipFit[0]} step={0.01} digits={3} onCommit={(v) => upd((x) => void (x.process.slipFit = [v, x.process.slipFit[1]]), "sf0")} />
          <NumInput min={-1} max={2} value={d.process.slipFit[1]} step={0.01} digits={3} onCommit={(v) => upd((x) => void (x.process.slipFit = [x.process.slipFit[0], v]), "sf1")} />
        </Row>
        <Row label="Build volume" unit="mm">
          {(["x", "y", "z"] as const).map((k) => (
            <NumInput key={k} min={20} max={5000} value={d.process.buildVolume[k]} step={1} digits={1} onCommit={(v) => upd((x) => void (x.process.buildVolume[k] = v), `bv${k}`)} />
          ))}
        </Row>
      </Section>

      <Section title="Expected loads">
        <NumField label="Expected max tilt" value={d.simulation.expectedMaxTilt} unit="°" step={1} digits={0} min={0} max={180} prov="The tilt the seat must hold the ball through (rule PHY-02)." onChange={(v) => upd((x) => void (x.simulation.expectedMaxTilt = v), "emt")} />
        <NumField label="Shock factor" value={d.simulation.shockFactor} unit="×" step={0.5} digits={1} min={1} max={50} prov="Multiplies the weight in the pin and bushing strength checks." onChange={(v) => upd((x) => void (x.simulation.shockFactor = v), "sf")} />
      </Section>

      <Section title="Appearance">
        {(["stand", "platform", "ball"] as const).map((k) => (
          <Row key={k} label={k[0].toUpperCase() + k.slice(1)}>
            <input type="color" value={d.appearance.partColors[k] ?? "#888888"} onChange={(e) => upd((x) => void (x.appearance.partColors[k] = e.target.value), `col-${k}`)} />
          </Row>
        ))}
        <div className="note">Ring colors are set on each ring.</div>
      </Section>
    </div>
  );
}
