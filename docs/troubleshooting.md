# Troubleshooting and FAQ

Most problems come from one of four causes: the PlayDreams key, the engine path, a stale MCP connection, or Claude Code not restarted.

## Run these first

From the project root:

```bash
node .playdreams/scripts/pd-key.mjs status              # PlayDreams key: present, and from where
node .playdreams/scripts/preflight.mjs                  # engine, export templates, key source, MCP; what this machine can build
node .playdreams/scripts/mcp-env-doctor.mjs             # ${VAR}s the MCP client cannot read from .env
node .playdreams/scripts/projection-build.mjs --check   # generated .claude/ layer in sync (exit 0 = yes)
```

Then, in Claude Code, run `/mcp` and `/game-status`.

**Restart Claude Code after any change to `.env`, `.mcp.json` or the engine.** Claude Code loads commands and MCP servers only at startup, so a restart fixes more problems than anything else on this page.

## Setup

- **A command or skill is missing:** Claude Code was already open when you installed or updated the harness. Restart it.
- **Setup did not ask you to sign in:** that is expected. Setup prints the trial line and asks nothing. Sign in whenever you like ([PlayDreams key problems](#playdreams-key-problems)).
- **`.claude/` is out of sync** (`projection-build.mjs --check` exits non-zero): never edit `.claude/skills`, `.claude/contexts` or `.claude/agents` by hand. Change the source under `.playdreams/` and run `node .playdreams/scripts/projection-build.mjs`.
- **An engine is half-switched:** run `node .playdreams/scripts/engine-switch.mjs <godot|unity|web>` (`/select-engine` does the same). It refuses a dirty git tree: commit first, or pass `--force`. Restart afterwards.
- **`.harness-new` files appear next to yours:** an update kept your edited file and wrote the new version beside it. Merge or delete it, then run `node .playdreams/scripts/resolve-sidecars.mjs --mark-resolved <path>` ([Updating](updating-and-removing.md)).

## MCP servers not connecting

`/mcp` shows each failed server and its error.

1. **Restart Claude Code.**
2. **Accept the folder trust prompt.** No project MCP server starts until you accept it.
3. **Recompose `.mcp.json`:** `node .playdreams/scripts/mcp-build.mjs --check` fails when it is out of date. Run `mcp-build.mjs`, then restart. Never edit `.mcp.json` by hand. Your own servers go in `.playdreams/mcp-user.json` ([Recommended add-ons](recommended-mcps.md)).
4. **Check the key:** the hosted tools (game-design knowledge, CC0 Assets Library, templates) need a PlayDreams key (`pd-key.mjs status`).
5. **Check `${VAR}` values:** Claude Code expands them from OS environment variables only, never from `.env`. `mcp-env-doctor.mjs` lists the gaps. Unity is the usual case ([Engine setup](engine-setup.md#unity)).

**A server that needs a key is missing.** A server with `requiresEnv` (the Figma bridge needs `FIGMA_PAT`) is left out until its key is set. After you save the key, run `node .playdreams/scripts/mcp-build.mjs` and restart.

**The Art Studio does not open.** `studio_open` starts the studio itself when it is not running, and `pd_status` names the reason in `studioError`. To open it by hand from the project folder, run `node .playdreams/scripts/studio.mjs open`. It needs no PlayDreams key and no session.

**Test one server outside Claude Code:** `node .playdreams/scripts/mcp-probe.mjs pd-game-design-knowledge --from-base`. Exit 0 means pass, 1 means fail, and 2 means undetermined (for example, a key is not set).

## Keys page problems

**Buttons are missing:** the tab is locked because it came from a bookmark or the gear, or the studio restarted. Run `/playdreams-keys` to open an editable tab.

Every refusal names a code, and none of them changed anything:

| Code | What happened | What you do |
|---|---|---|
| `FILE_CHANGED` | The file changed after the page loaded it | The list reloads. Make the change again |
| `DEST_EXISTS` | A rename onto a name the file already has | Delete one of the two first |
| `TARGET_HAS_KEY` | A move into a file that already holds the key | Delete one copy, then move |
| `COPIED_NOT_REMOVED` | A move wrote the target but could not remove the source | Delete the old copy with its own Delete |
| `CASE_CONFLICT` | A case variant (`openai_api_key`) is already in the file | Delete or rename the variant |
| `CLIENT_EXPOSED` | The name has a client prefix (`VITE_`, `NEXT_PUBLIC_`, ...) that bundlers ship | Pick a name without the prefix |
| `ACL_FAILED` | Windows could not lock the file to your user, so nothing was written | Check that you own the folder, then save again |
| `KEY_VALUE` | You pasted one of your keys into the studio chat. It was not stored | Put it on the Keys page |

## PlayDreams key problems

Without a PlayDreams key the harness still runs. Only game-design knowledge, the CC0 Assets Library and the hosted template catalog are unavailable. Sign-in, the trial and key storage are explained in [Sign-in and keys](sign-in-and-keys.md).

```bash
node .playdreams/scripts/pd-key.mjs status     # --json for machine-readable output
node .playdreams/scripts/pd-key.mjs ensure     # confirm the key and save it for your other projects
node .playdreams/scripts/pd-key.mjs connect    # sign in with Google or GitHub (--no-browser, --switch)
node .playdreams/scripts/pd-key.mjs logout
```

Every failure prints `[pd-key] <reason>` and a `Fix:` line:

| Reason | What to do |
|---|---|
| `missing` | Sign in: `pd-key.mjs connect` |
| `trial-ended` | The 7-day or 1,500-call trial is over. Sign in (free): `pd-key.mjs connect` |
| `trial-daily-limit` | The trial's 300 calls for today are used up (resets 00:00 UTC). Wait, or sign in |
| `denied`, `expired` | You cancelled on the sign-in page, or it timed out. Run `connect` again |
| `rotated` | Your key was rotated. Sign in again |
| `unknown` | The service does not know this key. Remove it from `.env` and sign in again |
| `untrusted-folder` | Accept the folder trust prompt in Claude Code, then reconnect the MCP servers |
| `unreachable` | The sign-in service did not answer. Retry later |
| `not-allowlisted` | New sign-ups are paused. Retry later |
| `sign-in is website-only now` | You used a retired sign-in method. Run `pd-key.mjs connect` |
| `quota-exhausted` | Daily quota reached. It resets at 00:00 UTC |
| `quota-unavailable` | Accounting is unavailable. Retry in a minute |
| `revoked`, `suspended`, `scope-forbidden` | Access was removed or lacks a scope. Contact the maintainer |

- **The page says "Finish with the code instead":** the browser could not hand back to your terminal (a firewall, a sandbox, another machine). Click it, check that the code matches your terminal, then click Approve. `connect --no-browser` uses this flow from the start.
- **The sign-in tab did not open in Art Studio (popup blocked):** use the "Open sign-in page" link under the button.
- **You already have a key:** paste `PLAYDREAMS_MCP_TOKEN=pdk_...` into `.env`, run `pd-key.mjs ensure`, then reconnect with `/mcp` or restart.
- **Windows: `status` warns about key file permissions:** it prints the `icacls` fix. Signing in again also rewrites the file locked down.

## Engine not found

See [Engine setup](engine-setup.md) for details.

- **Godot:** set `GODOT_BIN` in `.env`, or put `godot` on `PATH`. `node .playdreams/scripts/engine-version.mjs` prints the binary and version it found.
- **Wrong Godot version:** the binary must match the project's minor version, and export templates must match the exact build (`4.7.2.stable` needs the `4.7.2.stable` folder).
- **Unity:** `/select-engine unity` refuses until three checks pass: a Unity 6 project, the plugin in `Packages/manifest.json` with the editor open, and a reachable MCP.
- **Web:** `UNAVAILABLE` from a smoke run means Playwright is missing from the prototype. Run `npm install` in it.

## Hooks blocking you

The block message names the condition. Most blocks are the harness working as designed:

- **Editing generated files** (`.claude/skills`, `.claude/contexts`, `.claude/agents`, `_bmad/`): edit the source under `.playdreams/` and reproject.
- **Reading secrets:** agents cannot read `.env` values into the transcript.
- **A commit containing a secret:** the gitleaks pre-commit hook blocks it. Enable the hooks with `git config core.hooksPath .githooks`. If `gitleaks` is not on `PATH`, set `GITLEAKS_BIN`.
- **Engine gate:** technical design waits for `/select-engine`.
- **Template scan:** the first new `.gd` or `.tscn` file waits until `match-template.mjs` has run.
- **Turn end:** a production turn that marks a feature done waits until validate, boot-smoke and capture are recorded.

Fix the cause, not the hook. Never commit with `--no-verify`. If you suspect no hook fires at all, run `node .playdreams/scripts/hook-liveness.mjs --probe`.

## Where logs live

Everything is under `.playdreams/var/` in your project, local and not committed.

| What | Where |
|---|---|
| Gate ledger (stage, gates, engine) | `state/scope-state.json` |
| Per-feature verify record | `state/feature-verify.json` |
| Hook heartbeats | `state/hook-liveness.json` |
| Model runs | `tracking/model-runs.jsonl` |
| Phase changes | `tracking/milestones.jsonl` |
| Image generation costs | `jen/cost-ledger.jsonl` |
| Review findings | `reviews/` |

There is no harness log for MCP servers. `/mcp` shows each server's connection error.

## FAQ

**Do I need a PlayDreams key?** It is recommended, and you can start without one: a free trial key starts on the first hosted call. To keep using the hosted services after the trial, sign in free with Google or GitHub.

**Can I change engines later?** Yes, with `/select-engine`. A Godot project moves between versions (4.6 and newer) with `/upgrade-engine`, which does not install binaries or templates.

**Does the harness send data anywhere?** See [TELEMETRY.md](../TELEMETRY.md).

**Where do settings go?** In the project `.env` ([Setup](setup.md)). `node .playdreams/scripts/env-sync.mjs --explain` shows which file each key came from, by name only.

**Still stuck?** Run the four checks at the top and keep their output. Anyone helping you will ask for it.
