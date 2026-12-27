import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { normalizeRichLines, richTextToEditableHtml, serializeRuns, type RichStyle, type TextRun } from "./richText";

export interface RichLyricBlockHandle {
  focus: (plainOffset?: number) => void;
  applyFormat: (style: RichStyle) => void;
  getFormats: () => { italic: boolean; underline: boolean };
}

interface Props {
  value: string;
  placeholder?: string;
  minRows?: number;
  onChange: (nextValue: string) => void;
  onFocus?: () => void;
  onFormatChange?: () => void;
  onSplitSlide?: (plainStart: number, plainEnd: number) => void;
  onSplitSection?: (plainStart: number, plainEnd: number) => void;
  onBackspaceAtStart?: () => boolean;
  onArrowUpAtStart?: () => boolean;
  onArrowDownAtEnd?: () => boolean;
  onSmartPaste?: (plainText: string, allSelected: boolean) => boolean;
}

const BLOCK_TAGS = new Set(["DIV", "P", "LI", "BLOCKQUOTE", "SECTION", "H1", "H2", "H3", "H4", "H5", "H6"]);

function styleFromElement(el: HTMLElement, inherited: { italic: boolean; underline: boolean }) {
  const tag = el.tagName;
  const css = el.style;
  return {
    italic:
      inherited.italic ||
      tag === "I" ||
      tag === "EM" ||
      css.fontStyle === "italic" ||
      css.fontStyle === "oblique",
    underline:
      inherited.underline ||
      tag === "U" ||
      css.textDecoration.includes("underline") ||
      css.textDecorationLine.includes("underline"),
  };
}

function collectLines(root: HTMLElement): TextRun[][] {
  const lines: TextRun[][] = [];
  let current: TextRun[] = [];
  let hasInlineOnRoot = false;

  function flushCurrent() {
    lines.push(current);
    current = [];
  }

  function walkInline(node: Node, style: { italic: boolean; underline: boolean }, isDirectBlockChild: boolean) {
    if (node.nodeType === Node.TEXT_NODE) {
      const txt = (node.nodeValue ?? "").replace(/\u200B/g, "").replace(/\r/g, "");
      if (txt) {
        const parts = txt.split("\n");
        for (let i = 0; i < parts.length; i++) {
          if (i > 0) flushCurrent();
          if (parts[i]) {
            current.push({
              text: parts[i],
              ...(style.italic ? { italic: true } : {}),
              ...(style.underline ? { underline: true } : {}),
            });
          }
        }
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;

    if (el.tagName === "BR") {
      // A lone/trailing <br> inside an otherwise empty or finished line div is browser filler, not an extra newline.
      if (isDirectBlockChild && el === el.parentElement?.lastChild) {
        return;
      }
      flushCurrent();
      return;
    }

    if (BLOCK_TAGS.has(el.tagName)) {
      if (current.length > 0 || hasInlineOnRoot) {
        flushCurrent();
        hasInlineOnRoot = false;
      }
      const nextStyle = styleFromElement(el, style);
      const subLines = collectBlockElementLines(el, nextStyle);
      for (const l of subLines) lines.push(l);
      return;
    }

    const nextStyle = styleFromElement(el, style);
    for (const child of Array.from(el.childNodes)) {
      walkInline(child, nextStyle, false);
    }
  }

  function collectBlockElementLines(blockEl: HTMLElement, style: { italic: boolean; underline: boolean }): TextRun[][] {
    const savedLinesLen = lines.length;
    const savedCurrent = current;
    current = [];
    for (const child of Array.from(blockEl.childNodes)) {
      walkInline(child, style, true);
    }
    lines.push(current);
    const extracted = lines.splice(savedLinesLen);
    current = savedCurrent;
    return extracted;
  }

  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((child as HTMLElement).tagName)) {
      if (hasInlineOnRoot) {
        flushCurrent();
        hasInlineOnRoot = false;
      }
      const nextStyle = styleFromElement(child as HTMLElement, { italic: false, underline: false });
      for (const l of collectBlockElementLines(child as HTMLElement, nextStyle)) lines.push(l);
    } else {
      hasInlineOnRoot = true;
      walkInline(child, { italic: false, underline: false }, false);
    }
  }

  if (hasInlineOnRoot || lines.length === 0) {
    lines.push(current);
  }
  return lines;
}

function serializeEditable(root: HTMLElement): string {
  const lines = collectLines(root);
  return normalizeRichLines(lines.map(serializeRuns).join("\n"));
}

interface DomSegment {
  kind: "text" | "newline" | "empty-line";
  node: Node;
  plainStart: number;
  plainEnd: number;
}

function buildDomMap(root: HTMLElement): { segments: DomSegment[]; totalLength: number } {
  const segments: DomSegment[] = [];
  let pos = 0;
  let lineCount = 0;

  function addNewlineBeforeLine(anchor: Node) {
    if (lineCount > 0) {
      segments.push({ kind: "newline", node: anchor, plainStart: pos, plainEnd: pos + 1 });
      pos += 1;
    }
    lineCount += 1;
  }

  function walkBlockContent(container: HTMLElement) {
    let lineHasText = false;
    function visit(node: Node, isDirectBlockChild: boolean) {
      if (node.nodeType === Node.TEXT_NODE) {
        const len = (node.nodeValue ?? "").replace(/\u200B/g, "").replace(/\r/g, "").length;
        if (len > 0) lineHasText = true;
        segments.push({ kind: "text", node, plainStart: pos, plainEnd: pos + len });
        pos += len;
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const el = node as HTMLElement;
      if (el.tagName === "BR") {
        if (isDirectBlockChild && el === el.parentElement?.lastChild) return;
        addNewlineBeforeLine(el);
        lineHasText = false;
        return;
      }
      if (BLOCK_TAGS.has(el.tagName)) {
        addNewlineBeforeLine(el);
        walkBlockContent(el);
        return;
      }
      for (const c of Array.from(el.childNodes)) visit(c, false);
    }

    for (const c of Array.from(container.childNodes)) visit(c, true);
    if (!lineHasText) {
      segments.push({ kind: "empty-line", node: container, plainStart: pos, plainEnd: pos });
    }
  }

  let hasTopInline = false;
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has((child as HTMLElement).tagName)) {
      hasTopInline = false;
      addNewlineBeforeLine(child);
      walkBlockContent(child as HTMLElement);
    } else {
      if (!hasTopInline) {
        hasTopInline = true;
        addNewlineBeforeLine(child);
      }
      if (child.nodeType === Node.TEXT_NODE) {
        const len = (child.nodeValue ?? "").replace(/\u200B/g, "").replace(/\r/g, "").length;
        segments.push({ kind: "text", node: child, plainStart: pos, plainEnd: pos + len });
        pos += len;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (el.tagName === "BR") {
          if (el !== root.lastChild) {
            addNewlineBeforeLine(el);
          }
        } else {
          walkBlockContent(el);
        }
      }
    }
  }

  return { segments, totalLength: pos };
}

function resolveDomPoint(root: HTMLElement, container: Node, offset: number): number {
  const { segments, totalLength } = buildDomMap(root);

  if (container.nodeType === Node.TEXT_NODE) {
    const seg = segments.find((s) => s.kind === "text" && s.node === container);
    if (seg) return Math.min(seg.plainEnd, seg.plainStart + offset);
  }

  if (container === root && offset === 0) return 0;

  // For element containers, compare boundary point before/after children.
  const targetNode =
    container.nodeType === Node.ELEMENT_NODE && offset < container.childNodes.length
      ? container.childNodes[offset]
      : null;

  if (targetNode) {
    for (const seg of segments) {
      if (seg.node === targetNode || targetNode.contains(seg.node)) {
        return seg.plainStart;
      }
      if (targetNode.compareDocumentPosition(seg.node) & Node.DOCUMENT_POSITION_FOLLOWING) {
        return seg.plainStart;
      }
    }
  } else {
    // At end of element container: find last segment inside container.
    let lastInside: DomSegment | null = null;
    for (const seg of segments) {
      if (container === seg.node || container.contains(seg.node)) {
        lastInside = seg;
      }
    }
    if (lastInside) return lastInside.plainEnd;
  }

  return totalLength;
}

function getPlainSelection(root: HTMLElement): { start: number; end: number; length: number } {
  const { totalLength } = buildDomMap(root);
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return { start: 0, end: 0, length: totalLength };
  const range = sel.getRangeAt(0);
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return { start: 0, end: 0, length: totalLength };
  }
  const a = resolveDomPoint(root, range.startContainer, range.startOffset);
  const b = resolveDomPoint(root, range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b), length: totalLength };
}

function setPlainSelection(root: HTMLElement, startOffset: number, endOffset = startOffset) {
  const { segments, totalLength } = buildDomMap(root);
  const clampedStart = Math.max(0, Math.min(totalLength, startOffset));
  const clampedEnd = Math.max(clampedStart, Math.min(totalLength, endOffset));

  function toPoint(target: number): { node: Node; offset: number } {
    for (const seg of segments) {
      if (seg.kind === "text" && target >= seg.plainStart && target <= seg.plainEnd) {
        return { node: seg.node, offset: target - seg.plainStart };
      }
      if (seg.kind === "empty-line" && target === seg.plainStart) {
        return { node: seg.node, offset: 0 };
      }
    }
    const lastText = [...segments].reverse().find((s) => s.kind === "text");
    if (lastText) return { node: lastText.node, offset: lastText.plainEnd - lastText.plainStart };
    return { node: root.firstElementChild ?? root, offset: 0 };
  }

  const startPt = toPoint(clampedStart);
  const endPt = toPoint(clampedEnd);
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.setStart(startPt.node, startPt.offset);
  range.setEnd(endPt.node, endPt.offset);
  sel.removeAllRanges();
  sel.addRange(range);
}

function readActiveFormats(root: HTMLElement | null): { italic: boolean; underline: boolean } {
  if (!root) return { italic: false, underline: false };
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !root.contains(sel.anchorNode)) {
    return { italic: false, underline: false };
  }
  let italic = false;
  let underline = false;
  try {
    italic = document.queryCommandState("italic");
    underline = document.queryCommandState("underline");
  } catch {
    // Fallback below inspects DOM ancestry.
  }
  let cur: Node | null = sel.anchorNode;
  while (cur && cur !== root) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const s = styleFromElement(cur as HTMLElement, { italic, underline });
      italic = s.italic;
      underline = s.underline;
    }
    cur = cur.parentNode;
  }
  return { italic, underline };
}

/**
 * Editable lyric slide block supporting inline italic and underline formatting
 * while staying synchronized with plain-string `<i>` / `<u>` storage.
 */
const RichLyricBlock = forwardRef<RichLyricBlockHandle, Props>(function RichLyricBlock(
  {
    value,
    placeholder,
    minRows = 2,
    onChange,
    onFocus,
    onFormatChange,
    onSplitSlide,
    onSplitSection,
    onBackspaceAtStart,
    onArrowUpAtStart,
    onArrowDownAtEnd,
    onSmartPaste,
  },
  ref,
) {
  const editorRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    if (serializeEditable(el) !== normalizeRichLines(value)) {
      const wasFocused = document.activeElement === el;
      const prevSel = wasFocused ? getPlainSelection(el) : null;
      el.innerHTML = richTextToEditableHtml(value);
      if (wasFocused && prevSel) {
        setPlainSelection(el, prevSel.start, prevSel.end);
      }
    }
  }, [value]);

  function syncFromDom() {
    const el = editorRef.current;
    if (!el) return;
    const next = serializeEditable(el);
    if (next !== normalizeRichLines(value)) {
      onChange(next);
    }
    onFormatChange?.();
  }

  function applyFormat(style: RichStyle) {
    const el = editorRef.current;
    if (!el) return;
    if (document.activeElement !== el) el.focus();
    document.execCommand(style, false);
    syncFromDom();
  }

  useImperativeHandle(
    ref,
    () => ({
      focus: (plainOffset = 0) => {
        const el = editorRef.current;
        if (!el) return;
        el.focus();
        const { length } = getPlainSelection(el);
        const pos = plainOffset < 0 ? length : Math.min(plainOffset, length);
        setPlainSelection(el, pos, pos);
        onFormatChange?.();
      },
      applyFormat,
      getFormats: () => readActiveFormats(editorRef.current),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [value],
  );

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const el = editorRef.current;
    if (!el) return;
    const mod = e.metaKey || e.ctrlKey;

    if (mod && !e.altKey && !e.shiftKey) {
      const k = e.key.toLowerCase();
      if (k === "i") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("italic");
        return;
      }
      if (k === "u") {
        e.preventDefault();
        e.stopPropagation();
        applyFormat("underline");
        return;
      }
    }

    if (e.key === "Enter" && mod && e.shiftKey && onSplitSection) {
      e.preventDefault();
      const { start, end } = getPlainSelection(el);
      onSplitSection(start, end);
      return;
    }

    if (e.key === "Enter" && mod && onSplitSlide) {
      e.preventDefault();
      const { start, end } = getPlainSelection(el);
      onSplitSlide(start, end);
      return;
    }

    const sel = getPlainSelection(el);
    const collapsed = sel.start === sel.end;

    if (e.key === "Backspace" && collapsed && sel.start === 0 && !mod && !e.altKey) {
      if (onBackspaceAtStart?.()) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "ArrowUp" && collapsed && sel.start === 0 && !e.shiftKey && !mod && !e.altKey) {
      if (onArrowUpAtStart?.()) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "ArrowDown" && collapsed && sel.start === sel.length && !e.shiftKey && !mod && !e.altKey) {
      if (onArrowDownAtEnd?.()) {
        e.preventDefault();
      }
    }
  }

  function onPaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const el = editorRef.current;
    if (!el) return;
    const raw = e.clipboardData?.getData("text/plain") ?? "";
    if (!raw) return;
    const sel = getPlainSelection(el);
    const allSelected = sel.start === 0 && sel.end === sel.length;
    if (onSmartPaste?.(raw, allSelected)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    document.execCommand("insertText", false, raw.replace(/\r\n?/g, "\n"));
    syncFromDom();
  }

  return (
    <div className="relative">
      {value === "" && placeholder && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-3.5 top-2 font-body-ui text-[14px] leading-relaxed text-on-surface-variant/65 select-none truncate"
        >
          {placeholder}
        </span>
      )}
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label="Slide lyrics"
        onInput={syncFromDom}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onFocus={() => {
          onFocus?.();
          onFormatChange?.();
        }}
        onMouseUp={() => onFormatChange?.()}
        onKeyUp={() => onFormatChange?.()}
        style={{ minHeight: `${minRows * 1.625 + 1}rem` }}
        className="w-full bg-transparent outline-none px-3.5 py-2 font-body-ui text-[14px] leading-relaxed text-on-surface whitespace-pre-wrap break-words [&_u]:underline [&_u]:underline-offset-[0.12em]"
      />
    </div>
  );
});

export default RichLyricBlock;
