# Troubleshooting and FAQ

Most setup problems come down to four things: the PlayDreams key, the engine path, a stale MCP connection, or Claude Code not restarted. Run the checks below first. They take a minute and tell you which one it is.

## Run these first

From the project root:

```bash
node .playdreams/scripts/pd-key.mjs status              # is a key present, and from where
node .playdreams/scripts/preflight.mjs                  # engine binary, export templates, key source, MCP; what this box can build
node .playdreams/scripts/mcp-env-doctor.mjs             # ${VAR}s the MCP client cannot read from .env
node .playdreams/scripts/projection-build.mjs --check   # generated .claude/ layer in sync (exit 0 = yes)
```

Then, inside Claude Code, run `/mcp` and `/game-status`.

**Restart Claude Code after any change to `.env`, `.mcp.json` or the engine.** Claude Code loads commands and MCP servers only at startup. This fixes more problems than anything else on this page.

## Setup failures

**A command or skill is missing.** Claude Code was already open when you installed or updated the harness. Restart it.

**`/new-game` or `/setup-game` does not ask for a sign-in.** Right: setup prints the trial line and asks nothing. Sign in later with `pd-key.mjs connect` (see [PD key problems](#pd-key-problems)).

**The generated `.claude/` layer is out of sync.** `projection-build.mjs --check` exits non-zero. Never edit `.claude/skills`, `.claude/contexts` or `.claude/agents` by hand: a hook blocks it, and the next projection overwrites the file. Change the canonical file under `.playdreams/` and run `node .playdreams/scripts/projection-build.mjs`.

**You changed engines and something is half-switched.** Use one command: `node .playdreams/scripts/engine-switch.mjs <godot|unity|web>`. It refuses a dirty git tree. Commit first, or pass `--force` if you mean it. `/select-engine` runs it for you. Restart Claude Code afterwards.

**An update left `.harness-new` files next to yours.** The update kept your edited file and wrote the new one beside it. Merge or delete, then run `node .playdreams/scripts/resolve-sidecars.mjs --mark-resolved <path>` once.

## MCP servers not connecting

Run `/mcp` in Claude Code. A server that failed shows its error there.

1. **Restart Claude Code.** Any MCP change needs it, and a restart is the first fix for most failures.
2. **Check `.mcp.json` is in sync.** `node .playdreams/scripts/mcp-build.mjs --check` fails when it is not. Run `node .playdreams/scripts/mcp-build.mjs` to recompose it, then restart.
3. **Never edit `.mcp.json` by hand.** It is composed from `.playdreams/mcp-base.json` and the engine's `mcp.json`. `/select-engine` recomposes it.
4. **Put your own servers in `.playdreams/mcp-user.json`.** The format is `{ "mcpServers": { ... } }`. The harness never writes it, it is composed last, and it wins on a name clash. To drop a harness server, set its name to `null`. Then run `mcp-build.mjs` and restart.
5. **Check the key.** The hosted tools (game-design knowledge, CC0 Assets Library, templates) need a PlayDreams key. `pd-key.mjs status` says whether you have one.
6. **Check `${VAR}` values.** Claude Code expands `${VAR}` in `.mcp.json` from real OS environment variables only, never from `.env`. Servers the harness launches itself read `.env` through a launcher. Plain HTTP entries do not. `mcp-env-doctor.mjs` lists the gaps. The Unity entry is the usual case (see [Engine setup](engine-setup.md)).
7. **Accept the folder trust prompt.** Until you trust the folder, no project MCP server starts.

**A key turns a server on.** A server whose entry lists `requiresEnv` (Framelink Figma needs `FIGMA_PAT`) is left out of `.mcp.json` until its key is set. After you save such a key on the Keys page (`/playdreams-keys`), it tells you to run `node .playdreams/scripts/mcp-build.mjs`, then restart Claude Code.

**The studio will not open** (`studio_open` says it is not running, or `pd_status` shows `standalone`). `studio_open` then starts the studio itself, and `pd_status` names the reason in `studioError`. By hand, in the project folder: `node .playdreams/scripts/studio.mjs open --route keys`. It needs no PD key and no session. A project installed before the Art Studio store rule was added to `.gitignore` used to fail here (`STORE_NOT_IGNORED`). The studio now adds the rule itself, and an update adds it too.

To test one server outside Claude Code: `node .playdreams/scripts/mcp-probe.mjs pd-game-design-knowledge --from-base` (the game-design knowledge upstream the `playdreams` server forwards to). Exit 0 is a pass, 1 a failure, 2 means it could not tell (for example, a key is not set).

## Keys page problems

**Buttons missing on Keys.** The tab is locked: it came from a bookmark or the gear, or the studio restarted under it. The banner says so. Run `/playdreams-keys` to open an editable tab.

Every refusal names a code. None of them changed anything.

| Code | What happened | What you do |
|---|---|---|
| `FILE_CHANGED` | The file changed after the page loaded it (another tab, an editor, a script). | The page reloads the list. Make the change again. |
| `DEST_EXISTS` | A rename onto a name the file already holds. | Delete one of the two first. Nothing is overwritten. |
| `TARGET_HAS_KEY` | A move into a file that already holds the key. | Delete one copy first, then move. |
| `COPIED_NOT_REMOVED` | A move wrote the target but could not remove the source. Both files now hold the key. | Delete the old copy with its own Delete. It is never retried for you. |
| `CASE_CONFLICT` | A case variant (`openai_api_key`) is already in that file. Windows env names ignore case. | Delete or rename the variant first. |
| `CLIENT_EXPOSED` | The name starts with `VITE_`, `NEXT_PUBLIC_` or another client prefix. A bundler would copy it into shipped JavaScript. | Pick a name without the prefix. |
| `ACL_FAILED` | Windows could not lock the file to your user before writing, so nothing was written. | Check that you own the folder, then save again. |
| `KEY_VALUE` | You pasted one of your actual keys into the studio chat. It was not stored. | Put it on the Keys page instead. |

## PD key problems

The PlayDreams key (`PLAYDREAMS_MCP_TOKEN=pdk_...`) opens game-design knowledge, the CC0 Assets Library and the hosted template catalog. **Without it the harness still runs.** Those three are unavailable, and `match-template.mjs` falls back to the bundled catalog.

To set or paste the key without the command line, run `/playdreams-keys` (the Keys page: sign in with Google or GitHub, switch account, sign out of this device).

Commands:

```bash
node .playdreams/scripts/pd-key.mjs status     # add --json for the machine-readable form
node .playdreams/scripts/pd-key.mjs ensure     # confirm the key and save it for your other projects
node .playdreams/scripts/pd-key.mjs connect    # sign in free with Google or GitHub (--no-browser, --switch)
node .playdreams/scripts/pd-key.mjs rotate
node .playdreams/scripts/pd-key.mjs logout
```

**Where the key is read from, first hit wins:** the OS environment, the project `.env` layers, the publisher file, then `~/.playdreams/auth/pd-key.json`. Each source is checked on its own, so an old value in an earlier source never hides a good key in a later one. `PLAYDREAMS_MCP_TOKEN_FILE` overrides the key file path. `preflight.mjs` prints which source it used, never the value.

**How sign-in works.** `connect` tries your `gh` login, then your SSH key, then the browser (the PlayDreams connect page, with Google or GitHub). On the same machine the browser returns to a local listener, so there is no Approve click. On another device it shows a code: compare it with your terminal, then Approve. Approve only a code your own agent just showed you. A key is never issued on a username alone.

Every failure prints `[pd-key] <reason>` and then `Fix: <line>`. Common ones:

| Reason | What to do |
|---|---|
| `missing` | Sign in: `pd-key.mjs connect` |
| `trial-ended` | The 7-day or 1,500-call trial is over. Sign in free with Google or GitHub: `pd-key.mjs connect` |
| `trial-daily-limit` | The trial's 300 calls for today are spent (resets 00:00 UTC). Wait, or sign in: `pd-key.mjs connect` |
| `gh-token-invalid` | pd-auth did not accept the GitHub CLI token. `connect` goes on to SSH or the browser by itself. Fix it with `gh auth login`, or set `PLAYDREAMS_SIGNIN_GH=off` to skip this step |
| `missing-github` | Only `login` needs `--github <user>`. Use `connect` instead |
| `no-ssh-key-on-github` | Add an SSH key at github.com/settings/keys, or use browser approval |
| `ssh-sign-failed` | The key has a passphrase and no agent. Run `ssh-add`, or use browser approval |
| `device-code-expired` | Re-run `pd-key.mjs connect` |
| `access-denied` | You declined the browser approval. Re-run `login` |
| `verifier-mismatch` | The approval belongs to another session. Re-run `login --start` |
| `identity-mismatch` | The proof was for a different account. Re-run `login` with the right name |
| `rotated` | Your key was rotated. Re-run `login` |
| `unknown` | The service does not know this key. Remove it from `.env`, then re-run `login` |
| `untrusted-folder` | Accept the folder trust prompt in Claude Code, then reconnect MCP servers |
| `unreachable` | The sign-in service did not answer. Retry later |
| `not-allowlisted` | New sign-ups are paused. Retry later, or use an invite: `login --github <login> --invite <code>` |
| `device-flow-unavailable` | Browser approval is not enabled. Add an SSH key on GitHub and re-run |
| `quota-exhausted` | Daily quota reached. It resets at 00:00 UTC |
| `quota-unavailable` | Accounting is unavailable. Retry in a minute |
| `revoked`, `suspended`, `scope-forbidden` | Your access was removed or lacks a scope. Contact the maintainer |

The full table is in `.playdreams/agent-extensions/_pd-key-setup.md`.

**The browser page says "Finish with the code instead".** Loopback could not finish (a firewall, a sandbox, a different machine). Click it, then compare the code with your terminal and click Approve. `connect --no-browser` does this from the start.

**The sign-in tab did not open (popup blocked) in Art Studio.** Use the "Open sign-in page" link under the button. It opens the same page.

**`connect` skips SSH and goes to the browser.** The silent SSH path needs `github.com` in `~/.ssh/known_hosts` (run `ssh -T git@github.com` once and accept), and a key that is unencrypted or loaded in `ssh-agent` (`ssh-add`). Without them it falls through to the browser with no extra question.

**You know your key.** Paste `PLAYDREAMS_MCP_TOKEN=pdk_...` into the project `.env`, run `pd-key.mjs ensure`, then reconnect with `/mcp` or restart Claude Code.

**Windows: `status` warns about key file permissions.** A key file written by an old version can inherit extra groups. `status` names them and prints the `icacls` fix. A later `login` rewrites the file locked down.

## Engine not found

Short version: the harness reads **`GODOT_BIN`** for Godot, and has no path setting for Unity or web. Full detail is in [Engine setup](engine-setup.md).

- **Godot.** Put `GODOT_BIN=<path to the Godot executable>` in the project `.env`, or put `godot` on `PATH`. `node .playdreams/scripts/engine-version.mjs` prints the binary it resolved and its version, or says none was found. A `.env` value beats an OS variable of the same name.
- **Wrong Godot version.** A project needs the binary of its own minor (Godot 4.6+): a 4.7 project the 4.7 binary, a 4.6 project the 4.6 one. Export templates must match your exact build (`4.7.2.stable` needs the `4.7.2.stable` folder).
- **Unity.** `/select-engine unity` runs a three-layer check and refuses until it passes: Unity 6 project, plugin in `Packages/manifest.json` with the editor open, MCP reachable.
- **Web.** Nothing global to install. Each prototype carries its own `node_modules`. A smoke run that says `UNAVAILABLE` means Playwright is missing from the prototype: run `npm install` in it.

## Hooks blocking you

Hooks block on real conditions, and the message says which one. Read it. Most blocks are the harness working as designed:

- **Hand-editing generated files** (`.claude/skills`, `.claude/contexts`, `.claude/agents`, the vendored `_bmad/`). Edit the canonical source under `.playdreams/` and reproject.
- **Reading secrets** (`block-secret-reads.mjs`). Agents cannot read `.env` values into the transcript.
- **A commit with a secret in it.** The gitleaks pre-commit hook blocks. Enable the committed git hooks with `git config core.hooksPath .githooks`. If `gitleaks` is not on `PATH`, set `GITLEAKS_BIN`, otherwise the commit is blocked.
- **Engine gate.** Technical design is refused until the engine is resolved. Run `/select-engine`.
- **Template scan.** The first new `.gd` or `.tscn` file is blocked until `match-template.mjs` has run and been recorded.
- **Turn end.** A production turn that marked a feature done is blocked until validate, boot-smoke and capture are recorded.

**There is no switch to turn hooks off.** The repo ships no hook-profile or hook-disable setting, so fix the cause, not the hook. Never use `--no-verify` on a commit.

**Suspect no hook is firing at all?** Check `node .playdreams/scripts/hook-liveness.mjs --probe`. It counts hook heartbeats and runs the dispatcher over a payload that should be blocked.

## Where logs live

All under `.playdreams/var/` in your project. Local, not committed.

| What | Where |
|---|---|
| Gate ledger (stage, gates, engine gate) | `state/scope-state.json` |
| Per-feature verify record (validate, smoke, capture) | `state/feature-verify.json` |
| Hook heartbeat counters | `state/hook-liveness.json` |
| Cached Godot version | `state/engine-version-cache.json` |
| Last telemetry sync result | `state/last-sync.json` |
| Usage telemetry | `tracking/telemetry.jsonl` |
| Model runs | `tracking/model-runs.jsonl` |
| Phase changes | `tracking/milestones.jsonl` |
| Harness insights | `tracking/harness-insights.jsonl` |
| Paid image generation cost ledger | `jen/cost-ledger.jsonl` |
| Review findings | `reviews/` |

There is no single harness log for MCP servers. A server's connection error is in `/mcp`.

## FAQ

**Do I need the PlayDreams key?** No. The harness runs without it, and the first service call starts a free 7-day trial. After it ends, game-design knowledge, the CC0 Assets Library and hosted templates need a free sign-in with Google or GitHub.

**Can I change engines later?** Yes, with `/select-engine` or `engine-switch.mjs`. A Godot project can move between 4.6, 4.7 and 4.8 (any version ≥ 4.6) with `/upgrade-engine`. It does not install binaries or templates for you.

**Does the harness send data anywhere?** Usage telemetry is on by default and disclosed on screen before the first upload. `HARNESS_TELEMETRY=none` in the project `.env` turns usage telemetry off. Harness insights and agent lessons have their own switches, `PLAYDREAMS_REPORT_INSIGHTS=off` and `PLAYDREAMS_SHARE_LESSONS=off` (both recommended on); see `TELEMETRY.md`.

**Where do I add settings?** In the project `.env`, copied from `.env.example`. `node .playdreams/scripts/env-sync.mjs --explain` shows which file each key came from. Names only, never values.

**Still stuck?** Run the four checks at the top and keep their output. It is what anyone helping you will ask for.
