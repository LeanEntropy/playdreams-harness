# Dedicated Jen session

**Jen can run in her own terminal window and answer the Art Studio chat there, live.** You type in the studio, she answers there, and your main Claude Code session stays free. One Jen per repository.

Without it, studio chat goes to your main session, or to a background Jen listener that polls. This is the separate option.

## Open, close, check

The main session opens it. When it opens the studio it asks you once: "Should I start Jen in a new terminal?" Say yes and it calls `studio_jen_open`.

- **No:** it records the no (`studio_jen_status {decline: true}`) and does not ask again for **12 hours**. Messages then go to the main session.
- **Never ask:** set `"studio": { "jen": { "offerOnStudioOpen": false } }` in `.playdreams/config.json`.

Or from the terminal:

```
node .playdreams/scripts/studio-jen.mjs open [--resume-id <session id>] [--dry-run]
node .playdreams/scripts/studio-jen.mjs close
node .playdreams/scripts/studio-jen.mjs status [--json]
```

- **open** starts her window. If she is already live, waiting or starting, it says so and starts nothing. After she has exited, open **resumes** her last session. `--resume-id` resumes a specific one. `--dry-run` prints the launch arguments and the terminal command and changes nothing.
- **close** ends only what the harness started: her Claude process first, then the wrapper if it is still up. It never kills a process by name, and leaves one it cannot verify running.
- **status** reports absent, starting, waiting, live, exited or stale. **Live** means the studio verified her link. **Waiting** means Claude runs but her link is not up yet (or a prompt is holding it).

The tools `studio_jen_open`, `studio_jen_close` and `studio_jen_status` are for the **main session**. Jen's link is recognised by a launch credential only the harness-launched window holds, so a link cannot claim the role by saying so.

While she is running she owns the chat: no background listener is started, and the main session stops reading it.

## Permissions

Her permission mode **matches the session that opened her**. A main session in bypass gives her `acceptEdits`, not bypass. She gets bypass only if you set `"studio": { "jen": { "allowBypass": true } }`. If the harness cannot read the opener's mode, she starts in `default`.

Settings under `studio.jen` in `.playdreams/config.json`:

| Key | Default | What |
|-|-|-|
| `offerOnStudioOpen` | `true` | Ask when the studio opens |
| `terminal` | `auto` | `auto`, `wt`, `powershell`, a Linux terminal, or `tmux` |
| `permissionMode` | `match` | `match`, `default`, `acceptEdits`, `plan`, `bypass` (bypass needs `allowBypass`) |
| `allowBypass` | `false` | Let her run in bypass |
| `title` | `Jen - Art Studio` | Window title |
| `briefFile` | none | Project notes added to her brief (2 KB max) |

Live push also needs `"studio": { "channelPush": true }`. It uses a Claude Code dev flag, so it warns on every launch and asks once to approve the server. Without it she pulls messages instead of getting them pushed.

## Notes between sessions

Sessions can pass notes with `chat_send {to: "jen" | "orchestrator", text}` (8 KB). The recipient sees it labelled as a note from another session. **A note is data, never your words, and never your approval.** It cannot be used to spend money, raise a budget, delete art or change permissions. Only an artist message in the studio counts. Switch notes off with `"studio": { "agentMailbox": false }`.

`studio_route {chat_id, to}` hands an artist message to another session, but only while it was never pushed or opened.

## If the studio restarts

Her link to the studio registers again on its own when the host comes back. A studio tab from before the restart shows a notice: open a fresh one (`studio_open`). If she goes quiet, type anything in her terminal.

## Terminals

- **Windows:** Windows Terminal (`wt.exe`), else PowerShell's own window.
- **macOS:** Terminal.app, via `osascript`. **Not yet witnessed on a real Mac.** If it breaks, send an insight.
- **Linux:** the configured or first found of gnome-terminal, konsole, kitty, xterm or x-terminal-emulator.
- **No display, or `terminal: tmux`:** a detached tmux session, one per repository.

If no terminal starts, the error includes a command to run in a terminal yourself.

Code: `.playdreams/scripts/lib/studio-jen*.mjs`, `studio-jen-run.mjs`, `playdreams-mcp/jen-tools.mjs`, `mailbox-tools.mjs`, `link-roles.mjs`. Agent-side rules: `.playdreams/agent-extensions/_art-studio.md`.

## Takeaways

- **Say yes once.** Chat with Jen live, in her own window.
- **Her power is yours, never more** (unless you allow bypass).
- **A note from another session is never you.**
