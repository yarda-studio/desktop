/**
 * Inline rich-text helpers for song lyrics (`<i>...</i>` and `<u>...</u>`).
 *
 * Formatting is stored inline inside `SongSection.lyrics` so SQLite storage,
 * sync, and team sharing keep working with plain strings, and normalized per
 * line so slide chunking never splits an open tag across slides.
 */

export type RichStyle = "italic" | "underline";

export interface TextRun {
  text: string;
  italic?: boolean;
  underline?: boolean;
}

const TAG_RE = /<\/?(i|u)>/gi;

function sameFlags(a: TextRun, b: TextRun): boolean {
  return Boolean(a.italic) === Boolean(b.italic) && Boolean(a.underline) === Boolean(b.underline);
}

function pushRun(out: TextRun[], run: TextRun) {
  if (!run.text) return;
  const prev = out[out.length - 1];
  if (prev && sameFlags(prev, run)) {
    prev.text += run.text;
  } else {
    out.push({
      text: run.text,
      ...(run.italic ? { italic: true } : {}),
      ...(run.underline ? { underline: true } : {}),
    });
  }
}

/** Parse `<i>...</i>` and `<u>...</u>` tags into flat styled text runs. */
export function parseRichText(input: string): TextRun[] {
  if (!input) return [];
  const runs: TextRun[] = [];
  let italicDepth = 0;
  let underlineDepth = 0;
  let lastIndex = 0;

  TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG_RE.exec(input)) !== null) {
    if (match.index > lastIndex) {
      pushRun(runs, {
        text: input.slice(lastIndex, match.index),
        italic: italicDepth > 0,
        underline: underlineDepth > 0,
      });
    }
    const raw = match[0];
    const closing = raw.startsWith("</");
    const tag = match[1].toLowerCase();
    if (tag === "i") {
      italicDepth = closing ? Math.max(0, italicDepth - 1) : italicDepth + 1;
    } else if (tag === "u") {
      underlineDepth = closing ? Math.max(0, underlineDepth - 1) : underlineDepth + 1;
    }
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < input.length) {
    pushRun(runs, {
      text: input.slice(lastIndex),
      italic: italicDepth > 0,
      underline: underlineDepth > 0,
    });
  }

  return runs;
}

/** Remove `<i>` / `<u>` formatting tags, leaving plain display text. */
export function stripRichTags(input: string): string {
  return input.replace(TAG_RE, "");
}

/** Serialize runs back into minimal `<i>` / `<u>` markup. */
export function serializeRuns(runs: TextRun[]): string {
  const merged: TextRun[] = [];
  for (const r of runs) pushRun(merged, r);

  let out = "";
  let curItalic = false;
  let curUnderline = false;

  for (const run of merged) {
    const nextItalic = Boolean(run.italic);
    const nextUnderline = Boolean(run.underline);

    if (curUnderline && !nextUnderline) {
      out += "</u>";
      curUnderline = false;
    }
    if (curItalic && !nextItalic) {
      out += "</i>";
      curItalic = false;
    }
    if (!curItalic && nextItalic) {
      out += "<i>";
      curItalic = true;
    }
    if (!curUnderline && nextUnderline) {
      out += "<u>";
      curUnderline = true;
    }
    out += run.text;
  }

  if (curUnderline) out += "</u>";
  if (curItalic) out += "</i>";
  return out;
}

/** Split runs on `\n` so each line has self-contained, balanced tags. */
export function normalizeRichLines(input: string): string {
  const normalized = input.replace(/\r\n?/g, "\n");
  const runs = parseRichText(normalized);
  const lines: TextRun[][] = [[]];

  for (const run of runs) {
    const parts = run.text.split("\n");
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) lines.push([]);
      if (parts[i]) {
        pushRun(lines[lines.length - 1], {
          text: parts[i],
          italic: run.italic,
          underline: run.underline,
        });
      }
    }
  }

  return lines.map(serializeRuns).join("\n");
}

function trimEndRuns(runs: TextRun[]): TextRun[] {
  const next = runs.map((r) => ({ ...r }));
  while (next.length > 0) {
    const last = next[next.length - 1];
    last.text = last.text.replace(/\s+$/, "");
    if (last.text.length === 0) next.pop();
    else break;
  }
  return next;
}

function trimStartRuns(runs: TextRun[]): TextRun[] {
  const next = runs.map((r) => ({ ...r }));
  while (next.length > 0) {
    const first = next[0];
    first.text = first.text.replace(/^\s+/, "");
    if (first.text.length === 0) next.shift();
    else break;
  }
  return next;
}

/** Split a formatted block at plain-text selection offsets while preserving balanced tags on both sides. */
export function sliceRichByPlainOffsets(
  input: string,
  plainStart: number,
  plainEnd: number,
): { before: string; after: string } {
  const runs = parseRichText(input.replace(/\r\n?/g, "\n"));
  const beforeRuns: TextRun[] = [];
  const afterRuns: TextRun[] = [];
  let pos = 0;

  for (const run of runs) {
    const len = run.text.length;
    const runStart = pos;
    const runEnd = pos + len;
    pos = runEnd;

    if (runStart < plainStart) {
      const cut = Math.min(len, plainStart - runStart);
      pushRun(beforeRuns, { ...run, text: run.text.slice(0, cut) });
    }
    if (runEnd > plainEnd) {
      const cut = Math.max(0, plainEnd - runStart);
      pushRun(afterRuns, { ...run, text: run.text.slice(cut) });
    }
  }

  return {
    before: normalizeRichLines(serializeRuns(trimEndRuns(beforeRuns))),
    after: normalizeRichLines(serializeRuns(trimStartRuns(afterRuns))),
  };
}

/** Toggle italic or underline across a plain-text `[start, end)` range. */
export function toggleStyleInRange(
  input: string,
  start: number,
  end: number,
  style: RichStyle,
): string {
  if (start >= end) return normalizeRichLines(input);
  const runs = parseRichText(input.replace(/\r\n?/g, "\n"));
  const selectedRuns: TextRun[] = [];
  const sliced: { run: TextRun; inRange: boolean }[] = [];
  let pos = 0;

  for (const run of runs) {
    const len = run.text.length;
    const runStart = pos;
    const runEnd = pos + len;
    pos = runEnd;

    if (runEnd <= start || runStart >= end) {
      sliced.push({ run, inRange: false });
      continue;
    }

    const relStart = Math.max(0, start - runStart);
    const relEnd = Math.min(len, end - runStart);
    if (relStart > 0) {
      sliced.push({ run: { ...run, text: run.text.slice(0, relStart) }, inRange: false });
    }
    const mid: TextRun = { ...run, text: run.text.slice(relStart, relEnd) };
    if (mid.text) {
      selectedRuns.push(mid);
      sliced.push({ run: mid, inRange: true });
    }
    if (relEnd < len) {
      sliced.push({ run: { ...run, text: run.text.slice(relEnd) }, inRange: false });
    }
  }

  const nonSpaceSelected = selectedRuns.filter((r) => r.text.trim().length > 0);
  const targetList = nonSpaceSelected.length > 0 ? nonSpaceSelected : selectedRuns;
  const allActive = targetList.length > 0 && targetList.every((r) => Boolean(r[style]));

  const nextRuns = sliced.map(({ run, inRange }) =>
    inRange ? { ...run, [style]: !allActive } : run,
  );
  return normalizeRichLines(serializeRuns(nextRuns));
}

/** Escape text for HTML rendering inside contentEditable. */
export function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Render formatted lyrics into per-line `<div>` HTML for contentEditable. */
export function richTextToEditableHtml(input: string): string {
  const normalized = normalizeRichLines(input);
  const lines = normalized.split("\n");
  return lines
    .map((line) => {
      if (!line) return "<div><br></div>";
      const runs = parseRichText(line);
      if (runs.length === 0) return "<div><br></div>";
      const inner = runs
        .map((run) => {
          let html = escapeHtmlText(run.text);
          if (run.underline) html = `<u>${html}</u>`;
          if (run.italic) html = `<i>${html}</i>`;
          return html;
        })
        .join("");
      return `<div>${inner}</div>`;
    })
    .join("");
}
