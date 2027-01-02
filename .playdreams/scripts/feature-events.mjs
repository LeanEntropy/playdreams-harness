#!/usr/bin/env node
// feature-events — CLI over the authoritative feature event store: feedback, approvals and acceptances.
// The store (lib/feature-events-store.mjs) is `<main checkout>/.playdreams/var/state/
// feature-events.jsonl`, append-only, hash-chained, locked. Run from any worktree: every write lands
// in the main checkout.
//
//   append --kind feedback --feature <ID> --source <s> --author <who> --text @-|<text>
//          [--url <artifact url>] [--page <p>] [--comment-id <id>]
//          (the CLI fallback for raw feedback the hooks could not capture; deduped like the hooks)
//   list [--feature <ID>] [--kind <k>] [--json]
//   verify-chain
//   register-page --feature <ID> --url <artifact url>   (the capture reminder watches this page)
//   (every subcommand takes --root <dir>; it is resolved to that tree's main checkout)
//
// `append` writes `feedback` only. Every other kind has ONE writer and is refused here: `rule-added` /
// `feedback-dismissed` (feature-contract.mjs add|dismiss), `reference-proposed` / `reference-approved`
// / `asset-approved` (feature-reference.mjs propose|approve|approve-asset), `accepted-for-release` /
// `acceptance-withdrawn` (feature-accept.mjs). No subcommand
// takes a timestamp: `at` is always the clock at the write.
//
// Exit (verdict.mjs EXIT): 0 ok · 1 refused, usage or chain broken · 2 lock busy · 3 no store yet
// (list / verify-chain of an absent store).
import "./lib/script-run.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { assertFeatureId } from "./lib/feature-contract-core.mjs";
import {
  appendEvents,
  EVENTS_REL,
  eventsRoot,
  isOwnerFeedback,
  KINDS,
  readEvents,
  registerPage,
  resolveEvent,
  sha256,
  verifyChain,
} from "./lib/feature-events-store.mjs";
import { matchPrompt } from "./lib/owner-prompts.mjs";
import { EXIT } from "./verdict.mjs";

export function usage(msg) {
  return Object.assign(new Error(msg), { code: "USAGE" });
}

/** argv -> { cmd, flags }. Only `allowed` flags (value or boolean); anything else is refused. */
export function parseFlags(argv, allowed, bools = [], multi = []) {
  const [cmd, ...rest] = argv;
  const flags = {};
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (!t.startsWith("--")) throw usage(`unexpected argument ${t}`);
    const k = t.slice(2);
    if (bools.includes(k)) {
      flags[k] = true;
      continue;
    }
    if (!allowed.includes(k)) throw usage(`unknown flag --${k}`);
    if (multi.includes(k)) {
      const vals = [];
      while (i + 1 < rest.length && !rest[i + 1].startsWith("--")) vals.push(rest[++i]);
      if (!vals.length) throw usage(`--${k} needs a value`);
      flags[k] = vals.join(",");
      continue;
    }
    if (i + 1 >= rest.length) throw usage(`--${k} needs a value`);
    flags[k] = rest[++i];
  }
  return { cmd, flags };
}

export function need(flags, k, cmd) {
  if (flags[k] == null || flags[k] === "") throw usage(`${cmd} needs --${k}`);
  return flags[k];
}

/** Stdin (`@-`) or inline text; never `@<file>` (it would read any file into the store). */
export function readText(v, readStdin, what = "--text") {
  if (v == null) throw usage(`${what} @- (stdin) or the text is required`);
  if (v === "@-") return String(readStdin()).replace(/(?:\r?\n)+$/, "");
  if (v.startsWith("@")) throw usage(`${what} ${v}: only @- (stdin) or inline text, never @<file>`);
  return v;
}

/** The event a --source names, or a USAGE error saying it does not exist. */
export function sourceEvent(events, ref) {
  const e = resolveEvent(events, ref);
  if (!e) throw usage(`--source ${ref}: no such event in ${EVENTS_REL} (a seq, or a feedback id)`);
  return e;
}

export const APPROVAL_KINDS = ["reference-approved", "asset-approved"];

/**
 * The owner statement an approval or acceptance rests on: hook-captured feedback from an `owner`
 * comment, a reference/asset approval event (`--source <seq|feedback id>`), or an owner prompt
 * matched by hash (`--source-quote @-|<words>`). Anything else is refused with the reason.
 * Returns { sourceSeq, sourcePrompt }.
 */
export function ownerSource(root, events, flags, readStdin, cmd) {
  if (flags["source-quote"] != null) {
    if (flags.source) throw usage("give --source or --source-quote, not both");
    const p = matchPrompt(root, readText(flags["source-quote"], readStdin, "--source-quote"));
    if (!p)
      throw usage("--source-quote matches no recorded owner prompt (whole, line or sentence)");
    const sourcePrompt = { at: p.at, session: p.session ?? null, messageId: p.messageId ?? null };
    return { sourceSeq: null, sourcePrompt };
  }
  const ref = need(flags, "source", cmd);
  const e = sourceEvent(events, ref);
  if (isOwnerFeedback(e) || APPROVAL_KINDS.includes(e.kind))
    return { sourceSeq: e.seq, sourcePrompt: null };
  let why = `a ${e.kind} event is not an owner statement`;
  if (e.kind === "feedback")
    why =
      e.via === "cli" || e.verified === false
        ? "CLI-appended feedback is unverified"
        : e.elided
          ? "an elided marker carries no words"
          : `its author's access is ${e.access ?? "unknown"}, not owner`;
  throw usage(
    `--source ${ref}: ${why}. Use hook-captured owner feedback, a reference/asset approval, or ` +
      "--source-quote <the owner's words>",
  );
}

function appendRow(flags, readStdin) {
  const kind = need(flags, "kind", "append");
  const feature = assertFeatureId(need(flags, "feature", "append"));
  if (kind === "feedback") {
    const text = readText(flags.text, readStdin);
    if (!text.trim()) throw usage("feedback --text is empty");
    const source = need(flags, "source", "append");
    const fingerprint = sha256(`${source}\n${text}`).slice(0, 32);
    const row = {
      kind,
      feature,
      source,
      commentId: flags["comment-id"] ?? null,
      fingerprint,
      author: need(flags, "author", "append"),
      url: flags.url ?? null,
      page: flags.page ?? null,
      readAt: null,
      // Unverified by construction: the author is self-declared, so no access is recorded and the
      // row never counts as the owner's words (isOwnerFeedback).
      access: null,
      via: "cli",
      verified: false,
      text,
    };
    return (existing) =>
      existing.some(
        (e) =>
          e.kind === "feedback" &&
          (e.fingerprint === fingerprint || (row.commentId && e.commentId === row.commentId)),
      )
        ? []
        : [row];
  }
  if (KINDS.includes(kind))
    throw usage(
      `append --kind ${kind} is refused: append writes feedback only. rule-added / ` +
        "feedback-dismissed come from feature-contract.mjs add|dismiss, reference-proposed / " +
        "reference-approved / asset-approved from feature-reference.mjs propose|approve|approve-asset, " +
        "acceptances from feature-accept.mjs",
    );
  throw usage(`unknown --kind ${kind} (append writes feedback only)`);
}

function summary(e) {
  if (e.kind === "feedback")
    return e.elided
      ? `elided ${e.elided} ${e.scope} ${e.source}`
      : `${e.author ?? "?"} ${e.source} :: ${String(e.text ?? "")
          .split("\n")[0]
          .slice(0, 80)}`;
  const keys = Object.keys(e).filter(
    (k) => !["seq", "at", "kind", "feature", "prevSha256"].includes(k),
  );
  return keys.map((k) => `${k}=${JSON.stringify(e[k])}`).join(" ");
}

/** Run one subcommand. Returns { code, out, err }; never exits (testable in-process). */
export function run(
  argv,
  { cwd = process.cwd(), readStdin = () => readFileSync(0, "utf8"), now, lockOpts } = {},
) {
  let cmd;
  try {
    const p = parseFlags(
      argv,
      [
        "root",
        "kind",
        "feature",
        "source",
        "author",
        "text",
        "url",
        "page",
        "comment-id",
        "source-quote",
        "reference",
        "commit",
        "asset",
        "sha256",
        "note",
      ],
      ["json"],
    );
    cmd = p.cmd;
    const { flags } = p;
    const root = eventsRoot(flags.root ?? cwd);
    const wopts = { ...(now ? { now } : {}), lockOpts };
    switch (cmd) {
      case "append": {
        const written = appendEvents(root, appendRow(flags, readStdin), wopts);
        if (!written.length) return ok(`already archived (no new event)`);
        return ok(written.map((e) => `appended seq ${e.seq} ${e.kind} ${e.feature}`).join("\n"));
      }
      case "list": {
        if (!existsSync(join(root, EVENTS_REL)))
          return { code: EXIT.absent, out: "", err: `no event store yet (${EVENTS_REL})` };
        if (flags.feature) assertFeatureId(flags.feature);
        const rows = readEvents(root).filter(
          (e) =>
            (!flags.feature || e.feature === flags.feature) &&
            (!flags.kind || e.kind === flags.kind),
        );
        if (flags.json) return ok(JSON.stringify(rows, null, 2));
        return ok(
          rows
            .map((e) => `${e.seq} ${e.at} ${e.kind} ${e.feature ?? "-"} ${summary(e)}`)
            .join("\n"),
        );
      }
      case "verify-chain": {
        if (!existsSync(join(root, EVENTS_REL)))
          return { code: EXIT.absent, out: "", err: `no event store yet (${EVENTS_REL})` };
        const v = verifyChain(root);
        if (v.ok) return ok(`chain ok: ${v.count} event(s)`);
        const b = v.break;
        return {
          code: EXIT.fail,
          out: "",
          err: `chain BROKEN at line ${b.line}${b.seq != null ? ` (seq ${b.seq})` : ""}: ${b.reason}`,
        };
      }
      case "register-page": {
        const feature = assertFeatureId(need(flags, "feature", cmd));
        const r = registerPage(root, { feature, url: need(flags, "url", cmd) }, wopts);
        return ok(`registered ${r.key} -> ${feature}`);
      }
      default:
        throw usage(
          "usage: feature-events.mjs append|list|verify-chain|register-page … (see header)",
        );
    }
  } catch (e) {
    const lock = e.code === "LOCK_BUSY" || e.code === "LOCK_UNVERIFIABLE";
    return {
      code: lock ? EXIT.unverifiable : EXIT.fail,
      out: "",
      err: `feature-events ${cmd ?? ""}: ${e.message}`,
    };
  }
}

const ok = (out) => ({ code: EXIT.pass, out, err: "" });

if (isEntrypoint(import.meta.url)) {
  const r = run(process.argv.slice(2));
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
}
