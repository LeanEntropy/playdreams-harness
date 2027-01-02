# Updating and removing the harness

`$update-playdreams-harness` updates the harness and keeps your edits. `$eject-harness` removes it after it verifies a backup of your project data.

## Update

Run this in your game project:

```
$update-playdreams-harness
```

Codex tries the update on a copy of your project, settles what is no real conflict, checks every module, and then writes everything at once.

- **Commit your work first.** With files that are not committed the update stops, names them and changes nothing.
- **Real conflicts are your decision.** When you and the new version changed the same place, Codex asks: keep yours, take the new one, or a combined version. All questions come together. Your answer counts for every file the question names. **"Take the new one" removes your changes in all of them,** also a change about something else.
- **It is all or nothing.** If a file can't be written, or the update is cut off, the old version comes back, at the latest when Codex starts the next time.
- **To see it first,** ask for a preview (`--dry-run`). It writes nothing and names open questions, modules that would stop loading, and new `.env` keys.

If another update holds the lock, wait for it to finish. Locks expire after 30 minutes.

**After it finishes: restart Codex.** Until you do, the session runs the old hooks against the new files. If the update says a sign-in migration is pending, follow [Sign-in and keys](sign-in-and-keys.md).

### What it keeps and what it changes

- **Framework files are refreshed:** scripts, hooks, skills, personas, engine files. Unedited stale copies are refreshed, and files from dropped families are removed.
- **Files you customized keep your changes.** Changes of the new version are joined with them. Where that is not possible, you are asked.
- **Edited vendored files are backed up, then replaced:** the bundled MCP servers, `_bmad/`, the shared template helpers and other files that must match the release. Your version goes to `.playdreams/var/update-backup/<version>/<path>`, and the update names each one. If the copy fails, your file stays. Git ignores that folder; delete it when you no longer need it.
- **`.playdreams/config.json` is yours.** It is created once and never refreshed. In `AGENTS.md` only the lines between PLAYDREAMS BEGIN and END are ours.
- **In `.codex/config.toml` only our own entries change:** `playdreams`, `unity` if the harness wrote it, and `[shell_environment_policy.set]`, which lets git work in Codex's sandbox. If you set a shell environment there yourself, yours stays.
- **Commands that cannot work in your project are removed:** `$install-to-existing-game` and `$test-existing-game` (they run from a harness clone) and, without Godot, `$upgrade-engine`. A copy you edited stays. To get them all back, set `"commands": { "showAll": true }` in `.playdreams/config.json`, commit, then run `node .playdreams/scripts/update-harness.mjs --force`.
- **`.codex/hooks.json` is merged.** Your own hooks are never touched. When an entry changed, Codex asks you to accept it once more. A file with comments or trailing commas is left alone, and the update lists the entries to add by hand.
- **Persona edits go in `.playdreams/var/<agent>/persona.md`.** Updates never overwrite them.

### What is settled without a question

- Only one side changed the file, or both changes join cleanly.
- Your file already contains the new version's changes.
- New blank keys in `.env` example files.
- The new version brings a script with the name of one of your own that nothing in your project names: yours becomes `<name>.project.mjs`.
- Old harness test files that you never changed are removed. One that you changed and that no longer fits is kept as `<name>.test.mjs.old`.

If there are `<file>.harness-new` files, the next update settles them or asks. `node .playdreams/scripts/resolve-sidecars.mjs` shows what they are and writes nothing.

**If you edited the model table in `model-router.mjs`,** the update moves your choices to the `routing` section of `.playdreams/config.json`. A value already in `routing` wins. Your old file is copied to `.playdreams/var/update-backup/`. If the file has other edits, it stays as it is and you get a sidecar.

**If you added your own rules to `_dev-story-harness-wrapper.md`,** `$execute-plan` no longer pastes that file. Move them to `.playdreams/workers/pd-implementer.md` or `pd-reviewer.md` and run `node .playdreams/scripts/projection-build.mjs`. To keep the old way for now, set `"implementerBrief": { "paste": true }` in `.playdreams/config.json`.

### Flags

| Flag | What it does |
|---|---|
| `--dry-run` | Preview only. Writes nothing |
| `--resolve` | The update described above |
| `--answers 1=mine,2=new` | The answers to its questions (`mine`, `new` or `draft`) |
| `--dry-run --answers 1=draft` | Try the answers on the copy, with the tests of the asked files. Writes nothing |
| `--adopt <path>` | Take the new version of one file (repeatable; add `--dry-run` to preview) |
| `--adopt-formatting-only` | Adopt every sidecar that differs only in whitespace |
| `--force` | Without `--resolve` only: update on a dirty tree, or when you are already on this commit |
| `--source=<path-or-url>` | Update from a local clone or an HTTPS GitHub repo |
| `--allow-unsigned` | Skip publisher authentication for this run (see below) |
| `--adopt-all` | **Last resort,** without `--resolve` only: overwrites all your customizations |

### Signed updates and where they come from

- **Source:** `--source` if you pass it, otherwise the last recorded source, otherwise the repository stamped at install. From a GitHub HTTPS repo the updater takes the newest tag that starts with `codex-v`. Other tags belong to PlayDreams for another program and are never used. If you already have that version, it prints `Already up to date`, lists the sidecars that still wait for you, and stops.
- **Integrity:** an update never installs an older release. When the source has `.playdreams/release-manifest.json`, the updater checks every file's SHA-256 hash. Signature checks start once the publisher pins a key, which arrives with an ordinary update. Until then the updater says signing is off.
- **`--allow-unsigned` (you only):** use it only for a source you have checked and trust to run code, and run it yourself (in your own terminal). A hook stops agents from passing it. It skips the signature checks for one run. File hashes are still checked when a manifest exists.
- **Downgrade (you only):** check out the older release in a local clone, then run `node .playdreams/scripts/update-harness.mjs --source <older checkout> --allow-unsigned`. It warns before it installs. Without the flag, an older release is refused with `ROLLBACK`.

### Undoing an update

Tell Codex: "undo the harness update". It puts every file of the last update back, also the ones Git ignores. A file that changed since then stays as it is and is named. Blank keys that were added to `.env` stay. The saved old files are in `.playdreams/var/update-undo/`, which Git ignores.

After a Git rollback, run the update again when you are ready: the updater goes by the version of the files you have now, not by the last update it recorded.

## Remove

```
$eject-harness
```

1. **Preview:** `node .playdreams/scripts/eject.mjs` shows the backup location, the files that look like yours, and what will be deleted. It writes nothing yet.
2. **Clean up:** stop anything that is writing to the project, then commit or stash. A dirty tree stops removal. For a project outside git, pass `--no-git-check`.
3. **Apply:** `node .playdreams/scripts/eject.mjs --apply` copies the ledger, models, art registry, custom skills and every file it cannot identify as stock. It verifies each copy by SHA-256 and writes `backup-manifest.json` before it deletes anything.

The backup goes next to the project, in `<project>.playdreams-eject-<UTC timestamp>/`. If the project sits inside a larger git repository, pass `--backup <dir>` to both the preview and the apply. The directory must be new or empty, and outside every git worktree. **Keep the backup private:** it may contain keys. If removal stops partway, keep the first verified backup, fix the cause, and preview again with a fresh backup directory.

**Removed:** `_bmad/`, `.playdreams/`, the harness rules in `.gitignore`, and `.env.example` and `.env.publisher.example` when they are unedited stock. Our part goes out of the files that Codex reads: the lines between PLAYDREAMS BEGIN and END in `AGENTS.md`, our hooks in `.codex/hooks.json` and the skills we made in `.agents/skills/`; a file that holds nothing else goes. Our `playdreams` server entry, and the `unity` one if the harness wrote it, are taken out of `.codex/config.toml`; your own settings in that file stay.

Your own studio extensions in `.playdreams/studio-extensions/` go too, because they sit in `.playdreams/`. The backup has a copy.

**Kept:** your game source, scenes and assets, `docs/`, `MEMORY.md`, `README.md`, `.env`, `.git`, `.claude/`, `.mcp.json`, `CLAUDE.md`, your own skills and Codex hooks, your own `.gitignore` rules, and any seed file you edited (eject lists it so you can delete it yourself). The game folder is self-contained, so it compiles and runs without the harness. Review the diff and commit.
