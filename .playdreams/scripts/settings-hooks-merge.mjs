// Merge the HARNESS-OWNED hook wiring of the stock .claude/settings.json into a project's
// customized copy. settings.json is a copy-if-absent seed, so a feature whose activation lives
// there (a new hook entry, matcher or `if` filter) never reached an install that had ever
// hand-edited the file — and every real project has (env, permissions, model). The sidecar
// was the only signal, and a sidecar is a manual item nobody merges. This makes it structural.
//
// Ownership is decidable in code: an entry is harness-owned iff its command runs a file under
// .playdreams/hooks/ (any spelling: $CLAUDE_PROJECT_DIR, ${…}, relative, absolute, either
// separator). Everything else in the file — env, permissions, model, statusLine, the user's own
// hooks — is user-owned and is never rewritten; the user's entry order is preserved.
//
// Semantics per stock event + matcher: add a missing harness entry (into the group with the same
// matcher string, after the user's entries; else a new group), and update one whose command/if/
// timeout/async/asyncRewake changed in stock (matched by hook file basename, then by `if`) — an update
// MERGES, so stock owns those fields and any other field the user put on the entry survives.
//
// REMOVAL is deliberately narrow, because a wrong removal deletes someone's work. An unmatched
// entry under .playdreams/hooks/ is removed in exactly two decidable cases: its basename is in the
// stock wiring under a different event/matcher (a matcher MIGRATION — leaving it would double-run
// and double-log the hook), or the hook file it names does not exist in the target project AND is
// not in the shipped set (dead wiring). Anything else — most importantly a hook file that exists
// on disk but the harness does not ship — is the USER's, and is kept and named in the report.
// Idempotent. A file the parser cannot round-trip (JSONC) is NEVER written — it becomes a manual
// item naming the exact entries to add.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { isProfileForeign } from "./lib/engine-files.mjs";
import { dropEnabledPlugins, stockSettingsFor } from "./lib/engine-track.mjs";
import { profileSeedRel, readProfile } from "./lib/install-profile.mjs";

export const SETTINGS_REL = ".claude/settings.json";
const HOOKS_DIR_REL = ".playdreams/hooks";
const HOOK_TOKEN_RE = /(?:^|\/)\.playdreams\/hooks\/([\w.-]+\.mjs)$/;

// Shell-ish split: quoted spans stay one token, quotes stripped. Enough for `node "<path>" --x`.
function tokens(command) {
  return [...String(command).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (m) => m[1] ?? m[2] ?? m[3],
  );
}

// The hook file (basename) an entry's command runs, or null for a user-owned command.
export function hookFileOf(command) {
  if (typeof command !== "string") return null;
  for (const t of tokens(command)) {
    const m = HOOK_TOKEN_RE.exec(t.replaceAll("\\", "/"));
    if (m) return m[1];
  }
  return null;
}

// Canonical form for "did the command change": the hook path token collapses to its basename, so
// $CLAUDE_PROJECT_DIR vs ${CLAUDE_PROJECT_DIR} vs a relative or absolute path never counts.
export function normalizeCommand(command) {
  return tokens(command ?? "")
    .map((t) => {
      const m = HOOK_TOKEN_RE.exec(t.replaceAll("\\", "/"));
      return m ? `<hooks>/${m[1]}` : t;
    })
    .join(" ");
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const matcherOf = (g) => (g?.matcher == null ? "" : String(g.matcher));
const ifOf = (e) => (e?.if == null ? "" : String(e.if));
const isHarness = (e) => isObj(e) && hookFileOf(e.command) !== null;
const clone = (v) => JSON.parse(JSON.stringify(v));
// Execution-mode fields decide whether a hook blocks the turn. Stock owns them: a project copy that
// lost `asyncRewake` would run studio-rewake synchronously and hold every turn end for minutes.
const EXEC_MODE_FIELDS = ["async", "asyncRewake"];
// Fields stock only DEFAULTS: added where the project's entry has none, never changed or removed.
// `onFailure: "continue"` is the user's way out of a hook that blocks, so an update must not erase it.
export const DEFAULT_FIELDS = ["onFailure"];
const fillDefaults = (entry, from) => {
  for (const k of DEFAULT_FIELDS) if (k in from && !(k in entry)) entry[k] = clone(from[k]);
};
// `a` is the project's entry, `b` stock's.
const sameEntry = (a, b) =>
  (a.type ?? "command") === (b.type ?? "command") &&
  normalizeCommand(a.command) === normalizeCommand(b.command) &&
  ifOf(a) === ifOf(b) &&
  (a.timeout ?? null) === (b.timeout ?? null) &&
  EXEC_MODE_FIELDS.every((k) => (a[k] ?? null) === (b[k] ?? null)) &&
  DEFAULT_FIELDS.every((k) => k in a || !(k in b));

// Mutates `target` in place. Returns { changes, kept } or { error } (target left as it was, so a
// caller that hit `error` has nothing to write).
// The fields stock owns on a matched entry. Everything else the user added to it is preserved.
export const STOCK_FIELDS = ["type", "command", "if", "timeout", ...EXEC_MODE_FIELDS];

/**
 * `hookExists(basename)` answers "does .playdreams/hooks/<basename> exist in the TARGET project?".
 * It is what separates a user's own hook (file present, not shipped -> keep) from dead wiring
 * (file absent, not shipped -> remove). Defaulting to false keeps the pure-object callers honest:
 * with no filesystem to ask, nothing is a user hook.
 * `authoritative` (an engine that ships its own settings — the web track) makes the stock the whole
 * truth: a harness entry it does not list is removed even though its file still ships.
 */
export function mergeHookEntries({
  target,
  stock,
  shippedHooks = [],
  hookExists = () => false,
  authoritative = false,
}) {
  const changes = [];
  const kept = [];
  const stockHooks = isObj(stock?.hooks) ? stock.hooks : {};
  if (target.hooks == null) target.hooks = {};
  if (!isObj(target.hooks)) return { error: "`hooks` is not an object" };
  for (const [event, groups] of Object.entries(target.hooks)) {
    if (!Array.isArray(groups)) return { error: `hooks.${event} is not an array` };
    for (const g of groups)
      if (!isObj(g) || (g.hooks != null && !Array.isArray(g.hooks)))
        return { error: `a hooks.${event} group is malformed` };
  }
  const matched = new Set();
  const addedEntries = [];
  const change = (op, event, matcher, entry) => {
    const c = { op, event, matcher, hook: hookFileOf(entry.command) };
    if (ifOf(entry)) c.if = ifOf(entry);
    changes.push(c);
  };

  // 1. add / update, driven by the stock wiring
  for (const [event, groups] of Object.entries(stockHooks)) {
    if (!Array.isArray(groups)) continue;
    for (const sg of groups) {
      const stockEntries = (sg?.hooks ?? []).filter(isHarness);
      if (!stockEntries.length) continue;
      const matcher = matcherOf(sg);
      if (!target.hooks[event]) target.hooks[event] = [];
      let tg = target.hooks[event].find((g) => matcherOf(g) === matcher);
      if (!tg) {
        tg = { matcher: sg.matcher ?? "", hooks: [] };
        target.hooks[event].push(tg);
      }
      if (!tg.hooks) tg.hooks = [];
      const candidates = () => tg.hooks.filter((e) => isHarness(e) && !matched.has(e));
      for (const se of stockEntries) {
        const base = hookFileOf(se.command);
        let te = candidates().find((e) => hookFileOf(e.command) === base && ifOf(e) === ifOf(se));
        if (!te) {
          // One entry per file on both sides: a moved `if` is an update, not remove + add.
          const sameBaseStock = stockEntries.filter((e) => hookFileOf(e.command) === base);
          const sameBaseTarget = candidates().filter((e) => hookFileOf(e.command) === base);
          if (sameBaseStock.length === 1 && sameBaseTarget.length === 1) te = sameBaseTarget[0];
        }
        if (!te) {
          const added = clone(se);
          tg.hooks.push(added);
          matched.add(added);
          addedEntries.push({ event, entry: added });
          change("add", event, matcher, se);
          continue;
        }
        matched.add(te);
        if (!sameEntry(te, se)) {
          // MERGE, never replace: stock wins on the fields it owns, and a field the user
          // added to this entry (a comment key, a client-specific option) is carried over.
          const updated = { ...te };
          for (const k of STOCK_FIELDS) {
            if (k in se) updated[k] = clone(se[k]);
            else delete updated[k];
          }
          fillDefaults(updated, se);
          tg.hooks[tg.hooks.indexOf(te)] = updated;
          matched.add(updated);
          change("update", event, matcher, se);
        }
      }
    }
  }

  // 2. remove MIGRATED and DEAD harness wiring only; keep (and name) everything else. An unknown
  //    shipped set disables the dead-wiring removal: nothing can be proven dead (fail closed).
  const shipped = new Set(shippedHooks);
  const stockBases = new Set(stockEntries(stock).map((e) => hookFileOf(e.entry.command)));
  for (const [event, groups] of Object.entries(target.hooks)) {
    const emptied = new Set();
    for (const g of groups) {
      if (!g.hooks) continue;
      const before = g.hooks.length;
      g.hooks = g.hooks.filter((e) => {
        if (!isHarness(e) || matched.has(e)) return true;
        const base = hookFileOf(e.command);
        // The stock wiring names this file under another event/matcher: this entry is what the
        // migration left behind, and keeping it would double-run the hook.
        if (stockBases.has(base) || (authoritative && shipped.has(base))) {
          // The user's own value on a defaulted field moves along to the entry that replaces it.
          for (const a of addedEntries)
            if (a.event === event && hookFileOf(a.entry.command) === base)
              for (const k of DEFAULT_FIELDS) if (k in e) a.entry[k] = clone(e[k]);
          change("remove", event, matcherOf(g), e);
          return false;
        }
        // The file is really there and the harness does not ship it — it is the user's.
        if (hookExists(base)) {
          kept.push({ event, matcher: matcherOf(g), hook: base, reason: "user" });
          return true;
        }
        if (shipped.size && !shipped.has(base)) {
          change("remove", event, matcherOf(g), e);
          return false;
        }
        kept.push({ event, matcher: matcherOf(g), hook: base, reason: "shipped" });
        return true;
      });
      if (before && !g.hooks.length) emptied.add(g);
    }
    target.hooks[event] = groups.filter((g) => !emptied.has(g));
    // An authoritative stock that wires nothing for this event leaves no empty `Stop: []` behind.
    if (authoritative && !target.hooks[event].length) delete target.hooks[event];
  }
  return { changes, kept };
}

// --- text round-trip: keep the file's own indent, EOL, final newline and BOM ---

export function parseSettingsText(text) {
  const raw = String(text);
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const body = bom ? raw.slice(1) : raw;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const indent = /^([ \t]+)"/m.exec(body)?.[1] ?? "  ";
  const finalNewline = /\r?\n$/.test(body);
  try {
    const value = JSON.parse(body);
    if (!isObj(value)) return { ok: false, reason: "top level is not an object" };
    return { ok: true, value, format: { bom, eol, indent, finalNewline } };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

export function serializeSettings(
  value,
  { bom = "", eol = "\n", indent = "  ", finalNewline = true },
) {
  const text = JSON.stringify(value, null, indent).replace(/\n/g, eol);
  return bom + text + (finalNewline ? eol : "");
}

// Hook files the SOURCE ships: the hooks dir, plus whatever the stock settings references (so a
// mock or partial source still knows its own wiring). Empty => removal disabled.
export function shippedHookFiles(fsLike, sourceRoot, stock) {
  const out = new Set();
  try {
    for (const n of fsLike.readdirSync(nodePath.join(sourceRoot, HOOKS_DIR_REL)))
      if (typeof n === "string" && n.endsWith(".mjs") && !n.endsWith(".test.mjs")) out.add(n);
  } catch {
    /* unreadable — the stock references below are all we know */
  }
  for (const e of stockEntries(stock)) out.add(hookFileOf(e.entry.command));
  return [...out];
}

function stockEntries(stock) {
  const out = [];
  for (const [event, groups] of Object.entries(isObj(stock?.hooks) ? stock.hooks : {}))
    if (Array.isArray(groups))
      for (const g of groups)
        for (const entry of (g?.hooks ?? []).filter(isHarness))
          out.push({ event, matcher: matcherOf(g), entry });
  return out;
}

// status: "in-sync" | "merged" (changes; written unless dryRun) | "manual" (unparsable target —
// nothing written; `manual.entries` = stock entries whose hook file the text never mentions) |
// "skipped" (no stock or no target — nothing to merge against).
// `engine`: merge against THAT engine's stock (stockSettingsFor). An engine that ships its own
// settings (web) is authoritative; any other engine, or none, merges against the stock file as before.
// `profile`: a named install profile that ships its own settings (art) is authoritative the same way.
export function mergeSettingsHooksFile({
  fsLike = nodeFs,
  sourceRoot,
  targetPath,
  dryRun = false,
  engine = null,
  profile = null,
}) {
  const base = { changes: [], kept: [], manual: null, written: false };
  let stock;
  let targetText;
  let authoritative = false;
  let dropPlugins = [];
  try {
    const prof = readProfile(fsLike, sourceRoot, profile);
    const profRel = profileSeedRel(prof, profile, SETTINGS_REL);
    if (profRel) {
      stock = JSON.parse(fsLike.readFileSync(nodePath.join(sourceRoot, profRel), "utf8"));
      authoritative = true;
    } else ({ stock, authoritative, dropPlugins } = stockSettingsFor(fsLike, sourceRoot, engine));
    targetText = fsLike.readFileSync(targetPath, "utf8");
  } catch {
    return { ...base, status: "skipped" };
  }
  const parsed = parseSettingsText(targetText);
  const manual = (reason) => ({
    ...base,
    status: "manual",
    manual: {
      reason,
      entries: stockEntries(stock).filter((e) => !targetText.includes(hookFileOf(e.entry.command))),
    },
  });
  if (!parsed.ok) return manual(`could not parse ${SETTINGS_REL} (${parsed.reason})`);
  // A hook only another install profile ships (art's dispatchers) is not shipped HERE: wiring left
  // from that profile names a file this install removed, so it is dead wiring.
  const shippedHooks = shippedHookFiles(fsLike, sourceRoot, stock).filter(
    (h) => !isProfileForeign(`${HOOKS_DIR_REL}/${h}`, profile),
  );
  // <target>/.claude/settings.json -> <target>
  const targetRoot = nodePath.dirname(nodePath.dirname(targetPath));
  const hookExists = (base) => {
    try {
      return Boolean(base) && fsLike.existsSync(nodePath.join(targetRoot, HOOKS_DIR_REL, base));
    } catch {
      return false;
    }
  };
  const res = mergeHookEntries({
    target: parsed.value,
    stock,
    shippedHooks,
    hookExists,
    authoritative,
  });
  if (res.error) return manual(`${SETTINGS_REL}: ${res.error}`);
  for (const id of dropEnabledPlugins(parsed.value, dropPlugins))
    res.changes.push({ op: "remove", event: "enabledPlugins", matcher: "", hook: id });
  if (!res.changes.length) return { ...base, kept: res.kept, status: "in-sync" };
  if (!dryRun) fsLike.writeFileSync(targetPath, serializeSettings(parsed.value, parsed.format));
  return { ...base, changes: res.changes, kept: res.kept, status: "merged", written: !dryRun };
}

const slot = (c) => `${c.event}[${c.matcher === "" ? "(all)" : c.matcher}] ${c.hook}`;

// The floor for the `if` spawn filter (https://code.claude.com/docs/en/hooks). Older clients
// IGNORE `if` and spawn every entry in a matching group — correct, just far more processes. The
// installer cannot know the client's version, so this is a printed note, never a gate.
export const MIN_CLIENT_VERSION = "2.1.85";
export const MIN_CLIENT_NOTE = `requires Claude Code >= ${MIN_CLIENT_VERSION} for the \`if\` spawn filter (older clients run each entry on every matching tool call)`;

// One line per change + a summary. `tag` is the caller's prefix ("[install]" / "[update]").
export function renderSettingsHooksReport(r, tag = "[install]") {
  if (!r || r.status === "skipped") return [];
  if (r.status === "in-sync")
    return [`${tag} ${SETTINGS_REL}: harness hook wiring already in sync`];
  if (r.status === "manual") {
    const lines = [
      `${tag} MANUAL — ${r.manual.reason}; it was NOT changed. Harness hook entries provably missing from it:`,
    ];
    for (const e of r.manual.entries)
      lines.push(
        `    hooks.${e.event}[matcher ${JSON.stringify(e.matcher)}] += ${JSON.stringify(e.entry)}`,
      );
    if (!r.manual.entries.length) lines.push("    (none provably missing — verify by hand)");
    return lines;
  }
  const verb = r.written
    ? { add: "added", update: "updated", remove: "removed" }
    : { add: "would add", update: "would update", remove: "would remove" };
  const lines = r.changes.map((c) => `${tag} ${verb[c.op]} ${slot(c)}${c.if ? ` if=${c.if}` : ""}`);
  const n = (op) => r.changes.filter((c) => c.op === op).length;
  lines.push(
    `${tag} ${SETTINGS_REL}: harness hook wiring ${r.written ? "merged" : "needs merging"} — ${n("add")} added, ${n("update")} updated, ${n("remove")} removed; your env/permissions/hooks untouched`,
  );
  for (const [reason, why] of [
    ["user", "user hook under .playdreams/hooks/"],
    ["shipped", "file still ships"],
  ]) {
    const ks = r.kept.filter((k) => (k.reason ?? "shipped") === reason);
    if (ks.length)
      lines.push(
        `${tag} note: ${ks.length} hook entr${ks.length === 1 ? "y" : "ies"} not in stock kept as-is (${why}): ${ks.map(slot).join(", ")}`,
      );
  }
  // The `if` field is a SPAWN FILTER: a client that does not understand it runs the entry on every
  // matching tool call instead of only the matching paths. Say so once, where the wiring lands.
  if (r.changes.some((c) => c.if)) lines.push(`${tag} note: ${MIN_CLIENT_NOTE}`);
  return lines;
}
