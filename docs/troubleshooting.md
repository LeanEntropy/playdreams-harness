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

**"The studio was not opened: its sign-in could not be hidden from other programs" (Windows).** The studio needs Windows PowerShell to pass the sign-in on safely. Allow it for your user, then try again.

**"The studio was not opened: no browser was found" (Windows).** Set Chrome, Edge or Firefox as the default browser, then try again.

**A paid image or video is missing after a session closed.** Ask Claude for `pd_status` before you repeat it: `unsettledPaidJobs` lists the jobs that may have been charged. A video with a job number arrives by itself in the next session. See [Costs and budget](costs-and-budget.md).

**A closed session's server is still running.** It can wait up to 10 minutes for a running paid call. If you end it by hand, the job may be charged without a result.

**"This studio link was already used."** Each link works once. If the studio is open in another tab, use that one. If it isn't, another program may have signed in: close every session and terminal that runs the studio, then open it again.

**"The studio did not answer."** The sign-in stops after 15 seconds without an answer. Open the studio again with `/art-studio`.

**A finished `claude -p` run doesn't exit while the Art Studio is open.** It waits up to 8 hours for your next studio message. For scripts, switch that off: `PLAYDREAMS_STUDIO_WAKE=0 claude -p "..."`, or in PowerShell `$env:PLAYDREAMS_STUDIO_WAKE = "0"` first, in a window you use only for scripts.

**The studio signed you out after a browser restart.** That is expected: the keys are never saved on disk. Open it again with `/art-studio`.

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
- **"This game is on Godot 4.7, but this computer has Godot 4.8":** nothing was changed. To stay, run `node .playdreams/scripts/set-godot-bin.mjs "<path to a 4.7 program>"`. To move, run `/upgrade-engine 4.8`, then test the game.
- **"The harness recorded Godot 4.8 for this game", but the game is on 4.7:** an older harness version changed the record. Run `/upgrade-engine --fix-record`. It runs no tests and changes no game file.
- **Wrong Godot version:** use a binary with the project's minor version. An export with another one only warns, but Godot itself may fail. Export templates must match the exact build (`4.7.2.stable` needs the `4.7.2.stable` folder).
- **Godot hangs while importing:** close Godot, then run `node .playdreams/scripts/jen-import-presets.mjs --repair <game folder>` from the project folder. It repairs `.import` files from harness versions before v1.212.0 and keeps your own import settings.
- **Unity:** `/select-engine unity` refuses until three checks pass: a Unity 6 project, the plugin in `Packages/manifest.json` with the editor open, and a reachable MCP.
- **Web:** `UNAVAILABLE` from a smoke run means Playwright is missing from the prototype. Run `npm install` in it.
- **A Phaser game keeps its old shape after the phone turns** (part of the screen stays empty and taps miss): on Phaser 4, run `npm install phaser@^4.2.1` in the game's folder and build again. On Phaser 3, see the note in `.playdreams/engines/web/agent-extensions/_phaser-engineering.md`.

## Android app problems (Phaser and three.js)

- **"no phone is connected":** turn on USB debugging in the phone's Developer options, use a data cable and accept the question on its screen.
- **Several devices are connected:** add `--serial <device>`. The message lists them.
- **"a live run is using the Android project":** press Ctrl+C in the window where it runs.
- **The app stopped working after a live run:** that is expected. Run `mobile-release.mjs debug --id <id> --install`.
- **The dev server did not stop:** `web-dev-server.mjs stop` names the port of the program that is still running. End that program by hand.

## Hooks blocking you

The block message names the condition. Most blocks are the harness working as designed:

- **Editing generated files** (`.claude/skills`, `.claude/contexts`, `.claude/agents`, `_bmad/`): edit the source under `.playdreams/` and reproject.
- **Reading secrets:** a command or file tool that would read `.env` values, keys, sign-in files such as `credentials.json` or `.netrc`, or copies of them, is refused. A command that only names the file (a search for the text `.env` in a log, `ls`, `test -f`) runs.
- **Copying a folder with a `.env` in it:** a copy on this computer runs, with a note that names the file. Sending it elsewhere, or printing the archive, is refused. Leave the file out (`--exclude .env`), or run the command yourself with the `!` prefix.
- **Unpacking or downloading into `.playdreams`:** refused, because it could replace your spending limits. Run the command yourself with the `!` prefix.
- **Changing files in `.playdreams/scripts` or `.playdreams/hooks`, or deleting `.playdreams`:** refused for agents in a game project. Run the update to get released files. `.harness-new` files that an update left can be adopted. For your own version, use your editor, or run the command yourself with the `!` prefix.
- **"too long or too nested for the guard to check", or a harmless command is refused:** ask the agent to split the command, or run it yourself with the `!` prefix.
- **What the secret guard can miss:** it stops accidents, not a determined program. It doesn't see a `.env` loaded with `node --env-file`, a file name put together while the command runs, a script written by an earlier command, `docker build .`, or `netlify deploy` without `--dir`. The folder check looks for `.env` files, not key files.
- **A commit containing a secret:** the gitleaks pre-commit hook blocks it. Enable the hooks with `git config core.hooksPath .githooks`. If `gitleaks` is not on `PATH`, set `GITLEAKS_BIN`.
- **Engine gate:** technical design waits for `/select-engine`.
- **Template scan:** the first new `.gd` or `.tscn` file waits until `match-template.mjs` has run.
- **Marking a feature done is refused:** the message lists the missing, failed or outdated proof and what to run. To close it without proof, type `! node .playdreams/scripts/scope-state.mjs set-feature --status done --unverified "<reason>"` yourself; the feature then shows as "done, not verified".
- **Turn end:** a production turn that marks a feature done waits until validate, boot-smoke and capture are recorded.
- **Turn end, after you changed finished code (Godot and Unity):** the message names the checks to run again. To accept the change without them, end the turn again.
- **Every command, read or edit is blocked with `blocking because onFailure is "block"`:** the safety check itself failed: `node` was not found, a file in `.playdreams/hooks/` is missing, or the check hung or crashed. Run `node --version`, and restore the hook file from Git or with an update. To keep working meanwhile, open `.claude/settings.json` in an editor and change `"onFailure": "block"` to `"onFailure": "continue"` on the `PreToolUse` entry; a failed check then stops nothing. Don't delete the line: updates add it back as `block`.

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
