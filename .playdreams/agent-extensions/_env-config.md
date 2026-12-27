# Env config — project files, the publisher file, children, CI

Where the harness reads configuration, which keys belong where, and how secrets stay out of child
processes, web bundles and CI logs. Key names and file paths only: no tool here prints a value.

## 1. Layers

Precedence, highest first:

**project `.env` > project `.env.local` > main-checkout `.env` > main-checkout `.env.local` >
fallback roots (each root's pair, then its main checkout's pair) > publisher file > OS env.**

- A blank value counts as unset in every layer.
- A git worktree reads the main checkout's pair after its own (found from `.git` metadata; no `git`
  spawn). For a game in a subfolder of its repo that is the same subfolder's pair, then the pair at
  the top of the repo.
- `PUBLISHER_ENV_FILE` is read **only from the project's own `.env`/`.env.local`** (and, in a
  worktree, the main checkout's pair). A declaration in a fallback root (e.g. the harness root that
  `store-deploy` falls back to) or in the OS env is ignored, with a warning naming the key only.
  Blank means unset.

## 2. The publisher file

One file per studio, shared by every game it ships. **Optional** — for games heading to a
commercial store release (typically when you run several such games under one publisher account).
Prototypes, jams and non-store projects never need one: with no `PUBLISHER_ENV_FILE`, the project
files and the OS env work exactly as before, and nothing warns or asks you to migrate.

| | |
|---|---|
| Belongs there | every key in `.env.publisher.example` (store accounts, Apple team, AI/design tokens, Slack, Companion hosting, PlayDreams infrastructure) |
| Not there | Set `HARNESS_TELEMETRY`, `PLAYDREAMS_REPORT_INSIGHTS` and `PLAYDREAMS_SHARE_LESSONS` in the project `.env` or machine-wide as an OS environment variable. Each is independent; `off` withholds only its own upload. Unrecognised non-blank values count as `off` (`_telemetry.md`). |
| Never there | client-prefixed names (`VITE_`, `NEXT_PUBLIC_`, `PUBLIC_`, …), `PUBLISHER_ENV_FILE` itself (no chaining) |
| Machine keys | accepted, flagged `MACHINE-KEY-IN-PUBLISHER` by `--explain` |

**Where it may live.** Never under your home directory, on any platform, and never under OS or
config directories. The check runs on the path as written and again on its canonical path, so a
symlink into home is refused too. Recommended:

- Windows: `C:\projects\<studio>\` (e.g. `C:\projects\example-studio\.env.publisher`)
- Linux: `/srv/<studio>/`
- macOS: `/opt/<studio>/`

**Permissions.** POSIX: `chmod 600` on the file (`700` on the folder); a group- or world-readable
file is refused. Windows: `icacls <folder> /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F"`. WSL DrvFs
mounts report `0777` unless mounted with the `metadata` option, and are refused.

**Fail-loud.** Declared but missing → exit 3 (`absent`). Rejected path, unreadable, chained or
client-prefixed → exit 1 (`fail`). Hooks never block on it; the session banner shows the problem, and
telemetry uploads stop until it is fixed (collection stays local).

## 3. Diagnostics

| Command | Shows |
|---|---|
| `node .playdreams/scripts/env-sync.mjs --explain [--json]` | every layer (path, present), each key's source, flags: `DUPLICATE`, `DEPRECATED(<old>)`, `MACHINE-KEY-IN-PUBLISHER` |
| `node .playdreams/scripts/env-sync.mjs --verify-publisher` | each key set in both the project and the publisher file: `MATCH` or `DIFFERS`. Exit 0 all match, 1 a difference or a broken publisher file, 2 nothing to compare, 3 publisher file not declared or missing |

Both print names only.

**The Studio Keys page** (`/art-studio/keys`, opened by `/playdreams-keys`) is where the owner edits
the project `.env` and the publisher file: groups in registry order (`lib/env-groups.mjs`), one chip
per file with Edit / Delete / Move, Rename for custom keys and deprecated names, masked secrets, path
detection, Custom Parameters, and *Set up* for a publisher file at a typed path. **Env management is
code only:** no agent, MCP tool, chat op or command reads, writes, edits, deletes, renames or moves a
key (`studio_settings_set` answers `OWNER_ONLY_ENV`; the UI tools refuse the Keys tab).
`studio_settings_get` returns `env: [{ key, group, set }]` and `missing: { [groupId]: [names] }`:
no value, layer, file, path or detection result. **For keys, the chat path is "open the Keys page"**
(`studio_open` route `keys`), nothing more. Tool results and the studio chat pass a known-value
filter (`lib/env-known-values.mjs`, `[REDACTED:NAME]`); diagnostics name files by role, never by
path. The read hooks and Claude Code's deny rules are guardrails, not a boundary. A save is picked up
by the studio and the playdreams MCP at once; a stdio server launched through `mcp-env-launch.mjs`
needs `/mcp` reconnect (the page names it).

## 4. Child processes and web builds

Every child the harness spawns loses registered secrets, publisher keys and every name the publisher
file declares, unless the call site keeps them by name: fastlane, the Godot Android export, the Unity
relay, and each MCP server's mapped variables. This applies **with or without** a publisher file.
Non-secret variables (`PATH`, `SystemRoot`, `GODOT_BIN`) always pass.

How the scrub knows an unregistered publisher key: the resolved env carries
`PLAYDREAMS_PUBLISHER_KEYS` — the NAMES (never values) of every key the publisher file supplied.
Spawn sites that hold a resolver result pass its `scrub` set explicitly (`store-deploy`, `env-run`,
the MCP launcher, the web dev/preview/build runners); every other spawn scrubs the registry plus the
names listed in the env it passes down, so copying resolved values into an env copies their scrub
list with them. There is no module-global scrub state.

Web prototypes:

- **Exposure pre-check** before a dev server, smoke, build or deploy. Every client-prefixed key Vite
  would serve for the mode is expanded the way Vite expands it (`${X}`, `$X`, `${X:-d}`, `${X-d}`,
  multi-hop, across `.env`, `.env.local`, `.env.<mode>`, `.env.<mode>.local`). The run is blocked
  when that expansion reaches a secret name or its result contains a secret value — so
  `PRIVATE=<secret>` + `VITE_LEAK=${PRIVATE}` is caught, dev server included. `vite.config.*` is
  resolved by the **prototype's own Vite** (`resolveConfig`, in a child with every secret
  scrubbed), for the command and mode the harness is about to run — dev server `serve`/development,
  preview `serve`/production, build and deploy `build`/production; `env-run --web` checks all
  three, because a config may branch on either: the resolved `envPrefix` must be non-empty and unable to match a secret's name,
  `envDir` must be inside the prototype, and no `define` value or variable Vite's own `loadEnv`
  exposes may carry a secret value. If Vite cannot be loaded, the check **fails closed**: a config
  that mentions `envPrefix`, `envDir`, `define` or `loadEnv` in any form, or uses a spread, a
  computed key or dynamic object assembly, is refused unless it is exactly a shipped template's
  shape. Children get no secrets either way. **A build is stopped only by a certain secret**, until the
  user allows it (`_export-security.md`); every other finding here is a warning for it.
- **Build-output scan** after a build: `dist/` and every output folder the script or the Vite config
  names (whole, whatever the file dates), and every other project file new since the build began, are
  searched, any file type, for resolved secret values — raw,
  JSON-escaped, base64 and base64url (at any byte offset inside a larger blob) and URI-encoded
  (`encodeURIComponent` / `encodeURI`). A hit stops the build and sets
  the output aside until the user allows it, naming the key and file only. A file, folder or link it cannot
  read, or a build that made no web page or script, is a warning.
- **Residuals** (not covered): a value emitted in **fragments that are concatenated at runtime**, or
  transformed any other way (hex, XOR, reversed, compressed) — the scan cannot see it, which is why
  the pre-check refuses a `define` it cannot inspect; values under 8 characters; builds run by hand outside the harness (use
  `env-run --web`); Godot Web and Unity WebGL exports unless you run
  `node .playdreams/scripts/env-bundle-scan.mjs <build-dir>` on them.

## 5. `env-run`

Runs any command with the resolved config, for tools the harness does not launch itself.

```bash
node .playdreams/scripts/env-run.mjs [--root <dir>] [--web] [--only K1,K2] -- <command> [args…]
```

| Mode | Child env |
|---|---|
| default | every resolved key (all layers), deprecated names back-filled — the explicit "give this command everything" path |
| `--only K1,K2` | every registered secret and publisher key removed, **even ones already in the parent OS env**, except `K1,K2`; non-secret vars pass |
| `--web` | nothing secret; the exposure pre-check runs first (config from the workspace root); cwd is `--root`; after a `build` or `build:*` script, what it wrote is scanned (§ 4) |

```bash
# Unity batchmode build
node .playdreams/scripts/env-run.mjs -- Unity -batchmode -quit -projectPath . -executeMethod Build.Run
# hand-run fastlane
node .playdreams/scripts/env-run.mjs --only APPLE_ASC_KEY_ID,APPLE_ASC_ISSUER_ID,APPLE_ASC_KEY_P8 -- bundle exec fastlane ios beta
# a Claude Code session with the Unity relay's HTTP MCP vars, nothing persisted
node .playdreams/scripts/env-run.mjs --only UNITY_MCP_URL,UNITY_MCP_TOKEN -- claude
```

A broken publisher file exits through the verdict contract before anything runs. `env-run` writes
nothing to stdout itself and exits with the child's code.

No shell is involved. The command must be a bare name or an absolute path; a bare name is looked up
only in ABSOLUTE `PATH` entries (`.`, empty and relative entries are ignored, and `.\tool` or
`sub\tool` is refused), and a PATH hit whose canonical (realpath) location is inside the
canonical working directory is skipped — an absolute PATH dir that is a junction or symlink into
the checkout cannot smuggle a local shim in. Nothing ever resolves from the current directory. On Windows lookup
also tries each `PATHEXT` extension; an `.exe` runs directly, and a `.cmd`/`.bat` shim (`npm`, `claude`) runs through a fixed
`cmd.exe /d /s /c` line whose arguments are caret-escaped (`lib/win-cmd.mjs`), so `&`, `|`, `"` and
`%NAME%` reach the command verbatim — nothing is injected, no variable expands. A `.bat` that does
not re-parse `%*` may see leftover `^` characters in its arguments.

## 6. MCP

- **Stdio servers** are launched through `mcp-env-launch.mjs`, which resolves the file layers and the
  publisher file and hands each server only its mapped variables.
- **Hosted HTTP servers** (pd-asset-bank, pd-code-templates) use one user key, `PLAYDREAMS_MCP_TOKEN=pdk_...`,
  served by a Claude Code `headersHelper`:
  `node .playdreams/scripts/mcp-headers.mjs --token PLAYDREAMS_MCP_TOKEN`. Claude Code runs it from
  the project directory on every connect (and again on a 401/403); it prints
  `{"Authorization":"Bearer …"}`, which overrides the static header. No OS env var, no `setx`.
  - **Set up by hand:** if you know your key, paste `PLAYDREAMS_MCP_TOKEN=pdk_...` into the project's
    `.env` — that is enough, and `pd-key.mjs ensure` saves it for your other projects. Otherwise sign
    in free with Google or GitHub: `node .playdreams/scripts/pd-key.mjs connect`, then
    `node .playdreams/scripts/pd-key.mjs status` (should say `ok`). `connect` opens the PlayDreams
    website (Google or GitHub); nothing from your GitHub CLI or SSH login is read. With no key at all, the first PlayDreams service call makes
    a free 7-day trial key. Then reconnect the MCP
    servers (`/mcp`, or restart Claude Code). A second machine runs the same commands and gets the
    same key.
  - **The user-key rule (first PD key wins):** OS env → project `.env` layers → publisher file →
    `~/.playdreams/auth/pd-key.json` (`PLAYDREAMS_MCP_TOKEN_FILE` overrides the path). Each source is
    checked on its own, so an old value in an earlier source never hides a key in a later one. A
    non-`pdk_` value (an old asset-bank token) is served to pd-asset-bank only when no source has a key;
    templates scripts send the key only. The static `Bearer ${VAR}` header stays as the OS-env
    fallback: Claude Code removes credential-named vars from a project helper's environment, which is
    why `ensure` copies a confirmed key into the user key file.
  - **Trust:** Claude Code runs a project helper only after the folder's trust dialog is accepted.
    Until then only the static header is sent (`claude -p` prints `headersHelper not run`).
  - **Diagnose:** `node .playdreams/scripts/pd-key.mjs status`, and
    `node .playdreams/scripts/preflight.mjs` prints one line per hosted server:
    `hosted MCP <server>: PD key from env|.env|publisher|user-file|missing` — never the value. The
    helper never fails the connection: on any problem it prints `{}` and one stderr line naming the fix.
- **Other HTTP servers** (Unity's `UNITY_MCP_URL`/`UNITY_MCP_TOKEN`) still read `${VAR}` from real
  OS env vars only: start Claude Code with `env-run --only … -- claude`. `mcp-env-doctor.mjs --fix`
  persists only allowlisted tokens an HTTP entry still reads from the OS env alone (none, once the
  hosted servers carry the helper) and prints how to remove them:
  `reg delete HKCU\Environment /v <VAR> /f` (Windows) or the profile line to delete (POSIX).

## 7. CI

CI reads neither env file: the resolver sees the OS env only, i.e. the workflow's secrets.

| Kind | Where | Names |
|---|---|---|
| Publisher | **GitHub organization secrets**, visibility "selected repositories" | `APPLE_ASC_KEY_ID`, `APPLE_ASC_ISSUER_ID`, `APPLE_ASC_KEY_P8_BASE64`, `APPLE_TEAM_ID`, `IOS_DIST_P12_BASE64`, `IOS_DIST_P12_PASSWORD`, `SLACK_BOT_TOKEN`, and a base64 Play service account when a Play workflow exists |
| Project | **repository secrets** | `IOS_PROFILE_BASE64`, `GOOGLE_SERVICE_INFO_PLIST_BASE64`, `GAMEANALYTICS_IOS_SECRETS_TRES_BASE64`, the Android upload keystore |

`ios-ci-init.mjs` prints the matching `gh secret set` commands (`--org <your-org> --visibility
selected --repos <this-repo>` for publisher secrets). The emitted workflow accepts the old `ASC_*`
names with a `::warning::`.

**Plan limit** (GitHub docs, checked 2026-09-23): "Organization-level secrets and variables are not
accessible by private repositories for GitHub Free." On GitHub Free with private game repos, set the
publisher names as **repository secrets** in each repo instead.

## 8. Deprecated names

Accepted indefinitely with a stderr warning; `--explain` flags them `DEPRECATED(<old>)`.

| Old | Canonical |
|---|---|
| `RUNCOMFY_API_KEY` | `RUNCOMFY_TOKEN` |
| `PLAY_PACKAGE_NAME` | `GOOGLE_PLAY_PACKAGE_NAME` |
| `IOS_BUNDLE_ID` | `APPLE_APP_BUNDLE_ID` |
| `ASC_KEY_ID` | `APPLE_ASC_KEY_ID` |
| `ASC_ISSUER_ID` | `APPLE_ASC_ISSUER_ID` |
| `ASC_KEY_P8_BASE64` | `APPLE_ASC_KEY_P8_BASE64` (base64 content; `APPLE_ASC_KEY_P8` is a path) |
| `SLACK_BUILDS_CHANNEL` | `SLACK_DELIVERY_CHANNEL` |

## 9. Migration and rollback

### Migration (optional — only for projects heading to a commercial store release; nothing changes until step 5)

1. **Update the harness** (`/update-playdreams-harness`) and restart Claude Code.
2. **Baseline:** `node .playdreams/scripts/env-sync.mjs --explain > env-before.txt`. It holds key
   names and sources only. Keep it outside the repo or delete it after step 11; never commit it.
3. **Create the publisher folder** outside every repo and **outside your home directory**:
   `C:\projects\<studio>\` (Windows), `/srv/<studio>/` (Linux) or `/opt/<studio>/` (macOS:
   `sudo mkdir`, then `sudo chown $USER`). Add a `keys` subfolder. Restrict access:
   - Windows: `icacls C:\projects\<studio> /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F"`
   - POSIX: `chmod 700 <folder>`; after step 4, `chmod 600 <folder>/.env.publisher`. The harness
     refuses a group- or world-readable publisher file.
4. **Create the publisher file.** Copy `.env.publisher.example` to `<folder>/.env.publisher`. For
   each key it lists, **copy** (do not cut) the value from this project's `.env`. **Copy** the key
   files (Play service-account JSON, `.p8`, distribution `.p12`) into `<folder>/keys/`, and point
   the publisher file's path values at the copies. Leave the originals and the project `.env`
   untouched.
5. **Declare it** in the project `.env`: `PUBLISHER_ENV_FILE=<absolute path>`. Declare it in
   every project that deploys: a declaration in the harness root is NOT inherited by a
   `store-deploy --project <other>` target (fallback roots cannot select a publisher file).
6. **Diagnose:** `node .playdreams/scripts/env-sync.mjs --explain`. The publisher layer shows
   `present`, and each copied key shows `DUPLICATE`. Fix any `PUBLISHER_*` error first (the message
   names the path and the rule).
7. **Verify values without printing them:** `node .playdreams/scripts/env-sync.mjs --verify-publisher`.
   Every duplicate must say `MATCH`. `DIFFERS` means: decide which value is right before deleting
   anything. Path keys say `DIFFERS` on purpose (they point at the copies); confirm each copied key
   file works by running step 8 **with that path line commented out of the project `.env`**, so the
   publisher's path is the one exercised.
8. **Dry runs** (read config, report readiness, no side effects):
   - `node .playdreams/scripts/preflight.mjs`
   - `node .playdreams/scripts/store-deploy.mjs preflight --project .`
   - `node .playdreams/scripts/jen-config.mjs` (`secretsPresent` per backend)
   - `node .playdreams/scripts/mcp-env-doctor.mjs`
   - Unity: `env-sync.mjs --explain` shows `UNITY_MCP_*` sourced from the project
   - web: `node .playdreams/scripts/run-web-smoke.mjs --dir <absolute prototype dir>` passes (the
     pre-check and the scan ran)
9. **Remove the duplicates**, only after steps 6–8 pass: delete the duplicated publisher keys from
   the project `.env` (`MATCH` keys, and path keys verified in step 7). Re-run steps 6 and 8. Every
   moved key now shows source `publisher`, and every dry run passes.
10. **Remove the original key files** only after step 9 passes, and only after checking that no
    other project's `.env` still names them (`env-sync.mjs --explain` in each project lists path
    keys by source).
11. **Other projects:** add the same `PUBLISHER_ENV_FILE` line and run steps 6–10 there. On another
    machine, copy the folder over a secure channel (never a file host) and point
    `PUBLISHER_ENV_FILE` at wherever it lands.
12. **CI:** create the publisher secrets as GitHub **organization** secrets under the `APPLE_ASC_*`
    names (the workflow still accepts `ASC_*`, with a warning). Keep project secrets as
    **repository** secrets. Then delete the repository-level copies of the publisher secrets.
13. **HTTP MCP key**: nothing to do — the hosted servers' `headersHelper` reads
    `PLAYDREAMS_MCP_TOKEN` from the project `.env`, the publisher file or the user key file (§ 6).
    `pd-key.mjs status` and `preflight.mjs` show its source.
14. **Rename deprecated keys** that `--explain` flags `DEPRECATED(...)`, at your convenience; the
    old names keep working.

### Rollback (from any step)

1. Delete the `PUBLISHER_ENV_FILE` line from the project `.env`.
2. Put back into `.env` any keys removed in step 9, copying them from the publisher file.
3. If step 10 removed original key files, copy them back from `<folder>/keys/` to their former
   locations and restore the former path values in `.env`. `env-before.txt` lists which keys were
   paths and where each was sourced.
4. `env-sync.mjs --explain` must match `env-before.txt`.

## 10. Threat model

**Trusted:** the local repository — its code, its `vite.config.*`, its scripts — and the machine
account running the harness. **Defended against:** ACCIDENTAL exposure — a secret reaching a
client bundle, a dev server, a child process that does not need it, a log, or the transcript.
**Out of scope:** a MALICIOUS repository.

- The web exposure guard resolves the project's own `vite.config.*` with the project's own Vite,
  which EXECUTES the config. This is not a new trust grant: the harness already runs that same
  config, with the same access, for `vite dev` and `vite build`. A config written to steal
  secrets (read `.env` or the publisher file and send it somewhere) can do so whether or not the
  guard runs; the guard's child only has secrets scrubbed from its environment.
- The build-output scan cannot see network exfiltration, values under 8 characters, or values
  split or transformed in the output (§ 4 Residuals).
- The secret-read hook is a guardrail against reading a secret into the transcript by accident,
  not a boundary a determined caller cannot cross (`!` runs anything).

## 11. Metrics pull — owner setup

The keys `metrics-pull.mjs` reads (`_metrics-pull.md`). Owner actions; agents never do them.

**AdMob** (publisher file):
1. In a Google Cloud project, enable the AdMob API and create an OAuth client of type Desktop.
2. Run the one-time consent for scope `admob.readonly` and keep the refresh token.
3. **Publish the OAuth consent screen.** In Testing mode Google expires refresh tokens after
   **7 days**; the pull then fails with `invalid_grant` naming `ADMOB_REFRESH_TOKEN`.
4. Set `ADMOB_PUBLISHER_ID` (`pub-…`), `ADMOB_OAUTH_CLIENT_ID`, `ADMOB_OAUTH_CLIENT_SECRET`,
   `ADMOB_REFRESH_TOKEN`.
