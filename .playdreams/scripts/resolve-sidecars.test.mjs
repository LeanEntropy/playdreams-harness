import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent } from "./install-into.mjs";
import { writeBaseRecord } from "./lib/install-base.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { HARNESS_ROOT } from "./paths.mjs";
import {
  applyPlan,
  classOf,
  exactVerdict,
  findProjectBaseRev,
  findSidecars,
  mergeThreeWay,
  neverAutoReason,
  planSidecars,
  renderPlan,
  runResolveSidecars,
} from "./resolve-sidecars.mjs";

const ROOT = "/proj";
const J = (p) => join(ROOT, p);

// An in-memory fs shaped like the one mcp-resolve.test.mjs uses, plus readdirSync withFileTypes so
// the sidecar walk works. Keys are node:path-joined, exactly as the module builds them.
function fakeFs(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [join(k), v]));
  const norm = (p) => join(p);
  return {
    writes: [],
    removed: [],
    _store: store,
    existsSync: (p) => store.has(norm(p)),
    readFileSync: (p) => {
      const k = norm(p);
      if (!store.has(k)) throw new Error(`ENOENT ${k}`);
      return store.get(k);
    },
    writeFileSync(p, data) {
      store.set(norm(p), data);
      this.writes.push({ path: norm(p), data });
    },
    rmSync(p) {
      store.delete(norm(p));
      this.removed.push(norm(p));
    },
    mkdirSync: () => {},
    readdirSync(p, opts) {
      const dir = norm(p);
      const prefix = dir.endsWith(join("/")) ? dir : dir + join("/").slice(-1);
      const names = new Map();
      for (const k of store.keys()) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        if (!rest) continue;
        const seg = rest.split(/[\\/]/)[0];
        const isDir = rest.length > seg.length;
        if (!names.has(seg)) names.set(seg, isDir);
      }
      if (!names.size && !store.has(dir)) throw new Error(`ENOENT ${dir}`);
      const out = [...names].map(([name, isDir]) => ({
        name,
        isDirectory: () => isDir,
      }));
      return opts?.withFileTypes ? out : out.map((e) => e.name);
    },
  };
}

function capture() {
  const chunks = [];
  return { out: { write: (s) => chunks.push(s) }, text: () => chunks.join("") };
}

// --- the five verdict rows ---

test("row 1: base == theirs -> KEEP_LOCAL (upstream never moved; the diff is all yours)", () => {
  const d = exactVerdict({ rel: "a.mjs", ours: "mine\n", theirs: "stock\n", base: "stock\n" });
  assert.equal(d.verdict, "KEEP_LOCAL");
  assert.equal(d.confidence, "exact");
});

test("row 2: base == ours -> ADOPT (project never touched it; the diff is all upstream's)", () => {
  const d = exactVerdict({ rel: "a.mjs", ours: "stock\n", theirs: "next\n", base: "stock\n" });
  assert.equal(d.verdict, "ADOPT");
  assert.equal(d.confidence, "exact");
});

test("row 3: both moved disjointly -> needs a merge, and git merge-file resolves it clean", () => {
  const base = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
  const ours = "one\nMINE\nthree\nfour\nfive\nsix\nseven\n";
  const theirs = "one\ntwo\nthree\nfour\nfive\nsix\nUPSTREAM\n";
  assert.equal(exactVerdict({ rel: "a.mjs", ours, theirs, base }), null, "no exact row applies");
  const m = mergeThreeWay({ ours, base, theirs });
  assert.equal(m.clean, true);
  assert.match(m.content, /MINE/);
  assert.match(m.content, /UPSTREAM/);
});

test("row 4: both changed the SAME lines -> conflicts, never auto-applied", () => {
  const base = "one\ntwo\nthree\n";
  const m = mergeThreeWay({ ours: "one\nMINE\nthree\n", base, theirs: "one\nTHEIRS\nthree\n" });
  assert.equal(m.clean, false);
  assert.ok(m.conflicts >= 1, `expected conflicts, got ${m.conflicts}`);
});

test("row 5: no base -> MERGE (fail closed, never a guess)", () => {
  const d = exactVerdict({ rel: "a.mjs", ours: "mine\n", theirs: "next\n", base: null });
  assert.equal(d.verdict, "MERGE");
  assert.match(d.evidence, /no merge base/);
});

test("byte-identical sidecar (modulo CRLF/BOM) -> NOOP", () => {
  const d = exactVerdict({ rel: "a.mjs", ours: "x\r\ny\r\n", theirs: "x\ny\n", base: null });
  assert.equal(d.verdict, "NOOP");
});

test("whitespace-only divergence -> ADOPT without any base (no semantics lost)", () => {
  const d = exactVerdict({
    rel: "a.mjs",
    ours: "const a  =  1;\n\n\nconst b = 2;\n",
    theirs: "const a = 1;\nconst b = 2;\n",
    base: null,
  });
  assert.equal(d.verdict, "ADOPT");
  assert.equal(d.confidence, "high");
  assert.match(d.evidence, /whitespace/);
});

// --- never-auto ---

test("never-auto: .env* and .mcp.json each have a reason", () => {
  assert.equal(neverAutoReason(".playdreams/scripts/model-router.mjs"), null, "a normal file now");
  assert.match(neverAutoReason(".env"), /never resolved automatically/);
  assert.match(neverAutoReason(".env.example"), /never resolved automatically/);
  assert.match(neverAutoReason(".env.local"), /never resolved automatically/);
  assert.match(neverAutoReason(".mcp.json"), /mcp-resolve\.mjs/);
  assert.equal(neverAutoReason(".playdreams/scripts/paths.mjs"), null);
});

test("CLAUDE.md / AGENTS.md are SEED_NEVER_REFRESH — they can never reach the input set", async () => {
  const { SEED_NEVER_REFRESH, copyDecision } = await import("./install-into.mjs");
  for (const p of ["CLAUDE.md", "AGENTS.md"]) {
    assert.ok(SEED_NEVER_REFRESH.has(p));
    // copyDecision returns "skip", and install() only sidecars a "skip" when a disposition was
    // computed — gen-seed-hashes excludes these, so seedDisposition is always null for them.
    assert.equal(copyDecision(p, { targetExists: true, seedDisposition: null }), "skip");
  }
});

// --- planning over a fake project ---

const NEVER = ".env.example"; // a path that is never resolved automatically
const FMT = ".playdreams/scripts/fmt.mjs";
const CUSTOM = ".playdreams/scripts/custom.mjs";
const SUPERSET = ".playdreams/scripts/superset.mjs";

function project() {
  const files = {
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(".playdreams/config.json")]: JSON.stringify({ engine: "godot" }),
    [J(".playdreams/harness-version.json")]: JSON.stringify({ version: "2.0" }),
    // formatting-only divergence
    [J(FMT)]: "export const a  =  1;\n\n\n",
    [J(`${FMT}.harness-new`)]: "export const a = 1;\n",
    // a real customization on a line upstream also moved -> conflict
    [J(CUSTOM)]: "line1\nMY EDIT\nline3\n",
    [J(`${CUSTOM}.harness-new`)]: "line1\nUPSTREAM EDIT\nline3\n",
    // project never touched it: base == ours -> ADOPT
    [J(SUPERSET)]: "stock v1\n",
    [J(`${SUPERSET}.harness-new`)]: "stock v1\nstock v2 addition\n",
    // the never-auto case, whose verdict WOULD be ADOPT
    [J(NEVER)]: "A=1\n",
    [J(`${NEVER}.harness-new`)]: "A=2\n",
  };
  return fakeFs(files);
}

// A gitRunner that serves `git show <rev>:<path>` from a base map, so the merge-base route is
// exercised without a real repo.
function fakeGit(baseMap, { rev = "BASEREV" } = {}) {
  return (args) => {
    if (args[0] === "log") return `${rev}\n`;
    if (args[0] === "status") return "";
    if (args[0] === "show") {
      const spec = args[1];
      const [r, path] = [spec.slice(0, spec.indexOf(":")), spec.slice(spec.indexOf(":") + 1)];
      if (path === ".playdreams/template-manifest.json")
        return JSON.stringify({ templateVersion: r === rev ? "1.0" : "2.0" });
      if (baseMap[path] != null) return baseMap[path];
    }
    throw new Error(`no such object ${args.join(" ")}`);
  };
}

const STOCK = {
  [SUPERSET]: [hashContent("stock v1\n")],
  [CUSTOM]: [hashContent("line1\nline2\nline3\n")],
  [NEVER]: [hashContent("A=1\n")],
};

test("planSidecars: exact verdicts, and a never-auto file stays in the residue despite ADOPT", () => {
  const fs = project();
  const git = fakeGit({
    [SUPERSET]: "stock v1\n",
    [CUSTOM]: "line1\nline2\nline3\n",
    [NEVER]: "A=1\n",
  });
  const plan = planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: STOCK,
    currentVersion: "2.0",
    report: { customizedManaged: [FMT, CUSTOM, SUPERSET], formattingOnly: [FMT] },
  });
  const by = Object.fromEntries(plan.entries.map((e) => [e.file, e]));
  assert.equal(by[FMT].verdict, "ADOPT", "formatting-only adopts");
  assert.equal(by[FMT].class, "formattingOnly");
  assert.equal(by[SUPERSET].verdict, "ADOPT");
  assert.equal(by[SUPERSET].base, "project-git");
  assert.equal(by[SUPERSET].confidence, "exact");
  assert.equal(by[CUSTOM].verdict, "MERGE", "same-line change on both sides conflicts");
  assert.equal(by[NEVER].verdict, "ADOPT", "the verdict itself is ADOPT…");
  assert.equal(by[NEVER].auto, false, "…but the file is never auto-applied");
  assert.match(by[NEVER].neverAuto, /never resolved automatically/);
  assert.ok(plan.residue.includes(NEVER));
  assert.ok(plan.residue.includes(CUSTOM));
  assert.ok(!plan.residue.includes(SUPERSET));
});

test("planSidecars: a CONTAMINATED project-git base is refused, not trusted", () => {
  // The base revision holds the project's own preserved edit, not a stock version. Trusting it
  // would make base == ours fire and silently destroy the customization.
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(CUSTOM)]: "line1\nMY EDIT\nline3\n",
    [J(`${CUSTOM}.harness-new`)]: "line1\nline2\nline3\nline4\n",
  });
  const git = fakeGit({ [CUSTOM]: "line1\nMY EDIT\nline3\n" }); // == ours, and NOT a stock hash
  const plan = planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: STOCK,
    currentVersion: "2.0",
  });
  const e = plan.entries.find((x) => x.file === CUSTOM);
  assert.equal(e.base, null, "the contaminated base is rejected");
  assert.equal(e.verdict, "MERGE");
  assert.match(e.evidence, /no merge base/);
});

test("planSidecars: base unavailable everywhere -> MERGE, nothing auto", () => {
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(CUSTOM)]: "totally different\n",
    [J(`${CUSTOM}.harness-new`)]: "upstream\n",
  });
  const git = () => {
    throw new Error("not a git repo");
  };
  const plan = planSidecars({ fsLike: fs, root: ROOT, gitRunner: git, currentVersion: "2.0" });
  assert.equal(plan.entries.length, 1);
  assert.equal(plan.entries[0].verdict, "MERGE");
  assert.equal(plan.entries[0].auto, false);
});

test("findProjectBaseRev picks the revision carrying the PREVIOUS version", () => {
  const git = (args) => {
    if (args[0] === "log") return "R_NEW\nR_OLD\n";
    if (args[0] === "show")
      return JSON.stringify({ templateVersion: args[1].startsWith("R_NEW") ? "2.0" : "1.0" });
    throw new Error("x");
  };
  assert.equal(findProjectBaseRev({ gitRunner: git, cwd: ROOT, currentVersion: "2.0" }), "R_OLD");
  assert.equal(
    findProjectBaseRev({
      gitRunner: git,
      cwd: ROOT,
      currentVersion: "2.0",
      previousVersion: "1.0",
    }),
    "R_OLD",
  );
});

test("findSidecars discovers by scan and de-dupes against the update report", () => {
  const fs = project();
  const found = findSidecars({ fsLike: fs, root: ROOT, report: { customizedManaged: [FMT] } });
  const files = found.map((f) => f.file);
  assert.deepEqual([...new Set(files)].length, files.length, "no duplicates");
  for (const p of [FMT, CUSTOM, SUPERSET, NEVER]) assert.ok(files.includes(p), `found ${p}`);
});

test("findSidecars finds a held file under dist/, which the walk skips, from the update report", () => {
  const HELD = ".playdreams/mcp-servers/godot-game-engineering/dist/dispatch.mjs";
  const fs = fakeFs({ [J(`${HELD}.harness-new`)]: "new" });
  const find = (report) => findSidecars({ fsLike: fs, root: ROOT, report }).map((s) => s.file);
  assert.deepEqual(find({ heldWithDependency: [{ file: HELD }] }), [HELD]);
  assert.deepEqual(find({ heldWithDependency: [{ file: "gone.mjs" }] }), []);
  assert.deepEqual(find(null), [], "dist/ itself stays closed");
});

// --- apply ---

test("applyPlan: lands the auto rows only; never touches a residue file or its sidecar", () => {
  const fs = project();
  const git = fakeGit({
    [SUPERSET]: "stock v1\n",
    [CUSTOM]: "line1\nline2\nline3\n",
    [NEVER]: "A=1\n",
  });
  const plan = planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: STOCK,
    currentVersion: "2.0",
    report: { customizedManaged: [FMT, CUSTOM, SUPERSET], formattingOnly: [FMT] },
  });
  const { applied } = applyPlan({ fsLike: fs, root: ROOT, plan });
  assert.deepEqual(applied.map((a) => a.file).sort(), [FMT, SUPERSET]);
  assert.equal(fs._store.get(J(SUPERSET)), "stock v1\nstock v2 addition\n", "adopted");
  assert.equal(fs.existsSync(J(`${SUPERSET}.harness-new`)), false, "sidecar consumed");
  assert.equal(fs._store.get(J(CUSTOM)), "line1\nMY EDIT\nline3\n", "residue file untouched");
  assert.equal(fs.existsSync(J(`${CUSTOM}.harness-new`)), true, "residue sidecar kept");
  assert.equal(fs._store.get(J(NEVER)), "A=1\n", "never-auto file untouched");
  assert.equal(fs.existsSync(J(`${NEVER}.harness-new`)), true, "never-auto sidecar kept");
});

test("runResolveSidecars: dry-run is the DEFAULT and writes no project file", () => {
  const fs = project();
  const git = fakeGit({ [SUPERSET]: "stock v1\n" });
  const cap = capture();
  const r = runResolveSidecars({
    root: ROOT,
    argv: [],
    out: cap.out,
    fsLike: fs,
    gitRunner: git,
    requireClean: false,
  });
  assert.equal(r.applied, false);
  assert.deepEqual(
    fs.writes.filter((w) => !w.path.includes("resolve-plan.json")),
    [],
    "no project file written",
  );
  assert.deepEqual(fs.removed, [], "no sidecar removed");
  assert.match(cap.text(), /DRY RUN/);
  assert.match(cap.text(), /NEVER-AUTO/);
});

test("runResolveSidecars: no sidecars -> noop", () => {
  const fs = fakeFs({ [J(".playdreams/template-manifest.json")]: "{}" });
  const cap = capture();
  const r = runResolveSidecars({
    root: ROOT,
    argv: [],
    out: cap.out,
    fsLike: fs,
    gitRunner: () => "",
  });
  assert.equal(r.noop, true);
  assert.match(cap.text(), /nothing to resolve/);
});

test("mergeThreeWay cleans up its temp dir", () => {
  const tmpRoot = makeTempDir("pd-mergetest-");
  try {
    mergeThreeWay({ ours: "a\n", base: "b\n", theirs: "c\n", tmpRoot });
    assert.deepEqual(readdirSync(tmpRoot), [], "no temp dirs left behind");
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("classOf reports the report bucket, formattingOnly winning over customizedManaged", () => {
  const r = {
    customizedManaged: ["a.mjs", "b.mjs"],
    formattingOnly: ["a.mjs"],
    unknownManaged: ["c"],
  };
  assert.equal(classOf("a.mjs", r), "formattingOnly");
  assert.equal(classOf("b.mjs", r), "customizedManaged");
  assert.equal(classOf("c", r), "unknownManaged");
  assert.equal(classOf("zzz", r), "unclassified");
});

// --- leftover / tracked sidecars (the unity-game case) ---

test("a NOOP sidecar is cleaned even for a never-auto path — it carries no information", () => {
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(".mcp.json")]: '{"mcpServers":{}}\n',
    [J(".mcp.json.harness-new")]: '{"mcpServers":{}}\r\n',
    [J(NEVER)]: "export const T = 1;\n",
    [J(`${NEVER}.harness-new`)]: "export const T = 1;\n",
  });
  const plan = planSidecars({ fsLike: fs, root: ROOT, gitRunner: () => "", currentVersion: "2.0" });
  const by = Object.fromEntries(plan.entries.map((e) => [e.file, e]));
  assert.equal(by[".mcp.json"].verdict, "NOOP");
  assert.equal(by[".mcp.json"].auto, true, "identical sidecar is cleanup, not a decision");
  assert.equal(by[NEVER].verdict, "NOOP");
  assert.equal(by[NEVER].auto, true);
  applyPlan({ fsLike: fs, root: ROOT, plan });
  assert.equal(fs.existsSync(J(".mcp.json.harness-new")), false, "leftover removed");
  assert.equal(fs._store.get(J(".mcp.json")), '{"mcpServers":{}}\n', "the file itself untouched");
  assert.equal(fs.existsSync(J(`${NEVER}.harness-new`)), false);
  assert.equal(fs._store.get(J(NEVER)), "export const T = 1;\n");
});

test("a still-DIFFERENT never-auto sidecar is never cleaned", () => {
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(".mcp.json")]: '{"mcpServers":{"a":{}}}\n',
    [J(".mcp.json.harness-new")]: '{"mcpServers":{"b":{}}}\n',
  });
  const plan = planSidecars({ fsLike: fs, root: ROOT, gitRunner: () => "", currentVersion: "2.0" });
  assert.equal(plan.entries[0].auto, false);
  assert.match(plan.entries[0].neverAuto, /mcp-resolve\.mjs/);
  applyPlan({ fsLike: fs, root: ROOT, plan });
  assert.equal(fs.existsSync(J(".mcp.json.harness-new")), true, "kept for mcp-resolve");
});

// A gitRunner whose `ls-files` reports tracked sidecars, so the tracked path is exercised.
const gitWithTracked = (trackedList, baseMap = {}) => {
  const inner = fakeGit(baseMap);
  return (args, cwd) => {
    if (args[0] === "ls-files") return trackedList.join("\0");
    return inner(args, cwd);
  };
};

test("a TRACKED sidecar is flagged, and its removal is named rather than silent", () => {
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(SUPERSET)]: "stock v1\n",
    [J(`${SUPERSET}.harness-new`)]: "stock v1\nstock v2\n",
  });
  const git = gitWithTracked([`${SUPERSET}.harness-new`], { [SUPERSET]: "stock v1\n" });
  const plan = planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: { [SUPERSET]: [hashContent("stock v1\n")] },
    currentVersion: "2.0",
  });
  assert.equal(plan.entries[0].tracked, true);
  assert.equal(plan.entries[0].verdict, "ADOPT");
  assert.match(renderPlan(plan, { apply: true }).join("\n"), /TRACKED IN GIT/);
  const { removedTracked } = applyPlan({ fsLike: fs, root: ROOT, plan });
  assert.deepEqual(removedTracked, [`${SUPERSET}.harness-new`]);
});

test("a sidecar TRACKED but already gone from disk is reported, never touched", () => {
  const fs = fakeFs({ [J(".playdreams/template-manifest.json")]: JSON.stringify({}) });
  const git = gitWithTracked([".mcp.json.harness-new"]);
  const cap = capture();
  const r = runResolveSidecars({ root: ROOT, argv: [], out: cap.out, fsLike: fs, gitRunner: git });
  assert.equal(r.noop, true);
  assert.deepEqual(r.plan.ghostTracked, [".mcp.json.harness-new"]);
  assert.match(cap.text(), /git still TRACKS 1 deleted sidecar/);
  assert.match(cap.text(), /git rm --cached/);
});

test("mergeThreeWay is EOL-blind: a CRLF working copy vs an LF base still merges clean", () => {
  // The Windows case: core.autocrlf checks the project out with CRLF, while `git show <rev>:<path>`
  // hands back the LF blob. Line-comparing those makes every line differ -> a whole-file conflict.
  const base = "one\ntwo\nthree\nfour\nfive\nsix\nseven\n";
  const ours = base.replace(/two/, "MINE").replace(/\n/g, "\r\n");
  const theirs = base.replace(/seven/, "UPSTREAM");
  const m = mergeThreeWay({ ours, base, theirs });
  assert.equal(m.clean, true, "no false conflict from the line endings alone");
  assert.match(m.content, /MINE/);
  assert.match(m.content, /UPSTREAM/);
  assert.ok(/\r\n/.test(m.content), "the working copy's CRLF convention is preserved");
  assert.ok(!/[^\r]\n/.test(m.content), "and not left mixed");
});

test("mergeThreeWay tolerates a base whose trailing newline was trimmed away", () => {
  // A caller whose git runner trims (update-harness's realGit does) hands back a base without its
  // final newline. To merge-file that is a change to the LAST line — the very line a project
  // append touches — so the whole merge conflicted. It must not.
  const base = "one\ntwo\nthree\n";
  const ours = "one\ntwo\nthree\nMINE\n";
  const theirs = "ZERO\none\ntwo\nthree\n";
  const clean = mergeThreeWay({ ours, base, theirs });
  assert.equal(clean.clean, true, "with the newline");
  const trimmed = mergeThreeWay({ ours, base: base.trimEnd(), theirs });
  assert.equal(trimmed.clean, true, "and with it trimmed off");
  assert.equal(trimmed.content, "ZERO\none\ntwo\nthree\nMINE\n");
});

test("an UPSTREAM base that is not a known stock version is refused (wrong previousCommit)", () => {
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(SUPERSET)]: "stock v1\n",
    [J(`${SUPERSET}.harness-new`)]: "stock v3\n",
  });
  const git = (args) => {
    if (args[0] === "cat-file") return "";
    if (args[0] === "show" && args[1].includes(SUPERSET)) return "SOMETHING ELSE ENTIRELY\n";
    if (args[0] === "log") return "";
    return "";
  };
  const plan = planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: { [SUPERSET]: [hashContent("stock v1\n"), hashContent("stock v3\n")] },
    previousCommit: "WRONGSHA",
    upstreamDir: "/up",
    currentVersion: "2.0",
  });
  assert.equal(plan.entries[0].base, null, "the unverifiable upstream base is rejected");
  assert.equal(plan.entries[0].verdict, "MERGE");
});

test("an UPSTREAM base for a path with NO shipped hash list is still accepted", () => {
  const UNKNOWN = ".playdreams/scripts/brandnew.mjs";
  const fs = fakeFs({
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
    [J(UNKNOWN)]: "v1\n",
    [J(`${UNKNOWN}.harness-new`)]: "v2\n",
  });
  const git = (args) => {
    if (args[0] === "cat-file") return "";
    if (args[0] === "ls-tree" && args.at(-1) === UNKNOWN) return `${UNKNOWN}\n`;
    if (args[0] === "show" && args[1].includes(UNKNOWN)) return "v1\n";
    return "";
  };
  const plan = planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: {},
    previousCommit: "SHA",
    upstreamDir: "/up",
    currentVersion: "2.0",
  });
  assert.equal(plan.entries[0].base, "upstream-cache");
  assert.equal(
    plan.entries[0].verdict,
    "ADOPT",
    "base == ours, and the base is genuinely upstream",
  );
});

// --- "your file already contains theirs" (lib/merge-subsumed.mjs) ---

const txt = (lines) => `${lines.join("\n")}\n`;
const SUB_BASE = Array.from({ length: 10 }, (_, i) => `export const v${i} = ${i};`);
const SUB_THEIRS = SUB_BASE.map((l, i) => (i === 5 ? "export const v5 = 'upstream';" : l));
// A stale base: the project already took upstream's change, and patched another line.
const SUB_OURS = SUB_THEIRS.map((l, i) => (i === 1 ? "export const v1 = 'mine';" : l));
const TWO_BASE = [
  "function alpha() {",
  "  start();",
  "}",
  "function beta() {",
  "  if (!ready) {",
  "    warmUp();",
  "  }",
  "  start();",
  "}",
];
const TWO_THEIRS = [
  "function alpha() {",
  "  if (!ready) {",
  "    warmUp();",
  "  }",
  "  start();",
  "}",
  ...TWO_BASE.slice(3),
];
const TWO_OURS = [...TWO_BASE.slice(0, 7), "  startFast();", "}"];

function upstreamProject(rows) {
  const files = {
    [J(".playdreams/template-manifest.json")]: JSON.stringify({ templateVersion: "2.0" }),
  };
  const bases = {};
  for (const [rel, { base, ours, theirs }] of Object.entries(rows)) {
    files[J(rel)] = ours;
    files[J(`${rel}.harness-new`)] = theirs;
    bases[rel] = base;
  }
  const git = (args) => {
    if (args[0] === "ls-tree") return `${args.at(-1)}\n`;
    if (args[0] === "show") {
      const rel = args[1].slice(args[1].indexOf(":") + 1);
      if (bases[rel] != null) return bases[rel];
    }
    if (args[0] === "cat-file" || args[0] === "status") return "";
    throw new Error(`no such object ${args.join(" ")}`);
  };
  return { fs: fakeFs(files), git };
}
const planOver = ({ fs, git }) =>
  planSidecars({
    fsLike: fs,
    root: ROOT,
    gitRunner: git,
    stockHashes: {},
    previousCommit: "SHA",
    upstreamDir: "/up",
    currentVersion: "2.0",
  });

test("subsumed: a file already holding upstream's change is KEEP_LOCAL, auto, base moved", () => {
  const SUB = ".playdreams/scripts/sub.mjs";
  const p = upstreamProject({
    [SUB]: { base: txt(SUB_BASE), ours: txt(SUB_OURS), theirs: txt(SUB_THEIRS) },
  });
  const e = planOver(p).entries[0];
  assert.equal(e.verdict, "KEEP_LOCAL");
  assert.equal(e.confidence, "subsumed");
  assert.equal(e.auto, true);
  assert.match(e.evidence, /already contains every upstream change since your base \(1 hunks\)/);
  const res = runResolveSidecars({
    root: ROOT,
    argv: ["--apply-safe"],
    out: capture().out,
    fsLike: p.fs,
    gitRunner: p.git,
    requireClean: false,
    previousCommit: "SHA",
    upstreamDir: "/up",
  });
  assert.deepEqual(res.appliedFiles, [
    { file: SUB, verdict: "KEEP_LOCAL", confidence: "subsumed" },
  ]);
  assert.equal(p.fs.existsSync(J(`${SUB}.harness-new`)), false, "sidecar removed");
  assert.equal(p.fs._store.get(J(SUB)), txt(SUB_OURS), "the file is never written");
  const rec = JSON.parse(p.fs._store.get(J(".playdreams/install-base/manifest.json")));
  assert.equal(rec.files[SUB], hashContent(txt(SUB_THEIRS)), "base moved to upstream's bytes");
});

test("subsumed is not risk-free: a never-auto file stays in the residue", () => {
  const p = upstreamProject({
    [NEVER]: { base: txt(SUB_BASE), ours: txt(SUB_OURS), theirs: txt(SUB_THEIRS) },
  });
  const e = planOver(p).entries[0];
  assert.equal(e.confidence, "subsumed");
  assert.equal(e.auto, false);
  assert.match(e.neverAuto, /never resolved automatically/);
});

test("the two-function case is never 'already merged': upstream's block in alpha still lands", () => {
  const TWO = ".playdreams/scripts/two.mjs";
  const p = upstreamProject({
    [TWO]: { base: txt(TWO_BASE), ours: txt(TWO_OURS), theirs: txt(TWO_THEIRS) },
  });
  const e = planOver(p).entries[0];
  assert.notEqual(e.confidence, "subsumed");
  assert.notEqual(e.verdict, "KEEP_LOCAL", "a KEEP_LOCAL here would drop alpha's new block");
  if (e.verdict === "MERGED") {
    const merged = e.merged.replace(/\r\n/g, "\n");
    assert.ok(merged.startsWith(txt(TWO_THEIRS.slice(0, 6))), "alpha holds the block");
    assert.ok(merged.includes("startFast();"), "and beta keeps the project's edit");
  } else assert.equal(e.auto, false);
});

test("dotenv: an example with one new key auto-resolves; .env itself is never even read", () => {
  const EX = ".env.publisher.example";
  const p = upstreamProject({
    [EX]: {
      base: "# key\nPUB_NAME=\n",
      ours: "# key\nPUB_NAME=placeholder-of-mine\n",
      theirs: "# key\nPUB_NAME=\n# PUB_REGION=eu\n",
    },
    ".env": { base: "", ours: "REAL=do-not-read\n", theirs: "REAL=\n" },
  });
  const reads = [];
  const realRead = p.fs.readFileSync;
  p.fs.readFileSync = (path, ...rest) => {
    reads.push(String(path).replaceAll("\\", "/"));
    return realRead(path, ...rest);
  };
  const plan = planOver(p);
  assert.ok(
    !reads.some((r) => /\/\.env(\.harness-new)?$/.test(r)),
    `.env or its sidecar was read: ${reads}`,
  );
  const by = Object.fromEntries(plan.entries.map((e) => [e.file, e]));
  assert.equal(by[EX].verdict, "MERGED");
  assert.equal(by[EX].confidence, "keys-added");
  assert.equal(by[EX].auto, true);
  assert.equal(by[EX].evidence, "added 1 new key(s): PUB_REGION");
  assert.equal(by[EX].merged, "# key\nPUB_NAME=placeholder-of-mine\n# PUB_REGION=eu\n");
  assert.equal(by[".env"].auto, false);
  assert.match(by[".env"].neverAuto, /never resolved automatically/);
  const rendered = renderPlan(plan, { apply: false }).join("\n");
  assert.ok(!rendered.includes("placeholder-of-mine") && !rendered.includes("do-not-read"));
});

// --- the persona OVERLAY verdict (lib/persona-overlay-migrate.mjs), over real persona files ---

const CIVI = ".playdreams/personas/civi/agent.md";
const CIVI_OVL = ".playdreams/var/civi/persona.md";
function personaProject({ ours, theirs, base }) {
  const root = makeTempDir("rs-persona-");
  for (const rel of [
    ".playdreams/personas/roles.json",
    ".playdreams/personas/capabilities.json",
    ".playdreams/personas/_base",
    ".playdreams/scripts/playdreams-mcp/pinned-catalogue.json",
    ".playdreams/scripts/playdreams-mcp/local-tools.json",
  ]) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    cpSync(join(HARNESS_ROOT, rel), join(root, rel), { recursive: true });
  }
  mkdirSync(dirname(join(root, CIVI)), { recursive: true });
  writeFileSync(join(root, CIVI), ours);
  writeFileSync(join(root, `${CIVI}.harness-new`), theirs);
  writeBaseRecord(root, {
    version: "1",
    commit: null,
    files: { [CIVI]: hashContent(base) },
    blobs: new Map([[hashContent(base), base]]),
  });
  return root;
}
const civiRole = () => readFileSync(join(HARNESS_ROOT, CIVI), "utf8").replace(/\r\n/g, "\n");
const insertAfter = (text, prefix, line) => {
  const l = text.split("\n");
  l.splice(l.findIndex((x) => x.startsWith(prefix)) + 1, 0, line);
  return l.join("\n");
};

test("OVERLAY: inline persona lines move to the overlay; agent.md takes upstream's", () => {
  const base = civiRole();
  const ours = insertAfter(
    base,
    "- **Conflict is information**",
    "- Always ask about the platform.",
  );
  const theirs = base.replace(
    "## Return (one question at a time)",
    "## Return (one question, always)",
  );
  const root = personaProject({ ours, theirs, base });
  const plan = planSidecars({ root, gitRunner: () => "" });
  const [e] = plan.entries;
  assert.equal(e.verdict, "OVERLAY", e.evidence);
  assert.equal(e.auto, true);
  applyPlan({ root, plan });
  assert.equal(readFileSync(join(root, CIVI), "utf8"), theirs);
  assert.equal(
    readFileSync(join(root, CIVI_OVL), "utf8"),
    "## Decisions (your heuristic)\n- Always ask about the platform.\n",
  );
});

test("OVERLAY: a combination that would not compose stays MERGE, neither file written", () => {
  const base = civiRole();
  const ours = insertAfter(base, "- **Conflict is information**", "- Mine.");
  const theirs = base.replace("---\n\n#", "---\n\n{{> no-such-fragment}}\n#");
  const root = personaProject({ ours, theirs, base });
  const plan = planSidecars({ root, gitRunner: () => "" });
  const [e] = plan.entries;
  assert.notEqual(e.verdict, "OVERLAY");
  assert.equal(e.auto, false);
  applyPlan({ root, plan });
  assert.equal(readFileSync(join(root, CIVI), "utf8"), ours);
  assert.ok(!existsSync(join(root, CIVI_OVL)));
});

test("a clean merge that would land one block twice is held as MERGE", () => {
  const DUP = ".playdreams/scripts/dup.mjs";
  const block = Array.from({ length: 8 }, (_, i) => `  step${i}();`);
  const base = ["function a() {", "  a0();", "}", "function b() {", "  b0();", "}"];
  // Both sides add the same 8-line block, each in a different function.
  const theirs = ["function a() {", "  a0();", ...block, "}", ...base.slice(3)];
  const ours = [...base.slice(0, 4), "  b0();", ...block, "}"];
  const p = upstreamProject({ [DUP]: { base: txt(base), ours: txt(ours), theirs: txt(theirs) } });
  const e = planOver(p).entries[0];
  assert.equal(e.verdict, "MERGE");
  assert.equal(e.auto, false);
  assert.match(e.evidence, /block twice/);
});
