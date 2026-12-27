import assert from "node:assert/strict";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { readTrack, releaseClaim, writeClaim, writeTrack } from "../scripts/ownership.mjs";
import { clearGrant, recordGrant } from "./ownership-grant.mjs";
import { decide } from "./ownership-guard.mjs";

const payload = (file_path) => ({ tool_name: "Write", tool_input: { file_path } });

test("blocks an adopted persona writing the other track's file", () => {
  assert.equal(decide(payload("scripts/player.gd"), { track: "jen" }).block, true);
  assert.equal(decide(payload("scenes/ui/menu.tscn"), { track: "civi" }).block, true);
});

test("allows own-track and shared writes", () => {
  assert.equal(decide(payload("scenes/ui/menu.tscn"), { track: "jen" }).block, false);
  assert.equal(decide(payload("docs/GDD.md"), { track: "civi" }).block, false);
});

test("fail-open: orchestrator/unknown track never blocks", () => {
  assert.equal(decide(payload("scripts/player.gd"), { track: "orchestrator" }).block, false);
});

test("fail-open: missing file_path and out-of-repo paths are not policed", () => {
  assert.equal(decide({ tool_input: {} }, { track: "jen" }).block, false);
  assert.equal(decide(payload("../outside.gd"), { track: "jen" }).block, false);
});

test("accepts the legacy flat payload shape (file_path at top level)", () => {
  assert.equal(decide({ file_path: "scripts/player.gd" }, { track: "jen" }).block, true);
});

// ── FIX B (idx47): a Bash redirect/heredoc write of an owned file no longer bypasses the gate ──

const bash = (command) => ({ tool_name: "Bash", tool_input: { command } });

test("blocks a heredoc/redirect write to another track's file", () => {
  // Jen writing gameplay code via a heredoc — the exact bypass (9 prefabs) idx47 records.
  assert.equal(
    decide(bash("cat > scripts/player.gd <<EOF\nfunc x():\n\tpass\nEOF"), { track: "jen" }).block,
    true,
  );
  assert.equal(
    decide(bash("echo 'extends Node' >> scripts/enemy.gd"), { track: "jen" }).block,
    true,
  );
  // Civi writing a UI scene via redirect.
  assert.equal(
    decide(bash("printf '[gd_scene]' > scenes/ui/menu.tscn"), { track: "civi" }).block,
    true,
  );
});

test("allows a shell write to an own-partition or non-owned path", () => {
  assert.equal(
    decide(bash("cat > scenes/ui/menu.tscn <<EOF\nx\nEOF"), { track: "jen" }).block,
    false,
  ); // Jen owns UI
  assert.equal(decide(bash("echo x >> docs/GDD.md"), { track: "civi" }).block, false); // Civi owns docs
  assert.equal(decide(bash("echo x >> notes/scratch.txt"), { track: "jen" }).block, false); // unowned/shared
});

test("fail-open: the writing command has no resolvable write target", () => {
  assert.equal(decide(bash("cat scripts/player.gd"), { track: "jen" }).block, false); // a READ, no write
  assert.equal(decide(bash("echo hi 2>&1"), { track: "jen" }).block, false); // fd dup, no file
  assert.equal(decide(bash('echo x > "$OUT.gd"'), { track: "jen" }).block, false); // unresolved expansion classifies as unowned
});

test("fail-open: orchestrator writing an owned file via shell is never blocked", () => {
  assert.equal(
    decide(bash("cat > scripts/player.gd <<EOF\nx\nEOF"), { track: "orchestrator" }).block,
    false,
  );
});

// ── FIX B hardening (terra R2): PowerShell cmdlet writes, >&word, cd-resolution, ..-escape ──

const ps = (command) => ({ tool_name: "PowerShell", tool_input: { command } });

test("PowerShell content cmdlets writing an owned file are blocked", () => {
  assert.equal(decide(ps("Set-Content scripts/enemy.gd 'x'"), { track: "jen" }).block, true);
  assert.equal(
    decide(ps("Set-Content -Path scripts/enemy.gd -Value x"), { track: "jen" }).block,
    true,
  );
  assert.equal(decide(ps("'x' | Out-File scenes/ui/menu.tscn"), { track: "civi" }).block, true);
  assert.equal(
    decide(ps("Add-Content -LiteralPath:scripts/enemy.gd x"), { track: "jen" }).block,
    true,
  );
  // own-partition / unowned cmdlet writes pass
  assert.equal(decide(ps("Set-Content scenes/ui/menu.tscn 'x'"), { track: "jen" }).block, false);
  assert.equal(decide(ps("Set-Content notes/scratch.txt 'x'"), { track: "jen" }).block, false);
});

test("bash >&word write to an owned file is blocked; own-partition passes", () => {
  assert.equal(decide(bash("echo owned >&scripts/enemy.gd"), { track: "jen" }).block, true);
  assert.equal(decide(bash("echo owned >&scenes/ui/menu.tscn"), { track: "jen" }).block, false);
});

test("cd-resolution: a relative write escaping a subdir back into an owned path is blocked", () => {
  assert.equal(
    decide(bash("cd Game && cat > ../scripts/enemy.gd <<EOF\nx\nEOF"), { track: "jen" }).block,
    true,
  );
});

test("..-escaping write: fail-closed for a persona, fail-open for orchestrator", () => {
  assert.equal(decide(bash("echo x > ../../elsewhere/enemy.gd"), { track: "jen" }).block, true);
  assert.equal(
    decide(bash("echo x > ../../elsewhere/enemy.gd"), { track: "orchestrator" }).block,
    false,
  );
});

test("multi-cd base is unverifiable: fail-closed for a persona, fail-open for orchestrator", () => {
  const cmd = "cd sub && cd .. && printf x > scripts/enemy.gd";
  assert.equal(decide(bash(cmd), { track: "jen" }).block, true);
  assert.equal(decide(bash(cmd), { track: "orchestrator" }).block, false);
});

// ── I037/I053: a DISPATCHED persona must not be judged by the session-global marker ──

test("a dispatched persona writes freely once no inline persona is adopted — no marker mutation", () => {
  const root = makeTempDir("guard-claim-");
  try {
    const target = ".playdreams/var/jen/art-direction.json";
    writeTrack("orchestrator", root); // the normal state while a dispatch runs (SessionStart / /orchestrator)
    writeClaim("jen", { root, id: "jen-dispatch" });
    // The orchestrator marker is an UNCONSTRAINED candidate, so the decision fails open — a
    // dispatched Jen is never refused her own single-writer file, and never touched the marker.
    assert.equal(decide(payload(target), { root }).block, false);
    assert.equal(readTrack(root), "orchestrator");

    // A STALE inline adoption alongside that claim is the ambiguous case: two personas are live,
    // so a cross-partition write is refused rather than excused by whichever candidate owns it.
    // The remedy is clearing the stale marker, NOT flip-write-restoring it.
    writeTrack("civi", root);
    const amb = decide(payload(target), { root });
    assert.equal(amb.block, true);
    assert.equal(amb.ambiguous, true);
    assert.match(amb.reason, /orchestrator/);
    assert.match(amb.reason, /--release-track/);
    assert.equal(readTrack(root), "civi", "the guard never rewrites the marker itself");
    // The partition is NOT dissolved: neither candidate owns gameplay code.
    assert.equal(decide(payload("scripts/player.gd"), { root }).block, true);
    // Clearing the stale inline adoption resolves it without releasing the claim.
    writeTrack("orchestrator", root);
    assert.equal(decide(payload(target), { root }).block, false);
    releaseClaim("jen-dispatch", { root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("REGRESSION: an inline persona cannot borrow a concurrent dispatch's claim to cross the partition", () => {
  const root = makeTempDir("guard-two-personas-");
  try {
    writeTrack("civi", root); // Civi adopted inline in the main session
    writeClaim("jen", { root, id: "jen-dispatch" }); // a Jen dispatch running concurrently
    // Civi writes a JEN-owned file. The live jen claim used to excuse it — the guard turned
    // itself off exactly when two personas were active.
    const d = decide(payload("art/ui.png"), { root });
    assert.equal(d.block, true);
    assert.equal(d.ambiguous, true);
    // Releasing the claim leaves the plain single-writer refusal.
    releaseClaim("jen-dispatch", { root });
    assert.equal(decide(payload("art/ui.png"), { root }).block, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a runtime-supplied agent identity decides alone (forward-compatible plumbing)", () => {
  const root = makeTempDir("guard-runtime-");
  try {
    writeTrack("civi", root);
    const p = { ...payload(".playdreams/var/jen/art-direction.json"), agent_type: "jen" };
    assert.equal(decide(p, { root }).block, false);
    const q = { ...payload("scripts/player.gd"), agent_type: "jen" };
    assert.equal(decide(q, { root }).block, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── B19 (I027/I034/I105/I316): dispatch-scoped OWNERSHIP-GRANT ──────────────────────────────

function grantRig(prefix) {
  const root = makeTempDir(`${prefix}-root-`);
  const transcript = join(makeTempDir(`${prefix}-tx-`), "sess.jsonl");
  writeFileSync(transcript, "");
  const subs = join(transcript.replace(/\.jsonl$/, ""), "subagents");
  mkdirSync(subs, { recursive: true });
  const spawn = (agentId, toolUseId, prompt) => {
    writeFileSync(join(subs, `agent-${agentId}.meta.json`), JSON.stringify({ toolUseId }));
    const p = { tool_name: "Task", tool_use_id: toolUseId, tool_input: { prompt }, ...ids };
    assert.equal(recordGrant(p, { root }).block, false);
  };
  const ids = { session_id: "sess", transcript_path: transcript };
  const stop = (id) => clearGrant({ agent_id: id, ...ids }, { root });
  const inAgent = (id, p) => ({ ...p, agent_id: id, agent_type: "jen", ...ids });
  return { root, spawn, stop, inAgent };
}

test("GRANT: a granted Jen write to gameplay code is allowed, and refused after SubagentStop", () => {
  const g = grantRig("grant-jen");
  g.spawn("a1", "toolu_A", "Build it.\nOWNERSHIP-GRANT: jen scripts/rooms/gate_landing.gd\n");
  const w = g.inAgent("a1", payload("scripts/rooms/gate_landing.gd"));
  assert.equal(decide(w, { root: g.root }).block, false);
  const sh = g.inAgent("a1", bash("cat > scripts/rooms/gate_landing.gd <<EOF\nx\nEOF"));
  assert.equal(decide(sh, { root: g.root }).block, false);
  // the grant is the glob, nothing wider
  assert.equal(decide(g.inAgent("a1", payload("scripts/player.gd")), { root: g.root }).block, true);
  g.stop("a1");
  assert.equal(decide(w, { root: g.root }).block, true);
});

test("GRANT: never reaches the main session, another dispatch, or another track", () => {
  const g = grantRig("grant-scope");
  g.spawn("a1", "toolu_A", "OWNERSHIP-GRANT: jen scripts/rooms/**");
  g.spawn("b1", "toolu_B", "no grant here");
  const target = payload("scripts/rooms/x.gd");
  assert.equal(decide(g.inAgent("b1", target), { root: g.root }).block, true);
  assert.equal(decide(target, { track: "jen", root: g.root }).block, true); // main session
  const civi = { ...g.inAgent("a1", target), agent_type: "civi" };
  assert.equal(decide(civi, { root: g.root }).block, true);
});

test("GRANT: two overlapping dispatches — clearing A's grant leaves B's intact", () => {
  const g = grantRig("grant-overlap");
  g.spawn("a1", "toolu_A", "OWNERSHIP-GRANT: jen scripts/rooms/**");
  g.spawn("b1", "toolu_B", "OWNERSHIP-GRANT: jen tests/visual/**");
  g.stop("a1");
  const a = g.inAgent("a1", payload("scripts/rooms/x.gd"));
  assert.equal(decide(a, { root: g.root }).block, true);
  const b = g.inAgent("b1", payload("tests/visual/x_shot.gd"));
  assert.equal(decide(b, { root: g.root }).block, false);
});

test("capture rigs stay dev-owned: a Jen write to tests/visual or *_shot* needs a grant", () => {
  assert.equal(decide(payload("tests/visual/room_shot.gd"), { track: "jen" }).block, true);
  assert.equal(decide(payload("tests/rooms_shot_test.gd"), { track: "jen" }).block, true);
});

// ── B19 (I257): temp-dir shell writes ─────────────────────────────────────────────────────────

const OUTSIDE = process.platform === "win32" ? "C:/elsewhere" : "/opt/elsewhere"; // absolute, not temp

test("TEMP: a shell write resolving under os.tmpdir() or the scratchpad is allowed", () => {
  const t = tmpdir().replaceAll("\\", "/");
  assert.equal(decide(bash(`cat > ${t}/probe.mjs <<'EOF'\nx\nEOF`), { track: "jen" }).block, false);
  assert.equal(decide(bash("cat > /tmp/probe.txt <<EOF\nx\nEOF"), { track: "dev" }).block, false);
  assert.equal(decide(bash(`cd ${t} && cat > p.txt <<EOF\nx\nEOF`), { track: "jen" }).block, false);
  const psCmd = ps(`Set-Content -Path "${join(tmpdir(), "p.txt")}" -Value x`);
  assert.equal(decide(psCmd, { track: "jen" }).block, false);
  const pad = `${OUTSIDE}/scratchpad`;
  const sp = { ...bash(`echo x > ${pad}/n.txt`), scratchpad_dir: pad };
  assert.equal(decide(sp, { track: "jen" }).block, false);
});

test("TEMP: a temp-dir junction/symlink into the project is NOT a temp write", () => {
  const link = join(makeTempDir("junc-"), "link");
  symlinkSync(process.cwd(), link, "junction"); // junctions need no Developer Mode on Windows
  const via = `${link.replaceAll("\\", "/")}/scripts/x.gd`;
  assert.equal(decide(bash(`cat > ${via} <<EOF\nx\nEOF`), { track: "jen" }).block, true);
  const out = join(makeTempDir("junc-"), "link");
  symlinkSync(makeTempDir("junc-target-"), out, "junction"); // temp -> temp stays allowed
  const ok = `${out.replaceAll("\\", "/")}/x.txt`;
  assert.equal(decide(bash(`echo x > ${ok}`), { track: "jen" }).block, false);
});

test("TEMP: a relative '..' escape and an ambiguous cd base stay fail-closed", () => {
  const t = tmpdir().replaceAll("\\", "/");
  const rel = relative(process.cwd(), join(tmpdir(), "x.txt")).replaceAll("\\", "/");
  assert.equal(decide(bash(`echo x > ${rel}`), { track: "jen" }).block, true);
  assert.equal(decide(bash(`echo x > ${t}/../outside.txt`), { track: "jen" }).block, true);
  const multiCd = `cd ${t} && cd sub && cat > x.txt <<EOF\nx\nEOF`;
  assert.equal(decide(bash(multiCd), { track: "jen" }).block, true);
  assert.equal(decide(bash(`echo x > ${OUTSIDE}/x.txt`), { track: "jen" }).block, true);
});

// ── Regression pins (I296, I267, I344 hook half) ─────────────────────────────────────────────

test("PIN: arrow/comparison text, >null and a cd'd own-partition heredoc are allowed", () => {
  for (const cmd of [
    `node -e "console.log('a->b')"`,
    "echo x >null",
    "cd art/wip && cat > note.txt <<EOF\nwip\nEOF",
    `node -e "if (a > b) process.exit(1)"`,
    "if (a > b) { echo y }",
  ]) {
    assert.equal(decide(bash(cmd), { track: "jen" }).block, false, cmd);
  }
});

test("`..name` is a child of the project, not an escape: no persona fail-closed block", () => {
  assert.equal(decide(bash("echo x > ..notes/todo.md"), { track: "jen" }).block, false);
  assert.equal(decide(bash("echo x > ../notes/todo.md"), { track: "jen" }).block, true);
});
