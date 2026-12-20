import { useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useDialogA11y } from "../../hooks/useDialogA11y";
import { songsApi, type ImportSummary, type Song } from "./api";
import { stripOuterQuotes } from "./pasteParser";
import { useSongsStore } from "./songsStore";
import { activeTeamCapabilities, saveSongToTeam } from "./teamSongs";

interface Candidate {
  id: number;
  source: string;
  song: Song;
  selected: boolean;
}

type ImportTab = "files" | "paste";

const MAX_FILES = 200;

const SUPPORTED_PROGRAMS = [
  {
    name: "PowerPoint",
    detail: "Choose .pptx lyric decks or a folder of decks.",
  },
  {
    name: "EasyWorship 6 & 7",
    detail: "Choose Songs.db from EasyWorship's Data folder (with SongWords.db beside it), or a .ewsx export.",
  },
  {
    name: "ProPresenter",
    detail: "Choose .pro4, .pro5, or .pro6 files, or a folder of them (.pro7 is read best-effort).",
  },
  {
    name: "OpenSong, OpenLyrics & Text",
    detail: "Choose OpenSong's Songs folder, OpenLyrics .xml, or .txt / CCLI SongSelect downloads.",
  },
];

export default function ImportDialog({ onClose }: { onClose: () => void }) {
  const afterImport = useSongsStore((s) => s.afterImport);
  const defaultCollection = useSongsStore((s) => s.defaultCollection);
  const existingSongs = useSongsStore((s) => s.songs);
  const teamCaps = activeTeamCapabilities();
  const [targetScope, setTargetScope] = useState<"personal" | "team">(
    teamCaps.autoShareSongs ? "team" : "personal",
  );
  const [tab, setTab] = useState<ImportTab>("files");
  const [showTips, setShowTips] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportSummary | null>(null);
  const nextId = useRef(1);
  const fileRef = useRef<HTMLInputElement>(null);

  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogA11y(dialogRef, true, onClose);

  async function parseText(name: string, content: string): Promise<Candidate[]> {
    try {
      const songs = await songsApi.parseImport(name, content);
      const added = songs.map((song) => ({
        id: nextId.current++,
        source: name,
        song,
        selected: true,
      }));
      if (added.length === 0) {
        setErrors((prev) => [...prev, `${name}: No song lyrics were found.`]);
      } else {
        setCandidates((prev) => [...prev, ...added]);
      }
      return added;
    } catch (e) {
      setErrors((prev) => [...prev, `${name}: ${e instanceof Error ? e.message : String(e)}`]);
      return [];
    }
  }

  /** Pick files or a folder with the system dialog; the backend reads databases and bundles directly. */
  async function pickPaths(directory: boolean) {
    setErrors([]);
    let picked: string | string[] | null;
    try {
      picked = await openDialog({ multiple: !directory, directory });
    } catch (e) {
      if (!directory && fileRef.current) {
        fileRef.current.click();
        return;
      }
      setErrors([e instanceof Error ? e.message : String(e)]);
      return;
    }
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    if (paths.length === 0) return;
    setBusy(true);
    try {
      const { candidates: found, errors: problems } = await songsApi.parseImportPaths(paths);
      setCandidates((prev) => [
        ...prev,
        ...found.map((c) => ({ id: nextId.current++, source: c.source, song: c.song, selected: true })),
      ]);
      setErrors(problems);
      if (found.length === 0 && problems.length === 0) {
        setErrors(["No songs were found in the selected location."]);
      }
    } catch (e) {
      setErrors([e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  }

  async function onFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setErrors([]);
    setBusy(true);
    for (const file of Array.from(files).slice(0, MAX_FILES)) {
      if (file.name.toLowerCase().endsWith(".pptx")) {
        try {
          const bytes = Array.from(new Uint8Array(await file.arrayBuffer()));
          const songs = await songsApi.parsePptxBytes(file.name, bytes);
          setCandidates((prev) => [
            ...prev,
            ...songs.map((song) => ({ id: nextId.current++, source: file.name, song, selected: true })),
          ]);
        } catch (e) {
          setErrors((prev) => [...prev, `${file.name}: ${e instanceof Error ? e.message : String(e)}`]);
        }
      } else {
        await parseText(file.name, await file.text());
      }
    }
    setBusy(false);
    if (fileRef.current) fileRef.current.value = "";
  }

  async function addPasted(): Promise<Candidate[]> {
    const raw = stripOuterQuotes(pasted);
    if (!raw.trim()) return [];
    setErrors([]);
    setBusy(true);
    const added = await parseText("Pasted lyrics", raw);
    if (added.length > 0) {
      setPasted("");
    }
    setBusy(false);
    return added;
  }

  async function importSongsList(list: Candidate[]) {
    const chosen = list
      .filter((c) => c.selected)
      .map((c) => ({
        ...c.song,
        tags: c.song.tags.length > 0 ? c.song.tags : [defaultCollection],
      }));
    if (chosen.length === 0) return;
    setBusy(true);
    try {
      if (targetScope === "team" && teamCaps.canWrite && teamCaps.orgId) {
        const imported: ImportSummary["imported"] = [];
        const skipped: string[] = [];
        const teamExisting = existingSongs.filter((s) => s.org_id === teamCaps.orgId);
        const norm = (v: string) => v.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        for (const s of chosen) {
          const dup = teamExisting.some(
            (e) =>
              (s.ccli_number && e.ccli_number === s.ccli_number) ||
              (s.source_hymn_id && e.source_hymn_id === s.source_hymn_id) ||
              (norm(e.title) === norm(s.title) &&
                (!norm(s.author) || !norm(e.author) || norm(e.author) === norm(s.author))),
          );
          if (dup) {
            skipped.push(s.title);
            continue;
          }
          await saveSongToTeam(teamCaps.orgId, { ...s, org_id: teamCaps.orgId });
          imported.push({
            id: 0,
            title: s.title,
            author: s.author,
            copyright: s.copyright,
            ccli_number: s.ccli_number,
            tags: s.tags,
            favourite: s.favourite,
            updated_at: Date.now(),
          });
        }
        setResult({ imported, skipped });
        await useSongsStore.getState().refresh();
      } else {
        const summary = await songsApi.importSongs(chosen);
        setResult(summary);
        await afterImport(summary.imported[0]?.id);
      }
    } catch (e) {
      setErrors((prev) => [...prev, e instanceof Error ? e.message : String(e)]);
    } finally {
      setBusy(false);
    }
  }

  async function doImport() {
    if (candidates.length === 0 && tab === "paste" && pasted.trim()) {
      const added = await addPasted();
      if (added.length > 0) {
        await importSongsList(added);
      }
      return;
    }
    await importSongsList(candidates);
  }

  const selectedCount = candidates.filter((c) => c.selected).length;
  const allSelected = candidates.length > 0 && selectedCount === candidates.length;
  const canPrimaryImport =
    !busy && (selectedCount > 0 || (candidates.length === 0 && tab === "paste" && Boolean(pasted.trim())));

  return (
    <div
      className="motion-backdrop fixed inset-0 z-[70] bg-black/50 flex items-center justify-center p-4 sm:p-6"
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Import songs"
        className="w-full max-w-xl max-h-[86vh] flex flex-col glass glass-strong rounded-3xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between gap-3 px-6 py-4 border-b border-outline-variant shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="material-symbols-outlined text-[20px] text-primary shrink-0">library_add</span>
            <h2 className="font-headline-sm text-headline-sm text-on-surface truncate">Import songs</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1 rounded-md text-secondary hover:text-primary transition-colors"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </header>

        {result ? (
          <div className="p-6 space-y-4 font-body-ui text-[13px] text-on-surface">
            <div className="flex items-start gap-3">
              <span className="material-symbols-outlined text-[24px] text-emerald-600 dark:text-emerald-400 shrink-0">
                check_circle
              </span>
              <div className="space-y-1">
                <p className="font-semibold text-[14px]">
                  Imported {result.imported.length} {result.imported.length === 1 ? "song" : "songs"}
                </p>
                {result.skipped.length > 0 && (
                  <p className="text-[12.5px] text-on-surface-variant leading-relaxed">
                    Skipped {result.skipped.length} already in your library: {result.skipped.join(", ")}.
                  </p>
                )}
              </div>
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={onClose}
                className="btn-primary rounded-lg px-4 py-1.5 text-[12.5px] font-semibold"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-5 space-y-4">
            {/* Hidden fallback file input for non-Tauri browser environments */}
            <input
              ref={fileRef}
              type="file"
              multiple
              accept=".pptx,.txt,.xml,.text,.lyrics,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/xml,application/xml"
              onChange={(e) => void onFiles(e.target.files)}
              className="hidden"
            />

            {/* Mode Switcher */}
            <div className="inline-flex p-1 rounded-xl bg-surface-container-low border border-outline-variant/60">
              {([
                { id: "files", label: "Files or folder", icon: "folder_open" },
                { id: "paste", label: "Paste lyrics", icon: "content_paste" },
              ] as { id: ImportTab; label: string; icon: string }[]).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setTab(item.id)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-body-ui text-[12.5px] font-semibold transition-colors ${
                      active
                        ? "bg-surface text-on-surface shadow-xs"
                        : "text-on-surface-variant hover:text-on-surface"
                    }`}
                  >
                    <span className="material-symbols-outlined !text-[16px]">{item.icon}</span>
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            {tab === "files" ? (
              <div key="files" className="motion-fade space-y-3">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    if (!dragOver) setDragOver(true);
                  }}
                  onDragLeave={() => setDragOver(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOver(false);
                    void onFiles(e.dataTransfer.files);
                  }}
                  className={`rounded-2xl border-2 border-dashed px-5 py-6 text-center transition-colors ${
                    dragOver
                      ? "border-primary bg-primary/8"
                      : "border-outline-variant/70 bg-surface-container-lowest/70"
                  }`}
                >
                  <div className="mx-auto w-10 h-10 rounded-full bg-primary/10 text-primary flex items-center justify-center mb-2.5">
                    <span className="material-symbols-outlined text-[21px]">upload_file</span>
                  </div>
                  <p className="font-body-ui text-[13.5px] font-semibold text-on-surface">
                    Choose song files or a folder
                  </p>
                  <p className="mt-1 font-body-ui text-[12px] text-on-surface-variant max-w-md mx-auto leading-relaxed">
                    Supports PowerPoint (.pptx), ProPresenter, EasyWorship, OpenSong, OpenLyrics (.xml), and text / CCLI SongSelect files.
                  </p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void pickPaths(false)}
                      className="btn-primary rounded-lg px-3.5 py-1.5 text-[12.5px] font-body-ui font-semibold flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <span className="material-symbols-outlined !text-[16px]">description</span>
                      <span>Choose files…</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void pickPaths(true)}
                      className="ctl rounded-lg px-3.5 py-1.5 text-[12.5px] font-body-ui font-semibold text-on-surface flex items-center gap-1.5 disabled:opacity-40"
                    >
                      <span className="material-symbols-outlined !text-[16px]">folder</span>
                      <span>Choose folder…</span>
                    </button>
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    aria-expanded={showTips}
                    onClick={() => setShowTips((v) => !v)}
                    className="inline-flex items-center gap-1.5 font-body-ui text-[12px] font-medium text-on-surface-variant hover:text-on-surface transition-colors"
                  >
                    <span className="material-symbols-outlined !text-[16px]">help_outline</span>
                    <span>Where to find files in EasyWorship, ProPresenter, or OpenSong</span>
                    <span
                      className="material-symbols-outlined !text-[16px] motion-chevron"
                      data-open={showTips}
                      aria-hidden="true"
                    >
                      expand_more
                    </span>
                  </button>
                  <div className="motion-collapse" data-open={showTips} aria-hidden={!showTips}>
                    <div className="motion-collapse-body">
                      <div className="mt-2 rounded-xl border border-outline-variant/60 bg-surface-container-low/60 p-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {SUPPORTED_PROGRAMS.map((item) => (
                          <div key={item.name} className="space-y-0.5">
                            <p className="font-body-ui text-[12px] font-semibold text-on-surface">{item.name}</p>
                            <p className="font-body-ui text-[11.5px] text-on-surface-variant leading-snug">
                              {item.detail}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <div key="paste" className="motion-fade space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="import-paste-lyrics" className="font-body-ui text-[12.5px] font-semibold text-on-surface">
                    Paste song lyrics
                  </label>
                  <span className="font-body-ui text-[11.5px] text-on-surface-variant">
                    Title on line 1, then Verse 1, Chorus…
                  </span>
                </div>
                <textarea
                  id="import-paste-lyrics"
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && pasted.trim() && !busy) {
                      e.preventDefault();
                      void addPasted();
                    }
                  }}
                  rows={6}
                  placeholder={"Amazing Grace\n\nVerse 1\nAmazing grace, how sweet the sound\nThat saved a wretch like me…"}
                  className="field w-full rounded-xl px-3.5 py-2.5 text-[13px] font-body-ui text-on-surface outline-none resize-y"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="font-body-ui text-[11.5px] text-on-surface-variant">
                    {candidates.length > 0
                      ? "Add another song or import the list below."
                      : "Click Add to stage multiple songs, or click Import directly."}
                  </span>
                  <button
                    type="button"
                    disabled={!pasted.trim() || busy}
                    onClick={() => void addPasted()}
                    className="ctl rounded-lg px-3 py-1.5 text-[12px] font-body-ui font-semibold text-on-surface disabled:opacity-40 shrink-0"
                  >
                    Add to list
                  </button>
                </div>
              </div>
            )}

            {errors.length > 0 && (
              <div className="rounded-xl border border-error/35 bg-error/8 px-3.5 py-2.5 space-y-1">
                {errors.map((e, i) => (
                  <p key={i} className="text-[12px] text-error font-body-ui leading-snug">
                    {e}
                  </p>
                ))}
              </div>
            )}

            {candidates.length > 0 && (
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-body-ui text-[12.5px] font-semibold text-on-surface">
                    Ready to import ({selectedCount} of {candidates.length})
                  </span>
                  <div className="flex items-center gap-2 text-[12px] font-body-ui">
                    <button
                      type="button"
                      onClick={() =>
                        setCandidates((prev) => prev.map((x) => ({ ...x, selected: !allSelected })))
                      }
                      className="text-primary hover:underline font-medium"
                    >
                      {allSelected ? "Deselect all" : "Select all"}
                    </button>
                    <span className="text-outline-variant">·</span>
                    <button
                      type="button"
                      onClick={() => setCandidates([])}
                      className="text-on-surface-variant hover:text-error font-medium"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                <ul className="divide-y divide-outline-variant/60 rounded-xl border border-outline-variant/70 max-h-56 overflow-y-auto bg-surface-container-lowest/50">
                  {candidates.map((c) => (
                    <li key={c.id} className="motion-item flex items-center gap-2 pr-2">
                      <label className="flex-1 min-w-0 flex items-start gap-3 px-3 py-2.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={c.selected}
                          onChange={() =>
                            setCandidates((prev) =>
                              prev.map((x) => (x.id === c.id ? { ...x, selected: !x.selected } : x)),
                            )
                          }
                          className="mt-0.5 accent-primary shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block font-body-ui text-[13px] font-medium text-on-surface truncate">
                            {c.song.title}
                          </span>
                          <span className="block font-body-ui text-[11.5px] text-on-surface-variant truncate">
                            {c.song.sections.length} sections
                            {c.song.author ? ` · ${c.song.author}` : ""}
                            {c.song.ccli_number ? ` · CCLI ${c.song.ccli_number}` : ""}
                            {c.source ? ` · ${c.source}` : ""}
                          </span>
                        </span>
                      </label>
                      <button
                        type="button"
                        onClick={() => setCandidates((prev) => prev.filter((x) => x.id !== c.id))}
                        aria-label={`Remove ${c.song.title}`}
                        className="p-1 rounded text-on-surface-variant hover:text-error transition-colors shrink-0"
                      >
                        <span className="material-symbols-outlined !text-[16px]">close</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {!result && (
          <footer className="flex flex-wrap items-center justify-between gap-2 px-6 py-3.5 border-t border-outline-variant shrink-0">
            <div className="flex items-center gap-2">
              {teamCaps.canWrite && teamCaps.orgId && (
                <div className="flex items-center rounded-lg border border-outline-variant overflow-hidden text-[12px] font-body-ui">
                  <button
                    type="button"
                    onClick={() => setTargetScope("personal")}
                    className={`px-2.5 py-1 transition-colors ${
                      targetScope === "personal"
                        ? "btn-primary"
                        : "text-on-surface-variant hover:bg-surface-container-low"
                    }`}
                  >
                    Personal
                  </button>
                  <button
                    type="button"
                    onClick={() => setTargetScope("team")}
                    className={`px-2.5 py-1 transition-colors ${
                      targetScope === "team"
                        ? "btn-primary"
                        : "text-on-surface-variant hover:bg-surface-container-low"
                    }`}
                  >
                    Team ({teamCaps.orgName ?? "Org"})
                  </button>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="ctl rounded-lg px-3.5 py-1.5 text-[12.5px] font-body-ui font-medium text-on-surface-variant"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!canPrimaryImport}
                onClick={() => void doImport()}
                className="btn-primary rounded-lg px-4 py-1.5 text-[12.5px] font-body-ui font-semibold disabled:opacity-40"
              >
                {busy
                  ? "Importing…"
                  : selectedCount > 0
                    ? `Import ${selectedCount} ${selectedCount === 1 ? "song" : "songs"}`
                    : "Import"}
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}
