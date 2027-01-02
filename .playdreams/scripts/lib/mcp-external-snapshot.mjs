// mcp-external-snapshot — the read side of the mcp-external migration: which external packages a
// project's mcp-servers tree holds, the snapshot of each one's installed version and declared spec
// (taken BEFORE any managed file is copied), and the resolver-level validation of the seeded tree.
// File reads only; no spawn, no network.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolve, resolveExternal } from "./local-pkg.mjs";
import { EXTERNAL, EXTERNAL_DIR, LEGACY_DIR, readJson } from "./mcp-external.mjs";

const J = (root, rel) => nodePath.join(root, rel);
const EXACT = /^\d+\.\d+\.\d+(?:[-+][\w.+-]*)?$/;
const NON_REGISTRY = /^(file:|link:|git[+:]|https?:|github:)/;
const fwd = (p) => p.replaceAll("\\", "/");

/** A `file:`/`link:` spec relative to `fromDir`, rewritten relative to `toDir`. Others unchanged. */
export function rebaseSpec(spec, fromDir, toDir) {
  const m = /^(file:|link:)(.+)$/.exec(String(spec ?? ""));
  if (!m || nodePath.isAbsolute(m[2])) return spec;
  return `${m[1]}${fwd(nodePath.relative(toDir, nodePath.resolve(fromDir, m[2])))}`;
}

/** Which external packages the project's mcp-servers tree declares or has installed. */
export function legacyPackages(root, fs = nodeFs) {
  const tree = J(root, LEGACY_DIR);
  const deps = readJson(fs, nodePath.join(tree, "package.json"))?.dependencies ?? {};
  return EXTERNAL.map((e) => e.pkg).filter(
    (p) => p in deps || resolve(p, null, { tree, fs }) !== null,
  );
}

/**
 * Per external package the old tree holds: installed, locked, declared, the spec to carry over, its
 * source, the bridge spec. Only what the project already had moves: a package the old tree lacks is
 * never seeded from a shipped pin, and a global CLI stays global (never copied into the tree).
 */
export function snapshot(root, _sourceRoot, fs = nodeFs) {
  const tree = J(root, LEGACY_DIR);
  const ext = J(root, EXTERNAL_DIR);
  const pj = readJson(fs, nodePath.join(tree, "package.json")) ?? {};
  const lock = readJson(fs, nodePath.join(tree, "package-lock.json")) ?? {};
  const out = {};
  for (const { pkg } of EXTERNAL) {
    const installed = resolve(pkg, null, { tree, fs })?.version ?? null;
    const locked = lock.packages?.[`node_modules/${pkg}`]?.version ?? null;
    const declared = pj.dependencies?.[pkg] ?? null;
    let spec = null;
    let source = null;
    if (declared && NON_REGISTRY.test(declared))
      [spec, source] = [rebaseSpec(declared, tree, ext), "declared"];
    else if (installed) [spec, source] = [installed, "installed"];
    else if (locked) [spec, source] = [locked, "locked"];
    else if (declared) [spec, source] = [declared, "declared"];
    if (!spec) continue;
    const bridgeSpec = declared ? (lock.packages?.[""]?.dependencies?.[pkg] ?? declared) : null;
    // What the destination install is verified against BEFORE any package script runs: the old
    // lock's integrity, when the lock describes the version being carried over.
    const lockEntry = lock.packages?.[`node_modules/${pkg}`];
    const version = installed ?? locked ?? (EXACT.test(String(spec)) ? spec : null);
    const integrity =
      version && lockEntry?.version === version && typeof lockEntry.integrity === "string"
        ? lockEntry.integrity
        : null;
    out[pkg] = { installed, locked, declared, spec, source, bridgeSpec, version, integrity };
  }
  return out;
}

// The version the seeded tree must resolve to: what was installed, else an exact spec.
const expected = (s) => s.installed ?? (EXACT.test(String(s.spec)) ? s.spec : null);

/** Resolver-level validation of the seeded tree; `probe(root, pkg, hit)` is the Stage 3 hook. */
export function validateTree(root, snap, { fs = nodeFs, probe = null } = {}) {
  const bad = [];
  for (const [pkg, s] of Object.entries(snap)) {
    if (s.carry === false) continue; // satisfied elsewhere, or left for tool-currency.mjs install
    const bin = EXTERNAL.find((e) => e.pkg === pkg)?.bin;
    const hit = resolveExternal(pkg, bin, { root, fs });
    const want = expected(s);
    if (!hit?.entry || !fs.existsSync(hit.entry)) bad.push(`${pkg}: no entry in mcp-external`);
    else if (want && hit.version !== want)
      bad.push(`${pkg}: ${hit.version} installed, ${want} expected`);
    else if (probe) {
      const p = probe(root, pkg, hit);
      if (p && !p.ok) bad.push(`${pkg}: ${p.reason ?? "probe failed"}`);
    }
  }
  return { ok: bad.length === 0, bad };
}
