import { useEffect, useState } from "react";
import { useStore } from "./store/designStore";
import { LeftPanel } from "./ui/LeftPanel";
import { AssemblePanel, ExportPanel, SimulatePanel } from "./ui/ModePanels";
import { RightPanel } from "./ui/RightPanel";
import { TopBar } from "./ui/TopBar";
import { Viewport } from "./viewer/Viewport";

/** A boolean remembered across sessions (falls back to the default if storage is unavailable). */
function usePersistentFlag(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [v, setV] = useState<boolean>(() => {
    try {
      const s = localStorage.getItem(key);
      return s === null ? initial : s === "1";
    } catch {
      return initial;
    }
  });
  const set = (nv: boolean) => {
    setV(nv);
    try {
      localStorage.setItem(key, nv ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  };
  return [v, set];
}

const LEFT_LABEL = { design: "Parameters", simulate: "Simulation", assemble: "Assembly", export: "Export" } as const;

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
      <path d={dir === "left" ? "M6.5 1.5 3 5l3.5 3.5" : "M3.5 1.5 7 5 3.5 8.5"} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Slim strip shown in place of a collapsed panel; click anywhere on it to bring the panel back. */
function Rail({ side, label, onOpen }: { side: "left" | "right"; label: string; onOpen: () => void }) {
  return (
    <button className={`rail ${side}`} onClick={onOpen} title={`Show ${label.toLowerCase()} (${side === "left" ? "[" : "]"})`} aria-label={`Show ${label}`}>
      <Chevron dir={side === "left" ? "right" : "left"} />
      <span className="rail-label">{label}</span>
    </button>
  );
}

export default function App() {
  const mode = useStore((s) => s.mode);
  const theme = useStore((s) => s.theme);
  const toast = useStore((s) => s.toast);
  const [leftOpen, setLeftOpen] = usePersistentFlag("gd.leftOpen", true);
  const [rightOpen, setRightOpen] = usePersistentFlag("gd.rightOpen", true);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  // [ and ] toggle the side panels (not while typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === "[") setLeftOpen(!leftOpen);
      if (e.key === "]") setRightOpen(!rightOpen);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const leftLabel = LEFT_LABEL[mode];
  return (
    <div className="app">
      <TopBar />
      <div className="main">
        {leftOpen ? (
          <div className="side left">
            {mode === "design" && <LeftPanel />}
            {mode === "simulate" && <SimulatePanel />}
            {mode === "assemble" && <AssemblePanel />}
            {mode === "export" && <ExportPanel />}
            <button className="edge-tab left" onClick={() => setLeftOpen(false)} title={`Hide ${leftLabel.toLowerCase()} ([)`} aria-label={`Hide ${leftLabel}`}>
              <Chevron dir="left" />
            </button>
          </div>
        ) : (
          <Rail side="left" label={leftLabel} onOpen={() => setLeftOpen(true)} />
        )}
        <Viewport />
        {rightOpen ? (
          <div className="side right">
            <RightPanel key={mode} initial={mode === "simulate" ? "mass" : mode === "assemble" ? "bom" : "drc"} />
            <button className="edge-tab right" onClick={() => setRightOpen(false)} title="Hide checks (])" aria-label="Hide checks">
              <Chevron dir="right" />
            </button>
          </div>
        ) : (
          <Rail side="right" label="Checks" onOpen={() => setRightOpen(true)} />
        )}
      </div>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
