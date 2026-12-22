# PlayDreams key (agent-driven)

The one PlayDreams key (`PLAYDREAMS_MCP_TOKEN=pdk_...`) opens every hosted service: pd-gdk,
asset-bank, templates. `/update-playdreams-harness` runs the update variant; every other flow runs
"Sign in on request".

**Nothing asks for a sign-in at setup.** No registration is needed to use the harness. A new install
prints one trial line. The first hosted call makes a free 7-day trial key (1,500 calls, 300 a day) on
its own, registering a random install id and the key's hash with pd-auth, no personal data. Sign-in
is free with Google or GitHub and keeps access after the trial. `install-into.mjs --no-trial` (alias
`--no-sign-in`) turns the trial off. Without a key the harness keeps working: the hosted services
are unavailable, `match-template.mjs` falls back to the bundled catalog, and each of them prints the
sign-in line instead of failing.

**The rule:** sign-in is website-only. The user opens the PlayDreams connect page and picks Google or
GitHub; nothing from this machine's GitHub CLI or SSH login is read or sent
(`pd-key-website-only.test.mjs` guards it), and a key is never issued on a username alone: pd-auth needs
the loopback proof from this machine or an explicit Approve in the browser. Never open a browser
unasked: sign in only when the user says "sign me in", asks to keep access after `trial-ended` /
`trial-daily-limit`, or says yes to the offer.

## Sign in on request

Run every command yourself. Ask the user nothing except yes to the offer.

1. `node .playdreams/scripts/pd-key.mjs status --json`. If `reason` is `ok` and the key is a signed-in
   key (not a trial), tell the user they are signed in and stop.
2. `node .playdreams/scripts/pd-key.mjs connect --json`. It opens the PlayDreams connect page (Google
   or GitHub). Exit 0: signed in, go to step 4. Exit 3 (`pending`): go to step 3.
3. Relay the one-line URL (and the code, when it prints one) as printed. On the same machine the
   browser finishes by itself (a loopback proof). With a code, the user compares it with the page and
   clicks Approve: **tell them to approve only a code you just showed them.** Then run
   `pd-key.mjs connect --wait`, again while it says `pending`, until `ok` or an expiry. A different
   account: `connect --switch`. No browser here: `connect --no-browser`.
4. `node .playdreams/scripts/pd-key.mjs ensure` confirms the key, then
   `node .playdreams/scripts/mcp-probe.mjs pd-game-design-knowledge --from-base` must pass (exit 0). On a non-pass,
   relay its reason and the fix line (see Failures) and continue the flow.
5. Tell the user the `Reconnect MCP servers: …` line `pd-key.mjs` printed, as printed — it names the
   PD servers this project's `.mcp.json` configures (a web project has only pd-game-design-knowledge).

In Studio the same flow is the Keys page (the `PLAYDREAMS_MCP_TOKEN` row of the PlayDreams group).

**Retired methods.** `login` (any form), `detect-login` and `connect --github-device` print one line,
`sign-in is website-only now (…): run node .playdreams/scripts/pd-key.mjs connect`, and exit 2.
`--allow-gh` and `--github` are ignored with a note. Run `connect` instead.

## Update variant (update-playdreams-harness)

Run it after the install and before the restart line. **The update never fails because of this
step:** whatever happens here, the update completes.

The update ran the pd-gdk migration (`.playdreams/scripts/migrations/pd-gdk.mjs`). It removes the old
server only once pd-game-design-knowledge answers; until then it says pending. When it says pending, run `pd-key.mjs ensure`
once a key exists (a key from any source, a trial included, is enough).

1. `node .playdreams/scripts/pd-key.mjs ensure`. Exit 0: a key is in place; nothing more to do.
2. With no key, the first hosted call makes the trial. Ask nothing and open nothing. If the user says
   "sign me in", run "Sign in on request".
3. On failure (unreachable, missing), print the fix line and carry on with the update. The project
   keeps working on its old tokens; the next `ensure` and the session banner retry.

## Failures

On any failure relay the single fix line verbatim and stop this step; the rest of the flow continues
(legacy tokens still work). Never improvise a workaround, never read or print a key.

Every failure prints `[pd-key] <reason>` and then `Fix: <line>`. The lines, generated from
`.playdreams/scripts/lib/pd-key-reasons.mjs` `FIX_LINES` (`setup-flows.test.mjs` keeps them equal):

| Reason | Fix line |
|---|---|
| `not-allowlisted` | `Sign-up is paused right now (abuse protection). Retry later: pd-key.mjs connect` |
| `rotated` | `Your key was rotated. Sign in again: pd-key.mjs connect` |
| `revoked` | `Access removed. Ask the owner (pd-admin users list)` |
| `suspended` | `Access removed. Ask the owner (pd-admin users list)` |
| `unknown` | `pd-auth does not know this key. Remove it from .env, or sign in again: pd-key.mjs connect` |
| `untrusted-folder` | `Accept the folder trust prompt in Claude Code, then reconnect MCP servers` |
| `unreachable` | `pd-auth unreachable. Retry later; check pd-admin health (owner)` |
| `missing` | `No PD key. Sign in free with Google or GitHub: pd-key.mjs connect (or the Keys page)` |
| `scope-forbidden` | `Ask the owner to grant <service>: pd-admin users scopes <login> <scopes>` |
| `quota-exhausted` | `Daily quota reached (resets 00:00 UTC). Ask the owner: pd-admin users limit <login> <n>` |
| `quota-unavailable` | `pd-auth accounting is unavailable. Retry in a minute` |
| `trial-ended` | `Your PlayDreams trial has ended. Sign in free with Google or GitHub: pd-key.mjs connect` |
| `trial-daily-limit` | `Trial daily limit reached (resets 00:00 UTC). Sign in free with Google or GitHub: pd-key.mjs connect` |

`connect` also ends with `denied` (the user cancelled on the page) or `expired` (the page timed out);
nothing changed, so offer to run it again.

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
  pd-key.mjs connect [--no-browser] [--switch] [--json]   sign in on the website (Google or GitHub)
  pd-key.mjs connect --wait [--json]                      finish a connect in progress
  pd-key.mjs ensure
  pd-key.mjs status [--json]
  pd-key.mjs rotate                                       legacy shared key only (a device key: logout, then connect)
  pd-key.mjs logout                                       sign out of this device
  pd-key.mjs --help    show this usage
```
