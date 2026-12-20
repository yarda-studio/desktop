import test from "node:test";
import assert from "node:assert/strict";
import { parseSpokenScripture } from "./spokenRefParser.ts";

test("parses numeric and spoken-word references with ordinals", () => {
  const a = parseSpokenScripture("Turn with me to John chapter 3 verse 16");
  assert.deepEqual(a.ref, { book: "John", chapter: 3, verse: 16, endVerse: undefined });
  assert.equal(a.kind, "absolute");

  const b = parseSpokenScripture("First Corinthians chapter thirteen verses four through seven");
  assert.deepEqual(b.ref, { book: "1 Corinthians", chapter: 13, verse: 4, endVerse: 7 });

  const c = parseSpokenScripture("Look at Psalm one nineteen verse nine");
  assert.deepEqual(c.ref, { book: "Psalms", chapter: 119, verse: 9, endVerse: undefined });
});

test("handles STT soundalikes and single-chapter books", () => {
  const a = parseSpokenScripture("Open to second currents chapter five verse seventeen");
  assert.deepEqual(a.ref, { book: "2 Corinthians", chapter: 5, verse: 17, endVerse: undefined });

  const b = parseSpokenScripture("Look at Jude twenty four");
  assert.deepEqual(b.ref, { book: "Jude", chapter: 1, verse: 24, endVerse: undefined });

  const c = parseSpokenScripture("Turn to revelations twenty one");
  assert.deepEqual(c.ref, { book: "Revelation", chapter: 21, verse: 1, endVerse: undefined });
});

test("handles self-corrections by picking the corrected reference", () => {
  const res = parseSpokenScripture("Wait no, not Isaiah 29, Jeremiah 29:11");
  assert.equal(res.isCorrection, true);
  assert.deepEqual(res.ref, { book: "Jeremiah", chapter: 29, verse: 11, endVerse: undefined });
});

test("resolves relative verse and chapter jumps from activeRef", () => {
  const active = { book: "Romans", chapter: 8, verse: 1 };
  const down = parseSpokenScripture("now look down at verse twenty eight", active);
  assert.equal(down.kind, "relative");
  assert.deepEqual(down.ref, { book: "Romans", chapter: 8, verse: 28, endVerse: undefined });

  const back = parseSpokenScripture("back up two verses", { book: "Romans", chapter: 8, verse: 10 });
  assert.deepEqual(back.ref, { book: "Romans", chapter: 8, verse: 8 });

  const nextCh = parseSpokenScripture("let's move to the next chapter", active);
  assert.deepEqual(nextCh.ref, { book: "Romans", chapter: 9, verse: 1 });
});

test("extracts spoken Greek/Hebrew Strong's study cues", () => {
  const res = parseSpokenScripture("Remember the Greek word agape means unconditional love");
  assert.equal(res.strongsQuery, "agape");

  const code = parseSpokenScripture("Look at Strong's G26 right there");
  assert.equal(code.strongsQuery, "G26");
});

test("'to' is a preposition, not an ordinal: never produces a wrong numbered book", () => {
  assert.deepEqual(parseSpokenScripture("turn to John 3:16").ref, { book: "John", chapter: 3, verse: 16, endVerse: undefined });
  assert.equal(parseSpokenScripture("turn to Peter 1 3").ref, null);
});

test("'one sixteen' falls back to chapter 1 verse 16 when 116 is not a chapter", () => {
  const ref = parseSpokenScripture("Genesis one twenty six").ref;
  assert.equal(ref?.chapter, 1);
  assert.equal(ref?.verse, 26);
  assert.equal(parseSpokenScripture("Psalm one nineteen").ref?.chapter, 119);
});

test("filler 'I mean' is not a self-correction", () => {
  assert.equal(parseSpokenScripture("I mean God is good, Romans 8:28").isCorrection, false);
  assert.equal(parseSpokenScripture("wait no, Jeremiah 29:11").isCorrection, true);
});

test("returns exact matched phrase and character span in original transcript", () => {
  const abs = parseSpokenScripture("Please turn with me to John 3:16 today.");
  assert.equal(abs.matchedText, "John 3:16");
  assert.equal(
    "Please turn with me to John 3:16 today.".slice(abs.matchStart!, abs.matchEnd!),
    "John 3:16",
  );

  const rel = parseSpokenScripture("Now let's look at the next verse together", {
    book: "John",
    chapter: 3,
    verse: 16,
  });
  assert.equal(rel.matchedText, "next verse");
});

test("handles 'book of <Book>' and short filler gaps before chapter or verse", () => {
  const jude = parseSpokenScripture("Turn to the book of Jude, let's look at verse 24");
  assert.deepEqual(jude.ref, { book: "Jude", chapter: 1, verse: 24, endVerse: undefined });

  const judeRange = parseSpokenScripture("Turn to the book of Jude verses 24 to 25");
  assert.deepEqual(judeRange.ref, { book: "Jude", chapter: 1, verse: 24, endVerse: 25 });

  const romans = parseSpokenScripture("Open to Romans, let's look at chapter 8 verses 28 to 30");
  assert.deepEqual(romans.ref, { book: "Romans", chapter: 8, verse: 28, endVerse: 30 });

  const cueOnly = parseSpokenScripture("Turn to the book of Jude.");
  assert.equal(cueOnly.ref, null);
  assert.equal(cueOnly.mentionedBook, "Jude");
});

test("resolves 'vs', 'go back to verse 1', standalone chapter jumps, and history return cues", () => {
  const rev8 = { book: "Revelation", chapter: 10, verse: 8 };
  assert.deepEqual(parseSpokenScripture("let's go back to verse 1", rev8).ref, {
    book: "Revelation",
    chapter: 10,
    verse: 1,
    endVerse: undefined,
  });
  assert.deepEqual(parseSpokenScripture("now look at vs 8", rev8).ref, {
    book: "Revelation",
    chapter: 10,
    verse: 8,
    endVerse: undefined,
  });
  assert.deepEqual(parseSpokenScripture("let's look at chapter 11 verse 3", rev8).ref, {
    book: "Revelation",
    chapter: 11,
    verse: 3,
    endVerse: undefined,
  });

  const backToPrev = parseSpokenScripture(
    "Let's go back to the previous verse",
    { book: "John", chapter: 3, verse: 16 },
    [{ book: "John", chapter: 3, verse: 16 }, rev8],
  );
  assert.deepEqual(backToPrev.ref, rev8);

  // Person names after titles must not arm pendingBook
  const sisEzekiel = parseSpokenScripture("And then, sister Ezekiel, we've discussed all this in details.");
  assert.equal(sisEzekiel.ref, null);
  assert.equal(sisEzekiel.mentionedBook, null);

  const broMark = parseSpokenScripture("and here is brother Mark again at a location at the West.");
  assert.equal(broMark.ref, null);
  assert.equal(broMark.mentionedBook, null);
});
