---
name: economy-sheets-sync
description: Round-trip the economy model through Google Sheets — push the CSV bundle to Drive (one native Sheet per table in a versioned folder), let the designer edit there, pull each Sheet's CSV export back through the keyed importer (--dry-run preview, --apply to land). MAIN SESSION ONLY — uses the Google Drive tools of the user's Codex, which subagents and scripts never have. Run on "push the economy to sheets", "pull the sheet edits", or when the designer wants a collaborative spreadsheet.
globs: [".playdreams/var/state/economy-model.json", ".playdreams/var/state/economy-sheets.json", "docs/economy/csv/**"]
mainSessionOnly: true
---

# Economy ↔ Google Sheets Sync (orchestrator, MAIN session)

The CSV bundle (`docs/economy/csv/`) is the interchange format; Google Sheets is the rich
collaborative edit surface on top of it. **You (the main session) make the Drive MCP calls** —
`economy-sheets.mjs` prepares everything up to that boundary and reconciles everything after it.
The JSON stays canonical; nothing lands in it except through `economy-review.mjs --apply`
(Civi single-writes `economy-model.json` — never hand-edit it from a pull).

**First check:** look for Google Drive tools in this session (create a file, download a file's content).
The harness does not add them: the user connects Drive in Codex. If there are none, say so and stop;
the CSV files in `docs/economy/csv/` can be edited by hand meanwhile. The argument names below are
Google's; use the ones your tool lists.

**Hard boundary:** these tools exist only in the main interactive session. Never dispatch this flow to a subagent; never try to script it.

## Push (bundle → Drive)

1. **Fresh bundle:** `node .playdreams/scripts/economy-review.mjs --export` — apply or discard any
   pending CSV edits first (`plan-push` refuses a stale bundle).
2. **Plan:** `node .playdreams/scripts/economy-sheets.mjs plan-push --json` → `folderName`,
   `parentId` (null = Drive root; set `ECONOMY_SHEETS_PARENT_ID` in `.env` to root pushes under a
   folder), `tables` (the 7 inputs) and `extras` (results-*, read-only context), each with a
   `csvPath`.
3. **Create the folder:** the Drive tool that creates a file, with
   `{ "title": <folderName>, "contentMimeType": "application/vnd.google-apps.folder" }`
   (+ `"parentId": <parentId>` only when non-null). Keep the returned file id — `FOLDER_ID`.
4. **Create one Sheet per table** (tables, then extras): Read the `csvPath`, then
   the Drive tool that creates a file, with
   `{ "title": <title>, "parentId": FOLDER_ID, "textContent": <the CSV text>, "contentMimeType": "text/csv" }`.
   Do **NOT** set `disableConversionToGoogleType` — the default conversion is exactly what turns
   each CSV into a native, editable Google Sheet. Keep every returned file id.
5. **Stamp the manifest:**
   ```bash
   node .playdreams/scripts/economy-sheets.mjs record-push --folder-id <FOLDER_ID> \
     --folder-name "<folderName>" \
     --file currencies=<id> --file faucets=<id> --file drains=<id> --file progression=<id> \
     --file segments=<id> --file monetization=<id> --file assumptions=<id> \
     --extra results-verdict=<id> --extra results-sensitivity=<id> \
     --extra results-timeline=<id> --extra results-spend-pressure=<id>
   ```
   (every input table is required; extras only for the results sheets actually created).
6. Tell the user the folder name and where it lives; they edit the input Sheets (formulas are fine
   as scratch — computed values are what comes back).

## Pull (Drive → bundle → model)

1. **What's tracked:** `node .playdreams/scripts/economy-sheets.mjs status --json` — file ids per
   table, plus drift (`local-changed` means a local export happened after the push: that Sheet is
   stale; usually re-push instead of pulling it).
2. **Per edited table:** the Drive tool that downloads a file's content, with
   `{ "fileId": <id>, "exportMimeType": "text/csv" }` → returns a base64 string. Write that string
   to a scratch file, then:
   ```bash
   node .playdreams/scripts/economy-sheets.mjs pull-write --table <name> --in <scratch-file>
   ```
   (header sanity + Windows-lock-safe write into `docs/economy/csv/<name>.csv`; only input tables
   pull — results-* are push-only).
3. **Preview:** `node .playdreams/scripts/economy-review.mjs` — field-level delta + the verdict the
   proposed model would get. **Dry-run is the default; nothing is written.** Show the delta to the
   user.
4. **Land it:** on approval, `node .playdreams/scripts/economy-review.mjs --apply --export` — validates,
   simulates, regenerates the bundle. The pushed folder is now superseded; re-push (a NEW folder)
   for the next round.

## Contract & gotchas

- **Create-only:** the Drive tools may have no update/delete — every push creates a NEW versioned folder;
  the manifest points at the latest; trash superseded folders manually in Drive.
- **Locale:** a Sheet in a comma-decimal locale exports `0,35` — the importer hard-errors naming
  the exact cell and fix. In Sheets: File → Settings → Locale → e.g. United States; re-download.
  Date-auto-formatted cells error the same way.
- **Keyed import:** duplicate ids hard-error; row order/insertion never matters; a `schemaVersion`
  mismatch says "regenerate the bundle" (harness updated since the push — re-push).
- ADVISORY end to end — an offer, never a gate; never interrupt a mid-feature build for a sync.
