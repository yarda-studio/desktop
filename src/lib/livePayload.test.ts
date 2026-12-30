import assert from "node:assert/strict";
import { test } from "node:test";
import { buildLivePayload, samePayload, UNCOVERED, type LiveSource } from "./livePayload.ts";
import type { PresentState } from "./presentation.ts";

const theme = { id: "verse-theme" } as PresentState["presentationTheme"];
const songTheme = { id: "song-theme" } as PresentState["presentationTheme"];
const displayPrefs = {} as PresentState["displayPrefs"];
const base = { displayPrefs, presentationTheme: theme } as PresentState;
const verse = { ...base, book: "John", chapter: 3, verse: 16 };
const song = { ...base, presentationTheme: songTheme, slide: { text: "Amazing grace", label: "V1" } };
const slide = { ...base, slideDoc: { title: "Notices", background: "black", elements: [] } };

function build(source: LiveSource, extra: Partial<Parameters<typeof buildLivePayload>[0]> = {}) {
  return buildLivePayload({
    source, scripture: verse, song, slide, last: null,
    look: { displayPrefs, theme, songTheme }, covers: UNCOVERED, ...extra,
  });
}

test("only the live source is sent, though every tab has something live", () => {
  assert.equal(build("song")?.slide?.text, "Amazing grace");
  assert.equal(build("scripture")?.slide, undefined);
  assert.equal(build("scripture")?.verse, 16);
  assert.equal(build("slide")?.slideDoc?.title, "Notices");
});

test("covers are sent whatever the content is", () => {
  const covers = { black: true, emergency: true, hideText: true, logo: { image: "x" } };
  for (const source of ["scripture", "song", "slide"] as const) {
    const sent = build(source, { covers })!;
    assert.deepEqual([sent.black, sent.emergency, sent.hideText, sent.logo], [true, true, true, { image: "x" }]);
  }
});

test("a cleared song panel keeps the song on screen, and BLACK still works", () => {
  const sent = build("song", { song: null, last: song, covers: { ...UNCOVERED, black: true } })!;
  assert.equal(sent.slide?.text, "Amazing grace");
  assert.equal(sent.black, true);
  assert.equal(sent.presentationTheme?.id, "song-theme");
});

test("nothing is sent before there is anything to show", () => {
  assert.equal(build("song", { song: null }), null);
});

test("an identical state is not sent twice, a changed one is", () => {
  assert.ok(samePayload(build("song")!, { ...build("song")!, slide: { text: "Amazing grace", label: "V1" } }));
  assert.ok(!samePayload(build("song")!, { ...build("song")!, slide: { text: "How sweet", label: "V1" } }));
  assert.ok(!samePayload(build("song")!, { ...build("song")!, black: true }));
  assert.ok(!samePayload(build("song")!, build("scripture")!));
});
