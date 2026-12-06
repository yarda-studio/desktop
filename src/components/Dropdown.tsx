import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface DropdownOption<T extends string | number = string> {
  value: T;
  label: string;
  description?: string;
  icon?: string;
  disabled?: boolean;
}

export interface DropdownProps<T extends string | number = string> {
  value: T;
  onChange: (value: T) => void;
  options: readonly DropdownOption<T>[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  menuClassName?: string;
  align?: "left" | "right";
  /** "field" matches .field-input; "compact" fits dense tables and inline toolbars. */
  size?: "field" | "compact";
}

/**
 * Unified, cross-platform dropdown menu rendered in a portal so it looks and
 * behaves identically on Windows and macOS (never falls back to OS-native
 * <select> popups and never clips inside scrollable panels or dialogs).
 */
export default function Dropdown<T extends string | number = string>({
  value,
  onChange,
  options,
  placeholder = "Select…",
  disabled = false,
  ariaLabel,
  id,
  className = "",
  menuClassName = "",
  align = "left",
  size = "field",
}: DropdownProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [pos, setPos] = useState<{
    left?: number;
    right?: number;
    top?: number;
    bottom?: number;
    minWidth: number;
    maxWidth: number;
    maxHeight: number;
    openUp: boolean;
  } | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const typeBufferRef = useRef("");
  const typeTimerRef = useRef<number | null>(null);

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : undefined;

  useEffect(() => () => {
    if (typeTimerRef.current !== null) window.clearTimeout(typeTimerRef.current);
  }, []);

  function updatePosition() {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const spaceBelow = window.innerHeight - rect.bottom - pad;
    const spaceAbove = rect.top - pad;
    const openUp = spaceBelow < 180 && spaceAbove > spaceBelow;
    const maxHeight = Math.min(280, Math.max(110, openUp ? spaceAbove : spaceBelow));
    const maxWidth = Math.max(160, window.innerWidth - pad * 2);

    if (align === "right") {
      const right = Math.max(pad, window.innerWidth - rect.right);
      setPos({
        right,
        ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        minWidth: rect.width,
        maxWidth,
        maxHeight,
        openUp,
      });
    } else {
      const left = Math.min(Math.max(pad, rect.left), Math.max(pad, window.innerWidth - Math.max(rect.width, 180) - pad));
      setPos({
        left,
        ...(openUp ? { bottom: window.innerHeight - rect.top + 4 } : { top: rect.bottom + 4 }),
        minWidth: rect.width,
        maxWidth,
        maxHeight,
        openUp,
      });
    }
  }

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    setActiveIndex(selectedIndex >= 0 ? selectedIndex : 0);
    updatePosition();
    const onScrollOrResize = (e: Event) => {
      if (e.type === "scroll" && menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return;
      }
      updatePosition();
    };
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !menuRef.current) return;
    const item = menuRef.current.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`);
    item?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  function stepActive(delta: 1 | -1) {
    if (options.length === 0) return;
    let next = activeIndex;
    for (let i = 0; i < options.length; i++) {
      next = (next + delta + options.length) % options.length;
      if (!options[next].disabled) {
        setActiveIndex(next);
        return;
      }
    }
  }

  function pickOption(opt: DropdownOption<T>) {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      else stepActive(1);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else stepActive(-1);
      return;
    }
    if (e.key === "Home" && open) {
      e.preventDefault();
      const first = options.findIndex((o) => !o.disabled);
      if (first >= 0) setActiveIndex(first);
      return;
    }
    if (e.key === "End" && open) {
      e.preventDefault();
      for (let i = options.length - 1; i >= 0; i--) {
        if (!options[i].disabled) {
          setActiveIndex(i);
          break;
        }
      }
      return;
    }
    if (e.key === "Tab" && open) {
      // Let focus move on, and don't leave a floating menu behind.
      setOpen(false);
      return;
    }
    if (e.key === "Enter" && open) {
      e.preventDefault();
      const opt = options[activeIndex];
      if (opt) pickOption(opt);
      return;
    }
    if (e.key === " ") {
      // Handled on keydown (with keyup suppressed below) so some webviews don't
      // also fire a click on keyup and re-toggle the menu.
      e.preventDefault();
      if (open) {
        const opt = options[activeIndex];
        if (opt) pickOption(opt);
      } else {
        setOpen(true);
      }
      return;
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      typeBufferRef.current += e.key.toLowerCase();
      if (typeTimerRef.current !== null) window.clearTimeout(typeTimerRef.current);
      typeTimerRef.current = window.setTimeout(() => {
        typeBufferRef.current = "";
      }, 500);
      const q = typeBufferRef.current;
      const match = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(q));
      if (match >= 0) {
        if (open) setActiveIndex(match);
        else onChange(options[match].value);
      }
    }
  }

  const sizeClass =
    size === "compact"
      ? "h-7 px-2 rounded-md text-[12px] gap-1"
      : "h-9 px-3 rounded-md text-[13px] gap-2";

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && options.length > 0 ? `${listId}-opt-${activeIndex}` : undefined}
        aria-label={ariaLabel}
        onClick={() => !disabled && setOpen((v) => !v)}
        onKeyDown={onTriggerKeyDown}
        onKeyUp={(e) => { if (e.key === " ") e.preventDefault(); }}
        className={`w-full flex items-center justify-between text-left font-body-ui text-on-surface outline-none field transition-colors disabled:opacity-45 disabled:cursor-not-allowed ${sizeClass} ${
          open ? "border-primary/50 ring-2 ring-primary/20" : ""
        } ${className}`}
      >
        <span className="min-w-0 flex-1 flex items-center gap-1.5 truncate">
          {selected?.icon && (
            <span className="material-symbols-outlined !text-[15px] text-on-surface-variant shrink-0" aria-hidden="true">
              {selected.icon}
            </span>
          )}
          <span className={`truncate ${selected ? "text-on-surface" : "text-on-surface-variant"}`}>
            {selected?.label ?? placeholder}
          </span>
        </span>
        <span
          className={`material-symbols-outlined !text-[16px] text-on-surface-variant shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
          aria-hidden="true"
        >
          expand_more
        </span>
      </button>

      {open &&
        pos &&
        createPortal(
          <div
            ref={menuRef}
            id={listId}
            role="listbox"
            data-dropdown-portal="true"
            aria-label={ariaLabel}
            style={{
              position: "fixed",
              left: pos.left,
              right: pos.right,
              top: pos.top,
              bottom: pos.bottom,
              minWidth: pos.minWidth,
              maxWidth: pos.maxWidth,
              maxHeight: pos.maxHeight,
              transformOrigin: pos.openUp
                ? (align === "right" ? "bottom right" : "bottom left")
                : (align === "right" ? "top right" : "top left"),
            }}
            className={`z-[220] glass glass-strong rounded-xl border border-outline-variant/80 shadow-xl py-1 overflow-y-auto motion-pop ${menuClassName}`}
          >
            {options.map((opt, idx) => {
              const isSelected = opt.value === value;
              const isActive = idx === activeIndex;
              return (
                <button
                  key={`${String(opt.value)}-${idx}`}
                  type="button"
                  role="option"
                  id={`${listId}-opt-${idx}`}
                  data-idx={idx}
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pickOption(opt);
                  }}
                  className={`w-full flex items-center gap-2 text-left transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                    size === "compact" ? "px-2.5 py-1.5 text-[12px]" : "px-3 py-2 text-[13px]"
                  } font-body-ui ${
                    isSelected
                      ? "bg-secondary-container text-on-secondary-container font-medium"
                      : isActive
                        ? "bg-surface-container-high text-on-surface"
                        : "text-on-surface hover:bg-surface-container-low"
                  }`}
                >
                  {opt.icon && (
                    <span className="material-symbols-outlined !text-[16px] text-on-surface-variant shrink-0" aria-hidden="true">
                      {opt.icon}
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.description && (
                      <span className="block text-[11px] text-on-surface-variant truncate">{opt.description}</span>
                    )}
                  </span>
                  {isSelected && (
                    <span className="material-symbols-outlined !text-[15px] text-primary shrink-0" aria-hidden="true">
                      check
                    </span>
                  )}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
