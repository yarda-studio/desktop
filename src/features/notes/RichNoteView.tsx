import { useState } from "react";
import { api } from "../../lib/tauri";
import { useAppStore } from "../../store/app";
import { parseNoteBlocks, type InlineSegment, type ScriptureRefMatch } from "./noteFormat";

interface RichNoteViewProps {
  content: string;
  onNavigateRef?: (book: string, chapter: number, verse: number) => void;
}

const versePreviewCache = new Map<string, string>();

function ScriptureRefPill({
  match,
  onNavigate,
}: {
  match: ScriptureRefMatch;
  onNavigate?: (book: string, chapter: number, verse: number) => void;
}) {
  const primaryModule = useAppStore((s) => s.primaryModule) || "KJV";
  const [hoverText, setHoverText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function loadPreview() {
    setOpen(true);
    const key = `${primaryModule}:${match.book}:${match.chapter}:${match.verse}`;
    const cached = versePreviewCache.get(key);
    if (cached) {
      setHoverText(cached);
      return;
    }
    try {
      const ch = await api.getChapter(primaryModule, match.book, match.chapter);
      const found = ch.verses.find((v) => v.verse === match.verse);
      const plain = found
        ? found.spans
            .filter((s) => !s.is_footnote && !s.is_title)
            .map((s) => s.text)
            .join("")
            .replace(/\s+/g, " ")
            .trim()
        : "Verse not found in current Bible.";
      versePreviewCache.set(key, plain);
      setHoverText(plain);
    } catch {
      setHoverText("Open reading view to inspect this passage.");
    }
  }

  return (
    <span
      className="relative inline-block"
      onMouseEnter={() => void loadPreview()}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={() => onNavigate?.(match.book, match.chapter, match.verse)}
        onFocus={() => void loadPreview()}
        onBlur={() => setOpen(false)}
        className="inline-flex items-center px-1.5 py-0.2 rounded bg-primary/12 text-primary font-semibold hover:bg-primary/20 transition-colors underline decoration-primary/40"
      >
        {match.raw}
      </button>
      {open && hoverText && (
        <span
          role="tooltip"
          className="absolute left-0 bottom-full mb-1.5 z-50 w-72 max-w-[80vw] p-2.5 rounded-lg border border-outline-variant bg-surface-container-highest shadow-lg text-left text-[12px] leading-snug text-on-surface font-body-reading pointer-events-none block"
        >
          <span className="block font-metadata-mono text-[10.5px] font-bold text-primary mb-0.5">
            {match.book} {match.chapter}:{match.verse} · {primaryModule}
          </span>
          {hoverText}
        </span>
      )}
    </span>
  );
}

function renderSegments(
  segments: InlineSegment[],
  onNavigate?: (book: string, chapter: number, verse: number) => void,
) {
  return segments.map((seg, idx) => {
    switch (seg.kind) {
      case "bold":
        return <strong key={idx} className="font-bold text-on-surface">{seg.text}</strong>;
      case "italic":
        return <em key={idx} className="italic">{seg.text}</em>;
      case "ref":
        return <ScriptureRefPill key={idx} match={seg.ref} onNavigate={onNavigate} />;
      default:
        return <span key={idx}>{seg.text}</span>;
    }
  });
}

export function RichNoteView({ content, onNavigateRef }: RichNoteViewProps) {
  const blocks = parseNoteBlocks(content);
  return (
    <div className="space-y-1 font-body-ui text-[13px] text-on-surface leading-relaxed">
      {blocks.map((b, idx) => {
        if (b.kind === "h1") {
          return (
            <h4 key={idx} className="text-[15px] font-bold text-on-surface pt-0.5">
              {renderSegments(b.segments, onNavigateRef)}
            </h4>
          );
        }
        if (b.kind === "h2") {
          return (
            <h5 key={idx} className="text-[13.5px] font-semibold text-primary pt-0.5">
              {renderSegments(b.segments, onNavigateRef)}
            </h5>
          );
        }
        if (b.kind === "bullet") {
          return (
            <div key={idx} className="flex items-start gap-1.5 pl-1">
              <span aria-hidden className="text-primary font-bold mt-0.5">•</span>
              <div className="min-w-0 flex-1">{renderSegments(b.segments, onNavigateRef)}</div>
            </div>
          );
        }
        return <p key={idx}>{renderSegments(b.segments, onNavigateRef)}</p>;
      })}
    </div>
  );
}
