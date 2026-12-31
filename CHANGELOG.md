# Changelog

All notable changes to Scriptura are listed here, newest first.

## [Unreleased]

## [0.9.3] - 2026-12-31

### Added
- Settings shows the screen size, theme, text size and verse area that long verses are split against on this computer.

### Fixed
- **Auto-split works when the verse area is short.** If large text or a large reference left no room for a full-size line, the whole verse was squeezed on. It is now split, with each part as large as fits.

### Security
- Updated the web server behind the phone remote and browser outputs (tiny_http 0.12.2), which fixes two medium-severity advisories: RUSTSEC-2026-0729 and RUSTSEC-2026-0730. tokio and rustix are updated too.

## [0.9.2] - 2026-12-31

### Added
- **Shrink before splitting.** In Settings, under Auto-split long verses, choose how far a verse may shrink to stay whole: down to 90% by default, adjustable from 80% to 100%. A verse only a word or two too long now stays in one piece, and longer verses are still split, with each part at full size.
- **Set the reference's margin and size.** The theme designer has a margin from the verse (0 to 120 pixels) and a reference size in pixels, both measured on a 1920×1080 screen.

### Changed
- **Verse text scales with the screen**, as song lyrics already do. Theme sizes are measured on a 1920×1080 screen, so on any other size live verses and references are now larger or smaller than before, and the same theme splits a verse in nearly the same place on every computer.
- **Long verses are handled in Settings only.** "Auto-fit long verses" and "Smallest auto-fit size" are gone from scripture themes, and "Auto-fit this verse" from schedule items. Song themes keep their own.
- **The reference always stays with the verse**, directly above or below it, whether the verse is short or fills the screen. The separate reference box and the "Relative to verse" switch are gone, and existing themes now work this way too.
- The reference keeps the size set in the theme instead of shrinking with a long verse.

### Fixed
- **Auto-split no longer leaves a few words on their own.** When the last part of a verse would be very short, the last two parts share their words evenly.
- **Auto-split no longer stops working on larger screens.** Text kept the same pixel size while its box grew, so on a big display almost every verse fitted and was never split.
- **Windows: auto-split uses the output's real size.** Page zoom or a larger Windows text size could make the console split for a bigger screen than the output had, so a long verse shrank instead of splitting.

## [0.9.1] - 2026-12-30

### Fixed
- **Auto-split splits long verses again.** 0.9.0 shrank a verse to the theme's smallest auto-fit size before splitting it, so on a full-size output almost no verse was ever split. A verse is now split as soon as it does not fit at the theme's font size.
- **Windows: video backgrounds, saved slide pictures and downloaded Bible audio load.** The app's security rules blocked the address Windows serves them from.
- **Windows: F5, Ctrl+R and other browser shortcuts no longer act on the app**, so the console cannot be reloaded by accident during a service.
- Offline Whisper works straight after it is installed, without restarting the app.
- **The presentation console fits beside another app.** In a window under about 1120 pixels wide, text, icons and spacing shrink together, down to 80%, instead of crowding the panels.
- The buttons in the top bar no longer overlap in a half-screen window on a Mac.
- **Windows: the invisible NDI/OMT output keeps drawing.** Windows stops drawing pages it considers out of sight, which could leave the feed black or frozen. The same applied to an output window covered by another program, such as OBS.
- **Mac: the invisible NDI/OMT output plays animation and video at full speed** instead of updating once a second.
- OMT sends the output whatever the window's width. An odd number of pixels used to send nothing, without an error.

## [0.9.0] - 2026-12-30

### Added
- **HIDE TEXT and LOGO** beside BLACK. HIDE TEXT (`T`) takes the words off and keeps the background; LOGO (`L`) shows your logo on black. Choose the picture under Outputs.
- **The output opens full screen on the other display.** Yarda never fills the display the console is on, and remembers the display you pick. Turn off "Fill the whole display" under Outputs to keep an ordinary window, for example for OBS.
- **An unplugged projector is handled.** The output is hidden instead of jumping onto the console, the top bar says NO DISPLAY, and it returns when the display is plugged back in.
- The computer and its displays stay awake while an output, the stage display or the web output is on.
- **Scripture search forgives misquotes and typos.** "the truth shall set you free" or "the lord is my sheperd" now finds the verse, listed under "Closest matches". Exact phrases come first.
- **Song search shows where it matched.** The words are highlighted in the title, or the matching lyric line appears under the song with its verse or chorus.

### Changed
- **CLEAR is now RESTORE**, which is what it does: it lifts black, hidden text, the logo and standby.
- The phone remote's Next and Back step what is on the output, whichever tab the operator has open.
- **The interface grows on larger displays.** Text, icons and panels scale together (up to 200%) in big windows instead of only the panels stretching. The audience and stage outputs are not affected.
- **Split-screen windows are less cramped.** When the window is narrow, Ask Scripture and Live Listen share one tabbed panel, the search bar moves to its own row, and columns keep a readable minimum width. Your saved layout returns when the window widens.
- The Library, Songs and Slides rows keep their share of the window when it is resized or moved to another display.

### Fixed
- Typing "son of man" in the Live search bar no longer turns "son" into Song of Solomon. References like "first corinthians 13", "revelations 3" and "john 3 verse 16" are understood.
- **All global hymns stay available offline.** The full catalog had outgrown the storage it was saved in, so an older, shorter copy was kept. It is now saved as a file.
- **Song search finds a refrain the way it is sung.** "even me, even me" now finds hymns that print the line once, and a repeated refrain ranks above titles that only share a word such as "me".
- **Only going live changes the output.** Each tab used to send its own content when opened, so looking at Songs or Themes could replace what the audience saw or lift a black screen. The Live panels now say when something from another tab is on the output.
- **LIVE lights up only when the output is really open.** If the window cannot open, or closes by itself, the top bar says so.
- **A verse never appears with another verse's words.** The previous verse stays up until the new chapter has loaded.
- A finished countdown no longer covers whatever is sent next.
- Opening a schedule item or a Strong's reference while presenting loads it in Preview instead of changing the live verse.
- **Song lyrics follow the theme's font size.** Auto-fit guessed line widths and never let a long line wrap, so raising the size often changed nothing. It now measures the real text, and the Theme Designer says when the lyrics box is full.
- **Verses respect "Smallest auto-fit size".** With Auto-split on, a long verse now shrinks down to that percentage before it is split; it used to be split at full size whatever the setting. Set 100% to always split at full size.
- Long verses in parallel mode shrink to fit their column instead of running off the screen.
- Saved theme changes show on the live song straight away.
- Saving a theme from the Songs side of the Theme Designer now always applies it to songs.
- Icons were drawn at 24px regardless of their intended size, which crowded panel headers.

## [0.8.2] - 2026-12-27

### Added
- **Error reports.** When something goes wrong, Yarda sends the error message, app version and platform so it can be fixed. Account details, email addresses and folder names are left out. Turn it off in Settings, next to "Send feedback".

### Changed
- **Strong's no longer covers the verse.** In the Live Show Preview column the verses stay on screen with the looked-up word marked, and the lookup opens below them (or beside them when the window is short). On the output, the verse stays at the top with the word highlighted and the definition sits in a panel underneath. Turn off "With verse" under the Preview to give the definition the whole screen; the choice is remembered.
- **The docked Strong's panel is one compact row.** The lexicon tabs are now a menu, and Show / Clear and "With verse" sit beside the Preview Output picture with the page arrows, so narrow and short columns have room for the definition.
- The arrows under Preview Output step through the definition's pages while a lookup is open.
- Numbered definitions such as Thayer's are spaced as one outline instead of a paragraph gap after every line, so more fits on each page, and their sub-points are indented.
- Strong's definitions scale to outputs of a different size than the console planned for, and the looked-up word stays in view in short Preview columns.
- Strong's definitions follow the size scripture is really shown at, including when a verse is shrunk to fit its box, instead of the theme's raw font size.
- Definitions are less likely to end with a nearly empty last page: the text is set slightly smaller when that saves the page.

### Fixed
- **Go Live shows the verse even when a Strong's lookup is on the output.** The verse used to go out hidden behind the lookup. Sending or returning to a verse now takes the lookup off first. Verses sent automatically by Live Listen leave it up.
- Strong's on the output is readable with light themes, and looking up the same word twice no longer leaves "Show on output" with nothing to show.
- **Bible audio follows the right verse.** The highlighted verse now changes when that verse is spoken, in both Normal and Theatrical audio. It could be several seconds late before. Timings for John 3, Psalms 23 and 100, Romans 8 and Philemon are built in; other chapters are timed the first time they play, if the offline speech model is installed.
- The Sermon AI reranker now follows the model pack's own setting instead of running whenever its files are present.
- Verses with broken markup in an imported Bible are logged instead of being cut short silently, and corrupt module indexes are handled more strictly.

## [0.8.1] - 2026-12-20

### Fixed
- **Release build.** The desktop build failed because the Tauri npm packages and Rust crates were on different versions; they are aligned again (updater 2.14.1, API 2.12). v0.8.0 never published; 0.8.1 carries everything from it.
- Linux/CI lint fixes for the invisible-output code and the Sermon AI model reader.

## [0.8.0] - 2026-12-20

### Added
- **Global hymns catalog.** Public-domain hymns browsed from a shared catalog, with team songs, song sync, and a paste parser for adding songs.
- **Foreign song import** from PowerPoint decks, plus OMT and Nemotron speech engine commands.
- **Console layout controls**, a pricing modal, and Bible versification mapping.
- **Invisible "Go Live" for NDI and OMT.** Send the presentation to NDI or OMT without opening a visible output window; on Mac the hidden view is captured directly.
- **Sermon AI updates without an app update.** New `npm run sermon-ml:publish` tool packages and publishes the offline Sermon AI model files, with a dry-run mode and rollback notes in the release guide.

### Changed
- Live listen, audio playback errors, entitlements and organization screens refreshed.
- Clearer messages when checkout, team checkout or the billing portal can't open.
- The NDI/OMT "window isn't open" error now says to click LIVE when invisible output is on. Output, Module Library and side navigation polish.

### Security
- Updated `serde_json`, `serde` and `pin-project-lite` (fixes three `serde_json` advisories and replaces yanked releases), and moved the updater plugin to a version that drops the vulnerable `zip` 4.

## [0.7.7] - 2026-12-06

### Added
- **Live listen and sermon engine.** Speech-to-text, sermon scripture detection, and an assistant dock.
- **Slide deck import** (PPTX), MIDI triggers, and notes improvements.
- **Plans and pricing.** Monthly quotas, plan comparison, and team bundle pricing.

### Changed
- Remote, NDI output and presentation window updates; hymn catalog admin actions.

## [0.7.6] - 2026-11-26

### Changed
- **Softer light mode.** The Yarda light theme is now a gentle sage (#F4F7F2) instead of bright white. Panels, borders and selected rows sit a few shades apart, so the screen blends the way dark mode does, and text, olive accents and status colours all stay readable (WCAG AA).

## [0.7.5] - 2026-11-22

### Changed
- **Web outputs stay live without an output window.** Scripture, songs, slides, Strong's lookups and the theme designer now send live state whenever the web output is switched on, so OBS and browser sources work even when no monitor window is open. The "Show on output" button follows the same rule.
- **One dropdown everywhere.** Pickers for roles, recipients, resource types, countdown mode, slide and song options and item overrides use the same menu on Windows and macOS instead of the system one. It supports arrow keys, Home/End, type-ahead, Space/Enter, Escape, and screen-reader navigation, and it closes when you Tab away.
- **The transparent (alpha) output** stays transparent while it loads and when blacked out.
- The OBS hint explains using `localhost` when OBS runs on the same PC.

## [0.7.4] - 2026-11-22

### Added
- **Reference label can follow the verse.** A theme option, "Relative to verse", makes the reference label scale with the displayed verse size (including auto-fit shrinking) and sit directly above or below the text. The size ratio is adjustable in the theme designer.
- **Console density control.** Settings → Presentation has Balanced and Compact presets plus a custom compactness slider (hold and drag to preview the console behind Settings), and a choice of keeping Schedule, Preview and Live side by side down to 660px.
- **Version tooling.** `npm run version:sync` keeps `VERSION`, `package.json`, `tauri.conf.json` and the Cargo files in step, and CI checks they match the release tag.

### Changed
- **Team scripture sharing uses private channels.** Broadcasts now go over private Realtime channels restricted to members of the organization (new database policies).
- **Faster, steadier app.** Chapter, verse, commentary, cross-reference and search lookups run off the main thread, a panic in one call no longer locks a whole subsystem, and the main screens load on demand.
- **Remote and web outputs handle several clients at once.** A pool of workers serves requests, so a slow connection can no longer freeze the phone remote or the video outputs.
- **Stricter security headers** on the admin portal and the website.

### Fixed
- **Admin license metrics** no longer count exhausted or expired keys as active.
- **Background videos** that are no longer used by any theme are cleaned up, and rapid imports get unique file names.
- **Dependency advisories:** updated `url`; the remaining `zip` advisories (inside the updater) are documented in `docs/TODO.md`.
- **The admin API refuses browser origins** unless `ADMIN_ALLOWED_ORIGINS` is set, and the billing webhook now requires a signed timestamp.

## [0.7.2] - 2026-11-15

### Changed
- **Reading column follows the design spec.** Scripture text is capped at a 680px column and set at 19px; verse numbers and mono labels are 11px.
- **Strong's tags are gold.** The Strong's number in the lexicon panel and the word tags in the reader use the gold tag style.
- **Live badge and primary buttons are consistent.** The emergency/blackout badge uses a shared pulsing-dot style, and primary buttons share one radius, height and weight.

## [0.7.1] - 2026-11-15

### Changed
- **The Yarda accent follows the mode.** Deep forest green on the light background and sage green on the dark one, instead of olive in both. Both are well above the recommended text contrast.

### Fixed
- **Text could look slightly soft.** Switching screens left the finished fade-in attached to the whole screen, which keeps it on its own layer where text can render less sharply. The animation is now released as soon as it finishes.

## [0.7.0] - 2026-11-15

### Added
- **Yarda brand colours are now the default.** A new Yarda accent uses the logo's olive, sage and deep forest with a clean white (light) or ink (dark) background. The other accents are still in Settings, and anyone who already picked one keeps it.
- **Built-in lexicons are listed in the Module Library.** Thayer, Abbott-Smith, Brown-Driver-Briggs and the optional full Liddell-Scott-Jones now appear with the installed modules, marked Built-in. Each has an On/Off switch: off hides it from the Strong's panel and from the default-source choice, and nothing is deleted. The full LSJ is offered under Browse and downloads when you install it. Before this, these lexicons worked but never showed as installed.
- **Plan and Schedule share one panel.** A Plan | Schedule switch at the top of the Live, Songs and Slides column replaces the two stacked sections. Back and next, the Now / Next line and the clock stay in view in both.
- **Smooth transitions throughout.** Tabs, the top bar, the side navigation and every switcher glide to the chosen option, screens fade in, dialogs and menus ease open, and list rows ease in. All of it respects the reduced-motion setting.

### Changed
- **One side navigation for every section.** It stays a slim icon rail and opens over the content while you hover it, instead of sitting open on Bookmarks, Search, History, Modules and Notes. Hovering an item turns it green. The small gap above the rail is gone.
- **Sections are centred.** Bookmarks and Notes, Search and History now keep their header and content in one centred column.
- **Menus that open over text are solid,** so the words behind a dropdown no longer show through it.

### Fixed
- **The top bar drags the window from any empty space,** not only the gaps with nothing around them.
- **The fullscreen toolbar no longer sits under the macOS window buttons.**
- **The Plan | Schedule names always fit,** and the schedule list lines up with the controls above it.

## [0.6.0] - 2026-11-11

### Added
- **Filter the Live Show search by several books at once.** Type `/john` and press Space (or `/1 t`, `/nt`, `/gospels`) and the text becomes a filter. A dropdown shows matching books as you type; arrow keys and Enter or Space pick one. Filters add up and match any of them (John or Romans), and `/c` limits the search to the chapter you are on. The filter button shows how many are active; click it to see them, remove one, or clear all. Alt+Shift+F clears every filter, and Backspace on an empty box removes the last one.
- **Send a verse to your team.** Pick who gets it (everyone or one member) next to the top bar's send button, or press Ctrl/Cmd+Shift+T to send the verse you are on or the range selected in Live Show. Teammates see it as a notification. This needs the new `team_scripture_shares` database migration applied to your Supabase project.
- **The shortcuts list shows how many search filters are active.**

### Changed
- **Typing only a number in the search bar no longer completes a book.** `1` + Space used to open 1 Samuel. Now keep typing: `1 s` + Space opens 1 Samuel, and `1 t` + Space opens the first match in book order, 1 Thessalonians.
- **The keyboard shortcuts list is now complete**, grouped by area with search, instead of listing reading-view keys only.

## [0.5.0] - 2026-11-11

### Changed
- **The app now fits smaller windows and screens.** The window opens sized to the screen it is on instead of a fixed 1280×800 that ran off the edge on scaled displays, and the minimum size is lower (720×520). The presentation top bar no longer overlaps at narrow widths, the side navigation collapses to an icon rail, the Module Library toolbar wraps, and Live Show, Songs and Slides keep a usable Preview column. The Theme Designer and the Song Editor show one panel at a time below 1024 px, switched with tabs.

### Fixed
- **Split verses now match between the console and the output window.** The console splits the live verse against the output window's real size and your theme's verse box, then sends those exact parts to the output, so the two can no longer cut a verse in different places. The measurement now also counts the theme's letter spacing and a filled verse box's padding, and the output shrinks a part slightly instead of cutting it off if it still overflows. The output window's size is checked four times a second instead of once.

## [0.4.1] - 2026-11-08

### Changed
- **Build tooling updated (Vite 8 and its React plugin 6).** This changes how the app is built, not what it does. The two must move together: Vite 8 with the old React plugin failed to install, which is what broke the automatic update PRs for them.

## [0.4.0] - 2026-11-08

### Added
- **Jump to a chapter and verse of the current book by typing `c1v3`.** In the Go-to box and the Live Show search bar, `c2v5`, `c2:v5` or `c2 v5` goes to chapter 2, verse 5 of the book you are in, and `c3` goes to chapter 3, verse 1. `v4` still goes to verse 4 of the chapter you are on. The box shows where it will land ("John 2:5") before you press Enter.
- **Live column mirrors a Strong's lookup on the output.** While a Strong's definition is being shown on the presentation window, the Live column displays a banner ("Strong's G... is on the output") with a Clear button, lists the definition's pages with the current one highlighted (click to switch), and the strip's label and arrows step through its pages. Clearing it returns to the live verse. When the output window is closed, "Show on output" shows a visible hint explaining that the output window must be opened first.
- **Search history in the Live Show search bar.** A history icon beside the Strong's and Ask buttons lists your recent searches, newest first, with the verse you picked and any book or testament filter. Choose one to put it back in the search box and run it again, or clear the list from the bottom.
- **NDI output (Mac, first version).** Outputs → NDI sends the presentation window over your network as an NDI source, so vMix, Wirecast, OBS (with the NDI plugin) and NDI Monitor can pick it up directly, with no browser source in between. It uses the NDI Tools you install yourself from ndi.video; without them the panel says how to get them and nothing else changes. The picture has no transparency (for keying over video, keep using the transparent web output), the presentation window has to be open and not minimised, and it is off each time the app starts. Windows is next.
- **Move everything to another computer with a file.** Settings → Sync & Backup has "Save to file…" and "Open a file…". Saving writes one file with your bookmarks, notes, history, songs, slides and their pictures, themes and the service plan; opening it on another computer replaces what is there and restarts the app. It needs no account and no subscription. Bible modules (with Strong's data) and theme background videos are left out unless you tick the boxes, because they make the file large. Opening a file replaces, it does not merge: whatever is on that computer is overwritten, so save a backup there first if you need it.

### Changed
- **The service plan now lives inside the Schedule column.** The plan strip that ran across the whole window above Live, Songs and Slides is gone. Each of those tabs shows the plan at the top of its Schedule column instead: closed, it is two short lines (steps, back and next, what is on and what is next, the clock); opened, its steps scroll inside the column, so opening it no longer pushes the Preview, Live and library panels down. That gives them the full height of the window. The plan, its keys (Shift+Page Down / Page Up) and its clock work as before, and a step's move, note and remove buttons now appear over the row on hover so narrow columns keep step titles readable.
- **The top bar is now the window's title bar on Mac.** The separate "Yarda" title strip is gone, so the app's top bar sits in that row beside the red, yellow and green window buttons. The bar is slimmer to match (44 points instead of 56, with tighter tab and button groups and smaller labels and icons) and everything in it, the window buttons included, sits on one centre line, so your content gets the room back. The empty parts of the top bar (and the first-run screen) still drag the window, and double-clicking them still enlarges it. Windows and Linux keep their usual title bar.

### Fixed
- **The Strong's lookup adapts to the space it has.** Docked in the Live Show console, the lookup used to keep its full-size header, tabs and action row in a column of any height, so in a shorter window its text was squeezed to a sliver and spilled over the output strip below it. Now the header is compact, the source tabs and "Show on output" share one row that wraps when the column is narrow, the header stays pinned while the lookup scrolls (and scrolls away with it in the very shortest columns), and the output strip below shrinks, down to a single row with arrows, when the column is short. Live Show now uses the same output strip as the Songs and Slides tabs. The floating lookup sheet in study mode keeps a margin at each side in narrow windows.
- **The welcome screen no longer looks as if "Personal study" is already chosen.** The window put its keyboard focus on the first card as it opened, which drew a heavy outline around it, and the tour-length option below looked picked too. Now nothing looks chosen until you click a card, and the tour options stay plain until you do. Tabbing still shows where focus is.
- **Restoring a backup no longer loses track of installed Bible modules.** A restore used to replace the list of installed modules with the one from the backup's computer, so modules only on this computer dropped off the list and modules that were not here stayed listed. The list now matches the files on this computer after any restore, cloud or file.

## [0.3.0] - 2026-11-08

### Added
- **Service plan.** One running order across scripture, songs and slides. A strip above the Live, Songs and Slides tabs shows what is on screen, what is next, and a service clock, and opens into an editable list. Add a song, a slide or a passage with its "Add to plan" button, plus cues for a black screen, a countdown (it starts the countdown timer) or a private note for the operator. Give each step a planned length and the clock shows how far ahead or behind you are as each step begins. Back and Next (or `Shift+Page Down` / `Shift+Page Up`) put the next step on screen and switch to the right tab; inside a song or a multi-page slide they move through its slides or pages first. When the plan is running, the phone remote's Next and Back step the plan too. The plan keeps its own file, so a problem with it cannot affect songs, slides or scripture.
- **Multi-page free-form slides.** A free-form slide can now have several pages, each with its own text boxes, pictures and background. The slide editor gets a page strip with live thumbnails to add, duplicate, reorder and delete pages, and a "Use for all pages" button for the background. On the Slides tab, Page Down / Page Up (and the phone remote's Next / Back) step through a slide's pages before moving to the next scheduled slide, and going back lands on the previous slide's last page. Preview and Live show page buttons for jumping straight to a page, and the stage display lists the next page before the next slide. Slides you already have open as a single page, and old backups still restore.

### Changed
- **The service plan now syncs between your devices** with cloud sync. Edit the plan on one computer and it appears on the others. The newest edit wins for the whole plan, so if two devices change it at once, the later edit is kept. Songs and slides are not synced, so a song or slide step is matched to one with the same title on the other device; a step with no match stays in the plan marked as not linked, ready to be re-added. A plan from another device is not swapped in while a service is running (it is picked up afterwards), and a plan too large for the cloud (about 240 KB of text) is reported rather than dropped. The plan syncs on its own: a problem with it cannot stop the rest of cloud sync, and the rest of cloud sync cannot touch the plan.
- **Shrink text to fit.** A text box on a slide can now shrink its text until it fits, instead of being cut off at the bottom of the box. The size you set becomes the largest it may be, and it never goes below a fifth of that. It is measured on the real output, so it also follows the box when you resize it. New text boxes and announcements have it on; slides you already have look exactly as before until you turn it on ("Shrink text to fit the box").
- **Undo and redo in the slide editor.** Undo and Redo buttons in the editor's header, and `Ctrl+Z` / `Ctrl+Shift+Z` (`Cmd` on a Mac; `Ctrl+Y` also redoes) step back and forward through your edits, including while a text box or the title has focus. A drag, a run of arrow-key nudges or a burst of typing is one step; adding, deleting or reordering boxes and pages is a step each, and undoing a page change takes you back to that page. The last 100 steps are kept while the editor is open, including after Apply.
- **Slide thumbnails.** The slide library and the schedule now show a small picture of each slide's first page, drawn by the same renderer as the output. They load as you scroll and refresh when you save a slide.
- **Slide pictures are now files, not part of the slide database.** Each picture is saved once in the app's media folder and the slide keeps only its name, so saving, opening and backing up a slide no longer copies every picture. Backups include the picture files and a restore puts them back. Pictures in slides you already have move out to files the next time the app starts, and a backup made before this still restores with its pictures. Pictures nothing uses any more are deleted when a slide is saved or deleted. Downgrading to an older version after this will show empty boxes where pictures were.
- **The service plan is now in backups.** Backups include the plan and restoring one brings it back; a backup made before this has no plan and leaves yours as it is. The plan on screen reloads after a restore.
- **Back retraces Next in the service plan.** Stepping Back into a song, a multi-page slide or a split verse now lands on its last lyric slide, page or part instead of the first.
- **The plan steps through the parts of a long verse.** When "split long verses" is on, Next and Back move through a verse's parts before moving to the next step.

### Security
- **XML reader updated.** Song imports (OpenLyrics, OpenSong, ProPresenter) and module text (OSIS, ThML) now use quick-xml 0.41, which fixes two denial-of-service advisories where a hostile file could use up memory or time. Ampersands, quotes and numeric characters such as `&amp;` and `&#8217;` still read correctly, and a character the file defines but we do not know (such as `&nbsp;`) is skipped instead of dropping the whole passage.
- **Zip reader updated.** Backups, module installs and EasyWorship imports now use zip 9, which fixes the zip advisories for our own code (symlink and permission handling when unpacking an archive). An archive entry whose name is not valid text is skipped.

## [0.2.3] - 2026-11-04

### Added
- **First-run setup.** A new setup screen walks you through downloading the KJV and Strong's before you start, so the app opens ready to use.
- **Translation picker in Live Show.** Switch translations from a bar in Live Show, and show parallel verses on the output.

### Changed
- **Scriptura is now Yarda.** The app, its links and its update channel have moved to the new name and the public repository, yarda-studio/desktop.
- **Live opens when you switch to Presentation.** Moving into Presentation takes you straight to the live view.

## [0.2.2] - 2026-10-28

### Added
- **Strong's on the live output.** Look up a word and press Show on output to put its full definition on the screen, with the word, number and root. Long entries split into pages that follow your theme's font size, and keep their bold, italic and references.
- **Page strips for definitions.** The pages show in the Preview column like verse slides: click to select, double-click to show.

### Changed
- **The lookup no longer covers the console.** In Live Show it docks in the Preview column, and stays private until you show it.

### Fixed
- The dev server no longer hangs on startup on some Macs.

## [0.2.1] - 2026-10-25

### Changed
- **A cleaner presentation top bar.** The Scriptures, Slides, Songs and new Themes tabs now sit together on the left, with Live, Black and Clear grouped in the centre, so the controls you use during a service stay in one place and no longer shift when the window resizes. The Slides tab is no longer hidden in narrower windows.
- **Steadier toolbar icons.** Toolbar buttons and the account button now share one size and their icons line up vertically.
- **Calmer selected rows.** Selected lists and cards use a soft highlight without the accent bar down the left edge.

## [0.2.0] - 2026-10-25 - Scriptura Pro, Teams, Cloud Sync & Shared Library

### Added
- **Scriptura Pro & Team Plans**:
  - Provider-agnostic merchant-of-record billing integration (Dodo Payments) with automated webhook signature verification and idempotent subscription lifecycle handling.
  - Hosted checkout and customer portal gateways with server-verified ownership checks.
  - Pro entitlements: 500 Ask Scripture searches per day, multi-device cloud sync, automatic backups, and hosted outputs.
  - Team entitlements: shared organization workspaces, role-based access control (Owner, Admin, Member, Viewer), pooled or per-seat search quotas, and shared library collaboration.
- **Organizations & Team Management**:
  - Organization switcher and settings panel integrated directly into the Account view.
  - Member directory with role management, member removal, and ownership transfer.
  - Single-use email-bound invites and revocable shareable invite links with seat limit enforcement.
  - Audit logging tracking all member role changes, invitations, and ownership transfers.
- **Cloud Sync (Local-First)**:
  - Background SQLite change tracking via migration triggers on bookmarks, notes, reading position, search history, presentation themes, service order items, and preferences.
  - Last-write-wins synchronization loop with exponential backoff and storage quota enforcement.
  - First-time second device prompt offering intelligent merge vs cloud restore.
  - Encrypted zip database backups to Supabase cloud storage with list and one-click restore.
- **Team Shared Library**:
  - Real-time synchronized library for service plans, songs, slide decks, themes, and study notes.
  - Optimistic concurrency control with interactive conflict resolution dialog ("Reload / Keep mine").
  - 50 MB client-capped media upload to organization storage buckets.
  - Fail-safe offline caching ensuring presentation continuity even when internet is lost during service.
- **Hosted Outputs & Remote Relay RFC**:
  - Comprehensive architectural design document (`docs/hosted-outputs-design.md`) specifying an end-to-end encrypted (E2EE) WebSocket relay for cross-network phone remotes and web outputs.

## [0.1.41] - 2026-10-25

### Added
- **A guided first-run tour.** The first time you open Scriptura you choose how you'll use it, Personal study or Presentation, and can take a hands-on tour of that mode. It is not a slideshow: you type real references, search real words, open verse tools and Strong's entries, then in Presentation build a schedule, send a verse live, black out the screen and ask Scripture a question, and each step ticks off when you actually do it. Choose **Essentials** for the daily basics or the **Full tour** for every feature and shortcut.
- **Replay the tour any time.** Settings → General and Settings → Help each have an Interactive tour row (Essentials or Full tour), and the Settings sidebar has a "Replay the tour" shortcut.
- **Video mixer output (OBS, vMix and others).** Outputs → "Video mixer" can serve the output as a web page on your network. Add the link to OBS as a Browser Source (or to vMix, Wirecast or any web input) to put scripture, songs, slides and the countdown on your stream or into your mix; the page updates live, plays video backgrounds, and a second link gives the stage display for a tablet or TV. A third, transparent link shows only the text so you can key it over video, and the chroma-key Lower Third theme still works for mixers that prefer it. The links are secret and separate from the phone remote's, can be reset, and the page is off until you turn it on. The output is a browser page rather than a native NDI stream; mixers that take NDI can still receive it through OBS's NDI plugin or NDI Tools' screen capture.
- **Import songs from EasyWorship, ProPresenter and OpenSong.** In the Songs tab, Import songs now has a "From another program" section. Choose files or a whole folder and review the songs before importing; sections (Verse, Chorus, Bridge…), authors, copyright and CCLI numbers come across, and a chorus used several times becomes one section with the right playing order. Supported: EasyWorship 6 and 7 (the `Songs.db` library, or a `.ewsx` export), ProPresenter 4, 5 and 6 (`.pro4`, `.pro5`, `.pro6`), ProPresenter 7 `.pro` files on a best-effort basis (the words come across, but not the group names), and OpenSong song files or its whole Songs folder. EasyWorship 2009 and older libraries are not supported. Text and OpenLyrics import keep working as before, and ProPresenter or OpenSong XML dropped into the old file picker is recognised too.
- **Phone remote.** A new Remote button in the presentation top bar turns on a small control page you open on a phone on the same Wi-Fi: scan the QR code and you get big Back and Next buttons, Black, Standby and Clear, a live view of what is on screen, and the countdown timer's start, pause and reset. Next and Back step whichever tab is open: lyric slides in Songs, scheduled slides in Slides, and verses (including the parts of a long split verse) in the Live Show. It is off until you turn it on, only works with the secret link shown in the app, can be reset at any time to sign out every phone, and the phone can only press those buttons. The connection is not encrypted, so use a network you trust.
- **Countdown timer.** A new Timer button in the presentation top bar opens a countdown you can set to run for a length of time or until a time of day (for example 10:00), with a message above it such as "Service starts in". Start, pause, resume or reset it, and choose whether it takes over the output screen. It covers scripture, songs and slides, and uses the active theme's background and font. BLACK and the standby screen still override it, and the live preview thumbnails show it too.
- **Stage display.** Outputs → "Stage display on…" opens a second window for the worship team on a display you choose. It shows the time of day, any running countdown (red in the last minute), what is on the output now in large text, and what comes next: the next lyric slide, the next scheduled slide, or the next verse. It only reads what the output is showing, so nothing on it changes the service.
- **Slides.** The Slides tab now works like the Songs tab: Schedule, Preview and Live across the top and a slide library below. Create an **announcement** (a heading and a message, with size, alignment and colour) or a **free-form slide** where you place text boxes and pictures anywhere by dragging, resize them from the corner, nudge them with the arrow keys and reorder them front to back. Each slide can use the active theme's backdrop (including a video), black, or a solid colour. Double-click a slide in the library to schedule it, double-click it in the schedule to send it live, and use Page Down / Page Up to step through the schedule. BLACK, CLEAR and the standby screen work on slides too.
- **Motion video backgrounds.** A theme can now play a looping, muted video behind the text on the live output, song slides and the theme previews. Pick an MP4, M4V, MOV or WebM in the Theme Designer under Background → Motion video; the file is copied into Scriptura's own media folder, so moving or deleting the original doesn't break the theme. The "Darken" slider now applies to video as well as pictures.

### Changed
- **More room in the top bar.** The "Scriptura" name is gone from the Study and Presentation top bars, leaving the space to the controls.

## [0.1.39] - 2026-10-24

### Changed
- **Ask Scripture is more accurate and faster.** Searches now use Claude Sonnet 5.5, and every result is checked against the real King James text before it is shown, so the Match and Related labels reflect an actual check. Loosely worded descriptions now return their best candidates instead of nothing, and searches typically finish in about 3 to 5 seconds.

## [0.1.38] - 2026-10-24

### Fixed
- **Ask Scripture search:** Searches through your account were failing with "The search service had a problem" because the gateway sent Claude a request it rejected. Searches work again, and the gateway now records the reason when a search fails.

## [0.1.37] - 2026-10-24

### Added
- **Song Editor Improvements:** Smarter lyric paste parsing with automatic section header detection, editor keyboard shortcuts, and live section indicator colours in presentation runner.

### Fixed
- **Ask Scripture Search Gateway:** Added canonical book normalization (e.g. "Psalm" -> "Psalms") and canonical KJV validation fallback so queries return accurate scripture passages consistently.
- **Ask Scripture Modal Layout:** Aligned the Ask Scripture panel with the verse pane and removed the viewport jump behavior.

## [0.1.36] - 2026-10-23

### Added
- **Songs.** A new Songs tab in the Presentation workspace with a song library (title, author and copyright columns, search over lyrics, favourites and collections), a Song Editor (Words and Slides tabs, live slide preview, play order, Apply / OK / Cancel) and importers for plain text, CCLI SongSelect text and OpenLyrics files. Long sections split into evenly sized slides, with a lines-per-slide setting.
- **Song schedule, preview and live.** The Songs tab mirrors the Scriptures screen: Schedule, Preview and Live across the top, the library below. Double-click a song to add it to the schedule; Go Live sends slides to the output window, styled by your presentation theme. BLACK and CLEAR work on songs too. PageDown / PageUp step the live slide.

### Changed
- **Settings** fade and slide in and out, sections fade in as you switch, saved preferences load before the first open, and the feedback email uses the real app version.
- The Ask Scripture panel header lines up with the library's reference bar in the Live Show console.

## [0.1.35] - 2026-10-21

### Changed
- **New default look: Ink.** The default accent is now a warm near-black (warm off-white in dark mode), with cream and soft-charcoal surfaces. Indigo and the other accents are still available under Settings, Appearance. Existing installs keep their saved accent.
- **Sign-in and welcome emails** use the same cream and ink palette.

### Added
- **Settings redesigned** as a centred window with a section list on the left (Account, General, Appearance, Study Tools, Presentation, AI Scripture Search, Sync & Backup, Help, About) and one section at a time on the right. The Account section shows sign in or out, your current plan, today's Ask Scripture usage and a license key field (not active yet).
- **Account button and sign-in window**: a Sign in button in the top bar (your initial once signed in) opens a window where you enter your email and the code we send you. It also shows who you're signed in as, with Sign out and Delete account. There is an Account row in Settings too, and the Ask Scripture panel uses the same sign-in form.
- **Ask Scripture Claude Gateway**: Ask Scripture no longer requires a GPU service. Searches run through a Supabase Edge Function gateway backed directly by Anthropic Claude (Haiku 5.5). Users sign in with a 6-digit email code and search without needing to configure or supply any API keys.
- **Strict KJV Database Verification**: Every reference nominated by the AI is cross-checked against the 31,102 verses in the King James Bible (`kjv_verses` in Postgres). Hallucinated books or chapters are discarded, verse numbers are clamped, and passages are checked against real scripture text before reaching the user.
- **Privacy & Account Deletion**: Users can delete their account directly from Settings, cascading the deletion across all user data on the server. Question text is never stored in the database or logged in server telemetry.
- **Token & Cost Tracking**: Atomically tracks token usage per user with daily plan limits and a global spend circuit breaker, with live cost estimation based on active Anthropic model rates.
- **Advanced Connections**: Users can bring their own Anthropic Claude API key stored locally in Rust or connect to an own Modal search server.
- **Thayer's Greek Lexicon**: Full New Testament Greek Thayer definitions bundled offline (all 5,523 Strong's numbers G1–G5624) with hierarchical sense outlines and clickable Scripture references. Select "Thayer" via the pill toggle or set it as default in Settings.
- **Ask Scripture** in the Live Show console: a panel beside the verse list where you describe a passage, topic or feeling in plain words and get matching verses. Click a result to load it into Preview and select it. Sign in with your email (a one-time code, no password) and it searches through the Scriptura gateway, with a daily limit per account. Open it with the **Ask** button or `Mod+Shift+K`. Anyone who runs their own search server on Modal can connect it instead (`services/scripture-search/README.md`). Accounts, usage limits and the gateway live in `supabase/` (see its README).

### Changed
- Ask Scripture checks its own answers: Claude reads the real text of each candidate verse and only passages it judges a match or related are shown, labelled in the panel. If nothing fits it says so instead of guessing, and if the check can't run the results are marked as unchecked. The search service also uses a larger embedding model (Qwen3-Embedding-4B) and matches each verse together with its neighbours, so stories can be found by describing them.
- The Live Show search bar is now a single input with no modes. What you type decides what happens: `jn 3:16` or `v5` jumps to a verse, anything else searches the text, `/john` forces a text search for a word that is also a book name, and starting with `?` asks Ask Scripture. The icon and the tag at the right edge show what the bar decided. `Mod+K` and `Mod+L` both just focus the bar.

## [0.1.34] - 2026-10-18

### Fixed
- Version 0.1.33 never shipped: its build stopped on an unused variable in the Live Show console. Everything listed under 0.1.33 is in this release.

## [0.1.33] - 2026-10-18

### Added
- The Module Manager library opens instantly: a bundled catalog is shown straight away, the last downloaded catalog is cached between launches, and the live repositories refresh in parallel in the background.
- Select a range of scriptures in the library with Shift-click or Shift + arrow keys, then add the whole range to the schedule. `Mod+Q` now adds the previewed verse or selected range to the schedule, and the service queue drawer moved to `Mod+Shift+Q`.
- The Strong's sheet keeps the full lexicon entry for Abbott-Smith, BDB and LSJ: Greek and Hebrew words, Septuagint notes, and verse citations you can click, laid out as an indented outline of senses.

### Fixed
- Some Strong's lexicon entries were cut off or came out empty (for example G2149 and G4396) because one unclosed `[` in the source swallowed the rest of the entry.
- Lexicon entries from STEPBible no longer begin with a stray `: `, and TFLSJ sense numbers (`2)`, `II)`) are no longer left inside a dangling bold tag. Mismatched bold, italic and citation tags in the source are repaired.

## [0.1.32] - 2026-10-18

### Added
- The Live Show console now has an EasyWorship-style **Schedule | Preview | Live** layout: three columns across the top, with the verse library full-width below. Preview and Live each end in an output strip with a thumbnail of the real output screen, "Slide n of N" and previous/next arrows. Double-click a slide or a Schedule item to send it live, and the Live column's slides and arrows change the part on screen. This replaces the old Live display card, Main Output panel and "Next in queue" bar. Header buttons go icon-only below 1100 px so everything still fits the 900 px minimum width.

### Fixed
- The light/dark fade stuttered. It now cross-fades a snapshot of the old screen into the new one instead of repainting every frosted-glass layer each frame. Browsers without support for it, and people who ask their OS for reduced motion, switch instantly.
- In the new Live Show layout the columns touched each other and the headers were cramped. The columns now have a proper gutter between them, the Preview title no longer truncates, and the Preview and Live thumbnails are the same size.

## [0.1.31] - 2026-10-11

### Added
- Redesigned Theme Designer: a three-pane layout with a theme library, a canvas with undo/redo and zoom, and a collapsible inspector. It has configurable grids with optional snap-to-grid.
- Themes now control the live output's text: font size, line height and letter spacing come from the theme, so the text options in Settings only affect reading text. Existing themes were seeded from your current settings, so the live output looks the same after upgrading.
- Themes can have a picture background and a verse-box fill (what makes a lower-third bar).
- Two new built-in themes next to Midnight: **Lower Third** (chroma-key green with a bottom bar) and **Dusk Landscape** (a picture background). Built-in themes can't be deleted or edited in place, so duplicate one to make your own. The "New theme" menu also offers Plain background, Lower third and Picture background starting points.
- Switching between light and dark mode now fades instead of snapping. It is skipped when your OS asks for reduced motion.

### Fixed
- A fresh install showed "SWORD module error: data dir not found" for StrongsGreek instead of a Bible. The library counted lexicons as a readable Bible. Only a Bible can now be the reading module, and a first launch with no Bible installs the KJV automatically and opens it.
- The presentation top bar ran off the edge of the window at the 900 px minimum width, hiding Help, light/dark and Settings. It now drops its lowest-priority items as the window narrows.
- Dragging past the edge of the window, or a sheet sliding in, could scroll the whole page a few pixels and show a white stripe along the bottom. The page frame no longer scrolls.

## [0.1.30] - 2026-10-07

### Added
- Accent colour presets in Settings → Appearance: indigo (default), blue, teal, green, gold, orange and rose, each with light and dark shades. The choice is saved with your other preferences.
- Double-click a verse or split part in the Live Show verse list to send it to the live output. Strong's lookup on a word moved to Option/Alt-click, or a single click on the number tag that appears above the word on hover.
- Grammatical markers such as the Greek article (G3588) and the Hebrew direct-object marker (H853) no longer appear as Strong's tags. A phrase like "his hand" now offers only its real word.
- `docs/SHORTCUTS.md`: every keyboard shortcut and gesture in the app, with when each is active.

### Fixed
- The Abbott-Smith and Full LSJ tabs showed the article instead of the real word for a phrase like "the Spirit". Whether a number is a grammatical marker is now judged from the bundled Strong's entry for every lexicon.

## [0.1.29] - 2026-10-04

### Added
- The Live Show verse list now scrolls to the verse you select, whether you typed a reference, picked a word-search result, used the arrow keys or chose a queue item. It eases into place instead of jumping, and unfolding a split verse brings its parts into view.

### Fixed
- Text looked cramped with Strong's on. Line height now grows while Strong's is shown, and the dashed underlines sit lower and are softer.
- A Live Show panel could start collapsed if its saved size came from a window that hadn't been laid out yet. Panel sizes are now kept within their limits.

## [0.1.28] - 2026-10-04

### Added
- Light/dark mode toggle in the presentation top bar, next to Settings. It uses the same saved theme setting as Settings.

### Fixed
- Word search returned nothing for words with an apostrophe, such as "king's". Searches now split words the way the index does, and symbols like `-` or `:` in a search can no longer break it. Hyphenated words now match too.
- Split verses lost their Strong's tagging in the Live Show verse list and Preview. Each part now keeps the Strong's numbers, italics and headings of the words it covers.

## [0.1.27] - 2026-10-04

### Added
- Live Show reference bar: one button cycles between verse jump and word search. Word search shows highlighted matches as you type. `Ctrl+L` and `Ctrl+K` focus the two modes.
- A separate Strong's button turns Strong's concordance on or off. It uses the same saved setting as Settings.
- Resizable panels in the Live Show console: the Main Output and Queue column, the Main Output preview, the verse panel and the Preview column. The Ctrl+Q queue drawer can also be resized. Sizes are remembered, and double-clicking a divider resets it.
- Split verses show as one folded row with a `1/N` chip. Click it to unfold the parts. They fold again when you move to another verse.
- Presentation-mode shortcuts that only worked in the reading view: `Ctrl+P` / `Ctrl+N` (chapter), `Ctrl+Up` / `Ctrl+Down` (verse), `Ctrl +/-` and `Ctrl+Alt +/-` (font size), and `Alt+H` (history).

### Changed
- The Main Output panel now shows the real output screen, scaled down, instead of a rough thumbnail. Wrapping, text shrinking and verse parts match the live feed.

### Fixed
- Presentation-mode shortcuts did nothing while a text field had focus, and ignored Cmd on Mac. Ctrl and Cmd shortcuts now work from inside inputs.
- Verse splits in the console disagreed with the output screen. They were measured in physical monitor pixels, so on Retina displays long verses looked like they fit. The console now uses the output window's real size.

## [0.1.26] - 2026-10-04

### Added
- Presentation workspace v2: a top bar (tabs, LIVE / BLACK / CLEAR, Outputs, Themes, Settings) replaces the sidebar.
- Rebuilt Live Show console with a live display preview, service queue and verse list.
- Verse-part splitting, Strong's lookup and quick reference jump in the Live Show console. Console shortcuts restored.
- "Calm Editorial Precision" visual design: flat surfaces, frosted-glass chrome, consistent corner radii, quieter toolbar icons and firmer glass drawers.

### Fixed
- Psalm headings (canonical section titles) now render in bold when "Show Strong's numbers" is on. Every word of a heading carries a Strong's number, and that rendering path skipped the bold styling.

### Changed
- App version now matches the release. Manifests had stayed at 0.1.21 since v0.1.21.

## [0.1.25] - 2026-09-13

### Added
- Canonical section headings, such as Psalm superscriptions, are parsed from OSIS `<title>` and shown in bold.

### Fixed
- A missing space between a Psalm heading and the first line of the verse.

## [0.1.24] - 2026-09-13

### Fixed
- The split popup no longer disappears in the operator console on multi-monitor setups. Splits are now measured against the monitor the presentation is actually on, not always the first monitor.

## [0.1.23] - 2026-09-13

### Fixed
- Long verses such as Esther 8:9 are split into as many parts as they need. Parts are no longer capped at two lines, and the last part is no longer squeezed with the overflow.

## [0.1.22] - 2026-09-13

### Fixed
- Verse splitting only produced parts "a" and "b" for long verses.

## [0.1.21] - 2026-09-13

### Changed
- Verse splitting measures the text in a hidden element sized like the real presentation box, replacing the character-count estimate. It adapts to screen size, font and margins.

## [0.1.20] - 2026-09-13

### Fixed
- The split threshold was too high, so long verses such as John 3:16 were not split.

## [0.1.19] - 2026-09-13

### Added
- Clickable part chips on the operator console, with the active part highlighted.

## [0.1.18] - 2026-09-13

### Fixed
- Restored the three-line target for verse splitting.

## [0.1.17] - 2026-09-06

### Added
- Verse splitting that adapts to the presentation view.
- Ctrl+Up / Ctrl+Down verse navigation.

## [0.1.16] - 2026-08-30

### Added
- Book-scoped search: filter by Old Testament, New Testament or specific books.

## [0.1.15] - 2026-08-30

### Changed
- Presentation sync improvements between the operator console and the output window.

## [0.1.14] - 2026-08-30

### Added
- Verse splitting for long verses.
- Configurable scroll padding.
- Alignment grid.

### Fixed
- Reference label placement.

Earlier releases are not itemized here. See the commit history for details.
