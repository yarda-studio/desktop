import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { splitSlideInSection, splitTextToNewSection } from "./sections.ts";
import { buildSlides, groupSlides, slideIndexForBlock } from "./slides.ts";

describe("song slides grouping and block mapping", () => {
  const song = {
    sections: [
      { key: "v1", label: "Verse 1", lyrics: "Line 1\nLine 2\n\nLine 3\nLine 4" },
      { key: "c", label: "Chorus", lyrics: "Praise Him" },
    ],
    arrangement: ["v1", "c", "v1"],
  };

  it("joins consecutive slides of the same section into one group and separates repeated occurrences", () => {
    const slides = buildSlides(song, 4);
    const groups = groupSlides(slides);
    assert.equal(groups.length, 3);
    assert.equal(groups[0].label, "Verse 1");
    assert.deepEqual(groups[0].slides.map((x) => x.index), [0, 1]);
    assert.equal(groups[1].label, "Chorus");
    assert.deepEqual(groups[1].slides.map((x) => x.index), [2]);
    assert.equal(groups[2].label, "Verse 1");
    assert.deepEqual(groups[2].slides.map((x) => x.index), [3, 4]);
  });

  it("maps section block index to the corresponding slide index", () => {
    assert.equal(slideIndexForBlock(song, "v1", 0, 4), 0);
    assert.equal(slideIndexForBlock(song, "v1", 1, 4), 1);
    assert.equal(slideIndexForBlock(song, "c", 0, 4), 2);
  });

  it("Cmd+Enter splits text after cursor into another slide within the same verse", () => {
    const lyrics = "Line 1\nLine 2\nLine 3";
    const splitPos = "Line 1\nLine 2\n".length;
    assert.equal(
      splitSlideInSection(lyrics, 0, splitPos, splitPos),
      "Line 1\nLine 2\n\nLine 3",
    );
  });

  it("Cmd+Shift+Enter moves text after cursor and trailing slides into a new verse", () => {
    const lyrics = "Slide 1\n\nSlide 2a\nSlide 2b\n\nSlide 3";
    const splitPos = "Slide 2a\n".length;
    assert.deepEqual(
      splitTextToNewSection(lyrics, 1, splitPos, splitPos),
      {
        currentLyrics: "Slide 1\n\nSlide 2a",
        nextLyrics: "Slide 2b\n\nSlide 3",
      },
    );

    // Splitting at offset 0 of Slide 2 drops an empty Slide 2 from the current verse cleanly
    assert.deepEqual(
      splitTextToNewSection("Slide 1\n\nSlide 2\n\nSlide 3", 1, 0, 0),
      {
        currentLyrics: "Slide 1",
        nextLyrics: "Slide 2\n\nSlide 3",
      },
    );
  });

  it("keeps inline italic and underline balanced across split slides and sections", () => {
    const formattedSong = {
      sections: [
        { key: "v1", label: "Verse 1", lyrics: "<i>Line 1\nLine 2\nLine 3</i>" },
      ],
      arrangement: [],
    };
    const slides = buildSlides(formattedSong, 2);
    assert.equal(slides.length, 2);
    assert.equal(slides[0].text, "<i>Line 1</i>\n<i>Line 2</i>");
    assert.equal(slides[1].text, "<i>Line 3</i>");

    assert.equal(
      splitSlideInSection("<i><u>First line</u> second line</i>", 0, 10, 11),
      "<i><u>First line</u></i>\n\n<i>second line</i>",
    );
  });
});
