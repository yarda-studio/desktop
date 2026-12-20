# To do

Work that is planned, partially built, or waiting on external steps. Newest decisions and roadmap findings first.

---

## Feature roadmap (competitive gaps vs. PewBeam, EasyWorship & e-Sword)

Yarda is the only app among the four combining deep Bible study and live church projection in one tool—already ahead on built-in lexicons (Thayer, BDB, Abbott-Smith, LSJ), Strong's on live output, transparent OBS/vMix web output, phone remote, team verse sharing, and zero-watermark free presentation.

- **Primary competitive threat:** **Pewbeam** (AI-first speech-to-verse, free tier with 60-min/watermark cap, $12–$25/mo with local Naira pricing, and now adding Greek/Hebrew lexicons).
- **Primary migration target:** **EasyWorship** ($17.50–$27.50+/mo, attendance-based pricing, no free tier). Yarda's existing EasyWorship (`.ew6`/`.ewsx`), ProPresenter, and OpenSong song importers are the direct migration wedge.
- **Study benchmark:** **e-Sword** (free on Windows, $9.99 on Mac, mobile apps, large free/paid module catalog, no projection).

These are the highest-leverage features left to implement, in priority order:

### 1. Windows hardware verification & code signing (ship blocker)

**Status:** signing not started; Windows NDI & window-state code awaiting Windows hardware test. Nothing else matters if the Windows download triggers SmartScreen warnings on church PCs.

- **Windows build & runtime check:** Verify `src-tauri/src/ndi/capture.rs` (`PrintWindow` + `PW_RENDERFULLCONTENT` in OBS / vMix / NDI Studio Monitor) and `src-tauri/src/window_state.rs` (high-DPI initial sizing + saved geometry restore) on a real Windows machine or via `build.yml` (`windows-latest`).
- **Windows code signing:** Mac signing is wired and waits for Apple secrets (see [APPLE_SIGNING_SETUP.md](APPLE_SIGNING_SETUP.md) and [RELEASING.md](RELEASING.md)). Windows builds are unsigned, so SmartScreen warns on download.
  - Certificate authorities put new keys on hardware, so a plain `.pfx` is no longer an option. Choose between Microsoft's Trusted Signing / cloud signing service and a CA's cloud signing, then add the signing step to `build.yml` for the Windows job.

### 2. Live speech-to-verse detection (PewBeam parity — top product priority)

**Status:** implemented in codebase (`src/features/liveListen/`, `src-tauri/src/commands/{stt.rs,moonshine.rs,sermon_ml.rs}`, `services/sermon-engine/`, `supabase/functions/sermon-detect|stt-token|engine-session`); remaining: publish initial Sermon AI assets to GitHub Releases (`sermon-ml-latest` + `sermon-ml-v*`), optional cloud fallback secrets (`SERMON_ENGINE_WS_URL`, `SERMON_ENGINE_AUTH_SECRET`, `DEEPGRAM_API_KEY`), and live audio hardware QA.

- **Built:** Audio input device + `Mix / Left / Right` soundboard capture, Smart Listen 10-second sleep buffer & **10s Audio Search**, **Native Rust Moonshine (`libmoonshine` + ONNX Runtime wheel auto-installer, live streaming + batch)**, **Native Rust Sermon AI (Parts B & C: TF-IDF Intent Gate + BM25/Soundex + `biencoder.onnx` via `ort` + per-file SHA-256 incremental OTA updater)**, **Hosted Engine (`services/sermon-engine` + Claude Sonnet + KJV verification)**, **Cloud Deepgram Nova-3**, **Offline Whisper (`whisper-cli` + `tiny/base/small.en-q5_1`) fallback**, **Local Engine Sidecar (`ws://127.0.0.1`) fallback**, deterministic spoken reference/self-correction/Strong's parser, follow-along matcher, Preview-first gating, and guarded Auto-Live with Undo.
- **Remaining QA / Ops:** Run `npm run sermon-ml:publish` (see [RELEASING.md](RELEASING.md#updating-sermon-ml-artifacts)) to publish `sermon-ml-v*` + `sermon-ml-latest` to GitHub Releases, optionally deploy Supabase + Modal/VPS hosted endpoints, and test with live sanctuary mic / soundboard hardware on macOS & Windows.

### 3. Modern licensed Bible translations (e-Sword one-time purchase model)

**Status:** free modern baseline (`BSB` + `WEB`) and text-protection guard implemented; commercial store / publisher licensing not started.

- **Built (immediate free step & backup protection):**
  - Added `BSB` (Berean Standard Bible) and `engweb2025peb` (World English Bible) to `FREE_MODULES` (`src-tauri/src/modules/mod.rs`), auto-installed them in the background alongside `TSK` after first run (`src/features/firstRun/useFirstRunSetup.ts`, `src/App.tsx`, including one-time seeding for existing installs), and pinned `KJV`, `BSB`, and `engweb2025peb` as **Featured Free** at the top of `src/views/ModuleManager.tsx`.
  - Excluded cipher-locked (`CipherKey`) commercial modules from unencrypted backup ZIP exports in `src-tauri/src/backup_extras.rs` (`is_locked_module_dir`).
- **Remaining commercial model (e-Sword style, not upfront flat fees):**
  - Keep the app free and sell modern translations (NIV, ESV, NKJV, NASB, NLT, CSB) individually as **one-time purchases** (~$10–$30 each) under **royalty-share agreements** with each publisher (so Yarda pays per sale rather than paying upfront before earning).
  - Build storefront + checkout issuing per-purchase keys linked to the user's Yarda account, encrypted module hosting/downloads outside the public MIT repo, and cloud sync / team-sharing exclusions for commercial modules.
  - *Note:* Do **not** support reading e-Sword `.bblx` keys or community-shared translation files—those keys are licensed only to e-Sword and redistributed files expose Yarda to publisher takedowns. (Alternative if a publisher prefers metered SaaS over offline modules: a licensed API like API.Bible.)

### 4. CCLI SongSelect integration & usage reporting (EasyWorship parity)

**Status:** not started. Yarda currently supports manual song creation, Hymnary lookup, and file import (OpenSong, ProPresenter, EasyWorship).

- **Goal:** Search and import licensed worship lyrics directly from CCLI SongSelect (500k+ songs) and automatically log/export song usage reports for CCLI compliance.

### 5. PowerPoint / PDF import, starter media & hardware triggers (EasyWorship parity)

**Status:** implemented in codebase; remaining optional enhancement: native OSC UDP server / bundled looping motion video pack.

- **Built:**
  - **Presentation deck import:** Pure-Rust `.pptx` (`src-tauri/src/slides/pptx.rs`, preserving text boxes, slide backgrounds, and embedded images) and client-side `pdfjs-dist` `.pdf` page-image importer (`src/features/slides/deckImport.ts`, `Import PPTX / PDF` in `src/features/slides/SlideLibrary.tsx`).
  - **Starter worship themes:** SQLite `SCHEMA_V22_STARTER_WORSHIP_THEMES` (`src-tauri/src/db/mod.rs`) seeding 5 built-in worship/sermon presets (`builtin-sunrise`, `builtin-cathedral`, `builtin-emerald`, `builtin-royal`, `builtin-daylight`) via `INSERT OR IGNORE`.
  - **Hardware & broadcast control:** Authenticated `GET|POST /api/trigger?k=<token>&action=<action>` endpoint (`src-tauri/src/remote/server.rs`, including `goto-live|goto-songs|goto-slides` for Stream Deck / Bitfocus Companion) and Web MIDI Learn listener + trigger bindings (`src/features/remote/midiTriggers.ts`, `src/components/RemotePanel.tsx`).

### 6. AI sermon-to-slide deck generation (PewBeam parity)

**Status:** not started.

- **Goal:** Convert pasted sermon notes, outlines, or scripture passages into ready-to-present `Slides` pages styled with Yarda's existing presentation themes.

### 7. Exact verse-level timestamps for KJV Audio Bible

**Status:** implemented in codebase using installed Moonshine forced alignment + bulk offline pack downloads; remaining optional upgrade: external Bible Brain commercial API timing lookup.

- **Built:**
  - **Moonshine-aligned verse timings:** `transcribe_timed_lines_with_moonshine` (`src-tauri/src/commands/moonshine.rs`) paired with monotonic dynamic-programming word aligner `align_verses_to_transcript_lines` and `<app data>/audio/timings/` JSON cache (`get_kjv_audio_verse_timings` in `src-tauri/src/commands/audio.rs`, preferred automatically in `src/features/audio/AudioEngine.tsx` with pause-envelope fallback).
  - **Bulk offline packs:** One-click Old Testament (`ot`), New Testament (`nt`), or Full Bible (`all`) offline download + cancel + progress bar in `src/components/Settings.tsx` (`download_kjv_audio_pack` / `cancel_kjv_audio_pack_download`).

### 8. Rich sermon note editor & mobile / member companion (e-Sword / PewBeam Pewnote parity)

**Status:** implemented in codebase (`src/features/notes/`, `src/components/NotesSheet.tsx`, `src/views/BookmarksNotes.tsx`, `src-tauri/src/remote/companion.html`, `src-tauri/src/remote/output.rs`, `src/components/OutputsPanel.tsx`); optional cloud mobile sync can later share live services beyond local Wi-Fi.

- **Built:**
  - **Rich note editor:** Formatting toolbar (`H2`, bold, italic, bullet list) and inline editing in `NotesSheet.tsx`, automatic clickable scripture reference parsing with hover verse preview popovers (`noteFormat.ts`, `RichNoteView.tsx`), and `.md` export in `BookmarksNotes.tsx`.
  - **LAN Congregant Companion:** Read-only `/o/companion?k=<output_token>` endpoint served on Yarda's existing local LAN server (`output.rs`, `companion.html`) with live slide/verse follow-along, private browser `localStorage` sermon notepad, `.md` download, and copyable link + QR code in `OutputsPanel.tsx`.

### 9. Pricing & packaging decisions (Pro / Team plans finalized in codebase)

**Status:** implemented in codebase (`src/features/entitlements/pricing.ts`, `PlanComparisonSection.tsx`, `OrgSettingsPanel.tsx`, `supabase/migrations/20261205000000_monthly_quotas_and_pricing.sql`, interval bundle support in `products.ts` & `billing-checkout/handler.ts`); remaining ops: create matching USD/NGN product IDs in Polar Dashboard and set `POLAR_PRODUCT_PRO_MONTHLY/YEARLY`, `POLAR_PRODUCT_TEAM_5_MONTHLY/YEARLY`, and `POLAR_PRODUCT_TEAM_10_MONTHLY/YEARLY` secrets in Supabase.

- **Free (`$0` / `₦0`):** watermark-free projection, offline Moonshine + Strong's lexicons, BSB/WEB/KJV, **5 AI searches / day**.
- **Pro (1 seat — `$10/mo · $100/yr` USD | `₦10,000/mo · ₦100,000/yr` NGN):** **500 AI searches / month**, 500 MB Cloud Sync & backups.
- **Team — 5 seats (`$25/mo · $250/yr` USD | `₦30,000/mo · ₦300,000/yr` NGN):** **1,500 shared AI searches / month** (`pooled` default), Shared Library & team verse sharing.
- **Team — 10 seats (`$40/mo · $400/yr` USD | `₦50,000/mo · ₦500,000/yr` NGN):** **2,500 shared AI searches / month** (`pooled` default), Shared Library & volume seat pricing.

---

## Native NDI output (status update)

**Status:** **macOS and Windows implemented; Linux capture not started.** (Originally parked 2026-10-25; macOS landed 2026-11-08, Windows landed 2026-11-29.)

- **What is built:**
  - `libloading` NDI runtime loader, FFI bindings, `Sender`, threaded `Output` loop, and unit tests in `src-tauri/src/ndi/` (`runtime.rs`, `ffi.rs`, `sender.rs`, `output.rs`, `tests.rs`).
  - macOS window capture (`CGWindowListCreateImage` via CoreGraphics) and Windows window capture (`PrintWindow` with `PW_RENDERFULLCONTENT` + top-down `GetDIBits`) in `src-tauri/src/ndi/capture.rs` and `src-tauri/src/commands/ndi.rs`.
  - UI controls, live connection/frame status, and `ndi.video` trademark/download link in `src/features/ndi/NdiSection.tsx` and `src/components/OutputsPanel.tsx`.
- **What is left for NDI:**
  - Verify Windows capture end-to-end on Windows hardware with NDI Tools / OBS / vMix.
  - Linux window capture (PipeWire) in `src-tauri/src/ndi/capture.rs` (currently returns unsupported).
  - *Known limits (by design):* output window must stay open and not minimised; NDI feed is opaque (use Transparent Web Output in Outputs → Video mixer for alpha keying); ~30 fps video-only.

---

## Dependency advisories (`zip` 4 inside the updater)

**Status:** known and ignored in `.cargo/audit.toml` (2026-11-07). The Dependency audit job passes only because of that list; any new advisory still fails it. The `quick-xml` advisories and our own `zip` dependency were fixed on 2026-11-07 (`quick-xml` 0.41, `zip` 9).

| Crate | Advisories | Why it is not fixed yet | Real exposure |
|---|---|---|---|
| `zip` 4.6.1 (only via `tauri-plugin-updater` v2.10.1) | RUSTSEC-2026-0367, -0368, -0369, -0429 (up to critical), plus -0548 and -0545 (added 2026-11-22) | `tauri-plugin-updater` `2.10.1` is the latest stable Tauri 2.x release (`3.0.0-alpha.3` targets Tauri 3) and still depends on `zip` 4.x (`zip` 9.4.1 is used for all app code) | None we can see: every advisory sits in `ZipArchive::extract` / `ZipStreamReader::extract` / AES code paths, and the updater verifies packages with Yarda's minisign signature before unpacking |

Re-check on each Dependabot update of `tauri-plugin-updater` (`cargo tree -i zip@4.6.1`); when `zip` 4 is gone, delete the ignored IDs from `.cargo/audit.toml` and this section.

### `zip` 9 migration notes (done)
- `ZipFile::name()` now returns a `Result` (it fails on a name that is not valid text). The backup restore skips such an entry, the EasyWorship reader treats it as not `main.db`, and the module installer logs the raw name.

### `quick-xml`: how entities are read (for anyone touching an XML parser)
- `quick-xml` 0.37+ reports `&amp;`, `&quot;` and `&#8217;` as separate `Event::GeneralRef` events, not inside `Event::Text`. A parser that reads only `Text` **loses them with no error**, and one that trims each `Text` also loses the spaces beside them.
- All five parsers (`markup/osis.rs`, `markup/thml.rs`, `songs/import.rs`, `songs/foreign/opensong.rs`, `songs/foreign/propresenter.rs`) go through `markup/xml_text.rs`: `TextRun` joins the text and references between two tags, and `reference()` / `text()` decode one event. Each parser has a test with `&amp;`, `&#8217;` and quotes.
- An unknown entity (such as `&nbsp;`) or an invalid character reference is dropped and the text around it is kept. Before the upgrade, OSIS and ThML dropped the whole text node.
- Attribute values (ProPresenter) use `Attribute::normalized_value`, which also decodes entities.
