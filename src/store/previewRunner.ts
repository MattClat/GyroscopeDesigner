// Viewer "CAD detail": the exported B-rep parts (holes, pockets, crush ribs) meshed in the CAD worker
// and shown in place of the simplified viewer geometry. Rebuilt in the background after edits settle.
import { create } from "zustand";
import type { GyroDesign } from "../model/schema";
import type { CadResponse, PreviewMesh } from "../workers/cadWorker";
import { cadWorker, dropCadWorker, nextCadId } from "./cadRunner";
import { sameGeometry } from "./designKey";

export interface PreviewState {
  status: "idle" | "building" | "ready" | "error";
  /** the design object the meshes belong to (stale when the current design has other geometry) */
  forDesign: GyroDesign | null;
  meshes: PreviewMesh[];
  error?: string;
}

export const usePreview = create<PreviewState>(() => ({ status: "idle", forDesign: null, meshes: [] }));

let timer: ReturnType<typeof setTimeout> | null = null;
/** the design being built, and the newest one asked for meanwhile: the worker can't be interrupted, so
 *  only the latest request waits instead of every intermediate edit queueing up behind it */
let building: GyroDesign | null = null;
let waiting: GyroDesign | null = null;

/** Ask for a preview of this design once edits pause. */
export function requestPreview(design: GyroDesign, delayMs = 700) {
  if (timer) clearTimeout(timer);
  timer = null;
  waiting = null;
  const s = usePreview.getState();
  if (s.status === "ready" && sameGeometry(s.forDesign, design)) return;
  if (building && sameGeometry(building, design)) return;
  timer = setTimeout(() => {
    timer = null;
    if (building) waiting = design;
    else build(design);
  }, delayMs);
}

/** Forget any request that hasn't started (Detail switched off). */
export function cancelPreview() {
  if (timer) clearTimeout(timer);
  timer = null;
  waiting = null;
}

function build(design: GyroDesign) {
  const w = cadWorker();
  const id = nextCadId();
  building = design;
  usePreview.setState({ status: "building", error: undefined });
  const finish = (result: Partial<PreviewState>) => {
    w.removeEventListener("message", onMsg);
    w.removeEventListener("error", onErr);
    building = null;
    usePreview.setState(result);
    const next = waiting;
    waiting = null;
    if (next) build(next);
  };
  const onMsg = (e: MessageEvent<CadResponse>) => {
    if (e.data.id !== id) return;
    if (e.data.error) finish({ status: "error", error: e.data.error });
    else if (e.data.preview) finish({ status: "ready", forDesign: design, meshes: e.data.preview.meshes });
  };
  const onErr = (ev: ErrorEvent) => {
    dropCadWorker(w);
    finish({ status: "error", error: ev.message || "CAD worker failed" });
  };
  w.addEventListener("message", onMsg);
  w.addEventListener("error", onErr);
  w.postMessage({ id, design, mode: "nominal", pose: "zero", parts: false, preview: true });
}
