# Releasing

Pushing a tag that starts with `v` runs `.github/workflows/build.yml`: it syncs the public repo, builds Mac and Windows, and **publishes** the release on `yarda-studio/desktop`, where the in-app updater reads `latest.json`. Update `VERSION` and run `npm run version:sync -- --release` (which updates `package.json`, `package-lock.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and stamps `CHANGELOG.md`) first.

## What a release builds

| Platform | Output | Signed? |
|---|---|---|
| macOS | one universal app (Apple Silicon and Intel), as `.dmg` and updater `.app.tar.gz` | Yes, once the Apple secrets below exist. Without them the build is ad-hoc signed and Gatekeeper warns users: do not ship it. |
| Windows | NSIS `.exe` and `.msi` | **Not yet.** SmartScreen warns on download. |

The updater files (`.sig`, `latest.json`) are signed with `TAURI_SIGNING_PRIVATE_KEY`, which is already set. That is separate from Apple and Windows code signing.

## One-time Mac setup

The step-by-step guide, with a checklist, is [APPLE_SIGNING_SETUP.md](APPLE_SIGNING_SETUP.md). In short: join the Apple Developer Program, create a **Developer ID Application** certificate and export it as a `.p12`, make an app-specific password, find your Team ID, and add these as **repository secrets** on `yarda-studio/yarda`. Never commit them or paste them into a chat.

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | the base64 of the `.p12` |
| `APPLE_CERTIFICATE_PASSWORD` | the `.p12` password |
| `APPLE_SIGNING_IDENTITY` | the certificate name, e.g. `Developer ID Application: Your Name (TEAMID)` |
| `APPLE_ID` | the Apple ID email |
| `APPLE_PASSWORD` | the app-specific password |
| `APPLE_TEAM_ID` | the Team ID |

The workflow only turns signing on when `APPLE_CERTIFICATE` is set.

## What the build checks

With the Apple secrets set, a step after the build checks the Mac app and fails the job when:
- `codesign --verify` rejects the signature,
- `spctl --assess` says Gatekeeper would refuse it,
- `stapler validate` finds no notarization ticket,
- the app is missing the Apple Silicon or the Intel code.

The release stays a draft until both Mac and Windows jobs pass, so a red job here blocks publication automatically.

## First signed release

Do not go straight to a real version. Run the Build workflow by hand (Actions → Build → Run workflow). A manual run stays a **draft** release (which the updater cannot see), whereas a pushed `v*` tag is published by the `publish` job once both platforms finish. Check the job is green, download the `.dmg` from the draft on a Mac that has never run the app, and open it: there should be no "unidentified developer" warning. Then delete the draft on `yarda-studio/desktop`. Details are in [APPLE_SIGNING_SETUP.md](APPLE_SIGNING_SETUP.md#7-test-with-a-draft-build).

Also test the update path once: install the previous signed build, publish the new one, and check the app offers and installs it.

## Updating Sermon ML artifacts

Offline Sermon AI (`src-tauri/src/commands/sermon_ml.rs`) downloads its model files incrementally from `yarda-studio/desktop` (`sermon-ml-latest/sermon-ml-manifest.json`). Trained files live locally in `services/sermon-engine/ml/artifacts/` (gitignored) and are published separately from `v*` app releases.

1. **Retrain (when changing models or data):** Run `services/sermon-engine/ml/colab_train_sermon_ml.ipynb` on a Colab T4 GPU (pull latest `main` first, and include any local `ml/captions/` or custom `calibration.json` settings if used), then extract the resulting `artifacts/` into `services/sermon-engine/ml/artifacts/`.
2. **Dry-run & smoke-test locally:**
   ```bash
   npm run sermon-ml:publish -- --dry-run
   ```
   This runs `real_trained_artifacts_load_and_classify_when_present` and packages `dist-ml/` without touching GitHub.
3. **Publish to GitHub Releases:**
   ```bash
   npm run sermon-ml:publish
   # or pin compatibility / release notes explicitly:
   npm run sermon-ml:publish -- --version 2026.12.20 --min-app 0.8.0 --notes "Updated calibration"
   ```
   This creates `sermon-ml-v<version>` with the `.gz` assets and updates `sermon-ml-latest` with `sermon-ml-manifest.json`, always using `--latest=false` so `v*` desktop app releases stay `Latest` for the Tauri updater and website.

**Notes for future updates:**
- **`--min-app`:** Defaults to `package.json`'s `version`. If the new ML pack still works with older app versions (no schema/model-format change in `sermon_ml.rs`), pass `--min-app <older-version>` so existing installs can still download it without updating the app first.
- **Reranker:** `scripts/package-sermon-ml.mjs` currently packages `intent_gate.json`, `biencoder.onnx`, `verse_embeddings.npz`, `verse_meta.json`, `calibration.json`, and `bi_tokenizer/*`. When `calibration.json` has `"use_reranker": true` it adds `reranker.onnx` and `rr_tokenizer/*`, and the app runs the reranker only with that setting on. App versions up to 0.8.1 reject a pack containing it, so such a pack needs `--min-app 0.8.2` or later (the script enforces this).
- **Rollback:** Because each version's `.gz` files live under its own `sermon-ml-v*` tag, you can roll back by downloading that tag's `sermon-ml-manifest.json` (or re-running `package-sermon-ml.mjs` with `--tag sermon-ml-v<old>`) and uploading it to `sermon-ml-latest` with `gh release upload sermon-ml-latest dist-ml/sermon-ml-manifest.json --repo yarda-studio/desktop --clobber`.

## Not done yet

- Windows code signing (needs a certificate or a cloud signing service).
- Hardened runtime is on, with two entitlements in `src-tauri/Entitlements.plist`: microphone access (`audio-input`) and loading the downloaded NDI, OMT and speech libraries (`disable-library-validation`). If the signed app misbehaves in a way the unsigned one did not, look there first.

## KJV audio timings

`src-tauri/src/commands/kjv_verse_timings.json.gz` holds when each verse starts in
every archive.org KJV recording, Normal and Theatrical. The app uses it first and
only works timings out itself when a recording is missing from it or its size differs.

Rebuild it only if the recordings or the aligner change. It needs a Mac with the KJV
module and the Moonshine small streaming model installed through the app. From `src-tauri`:

```bash
cargo test --lib transcribe_recordings -- --ignored --nocapture
```

This downloads about 5 GB (kept in memory only) and takes many hours. Stop and rerun it
freely: finished recordings are saved in `target/audio-timings`, which `cargo clean` deletes.

```bash
cargo test --lib write_timing_pack -- --ignored --nocapture
```

This takes seconds and can be rerun alone after changing the aligner. Add
`TIMINGS_ONLY="John 3,Psalms 23"` before either command to limit it to some chapters.
