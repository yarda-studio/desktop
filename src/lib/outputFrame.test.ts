import assert from "node:assert/strict";
import { test } from "node:test";
import { createFrameLoader, type OutputFrame } from "./outputFrame.ts";
import type { PresentState } from "./presentation.ts";
import type { ChapterText } from "./tauri.ts";

const at = (book: string, chapter: number, extra: Partial<PresentState> = {}) =>
  ({ book, chapter, verse: 1, primaryModule: "KJV", parallelModule: null, parallelMode: false, ...extra }) as PresentState;
const text = (module: string, book: string, chapter: number): ChapterText => ({ module_id: module, book, chapter, verses: [] });
const settle = () => new Promise((r) => setTimeout(r, 0));

/** A loader whose chapters arrive only when the test says so. */
function setup() {
  const waiting = new Map<string, { ok: () => void; fail: () => void }>();
  const frames: OutputFrame[] = [];
  const loader = createFrameLoader(
    (module, book, chapter) => new Promise((resolve, reject) => {
      waiting.set(`${module} ${book} ${chapter}`, { ok: () => resolve(text(module, book, chapter)), fail: () => reject(new Error("no")) });
    }),
    (f) => frames.push(f),
  );
  const arrive = async (key: string, how: "ok" | "fail" = "ok") => { waiting.get(key)![how](); await settle(); };
  return { loader, frames, arrive, last: () => frames[frames.length - 1] };
}

test("a new reference waits for its own text", async () => {
  const { loader, arrive, last } = setup();
  loader.receive(at("John", 3));
  await arrive("KJV John 3");
  loader.receive(at("Romans", 8));
  assert.equal(last().state.book, "John", "the old verse stays up while the new one loads");
  await arrive("KJV Romans 8");
  assert.equal(last().state.book, "Romans");
  assert.equal(last().chapter?.book, "Romans");
});

test("a slow older chapter cannot replace a newer one", async () => {
  const { loader, frames, arrive, last } = setup();
  loader.receive(at("John", 3));
  loader.receive(at("Romans", 8));
  await arrive("KJV Romans 8");
  await arrive("KJV John 3");
  assert.equal(last().chapter?.book, "Romans");
  assert.ok(frames.every((f) => f.chapter?.book === f.state.book), "every frame's words belong to its reference");
});

test("black applies at once while a chapter is still loading", async () => {
  const { loader, arrive, last } = setup();
  loader.receive(at("John", 3));
  await arrive("KJV John 3");
  loader.receive(at("Romans", 8, { black: true }));
  assert.equal(last().state.black, true);
  assert.equal(last().state.book, "John");
  await arrive("KJV Romans 8");
  assert.deepEqual([last().state.book, last().state.black], ["Romans", true]);
});

test("a chapter that fails shows no words, and the next send tries again", async () => {
  const { loader, arrive, last } = setup();
  loader.receive(at("John", 3));
  await arrive("KJV John 3");
  loader.receive(at("Romans", 8));
  await arrive("KJV Romans 8", "fail");
  assert.equal(last().state.book, "Romans");
  assert.deepEqual(last().chapter?.verses, []);
  assert.equal(last().chapter?.book, "Romans");
  loader.receive(at("Romans", 8, { verse: 2 }));
  await arrive("KJV Romans 8");
  assert.equal(last().state.verse, 2);
});

test("both translations arrive together", async () => {
  const { loader, frames, arrive, last } = setup();
  loader.receive(at("John", 3, { parallelMode: true, parallelModule: "BSB" }));
  await arrive("KJV John 3");
  assert.equal(frames.length, 0);
  await arrive("BSB John 3");
  assert.equal(last().parallelChapter?.module_id, "BSB");
});

test("a song needs no chapter and beats a verse still loading", async () => {
  const { loader, arrive, last } = setup();
  loader.receive(at("John", 3));
  loader.receive(at("John", 3, { slide: { text: "Holy", label: "V1" } }));
  await arrive("KJV John 3");
  assert.equal(last().state.slide?.text, "Holy");
});
