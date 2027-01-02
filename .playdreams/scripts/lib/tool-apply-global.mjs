// tool-apply-global — the GLOBAL `npm-cli` class (codex) of the offered update (§2.6).
//   verify    download the plan's exact tarball and check its sha512 against the plan BEFORE npm
//             sees it (fail closed: no tarball URL or integrity → failed, never kept)
//   install   npm install -g <that verified tarball> with cwd = the OS temp dir (never inside a project, so
//             npm never walks into a parent workspace), never npx
//   check     `<bin> --version` prints the planned version; the used surface appears in `--help`;
//             the integrity npm recorded in the global hidden lockfile equals the plan's
//   rollback  reinstall the recorded previous version — that needs the network and can fail
//             offline, which is reported as rollback-failed with the manual steps
// A global CLI is resolved on every call, so a checked install is `kept`.
import { createHash, randomBytes } from "node:crypto";
import nodeFs from "node:fs";
import os from "node:os";
import nodePath from "node:path";
import { toolById } from "../tool-registry.mjs";
import { spawnSyncCmd } from "./env-child.mjs";
import { readJson, runNpm } from "./mcp-external.mjs";
import { projectTempFile } from "./project-tmp.mjs";
import { capabilityFailure } from "./tool-apply-npm.mjs";
import { conclude, enter } from "./tool-txn.mjs";

const lastLine = (s) =>
  String(s ?? "")
    .trim()
    .split(/\r?\n/)
    .at(-1) ?? "";

/** `<bin> <args>` through env-child's PATH resolution (never a shell, never the cwd). */
function runBin(bin, args, { env, cwd }) {
  const r = spawnSyncCmd(bin, args, {
    encoding: "utf8",
    timeout: 60_000,
    windowsHide: true,
    cwd,
    ...(env ? { env } : {}),
  });
  return { ok: r.status === 0 && !r.error, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The used surface: each `cliHelp` entry's args print every expected token. */
export function globalSurface(tool, version, { env, cwd } = {}) {
  const v = runBin(tool.bin, ["--version"], { env, cwd });
  if (!v.out.includes(version))
    return {
      ok: false,
      failedCheck: "cli:version",
      reason: `${tool.bin} --version prints "${lastLine(v.out)}", not ${version}`,
    };
  for (const h of tool.surface?.cliHelp ?? []) {
    const r = runBin(tool.bin, h.args, { env, cwd });
    const missing = h.expect.filter((t) => !r.out.includes(t));
    if (missing.length)
      return {
        ok: false,
        failedCheck: "cli:surface",
        reason: `${tool.bin} ${h.args.join(" ")} no longer lists ${missing.join(", ")}`,
      };
  }
  return { ok: true };
}

/** The integrity npm recorded for a global package: <npm root -g>/.package-lock.json. */
export function globalIntegrity(pkg, { npm = runNpm, env } = {}) {
  const r = npm(["root", "-g"], { cwd: os.tmpdir(), ...(env ? { env } : {}) });
  const dir = r.ok ? lastLine(r.output) : null;
  if (!dir) return { known: false };
  const lock = readJson(nodeFs, nodePath.join(dir, ".package-lock.json"));
  const integrity = lock?.packages?.[`node_modules/${pkg}`]?.integrity ?? null;
  return integrity ? { known: true, integrity } : { known: false };
}

export const globalManualSteps = (j) => [
  `From a folder outside any project, run: npm install -g ${j.pkg}@${j.from}`,
  `Check: ${toolById(j.tool)?.bin ?? j.pkg} --version prints ${j.from}`,
];

function reinstallPrevious(root, j, { npm, env, fs }) {
  enter(root, j, "rolling-back", {}, { fs });
  const tool = toolById(j.tool);
  if (!j.from)
    return conclude(
      root,
      j,
      "rollback-failed",
      { reason: "no previous version recorded", manual: globalManualSteps(j) },
      { fs },
    );
  const r = npm(["install", "-g", `${j.pkg}@${j.from}`, "--no-audit", "--no-fund"], {
    cwd: os.tmpdir(),
    ...(env ? { env } : {}),
  });
  const v = r.ok ? runBin(tool.bin, ["--version"], { env, cwd: root }) : { out: "" };
  if (!r.ok || !v.out.includes(j.from))
    return conclude(
      root,
      j,
      "rollback-failed",
      {
        reason: r.ok
          ? `${tool.bin} --version does not print ${j.from} after the reinstall`
          : `reinstalling ${j.from} failed (it needs the network): ${lastLine(r.output)}`,
        manual: globalManualSteps(j),
      },
      { fs },
    );
  return conclude(root, j, "rolled-back", {}, { fs });
}

/** apply for a global npm-cli. `env` (tests: an isolated npm prefix + PATH) passes to npm and the bin. */
/**
 * Download the plan's exact tarball and check its sha512 SRI against the plan BEFORE npm sees it.
 * { ok, path } (a temp file) or { ok:false, failedCheck, reason }. No integrity → never verified.
 */
export async function fetchVerified(plan, { fetchFn = globalThis.fetch } = {}) {
  if (!plan.tarball || !String(plan.integrity ?? "").startsWith("sha512-"))
    return {
      ok: false,
      failedCheck: "integrity",
      reason: "the plan has no tarball URL or sha512 integrity to verify",
    };
  let buf;
  try {
    const res = await fetchFn(plan.tarball, {
      headers: { "User-Agent": "playdreams-harness-tool-currency" },
    });
    if (!res?.ok) throw new Error(`HTTP ${res?.status}`);
    buf = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    return { ok: false, failedCheck: "download", reason: `tarball download failed: ${e.message}` };
  }
  const got = `sha512-${createHash("sha512").update(buf).digest("base64")}`;
  if (got !== plan.integrity)
    return {
      ok: false,
      failedCheck: "integrity",
      reason: `tarball integrity ${got} differs from the plan's ${plan.integrity}`,
    };
  const path = projectTempFile(`pd-tool-${process.pid}-${randomBytes(4).toString("hex")}.tgz`);
  nodeFs.writeFileSync(path, buf);
  return { ok: true, path };
}

/**
 * apply for a global npm-cli: the tarball is verified against the plan first, then installed from
 * that verified file. `env` (tests: an isolated npm prefix + PATH) passes to npm and the bin.
 */
export async function applyGlobal(root, plan, j, opts = {}) {
  const { fs = nodeFs, npm = runNpm, env, fetchFn } = opts;
  const tool = toolById(plan.tool);
  enter(root, j, "verifying", {}, { fs });
  const pre = await fetchVerified(plan, { fetchFn });
  if (!pre.ok)
    return conclude(
      root,
      j,
      "failed",
      { failedCheck: pre.failedCheck, reason: pre.reason },
      { fs },
    );
  enter(root, j, "installing", {}, { fs });
  let r;
  try {
    r = npm(["install", "-g", pre.path, "--no-audit", "--no-fund"], {
      cwd: os.tmpdir(),
      ...(env ? { env } : {}),
    });
  } finally {
    fs.rmSync(pre.path, { force: true });
  }
  if (!r.ok) {
    // npm leaves the old global in place when an install fails before it reifies; confirm it.
    const still = j.from
      ? runBin(tool.bin, ["--version"], { env, cwd: root }).out.includes(j.from)
      : false;
    if (still)
      return conclude(
        root,
        j,
        "failed",
        { failedCheck: "install", reason: `npm install -g failed: ${lastLine(r.output)}` },
        { fs },
      );
    j.failedCheck = "install";
    return reinstallPrevious(root, j, { npm, env, fs });
  }
  enter(root, j, "checking", {}, { fs });
  const s = globalSurface(tool, plan.version, { env, cwd: root });
  const gi = s.ok ? globalIntegrity(plan.pkg, { npm, env }) : null;
  let bad = s.ok ? null : s;
  if (!bad && gi.known && gi.integrity !== plan.integrity)
    bad = {
      failedCheck: "integrity",
      reason: `integrity mismatch: global lock ${gi.integrity}, plan ${plan.integrity ?? "none"}`,
    };
  if (bad) {
    if (bad.failedCheck?.startsWith("cli:"))
      capabilityFailure(root, {
        tool: plan.tool,
        version: plan.version,
        capability: bad.failedCheck,
      });
    Object.assign(j, { failedCheck: bad.failedCheck, reason: bad.reason });
    return reinstallPrevious(root, j, { npm, env, fs });
  }
  return conclude(
    root,
    j,
    "kept",
    { integrityVerified: gi.known ? "tarball+global-lock" : "tarball" },
    { fs },
  );
}

/** recover: an interrupted global install is undone by reinstalling the previous version. */
export function recoverGlobal(root, j, opts = {}) {
  const { fs = nodeFs, npm = runNpm, env } = opts;
  if (j.state === "started" || j.state === "verifying")
    return conclude(
      root,
      j,
      "failed",
      { failedCheck: "interrupted", reason: "interrupted before the install" },
      { fs },
    );
  const tool = toolById(j.tool);
  if (j.state === "checking" && globalSurface(tool, j.to, { env, cwd: root }).ok)
    return conclude(root, j, "kept", {}, { fs });
  return reinstallPrevious(root, j, { npm, env, fs });
}
