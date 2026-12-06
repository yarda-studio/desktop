import SegmentedControl from "../components/SegmentedControl";
import { useEffect, useState } from "react";
import { useAppStore } from "../store/app";
import { api, type Bookmark, type Note } from "../lib/tauri";
import { exportNotesAsMarkdown } from "../features/notes/noteFormat";
import { RichNoteView } from "../features/notes/RichNoteView";

export default function BookmarksNotes() {
  const { view, setCurrentRef, setView } = useAppStore();
  const [tab, setTab] = useState<"bookmarks" | "notes">("bookmarks");
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [notes, setNotes] = useState<Note[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    Promise.all([api.listBookmarks(), api.listNotes()]).then(([b, n]) => {
      setBookmarks(b);
      setNotes(n);
      setLoading(false);
    });
  }, []);

  function goTo(book: string, chapter: number, verse: number) {
    setCurrentRef({ book, chapter, verse });
    setView("reading");
  }

  async function removeBookmark(id: number) {
    await api.removeBookmark(id);
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  }

  async function deleteNote(id: number) {
    await api.deleteNote(id);
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }

  function exportNotes() {
    if (notes.length === 0) return;
    const md = exportNotesAsMarkdown(notes);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `yarda-notes-${new Date().toISOString().slice(0, 10)}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-1 overflow-hidden">
      <main className="flex-1 min-w-0 flex flex-col overflow-hidden bg-background">
        <div className="page-gutter py-4 lg:py-6 border-b border-outline-variant shrink-0">
          <h1 className="font-display-lg text-display-lg text-on-surface mb-4">
            {view === "bookmarks" ? "Bookmarks" : "Notes"}
          </h1>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <SegmentedControl
              ariaLabel="Bookmarks or notes"
              value={tab}
              onChange={setTab}
              options={[
                { value: "bookmarks", label: `Bookmarks (${bookmarks.length})` },
                { value: "notes", label: `Notes (${notes.length})` },
              ]}
              className="gap-2"
              itemClassName="px-4 py-1.5 rounded-md text-[13px] font-semibold"
            />
            {tab === "notes" && notes.length > 0 && (
              <button
                type="button"
                onClick={exportNotes}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md ctl font-body-ui text-[12px] font-medium text-on-surface hover:text-primary"
              >
                <span className="material-symbols-outlined text-[16px]">download</span>
                Export Markdown
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto page-gutter py-4 lg:py-6 [scrollbar-gutter:stable_both-edges]">
          {loading && <p className="font-body-ui text-body-ui text-on-surface-variant">Loading…</p>}

          {!loading && tab === "bookmarks" && (
            bookmarks.length === 0 ? (
              <EmptyState
                icon="bookmark"
                message="Bookmarks are saved here. Select any verse and tap the bookmark icon to save it."
                cta="Open Bible"
                onCta={() => setView("reading")}
              />
            ) : (
              <div className="space-y-3">
                {bookmarks.map((b) => (
                  <div
                    key={b.id}
                    className="p-4 flex items-start gap-3 transition-colors group ctl rounded-xl"
                  >
                    <button type="button" className="flex-1 text-left" onClick={() => goTo(b.book, b.chapter, b.verse)}>
                      <span className="font-metadata-mono text-metadata-mono text-secondary font-bold block mb-1">
                        {b.book} {b.chapter}:{b.verse}
                      </span>
                      <span className="font-metadata-mono text-[12px] text-on-surface-variant">{b.module_id}</span>
                    </button>
                    <button
                      onClick={() => removeBookmark(b.id)}
                      aria-label={`Remove bookmark ${b.book} ${b.chapter}:${b.verse}`}
                      className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 p-1.5 text-secondary hover:text-error transition-all"
                    >
                      <span aria-hidden="true" className="material-symbols-outlined text-[16px]">delete</span>
                    </button>
                  </div>
                ))}
              </div>
            )
          )}

          {!loading && tab === "notes" && (
            notes.length === 0 ? (
              <EmptyState
                icon="edit_note"
                message="Your study notes appear here. Open a verse and write a note from the study panel."
                cta="Open Bible"
                onCta={() => setView("reading")}
              />
            ) : (
              <div className="space-y-3">
                {notes.map((n) => (
                  <div key={n.id} className="p-4 group ctl rounded-xl">
                    <div className="flex items-start justify-between mb-2">
                      <button
                        type="button"
                        onClick={() => goTo(n.book, n.chapter, n.verse ?? 1)}
                        className="font-metadata-mono text-metadata-mono text-secondary font-bold hover:underline"
                      >
                        {n.book} {n.chapter}{n.verse != null ? `:${n.verse}` : ""}
                      </button>
                      <button
                        onClick={() => deleteNote(n.id)}
                        aria-label={`Delete note on ${n.book} ${n.chapter}`}
                        className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 p-1.5 text-secondary hover:text-error transition-all"
                      >
                        <span aria-hidden="true" className="material-symbols-outlined text-[16px]">delete</span>
                      </button>
                    </div>
                    <RichNoteView content={n.content} onNavigateRef={goTo} />
                    <p className="font-metadata-mono text-[12px] text-on-surface-variant mt-2">{n.updated_at}</p>
                  </div>
                ))}
              </div>
            )
          )}
        </div>
      </main>
    </div>
  );
}

function EmptyState({ icon, message, cta, onCta }: { icon: string; message: string; cta: string; onCta: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <span className="material-symbols-outlined text-[64px] text-on-surface-variant mb-4">{icon}</span>
      <p className="font-body-ui text-body-ui text-on-surface-variant max-w-xs mb-6">{message}</p>
      <button
        onClick={onCta}
        className="px-6 py-2 btn-primary font-body-ui text-body-ui rounded-md hover:bg-primary-container transition-colors"
      >
        {cta}
      </button>
    </div>
  );
}
