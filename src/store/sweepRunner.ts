// Launches the sweep test in a worker and stores the result against the design it was run for.
import type { SweepResult } from "../engine/sweep";
import { useStore } from "./designStore";

let worker: Worker | null = null;
let seq = 0;

export function runSweepTest(): Promise<SweepResult | null> {
  const design = useStore.getState().design;
  useStore.getState().setSweep({ status: "running", error: undefined });
  if (!worker) worker = new Worker(new URL("../workers/sweepWorker.ts", import.meta.url), { type: "module" });
  const id = ++seq;
  return new Promise((resolveP) => {
    const w = worker!;
    const detach = () => {
      w.removeEventListener("message", onMsg);
      w.removeEventListener("error", onErr);
    };
    // a worker that fails to load never answers: report it instead of leaving the sweep "running"
    const onErr = (ev: ErrorEvent) => {
      detach();
      worker = null;
      w.terminate();
      useStore.getState().setSweep({ status: "error", error: ev.message || "Sweep worker failed to start" });
      useStore.getState().notify("The sweep test could not run. Try it again.");
      resolveP(null);
    };
    const onMsg = (e: MessageEvent<{ id: number; result?: SweepResult; error?: string }>) => {
      if (e.data.id !== id) return;
      detach();
      if (e.data.error || !e.data.result) {
        useStore.getState().setSweep({ status: "error", error: e.data.error ?? "Sweep failed" });
        useStore.getState().notify(`The sweep test failed: ${e.data.error ?? "no result"}`);
        resolveP(null);
        return;
      }
      useStore.getState().setSweep({ status: "done", result: e.data.result, forDesign: design });
      const n = e.data.result.collisions.length;
      useStore
        .getState()
        .notify(n ? `Sweep test: ${n} collision${n > 1 ? "s" : ""} found.` : `Sweep test passed (${e.data.result.poses} poses, ${e.data.result.ms} ms).`);
      resolveP(e.data.result);
    };
    w.addEventListener("message", onMsg);
    w.addEventListener("error", onErr);
    w.postMessage({ id, design });
  });
}
