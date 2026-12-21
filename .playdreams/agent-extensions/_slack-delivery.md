<!-- on-demand: delivering a build artifact to a human's device via Slack. Read when a build must reach a real phone/tester, or when a browser download of a build will not finish. -->
# Slack build delivery — `slack-deliver.mjs`

Puts a build artifact in a Slack channel, where the recipient's Slack app downloads and installs it.
**Artifact-agnostic** — `.apk`, `.aab`, `.ipa`, a zip, a screenshot, a log; anything on disk.

```bash
node .playdreams/scripts/slack-deliver.mjs <project>/.export/android/dbg.apk
node .playdreams/scripts/slack-deliver.mjs build.apk --channel C0123456789 --comment "vc13 — fixes the tray jam"
node .playdreams/scripts/slack-deliver.mjs shots.zip --keep --json
```

## Why this exists (do not delete it as redundant with the file host)

Producing a build and *getting it onto a device* are different problems. The other route is a
self-hosted file host, and it serves builds **correctly** — verified `Content-Length`,
`Content-Type: application/vnd.android.package-archive`, `Content-Disposition: attachment`. Chrome on
Android still would not **finalise** the download: it reached `153.60 MB / 153.60 MB`, sat on
*"Downloading…"* behind a pause button, and the file never appeared in the Downloads app.

Ruled out **by test, not by argument**:

| Suspected cause | How it was ruled out |
|---|---|
| File size | Identical failure at 307 MB and at 147 MB |
| VPN / tunnelling | Disabled — same result |
| The server | Headers and byte count verified on the wire |

Slack's own downloader completes on the same device, same network, same file. So this is not a nicer
wrapper around the same transport — **it is a different client on the device**, which is the entire
point. Keep both routes: a link is better for a wide audience, Slack is what works on a phone.

## Setup (once per workspace, ~5 minutes)

1. **Create the app from a manifest.** <https://api.slack.com/apps> → *Create New App* → *From a
   manifest* → pick the workspace → paste:

   ```json
   {
     "display_information": {
       "name": "Build Delivery",
       "description": "Posts build artifacts to a channel so testers can install them."
     },
     "features": {
       "bot_user": { "display_name": "Build Delivery", "always_online": false }
     },
     "oauth_config": {
       "scopes": { "bot": ["files:write", "chat:write"] }
     },
     "settings": {
       "org_deploy_enabled": false,
       "socket_mode_enabled": false,
       "token_rotation_enabled": false
     }
   }
   ```

   Those two scopes are the whole ask. **`channels:read` is deliberately NOT requested** — a delivery
   tool has no business enumerating a workspace's channels — which is why you pass a channel **ID**
   rather than a `#name`.

2. **Install it:** *Install to Workspace* → *Allow*. Copy the **Bot User OAuth Token** (`xoxb-…`)
   from *OAuth & Permissions*. A user token (`xoxp-…`) is a different identity and is refused.

3. **Invite the bot to the channel:** in Slack, in that channel, type `/invite @Build Delivery`.
   **This step is not optional and is the one people skip** — without it Slack answers
   `not_in_channel`, and in the shapes where it does not, the file lands where nobody can see it.

4. **Get the channel ID:** click the channel name → *About* → the ID (`C…`) is at the bottom.
   *Copy link* also ends in it.

5. **Put both in the project `.env`** (gitignored — the token is a secret and is never echoed,
   logged, or written to the retention record):

   ```bash
   SLACK_BOT_TOKEN=xoxb-…
   SLACK_DELIVERY_CHANNEL=C0123456789
   ```

   `--channel` overrides the default per run, so one workspace can serve debug builds and release
   candidates from separate channels.

## How the upload works

Slack's `files.upload` is retired; the modern flow is three steps, and the script does all three:

1. `files.getUploadURLExternal` — reserve a URL for a named file of a known length.
2. `POST` the bytes to that URL. Not a Slack API call: it answers with text, and a non-2xx means the
   bytes never landed. Nothing is posted to the channel yet.
3. `files.completeUploadExternal` with `channel_id` — this is what makes the file visible.

## Retention

A free workspace has a **5 GB total** allowance; a debug build is 100–300 MB, so a few weeks of
iteration fills it. After a successful upload the script deletes **the previous artifact it posted to
that same channel** — per-channel, recorded in `.playdreams/var/state/slack-delivery.json`, so one
channel's pruning never reaches into another's. `--keep` opts out (use it when a specific build must
stay pinned for a tester). A failed prune is reported and **never** fails the delivery that already
succeeded; the file id it could not delete is kept as an orphan in the same record and retried on the
next delivery to that channel, so a transient error never leaks a build into the quota.

## When Slack says something terse

The script translates these, but here is the table:

| Slack error | What it actually means |
|---|---|
| `not_in_channel` | The bot was never invited. `/invite @YourBot` in that channel. |
| `channel_not_found` | Wrong ID — or a `#name` was passed where an ID is required. |
| `missing_scope` | A scope is absent. Add it, then **reinstall the app** — adding a scope without reinstalling changes nothing. |
| `invalid_auth` / `token_expired` | The token is wrong, revoked, or from another workspace. |
| `not_allowed_token_type` | A user token (`xoxp-…`) was used; it must be `xoxb-…`. |
| `ratelimited` | Wait a minute and re-run. |

## Notes for agents

- **Offer this the moment a build must reach a human** — a debug APK for the director, a build a
  tester will install, a capture bundle too big to paste. Delivery is not automatic and is not part
  of any gate: it is an explicit act, so ask before posting into a shared channel.
- It proves **nothing** about the build. A green delivery is a transport receipt; launch and render
  verification is Tier 1 (`local-launch-smoke.mjs`) — see `_android-release-verification.md`.
- Exit codes: `0` delivered, `1` anything else (bad args, missing config, upload or API failure).
  `--json` prints the machine-readable result (`fileId`, `permalink`, `size`, `pruned`, `orphansPending`) after the
  human lines.
- Never paste the token into a command line, a log, or a commit. It belongs in `.env` only.
