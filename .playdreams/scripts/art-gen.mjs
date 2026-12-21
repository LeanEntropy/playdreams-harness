// art-gen — Jen's ONE recorded front door to image generation. The studio page is optional.
//   node .playdreams/scripts/art-gen.mjs generate --prompt "<text>" [--model m] [--out art/x.png] ...
//   node .playdreams/scripts/art-gen.mjs generate --batch roster.json | --layer name:what ...
//   node .playdreams/scripts/art-gen.mjs quote <same flags>       (prices the job, spends nothing)
//   node .playdreams/scripts/art-gen.mjs images [--subject s] ... | image --id i-NNN | list ...
// Every jen-generate-cli flag works here under the same name (art-gen-args.mjs FLAGS). Every run,
// headless or through the studio, takes the same path: the stored plan is written first (prompt,
// refs + sha256, art direction, quote), then reserve() + one job record per image, then
// jen-generate-cli spawns, then each output is stored in the image collection the Images page
// lists (lineage included) and copied to --out. Consent is per JOB (art-gen-consent.mjs): at or
// below the approval threshold, or within an owner-set daily limit, it runs headless; above it a
// durable spend approval is filed (the open studio shows its card too) and the human approves it by
// typing `approve spend <id>` in the chat or on the card; with no studio the answer is
// APPROVAL_REQUIRED (exit 5) carrying the id, nothing spent. Retry with --approval-request <id>.
// Over the monthly budget it refuses BUDGET_EXCEEDED. An agent never approves its own spend.
// Exit 0 ok, 1 refused/failed, 3 no backend key, 5 APPROVAL_REQUIRED.
import "./lib/script-run.mjs";
import {
  FLAGS,
  parseFlags,
  READ_FLAGS,
  readTable,
  SUBCOMMANDS,
  TAKE_QUOTE_FLAGS,
} from "./art-gen-args.mjs";
import { foldPerceive } from "./art-gen-args-perceive.mjs";
import { humanApproval, notHumanTerminal, spendGate, unpricedText } from "./art-gen-consent.mjs";
import { loadFiles } from "./art-gen-files.mjs";
import { localStudioDeps } from "./art-gen-host.mjs";
import { humanOnlyActions } from "./art-gen-job.mjs";
import { perceiveDecode } from "./art-gen-perceive-decode.mjs";
import { actorFromEnv } from "./art-registry-record-build.mjs";
import { resolveWriteTarget } from "./art-write-root.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { canonicalModelId } from "./image-model-profiles.mjs";
import { ACTIONS, invoke } from "./playdreams-mcp/action-registry.mjs";
import { applyDefaults } from "./playdreams-mcp/action-schema.mjs";
import { projectRoot } from "./playdreams-mcp/config.mjs";
import { imageDetail, imageLineage, queryImages } from "./sprite-studio-api-image-ops.mjs";
import { precheckCaps, spendCaps } from "./sprite-studio-budget.mjs";
import { readJson } from "./sprite-studio-fs.mjs";
import { paths } from "./sprite-studio-paths.mjs";
import { report, verdict } from "./verdict.mjs";

export { AGENT_ENV_MARKERS, agentMarkers, usdText } from "./art-gen-consent.mjs";
export const EXIT = Object.freeze({
  OK: 0,
  REFUSED: 1,
  NO_BACKEND: 3,
  NO_HOST: 4,
  APPROVAL_REQUIRED: 5,
});
export const USAGE = `usage: art-gen.mjs <${Object.keys(SUBCOMMANDS).join("|")}> [--<flag> <value> ...]`;
const GEN = "art_generate_image";
const refused = (code, error) => ({ status: "refused", code, error });

/** argv -> { cmd, read?, args, approvalRequest?, approveUsd?, dryRun, batchPath?, layersPath? } | { error }. */
export function parseArgs(argv) {
  const [cmd, ...rest] = argv;
  if (!SUBCOMMANDS[cmd]) return { error: USAGE };
  try {
    if (READ_FLAGS[cmd]) return { cmd, read: true, args: parseFlags(rest, readTable(cmd)) };
    const table = cmd === "quote" ? { ...FLAGS, ...TAKE_QUOTE_FLAGS } : FLAGS;
    const {
      approvalRequest,
      approveUsd,
      dryRun,
      approveCost: _inert,
      batchPath,
      layersPath,
      ...args
    } = foldPerceive(parseFlags(rest, table));
    return {
      cmd,
      action: GEN,
      paid: cmd === "generate",
      args,
      approvalRequest,
      approveUsd,
      dryRun: Boolean(dryRun),
      batchPath,
      layersPath,
    };
  } catch (e) {
    return { error: `${USAGE} (${e.message})` };
  }
}

export { connectHost } from "./art-gen-host.mjs";

const CODE_EXIT = {
  NO_BACKEND: EXIT.NO_BACKEND,
  NO_HOST: EXIT.NO_HOST,
  APPROVAL_REQUIRED: EXIT.APPROVAL_REQUIRED,
};
const exitFor = (out) =>
  CODE_EXIT[out?.code] ?? (out?.status === "refused" || out?.ok === false ? EXIT.REFUSED : EXIT.OK);

const genEntry = () => ACTIONS.find((a) => a.name === GEN);
const quoteJob = async (args, deps) =>
  genEntry().quote(applyDefaults(genEntry().schema, args), deps);

async function readCmd(p, deps) {
  const root = deps.studio.root;
  if (p.cmd === "images")
    return { ok: true, ...queryImages(root, new URLSearchParams(p.args).toString()) };
  if (p.cmd === "image") {
    if (!p.args.id) return refused("BAD_ARGS", "image needs --id i-NNN");
    return {
      ok: true,
      image: imageDetail(root, p.args.id),
      lineage: imageLineage(root, p.args.id),
    };
  }
  return invoke("art_list", p.args, { via: "mcp" }, { deps });
}

async function quoteCmd(args, deps) {
  if (args.prompt || args.batch || args.layers || args.perceive)
    return { ok: true, ...(await quoteJob(args, deps)) };
  const pick = [
    "kind",
    "backend",
    "model",
    "size",
    "quality",
    "count",
    "durationSec",
    "aspectRatio",
    "provider",
  ];
  const q = Object.fromEntries(pick.filter((k) => args[k] !== undefined).map((k) => [k, args[k]]));
  return invoke("art_quote", q, { via: "mcp" }, { deps });
}

/**
 * run(argv, { env, stdin, stdout, root, cwd, localDeps(root) }) -> { code, out }.
 * Every job runs in this process (never forwarded to a studio host); `localDeps` the in-process
 * deps ({ studio }) every headless run uses. `stdin`/`stdout` are the TTY streams (tests inject).
 * Every write (--out, the layer manifest) lands in the checkout holding `cwd` (default: the process
 * cwd; an injected root alone means that root): refused when the cwd is in no checkout.
 */
export async function run(argv, o = {}) {
  const { env = process.env, root = projectRoot(env) } = o;
  const cwd = o.cwd ?? (o.root ? o.root : process.cwd());
  const { stdin = process.stdin, stdout = process.stdout } = o;
  const localDeps = o.localDeps ?? localStudioDeps;
  if (argv[0] === "perceive-decode") return perceiveDecode(argv.slice(1), { root, cwd, localDeps });
  const p = parseArgs(argv);
  if (p.error) return { code: EXIT.REFUSED, out: refused("BAD_ARGS", p.error) };
  const actor = actorFromEnv(env);
  const human = actor.type === "human" && actor.name === "cli";
  const stamp = human ? {} : { pd_actor: `${actor.type}:${actor.name ?? "unknown"}` };
  const done = (out) => ({ code: exitFor(out), out });
  try {
    if (p.approveUsd !== undefined) {
      const why = notHumanTerminal({ env, stdin, stdout });
      if (why)
        return done(
          refused(
            "SELF_APPROVAL",
            `--approve-usd is a human terminal's own approval, and ${why}: a caller may not approve its own spend. Run without it: at or below the approval threshold the job runs headless; above it, ask the human to approve (the studio card, or this command in their own terminal).`,
          ),
        );
    }
    if (p.read) return done(await readCmd(p, await localDeps(root)));
    // The target names itself in the result (`target`); --batch/--layers files are read from it.
    const target = resolveWriteTarget(root, { cwd });
    const args = loadFiles(p, target.root);
    const w = { workdir: target.root };
    if (p.cmd === "quote")
      return done(await quoteCmd(args, { ...(await localDeps(root)), target }));
    // A dry run quotes and stops: no studio, no approval lookup, nothing reserved (sol review #8).
    const deps = { ...(await localDeps(root)), target };
    const studio = deps.studio;
    const q = await quoteJob(args, deps);
    if (p.dryRun) return done({ ok: true, status: "dry-run", recorded: false, quote: q });
    // The limits come from the project config; the env may only tighten them. The same caps go
    // to the precheck and, through deps, to reserve(): nothing downstream re-reads the env. The job
    // always runs HERE, under these limits (sol review #6); an open studio lists its durable ask.
    const caps = spendCaps(studio.repoRoot ?? root, env);
    const pinned = { ...deps, studio: { ...studio, caps } };
    // A retry whose reservation already exists replays it, so it is not prechecked as new spend.
    const replay =
      p.approvalRequest && readJson(paths(studio.root).idemFile(p.approvalRequest), null);
    if (!replay)
      precheckCaps(studio.root, {
        worstCaseUsd: q.usd,
        models: (q.items ?? []).map((i) => canonicalModelId(i.model)),
        itemUsd: (q.items ?? []).map((i) => i.usd),
        caps,
        runStartedAt: studio.runStartedAt,
        now: studio.now,
      });
    if (p.approveUsd !== undefined)
      return done(
        await invoke(
          GEN,
          { ...args, ...w },
          { via: "mcp" },
          {
            actions: humanOnlyActions(ACTIONS),
            deps: pinned,
            approvals: humanApproval(p.approveUsd, { stdin, stdout }),
          },
        ),
      );
    // A declared price is a human's call, whatever the threshold says.
    if (args.allowUnpricedSpend !== undefined)
      return done({ ...refused("APPROVAL_REQUIRED", unpricedText(q.usd)), quote: q });
    const r = await invoke(
      GEN,
      { ...args, ...stamp, ...w },
      { via: "mcp", ...(p.approvalRequest ? { approvalRequest: p.approvalRequest } : {}) },
      { deps: pinned, approvals: spendGate(caps) },
    );
    // An ask is exit 5 (APPROVAL_REQUIRED) with the id and the chat phrase: nothing spent yet.
    return done(
      r?.status === "needs_confirmation" ? { ...r, code: "APPROVAL_REQUIRED", quote: q } : r,
    );
  } catch (e) {
    return done(refused(typeof e?.code === "string" ? e.code : "FAILED", String(e?.message ?? e)));
  }
}

// The exit code through the verdict contract: ok = pass, refused = fail; the documented specific
// codes 3/4/5 stay (callers branch on them). The verdict line goes to stderr; stdout is the JSON.
const toStderr = { log: (t) => console.error(t), error: (t) => console.error(t) };
export function exitVia(cmd, { code, out }, io = toStderr) {
  const v =
    code === EXIT.OK
      ? verdict({ status: "pass", checked: 1, of: 1, unit: "art-gen command(s)", subject: cmd })
      : verdict({ status: "fail", reason: `${out?.code ?? "FAILED"}: ${out?.error ?? "refused"}` });
  const contract = report("art-gen", v, io);
  return code === EXIT.OK || code === EXIT.REFUSED ? contract : code;
}

if (isEntrypoint(import.meta.url)) {
  run(process.argv.slice(2)).then((r) => {
    console.log(JSON.stringify(r.out, null, 2));
    process.exitCode = exitVia(process.argv[2], r);
  });
}
