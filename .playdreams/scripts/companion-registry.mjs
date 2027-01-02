// .playdreams/scripts/companion-registry.mjs
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HARNESS_ROOT, STATE_DIR } from "./paths.mjs";

// The Companion registry: a machine-global map of {subdomain -> {port,pid,startedAt}}
// so a single always-on router can demux *-companion.<base domain> to whichever
// project's companion-serve is currently bound on 127.0.0.1. Defaults to the project's own
// gitignored state dir (PlayDreams never stores project data outside the project); a router that
// spans projects needs COMPANION_CLOUDFLARE_REGISTRY set to one shared path. Best-effort, low-concurrency:
// registration happens once per server start; writes are temp+rename to avoid
// partial reads.

export function registryPath(env = process.env, root = HARNESS_ROOT) {
  return env.COMPANION_CLOUDFLARE_REGISTRY ?? join(root, STATE_DIR, "companion-registry.json");
}

export function slugifySubdomain(name) {
  return (
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "companion"
  );
}

// The zone the flat companion hosts live under. Deployment-specific, so there is NO default:
// unset means remote hosting has no address yet (callers return null / a reason, never guess).
export function baseDomain(env = process.env) {
  const b = String(env.COMPANION_CLOUDFLARE_BASE_DOMAIN ?? "").trim();
  return b || null;
}

// The phone-reachable URL for this project: an explicit override, else derived
// from the subdomain + base domain. null when we can't know it yet.
export function publicUrl(env = process.env) {
  if (env.COMPANION_CLOUDFLARE_PUBLIC_URL) return env.COMPANION_CLOUDFLARE_PUBLIC_URL;
  const sub = env.COMPANION_CLOUDFLARE_SUBDOMAIN;
  // Flat naming: <sub>-companion.<root> — a single label under the zone, so the free
  // *.<zone> Universal SSL cert covers it (a 2-level *.companion.* would not).
  const base = baseDomain(env);
  return sub && base ? `https://${sub}-companion.${base}` : null;
}

/** The public hostnames of this project, as the router forwards them. Empty when none is set up. */
export function publicHosts(subdomain, env = process.env) {
  const base = baseDomain(env);
  const own = publicUrl(env);
  const hosts = [
    base && `${subdomain}-companion.${base}`,
    own && URL.canParse(own) && new URL(own).hostname,
  ];
  return [...new Set(hosts.filter(Boolean).map((h) => h.toLowerCase()))];
}

// Master switch for Cloudflare remote hosting. When false (the default) companion-serve
// serves locally only and skips registry registration — the COMPANION_CLOUDFLARE_* vars
// are only consulted when this is true.
export function cloudflareEnabled(env = process.env) {
  return /^(1|true|yes|on)$/i.test(String(env.COMPANION_CLOUDFLARE_ENABLED ?? ""));
}

export function readRegistry(path = registryPath()) {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

export function writeRegistry(reg, path = registryPath()) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(reg, null, 2));
  renameSync(tmp, path); // atomic-ish replace
}

export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  } // EPERM = exists but not ours
}

export function pruneDead(reg) {
  const out = {};
  for (const [sub, e] of Object.entries(reg)) if (pidAlive(e.pid)) out[sub] = e;
  return out;
}

export function register(
  subdomain,
  port,
  opts = {},
  path = registryPath(),
  now = () => new Date().toISOString(),
) {
  const reg = pruneDead(readRegistry(path));
  reg[subdomain] = { port, pid: opts.pid ?? process.pid, startedAt: now() };
  writeRegistry(reg, path);
  return reg[subdomain];
}

export function deregister(subdomain, path = registryPath()) {
  const reg = readRegistry(path);
  if (reg[subdomain]) {
    delete reg[subdomain];
    writeRegistry(reg, path);
  }
  return reg;
}

export function lookup(subdomain, path = registryPath()) {
  return readRegistry(path)[subdomain] ?? null;
}
