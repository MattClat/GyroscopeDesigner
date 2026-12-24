import { useEffect, useRef, useState } from "react";
import { PRESETS, type Preset } from "../model/presets";
import { migrateDesign } from "../model/schema";
import { inControl, inTextField } from "./keys";
import { downloadText, newDesign, shareUrl, useStore, type Mode } from "../store/designStore";

const MODES: { id: Mode; label: string; key: string }[] = [
  { id: "design", label: "Design", key: "1" },
  { id: "simulate", label: "Simulate", key: "2" },
  { id: "assemble", label: "Assemble", key: "3" },
  { id: "export", label: "Export", key: "4" },
];

export function saveJson() {
  const d = useStore.getState().design;
  downloadText(`${d.meta.name.replace(/[^\p{L}\p{N}]+/gu, "_") || "design"}.gyro.json`, JSON.stringify(d, null, 2));
}

export function loadPreset(p: Preset) {
  useStore.getState().load(p.make());
  useStore.getState().notify(`Loaded "${p.name}". Undo (Ctrl+Z) brings the previous design back.`);
}

export function TopBar() {
  const design = useStore((s) => s.design);
  const mode = useStore((s) => s.mode);
  const setMode = useStore((s) => s.setMode);
  const undo = useStore((s) => s.undo);
  const redo = useStore((s) => s.redo);
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const update = useStore((s) => s.update);
  const load = useStore((s) => s.load);
  const theme = useStore((s) => s.theme);
  const setTheme = useStore((s) => s.setTheme);
  const notify = useStore((s) => s.notify);
  const drc = useStore((s) => s.drc);
  const fileRef = useRef<HTMLInputElement>(null);
  const [menu, setMenu] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = inTextField(e);
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "z" && !typing) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && e.key.toLowerCase() === "y" && !typing) {
        e.preventDefault();
        redo();
      } else if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        saveJson();
      } else if (!inControl(e) && !mod && !e.altKey && ["1", "2", "3", "4"].includes(e.key)) {
        setMode(MODES[+e.key - 1].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo, setMode]);

  // the menu closes on a click elsewhere or Escape
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(false);
    };
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(false);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onEsc);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onEsc);
    };
  }, [menu]);

  const open = async (file: File) => {
    try {
      const d = migrateDesign(JSON.parse(await file.text()));
      load(d);
      notify(`Opened ${file.name}. Undo (Ctrl+Z) goes back.`);
    } catch (e) {
      notify(`Could not open ${file.name}: ${(e as Error).message.slice(0, 120)}`);
    }
  };

  return (
    <div className="topbar">
      <div className="brand">
        <svg width="22" height="22" viewBox="0 0 32 32">
          <g fill="none" stroke="currentColor" strokeWidth="2.4">
            <circle cx="16" cy="16" r="13" />
            <ellipse cx="16" cy="16" rx="5" ry="9.5" />
          </g>
          <circle cx="16" cy="16" r="3" fill="currentColor" />
        </svg>
        <span>Gyroscope Designer</span>
      </div>
      <input className="name" value={design.meta.name} onChange={(e) => update((d) => void (d.meta.name = e.target.value), "name")} />
      <div className="menu-wrap" ref={menuRef}>
        <button className="chip" onClick={() => setMenu(!menu)}>
          File ▾
        </button>
        {menu && (
          <div className="menu">
            <div className="menu-label">New</div>
            {[1, 2, 3, 4, 5].map((n) => (
              <button key={n} onClick={() => (newDesign(n), notify("New design. Undo (Ctrl+Z) brings the previous one back."), setMenu(false))}>
                Blank, {n} ring{n > 1 ? "s" : ""}
              </button>
            ))}
            <div className="menu-label">Presets</div>
            {PRESETS.map((p) => (
              <button key={p.id} onClick={() => (loadPreset(p), setMenu(false))}>
                {p.name}
              </button>
            ))}
            <div className="menu-sep" />
            <button onClick={() => (fileRef.current?.click(), setMenu(false))}>Open design JSON…</button>
            <button onClick={() => (saveJson(), setMenu(false))}>Save design JSON (Ctrl+S)</button>
            <button
              onClick={async () => {
                const url = shareUrl(design);
                try {
                  await navigator.clipboard.writeText(url);
                  notify("Share link copied to the clipboard.");
                } catch {
                  window.prompt("Copy this link", url);
                }
                setMenu(false);
              }}
            >
              Copy share link
            </button>
          </div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) open(file);
            e.target.value = "";
          }}
        />
      </div>
      <button className="chip icon" disabled={!canUndo} onClick={undo} title="Undo (Ctrl+Z)">
        ↶
      </button>
      <button className="chip icon" disabled={!canRedo} onClick={redo} title="Redo (Ctrl+Shift+Z)">
        ↷
      </button>
      <div className="modes">
        {MODES.map((m) => (
          <button key={m.id} className={mode === m.id ? "on" : ""} onClick={() => setMode(m.id)} title={`${m.label} (${m.key})`}>
            {m.label}
          </button>
        ))}
      </div>
      <span className="spacer" />
      <span className={`status-pill ${drc.blocking ? "bad" : drc.warnings ? "warn" : "good"}`} title="Design rule check">
        {drc.blocking ? `✕ ${drc.blocking} blocking` : drc.warnings ? `! ${drc.warnings} warning${drc.warnings > 1 ? "s" : ""}` : "✓ DRC clean"}
      </span>
      <button className="chip icon" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} title="Toggle theme">
        {theme === "dark" ? "☀" : "☾"}
      </button>
    </div>
  );
}
