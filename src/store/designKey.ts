// Which parts of a design change the geometry. Immer keeps untouched branches as the same objects, so
// two versions of a design describe the same shapes when every geometry branch is the same reference.
import type { GyroDesign } from "../model/schema";

/** name / notes, colors, friction and expected loads, and DRC acknowledgements: no effect on any shape */
const NOT_GEOMETRY = new Set<keyof GyroDesign>(["meta", "appearance", "simulation", "drcOverrides"]);

/** True when a sweep result or CAD mesh made for `a` is still right for `b`. */
export function sameGeometry(a: GyroDesign | null, b: GyroDesign | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)] as (keyof GyroDesign)[]);
  for (const k of keys) if (!NOT_GEOMETRY.has(k) && a[k] !== b[k]) return false;
  return true;
}
