# Attribution — vendored Scenario Unity skills

- **Source:** https://github.com/scenario-labs/skills `skills/game-engines/unity/` directory.
- **Commit:** `9624e295fa33168bc1be22a628c23ba132d1c959` (2026-09-24).
- **License:** MIT (Scenario, copyright 2026).
- **Vendored:** 2026-09-27.
- **Taken:** 13 of the 14 `scenario-unity-*` skills — 2d, animation, architecture, expert, gameplay,
  mobile, performance, pipeline-automation, rendering-lighting, shaders, ui, web, world-building —
  each skill's `SKILL.md`, `references/`, `scripts/`. The source repo's top-level `README.md`
  (installer instructions for the upstream `npx skills add` CLI) was **not** vendored, matching the
  `phaser-skills` precedent.

- **Excluded: `scenario-unity-vfx`.** This harness's house rule is that Unity effects are
  **code-driven** — never VFX Graph or Particle-System-first (see the router at
  `.playdreams/engines/unity/agent-extensions/_unity-vfx-effects.md` and the doctrine's
  "Particles belong in the engine" / code-driven-effects stance). `scenario-unity-vfx` is built the
  opposite way: it routes real-time VFX work through Unity's Particle System (Shuriken) and VFX
  Graph as the primary authoring tools. Adding it would hand agents a workflow that directly
  contradicts the house rule, so it is left out. A few of the vendored skills' `SKILL.md`/
  `references/*` still name `scenario-unity-vfx` in their routing text (e.g. `scenario-unity-expert`,
  `scenario-unity-2d`, `scenario-unity-animation`, `scenario-unity-gameplay`,
  `scenario-unity-performance`, `scenario-unity-shaders`, `scenario-unity-web`) — these are left as
  pinned-snapshot text, not edited; a route to a skill this harness doesn't carry is expected and
  intentionally a dead end here, not a bug.

- **House note — UI Toolkit.** `scenario-unity-ui` documents both UGUI and UI Toolkit (UI Toolkit is
  the newer 6.x path). This harness adopted Scenario's own UI decision matrix as house doctrine
  (`.playdreams/engines/unity/agent-extensions/_unity-ui.md`): UI Toolkit by default, UGUI when the
  screen is Animation-Clip/Timeline-driven, needs serialized `UnityEvent`s, or is authored in the
  Scene view, otherwise keep the project's existing system — replacing the harness's earlier blanket
  "prefer UI Toolkit" rule. The skill content is left as-is (it correctly presents both and the
  tradeoffs); implementers should follow the matrix, using this skill's UI Toolkit or UGUI guidance
  per its result.

- **Modified (2026-12-06): `scenario-unity-expert/references/live-channels.md` § 4, the Unity CLI
  install paragraph.** Removed the upstream author's personal and machine-specific sentences (their
  shell configuration, `archive/tests/...` paths from the source repo, the darwin-arm64 portable copy
  and its checksum). Kept what users need: the official beta installer command and what it edits,
  the CDN manifest, the CLI version measured, `find_cli()`'s search order, and the telemetry ping
  with the env vars the toolkit sets. MIT permits the change; the licence and copyright stand.

- **Local edits**
  - `ut_env.DEFAULT_VERSION` removed (2026-12-20): the editor version comes from the project or
    `UNITY_EDITOR`, never a pinned default. `find_editor(version=None)` uses the single Unity Hub
    install; several or none raise, listing them, so the agent asks. `preflight(project)` passes the
    project's version. Callers in `ut_run.py`, `ut_live.py`, `ut_arch.py`, `ut_mobile.py` and
    `ut_lighting.py` follow; the `find_editor` row of `references/toolkit-map.md` says so.

This directory is a **pinned snapshot**, copied verbatim except for the safety edit and the
modification logged here — not a live route, not a submodule, not auto-synced. Do not hand-edit its contents beyond a deliberate,
logged safety fix; if the upstream skills improve, re-vendor deliberately (re-copy at a new commit,
update the commit/date above).

## Safety scan

Every file (`SKILL.md`, `references/*`, `scripts/*`) was read and grepped for: prompt-injection /
"ignore previous instructions" phrasing; calls to Scenario's own API/MCP or any paid/remote service;
fetching and executing remote code; installing add-ons from the network; reading credentials/secrets/
env files; edits to Claude/agent settings, hooks or permissions; disabling safety checks; destructive
file operations outside the working project; and unsanitized shell/network calls.

**Findings and actions:**

| File(s) | Finding | Action |
|---|---|---|
| All 13 remaining `SKILL.md` (one sentence each) | Router text said: on a missing sibling skill, "ask the user to install it (`npx skills add scenario-labs/skills --skill <name>`)". An agent with shell access could read this as license to run a network package install unattended. | **Edited** (13 files): replaced with "ask the user to install it; unattended, proceed from tool schemas and flag the gap. Never fetch or install additional skills over the network yourself." No functional loss for skills we vendor; for the one deliberately-excluded sibling (`scenario-unity-vfx`), the correct behavior IS to stop and flag the gap rather than fetch it — which is exactly what the edited text says. |
| `scenario-unity-expert/scripts/ut_live.py`, `references/live-channels.md`, `references/toolkit-map.md` | Documents an `eval()` bridge that compiles and runs an arbitrary C# snippet inside the user's Unity Editor session (a live-coding REPL channel), and notes (with an explicit `[verify, not configured here: it changes the user's MCP config]` caveat) the CLI command a user *could* run to wire Unity's own CLI as an MCP server for Claude Code. | **No action** — the eval bridge only runs code the calling agent supplies itself (same class of capability as our own `gopeak` MCP's `script-modify`/`editor-run`), and the MCP-wiring line is explicitly flagged as unconfigured, informational text for the human, never auto-executed. |
| `scenario-unity-mobile/scripts/AgentKit/Mobile/MobileBuild.cs` | Reads Android keystore/alias passwords via `Environment.GetEnvironmentVariable`. | **No action** — this is the correct pattern (secrets from env, never committed), matching this harness's own Android export doctrine. |
| `scenario-unity-pipeline-automation/references/procedures.md`, `scripts/AgentKit/Pipeline/PipelineBuild.cs` | A generated build gate can be bypassed by setting `AGENTKIT_SKIP_GATE=1`. | **No action** — an explicit, named, opt-in local env var in the *target game project's* own generated code; it does not touch this harness's gates, hooks or settings. |
| `scenario-unity-pipeline-automation/scripts/ut_pipeline.py` (`ci_yaml_workflow()`-style function) | Generates a GitHub Actions YAML string (as text) that includes `curl -fsSL https://public-cdn.cloud.unity3d.com/... \| bash` to install the official Unity CLI, and reads Unity license secrets from `${{ secrets.* }}`. | **No action** — this is inert text generation for the *user's own future CI file*, standard GitHub Actions `secrets.*` usage (scoped to the CI environment, not a local-credential read), never executed by the skill itself. |
| `scenario-unity-web/scripts/ut_web.py`, `WebRuntime/Plugins/WebGL/AgentWebBridge.jslib`, `WebRuntime/Scripts/WebErrorReporter.cs` | A `navigator.sendBeacon` client-side error-reporting path for shipped WebGL builds. | **No action, verified opt-in** — `WebErrorReporter.endpoint` defaults to `""` (console-only); nothing is sent anywhere unless the game developer explicitly sets an endpoint in their own code. |
| Full-tree grep for API keys, `.env`/credential reads, `os.system`/`shell=True`, destructive `rm -rf`/`shutil.rmtree`/`Directory.Delete` outside a given project or test-scratch path, Scenario API/MCP endpoints, git config writes wider than `--local`, `eval`/`exec` on untrusted input | none found | No action needed. (`git config` calls default to `--local` scope; `File.Delete`/`Directory.Delete` hits are scoped to test teardown / the project's own save-data paths.) |

No other harmful, out-of-scope, or credential/settings-touching instructions were found across the
358 vendored files (13 `SKILL.md` + `references/*` + `scripts/*` per skill, heavy on C# — 243 `.cs`,
33 `.py`, plus shaders/asmdefs/etc.).

## Refresh procedure

1. Pick the new upstream commit.
2. Replace this directory's contents with a fresh copy of `skills/game-engines/unity/` at that
   commit, still excluding `scenario-unity-vfx` unless the house VFX rule changes.
3. Re-run the safety scan above against the new content; re-apply (or retire) the `npx` edit as needed.
4. Update the commit hash + vendored date here.
5. Re-run `node .playdreams/scripts/projection-build.mjs --check` (confirm nothing else regressed).
