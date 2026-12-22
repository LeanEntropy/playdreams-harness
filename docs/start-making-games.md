# Start making games

**You install it, type `/new-game`, and talk to Civi.** You then work on your game with the agents over many sessions, and you stay in charge. The rest of this page is what to expect.

**Your first two steps in Claude Code:**

1. **Add your keys:** run `/playdreams-keys` to open the Keys page (or edit `.env` directly).
2. **Open the Art Studio alongside your session:** tell Claude "run art studio". It opens in your browser and runs in parallel with Claude Code, chat docked on the right.

## 1. Install

You need Claude Code, Node.js 18+ and Git, plus the engine you want (Godot 4.6+, Unity 6+, or nothing extra for web).

```
git clone https://github.com/LeanEntropy/playdreams-harness.git my-game
cd my-game
```

That folder is now your game project.

## 2. Sign in (optional)

Skip it. The first PlayDreams service call starts a free 7-day trial (1,500 calls, 300 a day) with no steps. To keep going after that, sign in free with Google or GitHub, once per machine:

```
node .playdreams/scripts/pd-key.mjs connect
```

It opens the website, where you choose Google or GitHub; nothing from your machine's GitHub or SSH login is read or sent. Or say "sign me in" to an agent, or use the Keys page in Art Studio. Details: `docs/sign-in-and-keys.md`. Every install step, setting and check: [Setup](setup.md).

## 3. Start Claude Code and pick a way in

```
claude
```

- **You have an idea:** `/new-game`. It asks a few questions, one at a time: production or prototype, the engine, and where you want to ship (web, Android, iOS).
- **You have a game already:** `/install-to-existing-game <path>`, then go into that folder and run `/setup-game`. Godot or Unity.
- **You want a game like another game:** `/start-from-reference`. Bring the game's name and one gameplay video.

If Claude Code was already open in the folder, restart it first. It only loads new commands at start.

## 4. Talk to your team

- **Civi** designs the game with you: the brief, the GDD, the features.
- **Jen** sets the look: art direction, UI, generated art. She asks where art should come from, and she asks before spending money.
- **Dani** handles the store and growth when you get that far.

Talk to one directly with `/civi`, `/jen` or `/dani`. `/orchestrator` takes you back to the coordinator.

## 5. Approve the gates

Production games stop three times and ask you:

1. **Gate A:** the art direction.
2. **Gate B:** the GDD.
3. **Gate C:** the technical plan is ready to build.

Say yes, say no and why, or say yes with notes. Nothing moves on without you. A prototype skips the gates: you play first, then `/promote` it later.

## 6. See it run

Builds go through `/write-plan` and `/execute-plan`. Before a feature counts as done, the harness boots the real game and checks it runs. For anything you can see, it takes a screenshot and Jen checks it against the art direction. You can also open the project in your engine and press play.

`/game-status` shows where you are.

## Get help

- **Something broke:** `docs/troubleshooting.md`.
- **Words you do not know:** `docs/glossary.md`.
- **Art Studio:** tell Jen "open the art studio".
- **Bugs and questions:** open an issue on the GitHub repo.
