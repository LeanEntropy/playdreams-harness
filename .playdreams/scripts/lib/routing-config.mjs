// The project's own model choice: the `routing` section of .playdreams/config.json, task type ->
// model name ("routing": { "implement": "fable" }). model-router.mjs reads it over its TIERS table,
// so nobody has to edit that file. Also the reviewer-floor rank of a name the setting uses.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath } from "node:url";
import { familyOf } from "./model-profiles.mjs";

export const CONFIG_REL = ".playdreams/config.json";
export const RANK_NOT_CHECKED = "rank not checked";
const OWN_ROOT = nodePath.resolve(
  nodePath.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

// The name is printed into a shell substitution, a hook message and a markdown table.
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]{0,127}$/;
export const isModelName = (v) => typeof v === "string" && MODEL_NAME.test(v);

export const isSection = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * Check a parsed `routing` section against the router's task types. -> { routing, problems }.
 * A damaged section or value is reported and the shipped model stands. A text value under an unknown
 * name is a typing error, so it is reported; any other extra key (and `note`) is ignored.
 */
export function checkRouting(section, tasks) {
  const routing = {};
  const problems = [];
  if (section === undefined) return { routing, problems };
  if (!isSection(section)) {
    problems.push("`routing` is not a { task: model } section; using the shipped models");
    return { routing, problems };
  }
  for (const [task, model] of Object.entries(section)) {
    if (tasks.includes(task)) {
      if (isModelName(model)) routing[task] = model;
      else problems.push(`\`routing.${task}\` is not a model name; using the shipped model`);
    } else if (typeof model === "string" && task !== "note")
      problems.push(
        `\`routing\` names an unknown task type "${task}"; ignored (valid: ${tasks.join(", ")})`,
      );
  }
  return { routing, problems };
}

/** The checked `routing` section of the project at `root`. No config file = no setting. */
export function readRouting(tasks, { root = OWN_ROOT, fsLike = nodeFs } = {}) {
  let text;
  try {
    text = String(fsLike.readFileSync(nodePath.join(root, CONFIG_REL), "utf8"));
  } catch {
    return { routing: {}, problems: [] };
  }
  try {
    return checkRouting(JSON.parse(text.replace(/^\uFEFF/, ""))?.routing, tasks);
  } catch {
    return {
      routing: {},
      problems: [`${CONFIG_REL} is not valid JSON; using the shipped models`],
    };
  }
}

/** Does the project's own setting name this model? */
export const namedInRouting = (model, routing) =>
  typeof model === "string" && Object.values(routing ?? {}).includes(model);

/**
 * The floor rank of a name: a tier's own; for a model the setting names, its family's, or null when
 * nothing is known about it ("rank not checked"). Any other name goes to `rankOf`, which throws.
 */
export function rankIn(model, { ranks, rankOf, routing }) {
  if (typeof model !== "string" || Object.hasOwn(ranks, model) || !namedInRouting(model, routing))
    return rankOf(model);
  const family = familyOf(model);
  return family && Object.hasOwn(ranks, family) ? ranks[family] : null;
}

/** The warning a review gets when one side has no known rank. */
export const notCheckedNote = (reviewer, author) =>
  `${RANK_NOT_CHECKED}: the reviewer floor knows no rank for the pair "${reviewer}" reviewing "${author}". ` +
  "The review goes ahead because your `routing` setting names the model. This is not a passed check.";
