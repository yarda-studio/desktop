import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { VerseRef } from "../store/app";
import { parseScriptureInput } from "../lib/scriptureRef";
import { parseLocalJump } from "../lib/localJump";
import { validateScriptureRef } from "../data/versification";

interface Options {
  value: string;
  setValue: (v: string) => void;
  setOpen: (open: boolean) => void;
  inputRef: React.MutableRefObject<HTMLInputElement | null>;
  /** What "v5", "c2v5" and "jn 3" resolve against (the live ref, or a console's preview ref). */
  baseRef: VerseRef;
  goTo: (ref: VerseRef) => void;
}

/**
 * The reference-typing behaviour shared by every "jump to a verse" input
 * (Study's ScriptureNav and the Live Show bar): book completion, the "v5" / "c2v5" shorthand,
 * the resolved-reference preview, chapter/verse bounds validation, and the Space/Enter keys.
 * State and rendering stay with the caller; this only turns typed text into suggestions and actions.
 */
export function useScriptureInput({ value, setValue, setOpen, inputRef, baseRef, goTo }: Options) {
  const jump = parseLocalJump(value);
  const { matchedBook, suggestions, chapter, verse, refPart, bookPart } = parseScriptureInput(value);
  const showDropdown = suggestions.length > 0 && !matchedBook && !jump;
  const canNavigate = !!(jump || matchedBook || suggestions.length > 0);

  const [submittedError, setSubmittedError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const shakeRafRef = useRef<number | null>(null);

  useEffect(() => {
    setSubmittedError(null);
    setShaking(false);
    if (shakeRafRef.current !== null) {
      cancelAnimationFrame(shakeRafRef.current);
      shakeRafRef.current = null;
    }
  }, [value]);

  useEffect(() => () => {
    if (shakeRafRef.current !== null) cancelAnimationFrame(shakeRafRef.current);
  }, []);

  function triggerError(message: string) {
    setSubmittedError(message);
    setOpen(true);
    setShaking(false);
    if (shakeRafRef.current !== null) cancelAnimationFrame(shakeRafRef.current);
    shakeRafRef.current = requestAnimationFrame(() => {
      shakeRafRef.current = null;
      setShaking(true);
    });
  }

  function clearError() {
    setSubmittedError(null);
    setShaking(false);
  }

  function clearShake() {
    setShaking(false);
  }

  // After selecting / completing a book, put it in the input with a trailing space
  function applyBook(book: string) {
    setValue(refPart ? `${book} ${refPart}` : `${book} `);
    setOpen(true);
    inputRef.current?.focus();
  }

  const previewBook = matchedBook ?? (suggestions.length === 1 ? suggestions[0] : null);
  const previewError = jump
    ? validateScriptureRef(baseRef.book, jump.chapter ?? baseRef.chapter, jump.verse)
    : previewBook && (chapter !== null || verse !== null)
      ? validateScriptureRef(previewBook, chapter, verse)
      : null;

  const targetBook = jump ? baseRef.book : (matchedBook ?? suggestions[0] ?? null);
  const targetChapter = jump ? (jump.chapter ?? baseRef.chapter) : chapter;
  const targetVerse = jump ? jump.verse : verse;
  const targetError = targetBook ? validateScriptureRef(targetBook, targetChapter, targetVerse) : null;

  function navigate() {
    if (targetError) {
      triggerError(targetError);
      return;
    }
    if (jump) {
      goTo({ book: baseRef.book, chapter: jump.chapter ?? baseRef.chapter, verse: jump.verse });
    } else {
      const book = matchedBook ?? suggestions[0];
      if (!book) return;
      goTo({ book, chapter: chapter ?? 1, verse: verse ?? 1 });
    }
    clearError();
    setValue("");
    setOpen(false);
  }

  /** Space handling: completes a book name, or inserts ":" after a chapter number. */
  function handleSpace(e: KeyboardEvent<HTMLInputElement>) {
    if (!matchedBook && suggestions.length > 0 && /^\d+\s*$/.test(bookPart)) {
      // Just a number so far ("1", "2"): it could be any of several books, so don't pick
      // one. Keep typing the name ("1 s" + space → 1 Samuel). One space only.
      if (/\s$/.test(value)) e.preventDefault();
    } else if (!matchedBook && suggestions.length > 0) {
      // "mat" + space -> "Matthew " — same completion Tab used to do.
      e.preventDefault();
      applyBook(suggestions[0]);
    } else if (matchedBook && /^\d+$/.test(refPart)) {
      // Chapter typed, no ":" yet — "Matthew 1" + space -> "Matthew 1:",
      // so the next keys typed are straight into the verse number.
      e.preventDefault();
      setValue(`${matchedBook} ${refPart}:`);
    } else if (matchedBook && refPart.includes(":")) {
      // Verse digits already started — a literal space here would land
      // inside "chapter:verse" and break the parse, so swallow it instead
      // of inserting anything.
      e.preventDefault();
    }
    // Otherwise (no matched book and no suggestions yet, or a book just
    // matched with nothing typed after it) fall through to a normal space.
  }

  const errorText = submittedError ?? (!showDropdown ? previewError : null);

  // The resolved reference, shown once the book is confirmed and the chapter known.
  const previewText = errorText
    ? null
    : jump
    ? `${baseRef.book} ${jump.chapter ?? baseRef.chapter}:${jump.verse}`
    : previewBook && chapter !== null
    ? `${previewBook} ${chapter}${verse !== null ? `:${verse}` : ""}`
    : null;

  const hasError = submittedError !== null;
  const spaceAccepts = !/^\d+\s*$/.test(bookPart);
  return {
    matchedBook,
    suggestions,
    showDropdown,
    spaceAccepts,
    canNavigate,
    previewText,
    errorText,
    hasError,
    shaking,
    clearError,
    clearShake,
    applyBook,
    navigate,
    handleSpace,
  };
}
