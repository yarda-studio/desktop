import { useLayoutEffect, useRef, type CSSProperties } from "react";
import type { StrongsDocPayload } from "../../lib/presentation";
import { applyBodyType, strongsLayout, strongsVerseArea } from "./pagination";

interface Props {
  doc: StrongsDocPayload;
  /** Which page of the definition to show (clamped). */
  page: number;
  /** Output screen size in CSS px — chrome is sized from its height so it matches any projector. */
  stage: { w: number; h: number };
  /** The live verse type (font, size, colour, alignment), so the verse looks as it does on its own. */
  verseStyle: CSSProperties;
  /** Accent for the lemma / labels (the theme's reference colour). */
  accent: string;
  /** Tint behind the definition: darkens a dark theme, lightens a light one, so its text stays readable. */
  scrim: string;
}

/** Steps an element's type down until its text fits, so words are never clipped. */
function shrinkToFit(el: HTMLElement, startPx: number, minPx: number) {
  let px = startPx;
  el.style.fontSize = `${px}px`;
  while (px > minPx && el.scrollHeight > el.clientHeight + 1) {
    px = Math.max(minPx, px * 0.94);
    el.style.fontSize = `${px}px`;
  }
}

/**
 * The audience's Strong's lookup. With a verse, the verse stays at the top with
 * the word marked and the definition sits in a panel below it; without one, the
 * definition has the whole screen. Purely presentational — the operator has
 * already fetched, formatted and paginated the text (see pagination.ts) and
 * sends it whole, so this never fetches and always shows exactly the page the
 * operator picked.
 */
export default function StrongsLive({ doc, page, stage, verseStyle, accent, scrim }: Props) {
  const verse = doc.verse ?? null;
  const l = strongsLayout(stage, verse !== null);
  const u = l.u;
  const last = Math.max(0, doc.pages.length - 1);
  const current = Math.min(Math.max(0, Math.floor(page) || 0), last);
  const bodyRef = useRef<HTMLDivElement>(null);
  const verseRef = useRef<HTMLParagraphElement>(null);
  const versePx = parseFloat(String(verseStyle.fontSize)) || 56 * u;

  // The operator cuts pages for the stage size it knows. On a screen of another
  // size (web output, a different monitor) the type scales with it; if the shape
  // differs too, step it down until the page fits rather than clip words.
  const scale = doc.stage ? Math.min(stage.w / doc.stage.w, stage.h / doc.stage.h) : 1;
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    applyBodyType(el.style, doc);
    shrinkToFit(el, doc.fontPx * scale, 12);
  }, [doc, current, scale, l.bodyW, l.bodyH]);

  useLayoutEffect(() => {
    if (verseRef.current) shrinkToFit(verseRef.current, versePx, 12);
  }, [doc.verse, versePx, verseStyle.fontFamily, verseStyle.lineHeight, verseStyle.letterSpacing, verseStyle.fontWeight, l.bodyW, l.verseH]);

  const pageLabel = doc.pages.length > 1 ? `${current + 1} / ${doc.pages.length}` : "";
  const colors = { color: verseStyle.color, textShadow: verseStyle.textShadow };

  const body = (
    <div
      ref={bodyRef}
      className="strongs-body shrink-0 overflow-hidden"
      style={{ height: l.bodyH }}
      dangerouslySetInnerHTML={{ __html: doc.pages[current] ?? "" }}
    />
  );
  const css = <style>{`.strongs-body .sref{color:var(--strongs-accent)}.strongs-body b{font-weight:700}`}</style>;
  const number = (
    <span className="font-metadata-mono tracking-wide rounded border border-current whitespace-nowrap" style={{ padding: `${4 * u}px ${(verse ? 14 : 20) * u}px` }}>
      Strong's {doc.number}
    </span>
  );
  const root = doc.etymology && (
    <span className="whitespace-nowrap">
      from <span style={{ color: accent }}>{doc.etymology.lemma}</span> {doc.etymology.number}
    </span>
  );

  if (verse) {
    return (
      <div
        className="absolute inset-0 overflow-hidden flex flex-col"
        style={{ ...colors, padding: `${l.padY}px ${l.padX}px`, gap: l.gap, ["--strongs-accent" as string]: accent }}
      >
        {css}
        <div className="shrink-0 flex flex-col justify-center" style={{ height: l.verseH }}>
          {/* Capped, not fixed, so a short verse stays centred while a long one shrinks to fit. */}
          <p ref={verseRef} className="min-h-0 overflow-hidden" style={{ ...verseStyle, maxHeight: strongsVerseArea(stage).h }}>
            {verse.segments.map((s, i) => s.hit ? (
              <span
                key={i}
                style={{ color: accent, textDecorationLine: "underline", textDecorationThickness: "0.06em", textUnderlineOffset: "0.16em" }}
              >
                {s.text}
              </span>
            ) : <span key={i}>{s.text}</span>)}
          </p>
          <p className="shrink-0 font-metadata-mono" style={{ color: accent, fontSize: 28 * u, lineHeight: `${36 * u}px`, marginTop: 16 * u, textAlign: verseStyle.textAlign === "justify" ? "left" : verseStyle.textAlign }}>
            {verse.label}
          </p>
        </div>

        <div className="flex-1 min-h-0 overflow-hidden" style={{ background: scrim, borderRadius: 24 * u, padding: `${l.panelPadY}px ${l.panelPadX}px` }}>
          <header className="flex items-baseline overflow-hidden" style={{ height: l.headerH, gap: 26 * u, fontSize: 26 * u }}>
            <span dir="auto" className="font-semibold whitespace-nowrap" style={{ fontSize: 56 * u, lineHeight: 1.25, color: accent }}>{doc.lemma}</span>
            {doc.transliteration && <span className="italic opacity-80 whitespace-nowrap" style={{ fontSize: 34 * u }}>{doc.transliteration}</span>}
            <span className="opacity-80">{number}</span>
            {root && <span className="opacity-80">{root}</span>}
            {pageLabel && <span className="ml-auto shrink-0 opacity-70 font-metadata-mono">{pageLabel}</span>}
          </header>
          {body}
        </div>
      </div>
    );
  }

  return (
    <div
      className="absolute inset-0 overflow-hidden"
      style={{ ...colors, background: scrim, padding: `${l.padY}px ${l.padX}px`, ["--strongs-accent" as string]: accent }}
    >
      {css}
      <div className="h-full flex flex-col">
        <header className="shrink-0 overflow-hidden" style={{ height: l.headerH }}>
          <div className="flex items-baseline flex-wrap" style={{ gap: `${14 * u}px ${40 * u}px` }}>
            <span dir="auto" className="font-semibold leading-tight" style={{ fontSize: 104 * u, color: accent }}>
              {doc.lemma}
            </span>
            {doc.transliteration && (
              <span className="italic opacity-80" style={{ fontSize: 48 * u }}>{doc.transliteration}</span>
            )}
          </div>
          <div className="flex items-center flex-wrap opacity-80" style={{ gap: `${12 * u}px ${28 * u}px`, marginTop: 20 * u, fontSize: 30 * u }}>
            {number}
            {doc.partOfSpeech && <span className="italic">{doc.partOfSpeech}</span>}
            {root}
          </div>
          <div className="opacity-20 bg-current" style={{ height: Math.max(1, 2 * u), marginTop: 28 * u }} />
        </header>
        {body}
        <footer className="shrink-0 flex items-end justify-end opacity-60 font-metadata-mono" style={{ height: l.footerH, fontSize: 28 * u }}>
          {pageLabel}
        </footer>
      </div>
    </div>
  );
}
