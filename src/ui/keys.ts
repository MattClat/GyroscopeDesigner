// Which key presses belong to the focused control and which are app shortcuts.

const NOT_TEXT = new Set(["range", "checkbox", "radio", "color", "button", "file"]);

/** Typing text: every shortcut, undo included, is left to the field. */
export function inTextField(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  if (!el) return false;
  if (el.tagName === "INPUT") return !NOT_TEXT.has((el as HTMLInputElement).type);
  return el.tagName === "TEXTAREA" || el.isContentEditable === true;
}

/** Any form control, sliders and dropdowns included: they use plain letters, digits and arrows themselves. */
export function inControl(e: KeyboardEvent): boolean {
  const tag = (e.target as HTMLElement | null)?.tagName;
  return inTextField(e) || tag === "INPUT" || tag === "SELECT";
}
