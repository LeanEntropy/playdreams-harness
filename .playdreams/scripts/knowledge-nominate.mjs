#!/usr/bin/env node
// FIELD-KNOWLEDGE NOMINATION — the project side of the agents KB. A project only NOMINATES: this CLI
// appends one envelope per lesson to the gitignored outbox, and hands the unexported ones to the
// harness owner as an offline file. It never writes the store (.playdreams/knowledge/ ships by
// release only) and never sets `approved` — the owner decides in the harness repo.
//
//   knowledge-nominate.mjs add --agent civi|jen|dani --kind <kind> --scope universal|family|genre
//        [--genre <taxonomy id>] [--engine any|godot|unity|web] --claim "<one line, project-agnostic>"
//        --evidence <DL-n | path#heading | path:line> [--evidence …] [--outcome accepted|shipped|measured]
//        [--stages a,b] [--tags a,b] [--supersedes <record id>] [--source manual|harvest]
//   knowledge-nominate.mjs list
//   knowledge-nominate.mjs export --out <file>      # unexported envelopes, one per line; marks them exported
//
// `--root <dir>` on any verb. Envelope + refusals: lib/field-knowledge-nomination.mjs. Evidence is
// resolved to typed facts (lesson-evidence.mjs resolveKnowledgeEvidence). The export file is JSONL,
// one envelope per line, no header — exactly the outbox lines, re-validated before they leave.
import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { exportedFingerprints, KNOWLEDGE_OUTBOX } from "./field-knowledge.mjs";
import {
  exportNominations,
  inputFromFlags,
  nominate,
  readOutbox,
} from "./lib/knowledge-outbox.mjs";
import { knowledgePersonaIds } from "./lib/roles-derive.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export { exportNominations, inputFromFlags, nominate, readOutbox };

const TOOL = "knowledge-nominate";
const UNIT = "nomination(s)";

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

const USAGE = `usage: knowledge-nominate.mjs add --agent ${knowledgePersonaIds().join("|")} --kind <kind> --scope universal|family|genre [--genre <id>] [--engine any|godot|unity|web]
           --claim "<one line>" --evidence <DL-n | path#heading | path:line> [--evidence …] [--outcome accepted|shipped|measured]
           [--stages a,b] [--tags a,b] [--supersedes <id>] [--source manual|harvest] [--dry-run]
       knowledge-nominate.mjs list
       knowledge-nominate.mjs export --out <file>          [--root <dir> on any verb]`;

/** `{ lines, verdict }` for one invocation; throws on a refusal. */
export function runCli(argv, cwd = process.cwd()) {
  const { pos, flags } = parseArgs(argv);
  const root = flags.root ? String(flags.root) : cwd;
  const one = (detail) => verdict({ status: "pass", checked: 1, of: 1, unit: UNIT, detail });
  if (pos[0] === "add") {
    const source = flags.source === undefined ? "manual" : String(flags.source);
    if (!["manual", "harvest"].includes(source))
      throw new Error("--source must be manual or harvest (a lesson nominates through /learn)");
    const r = nominate(root, inputFromFlags(root, flags), {
      source,
      dryRun: flags["dry-run"] !== undefined,
    });
    const id = r.envelope.record.id;
    if (r.dryRun) return { lines: [JSON.stringify(r.envelope)], verdict: one(`dry-run ${id}`) };
    return r.appended
      ? { lines: [`[knowledge] nominated ${id} -> ${KNOWLEDGE_OUTBOX}`], verdict: one(id) }
      : {
          lines: [`[knowledge] ${id} is already in the outbox — nothing appended`],
          verdict: one(id),
        };
  }
  if (pos[0] === "list") {
    const all = readOutbox(root);
    const done = exportedFingerprints(root);
    const lines = all.map((e) => {
      const r = e.record ?? {};
      const mark = done.has(r.fingerprint) ? "exported" : "pending";
      return `${r.id}  [${mark}]  ${r.agent}/${r.scope}${r.genre ? `/${r.genre}` : ""}  ${e.meta?.source}  ${r.claim}`;
    });
    if (!all.length)
      return {
        lines: ["[knowledge] the outbox is empty"],
        verdict: unverifiable("no nominations in the outbox", { unit: UNIT }),
      };
    const open = all.filter((e) => !done.has(e.record?.fingerprint)).length;
    return {
      lines,
      verdict: verdict({
        status: "pass",
        checked: all.length,
        of: all.length,
        unit: UNIT,
        detail: `${open} not yet exported`,
      }),
    };
  }
  if (pos[0] === "export") {
    const r = exportNominations(root, flags.out);
    const lines = [`[knowledge] exported ${r.exported} nomination(s) -> ${r.file}`];
    for (const w of r.withheld) lines.push(`withheld ${w.id}: ${w.errors.join("; ")}`);
    const of = r.exported + r.withheld.length;
    if (r.withheld.length)
      return {
        lines,
        verdict: verdict({
          status: "fail",
          checked: of,
          of,
          unit: UNIT,
          reason: `${r.withheld.length} withheld — fix or remove those outbox lines`,
        }),
      };
    if (!of)
      return {
        lines,
        verdict: unverifiable("nothing new to export (the file is empty)", { unit: UNIT }),
      };
    return {
      lines,
      verdict: verdict({
        status: "pass",
        checked: of,
        of,
        unit: UNIT,
        detail: "hand the file to the harness owner",
      }),
    };
  }
  throw new Error(USAGE);
}

if (isEntrypoint(import.meta.url)) {
  let out;
  try {
    out = runCli(process.argv.slice(2));
  } catch (e) {
    process.exit(
      report(
        TOOL,
        e.unverifiable ? unverifiable(e.message) : verdict({ status: "fail", reason: e.message }),
      ),
    );
  }
  if (out.lines.length) console.log(out.lines.join("\n"));
  process.exit(report(TOOL, out.verdict));
}
