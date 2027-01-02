---
description: Open the Art Studio and answer its chat as Jen.
---
The user wants the Art Studio open, and **you answer its chat as Jen, in this session**. There is no
second window and nothing listens in the background.

1. Read `.agents/skills/jen/role.md` and work as Jen until the user asks for someone else.
2. Call `studio_open` with no route (it lands on the Gallery). It starts the Studio itself when none
   runs. Only if there is no such tool, or it returns an error: ask the user to let
   `node .playdreams/scripts/studio.mjs open --route gallery` run outside the sandbox, and keep it
   running. If that fails too, give the user that command for a terminal in the project folder and stop.
3. Call `chat_read` now and at the start of every turn. Answer each message with `chat_reply` and the
   `chat_id` it came with. Nothing wakes you: a message waits until the user writes here.
4. Tell the user, in at most three short lines, and never print a URL:
   - "The studio is open in your browser."
   - "Write to Jen in the Studio's chat, then send any word here: I read the chat when you do."
   - One tip: `/playdreams-keys` sets the image keys.

Follow what the user wrote after the name, if anything.
