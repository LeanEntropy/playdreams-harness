// ADDITIVE `models` MERGE (agent base/role-layer plan U7). config.json is seed-if-absent, so a role a
// release adds never reaches an existing project's `models` map. Run as a post-update step, this adds
// each INSTALLED persona's model role (its agent.md is on disk) with the registry's defaultModel when
// the key is absent — and nothing else: no existing value changes, every other byte (costLedger
// included) is kept, indentation and EOL follow the file, a second run writes nothing, and an
// unparseable file is skipped. Resolution falls back to defaultModel at read time anyway
// (projection-build ROLE_MODEL_DEFAULTS), so nothing depends on this having run.
import nodeFs from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { loadRoles, personaIds } from "./roles.mjs";

export const CONFIG_REL = ".playdreams/config.json";

/** `{ <modelRole>: <defaultModel> }` for the personas whose agent.md this project has. */
export function installedModelDefaults(root, { fsLike = nodeFs, reg = loadRoles() } = {}) {
  const out = {};
  for (const id of personaIds(reg))
    if (fsLike.existsSync(join(root, ".playdreams", "personas", id, "agent.md")))
      out[reg.roles[id].modelRole] = reg.roles[id].defaultModel;
  return out;
}

// Index of the `{` that opens the top-level "models" object, and of its matching `}`; null if absent.
function modelsSpan(text) {
  let depth = 0;
  let lastKey = null;
  let open = -1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      const str = text.slice(i + 1, j);
      i = j;
      if (depth === 1 && open === -1) lastKey = /^\s*:/.test(text.slice(j + 1)) ? str : null;
      continue;
    }
    if (c === "{" || c === "[") {
      depth++;
      if (c === "{" && depth === 2 && lastKey === "models" && open === -1) open = i;
    } else if (c === "}" || c === "]") {
      if (open !== -1 && depth === 2 && c === "}") return { open, close: i };
      depth--;
    } else if (c === "," && depth === 1) lastKey = null;
  }
  return null;
}

const lineIndent = (text, at) => {
  const start = text.lastIndexOf("\n", at - 1) + 1;
  return /^[ \t]*/.exec(text.slice(start))[0];
};

/** `{ text, added }` with every absent `defaults` key added to "models"; `skipped` names why not. */
export function mergeModelsText(text, defaults) {
  let cfg;
  try {
    cfg = JSON.parse(text);
  } catch {
    return { text, added: [], skipped: "unparseable" };
  }
  const models = cfg?.models;
  if (!models || typeof models !== "object" || Array.isArray(models))
    return { text, added: [], skipped: "no models object" };
  const missing = Object.keys(defaults).filter((k) => !Object.hasOwn(models, k));
  if (!missing.length) return { text, added: [] };
  const span = modelsSpan(text);
  if (!span) return { text, added: [], skipped: "models not found" };
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const inner = text.slice(span.open + 1, span.close);
  const pair = (k) => `${JSON.stringify(k)}: ${JSON.stringify(defaults[k])}`;
  let insert;
  let at;
  if (!inner.trim()) {
    const close = lineIndent(text, span.open);
    const unit = /\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
    insert = `${eol}${missing.map((k) => `${close}${unit}${pair(k)}`).join(`,${eol}`)}${eol}${close}`;
    at = span.open + 1;
    text = text.slice(0, at) + insert + text.slice(span.close);
  } else {
    at = span.open + 1 + inner.trimEnd().length;
    const multi = inner.includes("\n");
    const ind = multi ? (/\n([ \t]*)\S/.exec(inner)?.[1] ?? "") : "";
    insert = missing.map((k) => (multi ? `,${eol}${ind}${pair(k)}` : `, ${pair(k)}`)).join("");
    text = text.slice(0, at) + insert + text.slice(at);
  }
  const want = {
    ...cfg,
    models: { ...models, ...Object.fromEntries(missing.map((k) => [k, defaults[k]])) },
  };
  try {
    if (!isDeepStrictEqual(JSON.parse(text), want)) throw new Error("verify");
  } catch {
    return { text: null, added: [], skipped: "verify failed" };
  }
  return { text, added: missing };
}

async function budgetLock(root, fn) {
  const { withBudgetLock } = await import("../budget-settings.mjs");
  return withBudgetLock(root, fn);
}

/**
 * Merge the installed personas' model roles into `<root>/.playdreams/config.json`. Writes only when a
 * key is added (temp file + rename, under the costLedger lock). → `{ added, skipped? }`. Never throws.
 */
export async function mergeConfigRoles(
  root,
  { fsLike = nodeFs, defaults, lock = budgetLock } = {},
) {
  try {
    const p = join(root, CONFIG_REL);
    if (!fsLike.existsSync(p)) return { added: [], skipped: "no config" };
    const want = defaults ?? installedModelDefaults(root, { fsLike });
    const first = mergeModelsText(fsLike.readFileSync(p, "utf8"), want);
    if (!first.added.length)
      return { added: [], ...(first.skipped ? { skipped: first.skipped } : {}) };
    return await lock(root, () => {
      const r = mergeModelsText(fsLike.readFileSync(p, "utf8"), want); // re-read under the lock
      if (!r.added.length) return { added: [], ...(r.skipped ? { skipped: r.skipped } : {}) };
      const tmp = `${p}.roles-${process.pid}.tmp`;
      fsLike.writeFileSync(tmp, r.text);
      fsLike.renameSync(tmp, p);
      return { added: r.added };
    });
  } catch (e) {
    return { added: [], skipped: `error: ${e?.message ?? e}` };
  }
}
