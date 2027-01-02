// inert-scan — which stages of a shell command are inert reads (grep, cat, git log, a sed print…)
// that can run no file, for approval-entry-guard (and, through isInert, the guards' phrase checks).
// scanText keeps the stages that are NOT inert; a command it cannot split safely is kept whole.
// Split out of approval-entry-guard.mjs (line cap). Pure, never spawns; reads no file.
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripHeredocs, tokenize } from "./shell-lex.mjs";

const OWN = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."); // this .playdreams
const MAX_STAGES = 256;
const winCase = (p) => (process.platform === "win32" ? p.toLowerCase() : p);
const INERT = new Set(
  (
    "grep egrep fgrep rg cat head tail wc ls dir echo printf select-string sls findstr gc get-content biome ps tasklist get-process " +
    // Pure text filters and path printers: they run no program (sort's --compress-program aside).
    "sort uniq cut tr nl tac column diff cmp comm stat du realpath readlink basename dirname pwd true false " +
    // Directory changes run nothing; approvalEntryHit still re-anchors later operands through them.
    "cd pushd popd set-location sl push-location pop-location"
  ).split(" "),
);
const GIT_INERT = new Set(
  "add commit diff log show status blame grep ls-files diff-tree rev-parse".split(" "),
);

// Only simple sed print/filter scripts are known reads. Other forms can write (w, -i) or
// execute (e, -f). This exception is local to entrypoint reads, never the CI or identity checks.
function readOnlySed(args) {
  if (args.some((a) => a.startsWith("-") && !/^-(?:n|E|r|e)$/.test(a))) return false;
  const scripts = args.filter((_, i) => args[i - 1] === "-e");
  if (!scripts.length) scripts.push(args.find((a) => !a.startsWith("-")) ?? "");
  return scripts.every(
    (s) =>
      /^(?:\d+|\$|\/[^/]*\/)?(?:,(?:\d+|\$))?[pdq]$/.test(s) ||
      /^s\/[^/]*\/[^/]*\/[gip0-9]*$/.test(s),
  );
}

function inertStage(words0, entry) {
  // `npx [--no-install|--no|-y] biome …` runs the project's biome: judge it as biome.
  const npx = /^npx(?:\.cmd)?$/i.test(basename(words0[0] ?? ""));
  let at = npx ? 1 : 0;
  while (npx && /^--?(?:no-install|no|yes|y|offline)$/.test(words0[at] ?? "")) at++;
  const words = words0.slice(at);
  if (!words.length) return false;
  if (npx && !/^biome$/i.test(words[0])) return false;
  const verb = basename(words[0])
    .toLowerCase()
    .replace(/\.(?:exe|cmd)$/, "");
  if (verb === "git") {
    if (words.some((w) => /^-c|^--exec-path|^--config-env|^--output\b/i.test(w))) return false;
    const sub = words.slice(1).find((w) => !w.startsWith("-"));
    // git grep passes matched files to the pager command. Lowercase -o only prints matches.
    if (sub === "grep") {
      for (let i = words.indexOf(sub) + 1; i < words.length; i++) {
        // A bare -- after an option can be its argument (e.g. -e --).
        if (words[i] === "--" && !words[i - 1].startsWith("-")) break;
        if (/^-O|^--open-files-in-pager(?:=|$)/.test(words[i])) return false;
      }
    }
    return GIT_INERT.has(sub);
  }
  if (verb === "rg" && words.some((w) => /^--pre(?:=|$)/.test(w))) return false;
  if (verb === "printf" && /^-v/.test(words[1] ?? "")) return false; // sets a variable
  if (verb === "sort" && words.some((w) => /^--compress-prog/.test(w))) return false;
  if (verb === "biome" && words.some((w) => /^--(?:write|fix|apply)\b/.test(w))) return false;
  if (entry && verb === "sed") return readOnlySed(words.slice(1));
  return INERT.has(verb);
}

// Keep the original spelling for the name, glob and copy checks. A single pipe binds stages
// together, even across a newline. Unsupported grouping or ambiguous quoting keeps the full scan.
// Returns { text, bodies }: the stages that are not inert reads, and the heredoc bodies, which are
// data for their own command and count only when some kept stage can run code. A redirect into the
// project (or one this cannot place) keeps the full scan: it can plant what a hook runs later. An
// inert pipeline writing OUTSIDE every project root (`cat > $TMP/msg <<EOF`) is kept as a copy.
// `bash`: the caller knows the dialect (the Bash tool), so `\"` inside double quotes is an escape.
const NULL_SINK = /^(?:\/dev\/null|\$null|nul)$/i;
const UNQUOTED_HEREDOC = /(?<!<)<<(?!<)-?[ \t]*[A-Za-z0-9_]/;
function outsideProjects(target, cwd) {
  if (!cwd || /[$%`~*?[{]/.test(target)) return false;
  const p = target.replaceAll("\\", "/").replace(/^\/([A-Za-z])\//, "$1:/"); // Git Bash /c/…
  if (!/^(?:[A-Za-z]:)?\//.test(p)) return false; // relative: inside cwd
  const fold = (x) => winCase(resolve(x).replaceAll("\\", "/").replace(/\/+$/, ""));
  const at = fold(p);
  const roots = [cwd, resolve(OWN, ".."), process.env.HARNESS_PROJECT_DIR].filter(Boolean);
  return roots.every((r) => at !== fold(r) && !at.startsWith(`${fold(r)}/`));
}
export function scanText(raw, entry, bash = false, cwd = null) {
  const full = { text: raw, bodies: [] };
  let text = raw;
  const { stripped, bodies } = stripHeredocs(raw);
  if (bodies.length) {
    // An unquoted delimiter runs the body's substitutions: keep the full scan.
    if (UNQUOTED_HEREDOC.test(stripped) && bodies.some((b) => /\$\(|`/.test(b))) return full;
    text = stripped;
  }
  if ((bash ? /\$\(|`|<\(|\\\r?\n/ : /\$\(|`|<\(|\\["'\\]|\\\r?\n/).test(text)) return full;
  // Ignore only standalone stderr redirects. Keep quoted operands and real output targets intact.
  if (text.includes(">"))
    text = text.replace(
      /"(?:\\.|[^"\\])*"|'[^']*'|(?<=^|[\s;|&])2>[ \t]*(?:&1|\/dev\/null|\$null)(?=$|[\s;|&])/gi,
      (match) => (match.startsWith("2") ? "" : match),
    );
  try {
    const tokens = tokenize(text, { strict: true, bash });
    // Past MAX_STAGES separators the command is uncertain: no stage is skipped as inert (LOW).
    if (tokens.filter((t) => t.t !== "word").length > MAX_STAGES) return full;
    // Quotes inside a shell comment cannot safely delimit the following command.
    if (tokens.some((t) => t.t === "word" && t.bare.startsWith("#"))) return full;
    const keep = [];
    let runs = false;
    let wrote = false;
    let start = 0;
    let stages = [[]];
    const flush = (end) => {
      if (!stages.every((stage) => inertStage(stage, entry))) {
        keep.push(text.slice(start, end));
        runs = true;
      } else if (wrote) keep.push(text.slice(start, end));
      stages = [[]];
      wrote = false;
    };
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      const stage = stages.at(-1);
      if (t.t === "word") {
        stage.push(t.v);
        continue;
      }
      if (t.t === "redir") {
        if (t.dir === "dup") continue;
        if (tokens[i + 1]?.t !== "word") return full; // `>(…)`, a dangling redirect
        const target = tokens[i + 1].v;
        if ((t.dir === "out" || t.dir === "readwrite") && !NULL_SINK.test(target)) {
          if (!outsideProjects(target, cwd)) return full;
          wrote = true;
        }
        i++;
        continue;
      }
      const next = tokens[i + 1];
      const doubled = next?.op === t.op && next.at === t.at + 1;
      if (t.op === "|" && !doubled) {
        if (!stage.length) return full;
        stages.push([]);
        continue;
      }
      if (t.op === "\n" || t.op === "\r") {
        if (!stage.length) continue;
      } else if ((t.op === "&" || t.op === "|") && doubled) i++;
      else if (t.op !== ";") return full;
      flush(t.at);
      start = tokens[i].at + 1;
    }
    flush(text.length);
    return { text: keep.join("\n").trim(), bodies: runs ? bodies : [] };
  } catch {
    return full;
  }
}

/** Only inert verbs, no substitution, no file write: nothing here can run a file. */
export function isInert(cmd, { bash = false } = {}) {
  return !scanText(String(cmd), false, bash).text;
}
