// Single source of truth: the design JSON. Undo/redo from Immer patches; autosave to IndexedDB.
import { applyPatches, enablePatches, produceWithPatches, type Draft, type Patch } from "immer";
import { get as idbGet, set as idbSet } from "idb-keyval";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { create } from "zustand";
import { runDrc, type DrcResult } from "../engine/drc";
import { resolve } from "../engine/resolver";
import type { SweepResult } from "../engine/sweep";
import type { ResolvedModel } from "../engine/types";
import { createDesign } from "../model/defaults";
import { PRESETS } from "../model/presets";
import { migrateDesign, type GyroDesign } from "../model/schema";
import { sameGeometry } from "./designKey";

enablePatches();

export type Mode = "design" | "simulate" | "assemble" | "export";
export type PoseMode = "rest" | "initial" | "zero" | "custom";

interface HistoryEntry {
  patches: Patch[];
  inverse: Patch[];
  key?: string;
  time: number;
}

export interface ViewState {
  poseMode: PoseMode;
  angles: number[]; // degrees, custom pose
  satAngles: number[]; // degrees, moon crescents in the custom pose
  exploded: number; // 0..1
  section: { enabled: boolean; axis: "x" | "y" | "z"; offset: number; flip: boolean };
  showEnvelopes: boolean;
  showCG: boolean;
  showAxes: boolean;
  /** callouts naming the hardware at each pivot */
  showLabels: boolean;
  /** show the exported CAD geometry (holes, pockets, ribs) instead of the simplified parts */
  cadDetail: boolean;
  hardwareOnly: boolean;
  xray: boolean;
  ortho: boolean;
  showStand: boolean;
  animateSweep: boolean;
}

export interface SweepState {
  status: "idle" | "running" | "done" | "error";
  result: SweepResult | null;
  /** the design object the result belongs to (stale when it differs from the current design) */
  forDesign: GyroDesign | null;
  error?: string;
}

interface Store {
  design: GyroDesign;
  model: ResolvedModel;
  drc: DrcResult;
  past: HistoryEntry[];
  future: HistoryEntry[];
  mode: Mode;
  theme: "dark" | "light";
  view: ViewState;
  sweep: SweepState;
  selected: string | null;
  focus: { point: [number, number, number]; nonce: number } | null;
  assembleStep: number;
  toast: string | null;

  update: (fn: (d: Draft<GyroDesign>) => void, coalesceKey?: string) => void;
  undo: () => void;
  redo: () => void;
  /** replace the whole design (preset, file, snapshot); undo brings the previous one back */
  load: (d: GyroDesign) => void;
  setMode: (m: Mode) => void;
  setView: (fn: (v: ViewState) => Partial<ViewState>) => void;
  setTheme: (t: "dark" | "light") => void;
  select: (id: string | null) => void;
  focusOn: (p: [number, number, number]) => void;
  setSweep: (s: Partial<SweepState>) => void;
  setAssembleStep: (n: number) => void;
  notify: (msg: string) => void;
}

const COALESCE_MS = 700;

function derive(design: GyroDesign, sweep: SweepState) {
  const model = resolve(design);
  const drc = runDrc(model, sameGeometry(sweep.forDesign, design) ? sweep.result : null);
  return { model, drc };
}

const initialDesign = PRESETS[0].make();
const initialSweep: SweepState = { status: "idle", result: null, forDesign: null };

export const useStore = create<Store>((set, get) => ({
  design: initialDesign,
  ...derive(initialDesign, initialSweep),
  past: [],
  future: [],
  mode: "design",
  theme: (localStorageGet("gd.theme") as "dark" | "light") ?? "dark",
  view: {
    poseMode: "rest",
    angles: [],
    satAngles: [],
    exploded: 0,
    section: { enabled: false, axis: "y", offset: 0, flip: false },
    showEnvelopes: false,
    showCG: false,
    showAxes: true,
    showLabels: true,
    cadDetail: true,
    hardwareOnly: false,
    xray: false,
    ortho: false,
    showStand: true,
    animateSweep: false,
  },
  sweep: initialSweep,
  selected: null,
  focus: null,
  assembleStep: 0,
  toast: null,

  update: (fn, key) => {
    const { design, past, sweep } = get();
    const [next, patches, inverse] = produceWithPatches(design, (d) => {
      fn(d);
      d.meta.modified = new Date().toISOString();
    });
    // nothing but the modified stamp changed (counting patches fails when the stamp itself is unchanged)
    if (!patches.some((p) => !(p.path[0] === "meta" && p.path[1] === "modified"))) return;
    const now = Date.now();
    const last = past[past.length - 1];
    let newPast: HistoryEntry[];
    if (key && last && last.key === key && now - last.time < COALESCE_MS) {
      newPast = [...past.slice(0, -1), { patches: [...last.patches, ...patches], inverse: [...inverse, ...last.inverse], key, time: now }];
    } else newPast = [...past, { patches, inverse, key, time: now }].slice(-500);
    set({ design: next, past: newPast, future: [], ...derive(next, sweep) });
  },
  undo: () => {
    const { past, future, design, sweep } = get();
    const e = past[past.length - 1];
    if (!e) return;
    const d = applyPatches(design, e.inverse);
    set({ design: d, past: past.slice(0, -1), future: [e, ...future], ...derive(d, sweep) });
  },
  redo: () => {
    const { past, future, design, sweep } = get();
    const e = future[0];
    if (!e) return;
    const d = applyPatches(design, e.patches);
    set({ design: d, past: [...past, { ...e, key: undefined }], future: future.slice(1), ...derive(d, sweep) });
  },
  load: (d) => {
    const sweep = initialSweep;
    // one history step that swaps the whole design: earlier steps are patches against the design being
    // replaced, so they only make sense again once this step has been undone
    const step: HistoryEntry = { patches: [{ op: "replace", path: [], value: d }], inverse: [{ op: "replace", path: [], value: get().design }], time: Date.now() };
    set({
      design: d,
      sweep,
      past: [...get().past, step].slice(-500),
      future: [],
      selected: null,
      assembleStep: 0,
      view: { ...get().view, angles: [], satAngles: [], poseMode: "rest" },
      ...derive(d, sweep),
    });
  },
  setMode: (mode) => set({ mode }),
  setView: (fn) => set((s) => ({ view: { ...s.view, ...fn(s.view) } })),
  setTheme: (theme) => {
    localStorageSet("gd.theme", theme);
    set({ theme });
  },
  select: (selected) => set({ selected }),
  focusOn: (point) => set({ focus: { point, nonce: Date.now() } }),
  setSweep: (s) => {
    const sweep = { ...get().sweep, ...s };
    set({ sweep, drc: runDrc(get().model, sameGeometry(sweep.forDesign, get().design) ? sweep.result : null) });
  },
  setAssembleStep: (assembleStep) => set({ assembleStep }),
  notify: (toast) => {
    set({ toast });
    setTimeout(() => {
      if (get().toast === toast) set({ toast: null });
    }, 3500);
  },
}));

// ---------------------------------------------------------------- persistence

function localStorageGet(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localStorageSet(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* storage unavailable */
  }
}

const AUTOSAVE_KEY = "gd.autosave.v1";
const SNAPSHOTS_KEY = "gd.snapshots.v1";

export interface Snapshot {
  id: string;
  name: string;
  date: string;
  design: GyroDesign;
}

export async function loadSnapshots(): Promise<Snapshot[]> {
  try {
    return ((await idbGet(SNAPSHOTS_KEY)) as Snapshot[] | undefined) ?? [];
  } catch {
    return [];
  }
}
export async function saveSnapshot(name: string, design: GyroDesign) {
  const list = await loadSnapshots();
  list.unshift({ id: `${Date.now()}`, name, date: new Date().toISOString(), design });
  await idbSet(SNAPSHOTS_KEY, list.slice(0, 50));
  return list;
}
export async function deleteSnapshot(id: string) {
  const list = (await loadSnapshots()).filter((s) => s.id !== id);
  await idbSet(SNAPSHOTS_KEY, list);
  return list;
}

export function shareUrl(design: GyroDesign) {
  const z = compressToEncodedURIComponent(JSON.stringify(design));
  return `${location.origin}${location.pathname}#d=${z}`;
}

export function designFromHash(): GyroDesign | null {
  const m = location.hash.match(/#d=([^&]+)/);
  if (!m) return null;
  try {
    const json = decompressFromEncodedURIComponent(m[1]);
    return json ? migrateDesign(JSON.parse(json)) : null;
  } catch (e) {
    console.warn("Shared design could not be loaded", e);
    return null;
  }
}

/** Restore the autosave, open a shared design from the URL hash on top of it, then keep autosaving. */
export async function initPersistence() {
  const { load, notify } = useStore.getState();
  try {
    const saved = await idbGet(AUTOSAVE_KEY);
    if (saved) load(migrateDesign(saved));
  } catch (e) {
    console.warn("Autosave could not be restored", e);
    notify("Your last design could not be restored.");
  }
  // the starting point: nothing before it to undo to
  useStore.setState({ past: [], future: [] });

  let timer: ReturnType<typeof setTimeout> | null = null;
  let warned = false;
  const saveNow = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    idbSet(AUTOSAVE_KEY, useStore.getState().design).catch((e) => {
      console.warn("Autosave failed", e);
      if (!warned) notify("Autosave isn't working in this browser. Use File > Save to keep your design.");
      warned = true;
    });
  };
  useStore.subscribe((s, prev) => {
    if (s.design === prev.design) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(saveNow, 800);
  });
  // closing or leaving the page right after an edit must not lose it
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && timer) saveNow();
  });
  window.addEventListener("pagehide", () => {
    if (timer) saveNow();
  });

  if (location.hash.startsWith("#d=")) {
    const shared = designFromHash();
    history.replaceState(null, "", location.pathname);
    if (shared) load(shared);
    notify(shared ? "Opened the shared design. Undo (Ctrl+Z) goes back to yours." : "That share link is damaged or incomplete, so it wasn't opened.");
  }
}

export function newDesign(rings = 3) {
  useStore.getState().load(createDesign(rings));
}

export function downloadText(name: string, text: string, type = "application/json") {
  const blob = new Blob([text], { type });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
