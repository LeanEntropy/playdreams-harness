# iOS export and TestFlight (Godot, via CI)

How a Godot project ships to iOS through this harness. Sibling of `_android-export.md`, but the shape
is different and the difference is the point: **the harness scaffolds a workflow the project owns and
runs. It does not run the iOS pipeline, and it never holds an Apple credential.**

Read this before scaffolding, and read **Verification posture** before treating a TestFlight build as
verified — it is not.

## Why CI, and why two stages

**Godot cannot produce an `.ipa`.** Its `.xcarchive` codepath is compiled out of non-macOS editor
builds. `godot --export-release` with `application/export_project_only=true` emits an unsigned **Xcode
project**; `xcodebuild archive` + `-exportArchive` turns that into a signed `.ipa`. That is an engine
constraint, not a project preference, and stage 2 is macOS-only.

So a developer on Windows or Linux — the normal case here — cannot build iOS locally at all. A macOS
runner is not a convenience, it is the only route. (Android is the reverse: it builds fine locally, so
the harness ships `export-android.mjs` and no Android CI.)

## Scaffold it

```bash
node .playdreams/scripts/ios-ci-init.mjs --godot-version 4.7.2
#   → .github/workflows/ios-testflight.yml   (+ the seven `gh secret set` commands to run yourself)
node .playdreams/scripts/ios-ci-init.mjs --dry-run --godot-version 4.7.2   # print, write nothing
node .playdreams/scripts/ios-ci-init.mjs --workflow listing
#   → .github/workflows/ios-listing.yml   (+ the three App Store Connect key `gh secret set` commands)
```

**The listing workflow** (`--workflow listing`) pushes the App Store listing — metadata and
screenshots — from CI, where the API key lives. It builds and signs nothing, so it runs on ubuntu and
pins no Godot version. Dispatched by hand with `app_version` (required, no default) and a `mode`:

| mode | does | writes to App Store Connect |
|------|------|------|
| `verify` (default) | `store-deploy.mjs validate` + `fastlane ios verify_listing` (key reaches the app) | nothing |
| `inspect` | `screenshot_state`: each set's assets, delivery state, checksum vs the local file | nothing |
| `repair` | `repair_screenshots`: deletes byte-identical duplicate screenshots, reorders sets | deletes duplicates |
| `publish` | `store-deploy.mjs upload --store apple --publish-metadata --app-version …` | metadata, screenshots |

**The release approval is a protected GitHub Environment.** The job runs in `environment:
store-release`; create it under Settings > Environments with **Required reviewers**. The reviewer's
click is what `store-deploy.mjs` and the Fastfile lanes accept as the person's approval
(`lib/release-gate.mjs` `ciDispatch`), and only when `GITHUB_RUN_ID`, `GITHUB_ACTOR` and
`PLAYDREAMS_RELEASE_ENVIRONMENT=store-release` are all set. A run without the environment refuses
with `ci_unprotected`; rename it in the template only together with `PROTECTED_RELEASE_ENVIRONMENTS`.

`repair` and `publish` refuse unless the `confirm` input reads exactly **`PUBLISH LISTING`** — the
guard is the first step after checkout, before any toolchain or key. `validate` blocks in every mode.
`include_screenshots: false` adds `--skip-screenshots`; `overwrite_screenshots: true` adds
`--overwrite-screenshots` (deletes Apple's copies first). Publish runs through `store-deploy.mjs`, not
the lane, so the listing snapshot and the publish-ledger line are written first. After publish or
repair, `screenshot_state` runs with `always()`. The artifact **`ios-listing-record`** keeps
`fastlane/report.xml` on failure and, after a publish, `.playdreams/var/release/publish-snapshots/` and
`publish-ledger.jsonl`. Prerequisites: `Gemfile` + `fastlane/` from `store-deploy.mjs init --store
apple`. `ios-ci-init` refuses when another workflow already runs `publish_listing` or
`verify_listing` (comments do not count), and names it.

Reads the committed iOS export preset, `project.godot` and `config.gameDir`; fills the workflow's
placeholders; prints the secrets you must set. **It never sees a credential value** — there is no flag
that would let it.

**Prerequisite:** the installed `.gitignore` must already carry the Apple credential patterns
(`*.p8`, `*.p12`, `*.cer`, `*.mobileprovision`, …), and `install()` reports a credential that is
already tracked. That shipped first, on purpose: scaffolding CI for a repo that already tracks a key
is how a key gets a wider blast radius. If your `.gitignore` predates it, update the harness first.

**Scaffold-and-own.** The emitted workflow is yours from the moment it is written. The updater does
not manage it and will not overwrite it (`--force` replaces it and loses your edits). Pinned Godot
versions, Xcode runner-image drift and Apple's tooling all move underneath a template the harness
cannot test end to end, so "kept in sync" would be a promise nothing can keep.

`ios-ci-init` **refuses rather than guesses**: two iOS presets (pass `--preset`), an empty bundle id, or
a Godot version with no patch component (pass `--godot-version 4.7.2`). The download URL and the export
template directory name are both exact — an assumed `.0` downloads a real engine and exports against
templates the project does not match, which is a wrong build rather than an error.

## The credential boundary

**One line: the harness ships the pipeline and the checklist; the project holds the credential, in
GitHub secrets, and no harness script ever reads, decodes, prints, or transits one.**

Committed project source — versioned, reviewed, no secret in it: **bundle id, display name,
orientation, icons, `export_presets.cfg`, the workflow itself.**

Never committed, set as GitHub secrets by you. **Org** = a GitHub organization secret shared by every
game repo (visibility "selected repositories"); **repo** = a repository secret of this game.
`ios-ci-init.mjs` prints the matching `gh secret set` commands. On GitHub Free, private repos cannot
read organization secrets: set the org names as repository secrets instead (`_env-config.md` § CI).

| Secret | What | Scope | Level |
|---|---|---|---|
| `APPLE_TEAM_ID` | 10-char team id (public identifier, not a credential) | one Apple team | org |
| `IOS_DIST_P12_BASE64` | Apple Distribution certificate + private key | per studio | org |
| `IOS_DIST_P12_PASSWORD` | that `.p12`'s export password | per studio | org |
| `IOS_PROFILE_BASE64` | App Store provisioning profile | **per bundle id — not reusable** | repo |
| `APPLE_ASC_KEY_ID` / `APPLE_ASC_ISSUER_ID` / `APPLE_ASC_KEY_P8_BASE64` | App Store Connect API key | one Apple account — **full-account: it can ship builds, edit listings and manage users for every app under that issuer** | org |

Hygiene the workflow keeps, and that you should keep if you edit it:

- Secrets decode into `$RUNNER_TEMP` / the runner's `$HOME`, **never the checkout** (paths are written
  out in full so a reader can see where a key lands without tracing a variable).
- The profile gets a `security cms -D` parse check **before** use — a truncated secret otherwise
  surfaces 15 minutes later as an unrelated codesign error.
- **Manual signing into a temporary keychain**, never automatic. An ephemeral runner has no persistent
  keychain, so automatic signing mints a fresh certificate every run and eventually exhausts the
  account's certificate cap. The `CODE_SIGN_STYLE=Manual` xcargs override is Godot-generic: Godot's
  regenerated `.pbxproj` writes `Automatic` whenever the preset's profile specifier is empty, and it
  always is, because that value is account-coupled and therefore never committed.
- The profile is written to **both** the legacy and the Xcode-16+ directory — which one is consulted
  depends on how the selected Xcode resolves.
- Cleanup is `if: always()` and is **ordered before any log upload**, so a private key cannot be
  carried off in an artifact. The `.ipa` is never uploaded as a workflow artifact; logs only, only on
  failure.
- An App Store Connect **API key**, not an Apple ID — interactive 2FA is unanswerable on a runner.

**Names.** The harness uses `APPLE_ASC_KEY_ID`, `APPLE_ASC_ISSUER_ID` and
`APPLE_ASC_KEY_P8_BASE64` in CI and `APPLE_ASC_KEY_P8` (a path) locally. The older `ASC_*` names are
accepted indefinitely as deprecated aliases: locally through the resolver, in CI through the
workflow's `||` fallback, which warns.

## Verification posture

**A build that produced an `.ipa` is not a build that renders.** The harness asserts Tier 0 for iOS and
nothing above it. This is the honest map against the Android tiers:

| Android tier | iOS | Status |
|---|---|---|
| **Tier 0** manifest gate (`verify-manifest.mjs`) | `verify-ipa.mjs` — bundle layout, `Info.plist`, embedded profile, code signature | **Real analogue.** Runs in-job, fail-closed, before the upload |
| **Tier 0.5** package audit (`audit-package.mjs`) | `export-ios.mjs` framework assertion | **Partial.** Asserted on the exported Xcode project, not on the shipped `.ipa`; and expectations are *derived*, so a project with none is told the check asserted nothing |
| **Tier 1** launch + render smoke (`local-launch-smoke.mjs`) | — | **ABSENT, and do not substitute one.** There is no `adb` equivalent a runner can drive against real iOS hardware, and an `xcrun simctl` simulator run is precisely the false-pass class Tier 1 exists to reject |
| **Tier 3** on-device verification (human / test-lab) | — | **ABSENT pre-upload, structurally.** On iOS, TestFlight *is* how a build reaches a device, so the evidence can only exist after the upload — the reverse of the Android ordering |
| **Layer D**, `conformanceGate`, `devicePerf` | — | Absent. Each is measured by driving the packaged artifact on a device, which Tier 1's absence rules out |
| the artifact-hash-bound **release-verify ledger** | — | **Unavailable in CI.** `.playdreams/var/state/` is gitignored, so the runner's checkout carries no ledger and the runner's own writes vanish with it. The job publishes the `.ipa`'s sha256 to the run summary instead, as the handle a later observation can be bound to |

What that adds up to:

- **`verify-ipa.mjs` blocks the upload** on a malformed or multi-app payload, an unsigned bundle, a
  bundle id or team that is not the expected one, a placeholder/empty version, an **expired** profile,
  or `get-task-allow=true` (a development profile shipped as a release build — App Store processing
  rejects it *after* the upload has run). Warnings, not blocks: no `.pck` (fine if the pack is
  embedded), no `MinimumOSVersion`, no `ITSAppUsesNonExemptEncryption` (every TestFlight build then
  waits on a manual export-compliance answer before testers can install it).
- A check that **could not run** is reported `unasserted`, never counted as a pass.
- **`export-ios.mjs` warns and goes on.** Its findings are written down, and `verify-ipa.mjs` refuses
  the finished `.ipa` because of them, before the upload. Only a missing tool or template, and a
  password or key inside the game, stop the export.
- **The build that reaches TestFlight is unverified on device.** Install it and look. The CI job
  stays **internal-only**. External TestFlight is a **per-project opt-in**, default off:
  `"release": { "ios": { "testflightExternal": true } }` in `.playdreams/config.json` (exact boolean).
  Record the install first, then send:

  ```bash
  node .playdreams/scripts/store-testflight.mjs --attest-install --short-version 1.2.0 --build-number 7 \
       --device "iPhone 15" --witness "<your name>" --i-saw-it
  node .playdreams/scripts/store-testflight.mjs --external --short-version 1.2.0 --build-number 7 \
       --groups "Beta" --confirm "SEND TO EXTERNAL TESTERS" [--dry-run]
  ```

  It refuses, before spawning anything, unless the project opted in, the phrase is exact, a group is
  named, a person installed **that** build (`.playdreams/var/release/testflight-installs.json`, keyed
  on bundle id + version + build) and `preflight-ios --distribution external` is ready (the ATT
  gate). It distributes the already-uploaded build and never uploads one. The `beta` lane re-checks
  every condition, so a direct `fastlane ios beta external:true` cannot skip them. App Store
  submission is deliberately **not** automated: do it by hand in App Store Connect.
- **`preflight-ios.mjs` checks the source first, on any OS.** The workflow runs it right after
  checkout. By hand it exits 1 on any blocker, 2 on bad arguments. The workflow passes
  `--before-build`: blockers are warnings, the build goes on and `verify-ipa.mjs` refuses. It checks the
  preset (every `export-ios` blocker, App Store export method, iOS ≥ 15, no committed team id), icon
  files, privacy declarations, AdMob ids (no test publisher, units under the app's publisher, test
  flag off) and the CI secret **names** (never values). `--distribution external` is the default.
  `internal` (what CI passes) only turns a missing ATT record into a warning.
- **Optional stacks are declared, never guessed.** A project lists them in `.playdreams/config.json`.
  With no `release` block, only the core checks run:

  ```json
  { "release": { "ios": {
      "stacks": ["firebase", "gameanalytics", "native-plugins"],
      "admob": { "appIdKey": "general/ios/app_id",
                 "units": [{ "file": "scripts/ads.gd", "const": "REWARDED_IOS" }],
                 "testFlag": { "file": "scripts/ads.gd", "const": "USE_TEST_IDS" } },
      "nativePlugins": [{ "path": "ios/plugins/<name>", "tracked": true }],
      "gameAnalytics": { "secretsFile": "config/<keys>.tres" } } } }
  ```

  All paths are game-dir relative. `firebase` checks that the preset's `firebase/ios_config_file` and
  `GoogleService-Info.plist` agree, and that the plist's `BUNDLE_ID` is this app's.
  `gameanalytics` checks that the keys file exists (CI: `GAMEANALYTICS_IOS_SECRETS_TRES_BASE64`).
  `native-plugins` checks that each path exists and, with `tracked: true`, is committed. A misspelled
  stack, a wrong type or malformed JSON is a `release-config` **blocker**, never a silent default.
- **The ATT prompt needs a human eyewitness record.** When the preset declares
  `privacy/tracking_enabled=true`, App Review looks for the ATT prompt, and no repo read can see it.
  `att-attest.mjs` appends a person's sighting to `.playdreams/var/release/att-prompt.json`
  (commit it). The witness must be a person: `ci`, `agent`, `claude`, `bot` and the like are refused.
  `--i-saw-it` is required. `prompt-shown` must come from a **non-EEA** locale. A sighting is per
  marketing version. A re-sighting needs `--supersede`, and the old entry is kept. A record expires
  when the AdMob iOS app id changes. `prompt-absent` is recorded as a finding and never satisfies the
  gate. Games that do not declare tracking get no record and owe none.
- **The first run in each project is operator-verified.** End-to-end can only be proven in a project
  that holds the credentials; harness CI cannot and must not do it.

## Relationship to `store-deploy.mjs`

`store-deploy.mjs` owns the **listing/metadata** layer for Apple and still does — those commands carry
no `--artifact` and work from any OS. `store-deploy.mjs init --store apple` writes the iOS Fastfile
(`store-deploy-fastfile-ios.mjs`): `deploy` (binary only), `publish_listing` (never submits, live
version untouched), `verify_auth` (the key can read the app), `verify_listing` (`verify_auth` +
`validate`), `screenshot_state` (read-only), `repair_screenshots` (deletes only byte-identical
duplicates, refuses same-name-different-content) and `beta` (internal after `verify-ipa.mjs`;
external only as above). Every lane that changes App Store Connect runs only on the person's typed
release approval (`store-deploy.mjs lane-approval`; a workflow_dispatch run is the person's click).
Every lane boolean is parsed `to_s == "true"`.

An iOS **binary** upload through `store-deploy.mjs` **blocks by construction**: the release-policy
requirement table (`manifestGate`, `packageAudit`, `launchSmoke`, Tier 3) is Android-shaped and no
harness tool records any of those tiers for an `.ipa`. That is the right answer — it is fail-closed —
and the refusal now says so in one line instead of reporting an Android error about an iOS file. Ship
the binary through the scaffolded workflow.

## Known risks carried deliberately

- **Pinned Godot + exact template directory name.** Godot loads only the template set whose directory
  matches the running build exactly. A version bump that misses it exports against absent templates.
- **Xcode image drift.** The workflow selects the newest installed Xcode and **hard-fails** below the
  SDK floor (`--sdk-floor`, default 26 — a *build-SDK* floor, unrelated to the deployment target). It
  never falls back with a log line; the source pipeline this generalizes did, and a renamed runner
  image could then have selected the wrong toolchain silently.
- **Framework expectations are derived, and derivation is best-effort.** `plugins/<Name>=true` in the
  preset plus the plugin's `.gdip` `binary=` gives a strong assertion; without a `.gdip` the plugin
  *name* is the only handle and the run says so. Pin your own with `--require-framework <name>` (or
  `IOS_REQUIRED_FRAMEWORKS`) if the project embeds any — a headless export silently skips wiring the
  editor does interactively, and that is a silent dead feature, not a build failure.
- **`altool` needs the ASC key on disk.** It goes in the runner's `$HOME` (never the checkout) and the
  `always()` cleanup removes it. fastlane can hold the same key in memory; if your project already has
  a Fastfile, the upload step is a single clearly-marked block to swap.

## Commands

```bash
node .playdreams/scripts/ios-ci-init.mjs --godot-version 4.7.2   # scaffold (see refusals above)
node .playdreams/scripts/ios-ci-init.mjs --workflow listing       # the listing workflow (above)
node .playdreams/scripts/store-deploy.mjs validate --store apple --project .   # what CI's verify runs first
node .playdreams/scripts/export-ios.mjs --dry-run                # preflight only, exports nothing
node .playdreams/scripts/preflight-ios.mjs [--distribution internal|external] [--short-version x.y.z] [--json]
node .playdreams/scripts/att-attest.mjs --version <x.y.z> --device "<model / iOS>" --locale en-US \
  --observed prompt-shown --witness "<person>" --i-saw-it      # or: --list
node .playdreams/scripts/verify-ipa.mjs --artifact <a.ipa> --bundle-id <id> --team-id <t>
node .playdreams/scripts/verify-ipa.mjs profile --file <p.mobileprovision> --field name|uuid|team|expiry
```

`export-ios.mjs` and `verify-ipa.mjs` run on the macOS runner (`verify-ipa` decodes a binary
`Info.plist` with `plutil`; off macOS it reports those checks `unasserted` rather than passing them).
`ios-ci-init.mjs` and `--dry-run` work anywhere — a Windows or Linux developer scaffolds and reads
without a Mac on the desk.
