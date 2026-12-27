import { test } from "node:test";
import * as assert from "node:assert/strict";
import { describeError, prepare, scrub } from "./errorReports.ts";

test("scrub removes home folders but keeps the file type and the reason", () => {
  assert.equal(
    scrub("could not open /Users/pat/Documents/Grace Church/Easter.pro: not found"),
    "could not open <home>/….pro: not found",
  );
  assert.equal(scrub(String.raw`"C:\Users\Pat Lee\songs.db" is locked`), `"<home>/….db" is locked`);
  assert.equal(scrub("/home/pat/notes"), "<home>/…");
});

test("scrub removes emails, tokens, ids and query strings", () => {
  assert.equal(scrub("no user pat.lee+x@church.org here"), "no user <email> here");
  assert.equal(scrub("bad eyJhbGciOi.eyJzdWIi.sig_1"), "bad <token>");
  assert.equal(scrub("Authorization: Bearer abc.def"), "Authorization: Bearer <token>");
  assert.equal(scrub("GET http://192.168.1.4:8420/o/?k=0123456789abcdef failed"), "GET http://192.168.1.4:8420/o/ failed");
  assert.equal(scrub("org 11111111-1111-4111-8111-111111111111"), "org <id>");
  assert.equal(scrub("token 0123456789abcdef0123456789abcdef"), "token <token>");
});

test("scrub leaves what is needed to fix a bug", () => {
  const text = "[markup] KJV: expected `</w>`, but `</q>` was found at tauri://localhost/assets/index-Ab12.js:1:234";
  assert.equal(scrub(text), text);
});

test("describeError takes messages, never the contents of other objects", () => {
  const d = describeError(["[songs] failed", new TypeError("x is undefined"), { title: "My song" }, 5]);
  assert.equal(d?.message, "[songs] failed TypeError: x is undefined");
  assert.ok(d?.stack);
  assert.equal(describeError([{ message: "JWT expired", details: "secret" }])?.message, "JWT expired");
  assert.equal(describeError([{ title: "My song" }]), null);
});

test("prepare scrubs every text field", () => {
  const p = "/Users/pat/a.txt";
  const [r] = prepare([{ source: "native", level: "warning", message: p, examples: [p], stack: p, count: 2 }]);
  assert.ok(!JSON.stringify(r).includes("pat"));
  assert.equal(r.count, 2);
});
