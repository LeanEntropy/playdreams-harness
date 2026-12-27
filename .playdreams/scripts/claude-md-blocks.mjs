// CLAUDE.md GENERATED blocks (A3 split from projection-build.mjs).
// CLAUDE.md is hand-authored EXCEPT marked regions rendered from code, so prose
// can never drift from the source of truth. v1: the model-routing table from
// model-router.mjs TIERS. Markers:
//   <!-- GENERATED:model-routing ... -->  ...table...  <!-- /GENERATED:model-routing -->
// This module will grow if/when A8 (CLAUDE.md diet) extends the mechanism to
// the stage + single-writer tables.
import nodeFs from "node:fs";
import nodePath from "node:path";
// NAMESPACE import, deliberately. A project that edited model-router.mjs beyond its table keeps its
// file, and an update then drops this refreshed STOCK module beside that project's OLD router. A named import of an export the old router lacks is a SyntaxError at LOAD time —
// which takes down projection-build.mjs (it imports this file), and the turn-end
// projection-drift-gate hook fails OPEN on a crash. A missing export must degrade, not detonate.
import * as router from "./model-router.mjs";

const familyOf = router.familyOf ?? (() => null);
// The project's table: its `routing` setting over the shipped one (an older router has no setting).
const tiersOf = (root) => router.tiersFor?.(root) ?? router.TIERS ?? {};
const DEFAULT_REVIEW_TIER = router.DEFAULT_REVIEW_TIER ?? "opus";

// Can this project's router actually ENFORCE the reviewer floor? The footnote below states a
// binding guarantee; rendering it against a router without the floor API would document a rule
// that router does not implement — the doc would lie in exactly the direction that matters.
export function routerHasFloorApi(ns = router) {
  return (
    typeof ns?.resolveReview === "function" &&
    typeof ns?.rankOf === "function" &&
    typeof ns?.DEFAULT_REVIEW_TIER === "string" &&
    typeof ns?.TIER_RANK === "object" &&
    ns.TIER_RANK !== null
  );
}

const ROUTING_RE =
  /(<!-- GENERATED:model-routing[^>]*-->)([\s\S]*?)(<!-- \/GENERATED:model-routing -->)/;

export function renderRoutingTable(tiers = tiersOf()) {
  const byModel = {};
  for (const [task, model] of Object.entries(tiers)) {
    if (!byModel[model]) byModel[model] = [];
    byModel[model].push(`\`${task}\``);
  }
  const note = {
    sonnet: " (escalate hard bugs/major refactors → opus via `modelFor(t,{escalate:true})`)",
  };
  const rows = ["| Task type | Model |", "|-----------|-------|"];
  // The tiers in a fixed order, then any other model the project's setting names.
  const tierOrder = ["opus", "fable", "sonnet", "haiku"];
  const others = Object.keys(byModel).filter((m) => !tierOrder.includes(m));
  for (const model of [...tierOrder, ...others]) {
    if (!byModel[model]) continue;
    const ranked = tierOrder.includes(model) || familyOf(model);
    const mark = note[model] ?? (ranked ? "" : " (rank not checked)");
    rows.push(`| ${byModel[model].join(", ")} | **${model}**${mark} |`);
  }
  // The reviewer floor is a rule, not a row — render it under the table so the routing doc
  // can never say "review → sonnet" while the router resolves it against the author. Omitted
  // wholesale when the project's router has no floor API: the table above still describes that
  // router truthfully, and an unbacked guarantee is worse than a missing one.
  //
  // Kept to the ONE thing the table above cannot say for itself (its `review` entry is a floor,
  // not a fixed tier) plus a pointer. The full rule — validation order, weaker-request raising,
  // CLI failure behaviour, the external reviewer — lives once in the doctrine's Model routing
  // section, which is @-imported into every session anyway; restating it here was ~640 always-on
  // bytes per project and a second place to edit when the rule changes.
  if (!routerHasFloorApi()) return rows.join("\n");
  rows.push(
    "",
    `**Reviewer floor (binding):** the \`review\` entry is a minimum. A reviewer is NEVER weaker than the author (\`modelFor('review',{authoredBy})\`; no \`authoredBy\` → **${DEFAULT_REVIEW_TIER}**). Order: \`haiku\` < \`sonnet\` < \`opus\` = \`fable\` (peers). See \`.playdreams/harness-doctrine.md\` § Model routing.`,
    "",
    "`node .playdreams/scripts/codex-review.mjs` is the RECOMMENDED review path with a reviewer floor, cost ceiling and run proof. Direct Codex CLI use (`codex exec`, interactive `codex`, `codex review`) is allowed for any purpose.",
    "Codex is a review path, not a router tier; `node .playdreams/scripts/codex-review.mjs models show` lists the accepted model per role.",
  );
  return rows.join("\n");
}

// Replace the marked region's body with the rendered table (EOL-preserving).
// Content without the markers passes through unchanged.
export function syncClaudeMdBlocks(content, tiers = tiersOf()) {
  const m = content.match(ROUTING_RE);
  if (!m) return content;
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const table = renderRoutingTable(tiers).split("\n").join(eol);
  return content.replace(ROUTING_RE, `$1${eol}${table}${eol}$3`);
}

export function syncClaudeMdFile(root, { write }) {
  const abs = nodePath.join(root, "CLAUDE.md");
  if (!nodeFs.existsSync(abs)) return { changed: false };
  const cur = nodeFs.readFileSync(abs, "utf8");
  const next = syncClaudeMdBlocks(cur, tiersOf(root));
  if (next === cur) return { changed: false };
  if (write) {
    nodeFs.writeFileSync(abs, next);
    console.log("[projection] synced CLAUDE.md model-routing block from model-router.mjs");
  }
  return { changed: true };
}
