// .mcp.json during an update, server by server: what only the new release changed is taken, what only the
// project changed stays, and a field both changed is a question for the user. The base is what the
// installed release composes for this project. Entries can hold keys, so only names ever leave this file:
// server and field names, never a value.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildMcpConfig, MCP_FRAGMENT_PENDING } from "../mcp-build.mjs";
import { runResolve } from "../mcp-resolve.mjs";
import { resolveEnv } from "./env-layers.mjs";
import { canonicalJson, entryHash } from "./mcp-entry-hash.mjs";

const FILE = ".mcp.json";
const SIDE = `${FILE}.harness-new`;
const LIST = nodePath.join(
  nodePath.dirname(fileURLToPath(import.meta.url)),
  "released-mcp-entries.json",
);
const isMap = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const same = (a, b) => canonicalJson(a) === canonicalJson(b);
const readJson = (p) => JSON.parse(nodeFs.readFileSync(p, "utf8"));

/** Three-way merge of one value; `conflicts` collects the names of fields both sides changed. */
function mergeField(name, o, t, b, takeNew, conflicts) {
  if (same(o, t) || same(t, b)) return o;
  if (same(o, b)) return t;
  if (isMap(o) && isMap(t)) {
    const out = {};
    for (const k of new Set([...Object.keys(t), ...Object.keys(o)])) {
      const v = mergeField(name ? `${name}.${k}` : k, o[k], t[k], b?.[k], takeNew, conflicts);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  conflicts.push(name);
  return takeNew ? t : o;
}

/**
 * ours, theirs, base: the `mcpServers` maps (base null = unknown). choice(name, id) -> "mine" | "new" |
 * undefined. -> { servers, removed, questions: [{ name, id, fields }] }
 */
export function mergeServers({ ours, theirs, base, isReleased = () => false, choice = () => {} }) {
  const servers = {};
  const removed = [];
  const questions = [];
  for (const [name, t] of Object.entries(theirs)) {
    const o = ours[name];
    const b = base?.[name];
    if (o === undefined) {
      if (b === undefined) servers[name] = t;
      else removed.push(name); // the project took it out itself
      continue;
    }
    if (isReleased(o)) {
      servers[name] = t;
      continue;
    }
    const id = entryHash([o, t, b ?? null]);
    const answer = choice(name, id);
    const fields = [];
    servers[name] = mergeField("", o, t, b, answer === "new", fields);
    if (fields.length && !answer) questions.push({ name, id, fields });
  }
  return { servers, removed, questions };
}

/** What the installed release composes for the project, by its own code; null when it can't. */
async function oldServers(root, env) {
  // Composed anew but never adopted: then a missing server was not taken out by the user.
  if (nodeFs.existsSync(nodePath.join(root, SIDE))) return null;
  const own = pathToFileURL(nodePath.join(root, ".playdreams/scripts/mcp-build.mjs")).href;
  for (const build of [async () => (await import(own)).buildMcpConfig, async () => buildMcpConfig])
    try {
      return (await build())({ root, env }).mcpServers;
    } catch {
      /* try the next one */
    }
  return null;
}

/** Settles .mcp.json in the copy `dir`. -> question items for lib/update-questions.mjs. */
export async function settleMcp({ root, dir, lines, answers }) {
  nodeFs.rmSync(nodePath.join(dir, SIDE), { force: true });
  let ours;
  try {
    ours = nodeFs.existsSync(nodePath.join(dir, FILE)) ? readJson(nodePath.join(dir, FILE)) : {};
  } catch {
    lines.push(`[update] WARNING: ${FILE} can't be read (comments?), so it was not changed.`);
    return [];
  }
  let resolved = {};
  try {
    resolved = resolveEnv({ root, fs: nodeFs, warn: () => {} }).env;
  } catch {
    resolved = process.env;
  }
  // Only which names have a value: that decides which servers can start.
  const env = Object.fromEntries(Object.keys(resolved).map((k) => [k, resolved[k] ? "set" : ""]));
  let composed;
  try {
    composed = buildMcpConfig({ root: dir, env });
  } catch (e) {
    if (e?.code !== MCP_FRAGMENT_PENDING)
      lines.push(`[update] WARNING: ${FILE} was not changed: it can't be composed.`);
    return []; // a part of it is a question itself; it is composed after that answer
  }
  const released = new Set(readJson(LIST).hashes);
  const merged = mergeServers({
    ours: ours.mcpServers ?? {},
    theirs: composed.mcpServers,
    base: await oldServers(root, env),
    isReleased: (entry) => released.has(entryHash(entry)),
    choice: (name, id) => {
      const a = answers.get(`${FILE}#${name}`);
      return a?.id === id && a.choice !== "draft" ? a.choice : undefined;
    },
  });
  if (merged.removed.length)
    lines.push(
      `[update] MCP servers you removed stay removed: ${merged.removed.join(", ")}. To get them back: node .playdreams/scripts/mcp-build.mjs`,
    );
  const next = { ...ours, ...composed, mcpServers: merged.servers };
  if (!same({ ...ours, mcpServers: { ...ours.mcpServers } }, next)) {
    nodeFs.writeFileSync(nodePath.join(dir, SIDE), `${JSON.stringify(next, null, 2)}\n`);
    // Adds the servers only the project has, and moves renamed ones. Its report is not shown.
    runResolve({ root: dir, argv: ["--apply"], out: { write: () => {} } });
    nodeFs.rmSync(nodePath.join(dir, SIDE), { force: true });
  }
  return merged.questions.map((q) => ({
    file: `${FILE}#${q.name}`,
    kind: "mcp",
    why: q.fields.map((f) => f || "the whole entry").join(", "),
    held: false,
    places: q.fields.length,
    id: q.id,
  }));
}
