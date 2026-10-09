// Viewer "CAD detail": the exported B-rep parts (holes, pockets, crush ribs) meshed in the CAD worker
// and shown in place of the simplified viewer geometry. Rebuilt in the background after edits settle.
import { create } from "zustand";
import type { GyroDesign } from "../model/schema";
import type { CadResponse, PreviewMesh } from "../workers/cadWorker";
import { cadWorker, dropCadWorker, nextCadId } from "./cadRunner";

export interface PreviewState {
  status: "idle" | "building" | "ready" | "error";
  /** the design object the meshes belong to (stale when it differs from the current design) */
  forDesign: GyroDesign | null;
  meshes: PreviewMesh[];
  error?: string;
}

export const usePreview = create<PreviewState>(() => ({ status: "idle", forDesign: null, meshes: [] }));

let timer: ReturnType<typeof setTimeout> | null = null;
let latest = 0;

/** Ask for a preview of this design once edits pause. */
export function requestPreview(design: GyroDesign, delayMs = 700) {
  if (usePreview.getState().forDesign === design && usePreview.getState().status === "ready") return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => build(design), delayMs);
}

function build(design: GyroDesign) {
  const w = cadWorker();
  const id = nextCadId();
  latest = id;
  usePreview.setState({ status: "building", error: undefined });
  const detach = () => {
    w.removeEventListener("message", onMsg);
    w.removeEventListener("error", onErr);
  };
  const onMsg = (e: MessageEvent<CadResponse>) => {
    if (e.data.id !== id) return;
    if (e.data.error) {
      detach();
      if (id === latest) usePreview.setState({ status: "error", error: e.data.error });
      return;
    }
    if (e.data.preview) {
      detach();
      // a newer request supersedes this one
      if (id === latest) usePreview.setState({ status: "ready", forDesign: design, meshes: e.data.preview.meshes });
    }
  };
  const onErr = (ev: ErrorEvent) => {
    detach();
    dropCadWorker(w);
    if (id === latest) usePreview.setState({ status: "error", error: ev.message || "CAD worker failed" });
  };
  w.addEventListener("message", onMsg);
  w.addEventListener("error", onErr);
  w.postMessage({ id, design, mode: "nominal", pose: "zero", parts: false, preview: true });
}
