# Unity required-MCP preflight (three layers)

Run by `/select-engine unity` before resolving the engine gate. Refuse to proceed until all green;
on any failure print the exact remediation + the pointer to `.playdreams/engines/unity/VERSION.md`, then STOP.

1. **Unity ≥ 6 project** (6000.x tested; 7000.x accepted, untested) — `ProjectSettings/ProjectVersion.txt`
   has `m_EditorVersion: 6000.*` or later, and
   `Assets/` + `Packages/manifest.json` exist.
2. **Component 1 — editor plugin** — `Packages/manifest.json` has `com.ivanmurzak.unity.mcp` in
   `dependencies` AND the OpenUPM `scopedRegistries` entry scoped to `com.ivanmurzak`, and the
   **Unity editor is open** on the project.
3. **Component 2 — Codex MCP reachable** — `ToolSearch "unity mcp"` returns tools (or a
   `node .playdreams/engines/unity/mcp-wrap/cli.mjs status --path <unityProjectDir>` succeeds). If the server isn't in `.codex/config.toml` yet, or the values aren't set,
   this can only pass **after `/select-engine` step 4 writes it and the user configures it +
   restarts** — so if it's not reachable, complete steps 4–5 of the command, then STOP and tell the
   user to configure Component 2 (`.env` relay vars or a local server in `.codex/config.toml`)
   and **restart Codex**, then re-run `/select-engine unity` to finish (the gate resolves on
   the next run once the MCP is live).

**Step 3 in detail.** The server is in `.codex/config.toml`. Set `UNITY_MCP_URL` and `UNITY_MCP_TOKEN` in `.env` and run
`node .playdreams/scripts/mcp-build.mjs`: it writes the server, or says what is missing. Codex takes the key
only from its own environment, so the user starts it with
`node .playdreams/scripts/env-run.mjs --only UNITY_MCP_TOKEN -- codex`. The check itself: the tools of the
server `unity` are in the tool list, or `cli.mjs status` succeeds.

## Warming a Unity worktree (fast first open)

A fresh Unity worktree cold-imports every asset on first open (~40 min on a large project). Copying an
existing warm checkout's `Library/` in first turns that into a ~2-minute reimport-the-diff (and
carries `Library/PackageCache/`, fixing the first-run package-resolution / MCP-bridge race). Workflow:

1. `git worktree add <worktree> <branch>` — create the fresh worktree.
2. **Close Unity on the SOURCE checkout.** Copying a mid-write `Library/` yields a torn cache; the
   warmer refuses while `Temp/UnityLockfile` exists.
3. `node .playdreams/scripts/warm-worktree.mjs <worktree> --from <src>` — copies `Library/` from the
   source into the worktree (`--dry-run` to preview, `--force` to overwrite an existing one).
4. Open the worktree in Unity — it reimports only what changed.

**Hard don'ts:** never symlink/junction `Library/` (the warmer always does a real recursive copy);
never share one `Library/` between two live editors. **Editor version must match** — the warmer
refuses if the source and worktree `ProjectSettings/ProjectVersion.txt` differ (a hash-keyed
`Library/` from another editor version is invalid). Same commit is NOT required — the cache is
content-hash keyed, so warming across commits still helps.

**Note (non-blocking):** the accelerated `mcp-wrap` path (used only when
`PLAYDREAMS_UNITY_MCP_WRAP=1`) additionally needs its own one-time per-project setup —
`mcp-wrap/setup.mjs` (local mode + reflection enabled) and `mcp-wrap/install.mjs` (the
`PlayDreams.MCP.Editor` C# helpers deployed) — before it's usable; check with
`node .playdreams/engines/unity/mcp-wrap/cli.mjs status` / `version`. This is not part of the
engine-gate preflight above — raw `unity-mcp-cli` reachability (step 3) is the only requirement to
resolve the gate; the wrapper degrades to raw CLI on its own if not set up.

## Env for Unity tools the harness does not launch

- **Batchmode builds:** run them through `node .playdreams/scripts/env-run.mjs -- Unity -batchmode …`
  so the build sees the resolved project and publisher config (`_env-config.md` § env-run).
- **The `unity` MCP entry** (`engines/unity/mcp.json`) is an HTTP relay entry for the user-installed
  bridge (com.ivanmurzak.unity.mcp, not bundled, like Unity itself). It reads `${UNITY_MCP_URL}` /
  `${UNITY_MCP_TOKEN}` from the OS env only, never `.env`; or replace it with your local MCP server
  (`mcp-user.json`).
- **`UNITY_MCP_*`** are project keys. To hand them to a Codex session without persisting them:
  `node .playdreams/scripts/env-run.mjs --only UNITY_MCP_URL,UNITY_MCP_TOKEN -- codex`.
- **WebGL builds** are not scanned automatically: run
  `node .playdreams/scripts/env-bundle-scan.mjs <build-dir>` before publishing one.
