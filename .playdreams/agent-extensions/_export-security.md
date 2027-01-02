<!-- on-demand: the per-target export security rules — mobile export presets and the headless Android build, and the release-verification tiers. Read before a web or mobile export, a store upload, or any change to signing or release verification. The full web rule set is security-guardrails.md. -->
# Export security (web + mobile)

Scope each rule to the targets the project declares. The mobile signing-secrets rule and the web rules are
always-on and stay in the doctrine's On-demand doctrine section.

## Mobile

**Mobile** (Android/iOS): the export presets themselves (package id, icons, orientation) are
committed, per the project's targets. Build/sign an APK headless with
`node .playdreams/scripts/export-android.mjs` (self-discovers JDK/SDK/keystore) — guide
`engines/godot/agent-extensions/_android-export.md`; readiness via `preflight.mjs` ("android SIGNED
apk: …"), box setup via `android-doctor.mjs --fix`.

## A password or key inside a build

The one finding that stops a build, on every engine and platform (`lib/build-secrets.mjs`). The game's
files are searched before the build, the finished app after it. Such a build is not started, or the app
is set aside in `do-not-use-contains-a-secret/`. The message names the file and the key, never the value.
The fix: a key like that belongs on a server. **Only the user can go on**, with the line the message
shows, typed in their own terminal (`secret-in-build.mjs record-unverified`). It covers that finding for the next
build of that platform; the upload asks again. For CI the user adds `--ci` and commits the file. Keys
made to be in an app (Firebase, Google services, store and analytics ids) don't count. A doubtful one
only warns.

## Release verification

**Signed ≠ installable ≠ shippable.** A `--release` AAB export auto-runs **Tier 0**
(`verify-manifest.mjs`) + **Tier 0.5** (`audit-package.mjs`): a violation warns and refuses the upload;
before any store upload the artifact also needs **Tier 1** (`local-launch-smoke.mjs`) plus a
human-on-device check for `closed`/`open`/`production` tracks. `store-deploy.mjs`'s upload and bundle
paths are **fail-closed** on that evidence (`.playdreams/var/state/release-verify.json`) — absent,
stale or uncorroborated verification blocks the upload — but **"fail-closed" is SCOPED, not
absolute** (`_android-release-verification.md` §7). The source-project `boot-smoke` never touches the
shipped artifact: release verification means launching the **packaged, signed artifact** on a real
GPU and asserting non-blank pixels, not re-running the editor scene. Full doctrine — every tier's
contract, flags and records: `engines/godot/agent-extensions/_android-release-verification.md`.
