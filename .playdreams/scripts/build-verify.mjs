#!/usr/bin/env node
// build-verify — no distribution build ships with failing feature checks or unresolved accepted work,
// and every build records exactly what it was verified against.
//
//   node .playdreams/scripts/build-verify.mjs check [--version <v>] [--project <dir>] [--root <dir>] [--json]
//   node .playdreams/scripts/build-verify.mjs show --artifact <path> [--root <dir>]
//
// export-android.mjs and export-ios.mjs call preExport() before the Godot export and postExport()
// after it. A DISTRIBUTION build is a release-mode AAB, or the iOS export (always release-mode, the
// IPA's source); every other build is DIAGNOSTIC — never blocked, always labelled. preExport runs the
// verification (lib/build-verify-core.mjs) on a snapshot of the game dir (lib/build-snapshot.mjs); a
// distribution build that fails is REFUSED before Godot starts and the refusal is recorded.
// postExport re-snapshots (the digest must not have moved during the export), hashes the artifact
// and appends the record to <main checkout>/.playdreams/var/state/build-verify.jsonl under the lock.
// release-policy.mjs's `featureVerify` row then requires that record (label `distribution`) for the
// artifact's sha256; slack-deliver.mjs prefixes a delivery of a failing build with DIAGNOSTIC BUILD.
// `check` runs the same verification without exporting or recording (exit 0 pass · 1 fail).
// Godot only: Unity has no harness export path and web is never exported here.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { resolveProjectEngine } from "./game-dir.mjs";
import { artifactSha, postExport, preExport, TAG } from "./lib/build-verify-run.mjs";
import { buildRecordForArtifact, readBuildRecords } from "./lib/build-verify-store.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { harnessRoot } from "./lib/repo-root.mjs";
import { EXIT } from "./verdict.mjs";

export {
  artifactSha,
  postExport,
  preExport,
  summary,
  verifiedExport,
} from "./lib/build-verify-run.mjs";

/** The version label of export preset `name` (version/name, else application/short_version). */
export function presetVersion(presetsText, name) {
  const blocks = String(presetsText ?? "").split(/^(?=\[preset\.)/m);
  const head = blocks.find(
    (b) => /^\[preset\.\d+\]/.test(b) && b.includes(`name=${JSON.stringify(name)}`),
  );
  const n = head?.match(/^\[preset\.(\d+)\]/)?.[1];
  const opts = n != null ? blocks.find((b) => b.startsWith(`[preset.${n}.options]`)) : null;
  const m = opts?.match(/^(?:version\/name|application\/short_version)="([^"\n]{1,40})"/m);
  return m ? m[1] : null;
}

/**
 * The export scripts' hook. Verifies before Godot runs and returns { refused, post(artifact) }.
 * A verifier ERROR refuses a distribution build (fail-closed) and only warns on a diagnostic one.
 */
export async function exportGate(o) {
  const { log = console.log, err = console.error } = o;
  const root = harnessRoot(o.repoRoot);
  const engine = resolveProjectEngine(root) ?? "godot";
  const skip = { refused: false, post: () => ({ blocked: false, record: null }) };
  if (engine !== "godot") {
    log(`${TAG} not run: ${engine} has no feature-check runner (Godot only)`);
    return skip;
  }
  let release = o.release ?? null;
  try {
    release ??= presetVersion(
      readFileSync(join(o.project, "export_presets.cfg"), "utf8"),
      o.preset,
    );
  } catch {}
  let pre;
  try {
    pre = await preExport({ ...o, root, projectDir: o.project, release, deps: o.deps });
  } catch (e) {
    (o.distribution ? err : log)(`${TAG} verifier errored: ${String(e?.message ?? e)}`);
    return o.distribution ? { refused: true, post: null } : skip;
  }
  for (const l of pre.lines) (pre.refused ? err : log)(l);
  if (pre.refused) return { refused: true, post: null };
  return {
    refused: false,
    post: (artifactPath) => {
      try {
        const r = postExport(pre.state, { artifactPath });
        for (const l of r.lines) (r.blocked ? err : log)(l);
        return r;
      } catch (e) {
        (o.distribution ? err : log)(
          `${TAG} post-export verify errored: ${String(e?.message ?? e)}`,
        );
        return { blocked: !!o.distribution, record: null };
      }
    },
  };
}

/** export-ios: always a distribution build (the IPA's source); the release is the short version. */
export const iosGate = (repoRoot, project, preset, shortVersion) =>
  exportGate({ repoRoot, project, preset, release: shortVersion ?? null, distribution: true });

function parse(argv) {
  const [cmd, ...rest] = argv;
  const f = {};
  for (let i = 0; i < rest.length; i++) {
    const k = rest[i];
    if (k === "--json") f.json = true;
    else if (["--version", "--project", "--root", "--artifact"].includes(k) && i + 1 < rest.length)
      f[k.slice(2)] = rest[++i];
    else throw new Error(`unexpected argument ${k}`);
  }
  return { cmd, f };
}

export async function run(argv, { cwd = process.cwd(), deps } = {}) {
  let p;
  try {
    p = parse(argv);
  } catch (e) {
    return { code: EXIT.fail, out: "", err: `${TAG} ${e.message}` };
  }
  const root = harnessRoot(p.f.root ?? cwd);
  if (p.cmd === "show") {
    if (!p.f.artifact) return { code: EXIT.fail, out: "", err: `${TAG} show needs --artifact` };
    const r = buildRecordForArtifact(readBuildRecords(root), artifactSha(p.f.artifact));
    if (!r) return { code: EXIT.absent, out: "", err: `${TAG} no build record for that artifact` };
    return { code: EXIT.pass, out: JSON.stringify(r, null, 2), err: "" };
  }
  if (p.cmd !== "check")
    return {
      code: EXIT.fail,
      out: "",
      err: `${TAG} usage: build-verify.mjs check|show (see header)`,
    };
  if (!deps) loadEnvInto(root); // GODOT_BIN for the check runner (project .env + publisher file)
  const pre = await preExport({
    root,
    projectDir: p.f.project ? resolve(p.f.project) : undefined,
    distribution: false,
    release: p.f.version ?? null,
    deps,
  });
  const body = pre.state.body;
  const out = p.f.json ? JSON.stringify(body, null, 2) : pre.lines.join("\n");
  return { code: body.ok ? EXIT.pass : EXIT.fail, out, err: "" };
}

if (isEntrypoint(import.meta.url)) {
  const r = await run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
