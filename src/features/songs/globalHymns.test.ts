import { test, describe } from "node:test";
import * as assert from "node:assert/strict";
import {
  collapseRepeats,
  globalHymnToSong,
  rankGlobalHymns,
  scoreTitleForQuery,
  searchGlobalHymns,
  syncCatalogWithTransport,
  type CachedCatalog,
  type CatalogTransport,
  type GlobalHymn,
} from "./globalHymnsLogic.ts";

const sampleHymn = (overrides: Partial<GlobalHymn> = {}): GlobalHymn => ({
  id: "amazing-grace",
  hash: "abc123",
  title: "Amazing Grace",
  first_line: "Amazing grace! how sweet the sound",
  authors: [{ name: "John Newton", role: "words", born: 1725, died: 1807 }],
  copyright: "Public domain",
  sections: [
    { key: "v1", label: "Verse 1", lines: ["Amazing grace! how sweet the sound", "That saved a wretch like me!"] },
  ],
  arrangement: ["v1"],
  tags: ["grace"],
  ...overrides,
});

describe("globalHymns", () => {
  test("syncCatalogWithTransport skips download when manifest version matches", async () => {
    let catalogCalls = 0;
    const transport: CatalogTransport = {
      fetchManifest: async () => ({ format: 1, version: "v1", generated_at: "2026-12-16T00:00:00Z", count: 1 }),
      fetchCatalog: async () => {
        catalogCalls++;
        return { format: 1, version: "v1", generated_at: "2026-12-16T00:00:00Z", hymns: [] };
      },
    };
    const cached: CachedCatalog = {
      version: "v1",
      generated_at: "2026-12-15T00:00:00Z",
      checked_at: 1000,
      hymns: [sampleHymn()],
    };

    // Within 24h without force -> skipped
    const skipped = await syncCatalogWithTransport(transport, cached, { now: 2000 });
    assert.equal(skipped.status, "skipped");
    assert.equal(catalogCalls, 0);

    // Forced check with matching version -> unchanged, updates checked_at
    const unchanged = await syncCatalogWithTransport(transport, cached, { force: true, now: 3000 });
    assert.equal(unchanged.status, "unchanged");
    assert.equal(unchanged.cache.checked_at, 3000);
    assert.equal(catalogCalls, 0);
  });

  test("syncCatalogWithTransport downloads catalog when version changes", async () => {
    const hymn = sampleHymn();
    const transport: CatalogTransport = {
      fetchManifest: async () => ({ format: 1, version: "v2", generated_at: "2026-12-16T01:00:00Z", count: 1 }),
      fetchCatalog: async () => ({ format: 1, version: "v2", generated_at: "2026-12-16T01:00:00Z", hymns: [hymn] }),
    };

    const res = await syncCatalogWithTransport(transport, null, { now: 5000 });
    assert.equal(res.status, "updated");
    assert.equal(res.cache.version, "v2");
    assert.equal(res.cache.hymns.length, 1);
  });

  test("globalHymnToSong handles optional provenance cleanly", () => {
    const minimal = sampleHymn({ authors: [], first_published: undefined, text_source: undefined });
    const song = globalHymnToSong(minimal, "Sunday");
    assert.equal(song.title, "Amazing Grace");
    assert.equal(song.author, "");
    assert.equal(song.notes, "");
    assert.equal(song.source_hymn_id, "amazing-grace");
    assert.equal(song.source_hymn_hash, "abc123");

    const partialPub = sampleHymn({ first_published: { year: 1779 }, text_source: { title: "Olney Hymns" } });
    const song2 = globalHymnToSong(partialPub, "Sunday");
    assert.ok(song2.notes.includes("First published: (1779)"));
    assert.ok(song2.notes.includes("Text source: Olney Hymns"));
  });

  test("syncCatalogWithTransport never skips when cached catalog is empty", async () => {
    let catalogCalls = 0;
    const hymn = sampleHymn();
    const transport: CatalogTransport = {
      fetchManifest: async () => ({ format: 1, version: "v1", generated_at: "2026-12-16T00:00:00Z", count: 1 }),
      fetchCatalog: async () => {
        catalogCalls++;
        return { format: 1, version: "v1", generated_at: "2026-12-16T00:00:00Z", hymns: [hymn] };
      },
    };
    const emptyCached: CachedCatalog = {
      version: "v1",
      generated_at: "2026-12-15T00:00:00Z",
      checked_at: 1000,
      hymns: [],
    };

    const res = await syncCatalogWithTransport(transport, emptyCached, { now: 2000 });
    assert.equal(res.status, "updated");
    assert.equal(res.cache.hymns.length, 1);
    assert.equal(catalogCalls, 1);
  });

  test("searchGlobalHymns matches across title, author, and lyrics with fuzzy tolerance and title ranking", () => {
    const hymns = [
      sampleHymn({
        id: "disgrace-in-verse",
        title: "A Song of Praise",
        first_line: "Praise the Lord forever",
        authors: [],
        sections: [{ key: "v1", label: "Verse 1", lines: ["God's grace has saved us all today"] }],
      }),
      sampleHymn(),
      sampleHymn({
        id: "holy",
        title: "Holy, Holy, Holy",
        first_line: "Holy, holy, holy! Lord God Almighty!",
        authors: [],
        tags: ["worship"],
        sections: [{ key: "v1", label: "Verse 1", lines: ["Holy, holy, holy! Lord God Almighty!"] }],
      }),
    ];
    assert.equal(searchGlobalHymns(hymns, "newton").length, 1);
    assert.equal(searchGlobalHymns(hymns, "wretch").length, 1);
    assert.equal(searchGlobalHymns(hymns, "holy").length, 1);

    // Fuzzy typos in title and lyrics
    assert.equal(searchGlobalHymns(hymns, "amzing grace")[0]?.id, "amazing-grace");
    assert.equal(searchGlobalHymns(hymns, "saved a wrech")[0]?.id, "amazing-grace");
    assert.equal(searchGlobalHymns(hymns, "lord almigty")[0]?.id, "holy");

    // Apostrophe & punctuation normalization ("God's" -> "gods")
    assert.equal(searchGlobalHymns(hymns, "gods grace")[0]?.id, "disgrace-in-verse");

    // Title match outranks lyric-only match
    const graceHits = searchGlobalHymns(hymns, "grace");
    assert.equal(graceHits.length, 2);
    assert.equal(graceHits[0].id, "amazing-grace");
  });

  test("a refrain typed as it is sung finds the hymn that prints it once", () => {
    const make = (id: string, title: string, lines: string[]) =>
      sampleHymn({ id, title, first_line: lines[0], authors: [], tags: [], sections: [{ key: "v1", label: "Verse 1", lines }] });
    const hymns = [
      make("abide", "Abide with me: fast falls the even-tide", ["Abide with me: fast falls the even-tide"]),
      make("leadeth", "He Leadeth Me", ["He leadeth me", "Yea, even me"]),
      make("showers", "Lord, I hear of showers of blessing", [
        "Let some droppings fall on me----", "Even me!", "Let Thy mercy fall on me-----Even me!",
      ]),
      make("seven", "Seven Men", ["Seven men of old"]),
    ];
    const ids = (q: string) => searchGlobalHymns(hymns, q).map((h) => h.id);
    // The refrain outranks a single passing mention, even with "me" in that title.
    assert.deepEqual(ids("even me, even me"), ["showers", "leadeth"]);
    assert.deepEqual(ids("even me"), ["showers", "leadeth"]);
    assert.deepEqual(ids("fall on me, even me, even me"), ["showers"]);
    // A repeated single word stays with the songs that repeat it.
    assert.deepEqual(ids("men men"), ["seven"]);
    const holy = [make("thrice", "Trisagion", ["Holy, holy, holy"]), make("once", "Holy Night", ["O holy night"])];
    assert.deepEqual(searchGlobalHymns(holy, "holy holy holy").map((h) => h.id), ["thrice"]);
    assert.equal(rankGlobalHymns(hymns, "even me, even me")[0].matchRank, 2);

    // Merging with the local library must not lift titles that only share a word.
    assert.equal(scoreTitleForQuery("He Leadeth Me", "even me, even me"), 0);
    assert.ok(scoreTitleForQuery("Even Me", "even me, even me") > 0);
    assert.ok(scoreTitleForQuery("Amazing Grace", "amzing grace") > 0);
    assert.deepEqual(collapseRepeats(["holy", "holy", "holy", "lord"]), ["holy", "lord"]);
  });

  test("searchGlobalHymns narrows long lyric queries to exact/ordered phrases instead of scattered words", () => {
    const hymns = [
      sampleHymn(),
      sampleHymn({
        id: "scattered-common-words",
        title: "Random Hymn",
        first_line: "Like a river that flows",
        authors: [],
        sections: [
          {
            key: "v1",
            label: "Verse 1",
            lines: [
              "That morning we sang a glad song",
              "He saved us and lifted me up",
              "Like sunlight that shines over all",
              "A wretched old world fades away",
            ],
          },
        ],
      }),
      sampleHymn({
        id: "unrelated-short-word",
        title: "His Peace",
        first_line: "This whisper fills the father heart",
        authors: [],
        sections: [
          { key: "v1", label: "Verse 1", lines: ["This whisper fills the father heart"] },
        ],
      }),
    ];

    // Exact multi-word lyric phrase must return only Amazing Grace, not the hymn
    // with the same words scattered across unrelated lines.
    const phraseHits = searchGlobalHymns(hymns, "that saved a wretch like me");
    assert.deepEqual(phraseHits.map((h) => h.id), ["amazing-grace"]);

    // Ordered near-phrase with a typo still matches Amazing Grace without drowning it.
    const typoPhraseHits = searchGlobalHymns(hymns, "that saved a wrech like me");
    assert.deepEqual(typoPhraseHits.map((h) => h.id), ["amazing-grace"]);

    // Short 3-letter words shouldn't match via inner substring ("his" != "this", "his" != "whisper").
    assert.deepEqual(searchGlobalHymns(hymns, "his").map((h) => h.id), ["unrelated-short-word"]);
  });
});
