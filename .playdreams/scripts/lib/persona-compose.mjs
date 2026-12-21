// THE PERSONA COMPOSER (agent base/role-layer plan D4–D7, D11, D12; 7.3). A role-layer persona file
// (`layer: role` in its frontmatter) is composed at build time from the role registry
// (.playdreams/personas/roles.json), its capability grants (lib/persona-tools.mjs) and the shared
// base fragments (.playdreams/personas/_base/<name>.md, included as `{{> name}}`, inline or as a
// whole line). Fragments may use scalars `{{role.<key>}}` (a string field of the entry; `log` is the log's path); no nesting, conditionals or loops. The
// frontmatter (name, description, tools, model) is generated. The revision is three hashes: role
// (body + registry entry + tools), base (included fragments in order), deps (declared dependency
// files; a missing one hashes as `absent`). A file without `layer:` is legacy: passed through as
// today. Target-agnostic: composePersona returns data; claudeAgentText serializes it. Every error
// throws naming the file (and line); the caller decides that a failed persona is never written.
import { createHash } from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import { readToolInputs, resolveTools } from "./persona-tools.mjs";
import { loadRoles } from "./roles.mjs";

export const BASE_DIR_REL = ".playdreams/personas/_base";
export const ROLES_REL = ".playdreams/personas/roles.json";
const ROLE_KEYS = ["name", "layer", "variant"];
const INCLUDE_RE = /\{\{>\s*([^}\s]*)\s*\}\}/g;
const SCALAR_RE = /\{\{role\.([^}]*)\}\}/g;
const FM_RE = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;

const lf = (s) => String(s).replace(/\r\n/g, "\n");
const hash = (parts) =>
  createHash("sha256").update(parts.map(lf).join("\0"), "utf8").digest("hex").slice(0, 12);

/** Frontmatter `{ fields, rest }` of LF text, or null when there is none. */
function frontmatter(text) {
  const m = FM_RE.exec(text);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split("\n")) {
    const kv = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(line);
    if (kv) fields[kv[1]] = kv[2].trim();
  }
  return { fields, rest: m[2], fmLines: m[1].split("\n").length + 2 };
}

/** True when `text` is a role-layer persona file (its frontmatter says `layer: role`). */
export const isRoleLayer = (text) => frontmatter(lf(text))?.fields.layer === "role";

function readMaybe(fsLike, abs) {
  try {
    return fsLike.readFileSync(abs, "utf8");
  } catch {
    return null;
  }
}

function scalars(id, entry) {
  const out = { id };
  for (const [k, v] of Object.entries(entry)) if (typeof v === "string") out[k] = v;
  if (typeof entry.log?.path === "string") out.log = entry.log.path;
  return out;
}

// The body with every include replaced; returns { body, included: [{ name, text }] }.
function renderBody(rest, { rel, line0, fragment, vars }) {
  const included = [];
  const lines = rest.split("\n").map((line, i) =>
    line.replace(INCLUDE_RE, (_, name) => {
      const at = `${rel}:${line0 + i}`;
      if (included.some((f) => f.name === name))
        throw new Error(`${at}: {{> ${name}}} included twice`);
      const raw = fragment(name, at);
      if (raw.includes("{{>")) throw new Error(`${at}: fragment ${name} nests an include`);
      const text = raw.replace(SCALAR_RE, (_m, key) => {
        if (!Object.hasOwn(vars, key))
          throw new Error(`${at}: fragment ${name} uses unknown {{role.${key}}}`);
        return vars[key];
      });
      included.push({ name, text: raw });
      return text;
    }),
  );
  const body = lines.join("\n");
  const left = body.split("\n").findIndex((l) => l.includes("{{"));
  if (left !== -1) throw new Error(`${rel}:${line0 + left}: a literal {{ is left in the output`);
  return { body, included };
}

// THE PROJECT OVERLAY (update residue fixes plan Step 6a): project-owned lines for a persona, outside
// every harness-managed scope. Plain markdown; each `## Heading` section is appended verbatim to the
// end of the role section with the same heading; unmatched sections and text before the first
// heading go last, under `## Project additions`. Capped; `{{` refused. Never part of revs.role.
export const OVERLAY_MAX_BYTES = 2048;
export const OVERLAY_MAX_LINES = 30;
export const overlayRel = (id) => `.playdreams/var/${id}/persona.md`;
const H2_RE = /^## (.*\S)\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

// Split LF text into a preamble and `## ` sections (headings inside code fences do not count).
function sections(lines) {
  const out = [{ heading: null, lines: [] }];
  let fenced = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) fenced = !fenced;
    const h = fenced ? null : H2_RE.exec(line);
    if (h) out.push({ heading: h[1], lines: [line] });
    else out[out.length - 1].lines.push(line);
  }
  return out;
}

const trimBlank = (lines) => {
  let a = 0;
  let b = lines.length;
  while (a < b && !lines[a].trim()) a++;
  while (b > a && !lines[b - 1].trim()) b--;
  return lines.slice(a, b);
};

function checkOverlay(rel, text) {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > OVERLAY_MAX_BYTES)
    throw new Error(`${rel}: the overlay is ${bytes} bytes (max ${OVERLAY_MAX_BYTES} bytes)`);
  const n = text.replace(/\n$/, "").split("\n").length;
  if (n > OVERLAY_MAX_LINES)
    throw new Error(`${rel}: the overlay is ${n} lines (max ${OVERLAY_MAX_LINES} lines)`);
  const at = text.split("\n").findIndex((l) => l.includes("{{"));
  if (at !== -1) throw new Error(`${rel}:${at + 1}: an overlay may not contain {{`);
}

/** `body` with the overlay text applied (LF in, LF out); throws naming `rel`. */
export function applyOverlay(body, overlay, rel) {
  const text = lf(overlay);
  if (!text.trim()) return body;
  checkOverlay(rel, text);
  const target = sections(body.split("\n"));
  const extra = [];
  for (const s of sections(text.split("\n"))) {
    const hit = s.heading !== null && target.find((t) => t.heading === s.heading);
    const add = trimBlank(hit ? s.lines.slice(1) : s.lines);
    if (!add.length) continue;
    if (!hit) {
      extra.push(...(extra.length ? [""] : []), ...add);
      continue;
    }
    let end = hit.lines.length; // after the section's last non-blank line (the heading at least)
    while (end > 1 && !hit.lines[end - 1].trim()) end--;
    hit.lines = [...hit.lines.slice(0, end), ...add, ...hit.lines.slice(end)];
  }
  let out = target.flatMap((t) => t.lines).join("\n");
  if (extra.length) {
    const trailing = /\n*$/.exec(out)[0];
    out = `${out.slice(0, out.length - trailing.length)}\n\n## Project additions\n\n${extra.join("\n")}\n`;
  }
  return out;
}

/**
 * Compose one persona file. -> { legacy: true } for a legacy file, else
 * { id, variant, meta: { name, description, tools, model }, rest, revs: { role, base, deps }, eol }.
 * `inputs` (persona-tools readToolInputs, or a function returning them) and `reg` are read from
 * `root` when not given; so is `overlay` (the project overlay text; null = none).
 */
export function composePersona({
  fsLike = nodeFs,
  root = ".",
  rel,
  text,
  models = {},
  inputs,
  reg,
  overlay,
}) {
  const relN = String(rel).replaceAll("\\", "/");
  const eol = String(text).includes("\r\n") ? "\r\n" : "\n";
  const fm = frontmatter(lf(text));
  if (!fm || fm.fields.layer === undefined) return { legacy: true };
  if (fm.fields.layer !== "role") throw new Error(`${relN}:1: layer must be "role"`);
  for (const k of Object.keys(fm.fields))
    if (!ROLE_KEYS.includes(k))
      throw new Error(`${relN}: frontmatter key "${k}" is generated, not written`);
  if (fsLike.existsSync(nodePath.join(root, BASE_DIR_REL, "agent.md")))
    throw new Error(`${BASE_DIR_REL}/agent.md: the base is fragments, never an agent`);
  const id = /personas\/([^/]+)\/agent\.md$/.exec(relN)?.[1];
  if (!id || fm.fields.name !== id) throw new Error(`${relN}:2: name must be "${id}"`);
  const registry = reg ?? loadRoles({ fsLike, path: nodePath.join(root, ROLES_REL) });
  const entry = registry.roles[id];
  if (entry?.kind !== "persona") throw new Error(`${relN}: "${id}" is not a registered persona`);
  const variant = fm.fields.variant ?? null;
  const v = variant ? entry.variants?.[variant] : entry;
  if (!v) throw new Error(`${relN}: ${id} has no variant "${variant}" in roles.json`);
  const fragment = (name, at) => {
    const t = readMaybe(fsLike, nodePath.join(root, BASE_DIR_REL, `${name}.md`));
    if (t == null) throw new Error(`${at}: unknown fragment {{> ${name}}}`);
    return lf(t).replace(/\n$/, "");
  };
  const { body, included } = renderBody(fm.rest, {
    rel: relN,
    line0: fm.fmLines + 1,
    fragment,
    vars: scalars(id, entry),
  });
  for (const name of v.base?.required ?? [])
    if (!included.some((f) => f.name === name))
      throw new Error(`${relN}: required fragment {{> ${name}}} is not included`);
  const resolved = typeof inputs === "function" ? inputs() : inputs;
  const tools = resolveTools({ id, variant, inputs: resolved ?? readToolInputs({ fsLike, root }) });
  const model = models[entry.modelRole] ?? entry.defaultModel;
  if (!model) throw new Error(`${relN}: no model for role ${entry.modelRole}`);
  const deps = (v.deps ?? entry.deps ?? []).flatMap((p) => [
    p,
    readMaybe(fsLike, nodePath.join(root, p)) ?? "absent",
  ]);
  const ovl =
    overlay === undefined ? readMaybe(fsLike, nodePath.join(root, overlayRel(id))) : overlay;
  return {
    id,
    variant,
    meta: { name: id, description: v.description, tools, model },
    rest: ovl == null ? body : applyOverlay(body, ovl, overlayRel(id)),
    revs: {
      role: hash([lf(text), JSON.stringify(entry), tools.join(",")]),
      base: hash(included.flatMap((f) => [f.name, f.text])),
      deps: hash(deps),
    },
    eol,
  };
}

/** The Claude Code agent file for a composed persona (frontmatter, marker with revisions, body). */
export function claudeAgentText(c, rel) {
  const { name, description, tools, model } = c.meta;
  // Comma-only join: one byte per tool, which keeps every persona under its byte ceiling.
  const fm = [`name: ${name}`, `description: ${description}`, `tools: ${tools.join(",")}`];
  if (model !== "inherit") fm.push(`model: ${model}`);
  const marker = `<!-- GENERATED from ${rel} role=${c.revs.role} base=${c.revs.base} deps=${c.revs.deps} -- do not edit here; run \`node .playdreams/scripts/projection-build.mjs\` after editing the canonical. -->`;
  const out = `---\n${fm.join("\n")}\n---\n${marker}\n\n${c.rest}`;
  return c.eol === "\r\n" ? out.replace(/\n/g, "\r\n") : out;
}

/**
 * Why a persona file would not project (null = it would): a role-layer file must compose; a legacy
 * one needs frontmatter with a `role:` line (today's transform). For --resolve's guard.
 */
export function personaProblem(opts) {
  const fm = frontmatter(lf(opts.text));
  if (!fm) return "no frontmatter";
  if (fm.fields.layer === undefined) return fm.fields.role ? null : "legacy persona without role:";
  try {
    composePersona(opts);
    return null;
  } catch (e) {
    return String(e?.message ?? e);
  }
}
