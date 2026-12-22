# Sign-in and keys

**Connect to the PlayDreams service (recommended).** It gives the agents the game-design knowledge
base, the CC0 asset library and the hosted templates, and makes the harness much better.

- **No registration is needed to start.** A temporary free key starts automatically on the first
  service call.
- **To keep it, sign in on the website** (`https://users.playdreams.dev/connect`) with Google or
  GitHub. Sign-in happens only there: nothing from your machine's GitHub or SSH login is read or
  sent.
- **One PlayDreams key** (`PLAYDREAMS_MCP_TOKEN=pdk_...`) opens every hosted service, and every
  project on the machine reuses it.
- **Every other key** (image models, store accounts, tool paths, your own parameters) lives on the
  [Keys page](#the-keys-page) in Art Studio: `/playdreams-keys`.

The hosted services are not part of the open-source licence; using them is governed by the
PlayDreams [terms of service](https://users.playdreams.dev/terms) and
[privacy policy](https://users.playdreams.dev/privacy)
([what the licence covers](../README.md#what-the-licence-covers)).

## What the key unlocks

- **Game-design knowledge:** genres, mechanics, design guides (`gdk_*` tools).
- **CC0 Assets Library:** CC0 game assets (`assets_*` tools).
- **Template catalog:** hosted starter games (`templates_*` tools). Not for web projects.

All three come through the `playdreams` MCP server. Without a key they say so and print the
sign-in command; everything else keeps working ([below](#if-you-prefer-not-to-connect)).

## The trial

- **It starts by itself** on the first service call. Setup asks nothing and prints one line.
- **Limits:** 7 days or 1,500 calls, whichever ends first; at most 300 calls a day (resets 00:00
  UTC). It covers the same services as a signed-in key.
- **What it sends:** a random install id and the hash of the key. No name, no email, no personal
  data.
- **When it ends:** the service answers `trial-ended` (or `trial-daily-limit` for the day) and says
  to sign in. Your projects, keys and settings stay.

## Sign in

Say "sign me in" to an agent, use the Keys page (`/playdreams-keys`), or run:

```
node .playdreams/scripts/pd-key.mjs connect
```

It opens `https://users.playdreams.dev/connect`, where you choose **Google** or **GitHub**.

- **Same machine:** the page returns to a small listener only this process runs (127.0.0.1). That is
  the proof, so there is no Approve click.
- **Another device, SSH session or no display:** the page shows a code. Compare it with the one in
  your terminal, then click **Approve**. **Approve only a code your own agent just showed you.**
  "Finish with the code instead" on the return page switches to this route.
- Options: `--no-browser` prints the link and uses the code route; `--switch` signs in as another
  account; `--wait` finishes a sign-in already in progress (agents use it after relaying the link).

Check it any time with `node .playdreams/scripts/pd-key.mjs status` (`ok` means you are set).
`ensure` re-checks the key and saves it for your other projects. The old methods (`login --github`,
`--github-device`, the GitHub CLI token, the SSH key) are gone and point at `connect`.

## Accounts and devices

All on the account page, `https://users.playdreams.dev/account`:

- **One account, both providers.** Google and GitHub sign-ins are two identities; link them there
  (it asks for fresh proof of both).
- **One key per device.** Every sign-in makes a new key for this device; only its hash is sent.
  **Manage devices** lists them (up to 20) and revokes any one at once.
- **No email is stored.** The account keeps the provider ids, never your address.

On this machine:

- **Switch account:** `connect --switch`, or Switch account on the Keys page. It installs the new key,
  then revokes the old one.
- **Sign out / replace this device's key:** `pd-key.mjs logout` (or the Keys page button) revokes it
  and removes the local file; `connect` makes a new one. Do this if a key leaks.
- **A key you copied into a `.env` elsewhere** is its own device key: revoke it on the account page.
- **`pd-key.mjs rotate`** is only for a legacy shared key from the retired `pd-key.mjs login`. A
  device key cannot be rotated (`account-key`): use logout and connect.

## Where the key is stored

The harness uses the first PlayDreams key it finds:

1. The OS environment (`PLAYDREAMS_MCP_TOKEN`).
2. Your project `.env` (and `.env.local`).
3. The publisher file named by `PUBLISHER_ENV_FILE` in your `.env`.
4. The user key file `~/.playdreams/auth/pd-key.json` (owner-only; on Windows locked to your user,
   and `status` prints the `icacls` fix if other groups can read it).

You can paste `PLAYDREAMS_MCP_TOKEN=pdk_...` into `.env` yourself. **Never commit `.env` or a key.**
No harness command prints a key, only its id.

- **Why not the OS credential store?** The key is one revocable bearer key per device with nothing
  to refresh, so a credential store would only move the same secret, and the MCP server, the Studio,
  CI and headless Linux would each need a native module. An owner-only file works everywhere.
- **Where the key may go:** only to PlayDreams addresses (`https://users.playdreams.dev` and the
  hosted services), with redirects refused. A custom upstream in `hosted-upstreams.json` never gets
  it; it uses its own credential, for example `"auth": {"env": "MY_UPSTREAM_TOKEN"}`.

## Quotas

A trial gets 300 calls a day. A signed-in key gets a daily quota shared across the hosted services,
3,000 calls by default (a brand-new account gets less for its first days). Both reset at 00:00 UTC.
When it runs out the service says `quota-exhausted` (or `trial-daily-limit`); wait for the reset.

Every failure prints `[pd-key] <reason>` and one `Fix:` line. Common ones:
[Troubleshooting](troubleshooting.md).

## The Keys page

**`/playdreams-keys` opens Art Studio on the Keys page** (also the **Keys** link beside the Settings
gear). Every key and tool path the harness reads is there, grouped, with add, edit, delete, rename
and move.

**Keys are managed by code only.** No model takes part. The AI can open the page and see which keys
are set, nothing more: no agent tool reads, writes, edits, deletes, renames or moves a key. Ask an
agent to set one and it opens this page and stops.

- **Groups:** PlayDreams, Engine, App stores, AI models, Jen (art director), CivCharts, Studio
  accounts, Other tools, Custom Parameters. Each shows how many keys are set (`3 of 9 set`) and a dot
  when a key this project needs is missing. A row exists only for a key some harness code reads.
- **A row shows** the layer that wins (`.env`, `.env.local`, the main checkout's `.env`, the
  publisher file, the OS environment, or not set); one chip per file that holds the key, each with
  **Edit**, **Delete** and, where allowed, **Move**; and badges (`secret`, `deprecated name` with
  **Rename to**, `ships in client JavaScript`). The page edits only `.env` and the publisher file; a
  key set elsewhere says "change it there" and offers **Add to .env** as an override.
- **Masked secrets:** `********` plus the last 4 characters (`************` with no tail under 12
  characters). The server builds the mask; the full value never reaches your browser. **Editing a
  secret means typing a new one.** Paths (tool paths, key-file paths) are not secrets and show in
  full, though they are kept out of what the AI reads.
- **Detect for tool paths:** on open the page looks on disk for Godot, Unity Hub editors, Blender,
  ffmpeg, the Android SDK, the JDK and its debug keystore, Godot export templates, bundletool,
  Python and gitleaks, and says where each came from. **Nothing is saved until you press Save,** and
  a path you set is never replaced. Detection only checks files; it runs and fetches nothing.
- **Custom Parameters:** **Add parameter** takes any `NAME=value` (A-Z, 0-9, `_`), treated as a
  secret. A client prefix (`VITE_`, `NEXT_PUBLIC_`, ...) is refused, because bundlers ship those in
  JavaScript.
- **Locked tab:** a tab opened from a bookmark or the gear, or one that outlived a studio restart,
  says "Editing is locked in this tab." Run `/playdreams-keys` for an editable one.

### Which file a key goes to

| Key class | Default | Also allowed |
|---|---|---|
| Publisher (account keys shared by every game) | the publisher file, when linked | project `.env` as a per-game override |
| Project (one game) | project `.env` | none |
| Machine (one computer, like `JAVA_HOME`) | project `.env` (or an OS user variable) | none |
| Custom | project `.env` | the publisher file, when linked |

The files strip at the top shows whether `.env` exists and the publisher file's state, never its
path. **Set up** creates or links a publisher file. **Move** copies a key into the other file, then
deletes it from the first (if the delete fails, the page says so).

### The PlayDreams row

The sign-in sits in the `PLAYDREAMS_MCP_TOKEN` row: **Sign in to PlayDreams** when signed out (with
an "Open sign-in page" link if the tab is blocked); a trial banner with days or calls left; **Switch
account**, **Sign out of this device** and **Manage devices** when signed in. A key from `.env` is
shown as such; "Use a key I already have" opens the row's `.env` editor.

### What protects your keys, and what does not

- **At the source:** no tool result, page capture, log or error message carries a value.
  Diagnostics name files by role ("the publisher file"), never by path.
- **A second line:** an output filter replaces your actual key values (8+ characters) in tool
  results and the studio chat with `[REDACTED:NAME]`. A key pasted into the chat is refused.
- **Session guardrails:** Claude Code deny rules for `.env`, `.env.local` and your linked publisher
  file, plus read hooks that block the obvious shortcuts (`cat .env`, a curl to the Keys route).

Said plainly: these stop the **accidental** read, not a determined one. They are guardrails, not a
wall.

## If you prefer not to connect

The harness works without the PlayDreams server: the three agents, every gate, all engines, Godot
recipes and validation, the Art Studio with your own image keys, and template matching against the
bundled catalog. You give up only the hosted extras above.

To keep it from making a trial key, set `PLAYDREAMS_TRIAL=off` in `.env` (or use
`install-into.mjs --no-trial`; the old `--no-sign-in` still works). It does not remove a key you
already have (`pd-key.mjs logout` does). Reports the harness sends have their own switches:
[`TELEMETRY.md`](../TELEMETRY.md).
