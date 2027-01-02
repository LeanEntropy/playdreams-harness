#!/usr/bin/env node
// PROJECT MEMORY, from the terminal (lib/agent-memory.mjs holds the store: one small file per role,
// `.playdreams/var/<role>/memory.jsonl`). Agents get what fits their task by themselves; this looks up
// the rest and writes single entries. Logs are read, never written. Nothing here leaves the project.
//
//   node .playdreams/scripts/agent-memory.mjs find "<words of your task>" --role <r>
//   node .playdreams/scripts/agent-memory.mjs show <id>             all of one entry or log section
//   node .playdreams/scripts/agent-memory.mjs list --role <r> [--all]
//   node .playdreams/scripts/agent-memory.mjs wrong <id> <reason> [--quote "<the owner's words>"]
//        switches it off in this project; a ruling needs the quote, else the owner is only told
//   node .playdreams/scripts/agent-memory.mjs add --role <r> --rule "<one sentence>" <proof>
//        [--kind ruling|decision|failed] [--reason "<why>"] [--for shop,win-popup] [--not map]
//        [--feature <id>] [--engine <e>] [--platforms android,ios] [--replaces <id>]
//   node .playdreams/scripts/agent-memory.mjs revise <id> <proof> [the same options]
//
//   <proof>  --quote "<the owner's own words, whole sentences>", or
//            --proof gate:<gate> | feature:<id> | verify:<id>. Without one nothing is stored.
import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  addEntry,
  KINDS,
  MEMORY_ROLES,
  readMemory,
  reviseEntry,
  roleOfId,
  switchOff,
} from "./lib/agent-memory.mjs";
import { requireProof } from "./lib/agent-memory-proof.mjs";
import { resolveProjectEngine } from "./lib/game-dir-config.mjs";
import { renderEntry, renderSection } from "./lib/memory-block.mjs";
import { memoryItems } from "./lib/memory-choose.mjs";
import { logIndex, sectionText } from "./lib/memory-log-index.mjs";
import { selectMemory, taskOf } from "./lib/memory-select.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import { report, verdict } from "./verdict.mjs";

const FLAGS = new Set(
  "role rule reason kind for not feature engine platforms replaces quote proof root all".split(" "),
);
const FIND_MAX = 12;

function parse(argv) {
  const flags = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].startsWith("--") ? argv[i].slice(2) : null;
    if (name === null) words.push(argv[i]);
    else if (!FLAGS.has(name)) throw new Error(`unknown option --${name}`);
    else if (name in flags) throw new Error(`--${name} was given more than once`);
    else if (name === "all") flags.all = true;
    else if (argv[i + 1] === undefined) throw new Error(`--${name} needs a value`);
    else flags[name] = argv[++i];
  }
  return { flags, verb: words[0], rest: words.slice(1) };
}

function roleFrom(role) {
  if (Object.hasOwn(MEMORY_ROLES, role ?? "")) return role;
  throw new Error(`--role must be one of: ${Object.keys(MEMORY_ROLES).join(", ")}`);
}

const whereFrom = (f) => {
  const w = { for: f.for, not: f.not, feature: f.feature, engine: f.engine };
  return { ...w, platforms: f.platforms };
};
const hasWhere = (f) => ["for", "not", "feature", "engine", "platforms"].some((k) => k in f);
const stateOf = (e) => (e.status === "active" ? "" : ` (${e.status}: ${e.offReason ?? "-"})`);

function find(root, { flags, rest }) {
  const role = roleFrom(flags.role);
  const task = taskOf({ description: rest.join(" ") });
  if (!task.length) throw new Error('find needs words: find "<words of your task>" --role <r>');
  const { items } = memoryItems(root, role);
  const opts = { engine: resolveProjectEngine(root), max: FIND_MAX };
  const { matched } = selectMemory(items, task, opts);
  if (!matched.length) return `[memory] nothing of ${role} matches: ${task.join(" ")}`;
  return matched
    .map((i) => (i.entry ? renderEntry(i.entry) : renderSection(i.row, sectionText(root, i.row))))
    .join("\n\n");
}

function show(root, id) {
  const role = roleOfId(id);
  if (!role) throw new Error(`${id ?? "(none)"} is not a memory id (M-…, LOG-…)`);
  const e = readMemory(root, role).find((x) => x.id === id.split("@")[0]);
  if (e && !e.suppress) {
    const proof = `proof: ${e.proof.type} ${e.proof.ref}`;
    const old = (e.history ?? []).map((h) => `revision ${h.rev} (${h.status}): ${h.rule}`);
    return [`${renderEntry(e, { whole: true })}${stateOf(e)}`, proof, ...old].join("\n");
  }
  const row = logIndex(root, role).find((r) => r.id === id);
  if (!row)
    throw new Error(`no memory entry or log section ${id} (an edited section gets a new id)`);
  const text = renderSection(row, sectionText(root, row), { whole: true });
  return e ? `${text}\n(switched off here: ${e.offReason})` : text;
}

function list(root, { flags }) {
  const role = roleFrom(flags.role);
  const all = readMemory(root, role).filter((e) => flags.all || e.status === "active");
  if (!all.length) return `[memory] no entries for ${role}`;
  return all
    .map((e) => `${e.id}  ${e.kind ?? "off"}  ${e.rule ?? e.offReason}${stateOf(e)}`)
    .join("\n");
}

function add(root, { flags }) {
  const role = roleFrom(flags.role);
  const proof = requireProof(root, { quote: flags.quote, ref: flags.proof });
  const kind = flags.kind ?? (proof.type === "owner" ? "ruling" : "decision");
  const { rule, reason, replaces } = flags;
  const r = addEntry(root, { role, kind, rule, reason, where: whereFrom(flags), proof, replaces });
  if (r.skipped) return "[memory] a practice project keeps no memory: nothing was stored";
  if (r.off) return `[memory] not stored: ${r.id} says this and is off (${r.off}); see revise`;
  return r.noop ? `[memory] already stored as ${r.id}` : `[memory] stored ${r.id} for ${role}`;
}

function revise(root, { flags, rest: [id] }) {
  if (!roleOfId(id)) throw new Error("revise needs an entry id (M-…)");
  const proof = requireProof(root, { quote: flags.quote, ref: flags.proof });
  if (flags.kind && !KINDS.includes(flags.kind))
    throw new Error(`--kind must be one of: ${KINDS.join(", ")}`);
  const { rule, reason, kind } = flags;
  const where = hasWhere(flags) ? whereFrom(flags) : undefined;
  const r = reviseEntry(root, id, { rule, reason, kind, where, proof });
  return `[memory] ${r.id} is now revision ${r.rev}, active`;
}

function wrong(root, { flags, rest: [idRev = "", ...why] }) {
  if (idRev.startsWith("OC-"))
    throw new Error(`${idRev} is an owner's standing rule: owner-rule.mjs supersede or remove`);
  const proof = flags.quote ? requireProof(root, { quote: flags.quote }) : undefined;
  const r = switchOff(root, idRev.replace(/:$/, ""), why.join(" "), { proof });
  if (r.unknown) throw new Error(`no memory entry ${r.id}`);
  if (r.objection)
    return `[memory] ${r.id} is the owner's ruling and stays on; the owner is told. Only their words (--quote) switch it off`;
  if (r.noop) return `[memory] ${r.id} was not changed: that revision is not the active one`;
  return `[memory] ${r.id} is off in this project`;
}

const VERBS = { find, list, add, revise, wrong };

/** The CLI: the text it prints; throws on a refusal. */
export async function runMemory(argv, root = HARNESS_ROOT) {
  const args = parse(argv);
  const dir = args.flags.root ?? root;
  if (args.verb === "show") return show(dir, args.rest[0]);
  if (!Object.hasOwn(VERBS, args.verb ?? ""))
    throw new Error(`usage: agent-memory.mjs show | ${Object.keys(VERBS).join(" | ")} (--help)`);
  return VERBS[args.verb](dir, args);
}

if (isEntrypoint(import.meta.url)) {
  try {
    console.log(await runMemory(process.argv.slice(2)));
    process.exitCode = 0;
  } catch (e) {
    process.exit(report("agent-memory", verdict({ status: "fail", reason: e.message })));
  }
}
