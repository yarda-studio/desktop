import { useState } from "react";
import { songsApi, type Song } from "./api";
import { openHymnarySearch, sourceLine, withSource } from "./hymnary";
import { stripOuterQuotes } from "./pasteParser";

/** Pasted text -> sections, via the same parser the importer uses. */
export default function PasteLyrics({ song, onChange, onDone }: {
  song: Song; onChange: (p: Partial<Song>) => void; onDone: () => void;
}) {
  const [text, setText] = useState("");
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function apply() {
    setError(null);
    if (source.trim() && !sourceLine(source)) {
      setError("The source link should start with http:// or https://");
      return;
    }
    try {
      const [parsed] = await songsApi.parseImport("", stripOuterQuotes(text));
      onChange({
        title: song.title.trim() ? song.title : parsed.title,
        author: song.author || parsed.author,
        copyright: song.copyright || parsed.copyright,
        ccli_number: song.ccli_number || parsed.ccli_number,
        sections: parsed.sections,
        arrangement: parsed.arrangement,
        notes: withSource(song.notes, source),
      });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div data-local-undo="true" className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3.5">
      <div className="rounded-xl border border-outline-variant/60 bg-surface-container-low/55 px-3.5 py-2.5 text-[12px] text-on-surface-variant font-body-ui leading-relaxed">
        Paste full lyrics below. Blank lines separate sections, headings like <strong className="text-on-surface">Verse 1</strong> or <strong className="text-on-surface">[Chorus]</strong> are detected automatically, and repeated blocks reuse one section.
        {song.sections.length > 0 && " Applying will replace your current sections."}
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && text.trim()) {
            e.preventDefault();
            void apply();
          }
        }}
        rows={12}
        autoFocus
        placeholder={"Amazing Grace\n\nVerse 1\nAmazing grace, how sweet the sound\nThat saved a wretch like me…"}
        className="field w-full rounded-xl px-3.5 py-2.5 text-[13.5px] font-body-ui text-on-surface outline-none resize-y leading-relaxed"
      />
      <label className="block">
        <span className="field-label">Source link (optional, saved in Notes)</span>
        <input value={source} onChange={(e) => setSource(e.target.value)} placeholder="https://hymnary.org/text/…" className="field-input" />
      </label>
      <p className="text-[12px] text-on-surface-variant font-body-ui leading-relaxed">
        Need public-domain lyrics?{" "}
        <button type="button" onClick={() => void openHymnarySearch(song.title)} className="text-primary font-medium hover:underline">
          Search Hymnary.org
        </button>{" "}
        and paste the text above.
      </p>
      {error && <p className="text-[12px] text-error font-body-ui">{error}</p>}
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          disabled={!text.trim()}
          onClick={() => void apply()}
          className="btn-primary rounded-lg px-3.5 py-1.5 text-[12.5px] font-body-ui font-semibold disabled:opacity-40"
        >
          Split into sections
        </button>
        <button
          type="button"
          onClick={onDone}
          className="ctl rounded-lg px-3.5 py-1.5 text-[12.5px] font-body-ui font-medium text-on-surface-variant"
        >
          Back to lyrics
        </button>
      </div>
    </div>
  );
}
