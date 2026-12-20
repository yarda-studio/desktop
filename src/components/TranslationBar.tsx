import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useAppStore } from "../store/app";
import { api, type InstalledModule } from "../lib/tauri";

/** A chip that opens a clean, non-clipped list of installed Bibles. `allowNone` adds a "None" row. */
function ModuleChip({
  value, onPick, modules, title, placeholder, allowNone, icon, tone,
}: {
  value: string | null;
  onPick: (id: string | null) => void;
  modules: InstalledModule[];
  title: string;
  placeholder: string;
  allowNone?: boolean;
  icon?: string;
  tone: "primary" | "secondary";
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePos = () => {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const spaceBelow = window.innerHeight - r.bottom - 12;
      const spaceAbove = r.top - 12;
      const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
      const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - 236));
      setPos(
        openUp
          ? { left, bottom: window.innerHeight - r.top + 6, maxHeight: Math.min(260, Math.max(120, spaceAbove)) }
          : { left, top: r.bottom + 6, maxHeight: Math.min(260, Math.max(120, spaceBelow)) },
      );
    };
    updatePos();
    window.addEventListener("resize", updatePos);
    window.addEventListener("scroll", updatePos, true);
    return () => {
      window.removeEventListener("resize", updatePos);
      window.removeEventListener("scroll", updatePos, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={title}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`h-7 flex items-center gap-1 field px-2 rounded-lg font-metadata-mono text-[11.5px] font-bold hover:text-on-surface transition-colors ${
          open ? "border-primary/50 ring-2 ring-primary/20 text-on-surface" : ""
        } ${
          tone === "primary" ? "text-on-surface" : "text-secondary"
        }`}
      >
        {icon && <span className="material-symbols-outlined text-[14px]">{icon}</span>}
        <span>{value ?? placeholder}</span>
        <span
          className={`material-symbols-outlined text-[15px] text-on-surface-variant transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        >
          expand_more
        </span>
      </button>

      {open && modules.length > 0 && pos && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          style={{
            position: "fixed",
            left: pos.left,
            top: pos.top,
            bottom: pos.bottom,
            maxHeight: pos.maxHeight,
          }}
          className="z-[220] panel rounded-xl shadow-lg min-w-[210px] max-w-[280px] overflow-y-auto p-1 motion-pop"
        >
          {allowNone && value && (
            <button
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => { onPick(null); setOpen(false); }}
              className="w-full flex items-center gap-2 text-left px-2.5 py-1.5 rounded-lg font-body-ui text-[12.5px] text-secondary hover:bg-surface-container transition-colors"
            >
              <span className="material-symbols-outlined text-[15px] opacity-70">close</span>
              <span>None</span>
            </button>
          )}
          {modules.map((m) => {
            const selected = m.id === value;
            const subtitle = m.name && m.name !== m.id ? m.name : m.description;
            return (
              <button
                key={m.id}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => { onPick(m.id); setOpen(false); }}
                className={`w-full flex items-center justify-between gap-2.5 text-left px-2.5 py-1.5 rounded-lg transition-colors ${
                  selected
                    ? "row-selected text-primary"
                    : "text-on-surface hover:bg-surface-container"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className={`font-metadata-mono text-[12px] ${selected ? "font-bold text-primary" : "font-semibold text-on-surface"}`}>
                    {m.id}
                  </div>
                  {subtitle && subtitle !== m.id && (
                    <div className="font-body-ui text-[11px] text-on-surface-variant truncate">
                      {subtitle}
                    </div>
                  )}
                </div>
                {selected && (
                  <span className="material-symbols-outlined text-[16px] text-primary shrink-0" aria-hidden="true">
                    check
                  </span>
                )}
              </button>
            );
          })}
        </div>,
        document.body,
      )}
    </div>
  );
}

/**
 * The Live Show's translation controls: switch the main Bible, and turn on a
 * second one to show side by side on the output. Shares its state with the
 * Study sidebar, so a choice made in either place holds in both.
 */
export default function TranslationBar() {
  const primaryModule = useAppStore((s) => s.primaryModule);
  const setPrimaryModule = useAppStore((s) => s.setPrimaryModule);
  const parallelMode = useAppStore((s) => s.parallelMode);
  const setParallelMode = useAppStore((s) => s.setParallelMode);
  const parallelModule = useAppStore((s) => s.parallelModule);
  const setParallelModule = useAppStore((s) => s.setParallelModule);
  const modulesModalOpen = useAppStore((s) => s.modulesModalOpen);
  const [bibles, setBibles] = useState<InstalledModule[]>([]);

  useEffect(() => {
    api.listInstalledModules()
      .then((mods) => setBibles(mods.filter((m) => m.category === "Bible")))
      .catch(() => {});
  }, [modulesModalOpen]);

  return (
    <div data-tour="live-translations" className="flex items-center gap-1.5 shrink-0">
      <ModuleChip
        value={primaryModule}
        onPick={(id) => id && setPrimaryModule(id)}
        modules={bibles}
        title="Switch Bible translation"
        placeholder="No Bible"
        tone="primary"
      />
      <button
        type="button"
        onClick={() => setParallelMode(!parallelMode)}
        title={parallelMode ? "Turn off parallel verses" : "Show a second translation side by side"}
        aria-pressed={parallelMode}
        className={`p-1 rounded-lg ${parallelMode ? "ctl-active" : "ctl text-on-surface-variant"}`}
      >
        <span className="material-symbols-outlined text-[16px]">splitscreen</span>
      </button>
      {parallelMode && (
        <ModuleChip
          value={parallelModule}
          onPick={setParallelModule}
          modules={bibles}
          title="Switch parallel translation"
          placeholder="Pick parallel…"
          allowNone
          tone="secondary"
        />
      )}
    </div>
  );
}
