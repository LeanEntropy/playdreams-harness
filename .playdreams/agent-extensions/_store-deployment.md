# App-store deployment (Google Play + Apple App Store)

Load-on-demand deep knowledge for the store **upload + metadata** layer. Engine-agnostic: it operates
on a compiled artifact (`.aab`/`.apk`, `.ipa`) — building the artifact is the engine's job
(`export-android.mjs` today). This layer covers listing text, marketing assets, ratings/privacy
surfaces, tracks, rollout, and submit-for-review. Built from the 2026-06 app-store deployment
automation research (Fastlane backbone, verified against Google Play + Apple primary sources).

## The release-verify gate (Android, fail-closed)

Every Play upload/bundle path in this file is gated by `.playdreams/var/state/release-verify.json` —
an append-only, hash-chained ledger written by `release-verify-record.mjs`, keyed by the artifact's
`artifactHash` (sha256). `store-deploy.mjs upload` and `store-deploy.mjs bundle` both consult it and
**fail closed**: absent, malformed, stale, or hash-mismatched evidence blocks the action; a
hand-shaped `ok:true` with no matching screenshot/logcat file is rejected (the verifier re-derives
the artifact hash + manifest digest from the file on disk at upload time). `internal` needs Tier 0
(the manifest gate, always) **+** Tier 1 (a passing `local-launch-smoke.mjs` launch+render record) or
a scoped, expiring, human-approved override that names it (`requirements`); `closed | open | production` additionally and always
require **Tier 3** (`humanVerifiedOnDevice`, corroborated by a hash-matched screenshot — never
override-substitutable), with a recorded farm run or Play pre-launch result counting as extra
real-device signal alongside it, and are reached either by **promote-by-versionCode**
(`--version-code N`, references an already-verified upload from an earlier track — no re-upload, no
`--artifact`; the recorded file must still be that exact build, else `artifact_replaced`; two builds with that code and no single recorded upload: `ambiguous_build`; an APK beside one AAB is not a second build, Google Play gets the AAB, unless `plan` finds the APK newer and from another commit: build the AAB again) or a **direct binary upload** (`--artifact …`) carrying full Tier 0 + Tier 1 + Tier 3
evidence hash-bound to that exact file. The manual/browser
bundle self-declares `NOT VERIFIED — DO NOT UPLOAD` in `CHECKLIST.md` / `bundle-report.json` until a
recorded human-on-device ack flips it — a human who uploads a `NOT VERIFIED` bundle by hand in the
console UI anyway is outside what any tool can block. This gate proves the artifact **launches and
renders**; it does not replace the listing/metadata checklists below. Full pyramid + defect catalogue:
`engines/godot/agent-extensions/_android-release-verification.md`.

**Precisely what "fail-closed" covers.** The guarantee above holds for the automated path —
`export-android.mjs --release`, which always scopes every tier gate (Tier 0's manifest check, Tier 0.5's
package audit) to the exported project explicitly — and for the evidence format itself (hash-bound to
the artifact, re-derived from the file on disk at upload time). It does **not**, by itself, protect a
tier CLI run **by hand** with its project-scoping flag left unset: some of the tier CLIs (`audit-package.mjs`
among them) accept the project directory as an optional flag and record by default, so running one
directly without that flag can produce a real, hash-bound PASS for the correct artifact while having
audited the wrong project — or none. That is a different failure from a hand-shaped record, and
"fail-closed" was never claiming to stop it. Run the tier CLIs through `export-android.mjs --release`,
not standalone, unless you have deliberately checked the flag. And by the release-verify gate's own
stated scope, none of this defends against a determined local operator deliberately fabricating a
hash-matching artifact — that is explicitly out of scope by design, not a gap in the guarantee.

## Publishing the LISTING is opt-in (a binary upload never carries it)

**The defect this closes:** `fastlane supply` uploads the ENTIRE local fastlane metadata tree as a side
effect of a binary upload, and **Play listing text and images are APP-LEVEL, not per-track**. So an
`internal`-track AAB upload silently republished unreviewed WIP screenshots onto the **production**
listing. It went unnoticed for days because nothing recorded what had been published, and the revert had
to be reconstructed from git history — one slot could never be established at all.

**The default is now binary-only, in three places at once** (fixing any one of them alone leaves a hole
— `store-deploy.mjs` never calls the generated lane, it spawns `supply` itself):

| Surface | What it does |
|---|---|
| `store-deploy.mjs upload` | emits `--skip_upload_{metadata,images,screenshots,changelogs} true` on **every** Play push (binary upload AND promotion), and `--skip_metadata/--skip_screenshots true` for Apple `deliver` |
| generated `fastlane/Supplyfile` | the same four flags `true` — read by the `supply` CLI, so a **hand-run** `supply` is safe too |
| generated `fastlane/Fastfile` | Play: two self-documenting lanes, `deploy` (**MODE: binary only**, flags set inline because the `upload_to_play_store` ACTION does not read config files) and `publish_listing` (**MODE: listing publish**). Every mutating lane runs inside `pd_with_release`: the person's typed release approval of a manifest of exactly that run (`store-deploy.mjs lane-approval`), replacing the old agent-passable `confirm:yes`. A binary lane first runs the checks of `upload` on its file and then sends the private copy that `lane-approval` returns (`lib/release-send.mjs`); an older Fastfile is refused as `outdated_fastfile`. iOS (`store-deploy-fastfile-ios.mjs`): `deploy`, `publish_listing` (pinned `submit_for_review: false`, `edit_live: false`), `verify_auth`, `verify_listing`, `screenshot_state` (read-only), `repair_screenshots` (identical-checksum duplicates only) and `beta` (internal after `verify-ipa.mjs`; external only for an opted-in project via `store-testflight.mjs`) |

**The opt-in path** — the only sanctioned way to push the listing:

```bash
node .playdreams/scripts/store-deploy.mjs upload --store play --release update --publish-metadata …
```

It flips all four flags to an **explicit `false`** (explicit in both directions), snapshots the
listing tree, and records the push. `upload` runs fastlane in an empty private folder and reads no
Supplyfile, Deliverfile, Appfile or fastlane variable. Never edit the Supplyfile to `false` to get the same effect — that
turns the default off permanently for every future upload.

`--skip_upload_changelogs true` is safe on both routes here because both name a version (`--aab` or
`--version_code`); the documented "Could not find release for version code ''" failure is the
metadata-ONLY case, which this tool does not drive through `supply` (see Gotchas below).

**Release notes only** — fix a changelog without touching the binary or the listing:

```bash
node .playdreams/scripts/store-deploy.mjs upload --store play --track internal --release-notes-only --version-code 42
```

Emits `--skip_upload_changelogs false`, the other three skips `true`, `--skip_upload_{apk,aab} true` and
`--version_code N` (naming the release is what avoids the empty-version failure). Play only; it refuses
`--artifact`, refuses `--publish-metadata`, and needs `--version-code`. It ships no binary, so the
release-verify gate does not apply; it IS a listing push, so it is fail-closed on the snapshot below.

## The publish ledger + before-push snapshot (Dani single-writes)

`publish-ledger.mjs` writes an **append-only** record of every store push under the release dir, which only
the release tool writes (moved from `var/dani/` by an update migration):

- `.playdreams/var/release/publish-ledger.jsonl` — **two rows per push**: a `publish` row written **before
  the spawn** (so an interrupted push is still on the record) carrying store, track, mode, `dryRun`, the
  artifact path + sha256 + versionCode, the **`publishMetadata` flag**, the exact command, the actor, the
  listing `treeHash` and a per-file hash of everything in scope; then a `result` row with the exit status,
  linked by `id`.
- `.playdreams/var/release/publish-snapshots/<id>/` — the before-push snapshot: `manifest.json` (every file
  with size + sha256) plus **verbatim copies of the text** (`text/…`). Images are recorded by hash and
  size only, never copied, so the snapshot stays committable.

**Fail-closed:** a `--publish-metadata` push **refuses to run without a captured snapshot**. A binary-only
push ships no listing bytes, so a failed snapshot is recorded and does not block it. A `--dry-run` resolves
the tree and its hash but writes no snapshot — it sends nothing.

**Honest scope:** the snapshot is of the **local tree about to be sent**, not a read of the live store
(that needs an API round-trip this deliberately does not make). What it gives you is exactly what was
sent, hashed — and for anything pushed through this tool before, the previous push's snapshot **is** the
prior store state. `lastMetadataPublish(root, store)` returns that row: the state to diff an unintended
overwrite against.

Both always resolve to the **repo root** (the nearest ancestor holding `.playdreams/config.json`), even
under `--project Game` — the listing tree is still read from `--metadata-root`, but the audit trail never
lands inside the game dir.

The ledger and snapshots are **committed** with the game (`var/dani/**` is not gitignored, unlike
`results/`) — an audit trail nobody can read is not an audit trail.

## IAP-from-Play-track (separate workstream from launch/render verification)

Google Play Billing serves real products only to an app installed **from a Play track** by a
**licensed tester**, with the products **created + active** in the Console. A sideloaded/self-signed
build returns *"item could not be found"* **by design** — that is expected, not a bug (check
`initConnection` in logcat; the Billing connection itself can be fine). Real IAP verification =
create the products in the Console → upload to an internal-testing track → install as a licensed
tester from that track → test the purchase flow. Do not chase this as a render/launch defect — it
lives entirely at the store boundary, not in `local-launch-smoke.mjs`'s scope.

## Three ways to publish (pick by what the box has)

The same prepared **bundle** feeds all three; only the last step differs. Tiers 2-3 need **NO API creds**.

| Tier | What it is | Needs | Use when |
|------|-----------|-------|----------|
| **1 — API (fastlane)** | headless `supply`/`deliver` upload | Ruby + fastlane + service-account JSON / ASC API key | you have store API creds and want a hands-off drive |
| **2 — browser-assisted** | a browser tool of your Codex drives the console using YOUR logged-in session | such a tool, logged into Play Console / ASC (no creds collected) | no API creds, but you're signed in and want it uploaded for you (you supervise) |
| **3 — manual bundle** | the harness assembles a publish-ready FOLDER; you upload by hand | nothing | no creds, no browser automation — full manual control |

The **`bundle` sub-command is the shared foundation** (below): Tier 3 IS the bundle; Tier 2 uploads the
bundle for you; Tier 1 can also consume it (paste-ready text/validated images) alongside the fastlane drive.
`preflight` reports which tiers are available and recommends one (Tier 1 if creds present, else Tier 2).

> **JS games (Phaser, three.js; Capacitor): Tier 3 only, and only Google Play.** The owner uploads them in
> the Play Console. Never offer or run Tier 1 or Tier 2 for one, also when Chrome is signed in and also
> when the user approves: `upload`, promotions and the generated lanes refuse it, and Tier 2 is the same
> upload by another route. `preflight` says `ownerUploads: true` and recommends `tier3-manual`. iOS
> goes through Capacitor on a Mac or a service such as GitHub Actions. Steps: the `web-release` skill, `docs/publishing.md`.

## The bundle (deterministic, credential-free foundation)

```bash
node .playdreams/scripts/store-deploy.mjs bundle --store play|apple --release new|update --project <game> [--out <dir>] [--artifact <path-to .aab/.ipa>]
```

Produces a publish-ready folder (default `store-bundle/<store>-<flow>/`) — never crashes on a missing piece;
whatever's absent is listed as a TODO.

**It empties `binary/`, `images/` and `listing/` first**, so no earlier or debug app lies beside the checked one.
It deletes only files that the last bundle wrote (`files` in `bundle-report.json`, by hash). Anything else is
moved to `<folder>-kept-<time>/` and named in `movedAside`: pictures a person dropped into a slot, texts edited
there. In a folder chosen with `--out`, anything else stops the command (`folder_refused`, exit 1) and nothing
changes. Links and junctions are never followed. The copied binary is compared with the checked hash.
`--dry-run` lists `wouldRemove` and `wouldMoveAside`. Contents:

- `binary/` — the compiled artifact copied in (`--artifact`), or `BINARY-TODO.txt` naming what to build (Android → `export-android.mjs`; iOS → a Mac-built `.ipa`).
- `listing/<locale>/<field>.txt` — one annotated file per field/locale (header `# App name — 7/30`), plus **`COPY-PASTE.md`**: every field labeled as the console names it, in console order, per locale, with char counts + over-limit flags.
- `images/<slot>/` — one labeled subfolder per image slot (empty if none provided), provided images copied in and validated, plus `IMAGES-README.md` stating each slot's exact requirement (size/format/alpha/count) and marking it present-correct / present-wrong-size / missing.
- `CHECKLIST.md` — the per-flow manual-upload order (binary → text → images → console-only steps → submit), including Data Safety / IARC / App Privacy / pricing as reminders.
- `bundle-report.json` — machine-readable: per-field char-limit status, per-image slot status, `artifact.present`, `ready`/`blocked`, `readyToUpload`, `consoleStepsRemaining`, and `files` (what bundle wrote, with hashes). Its paths are relative to the project.

### iOS screenshots MUST be genuine device captures

Apple rejects non-representative imagery. The Apple bundle's `IMAGES-README.md` says so prominently and
creates the exact device-class slots (6.9″, 6.5″ fallback, 13″ from `apple.json`). Screenshots must be **real
captures from an iOS device or the iOS Simulator running the game** — sRGB, no alpha, the exact device
resolution, no added marketing frames in the primary slots. Practical path for an engine game: run the game in
the iOS Simulator at the target device resolution and capture, or render at the exact device resolution and
export the PNG. Do **NOT** use fastlane `snapshot`/`screengrab` — they are XCUITest UI-test capture and don't
fit engine-rendered games; provide the frames directly and let `deliver`/the console only *upload* them.

## Tier 2 — browser-assisted upload (runtime procedure, driven by a browser tool)

Store-console DOM is too unstable to script in committed code, so Tier 2 is a **runtime procedure**, not
hardcoded selectors. **Not for JS games** (above). It makes **REAL changes to a live store listing** — the user SUPERVISES throughout.

1. **Build the bundle first** (`bundle`, above) — everything pasted/uploaded comes from it, so nothing is invented.
2. **Precondition:** ask the user to confirm they are **logged into the target console in that browser** (Google Play
   Console / App Store Connect) with their existing session. No credentials are collected or stored — Tier 2
   rides the browser session only.
3. **Look for a browser tool** in this session. The harness brings none. If there is none, say so and use Tier 3. Work in a **NEW tab**.
4. Navigate to the app's listing / release page for the target store.
5. Following the bundle's **`CHECKLIST.md`**, in order: upload the binary from `binary/`, paste each text field
   from `COPY-PASTE.md` into the box the console names, and upload the validated images from `images/`.

**Guardrails (spell these out to the user, and honor them):**

> - This makes REAL changes to a live store listing — the **user SUPERVISES**; you drive, they watch.
> - **NEVER** trigger a `confirm`/`alert`/browser dialog; if one appears, stop and hand control back.
> - **PAUSE for explicit user confirmation before the final Submit / Publish / Send-for-review** — never click it yourself.
> - If the DOM or flow doesn't match expectations, **STOP and ask** rather than guessing or clicking blindly.
> - **Prefer the bundle's copy-paste text and validated images** — do not invent listing text or substitute assets.
> - Tier 2 needs **NO API creds** — only a logged-in browser. Collect/store no credentials.

## The stack

**Fastlane is the single backbone for BOTH stores** (one Ruby runtime next to the Node harness):

- **Play:** `supply` — upload `.aab`/`.apk`, listing text, images, track assignment, staged rollout, release notes.
- **Apple:** `deliver` — metadata, screenshots, app-preview video; `pilot` (`upload_to_testflight`) — TestFlight, internal by default; external TestFlight only for a project that opted in (`release.ios.testflightExternal: true`), through `store-testflight.mjs`; `precheck` — pre-submit validation. App Store submission stays manual.

The tradeoff is that one Ruby runtime. The alternative (direct Node clients — `googleapis` for Play +
a hand-written App Store Connect client for Apple) keeps everything in-Node but you own the Apple
chunked-screenshot upload + `reviewSubmissions` flow yourself. Fastlane wins on "fewest systems that
reliably cover both stores." **Do NOT use fastlane's screenshot *capture* tools** (`snapshot`,
`screengrab`) — they drive device UI tests; a game engine renders store-spec screenshots directly at
the exact pixel size and hands the PNGs to `deliver`/`supply` for *upload* (use `frameit` only for
device frames + captions).

**Hard external constraint (no stack removes it):** building/signing a real `.ipa` needs **macOS +
Xcode**. Windows/Godot/Unity can export an Xcode project but cannot compile/sign it headlessly. `.ipa`
*upload* can run off-Mac (Apple's Transporter); `.ipa` *creation* cannot. A Mac or the GitHub workflow is
recommended: a real upload from Windows was never tested. It needs `AppStoreInfo.plist` beside the
`.ipa`, Transporter and fastlane 2.230.0 or newer. `store-deploy.mjs` says in `notice` (a lane: in its
approval question) what is missing and whether fastlane may delete the person's Apple keys. **Show the
person that text before they approve; it is their decision.** Android + web are Windows-headless today.

## Ruby + Fastlane guardrails (the settled decision)

**Decision:** automated Play uploads run **Ruby + Fastlane** through `store-deploy.mjs upload` (Tier 1) —
**NOT** a Node / `googleapis` uploader. Reasoning:

- **iOS forces Ruby+Fastlane anyway** (`deliver` / `pilot`), so a Node Android path would be a *second*,
  permanent codepath that only dodges a dependency the harness already cannot avoid.
- The `store-deploy` fastlane wrapper is **already built and tested** (`supply` for Play, `deliver` for Apple).
- **Releases are infrequent** — a bespoke uploader's payoff doesn't cover a second codebase to maintain.

A narrow (~1-day) **`googleapis` Node AAB-uploader is held as a documented contingency ONLY** — build it
**only on evidence of chronic Ruby-on-Windows pain**, never preemptively.

### Setup guardrails (all platforms)

- **Install Ruby + Bundler + Fastlane** (once per box):
  - **Windows:** `winget install RubyInstallerTeam.Ruby.3.3` (or `choco install ruby`), then `gem install bundler`.
  - **macOS:** `brew install rbenv ruby-build` → `rbenv install 3.3.x` → `rbenv global 3.3.x` (or system Ruby + `gem install bundler`). Fastlane is the native, smooth path here.
  - **Linux:** `rbenv` (rbenv + ruby-build) or the distro Ruby (`apt install ruby-full`), then `gem install bundler`. Also native + smooth.
- **Pin the Ruby version** with a `.ruby-version` file at the project root (rbenv/chruby read it) so every box + CI resolves the same interpreter.
- **Always `bundle exec fastlane`** (never bare `fastlane`) so the locked gem versions run. `store-deploy.mjs upload` does this automatically whenever a `Gemfile` exists — `init` scaffolds one pinning `gem "fastlane"` (2.227.0 at authoring time; bump deliberately).
- **Commit `Gemfile.lock`.** The `Gemfile` states intent; the committed lock pins the EXACT resolved build — that is what makes an upload reproducible across machines. Run `bundle install` once to generate it.
- Check readiness any time: `node .playdreams/scripts/android-doctor.mjs` reports Ruby / Bundler / fastlane present-absent (informational — never blocks a build). A `ruby_missing` / `bundler_missing` / `fastlane_missing` status from `store-deploy upload` points at the piece to install.

### Make CI the canonical Android upload path (when the dev box is Windows)

**Ruby-on-Windows is the finicky case** — gem / PATH / Bundler drift recurs there. On **macOS/Linux,
running Fastlane locally is native and smooth, and a local dev box is perfectly authoritative.** So: if the
authoring box is **Windows**, make a **Linux CI runner the canonical Android upload path as soon as CI
exists** — the Windows box is then a convenience, not authoritative. If you author on macOS/Linux, a local
`bundle exec fastlane` drive is fine and authoritative; CI stays nice-to-have, not a correctness fix.

## The tooling

- `.playdreams/scripts/store-deploy.mjs` — the orchestrator. `preflight` (fastlane/ruby/creds present? +
  which tiers are available), `init` (scaffold `fastlane/` into a project, idempotent), `validate`
  (checklist-as-gate against the specs), `bundle` (the credential-free publish-ready folder — above),
  `upload --store play|apple --release new|update` (Tier 1). JSON to stdout; degrades with
  `ruby_missing`/`fastlane_missing`/`credentials_missing` (never a false success). `init` also scaffolds
  a **`fastlane/Supplyfile`** (Play) so a fresh project is safe before anyone types a command. Pure
  bundle-content logic lives in `store-bundle.mjs` (colocated tests).
- `.playdreams/scripts/publish-ledger.mjs` — the append-only publish ledger + before-push listing
  snapshot every `upload` writes (above). `readLedger(root)` / `lastMetadataPublish(root, store)`.
- `.playdreams/scripts/marketing-shots.mjs` — store-image production (`plan`/`capture`/`derive`/`place`/`check`):
  store-dim engine captures + icon/feature-graphic derivation, normalized (no-alpha, exact dims) into the fastlane tree
  `validate` reads. Dani's `store-image-production` skill drives it.
- `.playdreams/store-specs/{play,apple}.json` — machine-readable field/asset/console specs `validate` consumes.
- **Apple rules in `validate`** (`store-spec-apple.mjs`, appended to the checklist for `--store apple`):
  - `keywords` — per locale: no whitespace next to a comma or at either end (spaces inside a phrase
    like `brain training` are fine), no empty term, no duplicate (case-insensitive), no term already
    in that locale's name or subtitle (plural `s` folded). These show as `fail` but do not block —
    keywords is an optional field. A plural term only warns. Chars left of the 100 budget are reported.
  - `appLevel` — **blocks** unless `copyright.txt`, `primary_category.txt` and
    `review_information/{email_address,first_name,last_name,phone_number,notes}.txt` exist under
    `fastlane/metadata/` (the root, not a locale folder).
  - `pngInfo` reads an RGB/palette PNG carrying a `tRNS` chunk (before `IDAT`) as having alpha, so
    every no-alpha slot (both stores) now catches that form of transparency too.
- **Claim tracing in `validate`** (`store-claims.mjs`, item `storeClaims`, both stores, **blocks**):
  every bullet line of the en-* long description (Play `full_description`; Apple `description` +
  `promotional_text`) must name a feature from `docs/GDD.md` / `docs/features/*.md` (headings, bold
  labels, feature-table cells, `**Aliases:** a, b` lines; nothing under "Out of scope"), or be generic
  marketing words. Each unmatched claim is listed with `file:line` and its fix: an alias in the feature
  doc (Civi's), a phrase in `.playdreams/var/dani/claim-allowlist.txt`, or remove the claim. No GDD →
  a `manual` reminder (unverifiable), never a pass. **It guards listing copy, so it blocks only
  what sends listing text:** `upload --publish-metadata` on either store (`claims_blocked`) and
  `bundle` (the Tier 2/3 report and CHECKLIST.md show it blocked). Binary-only uploads, promotions,
  TestFlight (`--testflight`, needs `--artifact`, never with `--submit`; or `store-testflight.mjs`) and `--release-notes-only` send no description
  and are exempt.
- **Apple listing push:** `upload --store apple --publish-metadata` takes `--app-version x.y.z`,
  `--skip-screenshots` and `--overwrite-screenshots` (deletes Apple's copies first; only honoured when
  screenshots are being pushed). `--overwrite_screenshots false` is passed explicitly otherwise. In CI
  this runs from the scaffolded listing workflow (`ios-ci-init.mjs --workflow listing`, `_ios-export.md`).
- Verify before commit/submit: Play `supply --validate_only` (or `edits.validate`); Apple `precheck` +
  `deliver --verify_only`. Non-zero is a hard stop, same as boot-smoke.

```bash
node .playdreams/scripts/store-deploy.mjs preflight --project <game>
node .playdreams/scripts/store-deploy.mjs init --store play --project <game>
node .playdreams/scripts/store-deploy.mjs validate --store play --release update --project <game>
node .playdreams/scripts/store-deploy.mjs upload --store play --release update --track internal --rollout 0.1 --project <game>
# binary only ↑ — add --publish-metadata ONLY when you mean to overwrite the live listing
```

## Auth (Tier 1 ONLY — secrets NEVER committed; `.env` or the publisher file, like the keystore vars)

**These credentials are for Tier 1 (headless fastlane) only.** Tiers 2 (browser-assisted) and 3 (manual
bundle) need NONE — Tier 2 rides a logged-in browser session, Tier 3 is fully manual.

**Google Play — service-account JSON** (non-interactive, no 2FA). Cloud service account → download JSON
→ grant it access in Play Console (Users & permissions / API access) → scope `androidpublisher`. This
is the **upload-time** credential (authenticates `supply`); it is SEPARATE from the **build-time**
upload keystore (`GODOT_ANDROID_KEYSTORE_RELEASE_*`, which signs the AAB — see `_android-export.md`).

```
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=C:/secure/play-sa.json   # PATH, not contents
GOOGLE_PLAY_PACKAGE_NAME=dev.playdreams.<game>
```

**Apple — App Store Connect API key** (`.p8` + Key ID + Issuer ID; ES256 JWT per request). API-key auth
**bypasses the Apple-ID 2FA** interactive tools trigger — the key enabler for headless Apple. Use an
Admin / App Manager key for full metadata + submit.

```
APPLE_ASC_KEY_ID=XXXXXXXXXX
APPLE_ASC_ISSUER_ID=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
APPLE_ASC_KEY_P8=C:/secure/AuthKey_XXXXXXXXXX.p8          # PATH, not contents
APPLE_APP_BUNDLE_ID=dev.playdreams.<game>
APPLE_TEAM_ID=XXXXXXXXXX                                   # optional
```

The `.p8` and service-account JSON live outside the repo; `.gitignore` covers `*.p8` and the keystore material.

**Where each key lives.** Account credentials (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `APPLE_ASC_*`,
`APPLE_TEAM_ID`) are **publisher** keys: they may move to the studio's publisher file named by
`PUBLISHER_ENV_FILE` and are shared by every game. `GOOGLE_PLAY_PACKAGE_NAME` / `APPLE_APP_BUNDLE_ID`
are **project** keys and stay in the game's `.env`. `store-deploy` hands fastlane exactly the keys it
needs; every other secret is scrubbed from the child. Old names (`ASC_KEY_ID`, `PLAY_PACKAGE_NAME`,
`IOS_BUNDLE_ID`) still work, with a warning.

**CI.** CI reads no env file, only the workflow's secrets. Publisher keys go in **GitHub organization
secrets** (visibility "selected repositories"): `APPLE_ASC_KEY_ID`, `APPLE_ASC_ISSUER_ID`,
`APPLE_ASC_KEY_P8_BASE64`, `APPLE_TEAM_ID`, `IOS_DIST_P12_BASE64`, `IOS_DIST_P12_PASSWORD`,
`SLACK_BOT_TOKEN`, and a base64 Play service account when a Play workflow exists. Project keys go in
**repository secrets**: `IOS_PROFILE_BASE64`, `GOOGLE_SERVICE_INFO_PLIST_BASE64`,
`GAMEANALYTICS_IOS_SECRETS_TRES_BASE64`, the Android upload keystore. On GitHub Free, private repos
cannot read organization secrets: set the publisher names per repo instead. Full detail:
`_env-config.md` § CI.

## The line: first-submission vs update

The harness will mostly do **UPDATES, which are highly automatable**. **First submission is mostly
manual, once per app** (neither store's API can create the app record).

| | Google Play | Apple App Store |
|---|---|---|
| First submission | mostly manual (app shell, Data Safety, content rating, pricing, signing) — once | mostly manual (bundle ID, app record, agreements/tax/banking, first declarations) — once; + a Mac to build |
| Version update | fully automatable (build, metadata, images, staged rollout); light/auto review | automatable to *submit* (build, metadata, screenshots, submit); **human review gates publish**; phased release |
| 2FA avoided by | service-account JSON | ASC API key (`.p8`) |

---

## CHECKLIST — Google Play, NEW app submission

Manual, in the Play Console (no API) / keytool, do ONCE before the automated steps:
- [ ] Play Developer account ($25 one-time); **create the app record** (no create API).
- [ ] **Play App Signing enrollment** (let Google hold the app key; you sign uploads with your own **upload key**).
- [ ] **Generate the upload keystore** (`keytool`, RSA 2048, ~10000-day validity), keep the `.jks` OUTSIDE the repo, set `GODOT_ANDROID_KEYSTORE_RELEASE_{PATH,USER,PASSWORD}` in `.env` (gitignored). Godot signs the AAB with it — see `engines/godot/agent-extensions/_android-export.md`.
- [ ] **Data Safety form** (console / CSV import — no official API [X] automatable).
- [ ] **Content rating** (IARC questionnaire — console only). Target audience / ads / news / category declarations.
- [ ] **App details:** default language + contact email/phone/website (`edits.details` API surface; `supply` does not manage it from metadata by default — set in console or a custom `edits.details` call).
- [ ] Pricing & countries. **Create + link the service account** (Google Cloud → JSON key → grant access in Play Console); set `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` (path) + `GOOGLE_PLAY_PACKAGE_NAME` in `.env`.
- [ ] **Upload the first AAB by hand** (the API needs the package to already have a release before `supply` can drive it).

Automatable (`supply`, once the shell + first release exist) — validate then commit:
- [ ] **Build:** `node .playdreams/scripts/export-android.mjs --release` → a signed `.aab` (upload keystore), then upload it (`edits.bundles.upload`) to a track (`internal`→`production`).
- [ ] **Title** ≤30, **Short description** ≤80, **Full description** ≤4000 — per locale (`edits.listings`).
- [ ] **Icon** 512×512 32-bit PNG (alpha OK). **Feature graphic** 1024×500 JPG/24-bit PNG **no alpha**.
- [ ] **Phone screenshots** 2–8, JPEG/24-bit PNG no-alpha, min side 320px, max 3840px, aspect ≤2:1 — real renders.
- [ ] 7-inch / 10-inch tablet screenshots (required for tablet quality tier).
- [ ] Release notes per locale (`changelogs/<versionCode>.txt`, ~500 chars [verify]). Promo video = a YouTube URL.
- [ ] `supply --validate_only` green → commit → **staged rollout** `userFraction` 0.1, promote to 1.0 on a clean window.

## CHECKLIST — Google Play, app UPDATE (fully automatable)

- [ ] New `.aab` to a track (`supply --aab … --track …`).
- [ ] Listing text / images changed as needed (same fields + limits as above).
- [ ] Changelog for the new `versionCode`.
- [ ] `--validate_only` green → commit → **staged rollout** `userFraction` (0.1 default) → halt/promote.
- [ ] Update Data Safety / content rating in-console **only if data practices or content changed** (no API).
- [ ] App details (default language, contact email/phone/website — `edits.details`): revisit **only if** they changed.

---

## CHECKLIST — Apple App Store, NEW app submission

Manual, once (ASC UI / Developer portal — no API for these):
- [ ] Apple Developer Program enrollment ($99/yr); accept **Agreements** + complete **Tax & Banking**.
- [ ] Register the **bundle ID**; **create the app record** (no `POST /v1/apps`).
- [ ] First **export-compliance** answer (`ITSAppUsesNonExemptEncryption` in `Info.plist` avoids the per-build prompt).
- [ ] **App Privacy "nutrition labels"** — Spaceship / web-session or console; the **API key CANNOT set them** [X].
- [ ] A **Mac + Xcode** to build/sign the `.ipa`.

Automatable (`deliver`/`pilot`, ASC API key) — `precheck` + `--verify_only` before submit:
- [ ] **Build:** upload `.ipa` (altool / Transporter / iTMSTransporter). Build processing is **async** — poll `builds` until processed, then select it.
- [ ] **Name** ≤30, **Subtitle** ≤30 (`appInfoLocalizations`); **Description** ≤4000, **Keywords** ≤100, **Promotional text** ≤170 (`appStoreVersionLocalizations`) — per locale. *(All Apple char limits [verify] — not cited in the research.)*
- [ ] **Support URL** (required), **Marketing URL** (optional), **Privacy-policy URL** (required, `appInfoLocalizations`).
- [ ] **App icon** 1024×1024 opaque PNG **no alpha** — ships **in the binary's asset catalog** (`ios-marketing`), NOT an ASC upload; missing → ITMS-90704.
- [ ] **Screenshots** (reserve→chunked upload→commit w/ MD5): **iPhone 6.9″** (accepts 1320×2868 / 1290×2796 / 1260×2736 — **capture at 1320×2868**) + **iPad 13″** (accepts 2064×2752 / 2048×2732 — **capture at 2064×2752**), 1–10 per locale; smaller classes auto-scale. The per-slot `captureSize` in `store-specs/apple.json` is the single source of truth for what the tooling shoots; `sizes` is only the accepted set. Screenshot sRGB/no-alpha is best-practice, not a cited rule [verify].
- [ ] **App preview video** (optional): `.mov`/`.mp4`/`.m4v`, 15–30 s, ≤500 MB, ≤30 fps, ≤3 per locale, stereo audio; real footage.
- [ ] **Age/content rating** — settable via API (`ageRatingDeclarations` PATCH). **Pricing** — `appPriceSchedules`.
- [ ] TestFlight internal build first (`pilot`), then **submit for review** (`reviewSubmissions` + `reviewSubmissionItems` — the old `appStoreVersionSubmissions` was removed in API 4.0).
- [ ] **Phased release** (7-day, `appStoreVersions releaseType`). **Human App Review gates publish — cannot be automated.**

## CHECKLIST — Apple App Store, app UPDATE

- [ ] New version (`appStoreVersions`); upload `.ipa`; **poll `builds`** until processed; select it.
- [ ] Metadata / **What's New** (`whatsNew`, ≤4000 [verify]) per locale; screenshots if the UI changed.
- [ ] Update **App Privacy** labels in-console only if data use changed (API key can't) [X].
- [ ] `precheck` + `deliver --verify_only` green → **submit for review** → phased release → **wait on human review**.

---

## Gotchas

- **Human App Review (Apple)** applies to every update — build the flow to *submit and report status*, never assume publish.
- **Async Apple build processing** — an uploaded `.ipa` isn't immediately attachable; poll `builds` (minutes) with backoff.
- **Screenshot rejection** for wrong pixel dims, alpha, or non-representative imagery. Validate sizes before upload; gameplay shots must be real renders. AI-generated icons/feature-graphics/captions are fine as long as they depict the real app.
- **Neither API creates an app.** First app shell is manual on both stores.
- **Apple 2.1 "Information Needed / limited review history" is boilerplate for a new developer, not a
  bug finding.** Expect it on a first submission. Answer with a reply kit (the director sends it; Dani
  drafts): **(1)** the reply answering each numbered point — purpose and audience, setup (state "no
  account, no login" explicitly), external services, and the things that are absent (no UGC, no
  accounts, no regulated content, works the same in all regions except where consent is region-gated)
  — silence is not an answer; **(2)** a compact **App Review Notes** text kept in
  `fastlane/metadata/ios/review_information/notes.txt` and reused on every later submission; **(3)** a
  **screen-recording shot list**: physical device on the build under review installed via TestFlight
  (the simulator has no live StoreKit or ATT), recording started before a cold launch, consent/ATT
  prompts on camera, the core loop, then the IAP path to the StoreKit sheet; **(4)** an
  **external-services list verified from code and config** (ad SDK, consent, ATT, IAP, analytics,
  crash reporting), never from a prior draft. If the IAP entry is store-gated and does not appear in
  the recording, **do not resubmit** — StoreKit is not registering. **False claims arrive in
  families:** one wrong fact (e.g. an ad format the app does not serve) replicates into the reply, the
  Notes and the evidence table, so a correction sweeps every surface.
- **Play Data Safety + IARC rating** and **Apple App Privacy labels** stay human/console-maintained — automation can only *remind*.
- **Rate limits / idempotency.** Play edits are transactional (safe). ASC has rate limits — retry with backoff; re-running a publish must reuse the same version, not create duplicates.
- **[verify] tail** (confirm before relying on): Apple field char limits; Apple screenshot color-space/no-alpha mandate; Play `changelog` 500-char + "~200k queries/day" figures; whether an API-key `appDataUsages` flow has since shipped (today: no); `edits.countryavailability` write capability.

### Play + fastlane operational facts (correct-but-non-obvious)

Field-verified mechanics of `supply` / the AndroidPublisher `edits.*` API — none is a bug; each is how the API behaves.

- **`--skip_upload_changelogs true` still resolves a changelog.** `supply` with that flag still tries to find a release on the empty default/production track and errors (`Could not find release for version code '' to update changelog`). To push **listing TEXT only**, call the AndroidPublisher `edits.listings.update` API directly instead — surgical, touches no track / release / changelog.
- **Never-published apps force `changesNotSentForReview`.** For an app that has never published, the API mandates `changesNotSentForReview` ("Changes are sent for review automatically") — this is required, not a failure, and it does **not** publish the app or change release status. fastlane's `rescue_changes_not_sent_for_review` retries with the param omitted.
- **Target the track the draft already lives on.** Inspect the app's existing tracks/releases FIRST, then target the track the user's draft is on. Upload as `release_status=draft` unless told otherwise; for internal-testing tracks, `completed` is acceptable (lenient gates).
- **Add a versionCode to another track WITHOUT re-uploading the AAB** via `edits.tracks.update` (`versionCodes:[N]`) — re-uploading the same versionCode is rejected.
- **Run `supply` from the repo root** (`--project .`): the fastlane metadata/images tree lives at the repo root, not under the game subdir.
- **`--validate_only` / `edits.validate` before every real commit** — a real auth round-trip with no side effects.
- **Scope every push with the right `--skip_upload_*` combination** — images-only, text-only, and AAB-only pushes each need their own skip flags so a scoped push never clobbers the user's other fields. `store-deploy.mjs` now emits the AAB-only combination by default; see **Publishing the LISTING is opt-in** above.
- **Listing text and images are APP-LEVEL, not per-track.** There is no such thing as "internal-track screenshots" — a metadata push from an internal-track upload lands on the production listing. This is the single fact behind the safe default.
