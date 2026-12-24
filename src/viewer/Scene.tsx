import { Grid, Html, Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { assemblySequence, type HwKind } from "../engine/assembly";
import { CONFIG_LABEL } from "../engine/joints";
import { bodyTransforms, chainOf } from "../engine/kinematics";
import { buildCollisionBodies, collisionsAtPose } from "../engine/sweep";
import type { PivotHardware, ResolvedModel } from "../engine/types";
import type { Vec3 } from "../engine/vec";
import { add, DEG, mulMM, mulMV, rotX, scale } from "../engine/vec";
import { useStore, type ViewState } from "../store/designStore";
import { sameGeometry } from "../store/designKey";
import { usePreview } from "../store/previewRunner";
import { axialCylinder, cylinderBetween, mat3ToQuat, ringGeometry, shellPieceGeometry, standPrimitiveGeometry } from "./geometry";
import { useViewerCmd } from "./viewerCmd";

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

type Kind = "printed" | "bronze" | "steel" | "brass" | "ball" | "ballast" | "cap";

interface PartMesh {
  key: string;
  geometry: THREE.BufferGeometry;
  kind: Kind;
  color: string;
  partId: string;
  /** local direction hardware moves along in exploded view */
  explodeDir?: Vec3;
  /** the pivot this piece belongs to (hardware, pads, caps): highlighted with its label */
  pivot?: string;
  /** assembly guide: which step puts this piece in (hardware of a pivot, or a tagged printed extra) */
  asm?: { pivot: string; kind: HwKind } | { tag: string };
}

const HW_PIECE = /-(bush\d+|pin|cap|collar|washer)$/;

/** Callout naming the hardware at one pivot, drawn in the frame of the body that holds it. */
export interface HwLabel {
  key: string;
  owner: { kind: "body"; b: number } | { kind: "stand" } | { kind: "sat"; i: number };
  /** where the leader line starts (outer end of the hardware) and the outward direction, local */
  anchor: Vec3;
  dir: Vec3;
  title: string;
  sub: string;
  lines: { color: string; text: string; short: string }[];
}

const PIVOT_PIECE = /-(ppad|cpad|hub|bush\d+|pin|cap|collar|washer|opad|apad)$/;
const f1 = (x: number) => (Math.round(x * 10) / 10).toString();

/** Text lines for one pivot's hardware stack, outermost last. */
function pivotLines(m: ResolvedModel, pv: PivotHardware, parentName: string, childName: string, pinNote: string, pads: string | null) {
  const hw = m.hw;
  const lines: { color: string; text: string; short: string }[] = [];
  if (pv.pin.length > 0) lines.push({ color: STEEL, short: `Pin ${f1(hw.d)}×${f1(pv.pin.length)}`, text: `Pin Ø${f1(hw.d)} × ${f1(pv.pin.length)} mm${pinNote ? ` (${pinNote})` : ""}` });
  const byOwner = new Map<string, number>();
  for (const b of pv.bushings) {
    const who = b.owner === "child" ? childName : parentName;
    byOwner.set(who, (byOwner.get(who) ?? 0) + 1);
  }
  for (const [who, n] of byOwner)
    lines.push({ color: BRONZE, short: `${n > 1 ? `${n}× ` : ""}bushing`, text: `${n > 1 ? `${n} × ` : ""}Bushing ${f1(hw.boreB)}×${f1(hw.ODb)}×${f1(hw.Lb)} pressed in ${who}` });
  if (pv.cap) lines.push({ color: "#8fa3b8", short: "cap", text: `Cap plug Ø${f1(pv.cap.diameter)} in ${parentName} (holds the pin)` });
  if (pv.collar) lines.push({ color: BRASS, short: "collar", text: `Collar Ø${f1(pv.collar.od)} on the pin (${childName} side)` });
  if (pv.washer) lines.push({ color: STEEL, short: "washer", text: `Thrust washer Ø${f1(hw.washerOD)} × ${f1(hw.washerT)}` });
  if (pv.hub) lines.push({ color: "#8fa3b8", short: "hub", text: `Hub on ${parentName} (stacks the bushings)` });
  if (pads) lines.push({ color: "#8fa3b8", short: "pads", text: pads });
  return lines;
}

const outerStation = (pv: PivotHardware) =>
  Math.max(pv.parentOuter, pv.pin.to, pv.cap?.to ?? 0, pv.collar?.to ?? 0, pv.washer?.to ?? 0, pv.hub?.to ?? 0, ...pv.bushings.map((b) => b.to));

const BRONZE = "#b98a4b";
const STEEL = "#c9ced6";
const BRASS = "#d4b052";

/** Moon crescent angles (degrees) for the displayed pose. */
export function satPoseAngles(m: ResolvedModel, view: ViewState): number[] {
  const cs = m.moon?.crescents ?? [];
  if (view.poseMode === "rest") return cs.map((c) => c.restAngle);
  if (view.poseMode === "zero") return cs.map((c) => (c.type === "fixed" ? c.initialAngle : 0));
  if (view.poseMode === "custom") return cs.map((c, i) => (c.type === "fixed" ? c.initialAngle : (view.satAngles[i] ?? c.initialAngle)));
  return cs.map((c) => c.initialAngle);
}

export function poseAngles(m: ResolvedModel, view: ViewState): number[] {
  const J = m.joints.length;
  if (view.poseMode === "rest") return m.restPose.angles.slice(0, J);
  const init = m.joints.map((j) => j.initialAngle);
  const locked = (i: number) => m.joints[i].type === "fixed";
  if (view.poseMode === "zero") return init.map((a, i) => (locked(i) ? a : 0));
  if (view.poseMode === "custom") return init.map((a, i) => (locked(i) ? a : (view.angles[i] ?? a)));
  return init;
}

function buildParts(m: ResolvedModel) {
  const J = m.joints.length;
  const N = m.rings.length;
  const bodies: PartMesh[][] = Array.from({ length: J }, () => []);
  const stand: PartMesh[] = [];
  const crescents = m.moon?.crescents ?? [];
  const sats: PartMesh[][] = crescents.map(() => []);
  const labels: HwLabel[] = [];
  const pivotAlias = new Map<string, string>();
  const axleExtra = new Map<string, { pv: PivotHardware; child: string; pads: string | null }>();
  const satIdx = (id: string) => crescents.findIndex((c) => c.id === id);
  const design = m.design;
  m.rings.forEach((r, i) => {
    bodies[i].push({ key: `ring-${i}`, geometry: ringGeometry(r), kind: "printed", color: r.color, partId: `ring:${r.id}` });
  });
  for (const jt of m.joints) {
    const standColor = design.appearance.partColors.stand ?? "#5b5f66";
    const childColor = jt.child < N ? m.rings[jt.child].color : design.appearance.partColors.platform ?? "#d9d4c7";
    const childId = jt.child < N ? `ring:${m.rings[jt.child].id}` : "platform";
    jt.pivots.forEach((pv, q) => {
      // parent-side features live on a moon crescent when it physically holds them
      const si = pv.parentBody ? satIdx(pv.parentBody) : -1;
      const parentList = si >= 0 ? sats[si] : jt.parent >= 0 ? bodies[jt.parent] : stand;
      const parentColor = si >= 0 ? crescents[si].ring.color : jt.parent >= 0 ? m.rings[jt.parent].color : standColor;
      const parentId = si >= 0 ? crescents[si].id : jt.parent >= 0 ? `ring:${m.rings[jt.parent].id}` : "stand";
      const dirP: Vec3 = si >= 0 ? [pv.sign, 0, 0] : pv.dirParent;
      const P = (s: number) => scale(dirP, s);
      const C = (s: number) => scale(pv.dirChild, s);
      const k = `j${jt.index}-${q}`;
      if (pv.parentPadH > 0)
        parentList.push({ key: `${k}-ppad`, geometry: cylinderBetween(P(pv.parentPadFace), P(pv.parentInner + 0.6), pv.parentPadR), kind: "printed", color: parentColor, partId: parentId });
      if (pv.childPadH > 0)
        bodies[jt.child].push({ key: `${k}-cpad`, geometry: cylinderBetween(C(pv.childOuter - 0.6), C(pv.childPadFace), pv.childPadR), kind: "printed", color: childColor, partId: childId });
      if (pv.hub)
        parentList.push({ key: `${k}-hub`, geometry: cylinderBetween(P(pv.hub.from - 0.5), P(pv.hub.to), pv.hub.radius), kind: "printed", color: parentColor, partId: parentId });
      pv.bushings.forEach((b, bi) => {
        const list = b.owner === "child" ? bodies[jt.child] : parentList;
        const D = b.owner === "child" ? C : P;
        list.push({
          key: `${k}-bush${bi}`,
          geometry: cylinderBetween(D(b.from), D(b.to), m.hw.ODb / 2 + 0.01, m.hw.boreB / 2),
          kind: "bronze",
          color: BRONZE,
          partId: "hardware",
          explodeDir: b.owner === "child" ? pv.dirChild : dirP,
        });
      });
      if (pv.pin.length > 0) {
        const inChild = jt.config === "pin-in-child" || jt.config === "cantilever";
        const D = inChild ? C : P;
        (inChild ? bodies[jt.child] : parentList).push({
          key: `${k}-pin`,
          geometry: cylinderBetween(D(pv.pin.from), D(pv.pin.to), m.hw.d / 2 - 0.01),
          kind: "steel",
          color: STEEL,
          partId: "hardware",
          explodeDir: inChild ? pv.dirChild : dirP,
        });
      }
      if (pv.cap)
        parentList.push({ key: `${k}-cap`, geometry: cylinderBetween(P(pv.cap.from), P(pv.cap.to), pv.cap.diameter / 2 + 0.02), kind: "cap", color: parentColor, partId: parentId, explodeDir: dirP });
      if (pv.collar)
        bodies[jt.child].push({ key: `${k}-collar`, geometry: cylinderBetween(C(pv.collar.from), C(pv.collar.to), pv.collar.od / 2, m.hw.d / 2), kind: "brass", color: BRASS, partId: "hardware", explodeDir: pv.dirChild });
      if (pv.washer)
        parentList.push({ key: `${k}-washer`, geometry: cylinderBetween(P(pv.washer.from), P(pv.washer.to), m.hw.washerOD / 2, m.design.hardware.washer.id_ / 2), kind: "steel", color: STEEL, partId: "hardware", explodeDir: dirP });
      // callout
      const [pName, cName] = jt.label.split(" → ");
      const inChild = jt.config === "pin-in-child" || jt.config === "cantilever";
      const pinNote = si >= 0 ? `axle, glued in ${crescents[si].name}` : inChild ? `fixed in ${cName}` : jt.config === "glued-pin" ? `glued in ${pName}` : `slips through ${pName}`;
      const pads = pv.parentPadH > 0 || pv.childPadH > 0 ? `Thrust pads, ${f1(jt.faceGap)} mm face gap` : null;
      if (si >= 0) {
        // the axle pin also carries ring 0: listed on the crescent's axle callout
        pivotAlias.set(k, crescents[si].id);
        axleExtra.set(crescents[si].id, { pv, child: cName, pads });
        return;
      }
      labels.push({
        key: k,
        owner: si >= 0 ? { kind: "sat", i: si } : jt.parent >= 0 ? { kind: "body", b: jt.parent } : { kind: "stand" },
        anchor: P(outerStation(pv) + 0.5),
        dir: dirP,
        title: `${jt.label}${jt.pivots.length > 1 ? (pv.sign > 0 ? " · side +" : " · side −") : ""}`,
        sub: CONFIG_LABEL[jt.config],
        lines: pivotLines(m, pv, pName, cName, pinNote, pads),
      });
    });
  }
  // moon crescents (own frame: local X = anchor axis) and their stand-arm hardware
  crescents.forEach((c, ci) => {
    const list = sats[ci];
    const pv = c.pivot;
    const L = (x: number): Vec3 => [c.side * x, 0, 0];
    const W = (x: number) => scale(pv.dirParent, x);
    list.push({ key: `${c.id}-body`, geometry: ringGeometry(c.ring), kind: "printed", color: c.ring.color, partId: c.id });
    if (pv.childPadH > 0)
      list.push({ key: `${c.id}-opad`, geometry: cylinderBetween(L(pv.childOuter - 0.6), L(pv.childPadFace), pv.childPadR), kind: "printed", color: c.ring.color, partId: c.id });
    list.push({ key: `${c.id}-pin`, geometry: cylinderBetween(L(pv.pin.from), L(pv.pin.to), m.hw.d / 2 - 0.01), kind: "steel", color: STEEL, partId: "hardware", explodeDir: L(1) });
    if (pv.collar)
      list.push({ key: `${c.id}-collar`, geometry: cylinderBetween(L(pv.collar.from), L(pv.collar.to), pv.collar.od / 2, m.hw.d / 2), kind: "brass", color: BRASS, partId: "hardware", explodeDir: L(1) });
    if (pv.parentPadH > 0)
      stand.push({ key: `${c.id}-apad`, geometry: cylinderBetween(W(pv.parentPadFace), W(pv.parentInner + 0.6), pv.parentPadR), kind: "printed", color: design.appearance.partColors.stand ?? "#5b5f66", partId: "stand" });
    if (pv.hub)
      stand.push({ key: `${c.id}-hub`, geometry: cylinderBetween(W(pv.hub.from - 0.5), W(pv.hub.to), pv.hub.radius), kind: "printed", color: design.appearance.partColors.stand ?? "#5b5f66", partId: "stand" });
    pv.bushings.forEach((b, bi) =>
      stand.push({ key: `${c.id}-bush${bi}`, geometry: cylinderBetween(W(b.from), W(b.to), m.hw.ODb / 2 + 0.01, m.hw.boreB / 2), kind: "bronze", color: BRONZE, partId: "hardware", explodeDir: pv.dirParent }),
    );
    const extra = axleExtra.get(c.id);
    const lines = pivotLines(m, pv, "the stand arm", c.name, `glued in ${c.name}`, pv.parentPadH > 0 || pv.childPadH > 0 ? "Thrust pads: stand arm / crescent" : null);
    if (extra) {
      // ring 0 turns on the same pin: its bushing and pads
      const inner = pivotLines(m, { ...extra.pv, pin: { ...extra.pv.pin, length: 0 }, cap: null, collar: null, washer: null, hub: null }, c.name, extra.child, "", extra.pads ? `Thrust pads: ${c.name} / ${extra.child}` : null);
      lines.push(...inner);
    }
    labels.push({
      key: c.id,
      owner: { kind: "stand" },
      anchor: W(outerStation(pv) + 0.5),
      dir: pv.dirParent,
      title: extra ? `Axle: stand → ${c.name} → ${extra.child}` : `Stand → ${c.name}`,
      sub: "One pin on the anchor axis",
      lines,
    });
  });

  // platform
  const pl = m.platform;
  const pb = bodies[pl.body];
  const pc = design.appearance.partColors.platform ?? "#d9d4c7";
  const u = pl.up;
  if (pl.cupShell)
    pl.cupShell.pieces.forEach((pc0, i) =>
      pb.push({
        key: `shell${i}`,
        geometry: shellPieceGeometry(pc0, pl.ballCenter, pl.e1, pl.e2, u),
        kind: "printed",
        color: pc,
        partId: "platform",
        ...(pc0.part === "top" ? { explodeDir: u, asm: { tag: "top-cup" } } : {}),
      }),
    );
  else pb.push({ key: "seat", geometry: axialCylinder(u, pl.seat.z0, pl.seat.z1, pl.seat.outerR, pl.seat.innerR), kind: "printed", color: pc, partId: "platform" });
  pb.push({ key: "plate", geometry: axialCylinder(u, pl.plate.z0, pl.plate.z1, pl.plate.r), kind: "printed", color: pc, partId: "platform" });
  if (pl.topSeat) {
    const tp = pl.topSeat.plate;
    pb.push({ key: "top-plate", geometry: axialCylinder(u, tp.z0, tp.z1, tp.r), kind: "printed", color: pc, partId: "platform", explodeDir: u, asm: { tag: "top-cup" } });
  }
  if (pl.pocket) {
    pb.push({ key: "pocket", geometry: axialCylinder(u, pl.pocket.z0, pl.pocket.z1, pl.pocket.r + pl.pocket.wall, pl.pocket.r), kind: "printed", color: pc, partId: "platform" });
    const down = scale(u, -1);
    pb.push({ key: "pocket-cover", geometry: axialCylinder(u, pl.pocket.z0, pl.pocket.z0 + 1, pl.pocket.r + pl.pocket.wall), kind: "printed", color: pc, partId: "platform", explodeDir: down, asm: { tag: "ballast" } });
    if (pl.ballast.mass > 0.05)
      pb.push({ key: "ballast", geometry: axialCylinder(u, pl.pocket.z0 + 1, pl.pocket.fillTop - 0.3, pl.pocket.r - 0.3), kind: "ballast", color: "#3b3f45", partId: "platform", explodeDir: down, asm: { tag: "ballast" } });
  }
  [...pl.prongs, ...pl.spokes, ...pl.arms].forEach((s, i) =>
    pb.push({ key: `rod${i}`, geometry: cylinderBetween(s.from, s.to, s.r, 0, 16), kind: "printed", color: pc, partId: "platform", ...(s.top ? { explodeDir: u, asm: { tag: "top-cup" } } : {}) }),
  );
  if (design.platform.mount === "joint") {
    for (const pv of m.joints[m.rings.length].pivots)
      pb.push({ key: `pboss${pv.sign}`, geometry: cylinderBetween(scale(pv.dirChild, pv.childInner), scale(pv.dirChild, pv.childOuter), m.hw.bossR), kind: "printed", color: pc, partId: "platform" });
  }
  const ball = new THREE.SphereGeometry(pl.ballRadius, 48, 32);
  ball.translate(u[0] * pl.ballCenter, u[1] * pl.ballCenter, u[2] * pl.ballCenter);
  const ballPart: PartMesh = { key: "ball", geometry: ball, kind: "ball", color: design.appearance.partColors.ball ?? "#f4f1ea", partId: "ball" };
  // stand
  const sc = design.appearance.partColors.stand ?? "#5b5f66";
  m.stand.primitives.forEach((p, i) =>
    stand.push({ key: `stand${i}`, geometry: standPrimitiveGeometry(p, m.stand.armWidth), kind: "printed", color: sc, partId: "stand" }),
  );
  // tag every pivot piece with its pivot, for highlighting from the labels
  for (const p of [...bodies.flat(), ...sats.flat(), ...stand]) {
    const hm = HW_PIECE.exec(p.key);
    if (hm) p.asm = { pivot: p.key.slice(0, hm.index), kind: (hm[1].startsWith("bush") ? "bush" : hm[1]) as HwKind };
  }
  for (const p of [...bodies.flat(), ...sats.flat(), ...stand])
    if (PIVOT_PIECE.test(p.key)) {
      const k = p.key.replace(PIVOT_PIECE, "");
      p.pivot = pivotAlias.get(k) ?? k;
    }
  return { bodies, stand, sats, ballPart, ballBody: pl.body, labels };
}

/**
 * three.js compiles opaque and transparent materials differently ("opaque" is a shader define), so
 * flipping `transparent` on a live material (fading, x-ray, highlight) needs a recompile to show.
 */
function recompileOnTransparency(m: THREE.Material) {
  if (m.userData.wasTransparent !== m.transparent) {
    if (m.userData.wasTransparent !== undefined) m.needsUpdate = true;
    m.userData.wasTransparent = m.transparent;
  }
}

function materialProps(kind: Kind, color: string, xray: boolean, clip: THREE.Plane[], dim: boolean) {
  const base = { clippingPlanes: clip, side: clip.length ? THREE.DoubleSide : THREE.FrontSide } as const;
  switch (kind) {
    case "bronze":
      return { ...base, color, metalness: 0.75, roughness: 0.35 };
    case "steel":
      return { ...base, color, metalness: 0.9, roughness: 0.25 };
    case "brass":
      return { ...base, color, metalness: 0.8, roughness: 0.3 };
    case "ball":
      return { ...base, color, metalness: 0, roughness: 0.55, transparent: xray || dim, opacity: xray ? 0.25 : dim ? 0.4 : 1 };
    case "ballast":
      return { ...base, color, metalness: 0.6, roughness: 0.5 };
    default:
      return {
        ...base,
        color,
        metalness: 0.05,
        roughness: 0.6,
        transparent: xray || dim,
        opacity: xray ? 0.22 : dim ? 0.35 : 1,
        depthWrite: !(xray || dim),
      };
  }
}

export function Scene() {
  const model = useStore((s) => s.model);
  const view = useStore((s) => s.view);
  const mode = useStore((s) => s.mode);
  const selected = useStore((s) => s.selected);
  const select = useStore((s) => s.select);
  const step = useStore((s) => s.assembleStep);
  const theme = useStore((s) => s.theme);
  const parts = useMemo(() => buildParts(model), [model]);
  // ---- CAD detail: the exported parts (holes, pockets, ribs) replace the simplified printed parts
  const design = useStore((s) => s.design);
  const preview = usePreview();
  const cadGeoms = useMemo(() => {
    const map = new Map<string, THREE.BufferGeometry>();
    for (const pm of preview.meshes) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pm.positions, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(pm.normals, 3));
      g.setIndex(new THREE.BufferAttribute(pm.index, 1));
      g.computeBoundingSphere();
      map.set(pm.key, g);
    }
    return map;
  }, [preview.meshes]);
  useEffect(() => () => cadGeoms.forEach((g) => g.dispose()), [cadGeoms]);
  const detail = view.cadDetail && sameGeometry(preview.forDesign, design) && cadGeoms.size > 0;
  /** CAD part key for a viewer part id (ring:<id> -> ring:<index>; crescents, platform and stand keep theirs) */
  const cadKeyOf = (partId: string) => {
    if (partId.startsWith("ring:")) return `ring:${model.rings.findIndex((r) => `ring:${r.id}` === partId)}`;
    return partId;
  };
  const cadParts = (keys: string[], partId: string, color: string): PartMesh[] =>
    keys.flatMap((k) => {
      const geometry = cadGeoms.get(k);
      if (!geometry) return [];
      const up = model.platform.up;
      const extra: Partial<PartMesh> =
        k === "platform-top" ? { explodeDir: up, asm: { tag: "top-cup" } } : k === "ballast-cover" ? { explodeDir: scale(up, -1), asm: { tag: "ballast" } } : {};
      return [{ key: `cad-${k}`, geometry, kind: "printed" as const, color, partId, ...extra }];
    });
  const collisionBodies = useMemo(() => (view.animateSweep ? buildCollisionBodies(model, 1.6) : null), [model, view.animateSweep]);
  const steps = useMemo(() => (mode === "assemble" ? assemblySequence(model) : null), [model, mode]);
  const cur = steps ? Math.min(step, steps.length - 1) : 0;
  const st = steps ? steps[cur] : null;
  // which step puts each piece in: hardware by pivot + kind, printed extras by tag
  const installStep = useMemo(() => {
    const map = new Map<string, number>();
    steps?.forEach((x, i) => {
      for (const ins of x.install) for (const k of ins.kinds) if (!map.has(`${ins.pivot}|${k}`)) map.set(`${ins.pivot}|${k}`, i);
      for (const t of x.installTags) if (!map.has(`#${t}`)) map.set(`#${t}`, i);
    });
    return map;
  }, [steps]);
  /** hidden (a later step), installing (this step) or in place */
  const asmState = (p: PartMesh): "hidden" | "installing" | "placed" => {
    if (!st || !p.asm) return "placed";
    const i = installStep.get("tag" in p.asm ? `#${p.asm.tag}` : `${p.asm.pivot}|${p.asm.kind}`);
    if (i === undefined || i < cur) return "placed";
    return i === cur ? "installing" : "hidden";
  };
  const installing = useRef<Set<string>>(new Set());

  useEffect(
    () => () => {
      parts.bodies.flat().forEach((p) => p.geometry.dispose());
      parts.sats.flat().forEach((p) => p.geometry.dispose());
      parts.stand.forEach((p) => p.geometry.dispose());
      parts.ballPart.geometry.dispose();
    },
    [parts],
  );

  const H = model.centerHeight;
  const J = model.joints.length;
  const angles = useMemo(() => poseAngles(model, view), [model, view]);
  const satAngles = useMemo(() => satPoseAngles(model, view), [model, view]);
  const chain = useMemo(() => chainOf(model.joints), [model]);

  // clipping plane for the section view
  const clip = useMemo(() => {
    if (!view.section.enabled) return [] as THREE.Plane[];
    const n = view.section.axis === "x" ? [1, 0, 0] : view.section.axis === "y" ? [0, 1, 0] : [0, 0, 1];
    const s = view.section.flip ? -1 : 1;
    const normal = new THREE.Vector3(-n[0] * s, -n[1] * s, -n[2] * s);
    const off = view.section.offset + (view.section.axis === "z" ? H : 0);
    return [new THREE.Plane(normal, off * s)];
  }, [view.section, H]);

  // body groups updated imperatively (animation, explode, sweep)
  const groupRefs = useRef<(THREE.Group | null)[]>([]);
  const satRefs = useRef<(THREE.Group | null)[]>([]);
  const standRef = useRef<THREE.Group | null>(null);
  const hwRefs = useRef<Map<string, { mesh: THREE.Object3D; dir: Vec3; base: THREE.Vector3 }>>(new Map());
  const matRefs = useRef<Map<string, { partId: string; mat: THREE.MeshStandardMaterial }>>(new Map());
  const anim = useRef({ t: 0, explode: 0, lift: 0, step: -1, lastHits: "", install: 0 });
  const hitIds = useRef<Set<string>>(new Set());
  /** red for parts colliding in the running animation, blue for the selected one */
  const paint = () => {
    for (const { partId, mat } of matRefs.current.values()) mat.emissive.set(hitIds.current.has(partId) ? "#ff1a1a" : partId === selected ? "#24476e" : "#000000");
  };

  useFrame((_, dt) => {
    const a = anim.current;
    let ang = angles;
    let sat = satAngles;
    if (view.animateSweep && J > 0) {
      a.t += dt;
      const per = 2.4;
      // the joints one after another, then the moon crescents
      const movable = [
        ...model.joints.map((j, i) => ({ type: j.type, limits: j.limits, frame: j.config === "frame", joint: i, sat: -1 })),
        ...(model.moon?.crescents ?? []).map((c, i) => ({ type: c.type, limits: c.limits, frame: false, joint: -1, sat: i })),
      ].filter((x) => x.type !== "fixed" && !x.frame);
      if (movable.length) {
        const k = Math.floor(a.t / per) % movable.length;
        const f = (a.t % per) / per;
        const mv = movable[k];
        const lo = mv.limits ? mv.limits.min : -180;
        const hi = mv.limits ? mv.limits.max : 180;
        const at = lo + (hi - lo) * f;
        if (mv.sat >= 0) (sat = [...satAngles])[mv.sat] = at;
        else (ang = [...angles])[mv.joint] = at;
      }
    }
    const X = bodyTransforms(chain, ang.map((x) => x * DEG));
    const exTarget = mode === "assemble" ? (st?.explode ?? 0) : view.exploded;
    a.explode += (exTarget - a.explode) * Math.min(1, dt * 6);
    // the body being inserted at this assembly step starts lifted and lowers into place
    if (a.step !== step) {
      a.step = step;
      a.install = 0;
      a.lift = st?.moving != null ? 1 : 0;
    }
    a.lift = Math.max(0, a.lift - dt * 0.5);
    const spacing = Math.max(...model.rings.map((r) => r.w)) + 18;
    for (let b = 0; b < J; b++) {
      const g = groupRefs.current[b];
      if (!g) continue;
      g.quaternion.copy(mat3ToQuat(X[b].R));
      let z = H + a.explode * (b + 1) * spacing;
      if (st?.moving === b) z += (a.lift * a.lift * (3 - 2 * a.lift)) * spacing * 2.5;
      g.position.set(0, 0, z);
    }
    if (standRef.current) standRef.current.position.set(0, 0, H - a.explode * 30);
    // moon crescents turn about the anchor axis on their own
    (model.moon?.crescents ?? []).forEach((c, ci) => {
      const g = satRefs.current[ci];
      if (!g) return;
      g.quaternion.copy(mat3ToQuat(mulMM(model.anchorFrame, rotX((sat[ci] ?? 0) * DEG))));
      const A = model.anchorFrame;
      const d = a.explode * c.side * 25; // exploded: slide out along the axis
      g.position.set(A[0] * d, A[3] * d, H + A[6] * d);
    });
    a.install += dt;
    const cycle = a.install % 3.2;
    const k = Math.min(1, cycle / 1.3);
    const slide = 26 * (1 - (1 - Math.pow(1 - k, 3))); // ease out, then hold in place
    // the guide spreads the parts but keeps hardware seated in the part it belongs to (only this
    // step's hardware moves, sliding in); elsewhere the explode slider also pulls hardware out
    const hwExplode = mode === "assemble" ? 0 : a.explode * 14;
    for (const [key, { mesh, dir, base }] of hwRefs.current) {
      const d = hwExplode + (installing.current.has(key) ? slide : 0);
      mesh.position.set(base.x + dir[0] * d, base.y + dir[1] * d, base.z + dir[2] * d);
    }
    // live collision monitor while sweeping
    if (view.animateSweep && collisionBodies) {
      const hits = collisionsAtPose(collisionBodies, model, ang.map((x) => x * DEG), 5, sat.map((x) => x * DEG));
      const key = [...hits].sort().join("|");
      if (key !== a.lastHits) {
        a.lastHits = key;
        hitIds.current = hits;
        paint();
      }
    }
  });

  // selection highlight
  useEffect(() => {
    // the animation leaves no collision glow behind when it stops
    if (!view.animateSweep) {
      hitIds.current = new Set();
      anim.current.lastHits = "";
    }
    paint();
  }, [selected, parts, detail, view.animateSweep]);

  const registerMat = (key: string, partId: string) => (mat: THREE.MeshStandardMaterial | null) => {
    if (mat) matRefs.current.set(key, { partId, mat });
    else matRefs.current.delete(key);
  };

  // drag a ring or moon crescent with Shift held to turn it
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const drag = useRef<{ joint: number; sat: number; x: number; from: number; limits: { min: number; max: number } | null; angles: number[]; satAngles: number[] } | null>(null);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const turned = d.from + (e.clientX - d.x) * 0.6;
      const at = d.limits ? Math.min(d.limits.max, Math.max(d.limits.min, turned)) : ((((turned + 180) % 360) + 360) % 360) - 180;
      // everything else keeps the angle it is shown at
      const angles = [...d.angles];
      const satAngles = [...d.satAngles];
      if (d.sat >= 0) satAngles[d.sat] = at;
      else angles[d.joint] = at;
      useStore.getState().setView(() => ({ poseMode: "custom", angles, satAngles }));
    };
    const up = () => {
      if (drag.current && controls) controls.enabled = true;
      drag.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [controls]);

  const onDown = (body: number) => (e: ThreeEvent<PointerEvent>) => {
    // bodies: a chain index, -1 the stand, -2 and below the moon crescents
    if (!e.shiftKey || body === -1) return;
    const sat = body <= -2 ? -2 - body : -1;
    const jt = sat >= 0 ? model.moon?.crescents[sat] : model.joints[body];
    if (!jt || jt.type === "fixed" || ("config" in jt && jt.config === "frame")) return;
    e.stopPropagation();
    if (controls) controls.enabled = false;
    drag.current = { joint: body, sat, x: e.nativeEvent.clientX, from: (sat >= 0 ? satAngles[sat] : angles[body]) ?? 0, limits: jt.limits, angles: [...angles], satAngles: [...satAngles] };
  };
  const onClick = (partId: string) => (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (partId !== "hardware") select(partId);
  };

  // ---- section caps: each closed part counts its back (+1) and front (-1) faces in the stencil
  // buffer behind the cut; a cap face on the cut plane then fills wherever the count is non-zero
  const capping = clip.length > 0 && !view.xray;
  const stencilMats = useMemo(() => {
    if (!clip.length) return null;
    const mk = (side: THREE.Side, op: THREE.StencilOp) =>
      new THREE.MeshBasicMaterial({
        side,
        colorWrite: false,
        depthWrite: false,
        depthTest: false,
        clippingPlanes: clip,
        stencilWrite: true,
        stencilFunc: THREE.AlwaysStencilFunc,
        stencilFail: op,
        stencilZFail: op,
        stencilZPass: op,
      });
    return { back: mk(THREE.BackSide, THREE.IncrementWrapStencilOp), front: mk(THREE.FrontSide, THREE.DecrementWrapStencilOp) };
  }, [clip]);
  const capMats = useMemo(() => new Map<string, THREE.MeshStandardMaterial>(), [clip]);
  // CAD-style hatch on the cut faces: diagonal stripes, about 3 mm apart on the part
  const hatch = useMemo(() => {
    const cv = document.createElement("canvas");
    cv.width = cv.height = 64;
    const g = cv.getContext("2d")!;
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, 64, 64);
    g.strokeStyle = "#9a9a9a";
    g.lineWidth = 7;
    for (const o of [-64, 0, 64]) {
      g.beginPath();
      g.moveTo(o, 64);
      g.lineTo(o + 64, 0);
      g.stroke();
    }
    const t = new THREE.CanvasTexture(cv);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, []);
  useEffect(() => () => hatch.dispose(), [hatch]);
  const OD_ = model.outerDiameter;
  useEffect(() => {
    hatch.repeat.set((OD_ * 4) / 3, (OD_ * 4) / 3);
  }, [hatch, OD_]);
  useEffect(
    () => () => {
      stencilMats?.back.dispose();
      stencilMats?.front.dispose();
      capMats.forEach((mm) => mm.dispose());
    },
    [stencilMats, capMats],
  );
  const capMat = (color: string) => {
    let mm = capMats.get(color);
    if (!mm) {
      mm = new THREE.MeshStandardMaterial({
        color: new THREE.Color(color).multiplyScalar(0.9),
        map: hatch,
        metalness: 0,
        roughness: 0.85,
        side: THREE.DoubleSide,
        stencilWrite: true,
        stencilRef: 0,
        stencilFunc: THREE.NotEqualStencilFunc,
        stencilFail: THREE.ReplaceStencilOp,
        stencilZFail: THREE.ReplaceStencilOp,
        stencilZPass: THREE.ReplaceStencilOp,
      });
      capMats.set(color, mm);
    }
    return mm;
  };
  const capGeom = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const capPose = useMemo(() => {
    if (!clip.length) return null;
    const pl = clip[0];
    const c = new THREE.Vector3(0, 0, H);
    pl.projectPoint(c, c);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), pl.normal);
    return { position: c, quaternion: q };
  }, [clip, H]);
  const caps: { color: string; ro: number }[] = [];
  const noRay = () => null;

  // ---- hardware highlight from the labels (or hovering a piece)
  const [hot, setHot] = useState<string | null>(null);

  const visibleBodies = st ? new Set(st.visible) : null;
  const showStand = view.showStand && (!st || st.showStand);
  const showBall = !st || st.showBall;

  const renderPart = (p: PartMesh, body: number) => {
    if (view.hardwareOnly && (p.kind === "printed" || p.kind === "cap")) return null;
    if (detail && p.kind === "printed" && !p.key.startsWith("cad-") && cadGeoms.has(cadKeyOf(p.partId))) return null;
    const stage = asmState(p);
    if (stage === "hidden") return null;
    if (stage === "installing") installing.current.add(p.key);
    else installing.current.delete(p.key);
    // assembly guide: parts not worked on at this step are faded
    const focused = !st || (body >= 0 ? st.focus.includes(body) : body === -1 ? st.focusStand : st.focusSats);
    const dim = !!st && !focused && stage !== "installing" && (p.kind === "printed" || p.kind === "ball");
    const props = materialProps(p.kind, p.color, view.xray && p.kind !== "steel" && p.kind !== "bronze" && p.kind !== "brass", clip, dim);
    const metal = p.kind === "steel" || p.kind === "bronze" || p.kind === "brass";
    // a highlighted pivot's hardware glows and shows through the printed parts around it
    const lit = (!!p.pivot && p.pivot === hot && metal) || (stage === "installing" && metal);
    const capped = capping && stencilMats && !dim;
    let ro = 0;
    if (capped) {
      ro = 1 + 2 * caps.length;
      caps.push({ color: p.color, ro });
    }
    return (
      <group
        key={p.key}
        ref={(g) => {
          if (g && p.explodeDir) hwRefs.current.set(p.key, { mesh: g, dir: p.explodeDir, base: new THREE.Vector3(0, 0, 0) });
          else hwRefs.current.delete(p.key);
        }}
      >
        <mesh
          geometry={p.geometry}
          renderOrder={lit ? 9500 : 0}
          onClick={onClick(p.partId)}
          onPointerDown={onDown(body)}
          onPointerOver={p.pivot && metal ? (e) => (e.stopPropagation(), setHot(p.pivot!)) : undefined}
          onPointerOut={p.pivot && metal ? () => setHot(null) : undefined}
        >
          <meshStandardMaterial
            ref={p.kind === "printed" || p.kind === "cap" ? registerMat(p.key, p.partId) : undefined}
            onUpdate={recompileOnTransparency}
            {...props}
            {...(metal
              ? { emissive: lit ? "#ff8a1f" : "#000000", emissiveIntensity: lit ? 0.9 : 1, depthTest: !lit, transparent: lit, opacity: lit ? 0.92 : 1 }
              : {})}
          />
        </mesh>
        {capped && <mesh geometry={p.geometry} material={stencilMats!.back} renderOrder={ro} raycast={noRay} />}
        {capped && <mesh geometry={p.geometry} material={stencilMats!.front} renderOrder={ro} raycast={noRay} />}
      </group>
    );
  };
  const renderLabels = (owner: HwLabel["owner"]["kind"], idx: number) =>
    view.showLabels &&
    parts.labels
      .filter((l) => l.owner.kind === owner && (owner === "stand" || (l.owner.kind === "body" ? l.owner.b : (l.owner as { i: number }).i) === idx))
      .filter((l) => !st || st.labels.includes(l.key))
      .map((l) => <HwCallout key={`lbl-${l.key}`} l={l} hot={hot === l.key} expanded={!!st} setHot={setHot} />);

  const OD = model.outerDiameter;
  const Xpose = useMemo(() => bodyTransforms(chain, angles.map((x) => x * DEG)), [chain, angles]);
  const gridColor = theme === "dark" ? "#3a4048" : "#c4c9d0";

  return (
    <>
      <ambientLight intensity={0.55} />
      <hemisphereLight args={[theme === "dark" ? "#dfe8ff" : "#ffffff", "#30343a", 0.6]} />
      <directionalLight position={[OD * 1.5, -OD * 2, OD * 3]} intensity={1.6} />
      <directionalLight position={[-OD * 2, OD * 1.5, OD]} intensity={0.6} />
      <Grid
        rotation={[Math.PI / 2, 0, 0]}
        position={[0, 0, -0.01]}
        cellSize={10}
        sectionSize={50}
        infiniteGrid
        fadeDistance={OD * 8}
        cellColor={gridColor}
        sectionColor={theme === "dark" ? "#565e69" : "#9aa2ad"}
        cellThickness={0.6}
        sectionThickness={1}
      />
      {showStand && (
        <group ref={standRef} position={[0, 0, H]}>
          {parts.stand.map((p) => renderPart(p, -1))}
          {detail && cadParts(["stand"], "stand", design.appearance.partColors.stand ?? "#5b5f66").map((p) => renderPart(p, -1))}
          {renderLabels("stand", 0)}
        </group>
      )}
      {showStand &&
        (!st || st.showSats) &&
        parts.sats.map((list, ci) => (
          <group key={`sat${ci}`} ref={(g) => (satRefs.current[ci] = g)} position={[0, 0, H]}>
            {list.map((p) => renderPart(p, -2 - ci))}
            {detail && model.moon && cadParts([model.moon.crescents[ci].id], model.moon.crescents[ci].id, model.moon.crescents[ci].ring.color).map((p) => renderPart(p, -2 - ci))}
            {renderLabels("sat", ci)}
          </group>
        ))}
      {parts.bodies.map((list, b) =>
        visibleBodies && !visibleBodies.has(b) ? null : (
          <group key={b} ref={(g) => (groupRefs.current[b] = g)} position={[0, 0, H]}>
            {list.map((p) => renderPart(p, b))}
            {detail && b < model.rings.length && cadParts([`ring:${b}`], `ring:${model.rings[b].id}`, model.rings[b].color).map((p) => renderPart(p, b))}
            {detail && b === model.platform.body && cadParts(["platform", "platform-top", "ballast-cover"], "platform", design.appearance.partColors.platform ?? "#d9d4c7").map((p) => renderPart(p, b))}
            {b === parts.ballBody && showBall && !view.hardwareOnly && renderPart(parts.ballPart, b)}
            {renderLabels("body", b)}
          </group>
        ),
      )}
      {view.showEnvelopes &&
        model.rings.map((r, i) => (
          <mesh key={`env${i}`} position={[0, 0, H]}>
            <sphereGeometry args={[r.envelope, 48, 24]} />
            <meshBasicMaterial color={r.color} transparent opacity={0.07} depthWrite={false} wireframe={false} />
          </mesh>
        ))}
      {view.showEnvelopes && (
        <mesh position={[0, 0, H]}>
          <sphereGeometry args={[model.platform.envelope, 32, 16]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0.06} depthWrite={false} />
        </mesh>
      )}
      {view.showAxes &&
        model.joints.map((jt) => {
          if (jt.config === "frame") return null;
          const Rp = jt.parent >= 0 ? Xpose[jt.parent].R : null;
          const a = Rp ? mulMV(Rp, jt.axisParent) : jt.axisParent;
          const L = (jt.pivots[0]?.parentOuter ?? 20) + 10;
          return (
            <Line
              key={`ax${jt.index}`}
              points={[
                [-a[0] * L, -a[1] * L, H - a[2] * L],
                [a[0] * L, a[1] * L, H + a[2] * L],
              ]}
              color={jt.index === 0 ? "#e0a030" : "#5aa9e6"}
              lineWidth={1}
              dashed
              dashSize={3}
              gapSize={2}
              transparent
              opacity={0.7}
            />
          );
        })}
      {view.showCG &&
        model.subassemblies.map((s) => {
          // CG of the subassembly at the displayed pose
          const bodies = model.bodyMass.slice(s.joint);
          let m = 0;
          const c = [0, 0, 0];
          bodies.forEach((bm, i) => {
            const p = mulMV(Xpose[s.joint + i].R, bm.c);
            m += bm.m;
            c[0] += p[0] * bm.m;
            c[1] += p[1] * bm.m;
            c[2] += p[2] * bm.m;
          });
          return (
            <mesh key={`cg${s.joint}`} position={[c[0] / m, c[1] / m, H + c[2] / m]}>
              <sphereGeometry args={[1.6, 16, 12]} />
              <meshBasicMaterial color={s.status === "top-heavy" ? "#ff4d4d" : "#38d39f"} depthTest={false} />
            </mesh>
          );
        })}
      {/* cut faces: one cap per part, drawn right after that part's stencil count (after every part above) */}
      {capping &&
        capPose &&
        caps.map((c) => (
          <mesh
            key={`cap${c.ro}`}
            geometry={capGeom}
            material={capMat(c.color)}
            renderOrder={c.ro + 1}
            position={capPose.position}
            quaternion={capPose.quaternion}
            scale={[OD * 4, OD * 4, 1]}
            raycast={noRay}
          />
        ))}
      {view.section.enabled && !capping && <SectionPlaneVisual axis={view.section.axis} offset={view.section.offset} H={H} size={OD * 1.6} />}
      <CameraRig model={model} />
    </>
  );
}

/** Leader line out along the pivot axis and a card listing the hardware; the card sits on the side the line points to on screen. */
function HwCallout({ l, hot, expanded, setHot }: { l: HwLabel; hot: boolean; expanded?: boolean; setHot: (k: string | null) => void }) {
  const end = add(l.anchor, scale(l.dir, 14));
  const ref = useRef<THREE.Group>(null);
  const card = useRef<HTMLDivElement>(null);
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const side = useRef(0);
  const moved = useRef("");
  useFrame(() => {
    const g = ref.current;
    if (!g || !card.current) return;
    const a = new THREE.Vector3(...l.anchor).applyMatrix4(g.matrixWorld).project(camera);
    const b = new THREE.Vector3(...end).applyMatrix4(g.matrixWorld).project(camera);
    // which way the leader points on screen, in pixels. When it points nearly at the camera this is
    // close to zero and its sign flips every frame as the view drifts, so only switch sides once the
    // leader clearly points the other way (hysteresis)
    const dx = ((b.x - a.x) * size.width) / 2;
    const s = side.current === 0 ? (dx >= 0 ? 1 : -1) : dx * side.current < -12 ? -side.current : side.current;
    side.current = s;
    // while the leader's end is in view, slide the card back in if it would run off an edge
    const wCard = card.current.offsetWidth;
    const x = ((b.x + 1) * size.width) / 2;
    const left = s > 0 ? 6 : -6 - wCard;
    const inView = x >= 0 && x <= size.width;
    const shifted = inView ? Math.max(4 - x, Math.min(left, size.width - 4 - wCard - x)) : left;
    const t = `translate(${Math.round(shifted)}px, -50%)`;
    if (t !== moved.current) card.current.style.transform = moved.current = t;
  });
  return (
    <group ref={ref}>
      <Line points={[l.anchor, end]} color={hot ? "#ff9f43" : "#8fb3d9"} lineWidth={hot ? 2 : 1.2} transparent opacity={0.9} depthTest={false} renderOrder={9000} />
      <Html position={end} zIndexRange={[hot ? 25 : 20, 1]} style={{ pointerEvents: "none" }}>
        <div
          ref={card}
          className={`hw-label ${hot ? "hot" : ""}`}
          onMouseEnter={() => setHot(l.key)}
          onMouseLeave={() => setHot(null)}
        >
          <div className="hl-title">{l.title}</div>
          {hot || expanded ? (
            <>
              <div className="hl-sub">{l.sub}</div>
              {l.lines.map((ln, i) => (
                <div key={i} className="hl-line">
                  <i style={{ background: ln.color }} />
                  {ln.text}
                </div>
              ))}
            </>
          ) : (
            <div className="hl-short">
              {l.lines.map((ln, i) => (
                <span key={i}>
                  <i style={{ background: ln.color }} />
                  {ln.short}
                </span>
              ))}
            </div>
          )}
        </div>
      </Html>
    </group>
  );
}

function SectionPlaneVisual({ axis, offset, H, size }: { axis: "x" | "y" | "z"; offset: number; H: number; size: number }) {
  const rot: [number, number, number] = axis === "x" ? [0, Math.PI / 2, 0] : axis === "y" ? [Math.PI / 2, 0, 0] : [0, 0, 0];
  const pos: [number, number, number] = axis === "x" ? [offset, 0, H] : axis === "y" ? [0, offset, H] : [0, 0, H + offset];
  return (
    <mesh position={pos} rotation={rot}>
      <planeGeometry args={[size, size]} />
      <meshBasicMaterial color="#4da3ff" transparent opacity={0.06} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
}

function CameraRig({ model }: { model: ResolvedModel }) {
  const ortho = useStore((s) => s.view.ortho);
  const focus = useStore((s) => s.focus);
  const cmd = useViewerCmd((s) => s.cmd);
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const camera = useThree((s) => s.camera);
  const H = model.centerHeight;
  const D = Math.max(120, model.outerDiameter * 2.6);
  const tween = useRef<{ from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; t: number } | null>(null);

  const goTo = (dir: THREE.Vector3, target: THREE.Vector3, dist = D) => {
    if (!controls) return;
    tween.current = {
      from: camera.position.clone(),
      to: target.clone().add(dir.clone().normalize().multiplyScalar(dist)),
      tFrom: controls.target.clone(),
      tTo: target.clone(),
      t: 0,
    };
  };
  useEffect(() => {
    if (!cmd) return;
    const target = new THREE.Vector3(0, 0, H);
    const dirs: Record<string, THREE.Vector3> = {
      iso: new THREE.Vector3(0.62, -0.85, 0.5),
      front: new THREE.Vector3(0, -1, 0.0001),
      top: new THREE.Vector3(0.0001, -0.0001, 1),
      right: new THREE.Vector3(1, 0, 0.0001),
    };
    goTo(dirs[cmd.view] ?? dirs.iso, target);
  }, [cmd]);
  useEffect(() => {
    if (!focus || !controls) return;
    const p = new THREE.Vector3(focus.point[0], focus.point[1], focus.point[2] + H);
    const dir = camera.position.clone().sub(controls.target).normalize();
    goTo(dir, p, D * 0.45);
  }, [focus]);
  // reframe when the design size changes a lot
  const lastD = useRef(D);
  useEffect(() => {
    if (Math.abs(D - lastD.current) / lastD.current > 0.25) {
      lastD.current = D;
      goTo(new THREE.Vector3(0.62, -0.85, 0.5), new THREE.Vector3(0, 0, H));
    }
  }, [D, H]);

  useFrame((_, dt) => {
    const tw = tween.current;
    if (!tw || !controls) return;
    tw.t = Math.min(1, tw.t + dt * 2.5);
    const e = 1 - Math.pow(1 - tw.t, 3);
    camera.position.lerpVectors(tw.from, tw.to, e);
    controls.target.lerpVectors(tw.tFrom, tw.tTo, e);
    controls.update();
    if (tw.t >= 1) tween.current = null;
  });

  const start: [number, number, number] = [D * 0.42, -D * 0.58, H + D * 0.34];
  return (
    <>
      <PerspectiveCamera makeDefault={!ortho} position={start} fov={32} near={1} far={D * 20} up={[0, 0, 1]} />
      <OrthographicCamera makeDefault={ortho} position={start} zoom={600 / D} near={-D * 20} far={D * 20} up={[0, 0, 1]} />
      <OrbitControls makeDefault target={[0, 0, H]} enableDamping dampingFactor={0.12} />
    </>
  );
}
