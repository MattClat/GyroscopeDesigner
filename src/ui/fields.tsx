import { useEffect, useRef, useState } from "react";
import type { Tol } from "../model/schema";

const fmt = (x: number, digits: number) => (Number.isFinite(x) ? String(Math.round(x * 10 ** digits) / 10 ** digits) : "");

export function NumInput({
  value,
  onCommit,
  step = 0.1,
  digits = 3,
  min,
  max,
  disabled,
  className = "",
  title,
}: {
  value: number;
  onCommit: (v: number) => void;
  step?: number;
  digits?: number;
  min?: number;
  max?: number;
  disabled?: boolean;
  className?: string;
  title?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clampV = (v: number) => Math.min(max ?? Infinity, Math.max(min ?? -Infinity, v));
  return (
    <input
      className={`num ${className}`}
      type="text"
      inputMode="decimal"
      disabled={disabled}
      title={title}
      value={draft ?? fmt(value, digits)}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = parseFloat(e.target.value);
        if (Number.isFinite(v) && /^-?\d*\.?\d*(e-?\d+)?$/.test(e.target.value.trim())) onCommit(clampV(v));
      }}
      onBlur={() => setDraft(null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const k = (e.shiftKey ? 10 : 1) * step * (e.key === "ArrowUp" ? 1 : -1);
          const nv = clampV(Math.round((value + k) * 1e6) / 1e6);
          setDraft(null);
          onCommit(nv);
        }
      }}
    />
  );
}

export function Info({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <span className="prov" tabIndex={0}>
      i<span className="tip">{text}</span>
    </span>
  );
}

export function Row({ label, children, unit, prov, hint }: { label: string; children: React.ReactNode; unit?: string; prov?: string; hint?: string }) {
  return (
    <div className="row" title={hint}>
      <label>
        {label}
        <Info text={prov} />
      </label>
      <div className="ctl">{children}</div>
      <span className="unit">{unit ?? ""}</span>
    </div>
  );
}

export function NumField({
  label,
  value,
  onChange,
  unit,
  step,
  digits,
  min,
  max,
  prov,
  disabled,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  unit?: string;
  step?: number;
  digits?: number;
  min?: number;
  max?: number;
  prov?: string;
  disabled?: boolean;
}) {
  return (
    <Row label={label} unit={unit} prov={prov}>
      <NumInput value={value} onCommit={onChange} step={step} digits={digits} min={min} max={max} disabled={disabled} />
    </Row>
  );
}

/** A value that is either "auto" (derived; resolved value shown) or locked by the user. */
export function AutoField({
  label,
  value,
  resolved,
  onChange,
  unit = "mm",
  step = 0.1,
  digits = 2,
  min,
  max,
  prov,
  disabled,
}: {
  label: string;
  value: number | "auto";
  resolved: number;
  onChange: (v: number | "auto") => void;
  unit?: string;
  step?: number;
  digits?: number;
  min?: number;
  max?: number;
  prov?: string;
  disabled?: boolean;
}) {
  const auto = value === "auto";
  return (
    <Row label={label} unit={unit} prov={prov}>
      <NumInput
        className={auto ? "auto" : ""}
        value={auto ? resolved : (value as number)}
        onCommit={(v) => onChange(v)}
        step={step}
        digits={digits}
        min={min}
        max={max}
        disabled={disabled}
      />
      <button
        className={`lock ${auto ? "" : "locked"}`}
        disabled={disabled}
        title={auto ? "Auto (derived). Click to lock this value." : "Locked. Click to return to auto."}
        onClick={() => onChange(auto ? Math.round(resolved * 1000) / 1000 : "auto")}
      >
        {auto ? "auto" : "lock"}
      </button>
    </Row>
  );
}

export function SelectField<T extends string | number>({
  label,
  value,
  options,
  onChange,
  prov,
  disabled,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  prov?: string;
  disabled?: boolean;
}) {
  return (
    <Row label={label} prov={prov}>
      <select
        value={String(value)}
        disabled={disabled}
        onChange={(e) => {
          const o = options.find((x) => String(x.value) === e.target.value);
          if (o) onChange(o.value);
        }}
      >
        {options.map((o) => (
          <option key={String(o.value)} value={String(o.value)}>
            {o.label}
          </option>
        ))}
      </select>
    </Row>
  );
}

export function CheckField({ label, value, onChange, prov }: { label: string; value: boolean; onChange: (v: boolean) => void; prov?: string }) {
  return (
    <Row label={label} prov={prov}>
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
    </Row>
  );
}

export function TextField({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <Row label={label}>
      <input className="text" type="text" value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </Row>
  );
}

export function TolField({ label, value, onChange, unit = "mm", min, max, prov }: { label: string; value: Tol; onChange: (t: Tol) => void; unit?: string; min?: number; max?: number; prov?: string }) {
  const lo = value.nominal - value.minus;
  const hi = value.nominal + value.plus;
  return (
    <div className="row tol">
      <label>
        {label}
        <Info text={prov ?? `Range ${lo.toFixed(4)} – ${hi.toFixed(4)} ${unit}`} />
      </label>
      <div className="ctl">
        <NumInput value={value.nominal} onCommit={(v) => onChange({ ...value, nominal: v })} step={0.01} digits={3} min={min} max={max} title="Nominal" />
        <span className="pm">+</span>
        <NumInput value={value.plus} onCommit={(v) => onChange({ ...value, plus: v })} step={0.001} digits={4} min={-1} max={1} title="Plus" />
        <span className="pm">−</span>
        <NumInput value={value.minus} onCommit={(v) => onChange({ ...value, minus: v })} step={0.001} digits={4} min={-1} max={1} title="Minus (negative = band above nominal)" />
      </div>
      <span className="unit">{unit}</span>
    </div>
  );
}

/** Numbers separated by commas or spaces, committed on leaving the field (or Enter). */
export function NumListInput({ value, onCommit, placeholder }: { value: number[]; onCommit: (v: number[]) => void; placeholder?: string }) {
  const text = value.join(", ");
  return (
    <input
      // a new value from elsewhere (undo, another design) replaces the text
      key={text}
      className="text"
      type="text"
      placeholder={placeholder}
      defaultValue={text}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      onBlur={(e) => {
        const list = parseNumList(e.target.value);
        if (list.join(", ") !== text) onCommit(list);
        else e.target.value = text;
      }}
    />
  );
}
export const parseNumList = (s: string) =>
  s
    .split(/[,;\s]+/)
    .filter((x) => x !== "")
    .map(Number)
    .filter((x) => Number.isFinite(x));

/** Circular dial for an angle in degrees, snapping near the given values. */
export function AngleDial({
  label,
  value,
  onChange,
  snaps = [0, 30, 45, 60, 90, 120, 135, 150, 180, 210, 225, 240, 270, 300, 315, 330],
  marks = [],
  prov,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  snaps?: number[];
  /** colored marks around the dial (angle, color) */
  marks?: { angle: number; color: string; title?: string }[];
  prov?: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const [drag, setDrag] = useState(false);
  const size = 64;
  const c = size / 2;
  const r = 24;
  const set = (e: PointerEvent | React.PointerEvent) => {
    const el = ref.current;
    if (!el) return;
    const b = el.getBoundingClientRect();
    const x = e.clientX - (b.left + c);
    const y = -(e.clientY - (b.top + c));
    let a = (Math.atan2(y, x) * 180) / Math.PI;
    if (a < 0) a += 360;
    const snap = snaps.find((s) => Math.abs(((a - s + 540) % 360) - 180) < 5);
    onChange(Math.round((snap ?? a) * 10) / 10);
  };
  useEffect(() => {
    if (!drag) return;
    const mv = (e: PointerEvent) => set(e);
    const up = () => setDrag(false);
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", mv);
      window.removeEventListener("pointerup", up);
    };
  });
  const rad = (value * Math.PI) / 180;
  return (
    <Row label={label} unit="°" prov={prov}>
      <div className="dial-wrap">
        <svg
          ref={ref}
          width={size}
          height={size}
          className="dial"
          onPointerDown={(e) => {
            setDrag(true);
            set(e);
          }}
        >
          <circle cx={c} cy={c} r={r} className="dial-ring" />
          {[0, 90, 180, 270].map((t) => (
            <line
              key={t}
              x1={c + (r - 4) * Math.cos((t * Math.PI) / 180)}
              y1={c - (r - 4) * Math.sin((t * Math.PI) / 180)}
              x2={c + r * Math.cos((t * Math.PI) / 180)}
              y2={c - r * Math.sin((t * Math.PI) / 180)}
              className="dial-tick"
            />
          ))}
          {marks.map((m, i) => (
            <circle key={i} cx={c + r * Math.cos((m.angle * Math.PI) / 180)} cy={c - r * Math.sin((m.angle * Math.PI) / 180)} r={3.2} fill={m.color}>
              {m.title && <title>{m.title}</title>}
            </circle>
          ))}
          <line x1={c} y1={c} x2={c + r * Math.cos(rad)} y2={c - r * Math.sin(rad)} className="dial-hand" />
          <circle cx={c + r * Math.cos(rad)} cy={c - r * Math.sin(rad)} r={4.5} className="dial-knob" />
        </svg>
        <NumInput value={value} onCommit={onChange} step={1} digits={1} />
      </div>
    </Row>
  );
}

export function Section({
  title,
  children,
  defaultOpen = false,
  badge,
  right,
  id,
}: {
  title: React.ReactNode;
  children: React.ReactNode;
  defaultOpen?: boolean;
  badge?: React.ReactNode;
  right?: React.ReactNode;
  id?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`section ${open ? "open" : ""}`} id={id}>
      <div className="section-head" onClick={() => setOpen(!open)}>
        <span className="caret">{open ? "▾" : "▸"}</span>
        <span className="title">{title}</span>
        {badge}
        <span className="spacer" />
        <span onClick={(e) => e.stopPropagation()}>{right}</span>
      </div>
      {open && <div className="section-body">{children}</div>}
    </div>
  );
}

export function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="sub">
      <div className="sub-title">{title}</div>
      {children}
    </div>
  );
}
