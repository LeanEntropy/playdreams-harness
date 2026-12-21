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

## Release verification

**Signed ≠ installable ≠ shippable.** A `--release` AAB export auto-runs **Tier 0**
(`verify-manifest.mjs`) + **Tier 0.5** (`audit-package.mjs`) and **fails the build** on violation;
before any store upload the artifact also needs **Tier 1** (`local-launch-smoke.mjs`) plus a
human-on-device check for `closed`/`open`/`production` tracks. `store-deploy.mjs`'s upload and bundle
paths are **fail-closed** on that evidence (`.playdreams/var/state/release-verify.json`) — absent,
stale or uncorroborated verification blocks the upload — but **"fail-closed" is SCOPED, not
absolute** (`_android-release-verification.md` §7). The source-project `boot-smoke` never touches the
shipped artifact: release verification means launching the **packaged, signed artifact** on a real
GPU and asserting non-blank pixels, not re-running the editor scene. Full doctrine — every tier's
contract, flags and records: `engines/godot/agent-extensions/_android-release-verification.md`.
