# PlayDreams key (agent-driven)

The one PlayDreams key (`PLAYDREAMS_MCP_TOKEN=pdk_...`) opens every hosted service: pd-gdk,
asset-bank, templates. `/update-playdreams-harness` runs the update variant; every other flow runs
"Sign in on request".

**Nothing asks for a sign-in at setup.** A new install prints one trial line. The first hosted call
makes a free 7-day trial key (1,500 calls, 300 a day) on its own, registering a random install id
and the key's hash with pd-auth, no personal data. Sign-in is free with Google or GitHub and keeps
access after the trial. `install-into.mjs --no-trial` (alias `--no-sign-in`) turns the trial off.
Without a key the harness keeps working: the hosted services are unavailable, `match-template.mjs`
falls back to the bundled catalog, and each of them prints the sign-in line instead of failing.

**The rule:** a key is never issued on a username alone: pd-auth needs a proof the user's own client
holds (a `gh` token, an SSH signature, a loopback proof) or an explicit Approve in the browser. Never
open a browser unasked: sign in only when the user says "sign me in", asks to keep access after
`trial-ended` / `trial-daily-limit`, or says yes to the offer.

## Sign in on request

Run every command yourself. Ask the user nothing except yes to the offer and, when `gh` is logged
in, yes to the `gh` consent line.

1. `node .playdreams/scripts/pd-key.mjs status --json`. If `reason` is `ok` and the key is a signed-in
   key (not a trial), tell the user they are signed in and stop.
2. `node .playdreams/scripts/pd-key.mjs connect --json`. It tries, in order: the `gh` login, the SSH
   key, then the PlayDreams connect page (Google or GitHub). The `gh` step needs consent: without
   `--allow-gh` it prints the consent line (`Sign in with your GitHub CLI login: sends your GitHub CLI
   token to … (retried once if the connection drops) …`) and skips `gh`. Show the user that line, as printed, and ask; only on their
   yes run `connect --json --allow-gh`. Never pass `--allow-gh` on your own. Exit 0: signed in, go
   to step 4. Exit 3 (`pending`): go to step 3.
3. Relay the one-line URL (and the code, when it prints one) as printed. On the same machine the
   browser finishes by itself (a loopback proof). With a code, the user compares it with the page and
   clicks Approve: **tell them to approve only a code you just showed them.** Then run
   `pd-key.mjs connect --wait`, again while it says `pending`, until `ok` or an expiry. A different
   account: `connect --switch`. No browser here: `connect --no-browser`. GitHub device-code fallback:
   `connect --github-device --github <user>`.
4. `node .playdreams/scripts/pd-key.mjs ensure` confirms the key, then
   `node .playdreams/scripts/mcp-probe.mjs pd-game-design-knowledge --from-base` must pass (exit 0). On a non-pass,
   relay its reason and the fix line (see Failures) and continue the flow.
5. Tell the user the `Reconnect MCP servers: …` line `pd-key.mjs` printed, as printed — it names the
   PD servers this project's `.mcp.json` configures (a web project has only pd-game-design-knowledge).

`PLAYDREAMS_SIGNIN_GH=off` skips the `gh` step. In Studio the same flow is the Keys page (the
`PLAYDREAMS_MCP_TOKEN` row of the PlayDreams group), which shows the consent line under the sign-in button; clicking it is the consent.

## Update variant (update-playdreams-harness)

Run it after the install and before the restart line. **The update never fails because of this
step:** whatever happens here, the update completes.

The update ran the pd-gdk migration (`.playdreams/scripts/migrations/pd-gdk.mjs`). It removes the old
server only once pd-game-design-knowledge answers; until then it says pending. When it says pending, run `pd-key.mjs ensure`
once a key exists (a key from any source, a trial included, is enough).

1. `node .playdreams/scripts/pd-key.mjs ensure`. Exit 0: a key is in place; nothing more to do.
2. With no key, the first hosted call makes the trial. Ask nothing and open nothing. If the user says
   "sign me in", run "Sign in on request".
3. On failure (unreachable, declined), print the fix line and carry on with the update. The project
   keeps working on its old tokens; the next `ensure` and the session banner retry.

## Failures

On any failure relay the single fix line verbatim and stop this step; the rest of the flow continues
(legacy tokens still work). Never improvise a workaround, never read or print a key.

Every failure prints `[pd-key] <reason>` and then `Fix: <line>`. The lines, generated from
`.playdreams/scripts/lib/pd-key-reasons.mjs` `FIX_LINES` (`setup-flows.test.mjs` keeps them equal):

| Reason | Fix line |
|---|---|
| `not-allowlisted` | `Sign-up is paused right now (abuse protection). Retry later, or use an invite: pd-key.mjs login --github <login> --invite <code>` |
| `missing-github` | `Add --github <your-github-username>` |
| `no-ssh-key-on-github` | `No SSH key is published on your GitHub account. Add one at github.com/settings/keys, or use browser approval` |
| `ssh-sign-failed` | `Could not sign with your SSH key (passphrase without ssh-agent?). Run ssh-add, or use browser approval` |
| `identity-mismatch` | `The proof was for <x>, not <y>. Re-run: pd-key.mjs login --github <x>` |
| `device-code-expired` | `Code expired. Re-run: pd-key.mjs login --github <user> --start` |
| `rotated` | `Your key was rotated. Re-run: pd-key.mjs login --github <user>` |
| `revoked` | `Access removed. Ask the owner (pd-admin users list)` |
| `suspended` | `Access removed. Ask the owner (pd-admin users list)` |
| `unknown` | `pd-auth does not know this key. Remove it from .env, or re-run: pd-key.mjs login --github <user>` |
| `untrusted-folder` | `Accept the folder trust prompt in Claude Code, then reconnect MCP servers` |
| `unreachable` | `pd-auth unreachable. Retry later; check pd-admin health (owner)` |
| `missing` | `No PD key. Sign in free with Google or GitHub: pd-key.mjs connect (or the Keys page)` |
| `scope-forbidden` | `Ask the owner to grant <service>: pd-admin users scopes <login> <scopes>` |
| `quota-exhausted` | `Daily quota reached (resets 00:00 UTC). Ask the owner: pd-admin users limit <login> <n>` |
| `quota-unavailable` | `pd-auth accounting is unavailable. Retry in a minute` |
| `device-flow-unavailable` | `Browser approval is not enabled yet. Add an SSH key at github.com/settings/keys and re-run` |
| `verifier-mismatch` | `This approval belongs to another session. Re-run: pd-key.mjs login --github <user> --start` |
| `access-denied` | `The browser approval was declined. Re-run: pd-key.mjs login --github <user>` |
| `trial-ended` | `Your PlayDreams trial has ended. Sign in free with Google or GitHub: pd-key.mjs connect` |
| `trial-daily-limit` | `Trial daily limit reached (resets 00:00 UTC). Sign in free with Google or GitHub: pd-key.mjs connect` |

`connect` also prints `gh-token-invalid` (pd-auth refused the `gh` token) as a one-line note and goes
on to SSH or the browser. `no-ssh-key-on-github` and `ssh-sign-failed` appear the same way when the
SSH method is skipped (a silent SSH sign-in also needs `github.com` in `known_hosts`); only the last
failure's fix line ends the command. The older `login --github <u>` still works and keeps its fix
lines above.

## By hand

Paste `PLAYDREAMS_MCP_TOKEN=pdk_...` into the project's `.env`; that alone is enough, and `ensure`
saves it for your other projects. Or sign in: `node .playdreams/scripts/pd-key.mjs connect`, then
`node .playdreams/scripts/pd-key.mjs status` (should say `ok`).

**Where a PD key may go.** Only to PlayDreams addresses, with redirects refused. A custom upstream in
`hosted-upstreams.json` uses its own credential (`"auth": {"env": "<NAME>"}`), never the PD key. The
key lives in the user key file, not the OS credential store (one revocable bearer per device, read by
the MCP server, Studio, CI and headless Linux alike).

**File permissions.** The key file is 0600 on macOS/Linux. On Windows every write sets the file's
own ACL to the current user only. A file written before v1.188.1 can still inherit other groups
(e.g. `CodexSandboxUsers`): `status` names them and prints the fix, `icacls "<key file>"
/inheritance:r /grant:r "<DOMAIN>\<user>:F"`. A later sign-in also rewrites it locked down.

## Commands

```
  pd-key.mjs connect [--allow-gh] [--no-browser] [--switch] [--json]   gh, then SSH, then the browser
  pd-key.mjs connect --wait [--json]                      finish a connect in progress
  pd-key.mjs connect --github-device [--github <u>]       GitHub device-code fallback
  pd-key.mjs login --github <u> [--invite <c>]
  pd-key.mjs login --github <u> --start [--invite <c>]
  pd-key.mjs login --wait
  pd-key.mjs ensure [--github <u>]
  pd-key.mjs detect-login
  pd-key.mjs status [--json]
  pd-key.mjs rotate
  pd-key.mjs logout                                       sign out of this device
  pd-key.mjs --help    show this usage
```
