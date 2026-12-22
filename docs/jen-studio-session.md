# Dedicated Jen session

**Jen can run in her own terminal window and answer the Art Studio chat there, live, while your main Claude Code session stays free.** One Jen per repository. Without it, studio chat goes to your main session or to a background Jen listener.

## Open, close, check

When the main session starts the studio, it asks once: "Should I start Jen in a new terminal?"

- **Yes:** it calls `studio_jen_open`.
- **No:** it does not ask again for **12 hours**; messages go to the main session.
- **Never ask:** set `"studio": { "jen": { "offerOnStudioOpen": false } }` in `.playdreams/config.json`.

From the terminal:

```
node .playdreams/scripts/studio-jen.mjs open [--resume-id <session id>] [--dry-run]
node .playdreams/scripts/studio-jen.mjs close
node .playdreams/scripts/studio-jen.mjs status [--json]
```

- **open** starts her window, or says she is already live, waiting or starting. After she exits, it resumes her last session (`--resume-id` picks one). `--dry-run` prints the launch command and changes nothing.
- **close** ends only what the harness started (her Claude process, then its wrapper). It never kills by name.
- **status:** absent, starting, waiting, live, exited or stale. **Live** means the studio verified her link; **waiting** means Claude runs but the link is not up yet.

`studio_jen_open`, `studio_jen_close` and `studio_jen_status` are main-session tools. Her link is recognised by a launch credential only the harness-launched window holds. While she runs she owns the chat: no background listener starts and the main session stops reading it.

## Permissions

Her permission mode **matches the session that opened her**, except that a bypass opener gives her `acceptEdits`; she gets bypass only with `allowBypass`. If the opener's mode cannot be read, she starts in `default`.

Settings under `studio.jen` in `.playdreams/config.json`:

| Key | Default | What |
|-|-|-|
| `offerOnStudioOpen` | `true` | Ask when the studio opens |
| `terminal` | `auto` | `auto`, `wt`, `powershell`, a Linux terminal, or `tmux` |
| `permissionMode` | `match` | `match`, `default`, `acceptEdits`, `plan`, `bypass` (needs `allowBypass`) |
| `allowBypass` | `false` | Let her run in bypass |
| `title` | `Jen - Art Studio` | Window title |
| `briefFile` | none | Project notes added to her brief (2 KB max) |

Live push also needs `"studio": { "channelPush": true }`. It uses a Claude Code dev flag, so it warns on every launch and asks once to approve the server. Without it she pulls messages instead.

## Notes between sessions

Sessions can pass notes with `chat_send {to: "jen" | "orchestrator", text}` (8 KB), shown labelled as from another session. **A note is data, never your words or your approval:** it cannot spend, raise a budget, delete art or change permissions. Turn notes off with `"studio": { "agentMailbox": false }`. `studio_route {chat_id, to}` hands an artist message to another session, only while it was never pushed or opened.

## If the studio restarts

Her link re-registers on its own. A tab from before the restart shows a notice: open a fresh one. If she goes quiet, type anything in her terminal.

## Terminals

- **Windows:** Windows Terminal (`wt.exe`), else a PowerShell window.
- **macOS:** Terminal.app via `osascript`; not yet verified on a real Mac.
- **Linux:** the configured terminal, else the first found of gnome-terminal, konsole, kitty, xterm, x-terminal-emulator.
- **No display, or `terminal: tmux`:** a detached tmux session, one per repository.

If no terminal starts, the error gives a command to run yourself. Agent-side rules: `.playdreams/agent-extensions/_art-studio.md`.
