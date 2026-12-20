import { useEffect, useRef, useState } from "react";
import { useAppStore, type VerseRef } from "../../store/app";
import { useAiSearchStore, resumePendingQuestion } from "../../store/aiSearchStore";
import { useAccountStore } from "../../store/accountStore";
import { useEntitlementStore } from "../../features/entitlements";
import type { AiHit } from "../../lib/aiSearch";
import { useVerseTexts } from "./useVerseTexts";
import SignInForm from "../account/SignInForm";

const EXAMPLES = [
  "man and woman that lied in church and died for it",
  "Jesus calms the storm",
  "what to do when I'm afraid",
  "forgiving someone who hurt me",
];

interface Props {
  /** Loads the clicked verse (or verse range) into the Live Show preview and selects it. */
  onNavigate: (ref: VerseRef & { endVerse?: number }) => void;
  /** The verse currently in the preview, so its result stays highlighted. */
  activeRef: VerseRef;
  onClose: () => void;
  /** True when rendered inside the merged Ask Scripture | Listen dock header. */
  embedded?: boolean;
  /** Optional leading control (e.g. drag handle) in the standalone header. */
  headerStart?: React.ReactNode;
  /** Whether to show the close button in the standalone header. */
  showClose?: boolean;
  /** Optional pointer-down handler on the standalone header for drag-to-swap. */
  onHeaderPointerDown?: (e: React.PointerEvent) => void;
}

/** Natural-language scripture search: describe a passage, click a result to preview it. */
export default function AiSearchPanel({ onNavigate, activeRef, onClose, embedded = false, headerStart, showClose = true, onHeaderPointerDown }: Props) {
  const { phase, query, hits, error, quota, ask, ensureReady, reset } = useAiSearchStore();
  const accountStatus = useAccountStore((s) => s.status);
  const email = useAccountStore((s) => s.email);
  const openAccountModal = useAccountStore((s) => s.openModal);
  const primaryModule = useAppStore((s) => s.primaryModule);
  const isPooled = useEntitlementStore((s) => s.entitlements.pooled);
  const quotaPeriod = useEntitlementStore((s) => s.entitlements.quota_period);
  const [draft, setDraft] = useState(query);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ensureReady();
  }, [ensureReady]);

  const isSignedIn = accountStatus === "signedIn";

  // `ask` from the search bar's "?" prefix changes the stored query; show it here.
  useEffect(() => {
    setDraft(query);
  }, [query]);

  useEffect(() => {
    if (isSignedIn) inputRef.current?.focus();
  }, [isSignedIn]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, [draft, isSignedIn]);

  const { texts, missing, keyOf } = useVerseTexts(hits, primaryModule);
  const visible = hits.filter((h) => !missing.has(keyOf(h)));
  const canSubmit = draft.trim().length > 0 && phase !== "loading";

  function submit() {
    if (draft.trim()) ask(draft);
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {!embedded && (
        <div
          onPointerDown={onHeaderPointerDown}
          className={`shrink-0 flex items-center gap-2 px-[var(--c-hdr-px,14px)] py-[var(--c-hdr-py,8px)] border-b border-outline-variant ${onHeaderPointerDown ? "cursor-grab" : ""}`}
        >
          {headerStart}
          <span className="material-symbols-outlined text-[16px] text-primary shrink-0">auto_awesome</span>
          <h2 className="flex-1 min-w-0 truncate font-body-ui text-[length:var(--c-hdr-text,13px)] font-bold text-on-surface">
            Ask Scripture
          </h2>
          {isSignedIn && (
            <button
              onClick={openAccountModal}
              className="flex items-center gap-1 px-2 py-0.5 min-h-6 rounded-full text-[12px] font-body-ui ctl text-on-surface-variant max-w-[140px] truncate"
              title={`Signed in as ${email}. Click to view account.`}
            >
              <span className="material-symbols-outlined text-[14px]">account_circle</span>
              <span className="truncate">{email?.split("@")[0]}</span>
            </button>
          )}
          {showClose && (
            <button
              onClick={onClose}
              className="p-1 rounded-md ghost text-on-surface-variant hover:text-error hover:bg-error/10 transition-colors"
              title="Remove Ask Scripture module"
              aria-label="Remove Ask Scripture module"
            >
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          )}
        </div>
      )}

      {!isSignedIn ? (
        <div className="flex-1 min-h-0 overflow-y-auto p-3 flex flex-col">
          <div className="my-auto space-y-3 p-3.5 rounded-2xl bg-surface-container-low border border-outline-variant">
            <div className="flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px] text-primary">auto_awesome</span>
              <h3 className="font-body-ui text-[13px] font-bold text-on-surface">Sign in to Ask Scripture</h3>
            </div>
            <SignInForm
              intro="Sign in with your email to search scriptures using natural language. No password needed — we'll email you a one-time code."
              onSignedIn={resumePendingQuestion}
              className="space-y-3"
            />
          </div>
        </div>
      ) : (
        <>
          <div className="shrink-0 p-2.5 border-b border-outline-variant/70">
            <div className="rounded-xl bg-surface-container-low/75 border border-outline-variant focus-within:border-primary/60 focus-within:bg-surface-container-low focus-within:ring-2 focus-within:ring-primary/15 transition-all">
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    submit();
                  } else if (e.key === "Escape") {
                    e.currentTarget.blur();
                  }
                }}
                placeholder="Describe a verse, story, or topic…"
                aria-label="Describe a verse, story, or topic"
                maxLength={500}
                className="block w-full resize-none bg-transparent px-3 pt-2.5 pb-1 focus:outline-none font-body-ui text-[13px] leading-snug text-on-surface placeholder:text-on-surface-variant/75 max-h-24 overflow-y-auto"
              />
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2 pt-1">
                <div className="min-w-0 flex items-center gap-1.5 text-[11px] font-body-ui text-on-surface-variant">
                  {primaryModule && (
                    <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-on-surface/[0.06] font-metadata-mono text-[10.5px] font-medium text-on-surface-variant shrink-0">
                      {primaryModule}
                    </span>
                  )}
                  {quota ? (
                    <span
                      className={`truncate ${quota.remaining === 0 ? "text-error" : "text-on-surface-variant/85"}`}
                      title={`${quota.remaining} of ${quota.limit} ${isPooled ? "team searches" : "searches"} left ${quotaPeriod === "monthly" ? "this month" : "today"}`}
                    >
                      {quota.remaining} of {quota.limit} left {quotaPeriod === "monthly" ? "this mo" : "today"}
                    </span>
                  ) : (
                    <span className="truncate text-on-surface-variant/70">
                      Enter to search
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {(draft.length > 0 || phase !== "idle") && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraft("");
                        reset();
                        inputRef.current?.focus();
                      }}
                      className="inline-flex items-center justify-center h-7 w-7 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-on-surface/[0.07] transition-colors"
                      title="Clear search"
                      aria-label="Clear search"
                    >
                      <span className="material-symbols-outlined text-[15px] leading-none">close</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={submit}
                    disabled={!canSubmit}
                    title={phase === "loading" ? "Searching…" : "Find verses (Enter)"}
                    aria-label="Find verses"
                    className={`inline-flex items-center justify-center gap-1 h-7 px-2.5 rounded-lg font-body-ui text-[12px] font-semibold transition-all ${
                      canSubmit
                        ? "bg-primary text-on-primary shadow-sm hover:brightness-110 active:scale-[0.97]"
                        : "bg-on-surface/[0.08] text-on-surface-variant/45 cursor-not-allowed"
                    }`}
                  >
                    <span className={`material-symbols-outlined text-[15px] leading-none ${phase === "loading" ? "animate-spin" : ""}`}>
                      {phase === "loading" ? "progress_activity" : "search"}
                    </span>
                    <span>Find</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto p-1.5">
            {phase === "idle" && <Examples onPick={(t) => { setDraft(t); ask(t); }} />}
            {phase === "loading" && <Loading />}
            {phase === "error" && (
              <ErrorNote
                message={error ?? "Something went wrong"}
                onRetry={quota?.remaining === 0 ? undefined : () => ask(query)}
              />
            )}
            {phase === "done" && visible.length === 0 && (
              <p className="px-3 py-4 font-body-ui text-[12px] text-on-surface-variant text-center">
                No confident match found{primaryModule ? ` in ${primaryModule}` : ""}. Try describing it differently, or search the text with / in the search bar.
              </p>
            )}
            {phase === "done" && visible.some((h) => h.confidence === "unverified") && (
              <p className="mx-1 mb-1.5 px-2.5 py-1.5 rounded-lg border border-error/40 font-body-ui text-[12px] text-error" role="note">
                The accuracy check couldn't run, so these results are unchecked. Read each one before using it.
              </p>
            )}
            {phase === "done" && visible.length > 0 && (
              <ul className="space-y-1">
                {visible.map((h) => (
                  <ResultRow
                    key={keyOf(h)}
                    hit={h}
                    text={texts.get(keyOf(h))}
                    selected={
                      h.book === activeRef.book &&
                      h.chapter === activeRef.chapter &&
                      (h.endVerse && h.endVerse > h.verse
                        ? activeRef.verse >= h.verse && activeRef.verse <= h.endVerse
                        : h.verse === activeRef.verse)
                    }
                    onPick={() =>
                      onNavigate({
                        book: h.book,
                        chapter: h.chapter,
                        verse: h.verse,
                        ...(h.endVerse && h.endVerse > h.verse ? { endVerse: h.endVerse } : {}),
                      })
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}

const CONFIDENCE_LABEL: Record<string, { text: string; className: string; title: string }> = {
  match: { text: "Match", className: "bg-primary/15 text-primary", title: "Checked against the passage text: this is what you described" },
  related: { text: "Related", className: "bg-on-surface/10 text-on-surface-variant", title: "Checked: same subject, but not exactly what you described" },
  unverified: { text: "Unchecked", className: "border border-error/50 text-error", title: "The accuracy check couldn't run. Read the verse before using it" },
};

function ResultRow({ hit, text, selected, onPick }: { hit: AiHit; text: string | undefined; selected: boolean; onPick: () => void }) {
  const badge = hit.confidence ? CONFIDENCE_LABEL[hit.confidence] : undefined;
  const refLabel = `${hit.book} ${hit.chapter}:${hit.verse}${hit.endVerse && hit.endVerse !== hit.verse ? `-${hit.endVerse}` : ""}`;
  return (
    <li>
      <button
        onClick={onPick}
        className={`w-full text-left p-2 rounded-lg transition-colors flex flex-col gap-0.5 ${
          selected
            ? "bg-primary/15 border border-primary/40"
            : "hover:bg-surface-container-high border border-transparent"
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="font-metadata-mono text-[12px] font-bold text-primary">{refLabel}</span>
            {badge && (
              <span className={`text-[12px] font-body-ui font-medium px-1.5 py-0.5 rounded ${badge.className}`} title={badge.title}>
                {badge.text}
              </span>
            )}
          </div>
          <span className="font-metadata-mono text-[12px] text-on-surface-variant">
            {Math.round(hit.score * 100)}%
          </span>
        </div>
        {text && (
          <p className="font-body-ui text-[12px] text-on-surface-variant line-clamp-2 leading-snug">
            {text}
          </p>
        )}
      </button>
    </li>
  );
}

function Examples({ onPick }: { onPick: (text: string) => void }) {
  return (
    <div className="p-2 space-y-1.5">
      <p className="px-1 text-[11px] font-body-ui uppercase tracking-wider text-on-surface-variant/80 font-semibold">
        Try asking
      </p>
      <div className="flex flex-col gap-1">
        {EXAMPLES.map((ex) => (
          <button
            key={ex}
            type="button"
            onClick={() => onPick(ex)}
            className="group w-full text-left px-2.5 py-1.5 rounded-lg text-[12px] leading-snug font-body-ui text-on-surface/90 hover:text-on-surface bg-surface-container-low/40 hover:bg-surface-container-high border border-outline-variant/35 hover:border-outline-variant/80 transition-colors flex items-center gap-2"
          >
            <span className="material-symbols-outlined text-[14px] text-on-surface-variant/70 group-hover:text-primary shrink-0 transition-colors">
              search
            </span>
            <span className="min-w-0 flex-1">“{ex}”</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="p-6 flex flex-col items-center justify-center gap-2 text-on-surface-variant">
      <span className="material-symbols-outlined animate-spin text-[24px] text-primary">progress_activity</span>
      <p className="font-body-ui text-[12px]">Searching scripture…</p>
    </div>
  );
}

function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="p-4 flex flex-col items-center gap-2 text-center">
      <span className="material-symbols-outlined text-[24px] text-error">error</span>
      <p className="font-body-ui text-[12px] text-error">{message}</p>
      {onRetry && (
        <button onClick={onRetry} className="ctl rounded-md px-3 py-1 font-body-ui text-[12px] mt-1">
          Try again
        </button>
      )}
    </div>
  );
}
