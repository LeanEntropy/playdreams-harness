// Detect owner-only launches through wrappers, nested shells and variables without executing them.
import { analyzeNode, gitAliasScripts } from "./codex-exec-node.mjs";
import { BASH, CMD, PS, SUBST, scan } from "./codex-exec-scan.mjs";
import {
  bare,
  codexVerdict,
  EXEC_WRAPPERS,
  exportVars,
  FIND_EXEC,
  isCodex,
  joinFrom,
  MAX_DEPTH,
  MAX_WORDS,
  PKG_RUNNERS,
  PREFIXES,
  PS_VALUE,
  PWSH,
  SHELLS,
  takesValue,
  unreadable,
  unsignedUpdate,
} from "./codex-exec-words.mjs";

export { BASH, CMD, PS };

/** A command word as it will run: a same-call variable, a codex-named variable, $(which codex). */
function resolveWord(w, ctx) {
  const t = w.text;
  const v = /^\$\{?(?:env:)?([A-Za-z_][\w]*)\}?$/.exec(t);
  if (v) return ctx.vars.get(v[1].toLowerCase()) ?? (/codex/i.test(v[1]) ? "codex" : t);
  const inner = w.subst ?? w.group;
  if (t.startsWith(SUBST) && inner?.length) {
    const ws = inner[0].words.map((x) => x.text);
    if (/^(?:which|where|where\.exe|get-command|gcm|type)$/i.test(ws[0] ?? ""))
      return ws.slice(1).find((x) => !x.startsWith("-")) ?? t;
    if (ws[0] === "command" && ws[1] === "-v") return ws[2] ?? t;
  }
  const x = t.replace(/\$\{?([A-Za-z_]\w*)\}?/g, (m, n) => ctx.vars.get(n.toLowerCase()) ?? m);
  return ctx.aliases.get(x.toLowerCase()) ?? x;
}

function record(ws, d, ctx) {
  const t = ws.map((w) => w.text);
  const ps = /^\$([\w:]+)=(.*)$/s.exec(t[0] ?? "");
  if (d === PS && t[1] === "=" && /^\$[\w:]+$/.test(t[0]))
    ctx.vars.set(t[0].slice(1).replace(/^env:/i, "").toLowerCase(), t[2] ?? "");
  else if (d === PS && ps) ctx.vars.set(ps[1].replace(/^env:/i, "").toLowerCase(), ps[2]);
  if (d === BASH && t[0] === "export") exportVars(t.slice(1), ctx.vars);
  if (d === PS && /^(?:set-alias|new-alias|sal|nal)$/i.test(t[0] ?? "")) {
    const pos = t.slice(1).filter((x) => !x.startsWith("-"));
    if (pos.length >= 2) ctx.aliases.set(pos[0].toLowerCase(), pos[1]);
  }
}

/** The commands a word list runs, after its prefixes, as findings pushed into `hits`. */
function analyze(ws, d, ctx, hits, cmd) {
  // Each speculative parse resolves a whole suffix. Charge its length to the shared budget.
  ctx.budget.remaining -= ws.length;
  if (ctx.budget.remaining < 0 || ctx.depth > MAX_DEPTH || ws.some((w) => w.unreadable))
    return unreadable(ws, stdinOf(cmd), hits);
  let i = 0;
  const T = (k) => (ws[k] ? resolveWord(ws[k], ctx) : undefined);
  while (i < ws.length && d !== PS && /^[A-Za-z_]\w*=/.test(ws[i].text)) {
    const [k, ...v] = ws[i].text.split("=");
    ctx.vars.set(k.toLowerCase(), v.join("="));
    i++;
  }
  if (i >= ws.length) return;
  record(ws, d, ctx);
  const again = (src, dialect, sameScope = false) => nestedScan(src, dialect, ctx, hits, sameScope);
  for (;;) {
    const t = T(i);
    if (t === undefined) return;
    const b = bare(t);
    if (b === "start" && d === PS) break;
    if (!PREFIXES.has(b)) break; // a quoted prefix word ("env") runs just the same
    if (b === "xargs") ctx = { ...ctx, xargs: true };
    i++;
    while (
      i < ws.length &&
      (ws[i].text.startsWith("-") || (b === "start" && /^\/|^$/.test(ws[i].text)))
    ) {
      const f = ws[i].text;
      if (b === "env" && /^(?:-S|--split-string)$/.test(f)) return again(T(i + 1) ?? "", BASH);
      i += takesValue(b, f) ? 2 : 1;
    }
    if (b === "env") while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i].text)) i++;
    if (b === "timeout" && i < ws.length) i++;
  }
  const t = T(i);
  const b = bare(t);
  const rest = ws.slice(i + 1).map((_w, k) => T(i + 1 + k));
  if (unsignedUpdate(t, rest, 0, hits)) return;
  if (isCodex(t)) {
    const why = codexVerdict(rest);
    if (why) hits.push({ what: why, owner: false });
    return;
  }
  if (EXEC_WRAPPERS.has(b)) {
    let from = 0;
    if (b === "find") from = rest.findIndex((x) => FIND_EXEC.test(x)) + 1 || rest.length;
    // Where the wrapped command starts needs each tool's grammar, so the argv is analysed from EVERY
    // offset (stopping at the first owner finding), each with its OWN copies of the variables and
    // aliases: an "assignment" seen at a guessed offset is not one the shell made.
    const fresh = () => ({
      ...ctx,
      vars: new Map(ctx.vars),
      aliases: new Map(ctx.aliases),
      depth: ctx.depth + 1,
      xargs: ctx.xargs || b === "xargs",
    });
    for (let k = from; k < rest.length; k++) {
      const suffix = ws.slice(i + 1 + k);
      // If this suffix won't fit, check all remaining offsets as text once.
      if (ctx.depth >= MAX_DEPTH || ctx.budget.remaining < suffix.length)
        return unreadable(suffix, stdinOf(cmd), hits);
      const before = hits.length;
      const foundOwner = () => hits.slice(before).some((h) => h.owner);
      analyze(suffix, d, fresh(), hits, cmd);
      if (!foundOwner() && /\s/.test(rest[k])) again(rest[k], BASH);
      if (foundOwner()) return;
    }
    return;
  }
  if (PKG_RUNNERS.includes(b) && !(b === "bun" && !["x", "exec"].includes(rest[0]))) {
    let k = 0;
    if (!["npx", "bunx", "pnpx"].includes(b)) {
      if (["exec", "x", "dlx"].includes(rest[0])) k = 1;
      else if (!(["pnpm", "yarn"].includes(b) && isCodex(rest[0] ?? ""))) return;
    }
    for (; k < rest.length && rest[k].startsWith("-"); k++) {
      if (/^(?:-c|--call)$/.test(rest[k])) return again(rest[k + 1] ?? "", BASH);
      if (/^(?:-p|--package|--registry|--cache|--userconfig)$/.test(rest[k])) k++;
      if (rest[k] === "--") break;
    }
    if (rest[k] === "--") k++;
    return analyze(ws.slice(i + 1 + k), d, { ...ctx, depth: ctx.depth + 1 }, hits, cmd);
  }
  if (b === "node" || b === "bun" || b === "deno")
    return analyzeNode(b, ws.slice(i + 1), rest, ws.slice(0, i), ctx, hits, stdinOf(cmd));
  if (b === "git") for (const src of gitAliasScripts(rest)) again(src, BASH);
  if (SHELLS.has(b)) {
    for (let k = 0; k < rest.length; k++) {
      const f = rest[k];
      if (/^-[a-z]*c[a-z]*$/i.test(f) && !f.startsWith("--")) return again(rest[k + 1] ?? "", BASH);
      if (f === "-o" || f === "+o") k++;
      else if (!f.startsWith("-") && !f.startsWith("+")) return;
    }
    return again(stdinOf(cmd), BASH);
  }
  if (b === "cmd") {
    for (let k = 0; k < rest.length; k++) {
      const m = /^\/\/?([ck])(.*)$/is.exec(rest[k]);
      if (m) return again(`${m[2]} ${joinFrom(ws, i + 2 + k)}`, CMD);
      if (!rest[k].startsWith("/")) return;
    }
    return again(stdinOf(cmd), CMD);
  }
  if (PWSH.has(b)) {
    for (let k = 0; k < rest.length; k++) {
      const f = rest[k].toLowerCase();
      if (/^-(?:c|co|com|comm|comma|comman|command)$/.test(f))
        return again(rest[k + 1] === "-" ? stdinOf(cmd) : joinFrom(ws, i + 2 + k), PS);
      if (/^-(?:e|ec|en|enc|enco|encod|encode|encoded|encodedc\w*)$/.test(f))
        return again(decode(rest[k + 1]), PS);
      if (/^-(?:f|fi|fil|file)$/.test(f)) return;
      if (PS_VALUE.test(f)) k++;
      else if (f === "-") return again(stdinOf(cmd), PS);
      else if (!f.startsWith("-")) return again(joinFrom(ws, i + 1 + k), PS);
    }
    return again(stdinOf(cmd), PS);
  }
  if (d === PS && /^(?:invoke-expression|iex)$/.test(b)) {
    const k = /^-c/i.test(rest[0] ?? "") ? 1 : 0;
    return again(rest.length > k ? joinFrom(ws, i + 1 + k) : stdinOf(cmd), PS, true);
  }
  if (d === BASH && b === "eval") return again(joinFrom(ws, i + 1), BASH, true);
  if (d === PS && /^(?:start-process|saps|start)$/.test(b))
    startProcess(ws.slice(i + 1), ctx, hits);
}

function startProcess(ws, ctx, hits) {
  let file = null;
  let list = null;
  const pos = [];
  for (let k = 0; k < ws.length; k++) {
    const f = ws[k].text.toLowerCase();
    if (!ws[k].quoted && f.startsWith("-") && f.length > 1) {
      if ("-filepath".startsWith(f)) file = ws[++k];
      else if (("-argumentlist".startsWith(f) && f.length >= 2) || f === "-args") {
        list = [];
        while (ws[++k]) {
          list.push(ws[k]);
          if (!ws[k].comma) break;
        }
      } else if (/^-(?:wo|re|wi|ve|cr|en)/.test(f)) k++;
      continue;
    }
    pos.push(ws[k]);
    while (ws[k]?.comma && ws[k + 1]) pos[pos.length - 1] = [pos.at(-1), ws[++k]].flat();
  }
  file = file ?? [pos[0]].flat()[0];
  if (!file) return;
  const fw = { ...file, text: resolveWord(file, ctx) };
  const raw = list ?? (pos[1] ? [pos[1]].flat() : []);
  const args = [];
  let unreadable = false;
  for (const w of raw) {
    if (w.group) args.push(...w.group.flatMap((c) => c.words).filter((x) => x.text !== ""));
    else if (/^\$/.test(w.text)) unreadable = true;
    else args.push(...scan(w.text, PS).flatMap((c) => c.words));
  }
  if (unreadable && isCodex(fw.text)) {
    hits.push({
      what: "`Start-Process codex` with an argument list that cannot be read",
      owner: false,
    });
    return;
  }
  // A started process is a child: copies, never the caller's maps.
  const child = { ...ctx, vars: new Map(ctx.vars), aliases: new Map(ctx.aliases) };
  analyze([fw, ...args], PS, { ...child, depth: ctx.depth + 1 }, hits, null);
}

function stdinOf(cmd) {
  if (cmd?.heredoc) return cmd.heredoc;
  const p = cmd?.pipedFrom;
  if (!p) return "";
  const t = p.words.map((w) => w.text);
  if (p.words[0]?.quoted) return t.join(" ");
  return /^(?:echo|printf|write-output|write-host|echo\.exe)$/i.test(t[0] ?? "")
    ? t.slice(1).join(" ")
    : "";
}

function decode(b64) {
  try {
    return Buffer.from(String(b64 ?? ""), "base64").toString("utf16le");
  } catch {
    return "";
  }
}

// A nested script in a CHILD process (bash -c, pwsh -Command/-EncodedCommand, cmd /c, env -S,
// npx -c, a speculative wrapper parse) sees the parent's variables and aliases, but its own
// assignments never reach the parent — so it works on copies. `sameScope` scripts (iex /
// Invoke-Expression, bash eval) run in the caller's scope, so theirs carry over.
function nestedScan(src, d, ctx, hits, sameScope = false) {
  const inner = sameScope
    ? { ...ctx, depth: ctx.depth + 1 }
    : { ...ctx, vars: new Map(ctx.vars), aliases: new Map(ctx.aliases), depth: ctx.depth + 1 };
  for (const c of scan(src, d)) analyze(c.words, d, inner, hits, c);
}

/** Codex launches and owner findings in a command string: [{what, owner}]. Pure. */
export function findCodexLaunches(command, dialect = BASH, cwd = null) {
  const hits = [];
  // Top-level commands share shell state, but each gets its own budget for nested scans.
  const scope = { vars: new Map(), aliases: new Map(), depth: 0, cwd };
  for (const c of scan(String(command ?? ""), dialect)) {
    const ctx = { ...scope, budget: { remaining: MAX_WORDS } };
    analyze(c.words, dialect, ctx, hits, c);
  }
  return hits;
}
