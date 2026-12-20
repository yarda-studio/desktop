import test from "node:test";
import assert from "node:assert/strict";
import { matchFollowAlongSplitPart, matchFollowAlongVerse } from "./passageFollower.ts";

const PSALM_23 = [
  { verse: 1, text: "The LORD is my shepherd; I shall not want." },
  { verse: 2, text: "He maketh me to lie down in green pastures: he leadeth me beside the still waters." },
  { verse: 3, text: "He restoreth my soul: he leadeth me in the paths of righteousness for his name's sake." },
  { verse: 4, text: "Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me." },
];

test("advances locally as preacher reads next verse", () => {
  const hit = matchFollowAlongVerse(
    "He makes me lie down in green pastures and leads me beside still waters",
    PSALM_23,
    1,
  );
  assert.ok(hit);
  assert.equal(hit.verse, 2);
});

test("ignores unrelated commentary with insufficient overlap", () => {
  const hit = matchFollowAlongVerse(
    "We are having a fellowship dinner downstairs after service today",
    PSALM_23,
    1,
  );
  assert.equal(hit, null);
});

test("steps forward through split-verse parts", () => {
  const parts = [
    "For God so loved the world, that he gave his only begotten Son,",
    "that whosoever believeth in him should not perish, but have everlasting life.",
  ];
  const nextPart = matchFollowAlongSplitPart(
    "whosoever believes in him should not perish but have everlasting life",
    parts,
    0,
  );
  assert.equal(nextPart, 1);
});

test("resumes follow-along after commentary pauses and jumps back to earlier verses", () => {
  const withComment =
    "Church, think about what peace that brings into your week when everything is shaking. He restoreth my soul he leadeth me in the paths of righteousness";
  const resumed = matchFollowAlongVerse(withComment, PSALM_23, 2);
  assert.ok(resumed);
  assert.equal(resumed.verse, 3);

  // Jump from verse 4 back to verse 1 outside the tight -2..+6 window
  const backToOne = matchFollowAlongVerse("The Lord is my shepherd I shall not want.", PSALM_23, 4);
  assert.ok(backToOne);
  assert.equal(backToOne.verse, 1);
});
