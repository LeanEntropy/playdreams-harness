// What an update can't decide alone: a place that the project and the new release both changed. All such
// places become one list of numbered questions for the user. Their files lie in the project's cache
// folder, which Codex may write, so a combined version can be prepared there; the updater installs it.
// Nothing here writes to the project's own files.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { hashContent } from "../install-into.mjs";
import { advanceBase } from "./base-advance.mjs";
import { isBinaryPath } from "./binary-files.mjs";
import { importGaps } from "./import-group.mjs";
import { readBaseRecord, writeBaseRecord } from "./install-base.mjs";
import { mergeThreeWay } from "./install-base-content.mjs";
import { parseError } from "./merge-parse-check.mjs";
import { stateOf } from "./update-candidate.mjs";

export const QUESTIONS_DIR = ".playdreams/var/cache/update";
const SAVED = `${QUESTIONS_DIR}/questions.json`;
const CHOICES = new Set(["mine", "new", "draft"]);
const MARKER = /^(?:<{7} |={7}$|>{7} |\|{7} )/m;
const ANY_MARKER = /^(?:<{7} |>{7} )/gm;

const readText = (root, rel) => {
  try {
    return nodeFs.readFileSync(nodePath.join(root, rel), "utf8");
  } catch {
    return null;
  }
};

function draftOf({ rel, ours, theirs, base, merged }) {
  if (isBinaryPath(rel) || theirs === null) return null;
  if (ours === null) return theirs;
  if (typeof merged === "string") return merged;
  if (base == null) return ours; // nothing to compare with: the draft starts as the project's file
  return mergeThreeWay({ ours, base, theirs }).content ?? ours;
}

/** One item per sidecar the resolver left in `dir` (planSidecars entries). */
export function questionItems({ dir, entries, stock = {} }) {
  return entries.map((e) => {
    const ours = readText(dir, e.file);
    const theirs = readText(dir, e.sidecar);
    const base = e.baseText ?? null;
    const draft = draftOf({ rel: e.file, ours, theirs, base, merged: e.merged });
    return {
      file: e.file,
      from: e.sidecar,
      kind: e.clash ? "clash" : "both",
      why: e.evidence ?? "",
      // Not the project's work: it only waits for another file of the same question.
      held: ours === null || Boolean(stock[e.file]?.includes(hashContent(ours))),
      places: draft?.match(ANY_MARKER)?.length / 2 || 0,
      base,
      draft,
      id: [stateOf(dir, e.file), stateOf(dir, e.sidecar), base && hashContent(base)].join(":"),
    };
  });
}

/** Files that import each other, were held back together or are linked (update-related): one question. */
export function groupItems(items, { dir, held = [], links = [] }) {
  const parent = new Map(items.map((i) => [i.file, i.file]));
  const find = (f) => (parent.get(f) === f ? f : find(parent.get(f)));
  const join = (a, b) => parent.has(a) && parent.has(b) && parent.set(find(a), find(b));
  for (const i of items)
    for (const rel of [i.file, i.from])
      for (const { dep } of importGaps(i.file, readText(dir, rel))) join(i.file, dep);
  for (const h of held) for (const d of h.dependsOn ?? []) join(h.file, d);
  for (const [a, b] of links) join(a, b);
  const groups = new Map();
  for (const i of items) groups.set(find(i.file), [...(groups.get(find(i.file)) ?? []), i]);
  return [...groups.values()];
}

/** "1=mine,2=new" -> Map(1 -> "mine"); throws on anything else. */
export function parseAnswers(text) {
  const out = new Map();
  for (const part of String(text ?? "")
    .split(/[,\s]+/)
    .filter(Boolean)) {
    const [, n, choice] = /^(\d+)=(\w+)$/.exec(part) ?? [];
    if (!CHOICES.has(choice))
      throw new Error(`"${part}" is no answer: write 1=mine, 1=new or 1=draft`);
    out.set(Number(n), choice);
  }
  return out;
}

export function savedQuestions(root) {
  try {
    return JSON.parse(readText(root, SAVED)).questions;
  } catch {
    return [];
  }
}

/** The answers of the user by file: Map(file -> { choice, id, draft }). */
export function answersByFile(root, answers) {
  const out = new Map();
  for (const q of savedQuestions(root)) {
    const choice = answers.get(q.n) ?? q.answer;
    if (!choice) continue;
    for (const i of q.items)
      out.set(i.file, { choice, id: i.id, draft: i.draft ? readText(root, i.draft) : null });
  }
  return out;
}

/** Why a prepared draft can't be used, or null. */
export function draftProblem(file, text, root) {
  if (typeof text !== "string") return "there is no draft";
  if (MARKER.test(text)) return "the draft still has open places (<<<<<<<)";
  return parseError({ rel: file, content: text, root });
}

/** Puts one answer into the copy `dir`. The file's recorded base becomes the new release. */
export function applyAnswer(dir, item, { choice, draft }) {
  const at = (rel) => nodePath.join(dir, rel);
  const theirs = nodeFs.readFileSync(at(item.from));
  const drafted = choice === "draft" && !isBinaryPath(item.file);
  if (choice !== "mine") {
    nodeFs.mkdirSync(nodePath.dirname(at(item.file)), { recursive: true });
    nodeFs.writeFileSync(at(item.file), drafted ? draft : theirs);
  }
  if (item.from.endsWith(".harness-new")) nodeFs.rmSync(at(item.from), { force: true });
  if (isBinaryPath(item.file)) return;
  if (choice === "mine" && item.held) {
    // An old release file that stays only because its partner stays: the next update tries it again.
    const rec = readBaseRecord(dir);
    if (rec?.pending?.[item.file]) {
      delete rec.pending[item.file];
      writeBaseRecord(dir, rec);
    }
    return;
  }
  const row = { rel: item.file, theirs: String(theirs), onDisk: readText(dir, item.file) };
  advanceBase(dir, [row], { hash: hashContent });
}

/** Writes the open questions and their files. `groups` as groupItems gives them. */
export function saveQuestions(root, dir, groups) {
  const out = nodePath.join(root, QUESTIONS_DIR);
  nodeFs.rmSync(out, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  if (!groups.length) return [];
  nodeFs.mkdirSync(out, { recursive: true });
  const questions = groups.map((items, k) => ({
    n: k + 1,
    items: items.map(({ base, draft, from, ...i }, m) => {
      const name = `${k + 1}${items.length > 1 ? `.${m + 1}` : ""}-${nodePath.basename(i.file)}`;
      const row = { ...i };
      const write = (key, tag, data) => {
        if (data === null) return;
        row[key] = `${QUESTIONS_DIR}/${tag}-${name}`;
        nodeFs.writeFileSync(nodePath.join(root, row[key]), data);
      };
      const bytes = (rel) =>
        stateOf(dir, rel) === null ? null : nodeFs.readFileSync(nodePath.join(dir, rel));
      if (i.kind === "mcp") return row; // its values may be keys: they stay in the file
      write("yours", "yours", bytes(i.file));
      write("new", "new", bytes(from));
      write("base", "before", base);
      write("draft", "draft", draft);
      return row;
    }),
  }));
  nodeFs.writeFileSync(nodePath.join(root, SAVED), `${JSON.stringify({ questions }, null, 2)}\n`);
  return questions;
}

const WHAT = {
  both: (i) =>
    i.places
      ? `the project and the new version changed the same ${i.places} place(s)`
      : `the project's changes can't be joined with the new version safely (${i.why})`,
  clash: () => "the new version brings a file with the name of one of the project's own files",
  mcp: (i) =>
    `an MCP server: the project and the new version changed the same field(s): ${i.why}. Answer mine or new. The values are in the project's file; never show them to the user`,
  related: (i) => `the project changed this file too, and it belongs to this question: ${i.why}`,
  import: (i) => `the project's version stops loading with the new version (${i.why})`,
};

/** For the agent, who puts them to the user. The words work without this release's command text. */
export function questionLines(questions, { preview = false } = {}) {
  const lines = [
    `[update] ${questions.length} question(s) for the user. Nothing in the project was changed.`,
  ];
  for (const q of questions) {
    lines.push(`Question ${q.n}:`);
    for (const i of q.items) {
      const why = i.held ? "unchanged by the project, goes with the others" : WHAT[i.kind](i);
      lines.push(`  ${i.file}: ${why}`);
      if (i.breaks) lines.push(`    the project's version would stop loading: ${i.breaks}`);
      if (i.problem) lines.push(`    the combined version was not used: ${i.problem}`);
      const files = ["yours", "new", "before", "draft"].map((t) => i[t === "before" ? "base" : t]);
      if (!preview && !i.held) lines.push(`    ${files.filter(Boolean).join("  ")}`);
    }
    if (q.items.some((i) => i.kind === "related"))
      lines.push(
        "  One answer for all of these files. new: the new version of every file, the project's changes in them go.",
        "  mine: every file keeps the project's changes. draft: your combined version of them.",
      );
  }
  if (preview) return lines;
  return [
    ...lines,
    "The update is NOT installed yet. It waits for the user's answer, and the project still has its old version.",
    `NEXT, Codex (this replaces what the update command's text says about .harness-new files or merging by hand):`,
    "  1. Read the files of each question: yours-* is the project's file, new-* the new version's, before-* the",
    "     one both started from. draft-* is the combined version to be: the places marked <<<<<<< ======= >>>>>>>",
    "     are open. Where joining both makes sense, edit the draft-* files until no mark is left. Only these files:",
    "     never the harness's own. Then try them. This writes nothing and also runs the tests of these files:",
    "       node .playdreams/scripts/update-harness.mjs --dry-run --answers 1=draft",
    "  2. Ask the user ALL questions in one message, in plain words: what the project's change does, what the",
    "     new version changes, every file that belongs to it, and the choices: keep theirs, take the new version",
    "     everywhere, or your combined version. Recommend the new version when it provably covers what the",
    "     project's change did, otherwise the combined one, with the reason in one sentence. If a named file also",
    "     has a change that has nothing to do with the question, say so: only mine and draft can keep it. Say what",
    "     the tests showed. Without a draft the choices are mine and new.",
    "  3. After the answers run, with one answer per question (mine, new or draft):",
    "       node .playdreams/scripts/update-harness.mjs --resolve --answers 1=mine,2=new,3=draft",
    "  The user runs nothing by hand. Never pick an answer for the user.",
  ];
}
