// tool-plan — exact pinning at approval (§2.1). `resolvePlan` fetches the package document from the
// registry (registry.npmjs.org / OpenUPM — fetch, never `npm view`), re-applies the policy and the
// release age to it, and pins the recommended target to ONE exact version with its registry
// `dist.integrity` and publish date. The plan is saved as var/tool-currency/plans/<plan-id>.json and
// expires after 24 h; `apply <plan-id>` installs exactly that version and never re-resolves.

import { randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { assess, loadPolicy, osName, recommendTarget } from "../tool-compat.mjs";
import { getJson, versionsFromPackument } from "../tool-refresh-jobs.mjs";
import { toolById } from "../tool-registry.mjs";
import { compareParsed, parseVersion } from "../tool-versions.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import {
  isRelease,
  pinRelease,
  RELEASE_HEADERS,
  releaseDoc,
  releasesUrl,
} from "./tool-release.mjs";
import { TOOL_CURRENCY_DIR } from "./update-lock.mjs";

export const PLANS_DIR = `${TOOL_CURRENCY_DIR}/plans`;
export const PLAN_TTL_MS = 24 * 3_600_000;
/** The classes `apply` can install. Everything else stays guided (plan prints steps only). */
export const APPLY_CLASSES = new Set(["npm-mcp", "npm-cli", "web-dep", "upm"]);
const PLAN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const enc = (pkg) => String(pkg).replace("/", "%2f");

/** The registry document URL for a tool's latest source, or null (guided-only sources). */
export function packumentUrl(tool) {
  const s = tool?.latest;
  if (isRelease(tool)) return releasesUrl(tool);
  if (s?.source === "npm") return `https://registry.npmjs.org/${enc(s.pkg)}`;
  if (s?.source === "openupm") return `https://package.openupm.com/${s.pkg}`;
  return null;
}

/** { version, integrity, shasum, tarball, publishedAt } for one exact version of a packument, or null. */
export function pinFromPackument(doc, version) {
  const v = doc?.versions?.[version];
  if (!v) return null;
  return {
    version,
    integrity: typeof v.dist?.integrity === "string" ? v.dist.integrity : null,
    shasum: typeof v.dist?.shasum === "string" ? v.dist.shasum : null,
    tarball: typeof v.dist?.tarball === "string" ? v.dist.tarball : null,
    publishedAt: typeof doc.time?.[version] === "string" ? doc.time[version] : null,
  };
}

/** A tool's registry document; a release tool's GitHub releases become an npm-shaped one. */
export async function fetchDoc(tool, { fetchFn = globalThis.fetch, timeoutMs } = {}) {
  if (!isRelease(tool)) return getJson(packumentUrl(tool), { fetchFn, timeoutMs });
  const list = await getJson(releasesUrl(tool), { fetchFn, timeoutMs, headers: RELEASE_HEADERS });
  return releaseDoc(tool, list);
}

/** An exact pin from either source (a release tarball is downloaded and digest-checked). */
export async function pinFor(tool, doc, version, { fetchFn } = {}) {
  return isRelease(tool) ? pinRelease(doc, version, { fetchFn }) : pinFromPackument(doc, version);
}

const policyEntry = (policy, id) =>
  policy?.tools?.[id] ?? { verified: [], knownBad: [], pairs: [] };

/**
 * Resolve `item` (an assessAll() item) to a plan, or { error } — never throws.
 * `fetchFn` is injectable; tests never touch the network.
 */
export async function resolvePlan(
  root,
  item,
  { fetchFn = globalThis.fetch, now = Date.now(), os = osName(), fs = nodeFs, timeoutMs } = {},
) {
  const tool = toolById(item?.id);
  if (!tool) return { error: `unknown tool ${item?.id}` };
  const url = packumentUrl(tool);
  if (!url) return { error: `${tool.name} has no registry source` };
  if (!item.installed || !parseVersion(tool.parser, item.installed))
    return { error: `${tool.name}: no readable installed version to update from` };
  let doc;
  try {
    doc = await fetchDoc(tool, { fetchFn, timeoutMs });
  } catch (e) {
    return { error: `registry unreachable (${e.message}): no exact version and integrity to pin` };
  }
  const policy = loadPolicy(root, { fs });
  const versions = versionsFromPackument(doc, tool.parser);
  const v = assess({ id: item.id, version: item.installed }, { policy, latest: versions, os, now });
  if (!v.recommended) return { error: "no upstream version passes the policy and the release age" };
  if (v.recommended === item.installed) return { current: true, version: item.installed };
  // Never a downgrade: an offer older than what is installed is refused (min/knownBad are info).
  const rp = parseVersion(tool.parser, v.recommended);
  if (compareParsed(tool.parser, rp, parseVersion(tool.parser, item.installed)) < 0)
    return { current: true, version: item.installed };
  let pin;
  try {
    pin = await pinFor(tool, doc, v.recommended, { fetchFn });
  } catch (e) {
    return { error: `cannot pin ${v.recommended}: ${e.message}` };
  }
  if (!pin) return { error: `the registry document lists no ${v.recommended}` };
  const plan = {
    schema: 1,
    tool: item.id,
    key: item.key,
    name: tool.name,
    class: tool.class,
    pkg: tool.pkg,
    bin: tool.bin ?? null,
    global: !!tool.global,
    where: item.where ?? null,
    from: item.installed,
    ...pin,
    verified: !!v.recommendedVerified,
    bump: v.bump ?? null,
    os,
  };
  if (item.id === "unity-plugin") {
    const cli = await pairedCli(plan.version, { fetchFn, now, os, policy, timeoutMs });
    if (cli.error) return { error: `paired unity-mcp-cli: ${cli.error}` };
    plan.cli = cli;
  }
  return { plan };
}

/** The unity-mcp-cli target paired with plugin `version` (same major, policy + release age). */
async function pairedCli(version, { fetchFn, now, os, policy, timeoutMs }) {
  const t = toolById("unity-mcp-cli");
  let doc;
  try {
    doc = await getJson(packumentUrl(t), { fetchFn, timeoutMs });
  } catch (e) {
    return { error: `registry unreachable (${e.message})` };
  }
  const major = String(version).split(".")[0];
  const same = versionsFromPackument(doc, t.parser).filter(
    (c) => String(c.version).split(".")[0] === String(major),
  );
  const rec = recommendTarget(t, policyEntry(policy, "unity-mcp-cli"), same, {
    os,
    now,
    defaults: policy?.defaults,
  });
  if (!rec) return { error: `no ${major}.x version passes the policy and the release age` };
  return { tool: "unity-mcp-cli", pkg: t.pkg, bin: t.bin, ...pinFromPackument(doc, rec.version) };
}

export const planPath = (root, id) => nodePath.join(root, PLANS_DIR, `${id}.json`);

/** Save with a fresh id and a 24 h expiry. Returns the stored plan. */
export function savePlan(root, plan, { now = Date.now(), fs = nodeFs } = {}) {
  const id = `${String(plan.tool).replace(/[^A-Za-z0-9]+/g, "-")}-${plan.version}-${randomBytes(3).toString("hex")}`;
  const stored = {
    ...plan,
    id,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + PLAN_TTL_MS).toISOString(),
  };
  writeJson(fs, planPath(root, id), stored);
  return stored;
}

/** { plan } or { error } for `apply`: a bad id, a missing, malformed or expired plan is refused. */
export function loadPlan(root, id, { now = Date.now(), fs = nodeFs } = {}) {
  if (!PLAN_ID.test(String(id ?? ""))) return { error: `"${id}" is not a plan id` };
  const plan = readJson(fs, planPath(root, id));
  if (!plan) return { error: `no plan ${id} — run: tool-currency.mjs plan <tool>` };
  if (plan.id !== id || !plan.tool || !plan.version || !APPLY_CLASSES.has(plan.class))
    return { error: `plan ${id} is malformed` };
  if (!(Date.parse(plan.expiresAt) > now))
    return {
      error: `plan ${id} expired at ${plan.expiresAt} — plans last 24 h; run plan again`,
      expired: true,
    };
  return { plan };
}
