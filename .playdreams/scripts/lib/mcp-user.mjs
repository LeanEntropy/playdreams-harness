// The project's OWN MCP servers: .playdreams/mcp-user.json ({ "mcpServers": { … } }). The harness
// never ships or writes it except to move servers INTO it (below); mcp-build composes it last, so a
// user entry wins over a harness entry of the same name, and an entry set to null REMOVES that
// composed server (`"framelink-figma": null`). A server added straight into the
// harness-owned mcp-base.json (or an engine mcp.json) made every update conflict, because upstream
// also appends there; install() now moves such a server here when the 3-way base proves it is a
// pure user addition (splitUserMcp), and takes the upstream file. Zero deps, pure except readUser.
import nodeFs from "node:fs";
import nodePath from "node:path";

export const USER_MCP_REL = ".playdreams/mcp-user.json";

/** The harness-owned files a user may have added servers to. */
export const isMcpFragment = (rel) =>
  /^\.playdreams\/(mcp-base\.json|engines\/[\w-]+\/mcp\.json)$/.test(
    String(rel).replaceAll("\\", "/"),
  );

/** The user file's servers ({} when absent). A present-but-broken file throws: never drop it silently. */
export function readUserServers(root, { fsLike = nodeFs } = {}) {
  const p = nodePath.join(root, USER_MCP_REL);
  if (!fsLike.existsSync(p)) return {};
  const v = JSON.parse(fsLike.readFileSync(p, "utf8"));
  const s = v?.mcpServers;
  if (!s || typeof s !== "object" || Array.isArray(s))
    throw new Error(`${USER_MCP_REL} must be { "mcpServers": { … } }`);
  return s;
}

/** composed + the user's servers, user last (a same-name user entry wins; `"<name>": null` removes it). */
export function overlayUserServers(composed, user = {}) {
  if (!Object.keys(user).length) return composed;
  const all = { ...(composed?.mcpServers ?? {}), ...user };
  for (const [name, entry] of Object.entries(user)) if (entry === null) delete all[name];
  return { ...composed, mcpServers: all };
}

const canon = (v) =>
  Array.isArray(v)
    ? v.map(canon)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canon(v[k])]),
        )
      : v;
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const parse = (t) => {
  try {
    const v = JSON.parse(t);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/**
 * ours = base + whole new servers, nothing else changed, and upstream (theirs) does not add a server
 * of the same name → { userServers } to move out; anything else → null (the normal merge decides).
 */
export function splitUserMcp({ ours, base, theirs }) {
  const [o, b, t] = [parse(ours), parse(base), parse(theirs)];
  if (!o || !b || !t) return null;
  const oS = o.mcpServers ?? {};
  const bS = b.mcpServers ?? {};
  const added = Object.keys(oS).filter((n) => !(n in bS));
  if (!added.length) return null;
  if (added.some((n) => n in (t.mcpServers ?? {}))) return null;
  const rest = { ...oS };
  for (const n of added) delete rest[n];
  if (!same({ ...o, mcpServers: rest }, b)) return null;
  return { userServers: Object.fromEntries(added.map((n) => [n, oS[n]])) };
}

/** The user file text after adding `servers`; null when a same-name entry there differs. */
export function mergeUserFile(existingText, servers) {
  const cur = existingText == null ? { mcpServers: {} } : parse(existingText);
  if (!cur) return null;
  const s = { ...(cur.mcpServers ?? {}) };
  for (const [n, e] of Object.entries(servers)) {
    if (n in s && !same(s[n], e)) return null;
    s[n] = e;
  }
  return `${JSON.stringify({ ...cur, mcpServers: s }, null, 2)}\n`;
}

// No base text in hand (the merge base's bytes are often not stored): rebuild it as ours minus the
// servers upstream does not have, and accept it only when its hash is a KNOWN base (the recorded
// one or a historical stock version) — the same proof the base text would give.
function rebuildBase(ours, theirs, baseHashes, hash) {
  const [o, t] = [parse(ours), parse(theirs)];
  if (!o || !t || !baseHashes.length) return null;
  const s = { ...(o.mcpServers ?? {}) };
  for (const n of Object.keys(s)) if (!(n in (t.mcpServers ?? {}))) delete s[n];
  let text = `${JSON.stringify({ ...o, mcpServers: s }, null, 2)}\n`;
  if (ours.includes("\r\n")) text = text.replaceAll("\n", "\r\n");
  return baseHashes.includes(hash(text)) ? text : null;
}

/** install()'s move: { userText, servers } to write, or null (not a pure addition / user-file clash). */
export function planUserMcpMove({
  fsLike = nodeFs,
  targetRoot,
  ours,
  base,
  theirs,
  baseHashes = [],
  hash,
}) {
  const b =
    typeof base === "string" ? base : rebuildBase(ours, theirs, baseHashes.filter(Boolean), hash);
  if (b == null) return null;
  const split = splitUserMcp({ ours, base: b, theirs });
  if (!split) return null;
  const p = nodePath.join(targetRoot, USER_MCP_REL);
  const userText = mergeUserFile(
    fsLike.existsSync(p) ? fsLike.readFileSync(p, "utf8") : null,
    split.userServers,
  );
  return userText ? { userText, servers: Object.keys(split.userServers) } : null;
}
