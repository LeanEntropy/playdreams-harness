# AGENTS.md — Codex entrypoint

A web game workspace (Phaser 4 or three.js) set up with the PlayDreams harness on its **web track**:
near-vanilla, with no gates and no required process. Read **`CLAUDE.md`** at the repo root — it is
short and holds everything: how to scaffold a prototype, the dev-server loop, the on-request checks,
and the secret-safe build runner.

- **`.playdreams/`** — the harness (scripts, templates, references). Do not hand-edit its state
  under `.playdreams/var/`.
- **`prototypes/<id>/`** — the games. Each is self-contained.
- Never read `.env` or key files.
