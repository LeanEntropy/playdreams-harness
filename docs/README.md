# Docs

New here? Read [Start making games](start-making-games.md) first. The root [`README.md`](../README.md) is the short tour. [Setup](setup.md) and [`GETTING-STARTED.md`](../GETTING-STARTED.md) cover install and every setting.

## Start

- **[Start making games](start-making-games.md).** Install, sign in, `/new-game`, and what to expect.
- **[Setup](setup.md).** Prerequisites, new project, existing game, updating, `.env` keys, the `playdreams` MCP server and the first-10-minutes checks.
- **[Sign-in and keys](sign-in-and-keys.md).** The free PlayDreams key and every other key.
- **[Engine setup](engine-setup.md).** Godot, Unity or web, and what each needs.
- **[Troubleshooting and FAQ](troubleshooting.md).** Most problems are the key, the engine path, a stale MCP connection or a missing restart.

## How it works

- **[Harness architecture](harness-architecture.svg)** (diagram). The three ways to start, the lanes, the gates, the agents, the MCP layer and the engine setups on one page.
- **[How it works](how-it-works.md).** The orchestrator, lanes, gates, feature contracts, the three ways to start and the engines.
- **[Agent architecture](agent-architecture.md)** ([HTML](agent-architecture.html)). Who owns what, the one build path, what needs your approval, and how the agents learn.
- **[How memory works](memory.md).** Session handoff, game facts, agent learning and harness insights.
- **[What the harness can do](tools-and-abilities.md).** Tools, skills and abilities.
- **[What is included](whats-included.md).** The full inventory: skills, scripts, MCP servers, art, store and verification.
- **[Game-design knowledge](game-design-knowledge.md).** What the genre, design-guide and camera library holds, with counts, and who uses it.
- **[Glossary](glossary.md).** Short definitions.

## Art, store and money

- **[Art Studio and the art CLI](art-studio.md).** Includes the 3D model viewer and image analysis.
- **[3D Character Studio](art-studio-characters.md).** Rigged characters, publishing and the Godot and Unity runtime.
- **[Dedicated Jen session](jen-studio-session.md).** Jen in her own terminal, live studio chat.
- **[Figma round trip](figma-round-trip.md).**
- **[Costs and budget](costs-and-budget.md).** What costs real money and how the caps work.
- **[Publishing](publishing.md).** Web and mobile stores.
- **[Market data](market-data.md).** CivCharts and similar services.
- **[Recommended add-ons](recommended-mcps.md).** Optional MCP servers and services: what each adds, who uses it, and the exact setup.

## Maintenance

- **[Updating and removing the harness](updating-and-removing.md).**

Root docs: [`TELEMETRY.md`](../TELEMETRY.md) (what is sent, how to turn it off), [`CONTRIBUTING.md`](../CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](../CODE_OF_CONDUCT.md), [`SECURITY.md`](../SECURITY.md), [`CHANGELOG.md`](../CHANGELOG.md), [`WHATS-NEW.md`](../WHATS-NEW.md). Licence scope (the hosted PlayDreams services are not covered): [what the licence covers](../README.md#what-the-licence-covers).

The operating manual the agents follow is `.playdreams/harness-doctrine.md`. Its deep-dives load on demand from `.playdreams/agent-extensions/`.

In a game project, `docs/` also holds the game's own design docs (brief, GDD, features, plans). Agents write those at runtime; none ship with the harness.
