import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { displayScaleFor } from "./displayScale.ts";

describe("displayScaleFor", () => {
  it("leaves laptop-sized and split-screen windows at 100%", () => {
    assert.equal(displayScaleFor(768, 826), 1);
    assert.equal(displayScaleFor(1280, 800), 1);
    assert.equal(displayScaleFor(1536, 826), 1);
  });

  it("grows with the window on larger displays, up to 200%", () => {
    assert.equal(displayScaleFor(1920, 1017), 1.1);
    assert.equal(displayScaleFor(2560, 1377), 1.5);
    assert.equal(displayScaleFor(3840, 2100), 2);
    assert.equal(displayScaleFor(7680, 4320), 2);
  });

  it("follows the tighter side, so half of a large display is not enlarged", () => {
    assert.equal(displayScaleFor(1280, 1377), 1);
    assert.equal(displayScaleFor(3440, 990), 1.1);
  });

  it("shrinks the console, and only the console, when it shares the screen", () => {
    assert.equal(displayScaleFor(960, 1000, true), 0.85);
    assert.equal(displayScaleFor(1040, 1000, true), 0.9);
    assert.equal(displayScaleFor(960, 1000), 1);
  });

  it("never shrinks the console below 80%, or at all once it has room", () => {
    assert.equal(displayScaleFor(720, 520, true), 0.8);
    assert.equal(displayScaleFor(1280, 800, true), 1);
    assert.equal(displayScaleFor(1920, 1017, true), 1.1);
  });

  it("falls back to 100% for unusable sizes", () => {
    assert.equal(displayScaleFor(0, 0), 1);
    assert.equal(displayScaleFor(NaN, 900), 1);
  });
});
