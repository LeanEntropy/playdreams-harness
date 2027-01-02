// The one GDScript rule engine. It runs the rules in validation-rules.json (the only pattern
// list) for the write-time hook (validate-gdscript.mjs) and, bundled, for the Godot server's
// validate_project. Pure apart from the two loaders, which take an injectable fs.
//
// Behaviour (ported from validation-service.ts / validation-scoping.ts): comments are stripped
// (a `#` inside a string starts none), each rule is tested once per line (at most one finding per rule per line),
// `# validate-allow: <id>` acknowledges a rule on its line or, in the leading comment header,
// file-wide; `scope: "web"` rules are skipped only for a known non-web target set; path_pattern /
// exclude_path_pattern scope by path; threshold rules report once above their limit; load(CONST)
// of a const string is not a variable path. The class_name rule is decided against the project's
// parsed autoload names: a collision is the rule's error, unknown autoloads give an unresolved
// warning, and the path plays no part.
import * as nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { stripGdComments } from "./gdscript-comments.mjs";

export const RULES_REL = join(
  ".playdreams",
  "mcp-servers/godot-game-engineering/resources",
  "validation-rules.json",
);
export const CLASS_NAME_RULE = "gdscript/class-name-autoload";
const LOAD_RULE = "security/resource-load-variable";

/** The rules array from `<root>/RULES_REL`, or null when it is missing or unparseable. */
export function loadGdscriptRules(root, { fs = nodeFs } = {}) {
  try {
    const parsed = JSON.parse(fs.readFileSync(join(root, RULES_REL), "utf8"));
    return Array.isArray(parsed?.rules) ? parsed.rules : null;
  } catch {
    return null;
  }
}

const compiled = new WeakMap();
function regexFor(rule) {
  if (compiled.has(rule)) return compiled.get(rule);
  let re = null;
  try {
    re = new RegExp(rule.wrong_pattern, "m");
  } catch {
    re = null;
  }
  compiled.set(rule, re);
  return re;
}

/** A `scope: "web"` rule is off only for a known, non-empty target set without "web". */
export function appliesForTargets(rule, targets) {
  if (rule.scope !== "web") return true;
  if (!Array.isArray(targets) || targets.length === 0) return true;
  return targets.includes("web");
}

const normPath = (p) => `/${p.replace(/\\/g, "/").toLowerCase()}`;
function appliesForPath(rule, path) {
  // The class_name rule keeps `path_pattern: "autoload"` for a pre-M6 bundle that reads this rule
  // file (an update holding it, M6.4 G11); this engine decides it from the autoloads alone.
  if (rule.path_pattern && rule.id !== CLASS_NAME_RULE) {
    if (!path || !normPath(path).includes(rule.path_pattern.toLowerCase())) return false;
  }
  if (rule.exclude_path_pattern && path) {
    if (normPath(path).includes(rule.exclude_path_pattern.toLowerCase())) return false;
  }
  return true;
}

const CONST_STRING_RE = /^\s*const\s+([A-Za-z_]\w*)\s*(?::\s*\w+\s*)?:?=\s*["']/;
const LOAD_ARG_WHOLE_RE = /(?:ResourceLoader\.load|\bload)\s*\(\s*([A-Za-z_]\w*)\s*[),]/;
const ALLOW_RE = /#\s*validate-allow:\s*([^#\r\n]+)/;
const CLASS_NAME_RE = /^\s*class_name\s+(\w+)/;

function collectAcks(code) {
  const header = new Set();
  const lines = new Map();
  let inHeader = true;
  const raw = code.split("\n");
  for (let i = 0; i < raw.length; i++) {
    const trimmed = raw[i].trim();
    if (inHeader && trimmed !== "" && !trimmed.startsWith("#")) inHeader = false;
    const m = ALLOW_RE.exec(raw[i]);
    const found = m ? m[1].split(/[\s,]+/).filter((id) => id.length > 0) : [];
    if (found.length === 0) continue;
    if (inHeader) for (const id of found) header.add(id);
    else lines.set(i, new Set(found));
  }
  return { header, lines };
}

/**
 * Check GDScript source. `rules`: the rules array (or the parsed rule file). `autoloads`: the
 * project's autoload names (array or Set), or null/undefined when they could not be read.
 * Returns { findings: [{ ruleId, severity, line, message, fix }] }; an unresolved class_name
 * check also carries `unresolved: true`. `ignoreAcks`: report what `# validate-allow:` would
 * hide (the hook uses it to record waivers).
 */
export function checkGdscript(code, { rules, path, targets, autoloads, ignoreAcks = false } = {}) {
  const list = Array.isArray(rules) ? rules : Array.isArray(rules?.rules) ? rules.rules : [];
  const src = typeof code === "string" ? code : "";
  const lines = stripGdComments(src).split("\n");
  const constNames = new Set();
  for (const line of lines) {
    const m = CONST_STRING_RE.exec(line);
    if (m) constNames.add(m[1]);
  }
  const acks = ignoreAcks ? { header: new Set(), lines: new Map() } : collectAcks(src);
  const lineAcked = (id, i) => acks.lines.get(i)?.has(id) ?? false;
  const known = autoloads == null ? null : new Set(autoloads);
  const findings = [];
  const push = (rule, line, message, extra) =>
    findings.push({
      ruleId: rule.id,
      severity: rule.severity,
      line,
      message,
      fix: rule.correct_example,
      ...extra,
    });

  for (const rule of list) {
    const re = regexFor(rule);
    if (!re) continue;
    if (!appliesForTargets(rule, targets)) continue;
    if (!appliesForPath(rule, path)) continue;
    if (acks.header.has(rule.id)) continue;

    if (rule.threshold) {
      let count = 0;
      let last = 0;
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i]) && !lineAcked(rule.id, i)) {
          count++;
          last = i + 1;
        }
      }
      if (count > rule.threshold)
        push(rule, last, `${rule.name} (${count} occurrences, threshold: ${rule.threshold})`);
      continue;
    }

    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i]) || lineAcked(rule.id, i)) continue;
      if (rule.id === LOAD_RULE) {
        const arg = LOAD_ARG_WHOLE_RE.exec(lines[i]);
        if (arg && constNames.has(arg[1])) continue;
      }
      if (rule.id === CLASS_NAME_RULE) {
        const name = CLASS_NAME_RE.exec(lines[i])?.[1];
        if (!name) continue;
        if (known === null) {
          findings.push({
            ruleId: rule.id,
            severity: "warning",
            line: i + 1,
            message: `cannot check \`class_name ${name}\` against autoloads: project.godot not found`,
            fix: rule.correct_example,
            unresolved: true,
          });
        } else if (known.has(name)) {
          push(rule, i + 1, rule.name);
        }
        continue;
      }
      push(rule, i + 1, rule.name);
    }
  }
  return { findings };
}

/** The key names of the `[autoload]` section of a project.godot text. */
export function parseAutoloads(text) {
  const names = [];
  let inSection = false;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inSection = line === "[autoload]";
      continue;
    }
    if (!inSection || line === "" || line.startsWith(";")) continue;
    const m = /^([A-Za-z_]\w*)\s*=/.exec(line);
    if (m) names.push(m[1]);
  }
  return names;
}

/**
 * The autoload names from the nearest ancestor project.godot of `filePath` (a Set), or null
 * when none is found below `stopAt` or it cannot be read.
 */
export function readAutoloads(filePath, { fs = nodeFs, stopAt } = {}) {
  let dir = dirname(filePath);
  for (;;) {
    const cand = join(dir, "project.godot");
    if (fs.existsSync(cand)) {
      try {
        return new Set(parseAutoloads(fs.readFileSync(cand, "utf8")));
      } catch {
        return null;
      }
    }
    if (stopAt && dir === stopAt) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
