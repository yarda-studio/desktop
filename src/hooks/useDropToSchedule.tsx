import { useCallback, useEffect, useRef } from "react";

export type DropZone = "schedule" | "plan";

export interface DragItemPayload<T> {
  item: T;
  label: string;
  icon: string;
}

export interface UseDropToScheduleOptions {
  /** Fires once when the pointer moves past the drag threshold. */
  onDragStart?: () => void;
  /** Fires when an active drag finishes or is cancelled. */
  onDragEnd?: () => void;
}

interface PendingDrag<T> extends DragItemPayload<T> {
  startX: number;
  startY: number;
  active: boolean;
  zone: DropZone | null;
}

interface CachedDropZone {
  zone: DropZone;
  el: HTMLElement;
  rect: DOMRect;
}

interface GhostSnapshot {
  active: boolean;
  label: string;
  icon: string;
  x: number;
  y: number;
  zone: DropZone | null;
}

type GhostListener = (snapshot: GhostSnapshot) => void;

export interface DragController {
  subscribe: (listener: GhostListener) => () => void;
  getSnapshot: () => GhostSnapshot;
}

const DRAG_THRESHOLD = 5;
const CLICK_SUPPRESS_MS = 120;

const IDLE_SNAPSHOT: GhostSnapshot = {
  active: false,
  label: "",
  icon: "",
  x: 0,
  y: 0,
  zone: null,
};

function findScrollParent(start: HTMLElement | null): HTMLElement | null {
  let el = start?.parentElement ?? null;
  while (el) {
    const { overflowY } = window.getComputedStyle(el);
    if ((overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") && el.scrollHeight > el.clientHeight) {
      return el;
    }
    el = el.parentElement;
  }
  return null;
}

function cacheDropZones(): CachedDropZone[] {
  const zones: CachedDropZone[] = [];
  for (const el of document.querySelectorAll<HTMLElement>("[data-drop-zone]")) {
    const zone = el.dataset.dropZone;
    if (zone !== "schedule" && zone !== "plan") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    zones.push({ zone, el, rect });
  }
  return zones;
}

function hitTestCachedZones(zones: CachedDropZone[], x: number, y: number): CachedDropZone | null {
  for (let i = zones.length - 1; i >= 0; i--) {
    const entry = zones[i];
    const { left, right, top, bottom } = entry.rect;
    if (x >= left && x <= right && y >= top && y <= bottom) {
      return entry;
    }
  }
  return null;
}

/**
 * Pointer-based drag-and-drop from library rows (songs, slides, verses) onto
 * the Schedule / Plan pane.
 *
 * Runs entirely through refs and imperative DOM updates so moving the pointer
 * causes ZERO React re-renders in large parent views (like LiveShowRunner),
 * uses cached drop-zone rects instead of `elementsFromPoint` per pixel, and
 * moves the ghost via GPU-composited `translate3d`.
 */
export function useDropToSchedule<T>(
  onDrop: (item: T, zone: DropZone) => void,
  options?: UseDropToScheduleOptions,
) {
  const pendingRef = useRef<PendingDrag<T> | null>(null);
  const dropZonesRef = useRef<CachedDropZone[]>([]);
  const hoveredElRef = useRef<HTMLElement | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const isDraggingRef = useRef(false);
  const savedBodyStylesRef = useRef<{ cursor: string; userSelect: string; webkitUserSelect: string } | null>(null);
  const cleanupListenersRef = useRef<(() => void) | null>(null);

  const onDropRef = useRef(onDrop);
  onDropRef.current = onDrop;
  const onDragStartRef = useRef(options?.onDragStart);
  onDragStartRef.current = options?.onDragStart;
  const onDragEndRef = useRef(options?.onDragEnd);
  onDragEndRef.current = options?.onDragEnd;

  const snapshotRef = useRef<GhostSnapshot>(IDLE_SNAPSHOT);
  const listenersRef = useRef(new Set<GhostListener>());

  const emitGhost = useCallback((next: GhostSnapshot) => {
    snapshotRef.current = next;
    for (const listener of listenersRef.current) {
      listener(next);
    }
  }, []);

  const controllerRef = useRef<DragController>({
    subscribe(listener) {
      listenersRef.current.add(listener);
      listener(snapshotRef.current);
      return () => {
        listenersRef.current.delete(listener);
      };
    },
    getSnapshot() {
      return snapshotRef.current;
    },
  });

  const setHoveredEl = useCallback((el: HTMLElement | null) => {
    if (hoveredElRef.current === el) return;
    hoveredElRef.current?.removeAttribute("data-drop-active");
    hoveredElRef.current = el;
    el?.setAttribute("data-drop-active", "true");
  }, []);

  const restoreBodyStyles = useCallback(() => {
    const saved = savedBodyStylesRef.current;
    if (!saved) return;
    savedBodyStylesRef.current = null;
    document.body.style.cursor = saved.cursor;
    document.body.style.userSelect = saved.userSelect;
    (document.body.style as CSSStyleDeclaration & { webkitUserSelect?: string }).webkitUserSelect = saved.webkitUserSelect;
  }, []);

  const clearDrag = useCallback(() => {
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    pendingRef.current = null;
    dropZonesRef.current = [];
    const wasDragging = isDraggingRef.current;
    isDraggingRef.current = false;
    setHoveredEl(null);
    restoreBodyStyles();
    if (snapshotRef.current.active) {
      emitGhost(IDLE_SNAPSHOT);
    }
    if (wasDragging) {
      onDragEndRef.current?.();
    }
  }, [emitGhost, restoreBodyStyles, setHoveredEl]);

  const startDrag = useCallback((e: React.PointerEvent, payload: DragItemPayload<T>) => {
    if (e.button !== 0 || e.altKey || e.shiftKey || e.metaKey || e.ctrlKey) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("button, input, select, textarea, a, [data-no-drag]")) return;

    // Clean up any previous unfinished pointer tracking.
    cleanupListenersRef.current?.();
    cleanupListenersRef.current = null;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
      suppressClickRef.current = false;
    }

    const scroller = findScrollParent(e.currentTarget as HTMLElement | null);
    let lockedScrollTop = scroller ? scroller.scrollTop : 0;
    let lastWheelAt = 0;

    pendingRef.current = {
      ...payload,
      startX: e.clientX,
      startY: e.clientY,
      active: false,
      zone: null,
    };

    const enforceScrollLock = () => {
      if (!scroller || !pendingRef.current?.active) return;
      if (performance.now() - lastWheelAt < 180) {
        lockedScrollTop = scroller.scrollTop;
        return;
      }
      if (scroller.scrollTop !== lockedScrollTop) {
        scroller.scrollTop = lockedScrollTop;
      }
    };

    const onWheel = () => {
      lastWheelAt = performance.now();
    };

    const onSelectStart = (ev: Event) => {
      ev.preventDefault();
    };

    const onNativeDragStart = (ev: DragEvent) => {
      ev.preventDefault();
    };

    const onMove = (ev: PointerEvent) => {
      const cur = pendingRef.current;
      if (!cur) return;

      if (!cur.active) {
        if (Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY) <= DRAG_THRESHOLD) {
          return;
        }
        cur.active = true;
        isDraggingRef.current = true;
        dropZonesRef.current = cacheDropZones();
        window.getSelection()?.removeAllRanges();
        const bodyStyle = document.body.style as CSSStyleDeclaration & { webkitUserSelect?: string };
        savedBodyStylesRef.current = {
          cursor: bodyStyle.cursor,
          userSelect: bodyStyle.userSelect,
          webkitUserSelect: bodyStyle.webkitUserSelect ?? "",
        };
        bodyStyle.cursor = "grabbing";
        bodyStyle.userSelect = "none";
        bodyStyle.webkitUserSelect = "none";
        enforceScrollLock();
        onDragStartRef.current?.();
      }

      ev.preventDefault();
      enforceScrollLock();
      const hit = hitTestCachedZones(dropZonesRef.current, ev.clientX, ev.clientY);
      const nextZone = hit?.zone ?? null;
      cur.zone = nextZone;
      setHoveredEl(hit?.el ?? null);
      emitGhost({
        active: true,
        label: cur.label,
        icon: cur.icon,
        x: ev.clientX,
        y: ev.clientY,
        zone: nextZone,
      });
    };

    const onUp = (ev: PointerEvent) => {
      const cur = pendingRef.current;
      const hit = cur?.active
        ? hitTestCachedZones(dropZonesRef.current, ev.clientX, ev.clientY)
        : null;
      const wasActive = Boolean(cur?.active);
      if (wasActive) enforceScrollLock();
      clearDrag();
      if (wasActive) {
        suppressClickRef.current = true;
        suppressTimerRef.current = window.setTimeout(() => {
          suppressClickRef.current = false;
          suppressTimerRef.current = null;
        }, CLICK_SUPPRESS_MS);
        if (cur && hit) {
          onDropRef.current(cur.item, hit.zone);
        }
      }
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        clearDrag();
      }
    };

    const onResize = () => {
      if (pendingRef.current?.active) {
        dropZonesRef.current = cacheDropZones();
      }
    };

    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("selectstart", onSelectStart, { capture: true });
    window.addEventListener("dragstart", onNativeDragStart, { capture: true });
    if (scroller) {
      scroller.addEventListener("scroll", enforceScrollLock, { passive: true });
      scroller.addEventListener("wheel", onWheel, { passive: true });
    }
    cleanupListenersRef.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("selectstart", onSelectStart, { capture: true });
      window.removeEventListener("dragstart", onNativeDragStart, { capture: true });
      if (scroller) {
        scroller.removeEventListener("scroll", enforceScrollLock);
        scroller.removeEventListener("wheel", onWheel);
      }
    };
  }, [clearDrag, emitGhost, setHoveredEl]);

  useEffect(() => {
    return () => {
      clearDrag();
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
    };
  }, [clearDrag]);

  return {
    drag: controllerRef.current,
    startDrag,
    suppressClickRef,
    isDraggingRef,
  };
}

function zoneActionText(zone: DropZone | null): string {
  if (zone === "plan") return "→ Drop to add to plan";
  if (zone === "schedule") return "→ Drop to add to schedule";
  return "· Drag to schedule";
}

/**
 * Lightweight GPU-composited drag preview. Subscribes directly to the drag
 * controller and updates DOM style/text imperatively so dragging runs at full
 * display refresh rate with zero React re-renders.
 */
export function DragGhost({ drag }: { drag: DragController }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const iconRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const actionRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let wasActive = false;
    let prevLabel = "";
    let prevIcon = "";
    let prevZone: DropZone | null | undefined = undefined;

    return drag.subscribe((snap) => {
      const root = rootRef.current;
      if (!root) return;
      if (!snap.active) {
        if (wasActive) {
          root.style.display = "none";
          wasActive = false;
          prevZone = undefined;
        }
        return;
      }
      if (!wasActive) {
        root.style.display = "flex";
        wasActive = true;
      }
      root.style.transform = `translate3d(${snap.x + 14}px, ${snap.y + 14}px, 0)`;

      if (snap.icon !== prevIcon && iconRef.current) {
        iconRef.current.textContent = snap.icon;
        prevIcon = snap.icon;
      }
      if (snap.label !== prevLabel && labelRef.current) {
        labelRef.current.textContent = snap.label;
        prevLabel = snap.label;
      }
      if (snap.zone !== prevZone && actionRef.current) {
        actionRef.current.textContent = zoneActionText(snap.zone);
        actionRef.current.className = snap.zone
          ? "shrink-0 text-primary font-medium"
          : "shrink-0 text-on-surface-variant";
        prevZone = snap.zone;
      }
    });
  }, [drag]);

  return (
    <div
      ref={rootRef}
      style={{ display: "none", left: 0, top: 0, willChange: "transform" }}
      className="fixed z-[80] pointer-events-none bg-surface-container-highest rounded-xl border border-primary/60 shadow-xl px-3 py-1.5 items-center gap-2 max-w-[320px] font-body-ui text-[12px] text-on-surface"
    >
      <span ref={iconRef} className="material-symbols-outlined !text-[16px] text-primary shrink-0" aria-hidden="true" />
      <span ref={labelRef} className="font-bold truncate" />
      <span ref={actionRef} className="shrink-0 text-on-surface-variant" />
    </div>
  );
}
