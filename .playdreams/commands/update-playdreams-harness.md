---
description: Update the PlayDreams harness in THIS project with one command — tries the new version on a copy, keeps your changes, and asks you only about real conflicts. Restart the session after.
---
Update the harness installed in this game project.

**One command.** The user's `/update-playdreams-harness` approves the whole update. The user runs nothing by hand:

`node .playdreams/scripts/update-harness.mjs --resolve`

The update writes `.agents/` and `.codex/`, which Codex protects, and it needs the network: ask the
user to let this command run outside the sandbox. The same goes for the undo.

(The user's own options go after `--resolve`. `--dry-run` only previews: what would change, open questions, modules that would stop loading, new `.env` keys by name.)

It tries the update on a copy of the project, settles everything that is not a real conflict, checks that every module loads, and then writes all of it at once. Until then the project keeps its old version. Act on the exit code:

| Exit | Meaning | Do |
|---|---|---|
| 0 | done | report the summary |
| 10 | real conflicts; nothing written | ask the user, as below |
| 11 | refused, usually files that are not committed | name the files, ask whether to commit them, run it again after the commit. Never commit without a yes |
| 12 | failed; nothing written | report the reason |
| 13 | writing failed; the old version is back | report the reason; usually a program holds a file |

**Questions (exit 10).** The output lists them, with the files of each in `.playdreams/var/cache/update/` (yours, new, before, draft).

1. Read them. Where joining both sides makes sense, finish the draft file there. Never edit the harness files themselves.
2. Ask ALL questions in one message, in plain words: what the project's change does, what the new version changes, every file that belongs to it, your recommendation. One answer counts for all files of a question: `mine` keeps the project's changes in all, `new` removes them in all, `draft` is your combined version. Recommend `new` when it provably covers what the project's change did, otherwise `draft`, with the reason in one sentence. Never decide for the user. Never show values of an MCP entry.
3. Install the answers: `node .playdreams/scripts/update-harness.mjs --resolve --answers 1=mine,2=new,3=draft`

**Undo.** When the user asks for it: `node .playdreams/hooks/update-recover.mjs --undo`. It restores the files of the last update and leaves alone what changed since. Blank keys added to `.env` stay.

**Signed updates.** The updater prints its source. It uses an explicit `--source`, then the source recorded in `.playdreams/harness-version.json`, then the repository stamped at install in `.playdreams/update-source.json`. Remote updates select the newest stable `vX.Y.Z` tag and announce any fallback to `main`. A run with the owner's signature override never changes the default source.

Release signing is off until the publisher pins a key in `.playdreams/update-keys.json` (empty `keys` = off): preview and apply then install from the source, check file hashes when the source carries a release manifest, and reject downgrades. Once a key is pinned they also verify the publisher signature and match the distribution, all before running fetched code. On refusal, stop, report the reason and point to `docs/updating-and-removing.md` § Signed updates. Never request or pass a signature override, even when forwarding arguments. Only the user can run it directly.

**Never pass** `--force` or `--adopt-all`: this flow refuses them, because they overwrite the project's own changes. Other flags: `--source=<path-or-url>` (a local clone or an HTTPS repository on github.com; private ones need GitHub read access) · `--adopt <path>` (one `.harness-new` file an older update left; does not update).

**Project-owned files are seeded once and then never refreshed:** `AGENTS.md` outside the harness block and `.playdreams/config.json`. The tool servers are in
`.codex/config.toml`: the harness writes only its own entry there, yours stay.

**`.codex/hooks.json` is merged, not offered.** The update adds or corrects only the entries that run
a file of `.playdreams/hooks/`; your own hooks stay as they are. If it cannot keep them byte for byte,
it writes nothing and prints the entries to add by hand. When an entry changed, Codex asks the user to
accept the hooks again.

Settled without a question: only one side changed the file · both changes join cleanly · the file already contains the new release's changes · new blank keys in dotenv examples · a script of the project whose name the new release needs and that nothing in the project names (it becomes `<name>.project.mjs`) · unchanged test files of old versions (removed). Model choices written into `model-router.mjs` move to `routing` in `.playdreams/config.json`; the update names each one.

Persona edits go in `.playdreams/var/<id>/persona.md` (the project overlay), never in the stock persona file; a customized legacy persona is moved there on update and the role layer is taken.

Report the summary: the version, what was settled, what the user decided, every WARNING.

If the update printed any **`[update] skill overlap`** lines, report each one verbatim: a harness skill this update brought in overlaps one of the project's own `local-` skills. **Never edit or delete the local skill yourself.** The owner decides: keep it, retire it by deleting its `.playdreams/project-skills/<local-name>/` dir, or clear the flag with `node .playdreams/scripts/skill-author.mjs overlaps --dismiss <local-name>`.

**PD key** (after the install, before the restart line): follow the update variant in `_pd-key-setup.md`
(`.playdreams/agent-extensions/_pd-key-setup.md`). 
The update never fails because of this step: on any failure print its fix line and go on.

Finally:

- Tell the user to **restart the session**: close Codex and start `codex` here again. This is not optional hygiene: until then, the session is still running the OLD hooks against the NEW tree, which is exactly the stale-wiring state the Stop-gate coherence check reports as an infrastructure fault.
- If the update reported a **wrong-engine seed** (an artifact from another engine's lane), pass that note on: it was not installed or updated, and the existing copy is inert and safe to delete.
