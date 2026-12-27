#!/usr/bin/env node

/**
 * Packages the runtime Sermon ML artifacts (Parts B & C) from
 * `services/sermon-engine/ml/artifacts` into individual `.gz` assets PLUS a
 * per-file SHA-256 `sermon-ml-manifest.json`, enabling small 1-25 MB
 * incremental updates instead of re-downloading all ~67 MB on every change.
 *
 * Usage:
 *   node scripts/package-sermon-ml.mjs --version 2026.12.1
 *   node scripts/package-sermon-ml.mjs --version 2026.12.2 --tag sermon-ml-v2026.12.2
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const args = process.argv.slice(2);
function getArg(flag, fallback) {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const rootDir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const srcDir = path.join(rootDir, "services", "sermon-engine", "ml", "artifacts");
const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

const version = getArg("--version", new Date().toISOString().slice(0, 10).replace(/-/g, "."));
const minAppVersion = getArg("--min-app", pkgJson.version);
const tag = getArg("--tag", `sermon-ml-v${version}`);
const baseUrl = getArg(
  "--base-url",
  `https://github.com/yarda-studio/desktop/releases/download/${tag}`,
).replace(/\/+$/, "");
const outDir = path.resolve(getArg("--out", path.join(rootDir, "dist-ml")));
const releaseNotes = getArg("--notes", "");

const RUNTIME_FILES = [
  "intent_gate.json",
  "biencoder.onnx",
  "verse_embeddings.npz",
  "verse_meta.json",
  "calibration.json",
];
const TOKENIZER_DIRS = ["bi_tokenizer"];

// The app runs the reranker only when calibration.json turns it on, so only then is it
// worth the extra download. App versions up to 0.8.1 refuse a manifest that lists it:
// publish such a pack with a later --min-app.
const calibration = JSON.parse(fs.readFileSync(path.join(srcDir, "calibration.json"), "utf8"));
if (calibration.use_reranker === true) {
  RUNTIME_FILES.push("reranker.onnx");
  TOKENIZER_DIRS.push("rr_tokenizer");
  if (/^0\.([0-7]\.|8\.[01]$)/.test(minAppVersion)) {
    console.error("A pack with the reranker needs --min-app 0.8.2 or later.");
    process.exit(1);
  }
}

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

const entries = [];
for (const f of RUNTIME_FILES) {
  const full = path.join(srcDir, f);
  if (!fs.existsSync(full)) {
    console.error(`Missing runtime artifact: ${full}`);
    process.exit(1);
  }
  entries.push({ relKey: f, assetName: `${f}.gz`, srcPath: full });
}

for (const dirName of TOKENIZER_DIRS) {
  const tokDir = path.join(srcDir, dirName);
  if (!fs.existsSync(path.join(tokDir, "tokenizer.json"))) {
    console.error(`Missing ${dirName}/tokenizer.json in ${srcDir}`);
    process.exit(1);
  }
  for (const entry of fs.readdirSync(tokDir)) {
    const full = path.join(tokDir, entry);
    if (fs.statSync(full).isFile()) {
      entries.push({
        relKey: `${dirName}/${entry}`,
        assetName: `${dirName}__${entry}.gz`,
        srcPath: full,
      });
    }
  }
}

fs.mkdirSync(outDir, { recursive: true });

const filesManifest = {};
let totalCompressedBytes = 0;

for (const item of entries) {
  const rawBuf = fs.readFileSync(item.srcPath);
  const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
  fs.writeFileSync(path.join(outDir, item.assetName), gzBuf);
  totalCompressedBytes += gzBuf.length;

  filesManifest[item.relKey] = {
    url: `${baseUrl}/${item.assetName}`,
    sha256: sha256Hex(rawBuf),
    gzip_sha256: sha256Hex(gzBuf),
    compressed_bytes: gzBuf.length,
    raw_bytes: rawBuf.length,
    gzip: true,
  };
}

const approxMb = Math.max(1, Math.round(totalCompressedBytes / (1024 * 1024)));
const manifest = {
  version,
  min_app_version: minAppVersion,
  approx_mb: approxMb,
  ...(releaseNotes ? { release_notes: releaseNotes } : {}),
  files: filesManifest,
};

const manifestPath = path.join(outDir, "sermon-ml-manifest.json");
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

console.log(`Packaged ${entries.length} incremental assets (${approxMb} MB total) in ${outDir}`);
console.log(`Manifest written to ${manifestPath}`);
for (const [k, v] of Object.entries(filesManifest)) {
  const mb = (v.compressed_bytes / (1024 * 1024)).toFixed(2);
  console.log(`  - ${k}: ${mb} MB (${v.sha256.slice(0, 12)}...)`);
}
console.log("\nRelease steps:");
console.log(`  1. Upload *.gz assets to GitHub release tag "${tag}"`);
console.log('  2. Upload sermon-ml-manifest.json to fixed GitHub release tag "sermon-ml-latest"');
