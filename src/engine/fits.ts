// Fit classes and tolerance stack-ups (worst case and RSS).
import type { HardwareSet, ProcessProfile, Tol } from "../model/schema";
import type { FitSummary, StackContributor, StackResult } from "./types";

export const tmin = (t: Tol) => t.nominal - t.minus;
export const tmax = (t: Tol) => t.nominal + t.plus;
export const tmid = (t: Tol) => (tmin(t) + tmax(t)) / 2;
export const thalf = (t: Tol) => (tmax(t) - tmin(t)) / 2;

/** Linear stack: result = nominal(mid) + sum(sensitivity_i * delta_i), each delta_i in +/- half range. */
export function stack(nominal: number, contributors: StackContributor[]): StackResult {
  const wc = contributors.reduce((s, c) => s + Math.abs(c.halfRange), 0);
  const rss = Math.sqrt(contributors.reduce((s, c) => s + c.halfRange * c.halfRange, 0));
  return {
    nominal,
    worstMin: nominal - wc,
    worstMax: nominal + wc,
    rssMin: nominal - rss,
    rssMax: nominal + rss,
    contributors: [...contributors].sort((a, b) => Math.abs(b.halfRange) - Math.abs(a.halfRange)),
  };
}

/**
 * Bushing pocket, running clearance, slip hole and related fits.
 * Worst-case bore after press = bore_min - closure * contact * interference_max (spec "running-fit reality check").
 * Crush ribs load the bushing at points, so only the rib contact fraction of the interference closes the bore.
 */
export function resolveFits(hw: HardwareSet, proc: ProcessProfile): FitSummary {
  const b = hw.bushing;
  const pin = hw.pin.diameter;
  const pk = proc.pocket;
  const odNom = b.od.nominal;
  const ribbed = pk.style === "crush-ribs";
  const pocketBoreNominal = ribbed ? tmax(b.od) + pk.boreClearance : odNom - pk.ribInterference;
  const ribTipDiameter = odNom - pk.ribInterference;
  const ribContactFraction = ribbed
    ? Math.min(1, (pk.ribCount * pk.ribTipWidth) / (Math.PI * odNom))
    : 1;
  // interference range seen by the bushing (as-printed tip diameter +/- holeTol)
  const interferenceMax = tmax(b.od) - (ribTipDiameter - proc.holeTol);
  const interferenceMin = tmin(b.od) - (ribTipDiameter + proc.holeTol);
  const closure = proc.closureFactor * ribContactFraction * Math.max(0, interferenceMax);

  const k = proc.closureFactor * ribContactFraction; // sensitivity of bore to interference
  let runningClearance: StackResult;
  let boreAfterPress;
  if (hw.ream.enabled) {
    boreAfterPress = { min: hw.ream.min, max: hw.ream.max };
    const nominal = (hw.ream.min + hw.ream.max) / 2 - tmid(pin);
    runningClearance = stack(nominal, [
      { name: "Reamed bore", halfRange: (hw.ream.max - hw.ream.min) / 2 },
      { name: "Pin diameter", halfRange: thalf(pin) },
    ]);
  } else {
    // mid-point model: c = bore - k*(OD - ribTip) - pin
    const iMid = Math.max(0, tmid(b.od) - ribTipDiameter);
    const nominal = tmid(b.bore) - k * iMid - tmid(pin);
    runningClearance = stack(nominal, [
      { name: "Bushing bore (as supplied)", halfRange: thalf(b.bore) },
      { name: "Pin diameter", halfRange: thalf(pin) },
      { name: "Bushing OD -> bore closure", halfRange: k * thalf(b.od) },
      { name: "Printed rib/pocket diameter -> closure", halfRange: k * proc.holeTol },
    ]);
    boreAfterPress = { min: tmin(b.bore) - closure, max: tmax(b.bore) - k * Math.max(0, interferenceMin) };
  }

  const slipHoleNominal = tmax(pin) + (proc.slipFit[0] + proc.slipFit[1]) / 2;
  const slipClearance = stack(slipHoleNominal - tmid(pin), [
    { name: "Printed hole diameter", halfRange: proc.holeTol },
    { name: "Pin diameter", halfRange: thalf(pin) },
  ]);
  const comp = proc.holeCompXY;
  return {
    pocketBoreNominal,
    pocketBoreModeled: pocketBoreNominal + comp,
    ribTipDiameter,
    ribTipModeled: ribTipDiameter + comp,
    ribContactFraction,
    interferenceMax,
    interferenceMin,
    closure,
    boreAfterPress,
    runningClearance,
    ream: hw.ream.enabled,
    slipHoleNominal,
    slipHoleModeled: slipHoleNominal + comp,
    slipClearance,
    pinPressHole: pin.nominal - proc.pinPress + comp,
    capBore: b.od.nominal + comp,
  };
}

/** Snap a required pin length range to the stocked lengths: the largest stock length inside [lo, hi]. */
export function snapPinLength(lengths: number[], lo: number, hi: number, prefer: "max" | "closest" = "max", ideal = hi) {
  const ok = lengths.filter((L) => L >= lo - 1e-9 && L <= hi + 1e-9).sort((a, b) => a - b);
  if (ok.length === 0) return null;
  if (prefer === "max") return ok[ok.length - 1];
  return ok.reduce((best, L) => (Math.abs(L - ideal) < Math.abs(best - ideal) ? L : best), ok[0]);
}
