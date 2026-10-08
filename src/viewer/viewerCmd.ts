// Small side-channel for one-shot viewer commands (standard views) from outside the canvas.
import { create } from "zustand";

export type StdView = "iso" | "front" | "top" | "right";

export const useViewerCmd = create<{ cmd: { view: StdView; nonce: number } | null; go: (v: StdView) => void }>((set) => ({
  cmd: null,
  go: (view) => set({ cmd: { view, nonce: Date.now() } }),
}));
