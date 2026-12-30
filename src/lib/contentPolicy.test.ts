import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/** Saved files load from asset://localhost on macOS and http://asset.localhost on Windows. */
test("saved pictures, video and audio may load on macOS and Windows", () => {
  const { security } = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8")).app;
  for (const policy of [security.csp, security.devCsp] as string[]) {
    for (const kind of ["img-src", "media-src", "font-src"]) {
      const sources = policy.split(";").map((d) => d.trim().split(/\s+/)).find(([name]) => name === kind) ?? [];
      for (const source of ["asset:", "http://asset.localhost"]) assert.ok(sources.includes(source), `${kind} ${source}`);
    }
  }
});
