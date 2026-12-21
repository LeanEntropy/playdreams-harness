// Action registry (plan contract "Action registry"): one entry per studio/art operation. A button
// posts /api/action/<name> (invoke via "ui"); an MCP tool forwards over its link to
// /api/link/<id>/action/<name> (invoke via "mcp"). Both reach the same invoke(), which runs in the
// host worker. Entry: { name, kind: "ui"|"domain", paid, destructive, button?, description,
// schema, scope, target?, annotations?, offline?, quote?, resolve?, sampleArgs?, validate?,
// handler(args, deps, meta) }. `scope` / `target` and the per-transport `workdir` /
// X-PD-Edit-Target resolution: action-target.mjs. The art entries live in actions-art.mjs (paid
// generation), actions-art-takes.mjs (cancel, approve, reclean) and actions-art-records.mjs.
import { withPlugins } from "../lib/studio-plugins.mjs";
import { projectActions } from "../project-tabs.mjs";
import { MODEL_ONLY } from "./action-model-only.mjs";
import { applyDefaults, schemaProblems, validateArgs } from "./action-schema.mjs";
import { callTarget, labelled, scopeProblems, WORKDIR } from "./action-target.mjs";
import { ART_ACTIONS } from "./actions-art.mjs";
import { ART_DELETE_ACTIONS } from "./actions-art-delete.mjs";
import { ART_EXTRACT_ACTIONS } from "./actions-art-extract.mjs";
import { ART_IMPORT_ACTIONS } from "./actions-art-import.mjs";
import { ART_OVERLAY_ACTIONS } from "./actions-art-overlay.mjs";
import { ART_PICKER_ACTIONS } from "./actions-art-picker.mjs";
import { ART_PLAY_ACTIONS } from "./actions-art-play.mjs";
import { ART_RECORD_ACTIONS } from "./actions-art-records.mjs";
import { ART_SOURCE_ACTIONS } from "./actions-art-source.mjs";
import { ART_STAR_ACTIONS } from "./actions-art-star.mjs";
import { ART_TAKE_ACTIONS } from "./actions-art-takes.mjs";
import { ART_TEST_ACTIONS } from "./actions-art-test.mjs";
import { ART_TRASH_ACTIONS } from "./actions-art-trash.mjs";
import { STUDIO_SETTINGS_ACTIONS } from "./actions-studio-settings.mjs";
import { STUDIO_SHOT_ACTIONS } from "./actions-studio-shot.mjs";
import { STUDIO_SPRITE_RECORD_ACTIONS } from "./actions-studio-sprite-record.mjs";
import { STUDIO_SPRITES_ACTIONS } from "./actions-studio-sprites.mjs";
import { STUDIO_THREAD_ACTIONS } from "./actions-studio-thread.mjs";
import { TRANSPORT_FIELDS } from "./approvals.mjs";
import { STAMP_FIELD } from "./art-actor.mjs";
import { compactProps, split as splitCompact } from "./result-compact.mjs";
import { fallbackFailedText } from "./studio-cli-fallback.mjs";
import { STUDIO_CORE_ACTIONS, STUDIO_FALLBACK } from "./studio-tools.mjs";
import { STUDIO_UI_ACTIONS } from "./studio-ui-actions.mjs";

export const ACTIONS = [
  ...projectActions,
  ...STUDIO_CORE_ACTIONS,
  ...STUDIO_UI_ACTIONS,
  ...STUDIO_SHOT_ACTIONS,
  ...STUDIO_THREAD_ACTIONS,
  ...STUDIO_SPRITES_ACTIONS,
  ...STUDIO_SPRITE_RECORD_ACTIONS,
  ...STUDIO_SETTINGS_ACTIONS,
  ...ART_ACTIONS,
  ...ART_EXTRACT_ACTIONS,
  ...ART_TAKE_ACTIONS,
  ...ART_PICKER_ACTIONS,
  ...ART_RECORD_ACTIONS,
  ...ART_DELETE_ACTIONS,
  ...ART_STAR_ACTIONS,
  ...ART_SOURCE_ACTIONS,
  ...ART_TRASH_ACTIONS,
  ...ART_IMPORT_ACTIONS,
  ...ART_TEST_ACTIONS,
  ...ART_OVERLAY_ACTIONS,
  ...ART_PLAY_ACTIONS,
];
export const NAME_RE = /^(studio|art|char)_[a-z_]+$/;
export const KINDS = ["ui", "domain"];

export { MODEL_ONLY };

export class ActionError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * invoke(name, args, { via: "ui"|"mcp", chatId?, linkId?, pageKey?, approvalRequest?, editTarget? },
 * { actions, deps, approvals }) → the handler's result. Throws ActionError (status + code).
 * TRANSPORT_FIELDS (and a write entry's MCP `workdir`) are taken off the args before validation
 * (`approval_request` becomes meta.approvalRequest); the write target resolves after validation
 * (action-target.mjs) and reaches the handler as meta.target, quote/resolve/validate as deps.target;
 * the handler gets the validated args with schema defaults applied. A `paid` entry consults
 * `approvals.check({ entry, name, args, meta, deps })` first and fails closed: with no approvals it
 * answers 403 APPROVAL_UNAVAILABLE, and anything but `{ status: "approved" }` is returned as is
 * (e.g. needs_confirmation) without running the handler. The page key never reaches a handler.
 */
export async function invoke(
  name,
  args,
  meta = {},
  { actions = withPlugins(ACTIONS), deps = {}, approvals } = {},
) {
  const entry = actions.find((a) => a.name === name);
  if (!entry)
    throw new ActionError(404, "UNKNOWN_ACTION", `unknown action: ${String(name).slice(0, 64)}`);
  if (meta.via !== "ui" && meta.via !== "mcp")
    throw new ActionError(400, "BAD_VIA", "via must be ui or mcp");
  if (meta.via === "ui" && entry.button === false)
    throw new ActionError(404, "NO_BUTTON", `${name} has no page button`);
  const { pageKey, approvalRequest, editTarget, actor: _f, plan: _p, planDigest: _d, ...m } = meta;
  const { target: _t, ...publicMeta } = m;
  const raw = args ?? {};
  let request = typeof approvalRequest === "string" ? approvalRequest : undefined;
  let a = raw;
  let workdir;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    a = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k === "workdir" && meta.via === "mcp" && entry.scope === "write") workdir = v;
      else if (!TRANSPORT_FIELDS.includes(k)) a[k] = v;
      else if (k === "approval_request" && typeof v === "string") request ??= v;
      // The art-actor-gate stamp names the calling agent class; a button has none.
      else if (k === STAMP_FIELD && typeof v === "string" && meta.via === "mcp")
        publicMeta.actor = v;
    }
  }
  // Opt-in compact results (result-compact.mjs): `page` / `detail` never reach validation or a digest.
  let compact;
  try {
    compact = splitCompact(name, a, { budget: deps?.pageBytes });
  } catch (e) {
    throw new ActionError(e.status ?? 400, e.code ?? "BAD_ARGS", e.message);
  }
  a = compact.args;
  const errors = validateArgs(entry.schema, a);
  if (errors.length) throw new ActionError(400, "BAD_ARGS", errors.join("; "));
  a = applyDefaults(entry.schema, a);
  const wrap = (status, code, message) => new ActionError(status, code, message);
  const target = callTarget(entry, a, { via: meta.via, workdir, editTarget }, deps, wrap);
  if (target) {
    publicMeta.target = target;
    deps = { ...deps, target };
  }
  const result = await gated(entry, name, a, { publicMeta, pageKey, request, deps, approvals });
  return labelled(compact.finish(result), target);
}

async function gated(entry, name, a, { publicMeta, pageKey, request, deps, approvals }) {
  // A refusal the caller can fix (a dest outside the game dir) answers before any card is pushed.
  if (typeof entry.validate === "function") entry.validate(a, deps);
  // `resolve` pins the content (plan "Approvals bound to resolved content"): the stored plan's
  // digest joins the approval digest, and the handler runs meta.plan, never a re-render.
  const pinned =
    typeof entry.resolve === "function" ? await entry.resolve(a, deps, publicMeta) : null;
  if (pinned?.planDigest)
    Object.assign(publicMeta, { plan: pinned.plan, planDigest: pinned.planDigest });
  if (entry.destructive && !entry.paid) {
    // Destructive: the page key (the artist's own click) or an approved confirm (approvals.confirm,
    // the same card and page-key Approve as a paid request). No tool or schema field grants it.
    if (!approvals?.confirm)
      throw new ActionError(
        403,
        "APPROVAL_UNAVAILABLE",
        "destructive actions need the studio server's approvals",
      );
    const gate = await approvals.confirm({
      entry,
      name,
      args: a,
      meta: { ...publicMeta, pageKey, approvalRequest: request },
    });
    if (gate?.status !== "approved") {
      if (gate && typeof gate.status === "string") return gate;
      throw new ActionError(403, "APPROVAL_UNAVAILABLE", "the confirm check gave no answer");
    }
    return entry.handler(a, deps, { ...publicMeta, approval: gate });
  }
  if (entry.paid) {
    if (!approvals?.check)
      throw new ActionError(
        403,
        "APPROVAL_UNAVAILABLE",
        "paid actions need the studio server's approvals",
      );
    const gate = await approvals.check({
      entry,
      name,
      args: a,
      meta: { ...publicMeta, pageKey, approvalRequest: request },
      deps,
    });
    if (gate?.status !== "approved") {
      if (gate && typeof gate.status === "string") return gate;
      throw new ActionError(403, "APPROVAL_UNAVAILABLE", "the approval check gave no answer");
    }
    try {
      return await entry.handler(a, deps, { ...publicMeta, approval: gate });
    } catch (e) {
      // reserve() asked under its lock (the daily remainder went to another job meanwhile): the
      // approver files a durable approval for this request, so the human gets an id.
      if (e?.code !== "APPROVAL_REQUIRED" || gate.via !== "within-threshold" || !approvals.reask)
        throw e;
      return approvals.reask({ entry, name, args: a, meta: publicMeta, deps });
    }
  }
  return entry.handler(a, deps, publicMeta);
}

const OFFLINE = new Set(["NO_HOST", "UNREACHABLE", "ABORTED"]);
const errorResult = (text) => ({ content: [{ type: "text", text }], isError: true });
const CHAT_ID = { type: "string", description: "the chat_id of the artist message this answers" };
const APPROVAL_REQUEST = {
  type: "string",
  description:
    "the requestId of a needs_confirmation answer, after the human approved it (chat or studio); retry with the same arguments",
};
const PD_ACTOR = {
  type: "string",
  description: "stamped by the harness hook with the calling agent; any value sent is replaced",
};

/**
 * toolsFor({ forward, actions, git, local }) → tool-registry tools, one per entry. `forward(name,
 * args, { chatId })` carries the call to the host worker (studio-runtime `action`). `chat_id` is a
 * transport field: listed on every tool, stripped from the args and sent as meta.chatId. A paid
 * tool also lists `approval_request`, which travels in the args (invoke takes it off). A write
 * tool lists `workdir`, REQUIRED unless `git` is false (a project without git has one root).
 * `local(name, args, { chatId })`, when given, runs a WRITE tool in this process while no studio
 * host answers: Jen's writes never need the Studio (plan 2026-11-18 §9.1). `openFallback(args)`,
 * when given, answers an offline studio_open (the studio CLI); it resolves null to decline.
 */
export function toolsFor({
  forward,
  actions = withPlugins(ACTIONS),
  git = true,
  local,
  openFallback,
} = {}) {
  return actions.map((e) => ({
    name: e.name,
    description: e.description,
    inputSchema: {
      ...e.schema,
      properties: {
        ...e.schema.properties,
        ...compactProps(e.name),
        ...(e.scope === "write" ? { workdir: WORKDIR } : {}),
        chat_id: CHAT_ID,
        ...(e.paid || e.destructive ? { approval_request: APPROVAL_REQUEST } : {}),
        ...(/^(?:art|char)_/.test(e.name) ? { [STAMP_FIELD]: PD_ACTOR } : {}),
      },
      ...(e.scope === "write" && git
        ? { required: [...(e.schema.required ?? []), "workdir"] }
        : {}),
    },
    ...(e.annotations ? { annotations: e.annotations } : {}),
    handler: async (args = {}) => {
      const { chat_id, ...rest } = args ?? {};
      const meta = { chatId: typeof chat_id === "string" ? chat_id : undefined };
      try {
        return await forward(e.name, rest, meta);
      } catch (err) {
        if (OFFLINE.has(err?.code) && local && e.scope === "write")
          return local(e.name, rest, meta).catch((x) =>
            errorResult(`${e.name} failed: ${x?.message ?? String(x)}`),
          );
        if (OFFLINE.has(err?.code) && e.name === "studio_open") {
          const r = await Promise.resolve(openFallback?.(rest)).catch((x) => x);
          if (r instanceof Error) return errorResult(r.message);
          if (r) return r;
          return errorResult(fallbackFailedText(rest, "no studio host yet"));
        }
        if (OFFLINE.has(err?.code)) {
          if (e.offline !== undefined) return e.offline;
          return errorResult(
            `the studio is not running in this session: open it with studio_open, or run "${STUDIO_FALLBACK}" in a terminal`,
          );
        }
        return errorResult(`${e.name} failed: ${err?.message ?? String(err)}`);
      }
    },
  }));
}

/**
 * The structural rules: every entry maps to exactly one tool; every studio/art tool maps to an
 * entry; every entry has a `data-action="<name>"` element in `pageText` (or is in MODEL_ONLY);
 * every paid entry defines quote. Plus well-formed names, kinds and closed schemas. [] = holds.
 */
export function structuralProblems({ actions = ACTIONS, tools = [], pageText = "" } = {}) {
  const out = [];
  const names = new Set(actions.map((a) => a.name));
  if (names.size !== actions.length) out.push("two entries share a name");
  for (const e of actions) {
    const n = tools.filter((t) => t === e.name).length;
    if (n !== 1) out.push(`${e.name} maps to ${n} tools`);
    if (!NAME_RE.test(e.name)) out.push(`${e.name} does not match ${NAME_RE}`);
    if (!KINDS.includes(e.kind)) out.push(`${e.name} has kind ${e.kind}`);
    if (typeof e.handler !== "function") out.push(`${e.name} has no handler`);
    if (e.button === false) {
      if (!MODEL_ONLY.has(e.name)) out.push(`${e.name} has no button but is not in MODEL_ONLY`);
    } else if (!pageText.includes(`data-action="${e.name}"`))
      out.push(`${e.name} has no data-action element`);
    if (e.paid && typeof e.quote !== "function") out.push(`${e.name} is paid but defines no quote`);
    for (const p of schemaProblems(e.schema, `${e.name}.schema`)) out.push(p);
  }
  out.push(...scopeProblems(actions));
  for (const t of new Set(tools))
    if (/^(studio|art|char)_/.test(t) && !names.has(t)) out.push(`${t} has no registry entry`);
  return out;
}
