#!/usr/bin/env node

/**
 * Automates Option 1 for Sermon ML distribution:
 *   1. Validates the local artifacts in `services/sermon-engine/ml/artifacts`
 *      using the Rust smoke test (`real_trained_artifacts_load_and_classify_when_present`).
 *   2. Packages `.gz` assets + SHA-256 `sermon-ml-manifest.json` via
 *      `scripts/package-sermon-ml.mjs`.
 *   3. Publishes `sermon-ml-v<version>` (`*.gz`) and updates the rolling
 *      `sermon-ml-latest` (`sermon-ml-manifest.json`) release on GitHub
 *      with `--latest=false` so the desktop app updater is never hijacked.
 *   4. Verifies the live manifest URL and cleans up `dist-ml/`.
 *
 * Usage:
 *   npm run sermon-ml:publish -- --dry-run
 *   npm run sermon-ml:publish
 *   npm run sermon-ml:publish -- --version 2026.12.20 --min-app 0.8.0 --notes "Initial pack"
 */

import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const args = process.argv.slice(2);

if (args.includes("-h") || args.includes("--help")) {
  console.log(`Usage: node scripts/publish-sermon-ml.mjs [options]

Options:
  --version <ver>     Pack version (default: YYYY.MM.DD, auto-incremented if tag exists)
  --min-app <semver>  Minimum Yarda app version (default: package.json version)
  --notes <text>      Optional release notes stored in manifest and GitHub release
  --repo <owner/repo> Target GitHub repo (default: yarda-studio/desktop)
  --skip-check        Skip the Rust Sermon ML artifact smoke test
  --dry-run           Package and validate locally without publishing to GitHub
  --keep-dist         Keep dist-ml/ after finishing
  -h, --help          Show this help
`);
  process.exit(0);
}

function getArg(flag) {
  const idx = args.indexOf(flag);
  if (idx === -1) return undefined;
  const val = args[idx + 1];
  if (!val || val.startsWith("-")) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val;
}

const hasFlag = (flag) => args.includes(flag);

const repo = getArg("--repo") ?? "yarda-studio/desktop";
const explicitVersion = getArg("--version");
const minApp = getArg("--min-app");
const notes = getArg("--notes") ?? "";
const skipCheck = hasFlag("--skip-check");
const dryRun = hasFlag("--dry-run");
const keepDist = hasFlag("--keep-dist");

const artifactsDir = path.join(rootDir, "services", "sermon-engine", "ml", "artifacts");
const outDir = path.join(rootDir, "dist-ml");
const packageScript = path.join(rootDir, "scripts", "package-sermon-ml.mjs");

function run(cmd, cmdArgs, opts = {}) {
  return execFileSync(cmd, cmdArgs, {
    cwd: rootDir,
    encoding: "utf8",
    stdio: opts.capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
}

function releaseExists(tag) {
  const res = spawnSync("gh", ["release", "view", tag, "--repo", repo], {
    cwd: rootDir,
    stdio: "ignore",
  });
  return res.status === 0;
}

function resolveVersion() {
  if (explicitVersion) {
    const tag = `sermon-ml-v${explicitVersion}`;
    if (!dryRun && releaseExists(tag)) {
      throw new Error(
        `Release "${tag}" already exists on ${repo}. Pick a new --version or omit --version to auto-increment.`,
      );
    }
    return explicitVersion;
  }

  const base = new Date().toISOString().slice(0, 10).replace(/-/g, ".");
  if (dryRun || !releaseExists(`sermon-ml-v${base}`)) {
    return base;
  }
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}.${i}`;
    if (!releaseExists(`sermon-ml-v${candidate}`)) {
      return candidate;
    }
  }
  throw new Error(`Too many Sermon ML releases already published for ${base}`);
}

function cleanupDist() {
  if (!keepDist && fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}

async function verifyLiveManifest(expectedVersion) {
  const manifestUrl = `https://github.com/${repo}/releases/download/sermon-ml-latest/sermon-ml-manifest.json`;
  for (let attempt = 1; attempt <= 4; attempt++) {
    const res = await fetch(manifestUrl, { redirect: "follow" });
    if (res.ok) {
      const data = await res.json();
      if (data.version === expectedVersion) {
        console.log(`Verified live manifest (${manifestUrl}) -> version ${data.version}`);
        return;
      }
    }
    if (attempt < 4) {
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
  throw new Error(`Live manifest at ${manifestUrl} did not report version ${expectedVersion}`);
}

async function main() {
  if (!fs.existsSync(artifactsDir)) {
    throw new Error(`Artifacts directory not found: ${artifactsDir}`);
  }

  if (!skipCheck) {
    console.log("==> Running Rust Sermon ML smoke test...");
    run("cargo", [
      "test",
      "--manifest-path",
      "src-tauri/Cargo.toml",
      "real_trained_artifacts_load_and_classify_when_present",
    ]);
  }

  if (!dryRun) {
    console.log("==> Checking GitHub CLI authentication...");
    run("gh", ["auth", "status"], { capture: true });
  }

  const version = resolveVersion();
  const tag = `sermon-ml-v${version}`;

  console.log(`==> Packaging Sermon ML v${version} (${tag})...`);
  fs.rmSync(outDir, { recursive: true, force: true });
  const pkgArgs = [packageScript, "--version", version, "--tag", tag, "--out", outDir];
  if (minApp) pkgArgs.push("--min-app", minApp);
  if (notes) pkgArgs.push("--notes", notes);
  run(process.execPath, pkgArgs);

  const manifestPath = path.join(outDir, "sermon-ml-manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const fileEntries = Object.entries(manifest.files ?? {});
  if (fileEntries.length === 0) {
    throw new Error("Packaged manifest contains no files.");
  }

  const gzAssets = [];
  for (const [relKey, meta] of fileEntries) {
    const assetName = path.basename(new URL(meta.url).pathname);
    const assetPath = path.join(outDir, assetName);
    if (!fs.existsSync(assetPath)) {
      throw new Error(`Missing packaged asset for ${relKey}: ${assetPath}`);
    }
    gzAssets.push(assetPath);
  }

  if (dryRun) {
    console.log("\n[dry-run] Skipping GitHub release upload. Planned commands:");
    console.log(
      `  1. gh release create ${tag} <${gzAssets.length} .gz files> --repo ${repo} --target main --latest=false`,
    );
    console.log(
      `  2. gh release create/upload sermon-ml-latest sermon-ml-manifest.json --repo ${repo} --latest=false`,
    );
    return;
  }

  console.log(`==> Creating release ${tag} on ${repo} (--latest=false)...`);
  run("gh", [
    "release",
    "create",
    tag,
    ...gzAssets,
    "--repo",
    repo,
    "--target",
    "main",
    "--title",
    `Sermon ML v${version}`,
    "--notes",
    notes || `Offline Sermon AI pack v${version} (Intent Gate + Bi-Encoder).`,
    "--latest=false",
  ]);

  if (releaseExists("sermon-ml-latest")) {
    console.log(`==> Updating sermon-ml-latest manifest on ${repo}...`);
    run("gh", [
      "release",
      "upload",
      "sermon-ml-latest",
      manifestPath,
      "--repo",
      repo,
      "--clobber",
    ]);
  } else {
    console.log(`==> Creating sermon-ml-latest release on ${repo} (--latest=false)...`);
    run("gh", [
      "release",
      "create",
      "sermon-ml-latest",
      manifestPath,
      "--repo",
      repo,
      "--target",
      "main",
      "--title",
      "Sermon ML Latest Manifest",
      "--notes",
      "Rolling manifest pointer read by Yarda desktop for offline Sermon AI downloads.",
      "--latest=false",
    ]);
  }

  await verifyLiveManifest(version);
  console.log(`\nDone! Published ${tag} and updated sermon-ml-latest on ${repo}.`);
}

try {
  await main();
} finally {
  cleanupDist();
}
