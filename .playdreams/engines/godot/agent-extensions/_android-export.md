# Android APK / AAB export (Godot, headless)

How to produce a **signed, installable** Android artifact from a Godot project on this harness — a
**debug APK** for device install, or a **release AAB** for Google Play. Read this before building or
debugging an Android build. The scripts self-discover the toolchain — no per-project or per-machine
path edits needed once the machine has the prerequisites.

**Signed and buildable is not the same as launchable or shippable.** A green export means the
artifact is correctly *signed*; it says nothing about whether the artifact actually *launches* or
*renders* on a real device — three consecutive signed, "green" AABs shipped unlaunchable in the past.
For a **release** build, proving the artifact actually works (manifest/package gates, launch+render
smoke, the store-upload gate) is a separate, mandatory step covered by
`_android-release-verification.md` — read it before any Play upload.

## One command

```bash
# debug build of THIS project (APK, signs in-process, verifies v2/v3):
node .playdreams/scripts/export-android.mjs
#   → <project>/.export/android/dbg.apk   (preset "Android", export_format=0)
# RELEASE build for Google Play (signed AAB):
node .playdreams/scripts/export-android.mjs --release
#   → <project>/.export/android/release.aab  (preset "Android Release", export_format=1)
# any OTHER Godot project on this machine (the machine-global runner):
node .playdreams/scripts/export-android.mjs C:/path/build.apk --project C:/path/to/that/project
```

**Debug (default):** exits non-zero if the resulting APK isn't signed — a missing `apksigner` also
counts as unverified (pass `--no-verify` to waive). A green exit means the debug APK is **signed and
installable** via `adb install -r <project>/.export/android/dbg.apk` — it does not mean the app
launches cleanly or renders correctly; that still needs a real install + look (or Tier 1, below).

**Getting the APK onto a device that is not on this cable.** `adb` covers a plugged-in phone; for a
tester (or a director) somewhere else, `node .playdreams/scripts/slack-deliver.mjs <file>` posts the
artifact into a Slack channel and their Slack app installs it. Use it when a browser download of a
build **starts but never finishes** — a real, reproduced Chrome-on-Android failure that a correct
file host does not fix, because the problem is the client, not the server. Artifact-agnostic (works
for the AAB, an `.ipa`, a zip of captures). Setup, scopes and the app manifest:
`.playdreams/agent-extensions/_slack-delivery.md`.

**Release (`--release`) — the Google Play path:** builds a **signed AAB** with the **upload keystore**
read from `.env` (`GODOT_ANDROID_KEYSTORE_RELEASE_{PATH,USER,PASSWORD}` — store & key password are
the same, since Godot's env-var signing uses one). It uses a separate **`Android Release`** export
preset (`gradle_build/export_format=1`), and verifies the JAR signature with **jarsigner** (apksigner
can't read a bundle). **After signing, the export runs two checks. What they find is a WARNING: the
AAB is kept, and the store upload refuses it:** the **Tier 0 manifest gate** (`verify-manifest.mjs` — launcher entry point,
required permissions, release hygiene, versionCode) and the **Tier 0.5 package audit**
(`audit-package.mjs` — every autoload/`.gdextension`/plugin `.so` is actually present in the
packaged AAB, not just on disk). Exit 0 means **signed**: read the warnings. The AAB
is **not** launch-verified; that's Tier 1 (`local-launch-smoke.mjs`), required by the
store-upload gate before any Play upload. Full pyramid + the fail-closed store gate:
`_android-release-verification.md`. `--no-verify-manifest` skips Tier 0 for local iteration only —
the skip never satisfies the store gate. The upload key is NOT auto-managed by `android-doctor` —
generate it once with `keytool` (RSA 2048, ~10000-day validity), keep the `.jks` OUTSIDE the repo,
never commit it (`*.jks`/`*.keystore` are gitignored). Play App Signing re-signs the AAB with the app
key, so a lost upload key is Console-resettable. Hand the resulting `release.aab` to
`store-deploy.mjs` (`bundle`/`upload --artifact …`) for the Play upload — see `_store-deployment.md`.
Bump `version/code` (a monotonic int) + `version/name` in the project's `export_presets.cfg` per release.

### The "Android Release" preset (one-time, per project)

`--release` targets a preset named **`Android Release`** with `gradle_build/export_format=1`. The
starter templates ship an "Android" (APK) preset; a project publishing to Play adds an AAB preset
alongside it — in the Godot editor (Project ▸ Export ▸ Add ▸ Android, name it `Android Release`, set
**Export Format = AAB**, `use_gradle_build=true`, arm64-v8a on for Play's 64-bit rule), or by copying
the `[preset.N]` block and setting `name="Android Release"` + `gradle_build/export_format=1`. Pass a
different name with `--preset <name>` if yours differs. The preset (package id, icons, orientation,
version) IS committed; only the keystore/passwords are not.

**Keep `package/app_category=2` (Game).** It is Godot's default and every starter template sets it;
Godot then writes `android:appCategory="game"` on both gradle and non-gradle exports — no custom build
template needed. Without it, Android 16 (targetSdk 36+) ignores the orientation lock on tablets and
foldables and stretches the game to fill the window. Tier 0 reports a release AAB that lacks it
(`_android-release-verification.md` §4).

**Target SDK 36 for Play.** Play has required `targetSdk` 36 for new apps and updates since
2026-08-31. Godot 4.7 export templates target 36. Godot **4.6** templates (4.6 and 4.6.2) target
**35** — Play rejects that upload. On 4.6, the `Android Release` preset must be a gradle build with
`gradle_build/target_sdk="36"` (an empty value means the template default, 35), or move the project
to 4.7. Godot's Tier 0 checks only a sane SDK range; the Play floor is enforced at upload, not here.

**Gradle build template.** A gradle preset needs `<project>/android/build`. In 4.8 `GodotApp.java` and
`res/` moved into its library module `dataLib` (`dataLib/src/main/java/com/godot/game/`,
`dataLib/src/main/res`): hand edits go there. `--install-android-build-template` passes Godot's flag on
the export and is supervised, because Godot can hang in a headless editor (`--template-timeout <sec>`).
When it does not finish, or no `android/build/build.gradle` appears: **open the project in the Godot
editor, run Project ▸ Install Android Build Template…, then re-run without the flag.** It is skipped when
the template is already installed. After a Godot upgrade the old template stays, and Godot refuses to
export with it; both export scripts warn and name the two versions. `node
.playdreams/scripts/android-template-replace.mjs` lists what the project changed in the old template;
`--apply` puts the new one in place and keeps the old folder as `android/build-<old version>`. It never
merges: carry the changes over by hand. Ask the user before `--apply`.

**Signature verdicts.** The debug APK check reads apksigner's stdout, stderr and exit status. Empty
output or a launcher failure (missing java, a `.bat` that never ran) exits **2 = unverifiable** — never
"v2=NO". Only apksigner's own `DOES NOT VERIFY`, or a v1-only signature, is a real fail (exit 1).

## Launcher icons — author the MONOCHROME layer (Android 13+ themed-icon defect)

**Godot defect: an empty monochrome launcher-icon slot ships the DEFAULT GODOT ROBOT as the Android-13
themed icon.** The export preset has four icon slots — `launcher_icons/main_192x192`,
`launcher_icons/adaptive_foreground_432x432`, `launcher_icons/adaptive_background_432x432`, and
`launcher_icons/adaptive_monochrome_432x432`. Authoring only the first three (main + adaptive fg/bg)
leaves the monochrome slot empty, and Godot fills it with its built-in default — so a user on a themed
home screen (Android 13+ "Themed icons" on) sees the **Godot robot**, not your app. Always author the
**monochrome** layer too: a single-colour (white-on-transparent) silhouette of your icon,
`432x432`, set on `launcher_icons/adaptive_monochrome_432x432` in the committed export preset.

**Verify it's embedded in the signed AAB** (an AAB is a zip):

```bash
unzip -o <project>/.export/android/release.aab -d <project>/.playdreams/var/tmp/aab
ls <project>/.playdreams/var/tmp/aab/base/res/mipmap-*/            # expect an ic_launcher_monochrome*.png (your art, not the robot)
# and the adaptive-icon XML references it:
grep -rl "monochrome" <project>/.playdreams/var/tmp/aab/base/res/mipmap-anydpi-v26/
```

A present, non-default monochrome PNG (plus the `<monochrome>` entry in the `mipmap-anydpi-v26` adaptive
XML) confirms it shipped. If the only monochrome art is the robot, the slot was empty at export.

## Before building — check the toolchain

```bash
node .playdreams/scripts/preflight.mjs           # "android SIGNED apk: …" + "android RELEASE aab (Play upload): …"
node .playdreams/scripts/android-doctor.mjs      # per-piece JDK/SDK/apksigner/keystore + Play-release readiness
node .playdreams/scripts/android-doctor.mjs --fix # also GENERATES a debug keystore if missing
```

`android-doctor --fix` is the "set up a new machine / new Godot version" button: it generates the
standard debug keystore (alias `androiddebugkey`, pass `android`) via the JDK's keytool. Both tools
ALSO report the opt-in **Google Play RELEASE upload** pieces (upload keystore, jarsigner, the
service-account JSON + package name) as present/absent — informational, never a debug-APK blocker.
The upload keystore + service-account are NOT auto-generated: they are one-time manual setup.

## Why APKs come out UNSIGNED (the three traps)

1. **No JDK ⇒ silent unsigned export.** Godot signs with `apksigner`, a Java tool. With no JDK on
   PATH it can't sign and exports an unsigned APK *without failing*. Fix: a JDK — the Android Studio
   **JBR** (`…/Android Studio/jbr`) is the safe default. `export-android.mjs` puts it on PATH.
2. **Headless export ignores the editor's keystore settings.** `--export-debug` does NOT read
   Editor Settings ▸ Export ▸ Android. Godot 4.2+ instead reads the keystore from env vars —
   `GODOT_ANDROID_KEYSTORE_DEBUG_PATH` / `_USER` / `_PASSWORD` — which is exactly what the script
   sets. This is the reliable, machine-independent signing path.
3. **Self-contained ("portable") Godot keeps editor settings beside the binary**, and a headless run
   **rewrites that file on exit, pruning manually-added keys.** So hand-editing
   `editor_settings-*.tres` to add the keystore alias does NOT stick. For the **editor GUI** export,
   set the alias through Editor Settings ▸ Export ▸ Android ▸ *Debug Keystore User* = `androiddebugkey`
   in the UI. For headless/CLI builds, ignore editor settings entirely — the env-var path above is
   canonical.

## Toolchain resolution (override via env or .env)

`android-toolchain.mjs` resolves everything, env first then standard locations:

| Piece | Env override | Default lookup |
|-------|--------------|----------------|
| JDK | `JAVA_HOME` | Android Studio JBR → `Program Files\Java\*` |
| SDK | `ANDROID_SDK_ROOT` / `ANDROID_HOME` | `%LOCALAPPDATA%\Android\Sdk` |
| keystore (debug) | `GODOT_ANDROID_KEYSTORE_DEBUG_PATH` | `%APPDATA%\Godot\keystores\debug.keystore` → `~/.android/debug.keystore` |
| alias/pass (debug) | `GODOT_ANDROID_KEYSTORE_DEBUG_USER` / `_PASSWORD` | `androiddebugkey` / `android` |
| keystore (release/upload) | `GODOT_ANDROID_KEYSTORE_RELEASE_PATH` | **none** — a release key is never auto-discovered |
| alias/pass (release) | `GODOT_ANDROID_KEYSTORE_RELEASE_USER` / `_PASSWORD` | **none** — you set both |

To pin values for a project/machine, put any of these in the project `.env` (the scripts load it).
The `RELEASE` vars are commented placeholders in `.env.example`; a signed AAB needs all three set.
They are **project** keys (one upload keystore per game): keep them in the project's env files, never
the studio publisher file; in CI they are **repository** secrets. The export child keeps exactly these
vars; every other secret is scrubbed from it (`_env-config.md`).

**A password or key inside a build** is the one finding that stops it, until the user allows it
(`_export-security.md`).

**Web presets.** A Godot Web export made in the editor is not scanned. Before publishing one, run
`node .playdreams/scripts/env-bundle-scan.mjs <export-dir>`: it fails (exit 1) if a resolved secret
value appears in the output, printing key names and files only.

## What's one-time-manual vs automated per release

Producing the AAB is automated here; getting the app *onto* Play the first time is mostly manual (no
store API creates an app). Full per-store checklists + the fastlane drive live in
`.playdreams/agent-extensions/_store-deployment.md`; in short:

- **One-time, manual, console/keytool (do once):** Play Developer account; **create the app record**;
  enroll in **Play App Signing**; **generate the upload keystore** (keytool, above) + set the `.env`
  RELEASE vars; **Data Safety**, **content rating (IARC)**, target-audience/ads declarations; create +
  link the **Play service-account** (Google Cloud → JSON key → grant access in Play Console) + set
  `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` / `GOOGLE_PLAY_PACKAGE_NAME`; **upload the first AAB** by hand
  (the API needs the package to already have a release).
- **Automated per release (after that):** `export-android.mjs --release` (signed AAB, Tier 0/0.5
  checked) → `local-launch-smoke.mjs` (Tier 1 launch+render proof — see `_android-release-verification.md`)
  → `store-deploy.mjs validate` → `bundle` → `upload --track internal --rollout 0.1` (staged, blocked
  fail-closed without the Tier 1 record), promoting internal → production via the same API. Bump
  `version/code` each build.

## Porting to other / future projects

The toolchain (JDK, SDK, keystore) is machine-global, so other projects need only the scripts:
`android-toolchain.mjs`, `export-android.mjs`, `android-doctor.mjs`, and the preflight Android
checks. They're path-agnostic and ship with the harness — `--project <dir>` lets one copy build any
project on the machine without copying at all.
