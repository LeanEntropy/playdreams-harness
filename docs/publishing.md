# Publishing: web and mobile stores

**The harness builds the game, prepares the store listing and drives the upload. You open the store accounts, make the first submission by hand and press the final publish button.** Nothing publishes by itself, and no store credential is ever committed.

| The harness | You |
|---|---|
| Exports the web build, the signed Android AAB and an iOS CI workflow | Open the Google Play and Apple developer accounts (agreements, tax, banking) |
| Writes the listing text and makes the store images (Dani) | Create the app record on each store (no store API can) |
| Checks every field and image against the store specs | Fill Data Safety, content rating (IARC) and App Privacy in the consoles |
| Builds a ready-to-upload bundle folder | Create the Android upload keystore and keep it outside the repo |
| Uploads updates through fastlane, after your typed approval | Upload the first Android build by hand |
| | Capture genuine iOS screenshots on a device or the Simulator |
| | Click the final Submit or Publish, and wait for Apple's review |

## Web

- **Godot:** `node .playdreams/scripts/export-smoke.mjs .` builds the targets your project declares, using the Web preset the harness generates (do not hand-edit it). The output lands in `.export/web/`. If nothing was built, the result is unverifiable, never a pass.
- **Web engine (Phaser or three.js):** `npm run build -- --base ./` makes a static `dist/`. Keep `--base ./`, or asset paths break when the game is served from a subpath.
- **Unity:** you make the WebGL build in the editor. The harness only scans it.

Before you publish any web build, scan it for secrets. The command exits 1 if a real key value is in the output, and it prints key names, never values:

```
node .playdreams/scripts/env-bundle-scan.mjs <build-dir>
```

**Share it:** upload the folder to any static host. A Godot web build needs a host that sends the COOP and COEP headers. Without them the browser has no `SharedArrayBuffer` and the game does not boot. The harness has no deploy command for web.

## Android build (Godot)

`node .playdreams/scripts/export-android.mjs` makes a debug APK, and `--release` makes a signed AAB for Google Play. Other engines hand the store step a compiled `.aab`.

- **Upload keystore:** create it once with `keytool` (RSA 2048). Set `GODOT_ANDROID_KEYSTORE_RELEASE_PATH`, `_USER` and `_PASSWORD` on the Keys page (`/playdreams-keys`, **Engine > Android**). Keep the `.jks` outside the repo.
- **Preset:** a project that ships to Play needs a preset named `Android Release` (format AAB). Add it once in the Godot editor.
- **After signing,** a manifest check and a package audit run, and either one can fail the build.
- **Signed is not shippable.** Before a Play upload, `local-launch-smoke.mjs` must launch and render the packaged build. The `closed`, `open` and `production` tracks also need you to check it on a real device. Without that evidence, `store-deploy.mjs` refuses to upload. This guards the automated path only. It cannot stop a manual console upload.
- **Machine setup:** `node .playdreams/scripts/android-doctor.mjs --fix`. It also reports Ruby, Bundler and fastlane.

## iOS build

A signed `.ipa` needs macOS and Xcode, so neither Godot nor the harness can build one on Windows or Linux. Instead, the harness writes GitHub Actions workflows that you own and run:

```
node .playdreams/scripts/ios-ci-init.mjs --godot-version <your Godot version>   # TestFlight build
node .playdreams/scripts/ios-ci-init.mjs --workflow listing                     # App Store listing push
```

Both print the `gh secret set` commands for you to run. The script never sees a credential value. A successful TestFlight upload does not prove the build works.

## The store pipeline

```
node .playdreams/scripts/store-deploy.mjs <command> --store play|apple --project <game>
```

It outputs JSON. When something is missing it says so (`ruby_missing`, `fastlane_missing`, `credentials_missing`), and it never reports a false success. A normal release:

1. **`plan`:** names the build you mean and the `upload` command that would ship it. It uploads nothing.
2. **`preflight`:** reports which tiers this machine can use.
3. **`init`** (once per project): scaffolds `fastlane/` and a pinned `Gemfile`. Run `bundle install` once and commit `Gemfile.lock`.
4. **Dani writes the listing and makes the images** (see below).
5. **`validate --release new|update`:** the checklist gate. Exit 0 means ready. Exit 1 lists each blocker with its fix.
6. **`bundle`:** builds `store-bundle/<store>-<flow>/`.
7. **`upload`:** after you approve.

A default run stops at `validate`. Shipping always needs your approval, for a first submission and for every update.

### Three tiers

All three tiers start from the same bundle.

| Tier | How it works | Needs |
|---|---|---|
| **1. API** | Headless fastlane upload (`supply` for Play, `deliver` for Apple) | Ruby, Bundler, fastlane, an API credential |
| **2. Browser-assisted** | Claude drives the store console in your logged-in Chrome | Chrome signed in to the console |
| **3. Manual** | You upload the bundle folder yourself, following its checklist | Nothing |

`preflight` recommends Tier 1 when credentials are present and Tier 2 otherwise. **You supervise Tier 2:** Claude pastes only text and images from the bundle, never clicks the final Submit or Publish, and stops if a page is not what it expects. The Tier 3 folder holds `binary/`, one file per listing field plus `COPY-PASTE.md` (in console order, with character counts), `images/`, `CHECKLIST.md` and `bundle-report.json`.

### Tier 1 credentials

```
# Google Play: a service-account JSON with access granted in the Play Console
GOOGLE_PLAY_SERVICE_ACCOUNT_JSON=<path to the json>
GOOGLE_PLAY_PACKAGE_NAME=<your package id>

# Apple: an App Store Connect API key (it skips the Apple ID 2FA prompt)
APPLE_ASC_KEY_ID=...
APPLE_ASC_ISSUER_ID=...
APPLE_ASC_KEY_P8=<path to the .p8>
APPLE_APP_BUNDLE_ID=<your bundle id>
```

These variables hold paths to the key files, never their contents. Keep the `.p8` and the JSON outside the repo, and set the variables on the Keys page (**App stores**). Account keys can live in a shared publisher file ([Setup](setup.md)). `store-deploy` gives fastlane only the keys it needs.

### Approvals

- **A real upload needs a release approval that you type.** The first `upload` stops with `approval_required` and a manifest id. Type `approve release <id>` in the chat, then run the same command again. An agent cannot type it for you. If anything changes (track, binary, listing or rollout), the run needs a new approval.
- **Updates use a staged rollout by default:** 10 percent on Play (`--rollout 0.1`), and a 7-day phased release on Apple.
- **If fastlane dies mid-push,** the run reports `outcome_unknown`. Run `store-deploy.mjs reconcile --manifest <id>` before you retry.

### The listing is opt-in

A binary upload never touches your store listing. Play listing text and images apply to the whole app, not to one track. To push the listing, say so explicitly:

```
node .playdreams/scripts/store-deploy.mjs upload --store play --release update --publish-metadata
```

Every push is first recorded in `.playdreams/var/release/publish-ledger.jsonl`. To push release notes only, use `--release-notes-only --version-code N`.

## Dani: listing and images

Dani writes the text and makes the images, and you review them. `validate` is the only hard check.

- **`store-listing-authoring`** writes the listing for each locale into `fastlane/metadata/`. Every claim must trace back to your GDD, and `validate` blocks any feature bullet it cannot match. Dani skips this for a web-only project.
- **`store-image-production`** makes the phone screenshots (real engine renders at exact store sizes, strongest shot first), the app icon and the Play feature graphic. Screenshots are Godot-only for now. With another engine, put device captures into the fastlane tree yourself. Icon and feature graphic generation costs money and goes through the normal cost gate.

Store specs: `.playdreams/store-specs/play.json` and `apple.json`.

**iOS screenshots must be genuine.** Apple rejects images that do not represent the app. Capture them on a device or the iOS Simulator at the exact device size (sRGB, no alpha, no marketing frames in the main slots). A desktop render at the right size passes `validate` but may fail App Review.

## First submission and updates

A first submission is mostly manual and happens once per app. Updates are largely automated.

- **Google Play, once:** the $25 developer account, the app record, Play App Signing, the upload keystore, Data Safety, content rating, pricing, the service account and the first AAB upload.
- **Apple, once:** the $99/year developer program, agreements, tax and banking, the bundle ID, the app record, App Privacy labels (the API cannot set them), and a Mac to build on.
- **After that:** Play updates can run end to end through a staged rollout. Apple updates always go through human App Review. The harness submits and reports status, and never assumes the update is live.

Apple's first-time "Information Needed" reply is standard for a new developer. Dani can draft your answer, but you send it.

**Machine setup for Tier 1:** install Ruby, Bundler and fastlane once. Pin Ruby with `.ruby-version`, and run fastlane through `bundle exec fastlane` (`store-deploy.mjs` does this when there is a `Gemfile`). Ruby is fussy on Windows, so a Linux CI runner is a steadier place for Android uploads.
