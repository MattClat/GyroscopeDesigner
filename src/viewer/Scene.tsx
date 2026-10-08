import { Grid, Line, OrbitControls, OrthographicCamera, PerspectiveCamera } from "@react-three/drei";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import { assemblySequence } from "../engine/assembly";
import { bodyTransforms, chainOf } from "../engine/kinematics";
import { buildCollisionBodies, collisionsAtPose } from "../engine/sweep";
import type { ResolvedModel } from "../engine/types";
import type { Vec3 } from "../engine/vec";
import { DEG, mulMM, mulMV, rotX, scale } from "../engine/vec";
import { useStore, type ViewState } from "../store/designStore";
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
}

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
        ...(pc0.part === "top" ? { explodeDir: u } : {}),
      }),
    );
  else pb.push({ key: "seat", geometry: axialCylinder(u, pl.seat.z0, pl.seat.z1, pl.seat.outerR, pl.seat.innerR), kind: "printed", color: pc, partId: "platform" });
  pb.push({ key: "plate", geometry: axialCylinder(u, pl.plate.z0, pl.plate.z1, pl.plate.r), kind: "printed", color: pc, partId: "platform" });
  if (pl.topSeat) {
    const tp = pl.topSeat.plate;
    pb.push({ key: "top-plate", geometry: axialCylinder(u, tp.z0, tp.z1, tp.r), kind: "printed", color: pc, partId: "platform", explodeDir: u });
  }
  if (pl.pocket) {
    pb.push({ key: "pocket", geometry: axialCylinder(u, pl.pocket.z0, pl.pocket.z1, pl.pocket.r + pl.pocket.wall, pl.pocket.r), kind: "printed", color: pc, partId: "platform" });
    pb.push({ key: "pocket-cover", geometry: axialCylinder(u, pl.pocket.z0, pl.pocket.z0 + 1, pl.pocket.r + pl.pocket.wall), kind: "printed", color: pc, partId: "platform" });
    if (pl.ballast.mass > 0.05) pb.push({ key: "ballast", geometry: axialCylinder(u, pl.pocket.z0 + 1, pl.pocket.z1 - 0.3, pl.pocket.r - 0.3), kind: "ballast", color: "#3b3f45", partId: "platform" });
  }
  [...pl.prongs, ...pl.spokes, ...pl.arms].forEach((s, i) =>
    pb.push({ key: `rod${i}`, geometry: cylinderBetween(s.from, s.to, s.r, 0, 16), kind: "printed", color: pc, partId: "platform", ...(s.top ? { explodeDir: u } : {}) }),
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
  return { bodies, stand, sats, ballPart, ballBody: pl.body };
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
  const collisionBodies = useMemo(() => (view.animateSweep ? buildCollisionBodies(model, 1.6) : null), [model, view.animateSweep]);
  const steps = useMemo(() => (mode === "assemble" ? assemblySequence(model) : null), [model, mode]);
  const st = steps ? steps[Math.min(step, steps.length - 1)] : null;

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
  const hwRefs = useRef<Map<string, { mesh: THREE.Mesh; dir: Vec3; base: THREE.Vector3 }>>(new Map());
  const matRefs = useRef<Map<string, THREE.MeshStandardMaterial[]>>(new Map());
  const anim = useRef({ t: 0, explode: 0, lift: 0, step: -1, lastHits: "" });
  const hitIds = useRef<Set<string>>(new Set());

  useFrame((_, dt) => {
    const a = anim.current;
    let ang = angles;
    if (view.animateSweep && J > 0) {
      a.t += dt;
      const per = 2.4;
      const movable = model.joints.map((j, i) => (j.type === "fixed" || j.config === "frame" ? -1 : i)).filter((i) => i >= 0);
      if (movable.length) {
        const k = Math.floor(a.t / per) % movable.length;
        const f = (a.t % per) / per;
        ang = [...angles];
        const jt = model.joints[movable[k]];
        const lo = jt.limits ? jt.limits.min : -180;
        const hi = jt.limits ? jt.limits.max : 180;
        ang[movable[k]] = lo + (hi - lo) * f;
      }
    }
    const X = bodyTransforms(chain, ang.map((x) => x * DEG));
    const exTarget = mode === "assemble" ? (st && st.title.startsWith("Prepare") ? 1 : 0) : view.exploded;
    a.explode += (exTarget - a.explode) * Math.min(1, dt * 6);
    // the body being inserted at this assembly step starts lifted and lowers into place
    if (a.step !== step) {
      a.step = step;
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
      g.quaternion.copy(mat3ToQuat(mulMM(model.anchorFrame, rotX((satAngles[ci] ?? 0) * DEG))));
      const A = model.anchorFrame;
      const d = a.explode * c.side * 25; // exploded: slide out along the axis
      g.position.set(A[0] * d, A[3] * d, H + A[6] * d);
    });
    for (const { mesh, dir, base } of hwRefs.current.values()) {
      const d = a.explode * 14;
      mesh.position.set(base.x + dir[0] * d, base.y + dir[1] * d, base.z + dir[2] * d);
    }
    // live collision monitor while sweeping
    if (view.animateSweep && collisionBodies) {
      const hits = collisionsAtPose(collisionBodies, model, ang.map((x) => x * DEG), 5, satAngles.map((x) => x * DEG));
      const key = [...hits].sort().join("|");
      if (key !== a.lastHits) {
        a.lastHits = key;
        hitIds.current = hits;
        for (const [id, mats] of matRefs.current) {
          const hit = hits.has(id) || (id.startsWith("ring:") && [...hits].some((h) => h === id));
          for (const mm of mats) mm.emissive.set(hit ? "#ff1a1a" : id === selected ? "#2a4f7a" : "#000000");
        }
      }
    }
  });

  // selection highlight
  useEffect(() => {
    for (const [id, mats] of matRefs.current) for (const mm of mats) mm.emissive.set(id === selected ? "#24476e" : "#000000");
  }, [selected, parts]);

  const registerMat = (id: string) => (mm: THREE.MeshStandardMaterial | null) => {
    if (!mm) return;
    const list = matRefs.current.get(id) ?? [];
    if (!list.includes(mm)) list.push(mm);
    matRefs.current.set(id, list);
  };
  useEffect(() => {
    matRefs.current.clear();
    hwRefs.current.clear();
  }, [parts]);

  // drag a ring with Shift held to turn its joint
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const drag = useRef<{ body: number; x: number; start: number[] } | null>(null);
  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const next = [...d.start];
      next[d.body] = ((((d.start[d.body] + (e.clientX - d.x) * 0.6 + 180) % 360) + 360) % 360) - 180;
      useStore.getState().setView(() => ({ poseMode: "custom", angles: next }));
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
    if (!e.shiftKey || body < 0) return;
    const jt = model.joints[body];
    if (!jt || jt.type === "fixed" || jt.config === "frame") return;
    e.stopPropagation();
    if (controls) controls.enabled = false;
    drag.current = { body, x: e.nativeEvent.clientX, start: [...angles] };
  };
  const onClick = (partId: string) => (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    if (partId !== "hardware") select(partId);
  };

  const visibleBodies = st ? new Set(st.visible) : null;
  const showStand = view.showStand && (!st || st.showStand);
  const showBall = !st || st.showBall;

  const renderPart = (p: PartMesh, body: number) => {
    if (view.hardwareOnly && (p.kind === "printed" || p.kind === "cap")) return null;
    const dim = !!(st && st.moving !== null && st.moving !== body && body >= 0 && p.kind === "printed");
    const props = materialProps(p.kind, p.color, view.xray && p.kind !== "steel" && p.kind !== "bronze" && p.kind !== "brass", clip, dim);
    return (
      <mesh
        key={p.key}
        geometry={p.geometry}
        onClick={onClick(p.partId)}
        onPointerDown={onDown(body)}
        ref={(mesh) => {
          if (mesh && p.explodeDir) hwRefs.current.set(p.key, { mesh, dir: p.explodeDir, base: new THREE.Vector3(0, 0, 0) });
        }}
      >
        <meshStandardMaterial ref={p.kind === "printed" || p.kind === "cap" ? registerMat(p.partId) : undefined} {...props} />
      </mesh>
    );
  };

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
        </group>
      )}
      {showStand &&
        parts.sats.map((list, ci) => (
          <group key={`sat${ci}`} ref={(g) => (satRefs.current[ci] = g)} position={[0, 0, H]}>
            {list.map((p) => renderPart(p, -2))}
          </group>
        ))}
      {parts.bodies.map((list, b) =>
        visibleBodies && !visibleBodies.has(b) ? null : (
          <group key={b} ref={(g) => (groupRefs.current[b] = g)} position={[0, 0, H]}>
            {list.map((p) => renderPart(p, b))}
            {b === parts.ballBody && showBall && !view.hardwareOnly && renderPart(parts.ballPart, b)}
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
      {view.section.enabled && <SectionPlaneVisual axis={view.section.axis} offset={view.section.offset} H={H} size={OD * 1.6} />}
      <CameraRig model={model} />
    </>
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
