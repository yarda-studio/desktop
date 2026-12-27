import { forPlatform } from "../../lib/platform";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { songsApi, type Song, type SongSection } from "./api";
import { mergePastedSections, shouldAutoSplitPaste, stripOuterQuotes } from "./pasteParser";
import RichLyricBlock, { type RichLyricBlockHandle } from "./RichLyricBlock";
import { stripRichTags, type RichStyle } from "./richText";
import {
  cloneSection,
  newSection,
  SECTION_KINDS,
  sectionColor,
  sectionKind,
  splitBlocks,
  splitSlideInSection,
  splitTextToNewSection,
} from "./sections";
import { chunkLines } from "./slides";

export interface WordsPaneHandle {
  applyFormat: (style: RichStyle) => void;
}

const QUICK_KINDS = SECTION_KINDS.slice(0, 5); // Verse, Chorus, Title, Pre-Chorus, Bridge
const MORE_KINDS = SECTION_KINDS.slice(5); // Tag, Intro, Outro

const blockId = (key: string, blockIndex: number) => `${key}::${blockIndex}`;

/**
 * Section cards with joined intra-section slides (separated by blank lines)
 * and 1-click section creation.
 */
const WordsPane = forwardRef<WordsPaneHandle, {
  song: Song;
  onChange: (patch: Partial<Song>, undoKey?: string | null) => void;
  onFocusSection: (key: string, blockIndex?: number) => void;
  onFormatsChange?: (formats: { italic: boolean; underline: boolean }) => void;
  maxLines?: number;
  onPasteTab?: () => void;
}>(function WordsPane(
  { song, onChange, onFocusSection, onFormatsChange, maxLines = 4, onPasteTab },
  ref,
) {
  const sections = song.sections;
  const [menu, setMenu] = useState(false);
  const [sectionMenu, setSectionMenu] = useState<string | null>(null);
  const areas = useRef(new Map<string, RichLyricBlockHandle>());
  const activeBlockId = useRef<string | null>(null);
  const pendingFocus = useRef<{ id: string; offset: number } | null>(null);
  const menuWrap = useRef<HTMLDivElement>(null);
  const sectionMenuWrap = useRef<HTMLDivElement>(null);

  function notifyFormats() {
    if (!onFormatsChange) return;
    const handle = activeBlockId.current ? areas.current.get(activeBlockId.current) : null;
    onFormatsChange(handle ? handle.getFormats() : { italic: false, underline: false });
  }

  useEffect(() => {
    const onSelectionChange = () => notifyFormats();
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  });

  useImperativeHandle(ref, () => ({
    applyFormat: (style) => {
      let id = activeBlockId.current;
      if (!id || !areas.current.has(id)) {
        const first = sections[0];
        if (!first) return;
        id = blockId(first.key, 0);
        activeBlockId.current = id;
      }
      areas.current.get(id)?.applyFormat(style);
      notifyFormats();
    },
  }));

  useEffect(() => {
    if (!menu && !sectionMenu) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menu && !menuWrap.current?.contains(target)) setMenu(false);
      if (sectionMenu && !sectionMenuWrap.current?.contains(target)) setSectionMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        setSectionMenu(null);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, sectionMenu]);

  function setSections(next: SongSection[], arrangement = song.arrangement, undoKey: string | null = null) {
    const keys = new Set(next.map((s) => s.key));
    onChange({ sections: next, arrangement: arrangement.filter((k) => keys.has(k)) }, undoKey);
  }
  const patch = (i: number, p: Partial<SongSection>, undoKey: string | null = null) =>
    setSections(sections.map((s, j) => (j === i ? { ...s, ...p } : s)), song.arrangement, undoKey);

  function move(i: number, dir: -1 | 1) {
    const j = i + dir;
    if (j < 0 || j >= sections.length) return;
    const next = [...sections];
    [next[i], next[j]] = [next[j], next[i]];
    setSections(next);
  }

  useLayoutEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    const handle = areas.current.get(target.id);
    if (!handle) return;
    activeBlockId.current = target.id;
    handle.focus(target.offset);
  }, [sections]);

  const verse = SECTION_KINDS[0];

  function add(sec: SongSection) {
    pendingFocus.current = { id: blockId(sec.key, 0), offset: 0 };
    setSections([...sections, sec], song.arrangement.length ? [...song.arrangement, sec.key] : song.arrangement);
    setMenu(false);
  }

  function updateBlock(sectionIndex: number, blockIndex: number, rawValue: string) {
    const sec = sections[sectionIndex];
    const blocks = splitBlocks(sec.lyrics);
    const prev = blocks[blockIndex] ?? "";
    const normalized = rawValue.replace(/\r\n?/g, "\n");
    let undoKey: string | null = null;
    if (/\n[ \t]*\n/.test(normalized)) {
      const parts = normalized.split(/\n[ \t]*\n/);
      blocks.splice(blockIndex, 1, ...parts);
      pendingFocus.current = { id: blockId(sec.key, blockIndex + 1), offset: 0 };
    } else {
      blocks[blockIndex] = normalized;
      if (normalized.length - prev.length === 1) undoKey = `ins:${sec.key}:${blockIndex}`;
      else if (prev.length - normalized.length === 1) undoKey = `del:${sec.key}:${blockIndex}`;
    }
    patch(sectionIndex, { lyrics: blocks.join("\n\n") }, undoKey);
  }

  function addSlide(sectionIndex: number) {
    const sec = sections[sectionIndex];
    const blocks = splitBlocks(sec.lyrics);
    const nextIndex = blocks.length;
    blocks.push("");
    pendingFocus.current = { id: blockId(sec.key, nextIndex), offset: 0 };
    patch(sectionIndex, { lyrics: blocks.join("\n\n") });
    onFocusSection(sec.key, nextIndex);
  }

  function removeSlide(sectionIndex: number, blockIndex: number) {
    const sec = sections[sectionIndex];
    const blocks = splitBlocks(sec.lyrics);
    if (blocks.length <= 1) return;
    blocks.splice(blockIndex, 1);
    const focusIdx = Math.max(0, blockIndex - 1);
    pendingFocus.current = { id: blockId(sec.key, focusIdx), offset: -1 };
    patch(sectionIndex, { lyrics: blocks.join("\n\n") });
    onFocusSection(sec.key, focusIdx);
  }

  function joinWithAbove(sectionIndex: number) {
    if (sectionIndex <= 0) return;
    const prev = sections[sectionIndex - 1];
    const curr = sections[sectionIndex];
    const prevBlocks = splitBlocks(prev.lyrics);
    const currBlocks = splitBlocks(curr.lyrics);
    // Drop a lone trailing empty block on prev if curr actually has text, or keep it cleanly
    const cleanedPrev = prevBlocks.length === 1 && prevBlocks[0].trim() === "" ? [] : prevBlocks;
    const combined = [...cleanedPrev, ...currBlocks];
    const focusBlock = Math.max(0, cleanedPrev.length);
    const next = sections
      .map((s, j) => (j === sectionIndex - 1 ? { ...s, lyrics: combined.join("\n\n") } : s))
      .filter((_, j) => j !== sectionIndex);
    pendingFocus.current = { id: blockId(prev.key, focusBlock), offset: 0 };
    setSections(next);
    onFocusSection(prev.key, focusBlock);
  }

  function splitToNewSection(i: number, bi: number, start: number, end: number) {
    const sec = sections[i];
    const { currentLyrics, nextLyrics } = splitTextToNewSection(sec.lyrics, bi, start, end);
    const newSec = { ...newSection(verse, sections), lyrics: nextLyrics };
    const nextSections = sections.map((s, j) => (j === i ? { ...s, lyrics: currentLyrics } : s));
    nextSections.splice(i + 1, 0, newSec);
    const at = song.arrangement.indexOf(sec.key);
    const nextArrangement = at >= 0
      ? [...song.arrangement.slice(0, at + 1), newSec.key, ...song.arrangement.slice(at + 1)]
      : song.arrangement;
    pendingFocus.current = { id: blockId(newSec.key, 0), offset: 0 };
    setSections(nextSections, nextArrangement);
    onFocusSection(newSec.key, 0);
  }

  function splitToNewSlide(i: number, bi: number, start: number, end: number) {
    const sec = sections[i];
    const nextLyrics = splitSlideInSection(sec.lyrics, bi, start, end);
    pendingFocus.current = { id: blockId(sec.key, bi + 1), offset: 0 };
    patch(i, { lyrics: nextLyrics });
    onFocusSection(sec.key, bi + 1);
  }

  function mergeSlideWithPrev(i: number, bi: number): boolean {
    if (bi <= 0) return false;
    const sec = sections[i];
    const blocks = splitBlocks(sec.lyrics);
    const prev = blocks[bi - 1];
    const curr = blocks[bi];
    const prevPlainLen = stripRichTags(prev).length;
    if (curr === "") {
      blocks.splice(bi, 1);
      pendingFocus.current = { id: blockId(sec.key, bi - 1), offset: prevPlainLen };
    } else {
      const sep = prev ? "\n" : "";
      const merged = `${prev}${sep}${curr}`;
      const cursor = prevPlainLen + sep.length;
      blocks.splice(bi - 1, 2, merged);
      pendingFocus.current = { id: blockId(sec.key, bi - 1), offset: cursor };
    }
    patch(i, { lyrics: blocks.join("\n\n") });
    onFocusSection(sec.key, bi - 1);
    return true;
  }

  function handleSmartPaste(raw: string, allSelected: boolean, i: number, bi: number): boolean {
    const cleaned = stripOuterQuotes(raw);
    const curSection = sections[i];
    if (!curSection || bi !== 0 || !shouldAutoSplitPaste(raw, stripRichTags(curSection.lyrics), allSelected)) {
      return false;
    }

    void (async () => {
      try {
        const [parsed] = await songsApi.parseImport("", cleaned);
        if (!parsed || parsed.sections.length === 0) return;

        const merged = mergePastedSections(
          sections,
          i,
          parsed.sections,
          song.arrangement,
          parsed.arrangement,
        );
        onChange({
          title: song.title.trim() ? song.title : parsed.title,
          author: song.author || parsed.author,
          copyright: song.copyright || parsed.copyright,
          ccli_number: song.ccli_number || parsed.ccli_number,
          sections: merged.sections,
          arrangement: merged.arrangement,
        });
      } catch {
        const blocks = splitBlocks(curSection.lyrics);
        blocks[bi] = cleaned;
        patch(i, { lyrics: blocks.join("\n\n") });
      }
    })();

    return true;
  }

  return (
    <div className="flex flex-col min-h-0 flex-1">
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {sections.length === 0 && (
          <div className="rounded-2xl border border-dashed border-outline-variant bg-surface-container-lowest/60 p-6 text-center space-y-2.5">
            <span className="material-symbols-outlined text-[28px] text-primary/70">music_note</span>
            <p className="font-body-ui text-[13px] font-semibold text-on-surface">No lyric sections yet</p>
            <p className="font-body-ui text-[12px] text-on-surface-variant max-w-sm mx-auto leading-relaxed">
              Add a section below to start typing, or paste an entire song and split it automatically.
            </p>
            <div className="flex flex-wrap justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => add(newSection(verse, sections))}
                className="btn-primary rounded-lg px-3 py-1.5 text-[12px] font-body-ui font-semibold"
              >
                + Verse 1
              </button>
              {onPasteTab && (
                <button
                  type="button"
                  onClick={onPasteTab}
                  className="ctl rounded-lg px-3 py-1.5 text-[12px] font-body-ui font-semibold text-on-surface"
                >
                  Paste full song
                </button>
              )}
            </div>
          </div>
        )}

        {sections.map((s, i) => {
          const color = sectionColor(s.label);
          const blocks = splitBlocks(s.lyrics);
          const prevSec = i > 0 ? sections[i - 1] : null;
          const canJoinAbove = !!prevSec && sectionKind(prevSec.label) === sectionKind(s.label) && sectionKind(s.label) !== "other";

          return (
            <div
              key={s.key}
              className="group rounded-xl border border-outline-variant/80 bg-surface-container-lowest/85 focus-within:border-primary/50 transition-colors"
              style={{ borderLeftWidth: "4px", borderLeftColor: color }}
            >
              {/* Section header — clean label + single actions menu */}
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-t-[10px] border-b border-outline-variant/50 bg-surface-container-low/55">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ background: color }} />
                <input
                  value={s.label}
                  onChange={(e) => patch(i, { label: e.target.value }, `label:${s.key}`)}
                  onFocus={() => onFocusSection(s.key, 0)}
                  aria-label="Section name"
                  className="flex-1 min-w-[70px] bg-transparent outline-none font-body-ui text-[13px] font-semibold text-on-surface"
                />
                {blocks.length > 1 && (
                  <span className="font-body-ui text-[11px] font-medium text-on-surface-variant shrink-0">
                    {blocks.length} slides
                  </span>
                )}
                <div
                  ref={sectionMenu === s.key ? sectionMenuWrap : undefined}
                  className="relative shrink-0"
                >
                  <button
                    type="button"
                    aria-label={`${s.label || "Section"} actions`}
                    aria-haspopup="menu"
                    aria-expanded={sectionMenu === s.key}
                    title="Section actions"
                    onClick={() => setSectionMenu((cur) => (cur === s.key ? null : s.key))}
                    className={`p-1 rounded-md text-secondary hover:bg-surface-container transition-all ${
                      sectionMenu === s.key
                        ? "bg-surface-container opacity-100"
                        : "opacity-65 group-hover:opacity-100 group-focus-within:opacity-100"
                    }`}
                  >
                    <span className="material-symbols-outlined !text-[18px]">more_horiz</span>
                  </button>
                  {sectionMenu === s.key && (
                    <div
                      role="menu"
                      className="motion-pop absolute right-0 top-full mt-1 w-44 glass glass-strong rounded-xl border border-outline-variant/80 shadow-xl py-1 z-30"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        disabled={i === 0}
                        onClick={() => { move(i, -1); setSectionMenu(null); }}
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left font-body-ui text-[12.5px] text-on-surface hover:bg-surface-container-low disabled:opacity-35 disabled:pointer-events-none"
                      >
                        <span className="material-symbols-outlined !text-[16px]">arrow_upward</span>
                        <span>Move up</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        disabled={i === sections.length - 1}
                        onClick={() => { move(i, 1); setSectionMenu(null); }}
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left font-body-ui text-[12.5px] text-on-surface hover:bg-surface-container-low disabled:opacity-35 disabled:pointer-events-none"
                      >
                        <span className="material-symbols-outlined !text-[16px]">arrow_downward</span>
                        <span>Move down</span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setSections([...sections.slice(0, i + 1), cloneSection(s, sections), ...sections.slice(i + 1)]);
                          setSectionMenu(null);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left font-body-ui text-[12.5px] text-on-surface hover:bg-surface-container-low"
                      >
                        <span className="material-symbols-outlined !text-[16px]">content_copy</span>
                        <span>Duplicate</span>
                      </button>
                      <div className="my-1 border-t border-outline-variant/50" />
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setSections(sections.filter((_, j) => j !== i));
                          setSectionMenu(null);
                        }}
                        className="w-full flex items-center gap-2 px-3 py-1.5 text-left font-body-ui text-[12.5px] text-error hover:bg-error/10"
                      >
                        <span className="material-symbols-outlined !text-[16px]">delete</span>
                        <span>Remove section</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Joined slides inside this section */}
              <div>
                {blocks.map((block, bi) => {
                  const nonEmptyLines = block.split("\n").map((l) => l.trimEnd()).filter((l) => stripRichTags(l).trim() !== "");
                  const autoChunks = nonEmptyLines.length > maxLines ? chunkLines(nonEmptyLines, maxLines).length : 0;
                  const id = blockId(s.key, bi);

                  return (
                    <div key={bi} className={bi > 0 ? "border-t border-dashed border-outline-variant/75" : ""}>
                      {blocks.length > 1 && (
                        <div className="flex items-center justify-between gap-2 px-3.5 pt-2 pb-0.5">
                          <span className="font-body-ui text-[11px] font-semibold text-on-surface-variant">
                            Slide {bi + 1} of {blocks.length}
                            {autoChunks > 1 && (
                              <span className="font-normal text-on-surface-variant/75"> · auto-splits into {autoChunks}</span>
                            )}
                          </span>
                          <button
                            type="button"
                            onClick={() => removeSlide(i, bi)}
                            title={`Remove slide ${bi + 1}`}
                            aria-label={`Remove slide ${bi + 1}`}
                            className="p-0.5 rounded text-on-surface-variant/65 hover:text-error hover:bg-surface-container transition-colors"
                          >
                            <span className="material-symbols-outlined !text-[14px]">close</span>
                          </button>
                        </div>
                      )}
                      <RichLyricBlock
                        ref={(handle) => {
                          if (handle) areas.current.set(id, handle);
                          else areas.current.delete(id);
                        }}
                        value={block}
                        minRows={blocks.length > 1 ? 2 : 3}
                        placeholder={
                          blocks.length > 1
                            ? `Type slide ${bi + 1} of ${s.label || "section"}…`
                            : `Type lyrics… ${forPlatform("Ctrl+Enter")} = new slide · ${forPlatform("Ctrl+Shift+Enter")} = new verse`
                        }
                        onChange={(next) => updateBlock(i, bi, next)}
                        onFocus={() => {
                          activeBlockId.current = id;
                          onFocusSection(s.key, bi);
                        }}
                        onFormatChange={notifyFormats}
                        onSplitSlide={(start, end) => splitToNewSlide(i, bi, start, end)}
                        onSplitSection={(start, end) => splitToNewSection(i, bi, start, end)}
                        onBackspaceAtStart={() => mergeSlideWithPrev(i, bi)}
                        onArrowUpAtStart={() => {
                          if (bi <= 0) return false;
                          const prevId = blockId(s.key, bi - 1);
                          const prevHandle = areas.current.get(prevId);
                          if (!prevHandle) return false;
                          activeBlockId.current = prevId;
                          prevHandle.focus(-1);
                          return true;
                        }}
                        onArrowDownAtEnd={() => {
                          if (bi < blocks.length - 1) {
                            const nextId = blockId(s.key, bi + 1);
                            const nextHandle = areas.current.get(nextId);
                            if (!nextHandle) return false;
                            activeBlockId.current = nextId;
                            nextHandle.focus(0);
                            return true;
                          }
                          if (i === sections.length - 1 && stripRichTags(block).trim() !== "") {
                            add(newSection(verse, sections));
                            return true;
                          }
                          return false;
                        }}
                        onSmartPaste={(plain, allSelected) => handleSmartPaste(plain, allSelected, i, bi)}
                      />
                    </div>
                  );
                })}
              </div>

              {/* Quiet section footer to add another slide within the same verse or merge accidental duplicate */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-b-[10px] border-t border-outline-variant/40 bg-surface-container-low/30">
                <button
                  type="button"
                  onClick={() => addSlide(i)}
                  className="inline-flex items-center gap-1 font-body-ui text-[11.5px] font-medium text-primary hover:underline"
                >
                  <span className="material-symbols-outlined !text-[14px]">add</span>
                  <span>Add slide to {s.label || "section"}</span>
                </button>
                {canJoinAbove && prevSec && (
                  <button
                    type="button"
                    onClick={() => joinWithAbove(i)}
                    className="inline-flex items-center gap-1 font-body-ui text-[11.5px] font-medium text-on-surface-variant hover:text-primary"
                    title={`Move these lines into ${prevSec.label} as another slide`}
                  >
                    <span className="material-symbols-outlined !text-[14px]">merge</span>
                    <span>Join into {prevSec.label}</span>
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Quick-add section bar */}
      <div className="shrink-0 flex flex-wrap items-center gap-1.5 px-4 py-2.5 border-t border-outline-variant bg-surface-container-low/40">
        <span className="font-body-ui text-[11.5px] font-medium text-on-surface-variant mr-1">New section:</span>
        {QUICK_KINDS.map((k) => (
          <button
            key={k.prefix}
            type="button"
            onClick={() => add(newSection(k, sections))}
            className="ctl rounded-lg px-2.5 py-1 text-[12px] font-body-ui font-medium text-on-surface flex items-center gap-1.5"
          >
            <span className="w-2 h-2 rounded-full shrink-0" style={{ background: sectionColor(k.name) }} />
            <span>{k.name}</span>
          </button>
        ))}

        <div ref={menuWrap} className="relative">
          <button
            type="button"
            onClick={() => setMenu((m) => !m)}
            aria-expanded={menu}
            className="ctl rounded-lg px-2.5 py-1 text-[12px] font-body-ui font-medium text-on-surface-variant flex items-center gap-0.5"
          >
            <span>More</span>
            <span
              className="material-symbols-outlined !text-[15px] motion-chevron"
              data-open={menu}
              aria-hidden="true"
            >
              expand_more
            </span>
          </button>
          {menu && (
            <div role="menu" className="motion-pop absolute bottom-full left-0 mb-1.5 w-40 glass glass-strong rounded-xl border border-outline-variant/80 shadow-xl py-1 z-20">
              {MORE_KINDS.map((k) => (
                <button
                  key={k.prefix}
                  type="button"
                  role="menuitem"
                  onClick={() => add(newSection(k, sections))}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-left font-body-ui text-[12.5px] text-on-surface hover:bg-surface-container-low"
                >
                  <span className="w-2.5 h-2.5 rounded-full" style={{ background: sectionColor(k.name) }} />
                  {k.name}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});

export default WordsPane;
