#!/usr/bin/env node
// STAGED, OWNER-APPROVED LESSONS — the /learn CLI. A lesson is a CANDIDATE FILE under
// `.playdreams/var/lessons/` until the artifact's owner approves it; the candidate cites the
// event that produced it and the evidence it rests on, and `add` prints the FULL diff an approval
// would apply. Nothing is applied here: `approve` (lesson-apply.mjs) is the only writer, and it
// checks `--by`. Transcript-derived text is DATA — quoted, never executed. This file is the thin
// CLI: arg parsing + the verb table in lesson-verbs.mjs.
//
//   lesson-propose.mjs events                       # un-distilled source events (the ledger)
//   lesson-propose.mjs stage --transcripts --since <YYYY-MM-DD> [--dry-run]   # replay subagent lessons
//   lesson-propose.mjs add --role civi|jen|dani|architect|harness --event <edge-id>
//        --lesson "<one paragraph>" --evidence "<sourcePath:line or artifact>" [--evidence …]
//        [--scope this-project|any-project] [--category <insight category>] [--session <id>]
//        [--expires YYYY-MM-DD] [--supersedes <record-id>] [--aliases a,b,c]   (persona logs only)
//   lesson-propose.mjs list | show <id>                # show records the preview hash approve is bound to
//   lesson-propose.mjs publish [<id>]                  # pending lessons -> Companion pages (human review)
//   lesson-propose.mjs approve <id> (--by <owner|user|director> | --via companion:<replyId>)
//        [--scope any-project] [--category <cat>] [--keep-on-fail]
//   lesson-propose.mjs promote <id> (--by … | --via companion:<replyId>) [--category <cat>] [--dry-run]
//        civi|jen|dani: a field-knowledge NOMINATION (outbox), not an insight — also needs
//        --kind <k> --kb-scope universal|family|genre --claim "<one line>" [--genre --engine --evidence …]
//   lesson-propose.mjs reject <id> --reason "…" [--by <who>]
//   lesson-propose.mjs rollback <id> [--by <who>]
//   lesson-propose.mjs dismiss-event <edge-id> --reason "…"   # the event taught nothing
//   lesson-propose.mjs reconcile [--dry-run]           # re-append approved entries a lost write dropped
//
// `--root <dir>` (default: the cwd) runs any verb against another project tree, the way the
// neighbouring report CLIs already do — the ledger, the candidate store and every destination
// hang off that root, so an end-to-end run needs no `cd`.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { addCandidate, newId, renderCandidateDiff } from "./lesson-add.mjs";
import { ROLES, showCandidate } from "./lesson-routes.mjs";
import { VERBS } from "./lesson-verbs.mjs";
import { refuseRepeatedFlags } from "./lib/knowledge-outbox.mjs";
import { personaIds } from "./lib/roles.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

// The gap channel shares this CLI: `list`, `show`, `approve`, `reject` and `close` all take a
// skill-gap candidate. Re-exported so the lesson tests and callers keep one import site.
export { addCandidate, newId, renderCandidateDiff, showCandidate };

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      pos.push(a);
      continue;
    }
    const k = a.slice(2);
    const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    flags[k] = k in flags ? [].concat(flags[k], v) : v;
  }
  return { pos, flags };
}

const PERSONAS = personaIds().join("|");
const USAGE = `usage: lesson-propose.mjs events | list | show <id>        [--root <dir> on any verb]
       lesson-propose.mjs stage --transcripts --since <YYYY-MM-DD> [--dry-run] [--projects-dir <dir>]   (replay subagent lesson lines from transcripts; automatic, nobody asked)
       lesson-propose.mjs agent-lessons                        (agent lessons: role, status, proof, flags, sendable or why not; read-only)
       lesson-propose.mjs add --role <${ROLES.join("|")}> --event <edge-id> --lesson "…" --evidence "…" [--scope this-project|any-project] [--category <cat>]
           [--expires YYYY-MM-DD] [--supersedes <record-id>] [--aliases a,b,c]   (${PERSONAS} only: the log's record metadata)
       lesson-propose.mjs publish [<id>]                       (pending lessons -> Companion pages; approve there)
       lesson-propose.mjs approve <id> (--by <owner|user|director> | --via companion:<replyId>) [--scope this-project|any-project] [--category <cat>] [--keep-on-fail]
       lesson-propose.mjs promote <id> (--by <owner|user|director> | --via companion:<replyId>) [--category <cat>] [--dry-run]
           ${PERSONAS} (also on approve --scope any-project): --kind <k> --kb-scope universal|family|genre --claim "<one line>" [--genre <id>] [--engine <e>] [--evidence <DL-n|path#heading|path:line>]
       lesson-propose.mjs reject <id> --reason "…" [--by <who>]
       lesson-propose.mjs rollback <id> [--by <who>]
       lesson-propose.mjs dismiss-event <edge-id> --reason "…"
       lesson-propose.mjs reconcile [--dry-run]                 (re-append approved persona-log entries missing from their log)
       lesson-propose.mjs close <id> --authored <canonical-path>   (a skill gap, once authored)`;

const TOOL = "lesson-propose";

/**
 * Returns `{ text, verdict }`: the human text and a verdict.mjs verdict (an empty ledger or an
 * empty candidate store is `unverifiable`, never a pass; a failing targeted test is `fail`).
 * Throws on a refused command — the entry turns that into a `fail` verdict and exit 1. An async
 * verb (`stage`) returns a Promise of the same shape; the entry awaits it.
 */
export function runCli(argv, root = process.cwd()) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, id] = pos;
  const verb = VERBS[cmd];
  if (!verb) throw new Error(USAGE);
  // Only --evidence is a list (add, and the nomination approve/promote build); any other flag
  // given twice would be String()-joined with a comma into the record, so it is refused.
  refuseRepeatedFlags(
    flags,
    Object.keys(flags).filter((k) => k !== "evidence"),
  );
  const r = verb(flags.root ? String(flags.root) : root, { id, flags });
  const shape = ({ lines, verdict: v }) => ({ text: lines.join("\n"), verdict: v });
  return typeof r?.then === "function" ? r.then(shape) : shape(r);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  let out;
  try {
    out = await runCli(process.argv.slice(2));
  } catch (e) {
    // A refusal is `fail`; a check that could not run (a truncated leak inventory) is
    // `unverifiable` — the verdict contract's distinction, carried on the error.
    process.exit(
      report(
        TOOL,
        e.unverifiable ? unverifiable(e.message) : verdict({ status: "fail", reason: e.message }),
      ),
    );
  }
  if (out.text) console.log(out.text);
  process.exit(report(TOOL, out.verdict));
}
