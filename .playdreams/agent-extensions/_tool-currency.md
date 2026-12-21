# Tool currency (`[tools]`)

External tools are the user's. The harness ships no tool versions, never holds a project on an old
one and never updates anything on its own. The one thing it owns: what it launches is safe (every
hop of an install — PATH shim, package dir, entry — is canonicalised and contained).

| Situation | What the harness does |
|---|---|
| An install exists (project-local, the old `mcp-servers` copy, global npm, a bin on PATH outside the project) | Uses it as-is. Never reinstalls over it, never installs a second copy beside it, never updates it |
| No install exists | `tool-currency.mjs install` installs the newest stable release past the release age, and records it |
| A newer version exists anywhere | Nothing blocks, caps or downgrades it. There is no max version |
| Below a policy `min`, in a `knownBad` range, off a pair rule | One info line in the banner and `status`. Nothing is enforced |
| An update | Only when the user runs it, or accepts `plan` / `apply` |

**Trust boundary.** An npm shim on PATH (a symlink, or npm's `.cmd`/`.ps1`/sh cmd-shim) is followed
to the file it runs, and every hop — shim, target, package dir, entry — must sit outside the
project; a failed hop is rejected and never launched any other way. A command on PATH that is not an
npm shim (Volta, pnpm, your own script) outside the project is your own tool: the harness runs it as
your shell would and does not parse it. The project's own `node_modules` (the root's or the game
dir's) is repo-controlled and is never a source: a tool installed only there is not launched, and
`install` gives it its own copy in `.playdreams/mcp-external` (an accepted duplicate).

## Install

`node .playdreams/scripts/tool-currency.mjs install [--offline] [--dry-run]` — the tools this
project needs (context7 and figma-developer-mcp everywhere, gopeak for Godot, unity-mcp-cli for
Unity). One line per tool: `found <from> <v>`, `restored <v>` (the project record:
`.playdreams/mcp-external/resolved.json` + the active lock), `installed <v>`, `pruned <pkg>`
(no longer needed, or now satisfied by a global install), `not installed: <reason>`. It probes each
new tool once, as a report only: a failed check (exit, timeout, an unknown protocol, a missing tool)
is a warning line and never removes anything. A Unity plugin/CLI major mismatch is an info line,
never a cap. Offline,
or with the registry unreachable, a new tool comes from the `tool-latest` cache; with nothing cached
it says so and exits 2 — the harness works without it. A tool a global install satisfies is recorded
with its integrity when npm left one in the global prefix's hidden lockfile; otherwise the record is
`version-only`, and restoring it on another machine needs the registry or a `tool-latest` cache entry
to pin the integrity first (an npm tarball cache alone is not enough offline). `install-into.mjs` runs it after an install
(`--no-tools` skips); `/select-engine` runs it after an engine switch.

## How MCP servers launch

The third-party stdio servers (context7, framelink-figma, gopeak) launch as
`node .playdreams/scripts/mcp-env-launch.mjs --pkg <pkg>[:<bin>] [--map DEST=SRC]`.
`.playdreams/mcp-external/` is PROJECT-OWNED: harness updates never write it; updates are yours.

- **Resolve.** `--pkg` resolves the existing install (`lib/local-pkg.mjs`, every hop contained) and
  runs its entry with node. While a project's migration is unfinished it falls back, labelled on
  stderr, to the old `.playdreams/mcp-servers` copy.
- **Never npx.** npx resolves a project root by walking UP from the cwd, so a harness inside a foreign
  monorepo (e.g. a pnpm workspace) makes npm's Arborist die with `Cannot read properties of null
  (reading 'package')`. The server then never appears and no error surfaces anywhere. GoPeak was
  once `npx -y gopeak` to keep the ship surface small; an optional tool that is silently absent is
  worse than a small install. context7 was `@latest`: the install now records the exact version,
  `status` reports newer ones, and nothing caps an update (its docs are fetched live anyway).
- **Env shim.** An MCP client expands `${VAR}` only from real OS env vars, never from `.env`. The
  shim reads the project files and the publisher file and injects each `--map` var
  (`FIGMA_API_KEY=FIGMA_PAT`, `GODOT_PATH=GODOT_BIN`), warning on stderr (never stdout, the JSON-RPC
  channel) when one is absent. Without it figma-developer-mcp hard-exits on a missing key and gopeak
  boots with an empty Godot path.
- **Key-gated servers.** An entry with `requiresEnv: [VAR]` composes only when every VAR has a
  value (project files, publisher file or OS env); `mcp-build.mjs` names what it left out. framelink-
  figma needs `FIGMA_PAT`, and `tool-currency.mjs install` fetches figma-developer-mcp only when
  `.mcp.json` launches it (registry `uses.mcpServer`).
- `node .playdreams/scripts/preflight.mjs` reports `mcpLocalServers`.

The SessionStart `[tools]` block says when an external tool the project uses (an MCP server, a CLI,
an editor, a web dependency, an Android SDK component) is below a floor or has a newer version.
**Advisory, never a gate.** The runtime gates (validate, boot-smoke, web-smoke) catch real breakage.

## Lines

| Line | Meaning | Repeats |
|---|---|---|
| `[tools] <tool> <v> is below the harness minimum … It still runs; update it if you like.` | Below the policy minimum, in a known-bad range, or off a pair rule (info only) | Every startup until fixed, snoozed (max 7 days) or dismissed |
| `[tools] updates: <tool> <v> → <target> (…)` | A newer version passed the policy and the 7-day release age | At most once per 7 days per tool and target |
| `[tools] Godot <v> is out …` | A new Godot minor. Advice stays in the project's minor | Until dismissed |
| `[tools] ! an update of <tool> was interrupted …` | A crash left an update journal unfinished | Every startup until `recover` |
| `[tools] a <tool> update waits for the Unity editor …` | A Unity update stopped at `pending-verify` (editor closed) | Every startup until `recover` |

`unverified` means no recorded check on this OS. Never call it "supported".

## When the user says yes

1. Never interrupt a mid-feature build. Offer it at a natural stop.
2. Run `node .playdreams/scripts/tool-currency.mjs plan <id>` and show its output as it is: the exact
   version, its registry integrity and publish date, the plan id, the steps and the responsibility
   line. MCP servers, unity-mcp-cli, codex, web deps and the Unity plugin get a saved plan (24 h);
   editors, SDKs and other CLIs get steps only.
3. Run `tool-currency.mjs apply <plan-id>` ONLY after the user approves that exact plan. It installs
   exactly that version, never re-resolves, and fails on an integrity mismatch. Show its outcome line:

   | Outcome | Tell the user |
   |---|---|
   | `pending-restart` | Restart Claude Code; the old server runs until then (`kept` once the new one starts) |
   | `pending-verify` | Open the Unity project, then run `recover` |
   | `kept` | Done, confirmed running |
   | `failed` | Nothing active changed |
   | `rolled-back` | The previous version is restored |
   | `rollback-failed` | Show the printed manual steps as they are |

4. Web deps: stop the dev server and Playwright first (apply refuses otherwise).
5. A Godot minor switch goes through `/upgrade-engine`, never through these steps.
6. After a crash or a `pending-verify`: `tool-currency.mjs recover` resumes or rolls back.
7. `node .playdreams/scripts/mcp-probe.mjs <id>` checks a live MCP server offers the tools and
   argument shapes the harness uses (`probe:init`, `probe:tools`, `probe:schemas`).

In the harness dev repo `apply` and `install` refuse without `--allow-dev-repo`: there
`.playdreams/mcp-external/` is the shipped (versionless) seed.

## Other commands

- `tool-currency.mjs status` lists every tool the project uses with its label: **resolved**
  (installed), **declared** (a manifest or lock asks for it), **unknown**.
- `dismiss <id>`: hidden until the tool's version, the reason or the recommended target changes.
- `snooze <id> [--days n]`: at most 7 days.
- Off-switch: `toolCurrency.enabled: false` in `.playdreams/config.json`.

Tools the project does not use are never checked. A missing tool is preflight's concern. A Git or
`file:` UPM reference gets no offer.

## Codex reviewer models (`[models]`)

The same block carries the external Codex reviewer's model lines. **Advice only, never a switch:**
what runs is the project's accepted model per role (`.playdreams/var/state/codex-models.json`).

| Line | Meaning | Repeats |
|---|---|---|
| `[models] new Codex model on your account: <id> (…), not evaluated.` | A listed model appeared in your Codex catalog since the baseline | Once per model |
| `[models] the harness recommends <id> for <role> reviews (…); this project uses <id>.` | The harness policy's target differs from your accepted model | At most once per 7 days per role and target |
| `[models] ! your <role> reviewer <id> is not in your current Codex catalog.` / `… needs codex <v>` | Absent from a fresh, complete catalog of the same login, or the CLI is below the model's minimum | Every startup until fixed, snoozed or dismissed |

When the user says yes:

1. New model: run `node .playdreams/scripts/codex-review.mjs models compare <accepted> <new>` and show
   it as it is. It changes nothing. A model with no tier attestation cannot run a review yet.
2. Switch: only after the user picks, run `codex-review.mjs models accept <role> <model>` and show
   its responsibility line. Never accept on your own initiative.
3. Missing model: `codex-review.mjs models --refresh` (one `codex debug models` spawn, no tokens),
   then `models show`; absence from a stale catalog is not proof a model is gone.

`models show` lists the accepted model per role, its attested tier with provenance, the cost ceiling
and the catalog state; `models doctor` adds the resolved executable's version and reports a
`~/.codex/config.toml` default model absent from the catalog (never edits it). Ids for
`dismiss`/`snooze`: `models:new:<id>`, `models:recommend:<role>`, `models:missing:<role>`.
