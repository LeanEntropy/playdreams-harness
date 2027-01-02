#!/usr/bin/env node
// OWNER RULE -> THE OWNING AGENT. A rule or correction the owner gave in Civi's, Jen's or Dani's
// domain is useless in orchestrator memory: the persona never sees it at dispatch (a Dani dispatch
// changed a store line the owner had said to keep). This is the CLI of the one write API for ACTIVE
// owner constraints (lib/owner-constraints.mjs): one file per persona,
// `.playdreams/var/<civi|jen|dani>/owner-constraints.json`, kept apart from the history logs, and
// EVERY active constraint is replayed first in that persona's AGENT MEMORY block at every dispatch —
// no history budget can evict one. Not art-ethos.md (it replaces Jen's ethos) and not
// listing-notes.md (Dani's own claims list): a constraint is the owner's, not the persona's prose.
//
//   node .playdreams/scripts/owner-rule.mjs [add] --role <persona id> --rule "<one paragraph>"
//        [--source memory|insight|correction] [--root <dir>]
//   node .playdreams/scripts/owner-rule.mjs supersede <id> --role <r> --rule "<replacement>"
//   node .playdreams/scripts/owner-rule.mjs remove <id> --role <r> [--reason "<why>"]
//   node .playdreams/scripts/owner-rule.mjs list --role <r>
//
// Same rule twice -> nothing written. An add or supersede that would push the active constraints
// past their always-replayed budget is REFUSED with what to trim. Every change leaves an audit line.
// The Stop correction nudge (lib/correction-nudge.mjs) names this command when a turn saved such a
// rule only in memory or an insight. Nobody is asked.
import "./lib/script-run.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { appendAudit } from "./lesson-events.mjs";
import { appendFeedback } from "./lib/agent-feedback.mjs";
import {
  addConstraint,
  constraintsFile,
  readStore,
  removeConstraint,
  supersedeConstraint,
} from "./lib/owner-constraints.mjs";
import { liveAttribution } from "./lib/persona-rev.mjs";
import { report, verdict } from "./verdict.mjs";

const VERBS = ["add", "supersede", "remove", "list"];
const ok = (detail) => verdict({ status: "pass", checked: 1, of: 1, unit: "constraint", detail });

/** The CLI: `{ text, verdict }`; throws on a refusal. */
export function runOwnerRule(argv, root = process.cwd()) {
  const flag = (k) => {
    const i = argv.indexOf(k);
    return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")
      ? argv[i + 1]
      : undefined;
  };
  const pos = argv.filter((a, i) => !a.startsWith("--") && !argv[i - 1]?.startsWith("--"));
  const verb = VERBS.includes(pos[0]) ? pos[0] : "add";
  const id = verb === "add" ? undefined : pos[1];
  const dir = flag("--root") ?? root;
  const role = flag("--role");
  const source = flag("--source") ?? "correction";
  if (verb === "list") {
    const store = readStore(dir, role);
    if (store.state === "corrupt")
      throw new Error(
        `the owner constraints store for ${role} is unreadable: ${store.error} — repair it first`,
      );
    const all = store.list;
    const lines = all.length
      ? all.map((c) => `${c.id}  [${c.status}]  ${c.rule}`)
      : [`[owner-rule] no owner constraints for ${role}`];
    return { text: lines.join("\n"), verdict: ok(`${all.length} constraint(s)`) };
  }
  if (verb !== "add" && !id)
    throw new Error(`${verb} needs a constraint id — owner-rule.mjs list --role ${role}`);
  const r =
    verb === "add"
      ? addConstraint(dir, { role, rule: flag("--rule"), source })
      : verb === "supersede"
        ? supersedeConstraint(dir, { role, id, rule: flag("--rule"), source })
        : removeConstraint(dir, { role, id, reason: flag("--reason") ?? "" });
  if (!r.noop) appendAudit(dir, { action: `owner-rule:${verb}`, role, id: r.id, source });
  // A new rule is also a human-direct feedback row for the persona (agent base/role-layer 10.1).
  if (!r.noop && verb !== "remove") {
    const attribution = liveAttribution(role, { root: dir });
    appendFeedback(
      { role, kind: "owner-rule", ref: r.id, text: flag("--rule"), attribution },
      { root: dir },
    );
  }
  const file = constraintsFile(".", role).replace(/^\.[\\/]/, "");
  const text = r.noop
    ? `[owner-rule] already active as ${r.id} in ${file} — nothing written`
    : `[owner-rule] ${verb} ${r.id} in ${file}; every ${role} dispatch replays the active set first`;
  return { text, verdict: ok(r.id) };
}

if (isEntrypoint(import.meta.url)) {
  try {
    const out = runOwnerRule(process.argv.slice(2));
    console.log(out.text);
    process.exit(report("owner-rule", out.verdict));
  } catch (e) {
    process.exit(report("owner-rule", verdict({ status: "fail", reason: e.message })));
  }
}
