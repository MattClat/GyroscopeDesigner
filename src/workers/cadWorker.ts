// Builds the B-rep solids with OpenCascade off the main thread and returns STEP / STL files.
import opencascade from "replicad-opencascadejs";
import wasmUrl from "replicad-opencascadejs/wasm?url";
import { exportSTEP, setOC } from "replicad";
import { resolve } from "../engine/resolver";
import type { GyroDesign } from "../model/schema";
import { assemblySTEP, buildCad, printableParts, type GeometryMode, type PoseMode } from "../cad/build";

export interface CadRequest {
  id: number;
  design: GyroDesign;
  mode: GeometryMode;
  pose: PoseMode;
  parts: boolean;
  /** viewer preview: return triangle meshes of the printed parts (in their own frames) instead of files */
  preview?: boolean;
}

/** Printed part mesh for the viewer, in the part's own frame (ring / crescent / platform body / stand). */
export interface PreviewMesh {
  key: string;
  name: string;
  color: string;
  positions: Float32Array;
  normals: Float32Array;
  index: Uint32Array;
}

export interface CadResponse {
  id: number;
  progress?: string;
  error?: string;
  preview?: { meshes: PreviewMesh[]; warnings: string[]; ms: number };
  done?: {
    assembly: ArrayBuffer;
    parts: { name: string; step: ArrayBuffer; stl: ArrayBuffer }[];
    ms: number;
    warnings: string[];
  };
}

let ready: Promise<void> | null = null;
const init = () =>
  (ready ??= (async () => {
    const oc = await (opencascade as unknown as (o: object) => Promise<unknown>)({
      locateFile: () => wasmUrl,
      print: () => undefined,
      printErr: () => undefined,
    });
    setOC(oc as Parameters<typeof setOC>[0]);
  })());

const post = (msg: CadResponse, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = async (e: MessageEvent<CadRequest>) => {
  const { id, design, mode, pose } = e.data;
  const t0 = Date.now();
  try {
    post({ id, progress: "Loading the CAD kernel" });
    await init();
    const model = resolve(design);
    const warnings: string[] = [];
    if (e.data.preview) {
      const parts = buildCad(model, { mode: "nominal", pose: "zero", warn: (w) => warnings.push(w) });
      const meshes: PreviewMesh[] = [];
      for (const p of parts) {
        if (p.purchased || p.key.startsWith("hw:")) continue; // hardware and caps are drawn by the viewer
        const ms = p.shape.mesh({ tolerance: 0.04, angularTolerance: 0.15 });
        meshes.push({
          key: p.key,
          name: p.name,
          color: p.color,
          positions: new Float32Array(ms.vertices),
          normals: new Float32Array(ms.normals),
          index: new Uint32Array(ms.triangles),
        });
      }
      post({ id, preview: { meshes, warnings, ms: Date.now() - t0 } }, meshes.flatMap((x) => [x.positions.buffer, x.normals.buffer, x.index.buffer]));
      return;
    }
    const parts = buildCad(model, { mode, pose, log: (m) => post({ id, progress: m }), warn: (w) => warnings.push(w) });
    post({ id, progress: "Writing the STEP assembly" });
    const assembly = await assemblySTEP(parts).arrayBuffer();
    const out: { name: string; step: ArrayBuffer; stl: ArrayBuffer }[] = [];
    if (e.data.parts) {
      for (const p of printableParts(model, parts)) {
        post({ id, progress: `Exporting ${p.name}` });
        const step = await exportSTEP([{ shape: p.shape, name: p.name }], { unit: "MM", modelUnit: "MM" }).arrayBuffer();
        const stl = await p.shape.blobSTL({ binary: true, tolerance: 0.02, angularTolerance: 0.1 }).arrayBuffer();
        out.push({ name: p.name, step, stl });
      }
    }
    post({ id, done: { assembly, parts: out, ms: Date.now() - t0, warnings } }, [assembly, ...out.flatMap((p) => [p.step, p.stl])]);
  } catch (err) {
    post({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
