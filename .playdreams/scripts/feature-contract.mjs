#!/usr/bin/env node
// feature-contract — the ONLY writer of docs/features/<ID>.contract.json (a PreToolUse core denies
// direct Write/Edit of any *.contract.json). Rules are appended verbatim and never edited; clauses,
// paths and checks are curated through the same CLI. Every write takes the owner-token lock, bumps
// `revision`, stamps `updatedAt`, and lands in the MAIN checkout (harnessRoot) even when run from a
// linked worktree — a contract written into a worktree's copy would die with the worktree.
//
//   add     --feature <ID> --quote @-|<text>  (@- = stdin; no @<file>: it would read any file) --date <ISO> --source <id>
//           [--provenance direct|second-hand|restated|inferred] [--note "…"] [--id R<n>]
//           direct (the default) needs the quote in the archive: an archived feedback comment (whole,
//           a line or a sentence) or an owner prompt line/sentence (hashes). No match -> refused;
//           any other provenance needs --note. Success appends a `rule-added` event.
//   clause  --feature <ID> --rule <R> --expect "…" [--exception-of <C>] [--supersedes <C>] [--id <C>]
//   paths   --feature <ID> --own <glob>… [--shared <glob>…]
//   check   --feature <ID> --id <cid> --kind gut|scenario|timing --target <…> --clauses <C>…
//           [--bad-revision <sha>] [--optional]
//   dismiss --feature <ID> --feedback <seq|feedback id> --reason "…"   (feedback that needs no rule)
//   revalidate --feature <ID> --pinned <revision>   (what changed since a dispatch's pin; exit 1 if any)
//   history <ID>
//   render  <ID> [--budget N] [--clauses <C>…]
//   (every subcommand takes --root <dir>; it is still resolved to that tree's main checkout)
//
// Exit (verdict.mjs EXIT): 0 ok · 1 refused, usage, render over budget, or revalidate found changes ·
// 2 lock busy (the write could not be attempted) · 3 render/history/revalidate of a missing contract.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { isEntrypoint } from "./entrypoint.mjs";
import {
  addClause,
  addRule,
  assertFeatureId,
  assertRuleInput,
  renderContract,
  renderHistory,
  setPaths,
  upsertCheck,
} from "./lib/feature-contract-core.mjs";
import { provenanceOf, revalidateReport } from "./lib/feature-contract-provenance.mjs";
import {
  contractBlob,
  contractRel,
  readContract,
  writeContract,
} from "./lib/feature-contract-store.mjs";
import { appendEvents, eventsRoot, resolveEvent, sha256 } from "./lib/feature-events-store.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { EXIT } from "./verdict.mjs";

const MULTI = new Set(["own", "shared", "clauses"]);
const BOOL = new Set(["optional"]);

/** argv -> { cmd, pos: [], flags: {} }. Multi-value flags collect tokens until the next --flag. */
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  const pos = [];
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (!t.startsWith("--")) {
      pos.push(t);
      continue;
    }
    const k = t.slice(2);
    if (BOOL.has(k)) flags[k] = true;
    else if (MULTI.has(k)) {
      const vals = [];
      while (i + 1 < rest.length && !rest[i + 1].startsWith("--")) vals.push(rest[++i]);
      // Clause ids may come comma-joined; globs never are split (`{a,b}` is glob syntax).
      flags[k] = k === "clauses" ? vals.flatMap((v) => v.split(",")).filter(Boolean) : vals;
    } else {
      if (i + 1 >= rest.length) throw usage(`--${k} needs a value`);
      flags[k] = rest[++i];
    }
  }
  return { cmd, pos, flags };
}

function usage(msg) {
  return Object.assign(new Error(msg), { code: "USAGE" });
}

function readQuote(v, readStdin) {
  if (v == null) throw usage("add needs --quote @- (stdin) or the text");
  if (v === "@-") return readStdin();
  // Only stdin or inline text: an @<file> form would read ANY file (past the secret-read guard) into a
  // committed contract.
  if (v.startsWith("@"))
    throw usage(`--quote ${v}: only @- (stdin) or inline text is accepted, never @<file>`);
  return v;
}

function need(flags, k, cmd) {
  if (flags[k] == null || flags[k] === "") throw usage(`${cmd} needs --${k}`);
  return flags[k];
}

/** Run one subcommand. Returns { code, out, err }; never exits (testable in-process). */
export function run(
  argv,
  { cwd = process.cwd(), readStdin = () => readFileSync(0, "utf8"), now, lockOpts } = {},
) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (e) {
    return { code: EXIT.fail, out: "", err: e.message };
  }
  const { cmd, pos, flags } = parsed;
  const root = harnessRoot(flags.root ?? cwd);
  const wopts = { now, lockOpts };
  try {
    switch (cmd) {
      case "add": {
        const id = assertFeatureId(need(flags, "feature", cmd));
        const quote = readQuote(flags.quote, readStdin);
        assertRuleInput({ quote, date: flags.date, source: flags.source });
        const { provenance, evidence } = provenanceOf(root, quote, flags);
        const { contract, result } = writeContract(
          root,
          id,
          (c) =>
            addRule(c, {
              id: flags.id,
              quote,
              date: flags.date,
              source: flags.source,
              provenance,
              note: flags.note ?? null,
              evidence,
            }),
          wopts,
        );
        const out = `added rule ${result.id} [${provenance}] to ${contractRel(id)} (revision ${contract.revision})`;
        try {
          appendEvents(
            eventsRoot(root),
            [
              {
                kind: "rule-added",
                feature: id,
                rule: result.id,
                revision: contract.revision,
                provenance,
                source: result.source,
                evidenceSeq: evidence?.seq ?? null,
                quoteSha256: sha256(result.quote),
              },
            ],
            { lockOpts },
          );
        } catch (e) {
          return {
            code: EXIT.pass,
            out,
            err: `WARNING: rule written, but the rule-added event was not: ${e.message}`,
          };
        }
        return ok(out);
      }
      case "dismiss": {
        const id = assertFeatureId(need(flags, "feature", cmd));
        const ref = need(flags, "feedback", cmd);
        const reason = need(flags, "reason", cmd);
        const [row] = appendEvents(
          eventsRoot(root),
          (events) => {
            const f = resolveEvent(events, ref);
            if (f?.kind !== "feedback")
              throw usage(`--feedback ${ref}: no feedback event with that seq or id`);
            return [{ kind: "feedback-dismissed", feature: id, target: f.seq, reason }];
          },
          { lockOpts },
        );
        return ok(`dismissed feedback seq ${row.target} for ${id} (seq ${row.seq})`);
      }
      case "revalidate": {
        const id = assertFeatureId(need(flags, "feature", cmd));
        const pinned = Number(need(flags, "pinned", cmd));
        if (!Number.isInteger(pinned) || pinned < 0)
          throw usage(
            "--pinned is the contract revision number from the dispatch's FEATURE CONTRACT header",
          );
        const c = readContract(root, id);
        if (!c)
          return { code: EXIT.absent, out: "", err: `no contract for ${id} (${contractRel(id)})` };
        if (pinned > c.revision)
          throw usage(`--pinned ${pinned} is newer than ${id}'s revision ${c.revision}`);
        const r = revalidateReport(c, pinned);
        return { code: r.changed ? EXIT.fail : EXIT.pass, out: r.lines.join("\n"), err: "" };
      }
      case "clause": {
        const id = assertFeatureId(need(flags, "feature", cmd));
        const { contract, result } = writeContract(
          root,
          id,
          (c) =>
            addClause(c, {
              id: flags.id,
              rule: need(flags, "rule", cmd),
              expect: need(flags, "expect", cmd),
              exceptionOf: flags["exception-of"] ?? null,
              supersedes: flags.supersedes ?? null,
            }),
          wopts,
        );
        const { clause, orphans } = result;
        let msg = `added clause ${clause.id} [${clause.status}] (revision ${contract.revision})`;
        if (flags.supersedes) msg += `; ${flags.supersedes} is now superseded by ${clause.id}`;
        const err = orphans.length
          ? `WARNING: exception(s) ${orphans.join(", ")} narrowed ${flags.supersedes}, which is superseded now — ` +
            `replace each with a clause --supersedes <it> --exception-of ${clause.id} (or one that drops it)`
          : "";
        return { code: EXIT.pass, out: msg, err };
      }
      case "paths": {
        const id = assertFeatureId(need(flags, "feature", cmd));
        const { contract } = writeContract(
          root,
          id,
          (c) => setPaths(c, { own: flags.own, shared: flags.shared }),
          wopts,
        );
        return ok(
          `paths set: own ${contract.paths.own.length}, shared ${contract.paths.shared.length} (revision ${contract.revision})`,
        );
      }
      case "check": {
        const id = assertFeatureId(need(flags, "feature", cmd));
        const { contract, result } = writeContract(
          root,
          id,
          (c) =>
            upsertCheck(c, {
              id: need(flags, "id", cmd),
              kind: need(flags, "kind", cmd),
              target: need(flags, "target", cmd),
              clauses: flags.clauses,
              badRevision: flags["bad-revision"] ?? null,
              required: !flags.optional,
            }),
          wopts,
        );
        return ok(
          `check ${result.id} (${result.kind}) -> ${result.clauses.join(", ")} (revision ${contract.revision})`,
        );
      }
      case "history":
      case "render": {
        const id = assertFeatureId(pos[0] ?? need(flags, "feature", cmd));
        const c = readContract(root, id);
        if (!c)
          return { code: EXIT.absent, out: "", err: `no contract for ${id} (${contractRel(id)})` };
        if (cmd === "history") return ok(renderHistory(c));
        const budget = flags.budget != null ? Number(flags.budget) : null;
        if (budget != null && !(budget > 0)) throw usage("--budget must be a positive number");
        return ok(
          renderContract(c, { budget, clauses: flags.clauses, blob: contractBlob(root, id) }),
        );
      }
      default:
        return {
          code: EXIT.fail,
          out: "",
          err: "usage: feature-contract.mjs add|clause|paths|check|dismiss|revalidate|history|render … (see header)",
        };
    }
  } catch (e) {
    const lock = e.code === "LOCK_BUSY" || e.code === "LOCK_UNVERIFIABLE";
    const code = lock ? EXIT.unverifiable : EXIT.fail;
    return { code, out: "", err: `feature-contract ${cmd ?? ""}: ${e.message}` };
  }
}

const ok = (out) => ({ code: EXIT.pass, out, err: "" });

if (isEntrypoint(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
