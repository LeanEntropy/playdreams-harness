---
description: Preview removal of the PlayDreams harness, then verify a backup of project data before deletion.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name eject-harness`

Eject removes the harness and keeps the game. Git cannot recover ignored files.

1. Run `node .playdreams/scripts/eject.mjs` and show the preview verbatim. Point out the backup
   path, inventory, removal list and edited seed files kept in place. Eject copies the ledger,
   models, art registry, custom skills and other unrecognized files to a private sibling directory
   and verifies each copy before deleting anything. The user can choose another empty directory
   outside the project with `--backup <dir>`.
2. Ask the user to stop active writers and commit or stash pending changes. A failed Git check
   stops removal. Use `--no-git-check` only if the user explicitly chooses it, for example outside
   a Git repository. The backup is mandatory.
3. On explicit user "yes", run `node .playdreams/scripts/eject.mjs --apply` with the user's chosen
   options. Report the actual backup path and what was removed. The default timestamp is set at
   apply time. Remind the user to keep the backup private and review the diff before committing.

Never run `--apply` without showing the dry-run and getting confirmation.

$ARGUMENTS
