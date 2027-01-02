# Android Release Verification — proving a Godot build actually works on real devices

> **Read this before shipping ANY Godot Android build.** It is the hard-won output of a real
> session where **three consecutive "green" AABs shipped to Google Play were completely broken** —
> each in a different way, each hidden by a different blind spot in the standard checks. The
> through-line: **a green check is necessary but never sufficient. You have not verified a build
> until you have launched the PACKAGED, SIGNED artifact on a real GPU / real device and LOOKED at
> the pixels.**
>
> **The primary fixes are now CODE, not process discipline** — `export-android.mjs --release`
> auto-runs Tier 0 + Tier 0.5 and warns about what they find; the store-upload gate
> (`store-deploy.mjs`) fails **closed** on those findings and without a passing, hash-bound Tier 1 record. This doc is
> the "why" behind those gates, plus the tiers that stay human/doc-driven (farm runbook, safe-area,
> IAP). Complements `_android-export.md` (how to *build* the AAB) and `_store-deployment.md` (how
> to *upload* it).

---

## 0. The core principle

The editor, `boot-smoke`, the AAB signature check, `aapt dump badging`, and even a cloud device
farm's **"Passed"** verdict all reported success while a shipped artifact could not launch, then
crashed on boot, then had dead IAP, then rendered a totally blank screen. Every one of those checks
tests *something adjacent to* the real thing — the editor scene, the signature, the crash-or-not —
**none of them renders the packaged build and looks at it.**

The harness now builds a **verification pyramid** where the lower tiers (0, 0.5) run
automatically at export (they warn and never stop a build), and the upper tiers (1, 1.5, 2, 3) actually launch the artifact
and inspect the rendered frame, gating the store upload itself (§7). Treat everything below Tier 1
as a cheap early filter, not proof the game *runs*.

---

## 1. The five Godot-4.x Android defects that ship silently

Each is real, latent (present across multiple versions), invisible to editor/desktop testing, and
has a deterministic fix. Check for **all five** on every release.

### 1.1 `NO_LAUNCHER_ACTIVITY` — the app has no launcher icon / can't be opened
- **Symptom:** installs fine, but nothing in the app drawer; a device farm rejects it at validation
  with `NO_LAUNCHER_ACTIVITY: The APK does not have a main launcher activity`.
- **Root cause:** Godot 4.x emits `<category android:name="android.intent.category.LAUNCHER"/>` on the
  `GodotAppLauncher` **`<activity-alias>`** *only when* the preset flag
  **`package/show_in_app_library=true`**. If it's `false`, `LAUNCHER` is never written, and the
  alias's `tools:node="mergeOnlyAttributes"` *also blocks* it from being inherited from `src/main`.
  Net: no launchable entry point anywhere.
- **Fix:** set `package/show_in_app_library=true` in every Android preset in `export_presets.cfg`.
- **Detection trap:** `aapt/aapt2 dump badging`'s `launchable-activity:` line **silently omits
  `<activity-alias>` launchers** — which is exactly how Godot ships its launcher. Never use it to
  check launchability. Decode the manifest with **`bundletool dump manifest`** instead (§4, Tier 0
  — this is now automatic).

### 1.2 Boot crash — a plugin's native `.so` isn't packaged
- **Symptom:** `java.lang.UnsatisfiedLinkError: dlopen failed: library "libX.so" not found`, in a
  plugin's static initializer (`System.loadLibrary(...)`), during `GodotPluginRegistry.loadPlugins`
  → app dies before first frame.
- **Root cause:** a Godot Android **GDExtension** declares its native lib in `X.gdextension`
  (`android.release.arm64 = "bin/android/libX.so"`), but **Godot's gradle custom build does NOT copy
  a GDExtension's Android `.so` into the AAB.** The plugin's Java shell still merges in and calls
  `loadLibrary`, but the `.so` isn't in `lib/<abi>/`.
- **Fix:** embed the `.so` into the plugin's tracked `.aar` as `jni/<abi>/libX.so` — AGP auto-merges
  an aar's `jni/<abi>/*.so` into the app's `lib/<abi>/`. (This is durable and version-controlled;
  `Game/android/build/` is gitignored so `libs/` overrides don't survive.)
- **Gotcha:** `System.loadLibrary` bringing the `.so` into the process does **not** register the
  GDExtension singleton — only Godot reading `extension_list.cfg` does (see 1.3). Fixing the crash
  ≠ making the GDExtension work.

### 1.3 Dead autoload / GDExtension — needed addon files stripped from the export PCK
- **Symptom (autoload):** on device, `Unrecognized UID: "uid://…"` → `No loader found for resource:
  res://` → `Failed to instantiate an autoload, can't load from path: .` → the feature (e.g. IAP) is
  silently dead. **Symptom (GDExtension):** `Engine.has_singleton("X")` is false on device; the
  vendor SDK never initializes (analytics/telemetry silently sends nothing).
- **Root cause:** an `exclude_filter="addons/*"` (or similarly broad pattern) in `export_presets.cfg`
  strips **autoloaded addon scripts** and **`.gdextension` descriptors + `extension_list.cfg`** out of
  the packed PCK. An autoload pointing at `res://addons/<x>/<x>.gd` (often by `uid://`) then can't
  resolve; a GDExtension whose descriptor was excluded is never loaded. **In the editor everything
  works** (files are on disk) — the classic editor-vs-packaged divergence.
- **Fix:** never blanket-exclude `addons/*`. Exclude only genuinely editor-only addons by name
  (test frameworks, other-platform binaries), and **keep** any addon that has an autoload target, a
  `.gdextension`, or runtime-`load()`ed scripts. Godot applies `exclude_filter` *after*
  `include_filter`, so narrowing the exclude is the only reliable lever.
- **Enforced:** `audit-package.mjs` (Tier 0.5, §4) decodes the packaged AAB and asserts every
  `[autoload]` entry and every `uid://`/`load()`/`preload()` target resolves — auto-run at
  `--release` export.

### 1.4 Blank screen — a synchronous scene transition during SceneTree setup
- **Symptom:** app launches, no crash, GL initializes fine, but the screen is a **flat fill of the
  project's `default_clear_color`** (e.g. dark green) forever. The main scene never appears. A device
  farm still reports **"Passed"** (no crash). The only log line is, deterministically:
  `ERROR: Parent node is busy adding/removing children, remove_child() can't be called at this time`
  at `scene/main/node.cpp:1750`.
- **Root cause:** `boot._ready()` (or any autoload/boot script) calls `change_scene_to_file()`
  **synchronously while the SceneTree is still in its setup phase** (root mid `add_child`ing the
  autoloads + main scene → the tree is "blocked"). The engine-internal `remove_child()` of the
  outgoing boot node runs against the blocked tree, Godot **silently drops it**, the scene swap fails,
  and the app is stuck on the boot scene — whose only pixels are the clear color.
- **Fix:** defer the **first** scene transition by one idle frame so it runs in the main loop with the
  tree unblocked:
  ```gdscript
  await get_tree().process_frame            # in boot._ready(), before the first route/change_scene
  ```
  (or `get_tree().change_scene_to_file.call_deferred(path)`). Only the first transition is at risk;
  later ones fired from tween/callback timing are already in the main loop.
- **Why it hides:** it's a **timing race**. A forced-state capture harness that boots straight into
  the gameplay scene never runs the boot→router transition (see §3). A software-GL emulator often
  *wins* the race (0 occurrences) so it doesn't reproduce it. It fires **deterministically on real
  device init timing.** Detection: `local-launch-smoke.mjs` walks the boot→router transition over
  multiple frames (Tier 1, §4), not a single first-frame check.

### 1.5 Responsive layout / safe-area broken on real phones (see §5)
- **Symptom:** the game renders, but UI is mis-placed on a real phone — content behind the camera
  cutout, elements too high/low, transient text landing in the wrong band. Fine on the 9:16 design
  canvas; broken at 20:9 with a punch-hole.
- **Root cause:** layout computed against a fixed base resolution / a sub-container instead of the
  actual viewport, and no `DisplayServer.get_display_safe_area()` insets. **Never surfaced because the
  build was only ever viewed at the design ratio (editor / forced-capture at base res) — never on a
  real device's ratio + cutout.** Full treatment in §5.

---

## 2. Why every standard check missed all of this (the blind spots)

| Check | What it actually verifies | Why it missed the above |
|---|---|---|
| Editor run / `boot-smoke` (`run-smoke.mjs`) | the game in the **editor/headless scene** | never packages, signs, or gradle-builds; files are on disk so PCK-exclusion bugs vanish; desktop GL so device-GL bugs vanish |
| AAB **signature** verify (`jarsigner`) | the artifact is signed | says nothing about manifest, launchability, packaged contents, or rendering |
| `aapt dump badging` | some manifest facts | **omits `<activity-alias>` launchers** → false "no launcher" / false "has launcher" |
| Cloud device farm **"Passed"** (Robo) | **no crash + an interactable surface existed** | a **blank-screen** build passes; Robo even "interacts" with Godot's hidden input `EditText`, mistaking it for content |
| Forced-state screen capture (desktop) | a specific gameplay scene renders on desktop | boots straight into that scene → **bypasses the boot→router transition** (hides 1.4); desktop GL (hides device-GL); base resolution (hides §5) |
| Software-GL emulator (SwiftShader) | app installs + reaches a surface | **false-fails**: its 3D ubershader over-runs SwiftShader's tiny `GL_MAX_FRAGMENT_UNIFORM_VECTORS` and fails to link (harmless on real GPUs); **false-passes**: wins boot timing races real devices lose |

**Takeaways baked into the pyramid:**
- A "pass" that doesn't assert **rendered pixel content** is worthless for a blank-screen class of bug.
- Your **reproduction environment must match the failure environment**: real GPU + real (or
  faithfully-emulated) device metrics. A software renderer both false-fails and false-passes.
- **Human eyes on a real-device screenshot (Tier 3)** caught what automated "green" runs missed.

---

## 3. Forced-capture harnesses lie about boot

If the project has a "capture mode" that boots directly into a gameplay scene (env-flag driven,
skipping the normal launcher → boot → router → menu flow), remember it is a **partial** boot. It is
great for deterministic art/store screenshots, but it **cannot** verify:
- the boot→first-scene transition (bug 1.4),
- anything the real launcher/menu flow initializes,
- device-GL / device-resolution / safe-area behavior (it runs on desktop at base res).

Never treat a forced-capture screenshot as evidence "the game works on device."

---

## 4. The verification pyramid — what's enforced vs what's a runbook

Run bottom-up; each tier is cheaper and catches a different class. **Fix everything the lower tiers
find before spending a higher tier** (§6). Tiers 0 and 0.5 run at export and **warn**; the upload refuses on them. Tier 1
is a script you run whose record the store-upload gate (§7) **requires**; Tiers 1.5–3 are
real-device signals, mostly document-driven.

### Tier 0 — static manifest gate (instant, free, deterministic) — **ENFORCED at the upload**
`.playdreams/scripts/verify-manifest.mjs` — auto-runs at the end of every `--release` AAB export
(`export-android.mjs --release`); a violation is a warning there and **refuses the upload**. Decodes the AAB base manifest
via `bundletool dump manifest` (NOT `aapt badging` — see 1.1) and asserts: a launchable entry point
(`<activity>` or `<activity-alias>` with `MAIN`+`LAUNCHER`, catches 1.1); required permissions
(`INTERNET`; `com.android.vending.BILLING` when an IAP plugin is enabled); release hygiene
(`android:debuggable` and `android:usesCleartextTraffic` absent or a written-out `false`: a reference such
as `@bool/x` is refused, since it can mean true; a network security file may decide about http instead); `versionCode` > 0; plus hygiene checks (arm64-v8a/ABI-split
presence, min/target/compileSdk sanity, package-name match); and the **game category** — `<application android:appCategory="game">` (decoded as `"0"`).
Android 16 (targetSdk 36+) ignores `screenOrientation`, `resizeableActivity` and min/max aspect ratio
on displays ≥ sw600dp (tablets, foldable inner screens) unless the app is a game by that flag
([behavior changes 16](https://developer.android.com/about/versions/16/behavior-changes-16)); a
locked game is stretched to fill the window. Missing/wrong at targetSdk ≥ 36 **fails**; below 36 it
warns; absent with no targetSdk is unverifiable. `android:isGame` alone does not count (deprecated).
The game exemption outlives API 37 — only the temporary opt-out property is removed there. Godot sets
it from the preset's `package/app_category` (default `2` = Game). `bundletool` is auto-fetched (pinned + sha-verified) and cached at
`.playdreams/tools/bundletool.jar`. Skippable per-build with `--no-verify-manifest`, but **the skip
only unblocks the local export** — it never satisfies the store gate's `manifestGate.ok` (§7). Can
also be run standalone: `node .playdreams/scripts/verify-manifest.mjs <aab> [--project <dir>]`.
**This gate would have kept the launcher-less build out of the store.**

### 16 KB memory pages — a warning, never a block
Every Android build (Godot, Unity, Capacitor; APK and AAB) ends with this check, in
`lib/android-page-size.mjs`. It reads the ELF alignment of each 64-bit `.so` in the finished file and
warns about those under 16 KB. From 2027-02-01 Google Play refuses an update with such a library when the
app targets Android 15 or later ([page sizes](https://developer.android.com/guide/practices/page-sizes)).
Neither the build nor our upload stops for it. Usual fix: update the plugin that brings the file; .NET 9
or later for a C# game; replace an old or custom export template.

### Tier 0.5 — packaged-contents audit — **ENFORCED at the upload**
`.playdreams/scripts/audit-package.mjs` — also runs automatically inside `export-android.mjs
--release`, right after Tier 0, and **warns** about any missing item; the upload then refuses. *Why it's load-bearing,
not a nice-to-have:* Tier 1's non-blank render check does **not** catch a dead-but-non-crashing
autoload/GDExtension — a build can render fine while IAP/analytics is silently dead (exactly 1.3).
It decodes the release AAB's real file listing and asserts every `[autoload]` script path, every
`uid://`/`load()`/`preload()` target, every `.gdextension` + `extension_list.cfg`, and every declared
plugin `.so` is **actually present in the packaged artifact** — not merely on disk in the source
project. Standalone: `node .playdreams/scripts/audit-package.mjs <aab> [--project <dir>] [--json]`.

**Two halves — required-present AND forbidden-absent.** "Everything that must ship, shipped" is only
one direction. The other is "nothing that must NOT ship, shipped", and it is where a desktop level
editor plus capture harnesses rode into the player package for several releases. Declare the dev
roots in the harness `.playdreams/config.json`:

```json
{ "release": { "forbiddenPackagePaths": ["dev"] } }
```

Each declared root is then proven ABSENT from the built artifact's entries, and a violation refuses the
upload exactly like a missing autoload. Undeclared roots that look dev-only (`dev`, `tools`,
`devtools`, `tests`, `addons/gut`) surface as non-blocking warnings naming the setting.

**Two structure rules this encodes, both learned the hard way:**

1. **Verify the PACKAGE, never the filter string.** A check that reads `exclude_filter` is worthless —
   a pattern-only check PASSED on a tree that was actively shipping the editor to players. Only
   exporting and reading the entries catches it. The same applies in reverse: a removal-only filter
   change breaks the must-ship direction silently, which is why both halves run together.
2. **The shipping boundary must be a PLACE, not a pattern.** Godot anchors `exclude_filter` tokens at
   the FIRST path segment (whole-string `matchn`, `*` spanning `/`), so `tools/*` excludes a top-level
   `tools/` and silently matches **nothing** when the tree lives at `dev/tools/`. Put every dev-only
   thing under ONE excludable top-level root instead of scattering `tools/` dirs through the tree. When
   a forbidden root does leak, the audit names the near-miss token and the anchoring reason.

### Tier 1 — local packaged-artifact launch + render smoke (minutes, free) — **gates the store upload**
`.playdreams/scripts/local-launch-smoke.mjs` (+ `android-frame-check.mjs` for the content
discriminator) — the tier that actually **launches the built bits and looks at the frame**. Not
auto-triggered by export; run it before an upload, or as part of a release checklist:
```bash
node .playdreams/scripts/local-launch-smoke.mjs [--artifact <aab>] [--serial <id>] [--package <id>] [--frames N] [--wait <sec>] [--boot-avd <name>]
```
1. `bundletool build-apks --connected-device` → `install-apks` the exact signed AAB on an
   emulator/device (isolated per artifact hash; reinstalls on a signature mismatch);
2. launches the launcher intent; asserts the process is alive and **no `FATAL EXCEPTION` /
   `AndroidRuntime` / `UnsatisfiedLinkError`** in logcat (catches 1.2);
3. **walks the boot→router transition over multiple frames** (default 4, `--frames`) — a
   first-frame-only check hides 1.4;
4. each frame is decoded and scored by `android-frame-check.mjs`: **distinct-color-count +
   edge-density, never stddev alone** (a gradient or a system overlay inflates stddev) — a
   blank/near-uniform frame is a FAIL (catches 1.4); the immersive-mode "Got it" overlay is
   suppressed before scoring.
Device selection **prefers a connected physical device** (Tier 1b — fully faithful: real cutout +
real timing, catches 1.4/1.5); falls back to an AVD booted with `-gpu host` (Tier 1a); a
software-GL context (`swiftshader`/`llvmpipe`) or no device returns **`unverifiable`** — never a
silent pass. Exit codes: `0` PASS, `1` FAIL, `2` UNVERIFIABLE. On success it writes a hash-bound
`launchSmoke` record into `.playdreams/var/state/release-verify.json` — the store gate (§7) reads it.

> **Honesty — local install ≠ Play delivery:** `bundletool` may **debug-sign** the generated APKs
> when signing info isn't supplied, so the local install is **not byte-identical** to Play App
> Signing's re-signed artifact. Tier 1 proves *launch + render*; **signing-identity** proof comes
> only from a Play-served install (Tier 1.5 / 2 / 3).

> **Emulator-GPU caveat:** a **headless software-GL** emulator (`-gpu swiftshader_indirect`) can't
> link Godot's 3D scene ubershader and shows blank for the *wrong* reason, and doesn't reproduce
> real-device timing races. For Tier 1 to render truthfully you need a **real GL driver**: boot the
> emulator with `-gpu host` (a visible window is fine), or use a physical device over `adb`.

### Tier 1.5 — Google Play pre-launch report (automatic, real devices, free-ish) — doc + optional harvest
The highest-leverage automated real-device signal the harness doesn't yet drive automatically.
Uploading to *any* Play testing track makes Google auto-run the build on a fleet of **real devices**
and return **screenshots + crash/ANR/security findings**. It catches the launcher/crash classes
(1.1/1.2), but is **automatic subject to capacity** and **NOT guaranteed to flag a blank game
screen** — OpenGL/Godot games generally need a **game loop / custom test** for Robo to exercise real
input. **Doctrine: read the pre-launch report — and look at its screenshots — before promoting any
track.** Harvestable via the Play Developer API into `release-verify.json` (optional, not yet wired).

### Tier 2 — cloud device farm (paid/limited) — Firebase Test Lab primary; other farms documented
Runbook that worked, fully reusable:
- Install gcloud **user-space, no admin**: extract the official CLI zip to `%LOCALAPPDATA%\Google\Cloud SDK`,
  `install.bat --quiet --path-update false`; invoke via the absolute `…\bin\gcloud.cmd`.
- Auth: a service-account key activates non-interactively (`gcloud auth activate-service-account
  --key-file=…`) but the **Play-publishing SA usually can't reach a Firebase project or list projects**
  — fall back to `gcloud auth login` (browser) as the project owner.
- Project readiness: `gcloud config set project <id>`; enable `testing.googleapis.com` +
  `toolresults.googleapis.com`; the project must be on **Blaze** billing (the run is rejected otherwise).
- Run: `gcloud firebase test android run --type robo --app <aab> --device
  model=<phone>,version=<api>,orientation=portrait --device model=<tablet>,… --timeout 5m`. Pick real
  model IDs from `firebase test android models list`; virtual devices minimize cost.
- **CRITICAL:** the pass/fail **outcome is not the deliverable — the pixels are.** `gsutil` the
  results bucket and **open the per-device `artifacts/*.png` screenshot** + read the full `logcat.txt`.
  A "Passed" run had a blank green screen; only viewing the screenshot revealed it.

**Alternative farms** (documented pointers — pick by device coverage/cost; Firebase stays the
primary runbook, the harness never hardcodes a vendor):
- **AWS Device Farm** — real physical devices, pay-per-minute; good AWS-native fit.
- **BrowserStack App Live/Automate** — real devices, interactive or scripted; strong device breadth.
- **Samsung Remote Test Lab** — free-ish, Samsung-only real hardware; useful for punch-hole/cutout
  variety on Samsung's own device line.
- **Genymotion Cloud** — freemium; note its own-GL caveat (not the same GL path as a physical device
  or `-gpu host` AVD — validate render fidelity before trusting it for the blank-frame class).

### Tier 3 — witnessed verification on the real target device
The final, non-negotiable gate for `closed`/`open`/`production` tracks: the packaged, signed artifact
was installed on **real target hardware** and observed to launch and render. Preserve the **broken**
build too (§6) for a before/after A/B on hardware.

**Two accepted sources, in two SEPARATE ledger slots.** Non-negotiable does not mean human-only — it
means the evidence is real, bound to this artifact, and traceable.

| Source | Slot | Command | Extra requirement |
|---|---|---|---|
| `human-device` | `humanVerifiedOnDevice` | `release-attest.mjs human-device` | attributable (`who` + `ts`) |
| `test-lab` | `testLabVerifiedOnDevice` | `release-attest.mjs test-lab` | the **complete farm claim** below — all four, or the writer refuses and the gate blocks |

Both require a **hash-matched screenshot** the gate corroborates on disk (no hand-shaped `ok:true`,
see §7). When both are present, `human-device` wins and the verdict says so: *"Tier 3 satisfied
(human-device)"*. The accepted set per track class is data — `TIER3_ACCEPTED_SOURCES` in
`release-policy.mjs` — so tightening it is a one-line edit, not a code change.

### Recording one — `release-attest.mjs`
The only supported way to write a Tier 3 or Layer-D record. (Before it, the blocked-upload message
told the operator to call an internal ES-module function by hand: a mandatory gate whose remedy
nobody can execute is a wall, and a hand-written `node -e` guessing at the record shape is exactly
how an unverified claim gets written as verified.)

```bash
node .playdreams/scripts/release-attest.mjs human-device --artifact <aab> --who <name> --screenshot <png>
node .playdreams/scripts/release-attest.mjs test-lab --artifact <aab> --who <name> --run-ref <matrix> \
     --device <model> [--device <model>...] --device-type physical --logcat <path|uri> --screenshot <png>
node .playdreams/scripts/release-attest.mjs layer-d --artifact <aab> --verdict approved|rejected --who <name>
node .playdreams/scripts/release-attest.mjs status --artifact <aab> --track <track>   # what is still missing, + the command for each
```

**What it refuses, and why** — convenience here is the risk, so every derivable fact is derived and
the rest is refused rather than defaulted:
- **the artifact hash is computed from `--artifact` on disk.** There is no `--artifact-hash`, so an
  attestation cannot be aimed at a build this machine does not have.
- **the artifact must already be in the ledger.** Tier 3 witnesses a build this project exported and
  gated; a hash matching no record is the WRONG FILE, and the command writes nothing.
- **the screenshot hash is computed from `--screenshot`**, and a passing record without one is
  refused here rather than written and blocked at the store boundary.
- **Layer D reads `referenceTraceSha` from the frozen contract** — an approval that names its own
  trace approves nothing. No frozen contract ⇒ an *approval* is refused (a *rejection* is not: it can
  never mint a pass).
- **nothing is inferred.** `--who`, `--verdict`, `--device-type` are typed or the command refuses,
  naming the legal set. Half-remembered flags (`--screenshot-hash`, `--reference-trace-sha`) are
  rejected BY NAME with the reason, never silently ignored.
- `--fail` records an honest negative (a launch that did not render, a matrix that failed). Exit
  codes: `0` ok, `1` refusal/blocked, `2` usage.

Every requirement the gate can block on resolves to a command in the `REMEDIES` table, and a unit
test asserts that mapping is total and that each named script exists — the check whose absence let a
gate ship with no tool.

**A farm claim is ATTESTED, not verified — so it must be complete.** Exactly one part of it is
checkable on this machine: the screenshot file, which must exist and hash to the recorded value.
Everything else happened inside a farm no local process can reach. The unverifiable parts are
therefore **mandatory and explicit** rather than optional and silent — a bare `runRef` nobody can
resolve, with no device list and no log, is exactly the unfalsifiable evidence the two-slot design
exists to prevent. A passing `test-lab` record must carry, enforced in the writer AND re-checked at
the fail-closed gate (a ledger is a file, and can be hand-shaped without passing through the writer):

| Field | Why |
|---|---|
| `runRef` | the Test Lab matrix id / results URI — an unresolvable claim is untraceable to any run |
| `devices` | the physical models the matrix ran on — a claim naming no hardware names nothing |
| `deviceType` | `"physical"` or `"virtual"`, **declared never assumed**. Both are recordable; only `physical` satisfies Tier 3. Test Lab's own guidance recommends virtual devices to minimise cost, and an emulator is the false-pass class §3 already documents |
| `logcatRef` | the retained device log — the record that the run happened at all, and what an auditor reads later |

**The matrix is compared against the DECLARED BASE TARGET DEVICE.** Listing the models a matrix ran
on made the claim specific about nothing while there was nothing to compare it to: a complete,
physical, traceable matrix that never touched the phone the game is built for read exactly like one
that covered it. So intake asks — once, beside `targets`, and **only when the project declares
`android` or `ios`** (a web-only project is never asked) — *which phone must this game run well on?*,
and records it in the gate ledger:

```jsonc
// .playdreams/var/state/scope-state.json
"baseDevice": { "android": { "model": "redfin", "label": "Pixel 5", "declaredAt": "…" } }
```

`model` is the identifier a matrix entry is matched against, `label` the human name the block message
has to say (farm ids are opaque). Set it with `setBaseDevice(state, platform, {model, label})`; ask
`baseDeviceNeeded(state)` which platforms still owe an answer — the "should I ask?" question is
answered in code, and the setter refuses a platform the project does not target. Nothing else is
stored: OS level, RAM and perf tier have no reader today, and a field no consumer requires is an
archival note, not a gate.

| Situation | `production` | `closed` / `open` | Why |
|---|---|---|---|
| matrix covers the base device | pass | pass | the evidence is about the hardware that matters |
| matrix does NOT cover it | **BLOCK** | **warn**, passes | at the store boundary, evidence about other phones is not evidence about this one; on playtest tracks a partial matrix is ordinary, and blocking would push operators to delete the declaration rather than fix the matrix |
| no base device declared | pass + warn | pass + warn | **the backward-compatibility path.** A ledger written before this field existed cannot carry it, so no project that predates it changes verdict — the strictness rides on something legacy records structurally cannot have |

Matching normalises both sides (case, punctuation, spacing) and accepts a matrix entry on its whole
form or its **leading token**, which is exactly what Test Lab's `redfin-30` (`<model>-<apiLevel>`)
means; the `label` matches too, for farms that write marketing names. It is deliberately **not**
substring matching — `a51` inside `a515` is a different phone, and this decides a production block.
The comparison applies to the **farm source only** (the human slot declares no hardware to compare,
and a witnessed launch is the stronger evidence anyway), and it is purely **additive**: every
requirement above still applies unchanged, so a covered base device never rescues a claim with a
missing logcat, a virtual matrix or an uncorroborated screenshot. And keep the honest distinction —
**a declared base device does not make an attestation true.** The run is still not locally verifiable.
It makes a *mismatch* detectable, which is the difference between an unfalsifiable claim and a
falsifiable one. Policy + matcher: `BASE_DEVICE_POLICY` / `matrixCoversBaseDevice` in
`release-policy.mjs`.

A satisfied farm verdict says so in its own words: *"Tier 3 satisfied (test-lab) — OPERATOR-ATTESTED:
farm run "…" on N physical device(s) …. Only the screenshot was corroborated on disk; the run itself
is not locally verifiable."* Read that line before trusting a farm-only path to a store track.

**Why two slots rather than one slot with a `source` field.** Before the second slot existed, a
farm-verified build could not reach `closed` at all, and the workaround people reached for was filing
the farm screenshot into the human slot. That launders provenance: the ledger then claims a human
check that never happened and no later reader can tell. With two slots there is no field to lie in,
and a record filed in the WRONG slot is **rejected outright** — it does not silently fall through to
the other source. A legacy `humanVerifiedOnDevice` with no `source` field reads as `human-device`, so
ledgers written before the split keep validating unchanged.

**What this does and does not change.** `production` separately requires the Layer-D human verdict
(`layerDVerdict` — a person comparing the build against the approved reference trace), so production
never loses its human. `closed`/`open` do not carry Layer D, so a farm-only path there is genuinely
machine-witnessed only. That is the deliberate widening — decide it consciously per project.

---

## 5. Phone ratios, sizes & safe area (device diversity)

The blank-screen fix only *revealed* this class: the game rendered, but the layout was wrong on a
real phone (example: a 1080×2400, 20:9, top-center-punch-hole device). Root of all of it: **the
layout was authored against the design canvas and never tested at a real device ratio + cutout.**

### 5.1 The base canvas is a design reference, not a device
- A `720×1280` (9:16, 1.78) project is a **design ratio**. Real phones run **~19.5:9 → 20:9+
  (2.16–2.22)** — much *taller*; tablets run ~**4:3–16:10** — much *wider*. Foldables go further.
- Godot stretch (`display/window/stretch/{mode,aspect,scale}`) only *scales* the base canvas. With
  `aspect=expand` the extra space becomes **real extra pixels your layout must place things into**;
  with `keep` you get letterbox bars. Neither magically re-flows a fixed layout.

### 5.2 The layout traps (each produced a real bug)
- **Positioning against a fixed base height** instead of the live viewport → elements land too high/low
  on taller screens (a loading bar drifting to mid-screen; a splash bar clipped). Compute from
  `get_viewport().get_visible_rect().size` every relayout, not a constant.
- **Anchoring a screen-level transient to a sub-container** (e.g. combo/juice text parented to or
  positioned relative to the *board*, so it "stops at the bottom of the board" not the screen). Place
  full-screen HUD/juice relative to the **screen/CanvasLayer**, not gameplay containers.
- **Edge-anchored UI ignoring the safe area** → the HUD/score renders **behind a camera cutout**.

### 5.3 Safe area / display cutouts — mandatory on modern phones
- Inset every top/bottom/edge-anchored element (HUD, back/settings buttons, bottom action bar) by the
  **safe area**: `DisplayServer.get_display_safe_area()` returns the usable `Rect2i` in screen pixels;
  the difference from the full window rect is your top/bottom/side inset. Apply it in your relayout.
  Use it on Android and iOS only, and treat an empty rect (headless) as no insets.
- Cutouts vary: **top-center punch-hole** (Xiaomi/Samsung), notch, corner, rounded corners. Design
  the top HUD band to sit **below** the cutout on all of them.
- Lock orientation deliberately (`display/window/handheld/orientation`); note it's an **int enum** in
  Godot 4 (a stale Godot-3 string silently casts to Landscape). Full recipe:
  `_godot-responsive-layout.md` §safe-area.

### 5.4 Density / DPI
- Same ratio ≠ same pixels: 1080×2400 @ ~440dpi (xxhdpi) vs 720×1280 @ mdpi differ ~3×. Don't assume
  1 design px == 1 device px; drive sizes from the viewport + scale factor, clamp scale to a sane range.

### 5.5 How to test device diversity **locally** (no farm, no manual reinstall)
- **Match the target device on an emulator:** boot a real-GPU emulator (`-gpu host`), then
  `adb shell wm size 1080x2400` + `adb shell wm density 440` to force the exact metrics (reset with
  `wm size reset` / `wm density reset`). The game re-lays-out at the real ratio.
- **Simulate a cutout:** `adb shell cmd overlay enable-exclusive --category
  com.android.internal.display.cutout.emulation.tall` (also `.double`/`.wide`/`.corner`; list with
  `adb shell cmd overlay list | grep cutout`). Verify the HUD clears it.
- **Fast desktop preview** (no safe area): run a forced-capture at multiple target resolutions to eyeball
  ratio-driven placement quickly — but confirm safe-area on the emulator/device.
- **Cover a matrix:** a tall phone (20:9 + top-center cutout), a mid phone (19.5:9), a large tablet
  (~4:3/16:10), and the base ratio. Screenshot each; look at it.

---

## 6. Process — how to work so you don't burn the expensive tier

- **Fix EVERYTHING locally first, then ONE device-farm run.** Do not iterate `fix → farm → fix` — the
  farm is paid/limited (Blaze). Tier 0/0.5 already run automatically at export; batch every fix Tier
  1 finds, verify locally, and spend Tier 2 once as a **final sign-off**, confirming with the human first.
- **Reproduce in the failure environment.** Real GPU + real/faithful device metrics + cutout. A
  software emulator will both false-fail and false-pass.
- **Preserve the broken artifact** (copy the AAB aside before rebuilding) so you can A/B *blank → fixed*
  on a real device — proof, not assertion.
- **Audit the packaged artifact, not the source:** `audit-package.mjs` already does this
  automatically (Tier 0.5) — trust the gate over an eyeballed source-tree check. **That trust is
  earned through `export-android.mjs --release`, which always scopes the audit to the exported project
  explicitly — the CLI's own `--project` flag is optional and records by default, so a standalone
  hand-run that omits it can audit the wrong project and still record a genuine, hash-bound PASS for
  the right artifact.** Run it through the export path; if you must run it standalone, pass
  `--project` yourself and don't rely on the default.
- **IAP cannot be verified by sideload or a device farm.** Google Play Billing serves products only to
  an app installed **from a Play track** by a **licensed tester**, with the products **created + active**
  in the Console. A sideloaded/self-signed build returns *"item could not be found"* by design — that
  is **expected, not a code bug** (the Billing connection can be fine — check `initConnection` in
  logcat). Real IAP testing = create products → upload to internal testing → license-tester install
  from the track. Keep this a separate workstream from render/launch verification — see
  `_store-deployment.md`.

---

## 7. The fail-closed store gate (the systemic fix)

Every earlier tier can be run and still get ignored — that's how three unlaunchable builds shipped.
The spine that closes that gap: `.playdreams/var/state/release-verify.json`, an append-only,
hash-chained ledger keyed by `artifactHash`, written by `.playdreams/scripts/release-verify-record.mjs`.
`store-deploy.mjs`'s upload path (`upload`, the API/Tier-1 store path) and bundle path (`bundle`, the
manual/browser-assisted store path) both consult it and **fail closed**:

- **Absent, malformed, stale, or hash-mismatched evidence blocks the upload** — a hand-shaped
  `"ok": true` with no corresponding screenshot/logcat file is rejected; the verifier re-derives the
  artifact's sha256 + manifest digest from the file on disk at upload time and cross-checks them.
- **Track rules:** `internal` requires Tier 0 (always, never override-substitutable) **+** Tier 1
  (`launchSmoke.ok`) or a scoped, expiring, human-approved override whose `requirements` name it:
  `"launchSmoke"` when the smoke was never made, `"launchSmoke:failed"` when it ran and failed. An override
  covers only the ids it names, and one without ids covers nothing. `closed | open | production`
  additionally and always require **Tier 3** — satisfied from EITHER `humanVerifiedOnDevice` or
  `testLabVerifiedOnDevice` (§4), each hash-matched to a real screenshot, never
  override-substitutable, and never satisfiable from the wrong slot. The result names the accepted
  source (`tier3Source`). A recorded farm run or Play pre-launch result counts as extra real-device
  signal alongside it. Reached either by **promote-by-versionCode** (references an
  already-verified build from an earlier track, no re-upload/re-hash) or a **direct binary upload**
  carrying full Tier 0 + Tier 1 + Tier 3 evidence hash-bound to that exact artifact.
- **The manual bundle path** (`store-deploy bundle`) self-declares `NOT VERIFIED — DO NOT UPLOAD` in
  `CHECKLIST.md` / `bundle-report.json` until a recorded human-on-device ack flips it — a human who
  reads that and uploads anyway in the console UI is outside what any tool can block (see the
  residual-risk note in `_store-deployment.md`).
- **A human ack needs the human to HAVE the build.** Getting an artifact onto a tester's phone is a
  transport problem, not a verification one, and it has its own failure mode: a browser download that
  starts, reports 100%, and never finishes. `node .playdreams/scripts/slack-deliver.mjs <artifact>`
  posts the file into a Slack channel whose client does complete the download
  (`.playdreams/agent-extensions/_slack-delivery.md`). Delivering proves **nothing** about the build
  — it is a transport receipt, never Tier 1 evidence and never an ack.

**Precisely what "fail closed" covers, stated once so the rest of this section can say it without
re-arguing it each time.** The guarantee holds for the automated path — `export-android.mjs --release`,
which always scopes every tier gate, Tier 0.5's package audit included, to the exported project
explicitly — and for the evidence format (hash-bound to the artifact, re-derived at upload time,
never override-substitutable for Tier 3). It depends on two things that are not properties of the
ledger format itself: **(a)** ~~a tier CLI run by hand correctly sets its own project-scoping flag~~
— **CLOSED.** This was real: `audit-package.mjs` and `verify-manifest.mjs` took the project as an
*optional* flag, fell back to the repo root, and recorded by default — so a hand-run with the flag
omitted derived its required set from a tree with no `project.godot`, found nothing missing, and
wrote a **vacuous PASS bound to the real artifact's hash**. Because the ledger appends and readers
take the newest match, that PASS then *superseded a genuine FAIL* and the upload proceeded. Both CLIs
now treat a missing `--project` — and a `--project` pointing at a tree with no `project.godot` — as
**unverifiable**: they exit 2 and **record nothing**, because recording anything is what lets a weak
verdict displace a strong one. `release-policy.mjs` additionally refuses a `packageAudit` PASS whose
project-derived check count is zero. The automated path was never affected: `export-release-gates.mjs`
passes the project explicitly. **(b)** the corroboration is explicitly scoped, by the
release-verify gate's own stated threat model, to defeat *accidental and casual* forgery — an `ok`
flag flipped by hand with nothing behind it — and does **not** defend against a determined local
operator who fabricates a hash-matching artifact on purpose; that is out of scope **by design**.

**Unity AABs (the engine branch).** A Unity bundle has no `project.godot`, so both tier CLIs used to
refuse it as unverifiable and it could never earn a Tier 0 record. Pointing `--project` at a Unity
project (one with `ProjectSettings/ProjectVersion.txt`) now **grades** the AAB from its own contents —
`unity-verify-manifest.mjs` (Tier 0) and `unity-audit-package.mjs` (Tier 0.5):

- **Tier 0** decodes the manifest with bundletool as for Godot, then: BILLING is required when the
  base dex carries `com/android/billingclient` classes; `targetSdk` is a **hard** check against the
  Play floor (36, since 2026-08-31); INTERNET is advisory unless billing is present; the package name is checked
  against `ProjectSettings.asset`'s `applicationIdentifier › Android`. The game-category check above
  applies too; Unity writes `android:appCategory="game"` when Player Settings › Other Settings ›
  App Category = Game (6.3+ default for new projects; older projects with `androidIsGame` off stay
  disabled — turn it on).
- **Tier 0.5** checks presence, not a Godot required set: a `base/dex/*.dex`; per packaged ABI
  `libunity.so` + `libmain.so` + a scripting runtime (arm64-v8a must carry `libil2cpp.so`); a
  `assets/bin/Data/` tree; and, when the base manifest declares BILLING, the billing client classes in
  the base dex. Declared forbidden roots apply as for Godot.
- **Fail closed:** an undecodable manifest, an unreadable dex/manifest/bundle, or a missing
  `targetSdk` is `unverifiable` — exit 2, **nothing recorded** (the same rule as above). Records carry
  `engine: "unity"`.
- **Interim override (owner decision, internal only).** A Unity build has no Unity-proven Tier 1 launch
  smoke yet. Until it does, the `approvedBy` override — scoped to the artifact hash, `versionCode`,
  store and track, unexpired, `requirements: ["launchSmoke"]` — substitutes for the Tier 1 smoke on the **internal** track only. On a
  Unity record it is **rejected on every other track**, `acknowledgedRisk` or not, and the block
  reason says so. It never substitutes for Tier 0, Tier 0.5 or Tier 3.

Full store-boundary detail (tracks, checklists, fastlane, IAP checklist): `_store-deployment.md`.

---

## 8. Harness tooling (shipped)

- `.playdreams/scripts/verify-manifest.mjs` (+ `.test.mjs`) — Tier 0, wired into `export-android.mjs --release`.
- `.playdreams/scripts/audit-package.mjs` (+ `.test.mjs`) — Tier 0.5, wired into `export-android.mjs --release`.
- `.playdreams/scripts/local-launch-smoke.mjs` (+ `.test.mjs`) — Tier 1 launch + render smoke.
- `.playdreams/scripts/android-frame-check.mjs` (+ `.test.mjs`) — the blank/content frame discriminator (shared by Tier 1 and any future device-matrix walk).
- `.playdreams/scripts/release-verify-record.mjs` (+ `.test.mjs`) — the `release-verify.json` writer/verifier (§7).
- `.playdreams/scripts/release-attest.mjs` (+ `-core.mjs`, `.test.mjs`) — the Tier 3 / Layer-D recording command (§4, Tier 3).
- `.playdreams/scripts/store-deploy.mjs` — the fail-closed store-upload/bundle gate (§7); see `_store-deployment.md`.
- Firebase Test Lab runbook (§4, Tier 2) — gcloud user-space install + SA/owner auth + Robo + gsutil results.

## 9. Related
`_android-export.md` (building the AAB) · `_store-deployment.md` (uploading it, the release-verify
gate, IAP-from-Play-track) · `security-guardrails.md` · `coding-standards.md` ·
`_godot-shader-specialist.md` (renderer/uniform limits) · `_godot-responsive-layout.md` §safe-area ·
`boot-smoke` skill (the editor-side gate this doc's Tier 0/1 complement, not replace).
