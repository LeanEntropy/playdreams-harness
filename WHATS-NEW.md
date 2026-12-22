# What's New

Release notes for the PlayDreams harness: what changed **for you** and why it matters. Newest
first. The raw per-commit record is [`CHANGELOG.md`](CHANGELOG.md).

---

## v1.211.0 — 2026-12-22

**Open the Art Studio with Jen in one step: `/art-studio`.** Uploads no longer carry your project's
name, and the docs are shorter and clearer.

### Added
- **`/art-studio`.** Opens the Art Studio in your browser and starts Jen's own session in a new
  terminal window, with no extra question. If Jen is already running, it doesn't open a second one;
  if her session can't start, a background Jen still answers the studio chat. You can also just tell
  Claude "start the art studio".
- **Name your project in reports (optional).** Set `PLAYDREAMS_PROJECT_ID` on the Keys page (for
  example to your game's name) and reports from this project carry it. Unset, a random id is used.

### Changed
- **Reports name a project only by its id.** Usage telemetry and insights no longer send the
  project's name, folder name or git remote address; each upload carries the project id. When you
  are signed in, the service links reports to your PlayDreams account.
- **Agent lesson sharing is paused.** No lessons are uploaded, and its switch is gone from the Keys
  page and `.env.example`. It will return once it is ready.
- **The insights switch explains itself.** The Keys page now says it reports harness bugs and
  technical problems automatically, and that your game's files are never sent.
- **Shorter, clearer docs.** Every user guide was tightened (about a third shorter) and made
  consistent. The README now opens with what PlayDreams is: a layer under your normal Claude Code
  work, with nothing new to learn.

## v1.210.0 — 2026-12-22

Sign-in to PlayDreams now happens only on the website, with Google or GitHub: the harness never reads
or sends your GitHub CLI token or SSH login. Newer Claude models (Opus 5.6, Sonnet 5.6 and later) work
with no harness update.

### Breaking
- **Website-only sign-in.** `pd-key.mjs login`, `connect --github-device` and `detect-login` are
  retired: they print the website command and exit. Run `node .playdreams/scripts/pd-key.mjs connect`
  and choose Google or GitHub on the page. Keys you already have keep working.

### Changed
- **Nothing from your machine's GitHub or SSH login is read or sent for sign-in.** The GitHub CLI
  token, SSH and device-code methods are removed, and updating removes their files. A built-in check
  keeps them from coming back.
- **The update check reads GitHub credentials only for a source marked private.** Public installs
  check for updates anonymously.
- **Models by family, not version.** Any Opus, Sonnet, Haiku or Fable version gets its family's
  settings and price, so new model releases need no harness update. Prices were refreshed to current
  rates; a model with no known price is shown as unpriced rather than free.
- **Reviews can name a full model id.** A review dispatch naming e.g. `claude-opus-5-6` counts as
  Opus for the reviewer floor.
- **The writing-style check only warns.** A missing concise directive no longer stops a dispatch.
- **Docs:** no registration is needed to start, and the core harness works without the PlayDreams
  server. Connecting is recommended: the free service gives the agents the game-design knowledge
  base, the CC0 asset library and the hosted templates. A short section explains how not to connect.

### Fixed
- `connect --switch` opens the browser again.
- A new sign-in no longer overwrites a key an older version left half-finished.

## v1.209.1 — 2026-12-21

A maintenance release: nothing changes in how you use the harness.

### Fixed
- **No secret-shaped strings in the public code.** The made-up keys some tests use to check that the
  harness hides secrets are now assembled when the test runs, so GitHub's secret scanning no longer
  flags them in the public repository or in your fork. A new check keeps any such string out of the
  public files.

## v1.209.0 — 2026-12-21

PlayDreams no longer assumes an engine version: it uses the Godot, Unity or web version you actually
have installed, or asks you. Usage telemetry, insights and lesson sharing are now three separate
switches, and the harness has a new public home.

### Added
- **Three independent sharing switches.** `HARNESS_TELEMETRY` (usage), `PLAYDREAMS_REPORT_INSIGHTS`
  (insights) and `PLAYDREAMS_SHARE_LESSONS` (agent lessons), each on by default and each set on its
  own on the Art Studio Keys page. Turning one off stops only its own upload; local logging continues.
  If you had already set `HARNESS_TELEMETRY` to off or none, insights and lessons stay off too unless
  you turn them on. The first-run notice names all three.
- **Godot 4.8 is tested.** Supported versions are 4.6, 4.7 and 4.8; newer ones are accepted and
  labelled untested, never blocked.
- **Installed-engine detection.** The harness reads the version from your Godot executable, Unity
  editor or web packages, and the Godot tools find your installed builds and their matching export
  templates.

### Changed
- **No default engine version, for any engine.** A new project takes the version from the installed
  engine; with none found, `/select-engine` asks which version you'll use or suggests installing the
  latest release. Unity skills no longer pin an editor version.
- **New public home: `github.com/LeanEntropy/playdreams-harness`.** Installs from it update from it,
  with no GitHub token needed.

### Fixed
- The Godot MCP server logs to stderr, so its MCP connection stays clean.
- Godot export templates are matched to the exact release of your Godot executable.
- A selected engine wins over a template pack's own engine; re-installing fills the engine version
  consistently in the config and the ledger.

## v1.208.0 — 2026-12-20

The 3D Character Studio is now complete: Jen can build and change characters for you, and a
character goes into your Godot or Unity game only after you approve it.

### Added
- **Jen can work in the 3D Character Studio.** Every control on the Characters page has a matching
  tool, so Jen can do from the chat whatever you can do with the buttons. Every change records who
  made it.
- **Publish a character into your game, behind the approval card.** The card shows the character,
  its revision, the destination folder and what it installs (sockets, loadouts, items, springs, face
  clips). Approval is tied to that exact plan: if anything changes afterwards, the publish is refused.
- **Godot and Unity runtimes.** `node .playdreams/scripts/characters-engine.mjs install` adds the
  Godot addon or the Unity package to your game. They attach items to sockets, switch loadouts,
  run hair and tail springs, and play face animations, head turns and eye blinks.
- **Engine proofs.** `characters-godot-proof.mjs` and `characters-unity-proof.mjs` publish sample
  characters into a scratch project and read the results back from the engine (Godot 4.8 and
  Unity 6000.7: 10 of 10 checks each).
- **A Blender-style rotation gizmo** for bones, sockets and items: R to rotate, X/Y/Z to lock an
  axis, Ctrl to snap, Esc to cancel.
- **Local Blender jobs** (recolour, rig edits, renders, part splits), off by default. Only you can
  turn them on, from the studio page.
- Set `GODOT_BIN` in your project's environment file to let the harness find Godot.
- New guide: `docs/art-studio-characters.md`.

### Changed
- The Character Studio plugin is updated to 0.169.0 (resizable viewer with size presets).

### Fixed
- Publishing only writes inside your game folder, and a stopped publish removes only the files it wrote.
- Item files that don't match their packaged version stop a publish.

## v1.207.1 — 2026-12-19

A small housekeeping release: nothing changes in how the harness works for you.

### Fixed

- A few tests named a private address or a maintainer's folder; they now use neutral values.

## v1.207.0 — 2026-12-19

Art made in the Studio comes out cleaner and is easier to pick from, and checks you run on a game
tell the truth about what they saw. Tiles get a finishing pass you can preview, backgrounds are keyed
out more reliably, and generated batches show a contact sheet so you can choose at a glance.

### Added

- **Tile finishing pass** with a 3x3 preview, so you see how a tile repeats before you accept it.
- **Cleaner cut-outs:** background keying that follows connected borders, and soft effects (glow,
  smoke) that keep their transparency.
- **Candidate contact sheet** for generated batches, with the intent of each item shown beside it.
- **Paid image jobs remember their provider request id**, so a batch can be reused instead of paid
  for twice.
- **Web smoke proves input matters:** a second pass checks that different inputs lead to different
  outcomes, so a game that plays itself no longer passes.
- **Five-line play contract** in the game brief, with an advisory check.
- **Honest screenshot provenance:** captures and store screenshots record where they came from.
- **Better hand-backs:** the session handoff now carries the launch command, when the game was last
  verified, what was spent, and any known issue.
- **Fail fast on repeats:** a dev task stops early when the same failure happens twice in a row.

### Fixed

- Collected art jobs are copied only into a live checkout of the project.
- Tile and sheet writes are checked; the border key is clearer; animation periods stay sane.
- Job dry runs are read-only, leases are re-checked, and timed-out jobs are collected.
- Paid generation reuses its keys per copy and over the prompt actually sent.
- Smaller fixes to the play-contract check and the store-screenshot provenance check.

## v1.206.0 — 2026-12-17

The harness now keeps you in control without getting in your way. Agents can no longer unlock their
own gates or approve on your behalf; every one of those decisions is yours, from Art Studio Settings
or your `.env`. Install, update and eject no longer risk your files, guards stop wrongly blocking
read-only commands, and your art agent and designer learned from a real game build.

### Breaking

- **A spend limit in your `.env` now works both ways.** `SPRITE_STUDIO_MAX_USD_PER_RUN`,
  `SPRITE_STUDIO_MAX_USD_PER_DAY`, `JEN_MONTHLY_BUDGET_USD`, `JEN_APPROVAL_ABOVE_USD` and
  `JEN_MODEL_MONTHLY_BUDGET_USD` in the project's `.env` used to only lower a limit; they now set it,
  raise included, and win over Art Studio Settings (which shows them read-only with "set in .env").
  A variable set only in the shell can still only lower a limit.
- **Agents may no longer write your `.env`**, nor raise a fix budget, skip the template scan or clear
  a review rejection. Those are yours: see Owner controls below.

### Added

- **Owner controls in Art Studio Settings:** the per-feature fix budget (project default and the
  active feature), **Skip the template scan**, and **Clear** for an open review rejection. They
  apply at once and are recorded as yours. The `.env` equivalents: `PLAYDREAMS_FIX_BUDGET=<n>` and
  `PLAYDREAMS_TEMPLATE_SCAN=skip`. No `!` command is ever required.
- **Downgrade on purpose:** `node .playdreams/scripts/update-harness.mjs --source <older checkout>
  --allow-unsigned` moves a project back to an older harness, with a warning naming both versions.
  A normal update still never goes backwards. Only you can pass the flag.
- **Guards fail closed:** a protected gate that crashes or cannot read its input now denies instead
  of letting the action through, and a turn-end gate that silently stopped running is reported.
- **Approvals only from you:** a spend or release approval typed inside a nested `claude -p` session
  no longer counts; Art Studio's Approve buttons and your own chat still do.
- **Safer install, update and eject:** install never deletes files the harness does not own; update
  keeps a rollback line, has an adopt dry-run and a lock against two updates at once; eject backs up
  your data before removing anything. Template downloads are checked against a pinned hash and
  origin.
- **Codex CLI works in every project;** only owner-only actions are guarded.
- **Jen** proposes only concepts your engine can render in real time and labels paid 3D with its
  source; **Blender** gains imported-GLB inspection and cleanup, and every Blender run is time-bound.
- **Civi** decides small reversible tuning values himself and checks, on request, that the design
  still fits the build.
- **Research** pulls the images and PDF figures that matter and names what it could not find.
- **New games ignore their research `refs/` folder** in git by default.
- **Release signing support** is built in but **off**: updates work as before until a publisher key
  is pinned, and no release needs a signing step.

### Changed

- **Truthful results:** a check that could not run reports `unverifiable`, never a pass; a review
  marked PASS-WITH-FIXES no longer counts as a plain pass; `HARNESS_TELEMETRY=off` stops all uploads.
- **Refusals name your controls first** (Art Studio Settings, then `.env`, then the `!` command).

### Fixed

- **Fewer false blocks:** read-only `grep`, `cat`, `ls`, `sed`, `sort`, brace paths, heredoc commit
  messages and `cd … &&` prefixes no longer trip the budget guard; harmful variants are still denied.
- A Python one-liner could delete a protected key file without being denied; it is denied again.
- Postcard and real-GPU perf scripts no longer run when merely imported.
- Eject no longer leaves a stray `.env.example` behind.

## v1.205.0 — 2026-12-16

Lessons from building a 3D web game, folded back into the harness: honest GPU numbers, visual QA by random camera views, a troubleshooting guide for distant 3D worlds, and screenshots that no longer flood the Art Studio Gallery.

### Added
- **Screenshots tag in the Art Studio Gallery:** captures from the harness's runners, and any `screenshots/` or `captures/` folder in your project, show under their own Screenshots tag. They never appear under All, In Game or any other tag, and they show even when the folder is gitignored. You can also filter for them from the chat.
- **Screenshot limit setting:** how many web captures are kept (default 200; 0, `off` or `all` keeps everything) is now one setting. Change it in Art Studio > Settings > Screenshots, or with `PLAYDREAMS_SCREENSHOT_RETENTION` in `.env`, which wins and is named on the page when it does.
- **Real-GPU performance check for web games (opt-in):** measures frame rate and frame pacing on your real GPU, refuses to report software-rendered fps as a performance number, and keeps two machines from measuring at once.
- **Postcard sampler:** seeded random camera views of a 3D world for visual QA, with an engine-neutral guide and a three.js kit.
- **Distance and atmosphere troubleshooting for 3D worlds:** maps symptoms such as a white dotted forest, a fog wall, LOD pops or mirror-flat water to the mechanisms to inspect.
- **Web testing guide:** the `__GAME_TEST__` hooks for gameplay tests, probe hooks, a dev tweak panel, and three.js notes on depth precision and shader prewarm.

### Changed
- **Web capture and smoke runs name the GPU adapter they used,** so a SwiftShader result is never mistaken for a real one, and capture output is bounded.

### Fixed
- **Art Studio Images page size check:** a size test that the v1.204.2 layout change had pushed over its limit passes again.

## v1.204.3 — 2026-12-16

The Images page shows an image's reference pictures again.

### Fixed
- **Reference buttons in the Images detail panel:** an image made from references now shows a small thumbnail button beside each reference parent; click it to open that reference full size. The buttons never appeared before because of a typo in the image-id check.

## v1.204.2 — 2026-12-16

Art Studio pages open faster: the layout and the chat appear first, then the images and characters fill in, and the Images grid loads small thumbnails instead of full images.

### Changed
- **Layout and chat first on every Art Studio page:** each page shows its layout, placeholders and the chat right away, and the chat connects without waiting for its history. Images load as you scroll to them, and 3D models start downloading once the chat is up. Layout and chat now show 40–60% sooner.
- **Images grid thumbnails:** grid tiles load 256 px thumbnails made and cached by the studio, and the full image loads only when you open one. For 12 images at 1024×1024 the grid now downloads 2.2 MB instead of 29.3 MB. A tile whose thumbnail can't be made shows the full image instead.

Restart the studio (or Claude Code) and open a fresh studio tab to get the changes.

## v1.204.1 — 2026-12-15

The Art Studio chat is back on every page, Jen's terminal opens again when her old conversation is gone, and the 3D character viewer can be resized.

### Fixed
- **Chat pane on every Art Studio page:** the chat disappeared after moving to another page or reloading, and the new Characters page never had it. The studio frame now loads the chat on every page, and a tab that can't connect says so and tells you to reload.
- **Jen's terminal opens:** reopening Jen no longer fails silently when Claude Code no longer has her saved conversation; she starts a fresh session and says so.

### Changed
- **Resizable 3D character viewer:** drag the right edge, bottom edge or corner to set its size; "Reset size" or a double-click on a handle restores the default. The default now fits the window, and your size is remembered in this browser.

After updating, restart the studio (or Claude Code) and open a fresh studio tab.

## v1.204.0 — 2026-12-15

Art Studio gets a 3D Character Studio, and the harness now accepts any Godot or Unity version at or above its minimum, including Godot 4.8 and future releases.

### Added
- **3D Character Studio in Art Studio:** a new Characters tab after Sprites. View and play a character's animations, face shapes and expressions, parts, rig and outfits in a 3D viewer, and keep its sources and revisions. "Set up viewer" downloads the viewer files once, with hash checks.
- **`char_` tools for agents:** 17 MCP tools work on the same characters as the tab. They stay out of the tool list until the project has a character, so projects that don't use Characters pay nothing in context. They appear after the next session or MCP restart.
- **Sketchfab as an asset source:** set `SKETCHFAB_API_KEY` in `.env` (the Keys page does it for you) and the two `char_sketchfab_*` tools appear. Without the key they stay hidden.
- **`/upgrade-engine`:** verifies a Godot version in your project (import, boot smoke, GUT) before recording it as tested for that project. Lowering a version needs an explicit `--downgrade`.
- **Per-screen UI pattern specs for Jen:** Jen studies a genre's reference screens and competitor screens into a checkable per-screen spec (layout, states, presentation), with a competitor-study board and a `patterns.md` template. Gate A can cite these specs.
- **UI done check:** decidable checks on a screen's spec, such as loading, empty and error states, one accent colour and one corner-radius scale, plus a list of the judged ones.

### Changed
- **Minimum engine versions, never a maximum:** Godot 4.6+, Unity 6+ and web Phaser 4+. Newer versions, new majors included, are accepted and labelled "untested" at session start and in `/game-status` until verified. Versions below the minimum (Godot 3.x, Unity 2022.3 and other year versions) are refused. The default stays Godot 4.7.
- **Your project's engine version is never lowered automatically:** the version in `project.godot` and the one your project recorded are kept in step, written all at once or not at all.
- **Visuals first for UI research:** UI or visuals based on other games, videos or images start from those sources' actual visuals; if none are found, the agent stops and says so.

### Fixed
- **`/setup-game` on web games:** setup no longer fails when engine detection has no exact version; it leaves the version out instead.
- **`/select-engine`** refuses up front instead of stopping halfway through a switch when a stored version is below the minimum.

## v1.203.0 — 2026-12-14

Every Codex model now works for reviews with no setup step, and `/orchestrator` reminds the main session exactly when to hand work to a subagent.

### Changed
- **Codex models are tiered by family:** Sol reviews like Opus, Terra like Sonnet, Astra like Fable, including future versions of each family. No per-model approval is needed.
- **Codex reviews never stop for setup:** if your saved reviewer is too weak for the work being reviewed, the review runs on the recommended model and says so in one line. Your saved choice is left as it is; `codex-review.mjs models accept` is now only a way to change the default. Naming a too-weak model with `--model` is still refused.
- **`/orchestrator` carries the delegation rule:** returning to orchestrator mode shows the rule for when to dispatch a subagent and when to work inline, kept word for word in step with the operating manual. Resetting the ownership track now actually runs when the command loads.

## v1.202.3 — 2026-12-14

Another harness-maintenance release: the release test suite no longer mistakes a long upgrade test for a hang. Nothing changes for your game or your workflow.

### Fixed
- **Long upgrade tests stay alive:** the rollback test now reports progress while it runs, so the suite's hang detector no longer stops it partway.

## v1.202.2 — 2026-12-14

A harness-maintenance release: the upgrade tests that guard every release no longer time out on a busy machine. Nothing changes for your game or your workflow.

### Fixed
- **Release upgrade tests on busy machines:** each upgrade scenario now has its own time limit and at most three run at once, so a slow neighbour no longer fails the whole batch.

## v1.202.1 — 2026-12-14

Fixes for v1.202.0's Gallery change and for Node 26. Nothing to do on your side.

### Fixed
- **Gallery scans in large projects:** the new .gitignore check no longer eats into the scan's time budget, so big projects finish their scan instead of stopping early.
- **Starred-art colour follows your theme:** the star used a fixed yellow; it now uses the theme's warning colour.
- **Test results on Node 26:** the harness test runner reads Node 26's new default output, so failing files are named again.
- **Clip import with ffmpeg 9.1:** the import check's sample clip works with the newest ffmpeg.

## v1.202.0 — 2026-12-13

The Art Studio Gallery shows your art again instead of thousands of agent screenshots, and every Claude model your agents dispatch now gets the prompting its vendor recommends.

### Added
- **Agent output filter:** images that git does not track and that have no recorded source (screenshots, comparison sheets and iterations agents leave behind) move out of All into a counted **Agent output** chip. Star one to bring it back.
- **Per-model prompting:** Sonnet, Haiku and Fable subagents now receive their model's published guidance automatically when they start (Sonnet and Haiku verbatim from Anthropic). Opus keeps its existing response-structure directive.

### Changed
- **The Gallery respects .gitignore:** gitignored folders are skipped on every engine, with no settings to maintain. `artStudio.respectGitignore: false` turns it off; `artStudio.gitignoredArt` keeps a gitignored art folder visible.
- **In Game means what the game uses:** on web, only a prototype's `public/`, `src/` and `assets/` count; on Unity, `Assets/` and `Packages/`. Godot is unchanged.
- **Reviews report everything:** the reviewer brief asks for every issue with its severity and confidence; filtering happens afterwards.

### Fixed
- **Release check on Node 26:** the pre-release check reads test results correctly again.

## v1.201.1 — 2026-12-11

Keys and Settings in the Art Studio are always editable now, and budget changes have a full record you can approve, decline or delete from Settings, the studio chat or the terminal.

### Added
- **Budget requests and history:** Settings lists each pending budget change (old → new value, spent so far, who asked, which agent filed it, when it expires) with **Approve**, **Decline** and **Delete**, plus a history of every change and decision. One pending request per limit; a new ask replaces the old one. See [Costs and budget](docs/costs-and-budget.md).
- **Budget in chat and the terminal:** pending requests and history show in the studio chat (Jen's session included) and with `budget.mjs list` / `budget.mjs history`. You can decide a request by typing in the studio chat, or in the terminal with a one-time code from the request's **Terminal code** button in Settings. See [Costs and budget](docs/costs-and-budget.md).

### Changed
- **Asking is never approving:** a request to raise a budget only files it, even if the message says "approved". Approval is always a separate action by you, and agents can't approve on your behalf.

### Fixed
- **Keys and Settings editable:** opening the studio any way (chat, Jen, the studio command) now lets you edit Keys and Settings; before, only `/playdreams-keys` did. Moving between pages or reloading keeps them editable.
- **Approve in Settings:** the Approve button on a budget request works again.

## v1.201.0 — 2026-12-10

The Art Studio now shows 3D models, Nano Banana 3 can cut out and analyse images, and Jen can run in her own terminal with live studio chat.

### Added
- **3D models in the Art Studio:** a new 3D tab between Images and Sprites shows `.glb`, `.gltf` and FBX files, with the same groups, stars, sources and trash as images. Rotate freely with the mouse; **T** turns textures off, **W** shows wireframe, **F** frames the model, **Space** plays animation. The viewer downloads once on first use, checked against a pinned hash. See [Art Studio](docs/art-studio.md).
- **Image analysis:** Nano Banana 3 makes cutouts from a text description, a box or a point, plus surface and depth maps, saved as children of the source image. Every call goes through the usual quote and approval. See [Art Studio](docs/art-studio.md).
- **Jen's own session:** Jen can run in a dedicated terminal and answer the studio chat live. Open, close, check and resume it from chat or the command line. See [Jen's studio session](docs/jen-studio-session.md).
- **Agent notes:** sessions can leave each other notes in the studio chat. They are always labelled as coming from an agent and never count as your approval.

### Changed
- **Telemetry report:** benchmark runs and test installs show as one row each, and worktrees report the project they belong to.
- **Studio answers:** when several sessions could answer a studio message, the first answer wins and a retry never posts twice.

### Fixed
- **3D safety:** models can't make the viewer fetch outside addresses, including through texture and geometry decoders.
- **Jen launch:** session IDs are validated before launch, so a malformed ID can't change Jen's permissions.

## v1.200.4 — 2026-12-09

The Art Studio can now star images and record where each image came from.

### Added
- **Starred images:** star any image from its card or detail view, or ask Jen in chat. Starred images get their own group next to the others, with a count, and stay in their usual group too. Stars are saved in the project. See [Art Studio](docs/art-studio.md).
- **Image sources:** every image shows where it came from, or "No source recorded". Set or change a source from the detail panel or in chat: screenshot from a build, cut out or cropped from another image, imported, hand-made, or other with a note. A cut-out links to its parent image, and the link shows in lineage both ways. A **No source** group finds the images still missing one.
- **Telemetry report date range:** `telemetry-report.mjs` and the telemetry dashboard take `--from` and `--to` (inclusive UTC days), and the central report has a Projects view.

### Changed
- **Automatic sources:** background removal now records the image it was made from. A rescan never overwrites a source you set.
- **Live updates from chat:** a star or source set from chat shows up at once in an open Gallery.

## v1.200.3 — 2026-12-09

Google's Nano Banana 3 joins the image models, with real transparent backgrounds and a 2K size. Every Google image now shows what it really costs.

### Added
- **Nano Banana 3:** a new Google image model you or Jen can pick. It isn't the default. Transparent art comes back as a real transparent PNG, with no colour-key cleanup. See [Art Studio](docs/art-studio.md).
- **2K size:** Nano Banana 3 offers 2K (2048×2048, 1664×2496, 2496×1664) at $0.0504 per image, next to 1K at $0.0336.
- **Prompting guidance:** Jen follows Google's own prompting advice for Nano Banana 3.

### Changed
- **Real Google costs:** quotes for all Google image models show one total that covers the image plus Google's input and thinking-token charges. After each image, you see what Google actually billed. See [Costs and budget](docs/costs-and-budget.md).
- **Same as original:** edits pick the smallest size that covers the source image, so a small image isn't billed at 2K.

### Fixed
- **Google size labels:** the other Google models now list the sizes Google actually returns for portrait and landscape (848×1264 and 1264×848).

## v1.200.2 — 2026-12-09

Updates now come from the repo you installed from. Installed v1.200.1? Run one command once, below.

### Fixed
- **Updates follow your repo:** a project installed from this repo updates from it. v1.200.1 pointed updates at an address that doesn't exist yet, so update checks failed.
- **Private-repo access:** while this repo is private, update checks use your GitHub login, the same access you cloned with.

### Installed v1.200.1? Do this once
In each game project, with a clean git tree, run:

`node .playdreams/scripts/update-harness.mjs --resolve --source=https://github.com/playdreams-org/playdreams-harness.git`

Then restart Claude Code. After that, `/update-playdreams-harness` finds new versions on its own.

## v1.200.1 — 2026-12-09

The first release of the public PlayDreams harness, under Apache 2.0. Paid art now needs a budget you set, you can approve generations from the terminal or the Art Studio, and every image model has a price. New here? Start with [Start making games](docs/start-making-games.md).

### First steps
- **Add your keys:** run `/playdreams-keys` to open the Keys page in the Art Studio, or edit `.env`.
- **Open the Art Studio alongside your session:** tell Claude "run art studio".
- **Set a budget before you generate art:** on the Art Studio Settings page (Budget fields), or ask Claude to file a budget request and approve it. See [Costs and budget](docs/costs-and-budget.md).

### Added
- **Approve spending where you are:** when a generation needs your OK, approve it in the terminal by typing `approve spend spa_<id>`, or on the card in the Art Studio. You are never sent to the studio just to approve.
- **Your daily limit is your pre-approval:** once you set a daily limit (`perDayUsd`), jobs that keep today's spend within it run without asking. Monthly, per-run and per-model caps still stop spending.
- **A Jen listener for the Art Studio:** opening the studio, or running `/playdreams-keys`, starts one Jen subagent that answers the studio chat. Claude checks for a live listener first, so you never get two.
- **Image sizes per model:** the studio lists every size the selected model supports, plus **Same as original** when you edit an image.
- **Licence files in your project:** installs now put the harness `LICENSE` and `NOTICE` under `.playdreams/`, next to the harness files they cover.

### Changed
- **No budget means no paid generation:** with no budget set, every paid job is refused with `BUDGET_NOT_SET` and a note on how to set one. Quotes and dry runs still work. A config that can't be read also stops spending.
- **Prices for every image model:** the models that had no price now have one, and the Art Studio and chat use the same price table. The default gpt-image-2.5-flare is now priced correctly: $0.013 at medium and $0.053 at high quality.
- **Docs:** corrections across the docs and licence notes.

### Fixed
- **Art Studio:** generating no longer fails with `UNPRICED_MODEL` when the same request works in chat. The studio only offers model, size and quality choices that have a price.

