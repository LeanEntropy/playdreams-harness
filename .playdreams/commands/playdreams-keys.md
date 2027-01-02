---
description: Open Art Studio on the Keys page, the screen where you set your API keys (.env and the publisher file). Works with no PD key and no setup.
---
You are the orchestrator. The user wants to set or change their keys. Open the Keys page and stop.
Never ask for a key in chat, never read or print `.env`, and never write a key yourself: no tool can,
by design. The user types keys on the Keys page only.

1. Call `studio_open` with `route: "keys"`. Call the tool directly. On success, tell the user exactly
   "The studio is open in your browser." and never print a URL. The server starts the studio itself
   when it hosts none, so a missing PD key or a standalone server is not a reason to stop.
2. Only if `studio_open` is unavailable or returns an error: run
   `node .playdreams/scripts/studio.mjs open --route keys`
   and keep it running (it keeps serving the studio until stopped). Tell the user the
   studio is open in their browser. If that fails too, give the user that command to run in a
   terminal in the project folder.
3. Tell the user, in at most four short lines:
   - Keys are grouped (PlayDreams, AI models, Platforms, ...): Add, Edit, Delete or Move one per
     file; secrets show only their last 4 characters; Detect fills in tool paths (Godot, Blender,
     Android SDK, ...) for you to confirm; Custom Parameters takes any name.
   - PlayDreams: the sign-in sits in the PlayDreams group (free with Google or GitHub; on a trial,
     "Keep my access"), or add an existing key to `PLAYDREAMS_MCP_TOKEN`.
   - After a save the page says what needs a new session or a rebuild
     (`node .playdreams/scripts/mcp-build.mjs`, then a new session), e.g. for `FIGMA_PAT`.
   - Paid art generation stays off until you set a spend budget: Settings (gear), Budget fields.

Follow what the user wrote after the name, if anything.
