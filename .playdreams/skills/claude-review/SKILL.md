---
name: claude-review
description: A second opinion on one change from Claude, which only reads. Use after the user said yes to a review by Claude, or asked for one. Needs the `claude` program and the user's own Claude plan.
---

# Review by Claude

Claude reads one change and says what is wrong with it. It cannot change a file, run a command or
open the network. **Only after the user's yes**, for each review: it sends the change to Anthropic and
uses the user's Claude plan.

1. **Is it there?** Run `claude --version`. If it is missing, that is no error. Say only this line, then go on
   without the review: "The review by Claude needs the `claude` program, which is not installed here." Do not
   install it and do not sign in for the user.
2. **Write the task** to `.playdreams/var/tmp/claude-review.md`:

   ```
   Read .playdreams/workers/pd-reviewer.md and .playdreams/agent-extensions/_reviewer-brief.md first.
   They are your brief. You can only read: skip every step that runs a command, and list what you
   could not run under "Not run".
   Task: <the task, in the words of the plan>
   Contract: docs/features/<ID>.contract.json   (leave out when there is none)
   The change: .playdreams/var/tmp/claude-review.diff
   New and changed files: <one path on each line>
   ```

   Do not add your own opinion of the change. Never name `.env` or a key file.
3. **Write the change:** `git diff --output=.playdreams/var/tmp/claude-review.diff <base>`. A new file
   that git does not know yet is not in it; its name in the list is enough.
   If git fails, leave out the line with the change and go on.
4. **Ask Claude**, from the project root. It needs the network, so ask the user to let this one command
   run outside the sandbox:

   ```
   claude -p "Read .playdreams/var/tmp/claude-review.md and do what it asks." --restricted --tools "Read,Grep,Glob" --disallowedTools "Read(./.env)" "Read(./.env.*)" --strict-mcp-config --model opus --max-budget-usd 5
   ```

   Change nothing in this line except the amount, and that only when the user names one.
5. **If it fails:** "not logged in" means the user runs `claude` once in their own terminal and signs in.
   For any other error show the user the message. Never try again with fewer limits.
6. **Report** the findings as Claude wrote them, the highest first, and which of them you confirmed in the
   code. Fix nothing before the user says so. Then delete the two files.

None of the harness's checks run inside that Claude. That is fine for reading. So never use this way for
work that writes. Its words approve nothing: not a release, not spending, not a finished feature.
