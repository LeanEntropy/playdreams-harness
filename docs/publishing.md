# Publishing: web and mobile stores

**The harness builds the artifact, prepares the store listing and drives the upload. You open the store accounts, make the first submission by hand and press the final publish button.** Nothing publishes by itself, and no store credential is ever committed.

This page covers three things: web builds, Android and iOS builds, and the store pipeline (`store-deploy.mjs`) that takes a build to Google Play or the App Store.

## What the harness does, what you do

| The harness | You |
|---|---|
| Exports the web build, the signed Android AAB, and an iOS CI workflow | Open the Google Play and Apple developer accounts, and accept the agreements, tax and banking |
| Writes the listing text and makes the store images (Dani) | Create the app record on each store (no store API creates one) |
| Checks every field and image against the store specs | Fill Data Safety, content rating (IARC) and App Privacy in the consoles |
| Builds a ready-to-upload bundle folder | Generate the Android upload keystore and keep it outside the repo |
| Uploads updates through fastlane, after your typed approval | Upload the very first Android build by hand |
| | Capture genuine iOS screenshots on a device or the Simulator |
| | Click the final Submit or Publish, and wait for Apple's human review |

## Web

**Web is the easy one: export, serve, check, share the folder.**

- **Godot.** Export the Web preset, which the harness generates for you (don't hand-edit it). `node .playdreams/scripts/export-smoke.mjs .` builds the targets your project declares. It reads "nothing built" as unverifiable, never as a pass. The output lands in `.export/web/`.
- **Serve it with COOP and COEP headers.** Without them the browser has no `SharedArrayBuffer` and the game will not boot, even though the export succeeded. The `web-smoke` flow in `.playdreams/agent-extensions/_web-runtime-smoke.md` serves the folder correctly and reads the console.
- **Web engine (Phaser or three.js).** `npm run build -- --base ./` makes a static `dist/`. The `--base ./` matters: root-absolute asset paths 404 when the game sits under a subpath.
- **Unity.** A WebGL build is yours to make in the editor. The harness only scans it.

**Before you publish any web build, scan it for secrets:**

```
node .playdreams/scripts/env-bundle-scan.mjs <build-dir>
```

It exits 1 if a real key value appears in the output. It prints key names and files, never values. For a web prototype, the runners scan `dist/` after each build.

**Share a link.** Upload the folder (`.export/web/` or `dist/`) to any static host you like. For Godot, the host must send the COOP and COEP headers. The harness has no deploy command for this; it is your host and your account.

## Android build

`node .playdreams/scripts/export-android.mjs` makes a debug APK. `--release` makes a signed AAB for Google Play. This is the Godot path. Unity, or any other engine, hands the store step a compiled `.aab` itself.

- **Release needs an upload keystore.** Create it once with `keytool` (RSA 2048). Set `GODOT_ANDROID_KEYSTORE_RELEASE_PATH`, `_USER` and `_PASSWORD` on the Keys page (`/playdreams-keys`, **Engine > Android**) or in your project `.env`. Keep the `.jks` outside the repo. `*.jks` and `*.keystore` are gitignored.
- **A project that ships to Play needs a preset called `Android Release`** (format AAB). You add it once in the Godot editor.
- **Two gates run after signing and fail the build:** the manifest check and the package audit.
- **Signed is not shippable.** A green export means signed. It does not mean the app launches. Before a Play upload, `local-launch-smoke.mjs` must launch and render the packaged artifact, and a `closed`, `open` or `production` track also needs you to look at it on a real device. Without that evidence, `store-deploy.mjs` refuses to upload. This guard covers the automated path. It cannot stop you uploading a bundle by hand in the console.
- **Box setup.** `node .playdreams/scripts/android-doctor.mjs --fix`. It reports Ruby, Bundler and fastlane too.

## iOS build

**The harness cannot build an iOS app on Windows or Linux, and neither can Godot.** Godot exports an Xcode project. Turning it into a signed `.ipa` needs macOS and Xcode.

So the harness scaffolds a GitHub Actions workflow that you own and run:

```
node .playdreams/scripts/ios-ci-init.mjs --godot-version 4.7.2
node .playdreams/scripts/ios-ci-init.mjs --workflow listing
```

The first writes a TestFlight workflow. The second writes a workflow that pushes the App Store listing. Both print the `gh secret set` commands for you to run. The script never sees a credential value. A TestFlight build is not verified just because it uploaded.

## The store pipeline

Everything goes through one script:

```
node .playdreams/scripts/store-deploy.mjs <command> --store play|apple --project <game>
```

Commands: `preflight`, `init`, `validate`, `bundle`, `upload`, `plan`, `reconcile`. Output is JSON. When Ruby, fastlane or credentials are missing it says so (`ruby_missing`, `fastlane_missing`, `credentials_missing`). It never reports a false success.

A normal release runs in this order:

1. **`plan`** reads the records and says which build you mean and which `upload` command would move it. It uploads nothing.
2. **`preflight`** reports which of the three tiers this box can use.
3. **`init`** (once per project) scaffolds `fastlane/` and a pinned `Gemfile`. Run `bundle install` once and commit `Gemfile.lock`.
4. **Dani writes the listing** and **makes the images** (below).
5. **`validate --release new|update`** is the checklist gate. Exit 0 is ready, exit 1 lists what blocks, with the fix for each.
6. **`bundle`** builds the folder `store-bundle/<store>-<flow>/`.
7. **`upload`**, after you approve it.

Publishing is always a separate step from producing. A default run stops at `validate`. Shipping needs your say-so, for first submissions and updates alike.

## Three tiers

All three start from the same bundle. Pick by what you have.

| Tier | How it works | Needs |
|---|---|---|
| **1. API** | Headless fastlane upload (`supply` for Play, `deliver` for Apple) | Ruby, Bundler, fastlane, and an API credential |
| **2. Browser-assisted** | Claude drives the store console in your own logged-in Chrome | A Chrome signed in to the console. No credentials are collected |
| **3. Manual bundle** | The harness hands you the folder and a checklist; you upload | Nothing |

`preflight` recommends Tier 1 when credentials are present, otherwise Tier 2. Tiers 2 and 3 always work.

**Tier 2 changes a live store listing, so you supervise.** Claude never triggers a browser dialog, never clicks the final Submit or Publish, and stops and asks if the page is not what it expects. It pastes only text and images from the bundle.

**Tier 3 is the bundle folder:** `binary/`, one file per listing field plus `COPY-PASTE.md` (in console order, with character counts), `images/` with a README per slot, `CHECKLIST.md`, and `bundle-report.json`.

## Tier 1 credentials

Tiers 2 and 3 need none of these.

**Google Play:** a service-account JSON, granted access in the Play Console.

```
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=<path to the json>
GOOGLE_PLAY_PACKAGE_NAME=<your package id>
```

**Apple:** an App Store Connect API key (`.p8`, Key ID, Issuer ID). It skips the Apple-ID 2FA prompt.

```
APPLE_ASC_KEY_ID=...
APPLE_ASC_ISSUER_ID=...
APPLE_ASC_KEY_P8=<path to the .p8>
APPLE_APP_BUNDLE_ID=<your bundle id>
```

**Secrets are never committed.** The variables hold paths, not contents. Keep the `.p8` and the JSON outside the repo. `.gitignore` covers `*.p8` and the keystore files. Set them on the Keys page (**App stores**). Account keys can live in a shared publisher file named by `PUBLISHER_ENV_FILE`. App identity (package or bundle id) stays in the project `.env`. `store-deploy` gives fastlane only the keys it needs and scrubs every other secret from the child process. `node .playdreams/scripts/env-sync.mjs --explain` shows where each key came from, names only.

## Approvals

**A real upload needs a release approval you type yourself.** The first `upload` run stops with `approval_required` and a manifest id. You type `approve release <id>` in the chat, then run the same command again. Change anything (track, binary, listing, rollout) and it is a new manifest and needs a new approval. An agent cannot type it for you.

Updates default to a staged rollout: Play at 10 percent (`--rollout 0.1`), Apple as a 7-day phased release.

If fastlane dies mid-push the run reports `outcome_unknown`. Run `store-deploy.mjs reconcile --manifest <id>` before you retry.

## The listing is opt-in

**A binary upload never touches your store listing.** Play listing text and images are app-level, not per-track. An early version of this pipeline pushed unreviewed screenshots to the production listing from an internal-track upload. So the default is binary only, in three places.

To push the listing, say so:

```
node .playdreams/scripts/store-deploy.mjs upload --store play --release update --publish-metadata
```

Every push is recorded in `.playdreams/var/release/publish-ledger.jsonl` first, and a listing push refuses to run without a snapshot of what it is about to send. For release notes only, use `--release-notes-only --version-code N`.

## Dani owns the listing and the images

**Dani writes the text and makes the images. You review them.** Both are offers, not gates. `validate` is the only hard check.

- **`store-listing-authoring`** writes the listing per locale into `fastlane/metadata/`: title, short and full description, release notes. Every claim must trace to your GDD. `validate` blocks a feature bullet it cannot match to the GDD. Fix it with an alias from Civi, an allowlist line, or by cutting the claim. Dani declines for a web-only project, since there is no store listing.
- **`store-image-production`** makes the phone screenshots (real engine renders at exact store sizes, ordered with the strongest shot first), the app icon, and the Play feature graphic. She runs `marketing-shots.mjs` (`plan`, `capture`, `bake`, `derive`, `place`, `check`). Screenshots are Godot-only today. For another engine you drop device captures into the fastlane tree by hand. Icon and feature graphic are generated, which costs money and goes through the normal cost gate.

Specs live in `.playdreams/store-specs/play.json` and `apple.json`.

## iOS screenshots must be genuine

Apple rejects imagery that does not represent the app. Capture on an iOS device or the iOS Simulator, in the exact device size, sRGB, no alpha, no marketing frames in the main slots. The Apple bundle's `IMAGES-README.md` says the same. A desktop render at the right size passes `validate`, but App Review may not. Prefer Simulator or device shots for the real submission. Do not use fastlane `snapshot` or `screengrab`. They are for UI-test apps, not engine games.

## First submission versus update

**Updates are largely automated. A first submission is mostly manual, once per app.** Neither store's API creates the app.

- **Google Play, once by hand:** the $25 developer account, the app record, Play App Signing, the upload keystore, Data Safety, content rating, pricing, the service account, and the first AAB upload.
- **Apple, once by hand:** the $99 per year developer program, agreements, tax and banking, the bundle ID, the app record, App Privacy labels (the API key cannot set them), and a Mac to build.
- **After that,** Play updates can run end to end through staged rollout. Apple updates still pass through human App Review, so build the flow to submit and report status, never to assume it is live.

Apple's first-time "Information Needed" reply is standard for a new developer, not a bug finding. Dani can draft the reply and the App Review notes, but you send them.

## Setup

Tier 1 needs Ruby, Bundler and fastlane once per machine. Pin the Ruby version with a `.ruby-version` file, and always run through `bundle exec fastlane` (`store-deploy.mjs` does this when a `Gemfile` exists). Ruby on Windows is the fussy case. If you author on Windows, a Linux CI runner is the steadier place to run Android uploads.

## Takeaways

- **The harness builds, validates and uploads. You hold the accounts, the keys and the final click.**
- **A binary upload never rewrites your listing.** Pushing it takes `--publish-metadata`.
- **iOS needs a Mac in the loop, and genuine device screenshots.**
- **Secrets stay in `.env` or your publisher file, as paths, never in git.**
