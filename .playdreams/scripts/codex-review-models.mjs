// `codex-review.mjs models …` — the Codex reviewer's model selection, families, prices and catalog.
// USER-TRIGGERED like the wrapper itself. None of these commands makes a model call:
//   models show [--json]            accepted model per role, its family tier and cost (or the owner's
//                                   project pin), the policy's recommendation, every family, the price
//                                   table, cost ceiling, catalog state (no spawn)
//   models accept <role> <model>    the ONLY command that changes what runs (from: "user"); run it
//                                   only after the user picks
//   models compare <a> <b>          catalog descriptions, attestations, cost class, evaluations; changes nothing
//   models doctor                   resolved executable + version (one `--version` spawn), catalog
//                                   state, a ~/.codex/config.toml default model absent from the catalog
//                                   (reported, never edited)
//   models --refresh                one `codex debug models` spawn (no tokens), then the digest
//   models ceiling <low|standard|high>  OWNER-RUN ONLY (the codex-exec guard denies it to agents):
//                                   the highest cost class a review may run in this project
// `doctor` also reports the auth mode (ChatGPT login or API key) from one `codex doctor` spawn.
import { readFileSync } from "node:fs";
import nodePath from "node:path";
import { readDoctor, resolveBin } from "./codex-review-launch.mjs";
import {
  codexHome,
  readCatalog,
  readDigest,
  resolvedCliVersion,
  syncDigest,
} from "./lib/codex-catalog.mjs";
import { authMode, authText } from "./lib/codex-doctor.mjs";
import {
  ACCEPT_NOTICE,
  acceptModel,
  attestationFor,
  currentSelection,
  familyTierOf,
  idOk,
  loadModelsPolicy,
  ROLES,
  setCostCeiling,
  UNKNOWN_FAMILY,
  unknownFamilyNotice,
} from "./lib/codex-models.mjs";
import { fallForwardModel } from "./lib/codex-resolve.mjs";
// Namespace import: a project may keep an edited, older model-router.mjs; a named import of an export
// an old copy lacks would be a load-time SyntaxError. Feature-detect instead.
import * as router from "./model-router.mjs";
import { repoRoot as findRepoRoot } from "./paths.mjs";
import { EXIT, MARK } from "./verdict.mjs";

const TOOL = "codex-review models";

function context(root) {
  const policy = loadModelsPolicy(root);
  const selection = currentSelection(root, policy);
  const digest = readDigest(root);
  const catalog = readCatalog({ priorIdentityHash: digest?.baseline?.identityHash ?? null });
  return { policy, selection, catalog };
}

// Spend is worded from the cost class and the dated price, never from the capability tier.
const priceText = (p) =>
  p
    ? `($${p.inputPerMTok}/$${p.outputPerMTok} per MTok, ${p.asOf ?? "undated"})`
    : "(family default)";
const windowText = (x) =>
  x.minEffort && x.maxEffort
    ? `effort ${x.minEffort}..${x.maxEffort}`
    : x.maxEffort
      ? `effort <= ${x.maxEffort}`
      : x.minEffort
        ? `effort >= ${x.minEffort}`
        : "";
const attText = (a) =>
  a
    ? `${a.label} -> ${a.tier}, cost ${a.costClass} ${priceText(a.price)}${windowText(a) ? `, ${windowText(a)}` : ""}${a.provenance ? ` (${a.provenance.reason ?? "no reason"}, ${a.provenance.at ?? "?"})` : ""}`
    : "not a model id";
const familyText = ([f, e]) =>
  `${f} -> ${e.tier} (${[`cost ${e.costClass}`, windowText(e), e.minCli ? `codex >= ${e.minCli}` : ""].filter(Boolean).join(", ")})`;
const listed = (catalog, m) => catalog.models.find((x) => x.slug === m) ?? null;
const catText = (c) =>
  `${c.state}${c.fetchedAt ? `, fetched ${c.fetchedAt.slice(0, 16)}Z` : ""}, ${c.models.length} models (${c.models.filter((m) => m.hidden).length} hidden)${c.clientVersion ? `, written by codex ${c.clientVersion}` : ""}`;

export function showData(root) {
  const { policy, selection, catalog } = context(root);
  const roles = ROLES.filter((r) => selection.accepted[r] || policy.recommended[r]).map((role) => {
    const a = selection.accepted[role] ?? null;
    const att = a ? attestationFor(a.model, policy, selection) : null;
    // What a default-floor review runs instead (the resolver's fall-forward); null when this one runs.
    const author = router.DEFAULT_REVIEW_TIER ?? "opus";
    const belowFloor =
      typeof router.canReview === "function" && (!att || !router.canReview(att.tier, author));
    const standIn = belowFloor
      ? fallForwardModel(role, { policy, selection, catalog, author, exclude: a?.model })
      : null;
    return {
      role,
      accepted: a,
      attestation: att,
      standIn,
      inCatalog: a ? Boolean(listed(catalog, a.model)) : null,
      recommended: policy.recommended[role] ?? null,
    };
  });
  return {
    roles,
    pendingMigration: selection.pending,
    costCeiling: selection.costCeiling ?? policy.costCeiling,
    catalog: { ...catalog, path: undefined },
    families: Object.entries(policy.families),
    unknownFamily: { tier: UNKNOWN_FAMILY.tier, costClass: UNKNOWN_FAMILY.costClass },
    pricing: { asOf: policy.pricing.asOf, count: Object.keys(policy.pricing.models).length },
  };
}

export function showText(d) {
  const out = ["[models] Codex reviewer selection (this project)"];
  for (const r of d.roles) {
    const a = r.accepted;
    out.push(
      a
        ? `  ${r.role.padEnd(18)} ${a.model}  accepted ${a.acceptedAt?.slice(0, 10) ?? "on first run"} (${a.from ?? "?"})`
        : `  ${r.role.padEnd(18)} (none accepted)`,
    );
    if (a) out.push(`    tier:        ${attText(r.attestation)}`);
    if (r.standIn)
      out.push(
        `    below the default reviewer floor (${router.DEFAULT_REVIEW_TIER ?? "opus"}): those reviews run ${r.standIn} automatically; \`models accept\` is optional`,
      );
    if (a)
      out.push(
        `    catalog:     ${r.inCatalog ? "listed" : `not listed (catalog ${d.catalog.state})`}`,
      );
    if (r.recommended)
      out.push(
        `    harness recommends: ${r.recommended}${a?.model === r.recommended ? " (same)" : " — `models accept` optionally makes it the saved default"}`,
      );
  }
  if (d.pendingMigration)
    out.push(
      "  (no selection file yet: the first review run records the line above as from: migration)",
    );
  out.push(`  cost ceiling: ${d.costCeiling}`);
  out.push(`  catalog: ${catText(d.catalog)}`);
  out.push(
    "  approved for review: every Codex model; its tier is its family's (the id's last segment)",
  );
  out.push(
    `  families: ${d.families.map(familyText).join(", ")}; any other -> ${d.unknownFamily.tier} (cost ${d.unknownFamily.costClass})`,
  );
  out.push(
    d.pricing.count
      ? `  prices: ${d.pricing.count} model(s), as of ${d.pricing.asOf ?? "undated"} (a priced model's cost class comes from its price)`
      : "  prices: none (family defaults apply)",
  );
  return out.join("\n");
}

export function compareText(root, a, b) {
  const { policy, selection, catalog } = context(root);
  const out = [];
  for (const m of [a, b]) {
    const e = listed(catalog, m);
    out.push(m);
    out.push(
      `  catalog:     ${e ? `${e.displayName ?? m} — "${e.description ?? ""}" (priority ${e.priority ?? "?"}, ${e.visibility ?? "?"}, effort ${e.reasoningLevels.join("/") || "?"})` : `not listed (catalog ${catalog.state})`}`,
    );
    const att = attestationFor(m, policy, selection);
    out.push(`  tier:        ${attText(att)}`);
    if (att?.minCli) out.push(`  minCli:      ${att.minCli}`);
    const evals = policy.evaluations.filter((x) => x.model === m);
    out.push(
      `  evaluations: ${evals.length ? evals.map((x) => `${x.type} ${x.at}${x.judgment ? ` (${x.judgment})` : ""}`).join("; ") : "none (not evaluated)"}`,
    );
    const roles = ROLES.filter((r) => selection.accepted[r]?.model === m);
    const recs = ROLES.filter((r) => policy.recommended[r] === m);
    if (roles.length) out.push(`  accepted for: ${roles.join(", ")}`);
    if (recs.length) out.push(`  recommended for: ${recs.join(", ")}`);
  }
  out.push(
    "",
    "Nothing was changed. To switch: codex-review.mjs models accept <role> <model> (after you pick).",
  );
  return out.join("\n");
}

/** The top-level `model = "…"` of a config.toml, and nothing else from the file. */
export function configDefaultModel(text) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (/^\s*\[/.test(line)) return null;
    const m = /^\s*model\s*=\s*["']([^"']{1,64})["']/.exec(line);
    if (m) return m[1];
  }
  return null;
}

export function doctorText(root, { bin = resolveBin(), version, doctor } = {}) {
  const { catalog } = context(root);
  const v = version !== undefined ? version : resolvedCliVersion(bin, { root });
  const out = [
    `[models] codex executable: ${bin} (version ${v ?? "unknown"})`,
    `  catalog: ${catText(catalog)}`,
    `  auth: ${authText(authMode(doctor !== undefined ? doctor : readDoctor(bin)))}`,
  ];
  let cfg = null;
  try {
    cfg = configDefaultModel(readFileSync(nodePath.join(codexHome(), "config.toml"), "utf8"));
  } catch {
    /* no config.toml */
  }
  if (cfg && idOk(cfg))
    out.push(
      listed(catalog, cfg)
        ? `  config.toml default model: ${cfg} (listed; the wrapper never relies on it, it always passes --model)`
        : `  config.toml default model: ${cfg} is absent from your current Codex catalog. The wrapper always passes --model, so reviews are unaffected; edit or remove it yourself if you run codex directly. The harness never edits that file.`,
    );
  return out.join("\n");
}

export async function modelsMain(
  args,
  { root = findRepoRoot(import.meta.url), print = console.log, now = Date.now() } = {},
) {
  const pos = args.filter((a) => !a.startsWith("--"));
  const [cmd, x, y] = pos;
  const failWith = (msg, code = EXIT.fail) => {
    print(`${MARK.fail} ${TOOL}: ${msg}`);
    return code;
  };
  if (args.includes("--refresh") || cmd === "refresh") {
    const { insideRoot } = await import("./tool-refresh-jobs.mjs");
    try {
      const r = syncDigest(root, { bin: resolveBin(), insideRoot, now });
      print(
        `${r.state === "fresh" ? MARK.pass : MARK.unverifiable} ${TOOL}: catalog ${r.state}, ${r.models} models`,
      );
      return r.state === "fresh" ? EXIT.pass : EXIT.unverifiable;
    } catch (e) {
      return failWith(e.message);
    }
  }
  if (!cmd || cmd === "show") {
    const d = showData(root);
    print(args.includes("--json") ? JSON.stringify(d, null, 2) : showText(d));
    return EXIT.pass;
  }
  if (cmd === "accept") {
    if (!x || !y) return failWith(`accept needs <role> <model> (roles: ${ROLES.join(", ")})`);
    let r;
    try {
      r = acceptModel(root, x, y, { now });
    } catch (e) {
      return failWith(e.message);
    }
    const { policy, catalog } = context(root);
    print(ACCEPT_NOTICE);
    print(`${MARK.pass} ${TOOL}: ${r.role} ${r.prev ?? "(none)"} -> ${r.model}`);
    const fam = familyTierOf(r.model, policy.families);
    if (fam && !fam.known) print(`  ${MARK.unverifiable} ${unknownFamilyNotice(fam)}`);
    if (!listed(catalog, r.model))
      print(
        `  ${MARK.unverifiable} ${r.model} is not in your Codex catalog (${catalog.state}): refresh (models --refresh) or run with --accept-unlisted.`,
      );
    return EXIT.pass;
  }
  if (cmd === "compare") {
    if (!x || !y) return failWith("compare needs two model ids");
    print(compareText(root, x, y));
    return EXIT.pass;
  }
  if (cmd === "ceiling") {
    if (!x) return failWith("ceiling needs <low|standard|high>");
    let r;
    try {
      r = setCostCeiling(root, x, { now });
    } catch (e) {
      return failWith(e.message);
    }
    print(ACCEPT_NOTICE);
    print(`${MARK.pass} ${TOOL}: cost ceiling ${r.prev ?? "(none)"} -> ${r.ceiling}`);
    return EXIT.pass;
  }
  if (cmd === "doctor") {
    print(doctorText(root));
    return EXIT.pass;
  }
  return failWith(
    `unknown models command "${cmd}" (show | accept <role> <model> | compare <a> <b> | doctor | ceiling <class> | --refresh)`,
  );
}
