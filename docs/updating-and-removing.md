# Updating and removing the harness

`/update-playdreams-harness` updates the harness and keeps your edits. `/eject-harness` removes the harness after it verifies a backup of your project data. Both show a preview first.

## Update

Run this in your game project:

```
/update-playdreams-harness
```

It runs two steps for you:

1. `node .playdreams/scripts/update-harness.mjs --dry-run` previews the changes and writes nothing.
2. `node .playdreams/scripts/update-harness.mjs --resolve` updates, then merges what it can. `--resolve` already includes the update, so do not run a plain update before it.

**Before you start:** commit or stash your work and back up ignored files. The update expects a clean git tree; `--force` bypasses that check. If another update holds the lock, wait for it to finish. Locks expire after 30 minutes.

**After it finishes: restart Claude Code.** Until you do, the session runs the old hooks against the new files. If the update says a sign-in migration is pending, follow [Sign-in and keys](sign-in-and-keys.md). If your project predates v1.98.0, also run `/migrate-claude-md`.

### What it keeps and what it changes

- **Framework files are refreshed:** scripts, hooks, skills, personas, engine files. Unedited stale copies are refreshed, and files from dropped families are removed.
- **Files you customized stay in place.** The new version is written beside yours as `<file>.harness-new` (a sidecar). The same goes for any file the updater cannot prove is stock.
- **`CLAUDE.md`, `AGENTS.md`, `.mcp.json` and `.playdreams/config.json` are yours.** They are created once and never refreshed.
- **Hook wiring in `.claude/settings.json` is merged.** Harness hook entries are added, updated or removed. Your `env`, `permissions`, `model`, `statusLine` and your own hooks are never touched. A file the updater cannot round-trip (comments, trailing commas) is left alone, and you get a list of entries to add by hand.
- **Persona edits go in `.playdreams/var/<agent>/persona.md`.** Updates never overwrite them.

### Sidecars

`--resolve` does a 3-way merge for each sidecar (yours, the version you started from, the new one) and applies only certain results:

- You changed nothing: the new file is adopted.
- Upstream changed nothing: yours stays.
- The merge is clean: the merged file is written.
- Conflicts, or no base to compare against: the sidecar is **left for you**.

`.playdreams/scripts/model-router.mjs` and `.mcp.json` are never auto-resolved (for `.mcp.json`, use `node .playdreams/scripts/mcp-resolve.mjs`). Put your own MCP servers in `.playdreams/mcp-user.json` instead.

For a sidecar left for you, merge by hand and delete the sidecar. To see the plan again without updating, run `node .playdreams/scripts/resolve-sidecars.mjs` (it writes nothing; `--apply-safe` applies the certain results).

### Flags

| Flag | What it does |
|---|---|
| `--dry-run` | Preview only. Writes nothing |
| `--resolve` | Update, then resolve sidecars |
| `--adopt <path>` | Take the new version of one file (repeatable; add `--dry-run` to preview) |
| `--adopt-formatting-only` | Adopt every sidecar that differs only in whitespace |
| `--force` | Update on a dirty tree, or when you are already on this commit |
| `--source=<path-or-url>` | Update from a local clone or an HTTPS GitHub repo |
| `--allow-unsigned` | Skip publisher authentication for this run (see below) |
| `--adopt-all` | **Last resort:** overwrites all your customizations. Prefer `--resolve` |

### Where updates come from

- **Source:** `--source` if you pass it, otherwise the last recorded source, otherwise the repository stamped at install. From a GitHub HTTPS repo the updater takes the newest stable `vX.Y.Z` tag, or `main` if there are no tags. If you already have that version, it prints `Already up to date` and stops.
- **Integrity:** an update never installs an older release. When the source has `.playdreams/release-manifest.json`, the updater checks every file's SHA-256 hash. Signature checks start once the publisher pins a key, which arrives with an ordinary update. Until then the updater says signing is off.
- **`--allow-unsigned` (you only):** use it only for a source you have checked and trust to run code, and run it yourself (in a terminal or with the `!` prefix). A hook stops agents from passing it. It skips the signature checks for one run. File hashes are still checked when a manifest exists.
- **Downgrade (you only):** check out the older release in a local clone, then run `node .playdreams/scripts/update-harness.mjs --source <older checkout> --allow-unsigned`. It warns before it installs. Without the flag, an older release is refused with `ROLLBACK`.

### Undoing an update

The updater suggests `git checkout -- .` only when the tree started clean, you did not use `--force`, and git tracked every affected file. Run it from the project root before you make other edits. Otherwise, review the diff and restore files one by one. Git cannot restore ignored or untracked files, so use your backup for those.

## Remove

```
/eject-harness
```

1. **Preview:** `node .playdreams/scripts/eject.mjs` shows the backup location, the files that look like yours, and what will be deleted. It writes nothing yet.
2. **Clean up:** stop anything that is writing to the project, then commit or stash. A dirty tree stops removal. For a project outside git, pass `--no-git-check`.
3. **Apply:** `node .playdreams/scripts/eject.mjs --apply` copies the ledger, models, art registry, custom skills and every file it cannot identify as stock. It verifies each copy by SHA-256 and writes `backup-manifest.json` before it deletes anything.

The backup goes next to the project, in `<project>.playdreams-eject-<UTC timestamp>/`. If the project sits inside a larger git repository, pass `--backup <dir>` to both the preview and the apply. The directory must be new or empty, and outside every git worktree. **Keep the backup private:** it may contain keys. If removal stops partway, keep the first verified backup, fix the cause, and preview again with a fresh backup directory.

**Removed:** `_bmad/`, `.claude/`, `.mcp.json`, `.playdreams/`, the harness rules in `.gitignore`, and `CLAUDE.md`, `AGENTS.md`, `.env.example` and `.env.publisher.example` when they are unedited stock.

**Kept:** your game source, scenes and assets, `docs/`, `MEMORY.md`, `README.md`, `.env`, `.git`, your own `.gitignore` rules, and any seed file you edited (eject lists it so you can delete it yourself). The game folder is self-contained, so it compiles and runs without the harness. Review the diff and commit.
