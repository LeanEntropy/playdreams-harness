// overlay-template — strict Mustache for text-overlay payloads: a top-level {{name}} with no
// matching variable FAILS instead of rendering an empty string, because overlay text must appear
// verbatim. Names inside a section resolve against the section's own context and are not
// pre-checked (standard Mustache scoping). Partials and delimiter changes are refused.
// Ported from scenario-labs/skills skills/scenario-text-overlay/scripts/templating.py (MIT, (c) 2026 Scenario).
export class MissingVariableError extends Error {}
export class TemplateError extends Error {}

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ENTITIES[c]);

function tokenize(template) {
  const tokens = [];
  let i = 0;
  while (i < template.length) {
    const open = template.indexOf("{{", i);
    if (open < 0) {
      tokens.push({ type: "text", value: template.slice(i) });
      break;
    }
    if (open > i) tokens.push({ type: "text", value: template.slice(i, open) });
    const triple = template.startsWith("{{{", open);
    const closer = triple ? "}}}" : "}}";
    const start = open + (triple ? 3 : 2);
    const close = template.indexOf(closer, start);
    if (close < 0) throw new TemplateError(`unclosed tag at offset ${open}`);
    const body = template.slice(start, close).trim();
    i = close + closer.length;
    if (triple) {
      tokens.push({ type: "raw", name: body });
      continue;
    }
    const sigil = body[0];
    const name = body.slice(1).trim();
    if (sigil === "!") continue;
    if (sigil === ">" || sigil === "=")
      throw new TemplateError(`partials and delimiter changes are not supported: {{${body}}}`);
    if (sigil === "#") tokens.push({ type: "section", name });
    else if (sigil === "^") tokens.push({ type: "inverted", name });
    else if (sigil === "/") tokens.push({ type: "close", name });
    else if (sigil === "&") tokens.push({ type: "raw", name });
    else tokens.push({ type: "var", name: body });
  }
  return tokens;
}

function buildTree(tokens) {
  const root = { name: null, children: [] };
  const stack = [root];
  for (const t of tokens) {
    const top = stack.at(-1);
    if (t.type === "section" || t.type === "inverted") {
      const node = { ...t, children: [] };
      top.children.push(node);
      stack.push(node);
    } else if (t.type === "close") {
      if (top.name !== t.name)
        throw new TemplateError(`{{/${t.name}}} closes {{#${top.name ?? "(nothing)"}}}`);
      stack.pop();
    } else top.children.push(t);
  }
  if (stack.length > 1) throw new TemplateError(`{{#${stack.at(-1).name}}} is never closed`);
  return root.children;
}

function lookup(stack, name) {
  if (name === ".") return stack.at(-1);
  const [head, ...rest] = name.split(".");
  for (let i = stack.length - 1; i >= 0; i--) {
    const ctx = stack[i];
    if (ctx !== null && typeof ctx === "object" && Object.hasOwn(ctx, head)) {
      let v = ctx[head];
      for (const k of rest) v = v !== null && typeof v === "object" ? v[k] : undefined;
      return v;
    }
  }
  return undefined;
}

function renderNodes(nodes, stack, doEscape) {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") out += n.value;
    else if (n.type === "var" || n.type === "raw") {
      const v = lookup(stack, n.name);
      const s = v === undefined || v === null || v === false ? "" : String(v);
      out += n.type === "var" && doEscape ? escapeHtml(s) : s;
    } else {
      const v = lookup(stack, n.name);
      const truthy = Array.isArray(v) ? v.length > 0 : Boolean(v);
      if (n.type === "inverted") {
        if (!truthy) out += renderNodes(n.children, stack, doEscape);
      } else if (Array.isArray(v)) {
        for (const item of v) out += renderNodes(n.children, [...stack, item], doEscape);
      } else if (truthy) {
        const next = typeof v === "object" ? [...stack, v] : stack;
        out += renderNodes(n.children, next, doEscape);
      }
    }
  }
  return out;
}

// opts.escape (default true): HTML-escape {{var}}. Read as a property, never bound to a local
// named `escape`, which would shadow the global of that name.
export function renderStrict(template, vars, opts = {}) {
  const doEscape = opts.escape !== false;
  const tree = buildTree(tokenize(String(template)));
  const missing = new Set();
  for (const n of tree) {
    if (n.type !== "var" && n.type !== "raw") continue;
    const root = n.name.split(".")[0];
    if (!Object.hasOwn(vars, root)) missing.add(root);
  }
  if (missing.size)
    throw new MissingVariableError(
      `template references undefined variable(s): ${[...missing].sort().join(", ")}`,
    );
  return renderNodes(tree, [vars], doEscape);
}

export function variablesToObject(list) {
  const out = {};
  for (const { key, value } of list) {
    if (Object.hasOwn(out, key)) throw new TemplateError(`duplicate variable key: ${key}`);
    out[key] = value;
  }
  return out;
}
