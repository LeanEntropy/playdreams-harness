# Sign-in and keys

**You do not have to sign in to start. The first PlayDreams service call makes a free 7-day trial (1,500 calls, 300 a day) with no steps. Sign in free with Google or GitHub to keep going.** One PlayDreams key (`PLAYDREAMS_MCP_TOKEN=pdk_...`) opens every hosted PlayDreams service, and every project on the machine reuses it.

The hosted services and the content they serve are not part of the open-source licence; using them is governed by the PlayDreams [terms of service](https://users.playdreams.dev/terms) and [privacy policy](https://users.playdreams.dev/privacy). See [what the licence covers](../README.md#what-the-licence-covers).

Every other key (image models, store accounts, tool paths, your own parameters) lives on the **Keys page** in Art Studio: `/playdreams-keys`.

**Your first two steps in Claude Code:**

1. **Add your keys:** run `/playdreams-keys` to open the Keys page (or edit `.env` directly).
2. **Open the Art Studio alongside your session:** tell Claude "run art studio". It opens in your browser and runs in parallel with Claude Code, chat docked on the right.

## The Keys page

**`/playdreams-keys` opens Art Studio on the Keys page.** Every key and tool path the harness reads is there, grouped, with add, edit, delete, rename and move. You can also reach it from the **Keys** link beside the Settings gear.

**Keys are managed by code only.** The page and its routes are plain code; no model takes part. The AI can open this page and see which keys are set, nothing more. No agent tool reads, writes, edits, deletes, renames or moves a key, and if you ask an agent in chat to set one, it opens this page and stops.

### Groups

The page folds keys into groups, in this order: **PlayDreams**, **Engine**, **App stores**, **AI models**, **Jen (art director)**, **CivCharts**, **Studio accounts**, **Other tools**, **Custom Parameters**. Each group says how many of its keys are set (`3 of 9 set`) and shows a dot when a key this project needs is missing. The filter box searches every group. A row exists only for a key some harness code actually reads; anything else you add lands in Custom Parameters.

### What a row shows

- **Active from:** the layer that wins: `.env`, `.env.local`, the main checkout's `.env`, the publisher file, the OS environment, or not set.
- **One chip per file that holds the key** (`.env`, publisher file), each with its own **Edit**, **Delete** and, where the other file may hold it, **Move**. These two files are the only ones the page edits. A key set only in the OS environment or `.env.local` says "change it there" and offers **Add to .env** as an override.
- **Badges:** `secret`, `deprecated name` (with **Rename to** the current name), `ships in client JavaScript`.

### Masked secrets

A secret shows `********` plus its last 4 characters. A value under 12 characters shows `************` with no tail, since four characters of a short password is half of it. The asterisk run is fixed, so it never tells the length. The server builds the mask; the full value never reaches your browser. **Editing a secret means typing a new one.** The old value is never shown, copied or prefilled. Paths are not secrets: tool paths and paths to key files (`APPLE_ASC_KEY_P8`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`, keystore and `.p12` paths) show in full, with no "Get a key" link. The file a path names stays on disk, and paths are still kept out of what the AI reads.

### Detect for tool paths

Unset path keys get filled in for you. When the page opens it looks on disk for Godot, Unity Hub editors, Blender, ffmpeg, the Android SDK, the JDK and its debug keystore, Godot export templates, bundletool's cache, Python and gitleaks. Each candidate says where it came from ("found in PATH", "Unity Hub default", "Steam", "Android Studio JBR"). One candidate prefills the editor; several show a picker with an "Other path" entry. **Nothing is saved until you press Save,** and a path you already set is never replaced. Press **Detect** on Engine or Other tools to look again. Detection only checks files: it runs nothing and fetches nothing.

### Custom Parameters

**Add parameter** takes any `NAME=value` (A-Z, 0-9 and `_`). Custom values are treated as secrets. A client prefix (`VITE_`, `NEXT_PUBLIC_`, ...) is refused in every file, because a bundler copies those into shipped JavaScript. Custom keys can be renamed in place.

### Which file a key goes to

| Key class | Default | Also allowed |
|---|---|---|
| Publisher (account keys shared by every game) | the publisher file, when linked | project `.env` as a per-game override |
| Project (one game) | project `.env` | none |
| Machine (one computer, like `JAVA_HOME`) | project `.env` (or an OS user variable) | none |
| Custom | project `.env` | the publisher file, when linked |

The files strip at the top shows whether `.env` exists and the publisher file's state (not set up, linked, missing, bad permissions, refused place), never its path. **Set up** creates or links a publisher file at a path you type. **Move** copies a key into the other file, then deletes it from the first; if the delete fails the page says so and you delete the old copy yourself.

### Locked

A tab opened from a bookmark or the gear, or one that outlived a studio restart, shows a banner: "Editing is locked in this tab." Rows still show status. Run `/playdreams-keys` to open an editable tab.

### What protects your keys, and what does not

- **At the source:** no tool result, page capture, log, telemetry event or error message carries a value. Diagnostics name files by role ("the publisher file"), never by path.
- **A second line:** an output filter replaces any of your actual key values (8 characters or longer) in tool results and in the studio chat with `[REDACTED:NAME]`. Paste a key into the chat and it is refused: "That is one of your keys. Put it on the Keys page."
- **Session guardrails:** Claude Code's own deny rules for `.env`, `.env.local` and your linked publisher file, plus two read hooks that block the honest shortcut (`cat .env`, a curl to the Keys route).

The limit, said plainly: these layers stop the **accidental** read, not a determined one. A script can still open a file. They are guardrails, not a wall.

## What the key unlocks

- **Game-design knowledge:** genres, mechanics, design guides (`gdk_*` tools).
- **CC0 Assets Library:** CC0 game assets (`assets_*` tools).
- **Template catalog:** hosted starter games (`templates_*` tools).

All three come through the `playdreams` MCP server. A web project gets game-design knowledge and the CC0 Assets Library, not the template catalog.

**Without a key the harness still works.** The three agents, every gate, all three engines, Godot recipes and validation, the Art Studio with your own image keys, and template matching against the bundled catalog all run. The three services above say they need a key and print the sign-in command. Nothing else breaks.

## The trial

- **It starts by itself.** The first call to a PlayDreams service makes a trial key on your machine and registers it. Setup asks nothing and prints one line about it.
- **What it is:** 7 days or 1,500 calls, whichever ends first, and at most 300 calls a day (resets 00:00 UTC). It covers the same services as a signed-in key.
- **What it sends:** a random install id and the hash of the key. No name, no email, no personal data.
- **When it ends:** the service answers `trial-ended` (or `trial-daily-limit` for the day) and the fix line says to sign in. Nothing is lost: your projects, keys and settings stay.
- **Opt out:** `install-into.mjs --no-trial` (the old `--no-sign-in` still works) records that this machine should never make a trial. Services then stay off until you sign in.

## Sign in

Say "sign me in" to an agent, open the Keys page in Art Studio (`/playdreams-keys`), or run:

```
node .playdreams/scripts/pd-key.mjs connect
```

It tries the quiet ways first and asks nothing it can find out itself:

1. **Your GitHub CLI login (`gh`).** If `gh` is logged in, it asks once for your consent, sends the `gh` token one time to `https://users.playdreams.dev` to confirm who you are, and does not store it. Skip it with `PLAYDREAMS_SIGNIN_GH=off`.
2. **Your SSH key.** If the key is published on your GitHub account, unencrypted or loaded in `ssh-agent`, and `github.com` is in `known_hosts`, it signs a challenge. No click.
3. **The browser.** It opens `https://users.playdreams.dev/connect`. Choose **Google** or **GitHub**.
   - **Same machine:** the page returns to a small listener that only this process runs (127.0.0.1). That is the proof, so there is no Approve click.
   - **Another device, SSH session, or no display:** the page shows a code. Compare it with the one in your terminal, then click **Approve**. **Approve only a code your own agent just showed you.** On the return page, "Finish with the code instead" switches a loopback sign-in to this route.

Options:

- `--no-browser` prints the link and uses the code-compare Approve screen.
- `--switch` signs in as a different account (see below).
- `--github-device` is the GitHub device-code fallback (`--github <user>` names the account).
- `connect --wait` finishes a sign-in already in progress. Agents use it after relaying the link.

Check it any time:

```
node .playdreams/scripts/pd-key.mjs status
```

`ok` means you are set. `ensure` re-checks the key and saves it for your other projects. The older `login --github <user>` still works.

## Accounts and devices

- **One account, both providers.** Signing in with Google and with GitHub makes two identities. Link them on the account page (`https://users.playdreams.dev/account`) so they open the same account. Linking asks for fresh proof of both.
- **One key per device.** Every sign-in makes a new key for this device, and only its hash is sent. **Manage devices** on the account page lists them and lets you revoke any one, up to 20.
- **Switch account:** `connect --switch`, or Switch account on the Keys page. The old key stays until the new one is installed.
- **Sign out of this device:** `pd-key.mjs logout`, or the button on the Keys page. It revokes this device's key and removes the local file. A key copied into a `.env` elsewhere is a different device key; revoke it on the account page.
- **No email is stored.** Google and GitHub confirm who you are; the account keeps their ids, never your address.

## The PlayDreams row

The sign-in sits in the `PLAYDREAMS_MCP_TOKEN` row of the PlayDreams group, beside that key's own file chips.

- **Signed out:** Sign in to PlayDreams. It runs the same method order and shows the link or code there. If the browser tab is blocked, use the "Open sign-in page" link.
- **Trial:** a banner shows days or calls left, whichever is closer to ending, turning amber, then red, then "ended".
- **Signed in:** Switch account, Sign out of this device, Manage devices.
- **A key from `.env`:** shown as such; sign-in and sign-out then change only the key file. To use a key you already have, press "Use a key I already have": it opens the row's `.env` editor. After any save or delete on the row the sign-in status refreshes.

## Where the key is stored

The harness looks in this order and uses the first PD key it finds:

1. The OS environment (`PLAYDREAMS_MCP_TOKEN`).
2. Your project `.env` (and `.env.local`).
3. The publisher file named by `PUBLISHER_ENV_FILE` in your `.env`.
4. The user key file `~/.playdreams/auth/pd-key.json` (owner-only).

You can paste `PLAYDREAMS_MCP_TOKEN=pdk_...` into `.env` yourself. **Never commit `.env` or a key.** No harness command prints a key, only its id. On Windows the key file is locked to your user. If `status` names other groups that can read it, it prints the `icacls` fix.

**Why not the OS credential store?** The secret is one revocable bearer key per device, checked on every call. There is no short-lived token to refresh, so a credential store would only move the same secret. The readers that must keep working (the MCP server, the Studio, CI, headless Linux with no Secret Service) would each need a native module or a shell-out. A file with owner-only permissions does the same job everywhere.

**Where a PD key may go.** Only to PlayDreams addresses (`https://users.playdreams.dev` and the hosted services), with redirects refused. A custom upstream in `hosted-upstreams.json` never gets your PD key: it uses its own credential from `auth.env`, for example `"auth": {"env": "MY_UPSTREAM_TOKEN"}`.

## Rotate and revoke

- **Rotate:** `pd-key.mjs rotate`. The old key stops at once. Do this if a key leaks.
- **Revoke a device:** on the account page. That device signs in again.

## Quotas

A trial gets 300 calls a day. A signed-in key gets a daily quota shared across the hosted services, 3,000 calls by default, and a brand-new account gets a smaller one for its first days. Both reset at 00:00 UTC. When it runs out the service says `quota-exhausted` (or `trial-daily-limit`). Wait for the reset.

## If it fails

Every failure prints `[pd-key] <reason>` and one `Fix:` line. The common ones are in `docs/troubleshooting.md` (trial ended, daily limit, `gh` token refused, popup blocked, "Finish with the code instead", `known_hosts`).

## Telemetry

**Telemetry is on by default.** It sends usage data about the harness, not your game, and you are told once, on screen, before anything leaves. Harness insights and agent lessons have their own switches, independent of telemetry; keeping both on is recommended (insights get harness bugs fixed). Turn any of them down with one line in `.env`, or in Art Studio > Keys:

```
HARNESS_TELEMETRY=off            # no usage rows sent; MCP usage still logs locally
HARNESS_TELEMETRY=none           # no usage rows sent or written
PLAYDREAMS_REPORT_INSIGHTS=off   # no harness insights sent; they still log locally
PLAYDREAMS_SHARE_LESSONS=off     # no agent lessons uploaded; they stay on the machine
```

The first PlayDreams service call also contacts pd-auth with a random install id to register the trial key. That is not telemetry and none of these switches changes it; `--no-trial` does. The full field list, destination and retention are in `TELEMETRY.md`.

## Takeaways

- **It works with no steps.** A free trial starts on the first call.
- **Sign in free with Google or GitHub to keep it.** `pd-key.mjs connect`, or "sign me in".
- **One key per device.** Revoke any of them on the account page. Never commit one.
- **Every other key goes on the Keys page.** Code manages it; the AI only opens the page.
