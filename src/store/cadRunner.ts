// Runs the CAD export in a worker and packages the files for download.
import { strToU8, zipSync } from "fflate";
import { readme } from "../engine/report";
import type { GeometryMode, PoseMode } from "../cad/build";
import type { CadRequest, CadResponse } from "../workers/cadWorker";
import { bomCsv } from "../ui/RightPanel";
import { create } from "zustand";
import { sameGeometry } from "./designKey";
import { useStore } from "./designStore";
import { runSweepTest } from "./sweepRunner";

let worker: Worker | null = null;
let seq = 0;

/** The one CAD worker (OpenCascade is large: export and the viewer preview share it). */
export function cadWorker(): Worker {
  if (!worker) worker = new Worker(new URL("../workers/cadWorker.ts", import.meta.url), { type: "module" });
  return worker;
}
export const nextCadId = () => ++seq;
/** Forget a worker that died, so the next request starts a fresh one. */
export function dropCadWorker(w: Worker) {
  if (worker === w) worker = null;
  w.terminate();
}

export type CadExportKind = "assembly" | "package";

/** Progress of the running export (null = none). Kept here so it survives switching modes. */
export const useExport = create<{ busy: string | null }>(() => ({ busy: null }));

const safe = (s: string) => s.replace(/[^\p{L}\p{N}_.-]+/gu, "_");

/** File names for the parts, made unique: two parts with the same name must not overwrite each other. */
export function partFileNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((n) => {
    const base = safe(n) || "part";
    let name = base;
    // compare without case: Windows treats Ring.stl and ring.stl as one file
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${base}_${k}`;
    used.add(name.toLowerCase());
    return name;
  });
}

function save(name: string, data: BlobPart, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export async function exportCad(kind: CadExportKind, mode: GeometryMode, pose: PoseMode) {
  if (useExport.getState().busy) return;
  const onProgress = (busy: string | null) => useExport.setState({ busy });
  onProgress("Starting");
  try {
    await runExport(kind, mode, pose, onProgress);
  } catch (e) {
    useStore.getState().notify(`CAD export failed: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    onProgress(null);
  }
}

async function runExport(kind: CadExportKind, mode: GeometryMode, pose: PoseMode, onProgress: (msg: string | null) => void) {
  const st = useStore.getState();
  if (st.drc.blocking > 0) {
    st.notify(`Export blocked: ${st.drc.blocking} DRC error${st.drc.blocking > 1 ? "s" : ""}. Fix or override them in the DRC tab.`);
    return;
  }
  // ENV-02: the sampled sweep runs before export
  if (!(st.sweep.status === "done" && sameGeometry(st.sweep.forDesign, st.design))) {
    onProgress("Running the sweep test (ENV-02)");
    const r = await runSweepTest();
    if (!r) {
      onProgress(null);
      return;
    }
    const now = useStore.getState();
    if (!sameGeometry(now.sweep.forDesign, now.design)) {
      now.notify("Export stopped: the design changed during the sweep test. Export again.");
      return;
    }
    // collisions acknowledged in the DRC tab don't block
    if (now.drc.blocking > 0) {
      now.notify("Export stopped: the sweep test found collisions (see DRC).");
      return;
    }
  }
  const design = useStore.getState().design;
  const model = useStore.getState().model;
  const drc = useStore.getState().drc;
  const w0 = cadWorker();
  const id = nextCadId();
  onProgress("Starting the CAD build");
  const res = await new Promise<CadResponse["done"] | null>((resolveP) => {
    const w = w0;
    const onMsg = (e: MessageEvent<CadResponse>) => {
      if (e.data.id !== id) return;
      if (e.data.progress) onProgress(e.data.progress);
      if (e.data.error || e.data.done) {
        w.removeEventListener("error", onErr);
        w.removeEventListener("messageerror", onErr);
      }
      if (e.data.error) {
        w.removeEventListener("message", onMsg);
        useStore.getState().notify(`CAD export failed: ${e.data.error}`);
        resolveP(null);
      }
      if (e.data.done) {
        w.removeEventListener("message", onMsg);
        resolveP(e.data.done);
      }
    };
    // a worker that dies (failed to load, out of memory) never answers: report it instead of hanging
    const onErr = (ev: ErrorEvent | MessageEvent) => {
      w.removeEventListener("message", onMsg);
      w.removeEventListener("error", onErr);
      w.removeEventListener("messageerror", onErr);
      dropCadWorker(w);
      useStore.getState().notify(`CAD export failed: ${"message" in ev && ev.message ? ev.message : "the CAD worker stopped"}`);
      resolveP(null);
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", onErr);
    w.addEventListener("messageerror", onErr);
    const req: CadRequest = { id, design, mode, pose, parts: kind === "package" };
    w.postMessage(req);
  });
  onProgress(null);
  if (!res) return;
  const base = safe(design.meta.name) || "gyroscope";
  if (kind === "assembly") {
    save(`${base}_assembly.step`, res.assembly, "application/step");
  } else {
    const files: Record<string, Uint8Array> = {
      "assembly.step": new Uint8Array(res.assembly),
      "BOM.csv": strToU8(bomCsv()),
      "README.md": strToU8(readme(model, drc)),
      "design.json": strToU8(JSON.stringify(design, null, 2)),
    };
    if (res.warnings.length) files["EXPORT_WARNINGS.txt"] = strToU8(res.warnings.join("\n") + "\n");
    const fileNames = partFileNames(res.parts.map((p) => p.name));
    res.parts.forEach((p, i) => {
      files[`parts/${fileNames[i]}.step`] = new Uint8Array(p.step);
      files[`print/${fileNames[i]}.stl`] = new Uint8Array(p.stl);
    });
    save(`${base}_package.zip`, zipSync(files, { level: 6 }) as Uint8Array<ArrayBuffer>, "application/zip");
  }
  if (res.warnings.length) {
    useStore.getState().notify(`CAD export finished with ${res.warnings.length} warning${res.warnings.length > 1 ? "s" : ""}: ${res.warnings.join(" ")}`);
    console.warn("CAD export warnings", res.warnings);
  } else
    useStore.getState().notify(`CAD export ready (${(res.ms / 1000).toFixed(1)} s, ${mode === "compensated" ? "process-compensated" : "nominal"} holes).`);
}
