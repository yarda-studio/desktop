import { useEffect, useRef, useState } from "react";
import { useAppStore } from "../store/app";
import { api, type Note } from "../lib/tauri";
import { applyMarkdownFormat } from "../features/notes/noteFormat";
import { RichNoteView } from "../features/notes/RichNoteView";
import SheetShell from "./SheetShell";

interface Props {
  isOpen: boolean;
  book: string;
  chapter: number;
  verse: number;
  onClose: () => void;
}

export default function NotesSheet({ isOpen, book, chapter, verse, onClose }: Props) {
  const { primaryModule, setCurrentRef, setView } = useAppStore();
  const [notes, setNotes] = useState<Note[]>([]);
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDraft("");
    setEditingId(null);
    api.listNotes().then((all) => {
      setNotes(all.filter((n) => n.book === book && n.chapter === chapter && n.verse === verse));
    });
  }, [isOpen, book, chapter, verse]);

  function applyFormat(kind: "bold" | "italic" | "h2" | "bullet") {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const { nextValue, nextCursor } = applyMarkdownFormat(draft, start, end, kind);
    setDraft(nextValue);
    requestAnimationFrame(() => {
      if (el) {
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      }
    });
  }

  async function save() {
    if (!draft.trim() || !primaryModule) return;
    setSaving(true);
    const note = await api.addNote(book, chapter, verse, primaryModule, draft.trim());
    setNotes((prev) => [note, ...prev]);
    setDraft("");
    setSaving(false);
  }

  async function saveEdit(id: number) {
    if (!editDraft.trim()) return;
    const updated = await api.updateNote(id, editDraft.trim());
    setNotes((prev) => prev.map((n) => (n.id === id ? updated : n)));
    setEditingId(null);
  }

  async function deleteNote(id: number) {
    await api.deleteNote(id);
    setNotes((prev) => prev.filter((n) => n.id !== id));
  }

  return (
    <SheetShell
      isOpen={isOpen}
      onClose={onClose}
      icon="edit_note"
      title={`Notes — ${book} ${chapter}:${verse}`}
      onVisible={() => setTimeout(() => textareaRef.current?.focus(), 100)}
      maxHeightVh={65}
      bodyClassName="space-y-4"
    >
      {/* New note input */}
      <div className="space-y-2">
        <div className="flex items-center gap-1 flex-wrap">
          {([
            ["h2", "Heading", "H2"],
            ["bold", "Bold", "B"],
            ["italic", "Italic", "I"],
            ["bullet", "Bullet list", "• List"],
          ] as const).map(([kind, title, label]) => (
            <button
              key={kind}
              type="button"
              onClick={() => applyFormat(kind)}
              title={title}
              className="px-2 py-0.5 rounded border border-outline-variant/60 ctl text-[11px] font-metadata-mono font-semibold text-on-surface-variant hover:text-on-surface"
            >
              {label}
            </button>
          ))}
          <span className="ml-auto text-[11px] font-body-ui text-on-surface-variant">
            Scripture refs (e.g. Rom 8:28) get hover previews
          </span>
        </div>
        <textarea
          ref={textareaRef}
          className="w-full h-24 p-3 text-[14px] font-body-ui focus:outline-none resize-none text-on-surface placeholder:text-on-surface-variant field rounded-lg"
          placeholder={`Add sermon or study notes on ${book} ${chapter}:${verse}…`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void save();
          }}
        />
        <button
          onClick={() => void save()}
          disabled={!draft.trim() || saving}
          className="px-4 py-1.5 btn-primary font-body-ui text-[13px] font-medium rounded-md hover:opacity-90 transition-opacity disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save note"}
        </button>
      </div>

      {/* Existing notes */}
      {notes.length > 0 && (
        <div className="space-y-3 pt-2 border-t border-outline-variant">
          {notes.map((n) => (
            <div key={n.id} className="flex gap-3 group">
              <div className="flex-1 p-3 ctl rounded-xl">
                {editingId === n.id ? (
                  <div className="space-y-2">
                    <textarea
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.target.value)}
                      className="w-full h-20 p-2 text-[13px] font-body-ui field rounded-md resize-none"
                    />
                    <div className="flex gap-2">
                      <button onClick={() => void saveEdit(n.id)} className="px-3 py-1 rounded btn-primary text-[12px] font-semibold">Save</button>
                      <button onClick={() => setEditingId(null)} className="px-3 py-1 rounded ctl text-[12px]">Cancel</button>
                    </div>
                  </div>
                ) : (
                  <RichNoteView
                    content={n.content}
                    onNavigateRef={(b, c, v) => {
                      setCurrentRef({ book: b, chapter: c, verse: v });
                      setView("reading");
                      onClose();
                    }}
                  />
                )}
                <p className="font-metadata-mono text-[12px] text-secondary mt-1.5">
                  {new Date(n.created_at).toLocaleDateString()}
                </p>
              </div>
              <div className="flex flex-col gap-1 self-start mt-1 opacity-0 group-hover:opacity-100 transition-opacity">
                <button
                  onClick={() => { setEditingId(n.id); setEditDraft(n.content); }}
                  aria-label="Edit note"
                  className="text-on-surface-variant hover:text-primary"
                >
                  <span className="material-symbols-outlined text-[18px]">edit</span>
                </button>
                <button
                  onClick={() => void deleteNote(n.id)}
                  aria-label="Delete note"
                  className="text-error hover:text-error"
                >
                  <span className="material-symbols-outlined text-[18px]">delete</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {notes.length === 0 && !draft && (
        <div className="flex flex-col items-center justify-center py-6 text-center">
          <span className="material-symbols-outlined text-[36px] text-on-surface-variant mb-1">edit_note</span>
          <p className="font-body-ui text-[12px] text-on-surface-variant">No notes for this verse yet.</p>
        </div>
      )}
    </SheetShell>
  );
}
