# PlayDreams for Codex (Beta)

**Make Godot, Unity and web games in Codex.** PlayDreams adds a game designer (Civi), an art director
(Jen) and a growth lead (Dani) to Codex, with an Art Studio in your browser, game-design knowledge, checks
and store publishing. You keep working in Codex as usual and stay in charge of the game.

This is a Beta: it is complete, but new. Please
[report what goes wrong](https://github.com/LeanEntropy/playdreams-harness/issues).

Developed by Ohad Barzilay (Civax).

[What you need](#1-what-you-need) · [Install](#2-install) · [First start](#3-first-start) ·
[Update](#4-update) · [Remove](#5-remove) · [Docs](#documentation) · [License](#license)

## 1. What you need

- **Codex 0.179.0 or newer**, signed in. Install or update it: `npm install -g @openai/codex@latest`
- **Node.js 18 or newer** and **Git**
- **Your engine:** Godot 4.6 or newer, or Unity 6 or newer. A web game (Phaser, three.js) needs nothing more.

## 2. Install

Open a terminal in the folder where you keep your games. Get PlayDreams, once:

```bash
git clone --single-branch --branch codex-release https://github.com/LeanEntropy/playdreams-harness.git playdreams-codex
```

Then make your game's folder and install into it. Use the lines for your engine.

**Godot**

```bash
git init my-game
node playdreams-codex/.playdreams/scripts/install-into.mjs my-game --engine godot
```

**Unity**

```bash
git init my-game
node playdreams-codex/.playdreams/scripts/install-into.mjs my-game --engine unity
```

**Web**

```bash
git init my-game
node playdreams-codex/.playdreams/scripts/install-into.mjs my-game --engine web
```

Only your engine's files go in. Do you already have a game? See
[Existing game](docs/setup.md#2-existing-game-godot-or-unity).

## 3. First start

```bash
cd my-game
codex
```

Codex asks two questions:

1. **Do you trust this folder?** Choose **Trust and continue**. Codex reads the project's settings only
   after that.
2. **Do you trust the hooks?** Choose **Trust all and continue**. The hooks are PlayDreams's checks: for
   example, they keep your keys out of the chat. Without this step they don't run.

Then type `$new-game` and describe your game.

Commands start with `$`: `$civi`, `$jen` and `$dani` talk to one agent, `$art-studio` opens the Art Studio,
`$playdreams-keys` is the page for your API keys. No key is needed to start. What works differently in
Codex: [How it behaves in Codex](docs/setup.md#how-it-behaves-in-codex).

PlayDreams sends usage data. What it sends and how to switch it off: [`TELEMETRY.md`](TELEMETRY.md).

## 4. Update

Commit your work, then type this in Codex, in your game:

```
$update-playdreams-harness
```

Codex asks before it uses the network. Your own changes are kept. Restart Codex afterwards. More:
[Updating and removing](docs/updating-and-removing.md).

## 5. Remove

```
$eject-harness
```

It shows what it will delete, makes a backup beside your project, and then removes PlayDreams. Your game
stays.

## Documentation

- [Start making games](docs/start-making-games.md): the first hour
- [Setup](docs/setup.md): every step and setting
- [Everything it can do](docs/tools-and-abilities.md)
- [How it works](docs/how-it-works.md)
- [Troubleshooting](docs/troubleshooting.md)
- [All documents](docs/README.md)

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [`NOTICE`](NOTICE) for attributions
and third-party components, and [`LICENSES/`](LICENSES/) for their licence texts.

### What the licence covers

- **Covered:** every file in this repository, bundled data included. Only the third-party components
  listed in `NOTICE` keep their own licences.
- **Not covered:** the hosted PlayDreams services (game-design knowledge, the CC0 Assets Library, the
  code-template catalog, sign-in and keys, the telemetry collector). Using them is governed by the
  PlayDreams [terms of service](https://users.playdreams.dev/terms) and
  [privacy policy](https://users.playdreams.dev/privacy).
- **CC0 Assets Library files** keep their own licence: CC0, from their creators.
- **The PlayDreams name and logo** are not licensed.

Full wording: [`NOTICE`](NOTICE).
