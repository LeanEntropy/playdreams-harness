# Art studio — CLAUDE.md

This folder is a PlayDreams **art studio** (art-only install): a local studio page for making game
art with Jen, the art director. There is no game project, no engine and no production gates here.

<!-- TRACK REGION: harness-owned below this line -->

## Start

```bash
node .playdreams/scripts/pd-key.mjs connect                        # optional: keep the PlayDreams key (a free trial starts by itself)
claude                                                             # start Claude Code as usual
```

Then ask Jen: "open the art studio" (`studio_open`). Chat is docked in the page, and its header
shows whether Jen is listening.

- Each studio tab talks to the session that opened it. **Send to another session** in the chat
  header moves a conversation.
- Studio messages are pulled (`chat_read`). An idle session is woken within about 1 s while its
  waiter runs. If the header says Jen is away, type anything in her terminal.
- **One background Jen listens.** When you open the studio, read `listener` in `studio_open`'s result:
  `spawn: true` → run `node .playdreams/scripts/studio-listener.mjs spawn` and pass its `agent`
  object to the Agent tool unchanged (background; ends when Claude Code restarts). `spawn: false` →
  one is live, or a launcher session (live push, its own window) owns the chat: spawn nothing.
- `node .playdreams/scripts/studio.mjs open` opens the studio with no session, for browsing. Chat
  messages wait until a session starts.
- `/art-studio` opens the studio and starts Jen's own session in a new terminal window (typing it
  is the yes: no question). A dedicated Jen owns the chat; only if she fails to open does it spawn the background listener.
- `/playdreams-keys` opens the Keys page: your image-generation keys (AI models), tool paths
  (Detect finds Blender and ffmpeg) and the PlayDreams key (paste one, or sign in with Google or
  GitHub; the trial banner is there). Secrets show only their last 4 characters. Keys are managed by
  code only: an agent can open the page, never read or set a key. It works with no key and no setup.
- Optional live push: `node .playdreams/scripts/studio-launch.mjs` instead of `claude`, plus
  `"studio": { "channelPush": true }` in `.playdreams/config.json`. It uses a Claude Code dev flag
  (`--dangerously-load-development-channels`): expect a warning on every launch and a one-time
  server-approval prompt.

## Rules

- **Talk to Jen.** Art requests go to Jen (`/jen`, or the `jen` agent). She works through the
  `playdreams` tools: studio, chat, art registry, generation, export.
- **Paid generation is capped.** Images run headless through `art-gen.mjs`, and the studio page is
  optional. A job above the approval threshold waits for the artist: Approve in the studio page, or
  run it in their own terminal. A take waits for the artist's Approve. No session approves a spend.
- **The PlayDreams key** unlocks the hosted tools (asset packs): `node .playdreams/scripts/pd-key.mjs
  status` says where it resolves from.
- **Never read `.env`** or any key file; a hook blocks it.
- Studio guide: `.playdreams/agent-extensions/_art-studio.md`.

To turn this folder into a full game project later, run the harness installer with an engine:
`node <harness>/.playdreams/scripts/install-into.mjs <this folder> --engine godot`.
