/**
 * The Windows web view keeps a browser's own shortcuts and page menu: F5 or
 * Ctrl+R would reload the console in the middle of a service. This turns them
 * off. Yarda's own shortcuts on the same keys still run, because only the
 * browser's default action is cancelled.
 */

type Keys = Pick<KeyboardEvent, "key" | "ctrlKey" | "altKey" | "metaKey">;

/** Find again, reload and caret browsing. */
const FUNCTION_KEYS = new Set(["F3", "F5", "F7"]);
/** With Ctrl: find, find again, downloads, print, reload, save page and view source. */
const CTRL_KEYS = new Set(["f", "g", "j", "p", "r", "s", "u"]);

/** Whether the browser itself would act on this key press. Copy, paste, undo and select all are left alone. */
export function isBrowserShortcut(e: Keys): boolean {
  if (FUNCTION_KEYS.has(e.key)) return true;
  // Ctrl+Alt is how AltGr arrives, which types characters on many keyboards.
  return e.ctrlKey && !e.altKey && !e.metaKey && CTRL_KEYS.has(e.key.toLowerCase());
}

/** The page menu offers Refresh and Print. Text fields and selected text keep theirs, for copy and paste. */
function keepsMenu(target: EventTarget | null): boolean {
  if (target instanceof Element && target.closest("input, textarea, [contenteditable]:not([contenteditable='false'])")) return true;
  return !!window.getSelection()?.toString();
}

export function blockBrowserShortcuts() {
  window.addEventListener("keydown", (e) => { if (isBrowserShortcut(e)) e.preventDefault(); }, true);
  window.addEventListener("contextmenu", (e) => { if (!keepsMenu(e.target)) e.preventDefault(); }, true);
}
