#!/usr/bin/env node
// reference-isolation — record WHICH isolation the builder actually had, and self-test it.
//
//   node .playdreams/scripts/reference-isolation.mjs --record [--file <out>]
//   node .playdreams/scripts/reference-isolation.mjs --verify [--file <in>]
//
// THE PRINCIPLE. A builder reconstructs a game from FOOTAGE and DOMAIN RESEARCH. It never
// holds the reference game's project — not the source, not the GDD, not the art. Only the
// supervisor comparing the build against the reference holds that.
//
// WHAT THIS CHECK IS AND IS NOT, stated first because the honest limit is the point.
// `builder-isolation.mjs` says of itself that it is a SPEED BUMP: it inspects the SPELLING
// of a tool call, and `node -e` with a computed path, a child process, git plumbing, a
// symlink or an MCP server with its own filesystem all walk around it. So a self-test can
// prove the speed bump is ARMED. It cannot prove isolation HOLDS, and a green self-test
// that reads as "isolated" would be exactly the false comfort this method keeps finding —
// a gate stating a claim it never made. Hence two modes with very different strength:
//
//   no-declared-root-present — no protected root is declared, or none of the declared roots
//                     exists here. THAT IS ALL IT SAYS. It does not establish that the
//                     reference is absent from the machine, and the previous name for this
//                     mode — `absent`, "verified by looking" — claimed exactly that.
//   protected-roots — the reference IS here and the hook is armed over it, PROVEN by running
//                     a denial probe through the installed hook rather than recorded on
//                     trust. Still a SPEED BUMP against accident, and the record says so.
//
// AND THE DECIDABLE CONTROL IS DOWNSTREAM, NOT HERE. What actually happened is measured by
// the leakage canary over builder OUTPUT — which is a test, and therefore survives. The
// route now invokes it in final verification; before this, the command cited the canary and
// never ran it, which is the same defect class as `readinessOk()` being an opinion nothing
// consulted.
import "./lib/script-run.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readConfig, readScopeState } from "./game-dir.mjs";
// The denial probe reads the engine's OWN project marker (project.godot / package.json / …), so the
// speed bump is proven over the file the reference actually is. resolvedReferenceAdapter FAILS CLOSED
// (terra #6): while the engine gate is pending or the config engine unsupported it throws rather than
// probing the Godot marker — a reference project must resolve its engine before its isolation is attested.
import { resolvedReferenceAdapter } from "./reference-engine-adapter.mjs";

export const SCHEMA_VERSION = 1;
export const ISOLATION_RECORD = ".playdreams/var/reference/isolation.json";
// Canonical, from reference-vocabulary.mjs.
export { ISOLATION_MODES as MODES } from "./reference-vocabulary.mjs";

import { ISOLATION_MODES as MODES } from "./reference-vocabulary.mjs";

export function declaredRoots(env = process.env) {
  return String(env.PLAYDREAMS_REFERENCE_ROOTS ?? "")
    .split(delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((p) => (isAbsolute(p) ? resolve(p) : resolve(p)));
}

/**
 * The self-test. Returns the mode the machine is ACTUALLY in, plus what was checked —
 * never a bare boolean, because "isolated: true" is the sentence this must not produce.
 */
// THE DENIAL PROBE. `builder-isolation.mjs` is the installed hook; asking it to decide a read
// of a protected path is the only way to know it is ARMED, as opposed to recording that it
// exists. Still a speed bump — the probe proves the bump is there, never that it holds.
export function denialProbe(root, decide, marker = "project.godot") {
  try {
    const d = decide({ tool_name: "Read", tool_input: { file_path: join(root, marker) } });
    return d?.block === true
      ? {
          probed: true,
          denied: true,
          detail: "the installed hook DENIED a read of a protected path",
        }
      : {
          probed: true,
          denied: false,
          detail: "the installed hook ALLOWED a read of a protected path — declared but not armed",
        };
  } catch (e) {
    return { probed: false, denied: false, detail: `the probe could not run: ${e.message}` };
  }
}

export function selfTest({ env = process.env, exists = existsSync, probe = null } = {}) {
  const roots = declaredRoots(env);
  const present = roots.filter((r) => exists(r));
  const supervisor = env.PLAYDREAMS_REFERENCE_ACCESS === "1";

  if (!roots.length)
    return {
      mode: "no-declared-root-present",
      strength: "undetermined",
      rootsDeclared: 0,
      rootsPresent: 0,
      supervisorSession: supervisor,
      checked: [
        "PLAYDREAMS_REFERENCE_ROOTS is unset — no protected tree is DECLARED on this machine",
      ],
      note: "This says no declared reference root is present. It does NOT establish that the reference is absent from the machine — nothing here searched for it, and no check of this shape could.",
    };

  if (!present.length)
    return {
      mode: "no-declared-root-present",
      strength: "undetermined",
      rootsDeclared: roots.length,
      rootsPresent: 0,
      supervisorSession: supervisor,
      checked: [`${roots.length} root(s) declared, none present on disk`],
      note: "The declared roots do not exist here. That is what was checked; an undeclared copy elsewhere on the machine would not be found by it.",
    };

  const pr = probe
    ? probe(present[0])
    : { probed: false, denied: false, detail: "no denial probe was run" };
  return {
    mode: "protected-roots",
    strength: "speed-bump",
    rootsDeclared: roots.length,
    rootsPresent: present.length,
    supervisorSession: supervisor,
    probe: pr,
    checked: [
      `${present.length} declared reference root(s) ARE present on this machine`,
      `denial probe: ${pr.detail}`,
      `PLAYDREAMS_REFERENCE_ACCESS=${supervisor ? "1 (SUPERVISOR session)" : "unset (builder session)"}`,
    ],
    note: "A SPEED BUMP against accident, not a capability boundary: node -e, a child process, git plumbing, a symlink or an MCP server all walk around a hook that inspects the spelling of a tool call. The decidable control is the leakage canary over builder OUTPUT.",
  };
}

export function isolationVerdict(record, live) {
  const problems = [];
  if (!record)
    return {
      ok: false,
      problems: ["no isolation record — the builder's isolation was never recorded at intake"],
      record,
      live,
    };
  if (!MODES.includes(record.mode)) problems.push(`mode must be one of ${MODES.join(" | ")}`);
  if (!record.at)
    problems.push(
      "no timestamp — an isolation record with no date says nothing about the run it describes",
    );

  // The record must still describe the machine. A recorded `absent` on a box where the
  // reference has since appeared is a stale claim, and stale reads as true.
  if (live && record.mode !== live.mode)
    problems.push(
      `recorded mode "${record.mode}" but this machine is now "${live.mode}" — the record is stale and a stale isolation claim reads as a current one. Re-record it.`,
    );
  if (record.mode === "protected-roots" && record.strength !== "speed-bump")
    problems.push(
      'a protected-roots record must carry strength "speed-bump" — it is not a capability boundary and must not read as one',
    );
  // A declared-but-unarmed hook is worse than no hook: it reads as protection.
  if (record.mode === "protected-roots" && record.probe?.denied !== true)
    problems.push(
      `the denial probe did not deny: ${record.probe?.detail ?? "no probe was run"}. A protected root the installed hook does not actually refuse is a declaration, not a speed bump.`,
    );
  if (record.supervisorSession === true && record.mode === "protected-roots")
    problems.push(
      "this was recorded in a SUPERVISOR session (PLAYDREAMS_REFERENCE_ACCESS=1) — the builder's isolation cannot be attested from the one session allowed to read the reference",
    );
  return { ok: problems.length === 0, problems, record, live };
}

// The engine project marker the denial probe reads, resolved STRICTLY (terra #6): throws
// EngineUnknownError (naming /select-engine) until the engine gate is resolved and the config engine
// supported — never the old Godot fallback.
export function probeMarker(root = ".") {
  const cfg = readConfig(root);
  return resolvedReferenceAdapter({ cfg, state: readScopeState(root) }).markers[0];
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const argv = process.argv.slice(2);
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const path = flag("file") ?? ISOLATION_RECORD;
  const { decide } = await import("../hooks/builder-isolation.mjs");
  let marker;
  try {
    marker = probeMarker(".");
  } catch (err) {
    console.error(`[isolation] [X] ${err.message}`);
    process.exit(1);
  }
  const live = selfTest({ probe: (r) => denialProbe(r, decide, marker) });

  if (argv.includes("--record")) {
    const rec = { schemaVersion: SCHEMA_VERSION, at: new Date().toISOString(), ...live };
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(rec, null, 2) + "\n");
    console.log(`[isolation] recorded mode=${rec.mode} strength=${rec.strength}`);
    for (const c of rec.checked) console.log(`  - ${c}`);
    console.log(`[isolation] ${rec.note}`);
    process.exit(0);
  }

  let record = null;
  try {
    record = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  } catch {
    record = null;
  }
  const v = isolationVerdict(record, live);
  if (v.ok) {
    console.log(
      `[isolation] [V] mode=${record.mode} strength=${record.strength}, recorded ${record.at}`,
    );
    console.log(
      record.mode === "no-declared-root-present"
        ? "[isolation]     isolationMode: NO-DECLARED-ROOT-PRESENT — no declared reference root is here. This makes NO claim that the reference is absent from the machine."
        : "[isolation]     isolationMode: SPEED-BUMP — the reference IS here and the installed hook denied a probe read. Protection against ACCIDENT only; it makes no claim that isolation held.",
    );
    process.exit(0);
  }
  console.error(`[isolation] [X] ${v.problems.length} problem(s):`);
  for (const p of v.problems) console.error(`  - ${p}`);
  process.exit(1);
}
