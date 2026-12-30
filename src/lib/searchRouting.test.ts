import { test } from "node:test";
import * as assert from "node:assert/strict";
import { routeQuery } from "./searchRouting.ts";
import { parseScriptureInput } from "./scriptureRef.ts";

test("words that begin a book name stay words until a number follows", () => {
  for (const q of ["son", "son of man", "song", "judge", "number", "roman", "act", "first the kingdom", "john the baptist"]) {
    assert.equal(routeQuery(q).kind, "word", q);
  }
  for (const q of ["song 2", "judge 4", "roman 8", "act 2", "judges", "ps 23", "jn 3:16", "john"]) {
    assert.equal(routeQuery(q).kind, "reference", q);
  }
});

test("references are read however they are written", () => {
  const read = (q: string) => {
    const { matchedBook, suggestions, chapter, verse } = parseScriptureInput(q);
    return `${matchedBook ?? suggestions[0]} ${chapter}:${verse}`;
  };
  assert.equal(read("first corinthians 13"), "1 Corinthians 13:null");
  assert.equal(read("2nd timothy 3 16"), "2 Timothy 3:16");
  assert.equal(read("III John 1"), "3 John 1:null");
  assert.equal(read("revelations 3"), "Revelation 3:null");
  assert.equal(read("song of songs 2"), "Song of Solomon 2:null");
  assert.equal(read("jn 3 16"), "John 3:16");
  assert.equal(read("jn 3.16"), "John 3:16");
  assert.equal(read("john 3 verse 16"), "John 3:16");
  assert.equal(read("1 john 4 v 8"), "1 John 4:8");
  assert.equal(read("1 samuel 12"), "1 Samuel 12:null");
  assert.equal(read("psalm 119:105"), "Psalms 119:105");
});
