# Security policy

## Reporting a vulnerability

Please report security issues **privately**, not in a public issue or pull request.

Use GitHub's private vulnerability reporting: on this repository, open the **Security** tab and
choose **Report a vulnerability**. Include what you found, how to reproduce it, and the impact you
expect.

You will get an acknowledgement, and a fix or a decision, as soon as the maintainer can. Please give
us a reasonable chance to release a fix before you disclose the issue publicly.

## Scope

In scope: the harness code in this repository (scripts, hooks, the local MCP server, installers)
and the hosted PlayDreams services it talks to (sign-in, game-design knowledge, CC0 Assets Library,
template catalog, telemetry collector).

Out of scope: games built with the harness, and third-party tools it can use (engines, Claude
Code, image-generation providers). Report those to their own maintainers.

## Data deletion requests

To have a project's telemetry deleted, use the same private channel and include the `projectId`
from `.playdreams/var/state/scope-state.json` (see [`TELEMETRY.md`](TELEMETRY.md)).
