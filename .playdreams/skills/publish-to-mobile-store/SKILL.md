---
name: publish-to-mobile-store
description: Publish or update a game on Google Play or the Apple App Store — upload the build, listing text, and marketing assets, run the store checklist gate, and drive fastlane supply/deliver. Use when submitting a new app or shipping a version update to a mobile store. Engine-agnostic (operates on a compiled artifact).
---

# Publish to a mobile store (Google Play / Apple App Store)

The **upload + metadata** stage that sits after export, consuming the compiled artifact
(`export-android.mjs --release` produces the signed `.aab`, using the upload keystore from `.env` —
see `engines/godot/agent-extensions/_android-export.md`; Apple needs a Mac-built `.ipa`).
Engine-agnostic — it operates on the artifact, not the engine. Deep knowledge + full per-store
checklists + the Tier-2 browser procedure + guardrails: `.playdreams/agent-extensions/_store-deployment.md`.

## Three tiers (pick by what the box has; the `bundle` folder feeds all three)

- **Tier 1 — API (fastlane):** headless `supply`/`deliver` via `bundle exec fastlane` (pinned Gemfile). Needs Ruby + Bundler + fastlane + service-account/ASC-API creds. Ruby+Fastlane is the settled path (NOT a Node uploader — iOS needs Ruby anyway); per-OS setup + the CI-runner note live in `_store-deployment.md`.
- **Tier 2 — browser-assisted:** not on Codex.
- **Tier 3 — manual bundle:** the harness assembles a publish-ready folder; the user uploads by hand. **No creds.**

`preflight` reports which tiers are available and recommends one (Tier 1 when creds are present, else Tier 2).

## Non-negotiables

- **Publishing is always a separate, explicit, user-authorized gate — first submissions AND updates.**
  The store-presence flow defaults to **produce → validate → post-to-review, then STOP**; actually
  uploading/publishing is never the tail of the same run. First submission is additionally a STOP-and-ask
  like Gates A/B/C — stores can't create the app record, and Data Safety / IARC / App Privacy are
  human/console-only. Once authorized, updates default to a **staged/phased rollout** (Play `userFraction`
  0.1; Apple 7-day) — small blast radius.
- Only publish to platforms the project declares in `scope-state.targets`.
- Secrets NEVER committed. Account keys (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, `APPLE_ASC_KEY_ID`,
  `APPLE_ASC_ISSUER_ID`, `APPLE_ASC_KEY_P8`, `APPLE_TEAM_ID`) live in the project `.env` or the
  publisher file it names (`PUBLISHER_ENV_FILE`); app identity (`GOOGLE_PLAY_PACKAGE_NAME`,
  `APPLE_APP_BUNDLE_ID`) stays in the project `.env`. Old `ASC_*` names still work, with a warning.
  `env-sync.mjs --explain` shows where each came from (names only).
- **Never claim a false success.** If fastlane/Ruby/credentials are absent, report the `*_missing` status.

## Flow

0. **Plan — which build, from the records, never from prose.** A request like "merge to build 35"
   names a build that already exists; it is never an export order.
   ```bash
   node .playdreams/scripts/store-deploy.mjs plan --store play|apple --request "<the user's words>" [--build N] [--track T] --project <game>
   ```
   It reads the build off the release-verify records and the publish ledger (and git HEAD), says
   where it already is, prints the one `upload` command that would move it, and dry-runs
   build-and-verify plus the listing checklist. It uploads nothing. Every error carries `next`; a
   missing listing item names the Dani skill that produces it (`store-listing-authoring` for text,
   `store-image-production` for images). The code path runs this same dry run at feature end.

1. **Preflight — and pick the tier.** fastlane + Ruby on PATH? credentials for the target store? which tiers?
   ```bash
   node .playdreams/scripts/store-deploy.mjs preflight --store play|apple --project <game>
   ```
   Read `stores.<s>.tiers`: Tier 1 available (fastlane + creds) → recommend it; else recommend Tier 2
   (browser). Tiers 2-3 are ALWAYS available (no creds). Let this choose the path below.

2. **Init (once per project)** — scaffold a pinned `Gemfile` + `fastlane/` (Appfile, Fastfile, metadata dirs), idempotent:
   ```bash
   node .playdreams/scripts/store-deploy.mjs init --store play|apple --project <game>
   ```
   For Tier 1, run `bundle install` once (needs Ruby + Bundler) and **commit the generated `Gemfile.lock`** —
   uploads then run `bundle exec fastlane` against the locked versions (per-OS Ruby setup: `_store-deployment.md`).
   Then author listing text — Dani's `store-listing-authoring` skill — and produce the store images —
   Dani's `store-image-production` skill (engine captures at exact store dims + generated icon/feature
   graphic). Run them when no authored metadata/images exist.

3. **Validate — the checklist gate.** Enforces the store specs (char limits, pixel dims, no-alpha,
   counts, required-per-flow) from `.playdreams/store-specs/{play,apple}.json`:
   ```bash
   node .playdreams/scripts/store-deploy.mjs validate --store play|apple --release new|update --project <game>
   ```
   Exit 0 = ready; exit 1 = `summary.blocked` lists what's missing/failing and `fixes[]` names the next
   step for each (the Dani skill for a listing item). `manualReminders` lists the
   console-only surfaces (Data Safety, App Privacy, ratings) the harness can only remind about. Do NOT
   proceed while blocked.

4. **Bundle — the credential-free publish-ready folder** (Tier 3 output; also the input Tiers 1-2 consume):
   ```bash
   node .playdreams/scripts/store-deploy.mjs bundle --store play|apple --release new|update --project <game> --artifact <path-to .aab/.ipa>
   ```
   Writes `store-bundle/<store>-<flow>/` — `binary/`, annotated `listing/` + `COPY-PASTE.md`, validated
   `images/` + `IMAGES-README.md`, `CHECKLIST.md`, `bundle-report.json`. Degrades gracefully (missing
   pieces → TODOs, never a crash). Apple's `IMAGES-README.md` states the genuine-device-screenshot rule.

5. **Ship — by tier (only after explicit user authorization).** A default run STOPS at validate /
   post-to-review above; shipping is the separate publish gate for BOTH first submissions and updates —
   never auto-continue into it. Verify-only first, then commit:
   - **Tier 1 (API):** drive fastlane; verify-only first, then commit with a staged rollout:
     ```bash
     node .playdreams/scripts/store-deploy.mjs upload --store play --release update --dry-run --project <game>
     node .playdreams/scripts/store-deploy.mjs upload --store play --release update --track internal --rollout 0.1 --project <game>
     node .playdreams/scripts/store-deploy.mjs upload --store apple --submit --version-code <build> --project <game>
     ```
     The first real run stops with `approval_required` and the manifest id; the person
     approves it (see Release manifest), then re-run the SAME command. Any change is a new manifest and needs
     new approval. The Fastfile lanes run the same checks and approval (`lane-approval`).
     `outcome_unknown` (fastlane failed or crashed mid-push): run
     `store-deploy.mjs reconcile --manifest <id>` (a Play binary is looked up on its track; anything
     else takes `--observed landed|absent` from someone who looked in the console) before any retry.
     A retry after `absent` needs a new typed approval; `already_landed` means nothing to resend.
   - **Tier 2 (browser-assisted):** confirm the user is logged into the console in Chrome (no creds
     collected), load the Chrome tools, call `tabs_context_mcp` first, work in a NEW tab, and follow the
     bundle's `CHECKLIST.md` to upload the binary + paste `COPY-PASTE.md` fields + upload validated images.
     **Full procedure + guardrails in `_store-deployment.md`** — the user SUPERVISES; the browser
     console cannot check a release approval, so the FINAL Submit/Publish click is always the
     person's own, never yours; never trigger a browser dialog; STOP and ask if the DOM doesn't match.
   - **Tier 3 (manual):** hand the user the bundle folder + `CHECKLIST.md`; they upload by hand.

## Release manifest

Every `upload` first writes an immutable **release manifest** for exactly what it will send —
binary hash, listing-bundle hash (only when listing bytes go out), app id, account identity,
destination track, operation, versionCode / app version and rollout — to
`.playdreams/var/release/manifests/<rel_id>.json`, and reports its `manifestId`. The id is derived
from those fields: change any of them and it is a different manifest. A manifest is never edited;
a hand-edited one reads as tampered.

**The person approves an upload in their own terminal.** Words typed here approve nothing. Show them the
manifest summary, and any `notice` first ("No upload … is recorded": is the named file the build in the
store?). Then ask them to run this in a terminal they opened themselves, in the project folder:
`node .playdreams/scripts/store-deploy.mjs approve --manifest <rel_id>`. It covers one upload of exactly that
file, store and track, for 24 hours. Never run it yourself: from Codex it approves nothing.
The upload needs the network: ask the user to let it run outside the sandbox **before** the real run. Inside it
fails and the approval is spent. Or the user runs the same upload command in that terminal. Never write under
`.playdreams/var/release/`.

## Notes

- **Apple needs a Mac** to build/sign the `.ipa` (upload can be off-Mac); build processing is async — poll.
- **Human App Review (Apple)** gates every update — submit and report status, never assume publish.
- Per-store × per-flow checklists (new | update) with every field, asset spec, and the fastlane command
  per step live in `_store-deployment.md`. Keep the `[verify]` markers it carries — don't present them as certain.
