// Opt-in compact results (plan R8.2). Only the tools result-size.test.mjs measured as oversized take
// them, and only when the caller asks: without `page` / `detail` a call returns today's result byte
// for byte. Lists take `page: { offset, limit }` and answer `total`, `truncated`, `nextOffset` and
// rows up to PAGE_BYTES serialized bytes; a single row over the budget comes back as
// `{ id, oversized: true, bytes }`, loadable in full by its show call (art_list: art_show {artId};
// art_trash_list: art_trash_list {trash_id}). Writes take `detail: "receipt"` and answer
// `{ ok, id, changed }` whenever the full answer carries nothing the caller must act on
// (studio_settings_set: id "settings", loaded by studio_settings_get); otherwise the full answer.
// invoke (action-registry.mjs) takes these arguments off before validation, so approvals and
// confirm digests never see them, and toolsFor lists them on the MCP tool.
import { validateArgs } from "./action-schema.mjs";

export const PAGE_BYTES = 8192;
export const PAGE_LIMIT = 50;

// Every byte of these two schemas is in every session's tool list (context-budget.test.mjs), so
// they carry no descriptions: _art-studio.md documents them.
const PAGE = {
  type: "object",
  properties: {
    offset: { type: "integer", minimum: 0 },
    limit: { type: "integer", minimum: 1, maximum: 100 },
  },
  additionalProperties: false,
};
const DETAIL = { type: "string", enum: ["full", "receipt"] };

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const size = (v) => Buffer.byteLength(JSON.stringify(v));
const filled = (v) =>
  Array.isArray(v)
    ? v.length > 0
    : v && typeof v === "object"
      ? Object.keys(v).length > 0
      : Boolean(v);

/** The list tools: their rows, the row id, and (`window`) how a page reaches a self-paging handler. */
const LISTS = {
  art_list: {
    rows: (r) => r?.untrusted?.items,
    put: (r, rows) => ({ ...r, untrusted: { ...r.untrusted, items: rows } }),
    id: (row) => row.artId,
    window: (args, { offset, limit }) => ({ ...args, offset, limit }),
    total: (r) => r.total,
    native: ["offset", "limit"],
  },
  art_trash_list: {
    rows: (r) => r?.entries,
    put: (r, rows) => ({ ...r, entries: rows }),
    id: (row) => row.trashId,
  },
};
// Every applied Settings write answers with the whole Settings view; a filed budget request or a
// confirm step is something to act on, so those keep the full answer.
const RECEIPTS = {
  studio_settings_set: (r) => {
    if (r?.ok !== true || !r.settings || filled(r.requested)) return null;
    return { ok: true, id: "settings", changed: filled(r.applied) };
  },
};

/** The extra MCP input properties of tool `name`: { page } or { detail } or {}. */
export function compactProps(name) {
  if (LISTS[name]) return { page: PAGE };
  if (RECEIPTS[name]) return { detail: DETAIL };
  return {};
}

/** Rows up to `budget` serialized bytes; a row over it alone becomes a stub. Always >= 1 row. */
export function budgetRows(rows, budget, idOf) {
  const out = [];
  let used = 2; // the array's brackets
  for (const row of rows) {
    const b = size(row);
    const item = b > budget - 2 ? { id: idOf(row) ?? null, oversized: true, bytes: b } : row;
    const cost = size(item) + (out.length ? 1 : 0);
    if (out.length && used + cost > budget) break;
    out.push(item);
    used += cost;
  }
  return out;
}

const refuse = (errors, at) =>
  fail(
    400,
    "BAD_ARGS",
    errors.join("; ").replace(/^args|; args/g, (m) => `${m}.${at}`),
  );

/**
 * split(name, args, { budget }) → { args, finish(result) }: the call's own args with `page` /
 * `detail` taken off (a page becomes the handler's window), and the shaping of its result. Neither
 * argument present → finish is the identity, so the default result is untouched. `budget` (bytes,
 * PAGE_BYTES when absent) is a test seam, never a tool argument. Throws BAD_ARGS.
 */
export function split(name, args, { budget } = {}) {
  const same = { args, finish: (r) => r };
  if (!args || typeof args !== "object" || Array.isArray(args)) return same;
  if (LISTS[name] && Object.hasOwn(args, "page"))
    return pageSplit(LISTS[name], args, budget ?? PAGE_BYTES);
  const receipt = RECEIPTS[name];
  if (!receipt || !Object.hasOwn(args, "detail")) return same;
  const { detail, ...rest } = args;
  const errors = validateArgs(DETAIL, detail);
  if (errors.length) throw refuse(errors, "detail");
  return { args: rest, finish: detail === "receipt" ? (r) => receipt(r) ?? r : (r) => r };
}

function pageSplit(list, args, budget) {
  const { page, ...rest } = args;
  const errors = validateArgs(PAGE, page);
  if (errors.length) throw refuse(errors, "page");
  for (const k of list.native ?? [])
    if (Object.hasOwn(rest, k)) throw fail(400, "BAD_ARGS", `pass ${k} inside page, not beside it`);
  const offset = page.offset ?? 0;
  const limit = page.limit ?? PAGE_LIMIT;
  const windowed = Boolean(list.window);
  return {
    args: windowed ? list.window(rest, { offset, limit }) : rest,
    finish: (r) => {
      const all = list.rows(r);
      if (!Array.isArray(all)) return r; // an error or confirm shape: as is
      const rows = budgetRows(windowed ? all : all.slice(offset, offset + limit), budget, list.id);
      const total = windowed ? list.total(r) : all.length;
      const next = offset + rows.length;
      const more = next < total ? { nextOffset: next } : {};
      return { total, truncated: next < total, ...more, ...list.put(r, rows) };
    },
  };
}
