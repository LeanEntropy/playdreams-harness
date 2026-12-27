#!/usr/bin/env node
// tool-currency — which external tools this project uses, how current each is, and the offered
// update. ADVISORY, never a gate: the harness recommends; the user decides and applies.
// status/dismiss/snooze read caches only. `plan` fetches the registry document to pin an exact
// version + integrity (saved 24 h); `apply` installs exactly that plan, transactionally.
//   node .playdreams/scripts/tool-currency.mjs status [--json]
//   node .playdreams/scripts/tool-currency.mjs install [--offline] [--dry-run]  # what the project needs
//   node .playdreams/scripts/tool-currency.mjs plan <id>          # exact version, integrity, steps
//   node .playdreams/scripts/tool-currency.mjs apply <plan-id>    # install exactly that plan
//   node .playdreams/scripts/tool-currency.mjs recover            # resume / roll back a crashed one
//   node .playdreams/scripts/tool-currency.mjs dismiss <id>       # until the condition changes
//   node .playdreams/scripts/tool-currency.mjs snooze <id> [--days n]   # at most 7 days
//   node .playdreams/scripts/tool-currency.mjs migrate [--finish]  # the mcp-external migration
//   [--root <dir>]  (default: the current directory)
// <id> is a tool id (context7, godot, phaser, ...), a per-location key (phaser@prototypes/foo), or a
// [models] line id (models:new:<slug>, models:recommend:<role>, models:missing:<role>).
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { dismissModel, isModelsId, snoozeModel } from "./codex-models-banner.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { migrateCommand } from "./lib/mcp-external-cli.mjs";
import { applyCommand, pinPlans, recoverCommand, settleAll } from "./lib/tool-currency-cli.mjs";
import { extraStatusRows, statusCell } from "./lib/tool-health-scan.mjs";
import { installCommand } from "./lib/tool-install.mjs";
import { APPLY_CLASSES } from "./lib/tool-plan.mjs";
import { UNITY_VERIFIED } from "./lib/unity-verified.mjs";
import {
  assessAll,
  dismiss,
  matchItems,
  SNOOZE_MAX_DAYS,
  snooze,
} from "./tool-currency-alerts.mjs";
import { guidedSteps, toolById } from "./tool-registry.mjs";
import { absent, report, verdict } from "./verdict.mjs";

const TOOL = "tool-currency";

export const RESPONSIBILITY =
  "This changes a tool in your project or on your machine. The harness recommends; you decide.";

const pad = (s, n) => String(s ?? "-").padEnd(n);
// Frozen export name (U11): older importers still read UNITY_PENDING; it now carries the verified text.
export const UNITY_PENDING = UNITY_VERIFIED;
// Below a floor / in a known-bad range / off a pair rule is info only: the tool still runs.
const shown = (status) => (status === "unsupported" ? "info (still runs)" : status);
const majorOf = (v) => /^(\d+)\./.exec(String(v ?? ""))?.[1] ?? null;

// The plugin has no move of its own but the CLI is off its major: the joint offer is the CLI half.
function cliHalf(snap, plugin) {
  const cli = snap.items.find((x) => x.id === "unity-mcp-cli");
  const pm = majorOf(plugin.installed);
  if (!cli?.recommended || pm === null || majorOf(cli.installed) === pm) return null;
  if (majorOf(cli.recommended) !== pm) return null;
  return `  joint:       the plugin needs no move; the CLI half (${cli.installed} → ${cli.recommended}, the plugin's major) is: tool-currency.mjs plan unity-mcp-cli`;
}

function latestEntry(root, id, version) {
  try {
    const c = JSON.parse(
      nodeFs.readFileSync(nodePath.join(root, ".playdreams/var/state/tool-latest.json"), "utf8"),
    );
    return {
      entry: c?.tools?.[id] ?? null,
      hit: c?.tools?.[id]?.versions?.find((v) => v.version === version) ?? null,
    };
  } catch {
    return { entry: null, hit: null };
  }
}

export function statusText(snap) {
  const c = snap.context;
  const head = `[tools] engine ${c.engine ?? "unknown"}, targets ${c.targets?.join(",") || "-"}, lane ${c.lane}${c.enabled ? "" : " (toolCurrency.enabled is false: no banner)"}`;
  if (!snap.items.length && !snap.health?.length)
    return `${head}\n(no tracked tool found in this project)`;
  const rows = snap.items.map((i) => {
    const ver = i.noOffer ? `ref ${i.ref}` : (i.installed ?? "?");
    const rec =
      i.recommended && i.status.startsWith("outdated")
        ? ` → ${i.recommended} (${i.recommendedVerified ? `verified on ${snap.os}` : "unverified"})`
        : "";
    const why =
      i.status === "unsupported" || i.status === "unknown" ? `  [${i.reasons.join("; ")}]` : "";
    const cell = statusCell(i.health); // broken / unsafe / unverifiable replace the currency cell
    return `${pad(i.key, 34)} ${pad(ver, 14)} ${pad(i.label, 9)} ${cell ?? `${i.noOffer ? "no offer" : shown(i.status)}${rec}${why}`}`;
  });
  rows.push(...extraStatusRows(snap.health ?? [], snap.items, pad));
  const extra = snap.godotMinor
    ? [
        `godot-minor: Godot ${snap.godotMinor.recommended} is available (${snap.godotMinor.on}); the game moves only with /upgrade-engine`,
      ]
    : [];
  return [head, ...rows, ...extra].join("\n");
}

export function planText(root, snap, id) {
  const hits = matchItems(snap, id);
  if (!hits.length)
    return {
      ok: false,
      text: `[tools] no tool "${id}" in this project. Run: tool-currency.mjs status`,
    };
  const out = [];
  for (const i of hits) {
    if (i.key === "godot-minor") {
      out.push(
        `Godot ${i.recommended} (project on ${i.installed}): a minor switch is deliberate — run /upgrade-engine and follow its checklist.`,
      );
      continue;
    }
    const tool = toolById(i.id);
    out.push(`${i.name}${i.where ? ` (${i.where})` : ""}`);
    out.push(`  installed:   ${i.installed ?? "unknown"} (${i.label}, from ${i.source})`);
    out.push(
      `  status:      ${i.noOffer ? "no offer" : shown(i.status)}${i.reasons?.length ? ` — ${i.reasons.join("; ")}` : ""}`,
    );
    if (i.id === "unity-plugin") out.push(`  verified:    ${UNITY_VERIFIED}`);
    const half =
      i.id === "unity-plugin" && (!i.recommended || i.recommended === i.installed)
        ? cliHalf(snap, i)
        : null;
    if (half) out.push(half);
    if (i.noOffer) {
      out.push(
        `  ${i.readingNote ?? "a Git or file: reference — the harness makes no offer"} (${i.ref})`,
      );
      continue;
    }
    if (!i.recommended) {
      out.push(
        "  recommended: none (no cached upstream version passes the policy and the release age yet)",
      );
      if (i.note) out.push(`  note:        ${i.note}`);
      out.push(`  official:    ${tool.url}`);
      continue;
    }
    const { hit } = latestEntry(root, i.id, i.recommended);
    out.push(
      `  recommended: ${i.recommended} exactly${hit?.publishedAt ? `, published ${hit.publishedAt.slice(0, 10)}` : ""} (${i.recommendedVerified ? `verified on ${snap.os}` : "unverified: no recorded check on this OS"})`,
    );
    if (i.note) out.push(`  note:        ${i.note}`);
    out.push("  steps:");
    const steps = guidedSteps(tool, {
      version: i.recommended,
      where: i.where ?? "the game directory",
    });
    for (const [n, s] of steps.entries()) out.push(`    ${n + 1}. ${s}`);
    out.push(`  official:    ${tool.url}`);
  }
  out.push("", RESPONSIBILITY);
  return { ok: true, text: out.join("\n") };
}

// Failures go through the verdict contract: a missing argument or unknown command is a fail (1), an
// id this project does not have is absent (3). The read-only commands exit 0. `plan` for a class
// apply can install, `apply` and `recover` return a Promise of the exit code.
export function main(
  args,
  { root = process.cwd(), print = console.log, now = Date.now(), fetchFn, applyOpts = {} } = {},
) {
  const io = { log: print, error: print };
  const at = args.indexOf("--root");
  const r = at >= 0 && args[at + 1] ? args[at + 1] : root;
  const [cmd, id] = args.filter(
    (a, i) => !a.startsWith("--") && args[i - 1] !== "--root" && args[i - 1] !== "--days",
  );
  const missing = () =>
    report(TOOL, absent(`no tool "${id}" in this project — run: tool-currency.mjs status`), io);
  if (cmd === "status" || !cmd) {
    settleAll(r);
    const snap = assessAll(r, { now });
    print(args.includes("--json") ? JSON.stringify(snap, null, 2) : statusText(snap));
    return 0;
  }
  if (cmd === "migrate") return migrateCommand(r, { args, print });
  if (cmd === "install") return installCommand(r, { args, print, now, fetchFn, ...applyOpts });
  if (cmd === "recover") return recoverCommand(r, { print, ...applyOpts });
  if (!id) return report(TOOL, verdict({ status: "fail", reason: `${cmd} needs a tool id` }), io);
  if (cmd === "apply") return applyCommand(r, id, { args, print, now, ...applyOpts });
  if (cmd === "plan") {
    const snap = assessAll(r, { now });
    const p = planText(r, snap, id);
    if (!p.ok) return missing();
    const pinnable = matchItems(snap, id).some(
      (i) => !i.noOffer && APPLY_CLASSES.has(toolById(i.id)?.class),
    );
    if (!pinnable) {
      print(p.text);
      return 0;
    }
    return pinPlans(r, snap, id, { fetchFn, now }).then(({ lines, saved, errors }) => {
      print(p.text.slice(0, -RESPONSIBILITY.length).trimEnd());
      for (const l of ["", ...lines, "", RESPONSIBILITY]) print(l);
      return saved.length || !errors.length ? 0 : 2;
    });
  }
  const refused = (x) =>
    x?.refused === "unsafe" &&
    print(
      `[tools] ${id} is unsafe (below its security floor): it cannot be dismissed or snoozed — run: node .playdreams/scripts/tool-currency.mjs install`,
    );
  if (cmd === "dismiss") {
    const d = (isModelsId(id) ? dismissModel : dismiss)(r, id, { now });
    if (refused(d)) return 1;
    if (!d.ok) return missing();
    print(`[tools] dismissed ${id} until its version, reason or recommended target changes.`);
    return 0;
  }
  if (cmd === "snooze") {
    const di = args.indexOf("--days");
    const s = (isModelsId(id) ? snoozeModel : snooze)(
      r,
      id,
      di >= 0 ? Number(args[di + 1]) : SNOOZE_MAX_DAYS,
      { now },
    );
    if (refused(s)) return 1;
    print(`[tools] snoozed ${id} for ${s.days} day(s), until ${s.until}.`);
    return 0;
  }
  const reason = `unknown command "${cmd}" (status | install [--offline] [--dry-run] | plan <id> | apply <plan-id> | recover | dismiss <id> | snooze <id> [--days n] | migrate [--finish])`;
  return report(TOOL, verdict({ status: "fail", reason }), io);
}

if (isEntrypoint(import.meta.url))
  Promise.resolve(main(process.argv.slice(2))).then((code) => process.exit(code));
