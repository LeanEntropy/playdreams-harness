// Support for the hosted forwarder: the upstreams file, the harness version stamped on a cached
// list, the pinned catalogue (for drift), the PD key getter and the result shapes. Hosted text goes
// back to the model inside { untrusted: { source, text } }, the text split into fields of at most
// 2,000 characters so nothing is dropped. No message here ever carries the key.
// Destination pin (plan §10): the PD key goes only to a canonical PlayDreams origin. An upstream
// outside that list gets its own credential, named in hosted-upstreams.json as
// `"auth": {"env": "MY_UPSTREAM_TOKEN"}` and set by the user, or none at all.
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveEnv } from "../lib/env-layers.mjs";
import { isPdKey, keyFilePath, PD_KEY_VAR } from "../lib/pd-key-file.mjs";
import { resolvePdKey } from "../lib/pd-key-resolve.mjs";
import { isPdOrigin } from "../lib/pd-origins.mjs";
import { UNIFIED_GROUPS } from "../lib/pd-tool-names.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const UPSTREAMS_REL = ".playdreams/scripts/playdreams-mcp/hosted-upstreams.json";
export const HOSTED_GROUPS = Object.freeze(["gdk", "assets", "templates"]);
export const UNTRUSTED_FIELD_MAX = 2000;
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\//;
const AUTH_ENV_RE = /^[A-Z][A-Z0-9_]{0,63}$/;
export const PD_HELPER = `node .playdreams/scripts/mcp-headers.mjs --token ${PD_KEY_VAR}`;

/** A custom upstream's own credential var, or null (bad name, the PD key var, or none given). */
export function authEnvOf(u) {
  const name = u?.auth?.env;
  return typeof name === "string" && AUTH_ENV_RE.test(name) && name !== PD_KEY_VAR ? name : null;
}

/**
 * The project's upstreams (`{ group, server, url, auth? }`), read from the project root so a project
 * without the file (every test project) makes no network request. Kept: a hosted group, its own
 * server name, an https URL (plain http only on loopback), and a valid `auth.env` name.
 */
export function readUpstreams(root) {
  let list = [];
  try {
    list = JSON.parse(readFileSync(join(root, UPSTREAMS_REL), "utf8"))?.upstreams ?? [];
  } catch {
    return [];
  }
  const seen = new Set();
  return (Array.isArray(list) ? list : [])
    .filter((u) => {
      const ok =
        HOSTED_GROUPS.includes(u?.group) &&
        UNIFIED_GROUPS[u.group] === u.server &&
        typeof u.url === "string" &&
        (u.url.startsWith("https://") || LOOPBACK.test(u.url)) &&
        !seen.has(u.group);
      if (ok) seen.add(u.group);
      return ok;
    })
    .map(({ group, server, url, ...rest }) => {
      const env = authEnvOf(rest);
      return env ? { group, server, url, auth: { env } } : { group, server, url };
    });
}

/**
 * `server`'s upstream as an HTTP MCP entry, or null. The PD-key headers helper only on a canonical
 * URL; a custom upstream gets a helper for its own `auth.env` credential, or no helper.
 */
export function hostedServerEntry(root, server) {
  const u = readUpstreams(root).find((x) => x.server === server);
  if (!u) return null;
  if (isPdOrigin(u.url)) return { type: "http", url: u.url, headersHelper: PD_HELPER };
  const own = authEnvOf(u);
  if (!own) return { type: "http", url: u.url };
  return {
    type: "http",
    url: u.url,
    headersHelper: `node .playdreams/scripts/mcp-headers.mjs --token ${own}`,
  };
}

/**
 * The credential getter for one upstream: the PD key getter on a canonical URL; otherwise the
 * upstream's own `auth.env` value from the project env layers (re-read after `ttlMs`), never a
 * PD-shaped value; else always null.
 */
export function upstreamKeyGetter(
  root,
  u,
  getPdKey,
  { osEnv = process.env, ttlMs = 60_000, now = Date.now } = {},
) {
  if (isPdOrigin(u?.url)) return getPdKey;
  const name = authEnvOf(u);
  if (!name) return () => null;
  let at = -Infinity;
  let value = null;
  return () => {
    if (now() - at > ttlMs) {
      at = now();
      try {
        const v = resolveEnv({ root, osEnv, warn: () => {} }).env[name];
        value = typeof v === "string" && v && !isPdKey(v) ? v : null;
      } catch {
        value = null;
      }
    }
    return value;
  };
}

export function readHarnessVersion(root) {
  for (const [rel, key] of [
    [".playdreams/template-manifest.json", "templateVersion"],
    [".playdreams/harness-version.json", "version"],
  ]) {
    try {
      const v = JSON.parse(readFileSync(join(root, rel), "utf8"))?.[key];
      if (typeof v === "string" && v) return v;
    } catch {}
  }
  return "";
}

export function pinnedHosted() {
  try {
    const { tools = [] } = JSON.parse(readFileSync(join(HERE, "pinned-catalogue.json"), "utf8"));
    return tools;
  } catch {
    return [];
  }
}

/** A live group's drift from the pinned catalogue: { added, removed } unified names, sorted. */
export function hostedDrift(group, liveDefs, pinned) {
  const live = new Set(liveDefs.map((d) => d.name));
  const pin = new Set(pinned.map((t) => t.name).filter((n) => n.startsWith(`${group}_`)));
  return {
    added: [...live].filter((n) => !pin.has(n)).sort(),
    removed: [...pin].filter((n) => !live.has(n)).sort(),
  };
}

export const cap = (s) => {
  const t = String(s ?? "");
  return t.length > UNTRUSTED_FIELD_MAX ? `${t.slice(0, UNTRUSTED_FIELD_MAX - 1)}…` : t;
};
function chunks(s) {
  if (s.length <= UNTRUSTED_FIELD_MAX) return s;
  const out = [];
  for (let i = 0; i < s.length; i += UNTRUSTED_FIELD_MAX)
    out.push(s.slice(i, i + UNTRUSTED_FIELD_MAX));
  return out;
}
const untrusted = (source, text) => ({
  type: "text",
  text: JSON.stringify({ untrusted: { source, text: chunks(String(text ?? "")) } }),
});

/** A hosted result with every text block wrapped as untrusted; images and links pass through. */
export function wrapResult(result, source) {
  const content = (Array.isArray(result?.content) ? result.content : []).map((c) =>
    c?.type === "text" ? untrusted(source, c.text) : c,
  );
  return result?.isError ? { content, isError: true } : { content };
}

export const textOf = (r) =>
  (Array.isArray(r?.content) ? r.content : [])
    .filter((c) => c?.type === "text")
    .map((c) => String(c.text ?? ""))
    .join("\n");
export function isUnavailable(r) {
  if (!r?.isError) return false;
  try {
    return /^(content_)?unavailable$/.test(JSON.parse(textOf(r))?.error ?? "");
  } catch {
    return false;
  }
}
/** A cached result served while the upstream is down, marked stale with its fetch time. */
export function staleResult(hit, server, tool) {
  const stale = wrapResult(hit.result, `${server}/${tool}`);
  stale.content.unshift({
    type: "text",
    text: `[stale] ${server} is unreachable; this is the cached result from ${hit.fetchedAt}.`,
  });
  stale._meta = { "playdreams/stale": true, "playdreams/fetchedAt": hit.fetchedAt };
  return stale;
}

/** One group's pd_status upstream row. */
export const statusRow = (st, drift) => ({
  group: st.u.group,
  server: st.u.server,
  state: st.state,
  source: st.source,
  tools: st.tools.length,
  listedAt: st.listedAt ? new Date(st.listedAt).toISOString() : null,
  error: st.error,
  drift,
});

export const errorResult = (text) => ({ content: [{ type: "text", text }], isError: true });
/** `r` with one more text line (a copy; images, _meta and isError kept). */
export const withLine = (r, line) =>
  line ? { ...r, content: [...(r?.content ?? []), { type: "text", text: line }] } : r;
export const authResult = (server, refused, reason) =>
  errorResult(
    reason
      ? `The hosted ${server} service refused this call (${reason}). Run \`node .playdreams/scripts/pd-key.mjs status\` for the key's state.`
      : refused
        ? `The hosted ${server} service refused the PlayDreams key (${refused}). Check PLAYDREAMS_MCP_TOKEN: run \`node .playdreams/scripts/pd-key.mjs status\` to see where it resolves from.`
        : `No PlayDreams key resolved for the hosted ${server} tools. Set PLAYDREAMS_MCP_TOKEN; run \`node .playdreams/scripts/pd-key.mjs status\` to see where it resolves from.`,
  );

/**
 * A memoised PD key getter, re-resolved when the key file's mtime (one statSync per call) or the
 * OS env value changes, so a fresh sign-in or trial reaches the running server at once.
 */
export function pdKeyGetter(
  root,
  { osEnv = process.env, keyFile = keyFilePath({ env: osEnv }) } = {},
) {
  let sig = null;
  let key = null;
  return () => {
    let mtime = "none";
    try {
      mtime = String(statSync(keyFile).mtimeMs);
    } catch {}
    const next = `${mtime}|${osEnv[PD_KEY_VAR] ?? ""}`;
    if (next !== sig) {
      sig = next;
      try {
        key = resolvePdKey({ root, osEnv, keyFile }).key ?? null;
      } catch {
        key = null;
      }
    }
    return key;
  };
}
