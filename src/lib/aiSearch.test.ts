import test, { describe } from "node:test";
import assert from "node:assert/strict";
import {
  extractLocalFtsQuery,
  findActiveModuleQuoteHits,
  mergeAiAndQuoteHits,
  sanitizeHits,
} from "./aiSearch.ts";

describe("aiSearch active translation quote helpers", () => {
  test("extractLocalFtsQuery builds clean terms only for multi-word quote candidates", () => {
    assert.equal(extractLocalFtsQuery("hope"), null);
    assert.equal(extractLocalFtsQuery("what to do when I'm afraid"), null);
    assert.equal(
      extractLocalFtsQuery("startled and gripped with fear"),
      "startled gripped fear",
    );
    assert.equal(
      extractLocalFtsQuery("De tal manera amó Dios al mundo"),
      "tal manera amó dios mundo",
    );
  });

  test("findActiveModuleQuoteHits matches BSB wording and strips FTS mark tags", () => {
    const localResults = [
      {
        book: "Luke",
        chapter: 1,
        verse: 12,
        text: "When Zechariah saw him, he was <mark>startled</mark> and <mark>gripped</mark> with <mark>fear</mark>.",
      },
    ];
    const hits = findActiveModuleQuoteHits(
      "startled and gripped with fear",
      localResults,
      [],
    );
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0], {
      book: "Luke",
      chapter: 1,
      verse: 12,
      score: 1,
      confidence: "match",
    });
  });

  test("findActiveModuleQuoteHits skips verses already covered by a cloud hit range", () => {
    const localResults = [
      {
        book: "Luke",
        chapter: 1,
        verse: 12,
        text: "When Zechariah saw him, he was startled and gripped with fear.",
      },
    ];
    const cloudHits = sanitizeHits([
      { book: "Luke", chapter: 1, verse: 11, end_verse: 13, score: 0.95, confidence: "match" },
    ]);
    assert.deepEqual(
      findActiveModuleQuoteHits("startled and gripped with fear", localResults, cloudHits),
      [],
    );
  });

  test("findActiveModuleQuoteHits ignores non-contiguous topic coincidences and broad boilerplate", () => {
    const nonContiguous = [
      {
        book: "2 Chronicles",
        chapter: 15,
        verse: 5,
        text: "In those times there was no peace for him who went out, because great trouble afflicted them.",
      },
    ];
    assert.deepEqual(
      findActiveModuleQuoteHits("peace in times of trouble", nonContiguous, []),
      [],
    );

    const broadResults = Array.from({ length: 8 }, (_, idx) => ({
      book: "Isaiah",
      chapter: idx + 1,
      verse: 1,
      text: "Thus says the Lord to the people.",
    }));
    assert.deepEqual(
      findActiveModuleQuoteHits("Thus says the Lord", broadResults, []),
      [],
    );
  });

  test("mergeAiAndQuoteHits prepends unique local quote hits and respects cap", () => {
    const cloud = sanitizeHits([
      { book: "Psalms", chapter: 56, verse: 3, score: 0.9, confidence: "related" },
      { book: "Isaiah", chapter: 41, verse: 10, score: 0.8, confidence: "related" },
    ]);
    const quote = [
      { book: "Luke", chapter: 1, verse: 12, score: 1, confidence: "match" as const },
    ];
    const merged = mergeAiAndQuoteHits(cloud, quote, 2);
    assert.equal(merged.length, 2);
    assert.equal(merged[0].book, "Luke");
    assert.equal(merged[1].book, "Psalms");
  });
});
