import { useEffect } from "react";
import { useStore } from "./store/designStore";
import { LeftPanel } from "./ui/LeftPanel";
import { AssemblePanel, ExportPanel, SimulatePanel } from "./ui/ModePanels";
import { RightPanel } from "./ui/RightPanel";
import { TopBar } from "./ui/TopBar";
import { Viewport } from "./viewer/Viewport";

export default function App() {
  const mode = useStore((s) => s.mode);
  const theme = useStore((s) => s.theme);
  const toast = useStore((s) => s.toast);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  return (
    <div className="app">
      <TopBar />
      <div className="main">
        {mode === "design" && <LeftPanel />}
        {mode === "simulate" && <SimulatePanel />}
        {mode === "assemble" && <AssemblePanel />}
        {mode === "export" && <ExportPanel />}
        <Viewport />
        <RightPanel key={mode} initial={mode === "simulate" ? "mass" : mode === "export" ? "drc" : "drc"} />
      </div>
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
