import { test } from "node:test";
import * as assert from "node:assert/strict";
import { findSongMatch, type Range, type SearchableSong } from "./searchMatch.ts";

const song: SearchableSong = {
  title: "We have heard the joyful sound",
  author: "Priscilla Owens",
  sections: [
    { label: "Verse 1", lines: ["We have heard the joyful sound:", "Jesus saves! Jesus saves!"] },
    { label: "Verse 2", lines: ["Waft it on the rolling tide;", "Tell to sinners far and wide,", "God’s own mercy----Even me!"] },
  ],
  extra: [{ label: "Also listed as", text: "SSS #485" }],
};
const cut = (text: string, r: Range[]) => r.map(([a, b]) => text.slice(a, b));
const lyric = (q: string) => {
  const s = findSongMatch(song, q).snippet;
  return s && [s.label, s.text, ...cut(s.text, s.ranges)];
};

test("a title match is highlighted in the title, with no lyric line", () => {
  const m = findSongMatch(song, "joyful sou");
  assert.deepEqual(cut(song.title, m.title), ["joyful sound"]);
  assert.equal(m.snippet, null);
});

test("a lyric match quotes its line and names the section", () => {
  assert.deepEqual(lyric("jesus saves"), ["Verse 1", "Jesus saves! Jesus saves!", "Jesus saves"]);
  assert.deepEqual(lyric("gods own"), ["Verse 2", "God’s own mercy----Even me!", "God’s own"]);
  assert.deepEqual(lyric("even me, even me"), ["Verse 2", "God’s own mercy----Even me!", "Even me"]);
  assert.deepEqual(lyric("jesus savs"), ["Verse 1", "Jesus saves! Jesus saves!", "Jesus saves"]);
  // Across a line break, both lines are shown.
  assert.deepEqual(lyric("rolling tide tell"), [
    "Verse 2", "Waft it on the rolling tide; Tell to sinners far and wide,", "rolling tide; Tell",
  ]);
});

test("author, other titles and scattered words are explained too", () => {
  assert.deepEqual(cut(song.author, findSongMatch(song, "owens").author), ["Owens"]);
  assert.deepEqual(lyric("485"), ["Also listed as", "SSS #485", "485"]);
  const m = findSongMatch(song, "owens sinners joyful");
  assert.deepEqual(cut(song.title, m.title), ["joyful"]);
  assert.deepEqual(cut(song.author, m.author), ["Owens"]);
  assert.equal(m.snippet?.text, "Tell to sinners far and wide,");
  assert.deepEqual(findSongMatch(song, " , "), { title: [], author: [], snippet: null });
});

test("a long line is cut so the match stays in view", () => {
  const line = `${"word ".repeat(40)}amazing grace here`;
  const s = findSongMatch({ title: "T", author: "", sections: [{ label: "V", lines: [line] }] }, "amazing grace").snippet!;
  assert.ok(s.text.startsWith("…") && s.text.length < 70);
  assert.deepEqual(cut(s.text, s.ranges), ["amazing grace"]);
});
