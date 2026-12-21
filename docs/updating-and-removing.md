# Updating and removing the harness

**`/update-playdreams-harness` updates the harness and keeps your edits. `/eject-harness` removes the harness after verifying a backup of your project data. Both preview first.**

## Update

Run it inside your game project:

```
/update-playdreams-harness
```

It runs two commands for you:

1. `node .playdreams/scripts/update-harness.mjs --dry-run` shows what would change and writes nothing.
2. `node .playdreams/scripts/update-harness.mjs --resolve` updates, then merges what it can.

Do not run a plain update and then `--resolve`. `--resolve` already updates, so you would update twice.

### Signed updates

**Choosing the source.** The updater prints the source and how it chose it. An explicit `--source=<path-or-url>` takes precedence over the last recorded source in `.playdreams/harness-version.json`. The fallback is the repository stamped in `.playdreams/update-source.json` at install. A stale recorded clone can fall back to that repository with a warning. Private repositories require GitHub read access.

A local clone supplies its current files. For an HTTPS repository on github.com, the updater selects the newest stable `vX.Y.Z` tag by version number. If there are no release tags, it announces a fallback to `main`. If the commit already matches the installed record, it prints `Already up to date` and stops before verification. `--force` skips this shortcut.

**Signing is off until the publisher pins a key.** While the `keys` list in `.playdreams/update-keys.json` is empty, updates come from the official repository (or the source you choose) without a signature check, and the updater says so in one line. Before running fetched code, preview, apply and engine changes still reject downgrades (a normal update never installs an older release), check SHA-256 hashes when the source carries `.playdreams/release-manifest.json`, and run the installer from a private copy of the checked files.

**Once a key is pinned**, which arrives with an ordinary update from the official repository, every later update also checks the signature on `.playdreams/release-manifest.json` against those keys, and the signed distribution must match the installed stamp. If a check fails, follow the reported next step.

**User-only override.** Only use `--allow-unsigned` if you have independently checked the source and trust it to run arbitrary code. Run the command yourself in a terminal or with the `!` prefix. This skips the signature and distribution checks for one run. With a manifest, file hashes must still match. Without one, the updater warns that file integrity is unchecked. If your installed version is unreadable, it warns that rollback protection is unavailable.

**Downgrading (owner only).** To move a project back to an older harness release, for example after an incident, check out that release in a local clone and run, yourself in a terminal or with the `!` prefix:

```
node .playdreams/scripts/update-harness.mjs --source <path to the older checkout> --allow-unsigned
```

The updater compares the release version (from the manifest, or `templateVersion` without one) with the installed version and prints `[update] WARNING: downgrading from <installed> to <older> (--allow-unsigned)` before it installs. Only this override goes backwards: an update without `--allow-unsigned` refuses any older release with `ROLLBACK`. A hook blocks the agent from passing `--allow-unsigned`, so a downgrade stays your decision.

The override run leaves your publisher keys, distribution stamp and default source in place. The next update checks the release again. Only an update without the override can record a new default source.

### Before applying an update

**Start with a clean Git working tree.** The update can proceed with unrelated untracked files or changes to harness runtime state. Commit or stash your work and back up ignored files first. You can use `--force` to bypass the clean-tree check.

If another update holds the lock, wait for it to finish. Locks older than 30 minutes expire automatically. If you have confirmed that no update is running, you can delete the lock file named in the message and retry.

### What it keeps and what it changes

- **Framework files are refreshed.** Scripts, hooks, skills, personas, engine files.
- **Files you customized are kept in place.** The new version is written beside yours as `<file>.harness-new` (a sidecar).
- **Files it cannot prove are stock are kept too.** Same sidecar.
- **Stale unedited copies are refreshed on their own.**
- **Files from dropped families are removed.**
- **`CLAUDE.md`, `AGENTS.md`, `.mcp.json` and `.playdreams/config.json` are yours.** Seeded once, never refreshed, never sidecar'd.
- **Hook wiring in `.claude/settings.json` is merged, not offered.** It adds missing harness hook entries, updates changed ones and removes ones that no longer ship. It never touches your `env`, `permissions`, `model`, `statusLine` or your own hooks. A file it cannot round-trip (comments, trailing commas) is never written. You get a list of entries to add by hand.
- **Persona edits belong in `.playdreams/var/<agent>/persona.md`.** Updates never overwrite that overlay.

### Sidecars

`--resolve` does a 3-way merge for each sidecar: your version, the version you started from, and the new one. It lands only exact verdicts:

- Nothing changed on your side: the new file is adopted.
- Nothing changed upstream: yours stays.
- A clean merge: merged.
- Conflicting hunks, or no base to compare against: **left for you.** It never guesses.

Two files are never auto-resolved: `.playdreams/scripts/model-router.mjs` (it sets model routing and the reviewer floor) and `.mcp.json` (use `node .playdreams/scripts/mcp-resolve.mjs`). Put servers of your own in `.playdreams/mcp-user.json`, not in the harness-owned MCP files.

The summary names every file it resolved and every file it left. Only the left ones need you. Merge by hand, then delete the sidecar. The next resolve records it.

To look at the plan again without updating: `node .playdreams/scripts/resolve-sidecars.mjs`. It writes nothing. `--apply-safe` lands the exact verdicts.

### Flags

| Flag | What it does |
|---|---|
| `--dry-run` | Preview. Writes nothing. |
| `--resolve` | Update, then resolve sidecars. |
| `--adopt <path>` | Take the new version of one file (repeatable). Add `--dry-run` to preview without replacing the file, removing its sidecar or changing its merge base. |
| `--adopt-formatting-only` | Adopt every sidecar whose only difference is whitespace. Also accepts `--dry-run`. Neither adoption mode runs an update. |
| `--force` | Update on a dirty tree, or when already on this commit. |
| `--source=<path-or-url>` | Update from a local clone or an HTTPS repo on github.com. |
| `--allow-unsigned` | Skip publisher authentication for this run only. |
| `--adopt-all` | **Last resort.** Overwrites ALL your customizations. Prefer `--resolve`. |

### After the update

**Restart Claude Code.** This is not optional. Until you do, the session runs the old hooks against the new files, and the end-of-turn check reports that as a fault.

If the update ran the sign-in migration and says it is pending, run the key setup it points to. See `docs/sign-in-and-keys.md`. A failure there never fails the update.

If your project came from a harness older than v1.98.0 (Godot or Unity), also run `/migrate-claude-md`. Your `CLAUDE.md` is never refreshed, so an old one silently misses later changes.

**Undoing an update.** The updater recommends `git checkout -- .` only in a Git working tree that started clean, when you ran without `--force` and Git already tracked every affected file. Use it from the project root before staging, committing or making other edits. It discards all unstaged changes to tracked files under that directory.

Otherwise, review the diff and restore individual files as needed. Git cannot recover overwritten uncommitted edits or ignored and untracked files, including local harness state. Use your backup for those files. Review any new files separately.

## Remove

```
/eject-harness
```

1. **Review the preview.** `node .playdreams/scripts/eject.mjs` shows the backup destination, lists files likely to be yours and counts the other files it will back up. It also lists what will be deleted. It writes no backup yet.
2. **Stop active writers and commit or stash changes.** A dirty tree or a failed Git check stops removal. For a project outside Git, you can choose `--no-git-check`. The backup still runs.
3. **Confirm removal.** `node .playdreams/scripts/eject.mjs --apply` copies the ledger, models, art registry, custom skills and other files it cannot identify as stock. It verifies each copy by SHA-256 and writes `backup-manifest.json` with paths, hashes and byte sizes before deleting anything.

The default backup goes next to your project in `<project>.playdreams-eject-<UTC timestamp>/`. The timestamp is set when you apply. If your project sits inside a larger Git repository, use `--backup <dir>` for both preview and apply. Choose a new or empty directory outside the project and **outside every Git worktree**. This check also applies with `--no-git-check`.

**Git cannot recover ignored files.** Keep the backup private because it may contain keys. If Windows reports a permissions warning, check who can access the directory. To recover a file, copy it from the same relative path in the backup.

If copying or verification fails, your project files stay in place. If removal stops partway through, **keep the first verified backup**. It contains files that may already be gone. Check the reported paths and the Git diff, fix the cause and preview again. If the earlier deletions are the only pending changes, you can use `--no-git-check` for the retry. Choose a fresh backup directory for the remaining files.

Eject removes `_bmad/`, `.claude/`, `.mcp.json` and finally `.playdreams/`. It removes harness rules from `.gitignore` and keeps your rules alongside ignores for engine caches, build artifacts, Unity MCP tokens, env files and signing credentials. Eject removes `CLAUDE.md`, `AGENTS.md`, `.env.example` and `.env.publisher.example` only when it recognizes them as stock.

Your game source, scenes and assets, `docs/`, `MEMORY.md`, `README.md`, `.env` and `.git` stay in place.

**A seed file you edited is kept** and listed, so you can delete it by hand. Same for one the harness cannot recognise as stock.

Review the diff and commit. The game folder is self-contained, so it compiles and runs without the harness.

## Takeaways

- **Update keeps your edits.** Changed files get a `.harness-new` sidecar, never an overwrite.
- **Restart Claude Code after every update.**
- **Eject keeps the game.** Review the preview and keep the verified backup.
