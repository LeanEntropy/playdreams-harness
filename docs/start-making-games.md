# Start making games

**You install it, type `$new-game`, and keep working with Codex as usual.** Civi, Jen and Dani
pick up the design, art and store work as it comes up. You work on your game over many sessions and
stay in charge.

## 1. Install

You need Codex, Node.js 18+ and Git, plus your engine: Godot 4.6+ (newer versions accepted,
labelled untested until verified), Unity 6+, or nothing extra for Web (Phaser 4 for 2D, three.js for
3D).

```
git clone --single-branch --branch codex-release https://github.com/LeanEntropy/playdreams-harness.git playdreams-codex
git init my-game
node playdreams-codex/.playdreams/scripts/install-into.mjs my-game --engine godot
cd my-game
```

(or `--engine unity`, `--engine web`)

`my-game` is now your game project. Every install step and setting: [Setup](setup.md).

## 2. Connect (recommended)

No registration is needed to start: a temporary free key starts automatically. To keep it, sign in
free with Google or GitHub, once per machine:

```
node .playdreams/scripts/pd-key.mjs connect
```

Or say "sign me in". Details: [Sign-in and keys](sign-in-and-keys.md).

## 3. Start Codex and pick a way in

```
codex
```

Choose **Trust and continue**, then **Trust all and continue** for the hooks: they are the harness's
checks.

- **You have an idea:** `$new-game`. It asks a few questions, one at a time: production or
  prototype, the engine, and where you ship (web, Android, iOS, Windows).
- **You have a game already:** install into its folder ([Setup](setup.md#2-existing-game-godot-or-unity)), then
  type `$setup-game` there.
  Godot or Unity.
- **You want a game like another game:** `$start-from-reference`. Bring the game's name and one
  gameplay video.

If Codex was already open in the folder, restart it first: it loads new skills only at start.

Two things worth doing early:

- **Add your keys:** `$playdreams-keys` opens the Keys page (or edit `.env`).
- **Start the Art Studio:** type `$art-studio` (or tell Codex "start the art studio"). It opens in
  your browser, beside your session, with Jen's chat on the right; your session answers as Jen when you
  send it a message.

## 4. Your team

- **Civi** designs the game with you: the brief, the GDD, the features.
- **Jen** sets the look: art direction, UI, generated art. She asks where art should come from, and
  before spending money.
- **Dani** handles the store and growth when you get that far.

They step in on their own. To talk to one directly: `$civi`, `$jen` or `$dani`; `$orchestrator`
takes you back.

## 5. Approve the gates

A production game stops three times and asks you:

1. **Gate A:** the art direction.
2. **Gate B:** the GDD.
3. **Gate C:** the technical plan is ready to build.

Say yes, no and why, or yes with notes. Nothing moves on without you. A prototype skips the gates:
you play first, then `$promote` it.

## 6. See it run

Features are built with `$write-plan` and `$execute-plan`. Before a feature counts as done, the
harness boots the real game and checks it runs; for anything visible it takes a screenshot that Jen
checks against the art direction. `$game-status` shows where you are.

## Get help

- **Something broke:** [Troubleshooting](troubleshooting.md).
- **Words you do not know:** [Glossary](glossary.md).
- **Bugs and questions:** open an issue on the GitHub repo.
