// Runs the ENV-02 sampled sweep off the main thread.
import { resolve } from "../engine/resolver";
import { runSweep } from "../engine/sweep";
import type { GyroDesign } from "../model/schema";

self.onmessage = (e: MessageEvent<{ id: number; design: GyroDesign }>) => {
  try {
    const model = resolve(e.data.design);
    const result = runSweep(model);
    (self as unknown as Worker).postMessage({ id: e.data.id, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: e.data.id, error: String(err) });
  }
};
