// .playdreams/scripts/companion-dns.mjs
import { existsSync } from "node:fs";
import { baseDomain } from "./companion-registry.mjs";
import { spawnSync } from "./lib/env-child.mjs";

// Best-effort: ensure this project's flat companion host has a DNS route to the
// shared cloudflared tunnel, so enabling COMPANION_CLOUDFLARE_ENABLED is ALL a
// project needs -- no manual `cloudflared tunnel route dns` per project. The
// machine-level tunnel + router + auth Worker (one-time Cloudflare setup,
// documented in the companion setup guide) are shared by every project; only the per-host
// CNAME is per-project, and this creates it idempotently. NEVER throws -- on any miss
// (cloudflared absent, not logged in, tunnel missing) it returns a reason the caller
// logs, and local serving is unaffected.

// null when COMPANION_CLOUDFLARE_BASE_DOMAIN is unset (no default zone).
export function companionHost(subdomain, env = process.env) {
  const base = baseDomain(env);
  return base ? `${subdomain}-companion.${base}` : null;
}

// Well-known Windows install locations, used only if cloudflared isn't on PATH.
const WELL_KNOWN = [
  "C:\\Program Files (x86)\\cloudflared\\cloudflared.exe",
  "C:\\Program Files\\cloudflared\\cloudflared.exe",
];

export function resolveCloudflared(env = process.env, exists = existsSync) {
  if (env.COMPANION_CLOUDFLARE_CLOUDFLARED) return env.COMPANION_CLOUDFLARE_CLOUDFLARED;
  for (const p of WELL_KNOWN) if (exists(p)) return p;
  return "cloudflared"; // rely on PATH
}

// Create-or-confirm the CNAME `<sub>-companion.<zone>` -> the tunnel. `run` is
// injectable for tests (spawnSync-shaped). Returns { ok, host, message }.
export function ensureDnsRoute({
  subdomain,
  env = process.env,
  run = spawnSync,
  exists = existsSync,
} = {}) {
  const host = companionHost(subdomain, env);
  if (!host) {
    return {
      ok: false,
      host,
      message: "COMPANION_CLOUDFLARE_BASE_DOMAIN is not set — no zone to route",
    };
  }
  const tunnel = env.COMPANION_CLOUDFLARE_TUNNEL ?? "companion";
  const bin = resolveCloudflared(env, exists);
  let r;
  try {
    r = run(bin, ["tunnel", "route", "dns", tunnel, host], { encoding: "utf8", timeout: 20000 });
  } catch (e) {
    return {
      ok: false,
      host,
      message: `could not run cloudflared (${e.code ?? e.message}); create it manually: cloudflared tunnel route dns ${tunnel} ${host}`,
    };
  }
  if (r?.error) {
    const msg =
      r.error.code === "ENOENT"
        ? "cloudflared not found — install it + run the one-time Cloudflare setup, or set COMPANION_CLOUDFLARE_CLOUDFLARED"
        : r.error.message;
    return { ok: false, host, message: msg };
  }
  const out = `${r?.stderr ?? ""}${r?.stdout ?? ""}`.trim();
  if (r?.status !== 0) {
    // A pre-existing record for the same host is success for our purposes.
    if (/already\s+(exists|configured)/i.test(out))
      return { ok: true, host, message: "route already present" };
    return { ok: false, host, message: out.split("\n").pop() || `cloudflared exited ${r?.status}` };
  }
  return { ok: true, host, message: "route ensured" };
}
