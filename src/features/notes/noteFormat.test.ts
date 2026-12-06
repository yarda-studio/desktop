import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  applyMarkdownFormat,
  exportNotesAsMarkdown,
  parseInlineSegments,
  parseNoteBlocks,
} from "./noteFormat.ts";

describe("noteFormat", () => {
  it("parses bold, italic, and scripture references cleanly", () => {
    const segs = parseInlineSegments("Read **John 3:16** and *2 Cor 2:15* plus Ps 23:1-3.");
    const refs = segs.filter((s) => s.kind === "ref").map((s) => s.ref);
    assert.equal(refs.length, 1);
    assert.equal(refs[0].book, "Psalms");
    assert.equal(refs[0].chapter, 23);
    assert.equal(refs[0].verse, 1);
    assert.equal(refs[0].endVerse, 3);
    assert.ok(segs.some((s) => s.kind === "bold" && s.text === "John 3:16"));
    assert.ok(segs.some((s) => s.kind === "italic" && s.text === "2 Cor 2:15"));
  });

  it("parses headings and bullet blocks cleanly", () => {
    const blocks = parseNoteBlocks("# Sermon Title\n## Main Point\n- See Rom 8:28\nPlain paragraph");
    assert.equal(blocks.map((b) => b.kind).join(","), "h1,h2,bullet,paragraph");
    const bulletRef = blocks[2].segments.find((s) => s.kind === "ref");
    assert.ok(bulletRef && bulletRef.kind === "ref");
    assert.equal(bulletRef.ref.book, "Romans");
  });

  it("wraps selection and exports Markdown", () => {
    const res = applyMarkdownFormat("Grace alone", 0, 5, "bold");
    assert.equal(res.nextValue, "**Grace** alone");
    const md = exportNotesAsMarkdown([
      {
        id: 1,
        book: "John",
        chapter: 3,
        verse: 16,
        module_id: "KJV",
        content: "God so loved",
        created_at: "2026-12-05",
        updated_at: "2026-12-05",
      },
    ]);
    assert.ok(md.includes("## John 3:16 (KJV)"));
  });
});
