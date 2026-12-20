import test, { describe } from "node:test";
import assert from "node:assert/strict";
import { BIBLE_BOOKS } from "./books.ts";
import {
  CHAPTER_COUNTS,
  VERSE_COUNTS,
  getBookChapterCount,
  getChapterVerseCount,
  validateScriptureRef,
} from "./versification.ts";
import { parseScriptureInput } from "../lib/scriptureRef.ts";

describe("versification tables", () => {
  test("covers all 66 books and 1189 chapters", () => {
    assert.equal(CHAPTER_COUNTS.length, BIBLE_BOOKS.length);
    const totalChapters = CHAPTER_COUNTS.reduce((a, b) => a + b, 0);
    assert.equal(totalChapters, 1189);
    assert.equal(VERSE_COUNTS.length, totalChapters);
  });

  test("returns expected chapter and verse counts", () => {
    assert.equal(getBookChapterCount("Jeremiah"), 52);
    assert.equal(getChapterVerseCount("Jeremiah", 3), 25);
    assert.equal(getChapterVerseCount("Jeremiah", 52), 34);
    assert.equal(getChapterVerseCount("Jeremiah", 53), null);
    assert.equal(getBookChapterCount("Obadiah"), 1);
    assert.equal(getChapterVerseCount("Obadiah", 1), 21);
    assert.equal(getChapterVerseCount("Psalms", 119), 176);
    assert.equal(getChapterVerseCount("Revelation", 22), 21);
  });
});

describe("validateScriptureRef", () => {
  test("accepts valid references and partial references", () => {
    assert.equal(validateScriptureRef("Jeremiah", null, null), null);
    assert.equal(validateScriptureRef("Jeremiah", 3, null), null);
    assert.equal(validateScriptureRef("Jeremiah", 3, 25), null);
    assert.equal(validateScriptureRef("Obadiah", 1, 21), null);
  });

  test("rejects out-of-range verses with chapter verse count", () => {
    assert.equal(validateScriptureRef("Jeremiah", 3, 334), "Jeremiah 3 only has 25 verses");
    assert.equal(validateScriptureRef("Jeremiah", 3, 0), "Jeremiah 3 only has 25 verses");
    assert.equal(validateScriptureRef("Obadiah", 1, 22), "Obadiah 1 only has 21 verses");
  });

  test("rejects out-of-range chapters (even if verse is also wrong) with book chapter count", () => {
    assert.equal(validateScriptureRef("Jeremiah", 99, 334), "Jeremiah only has 52 chapters");
    assert.equal(validateScriptureRef("Jeremiah", 0, null), "Jeremiah only has 52 chapters");
    assert.equal(validateScriptureRef("Obadiah", 2, null), "Obadiah only has 1 chapter");
  });
});

describe("parseScriptureInput with validation", () => {
  test("preserves 0 instead of collapsing to null while keeping trailing colon as null verse", () => {
    const zeroVerse = parseScriptureInput("Jeremiah 3:0");
    assert.equal(zeroVerse.matchedBook, "Jeremiah");
    assert.equal(zeroVerse.chapter, 3);
    assert.equal(zeroVerse.verse, 0);
    assert.equal(
      validateScriptureRef(zeroVerse.matchedBook!, zeroVerse.chapter, zeroVerse.verse),
      "Jeremiah 3 only has 25 verses",
    );

    const trailingColon = parseScriptureInput("Jeremiah 3:");
    assert.equal(trailingColon.chapter, 3);
    assert.equal(trailingColon.verse, null);
    assert.equal(
      validateScriptureRef(trailingColon.matchedBook!, trailingColon.chapter, trailingColon.verse),
      null,
    );
  });
});
