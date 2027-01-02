// What a refusal says when a guard could not follow a command that names a protected file: what it saw,
// what it could not rule out, and the plain way to do the same. Words only: the decision is made.
// "Run them separately" is said only when every part passes on its own and no part runs, prints or
// picks up what another one wrote, so it never describes a way past a guard.
import { spans } from "./shell-spans.mjs";

const NAMES =
  /\.env\b[\w.-]*|\bconfig\.json\b|\bcompat-keys\.json\b|\btool-compat[\w.-]*|\bGITHUB_ACTIONS\b/;
// Parts that may run or repeat an earlier part's text.
const REPEATS =
  /[$`!]|\b(?:eval|source|sh|bash|log|show|xargs|commit|tee|cat|make|node|python3?|\.)\b(?!\s+-m\b)|\.md\b/;
// A verb that writes, sends or prints: its refusal says so already.
const ACTS =
  /(?:^|[;&|\n]\s*|\bdo\s+)(?:sudo\s+)?(?:cat|cp|mv|rm|tee|sed|dd|curl|scp|rsync|tar|zip|install|ln|touch|truncate|perl)\b(?!\s*>\s*\S+\.md\b)|(?<![2&\d])>(?!\s*(?:\/dev\/null|\S+\.md\b))|write|unlink|["'][wa]\+?["']/i;
const WAYS = [
  [
    /\bxargs\s+(?:-\S+\s+)*(?:grep|rg|wc|head|tail)\b/,
    "a pipe into xargs",
    "search with one command, such as `grep -rn PATTERN FOLDER`.",
  ],
  [
    /\b(?:python3?|node)\b[^\n]*\s-[ecp]\b/,
    "inline code",
    "read .playdreams/config.json with `cat` or `jq`, which is allowed.",
  ],
  [/\bwhile\b|\bfor\b/, "a loop", "run the search on its own, without the loop."],
  [/(?:^|[;&\n]\s*)\w+=/, "a variable", "write the file's name in the command, not in a variable."],
];

/** The command's pipelines as typed, or null. */
function pipelines(command) {
  const segs = spans(command);
  if (!segs) return null;
  const starts = segs.filter((x) => !x.pipeIn).map((x) => (x.words[0] ?? x.redirs[0].word).s);
  return starts.map((s, i) => command.slice(s, starts[i + 1]).replace(/[;&\s]+$/, ""));
}

/** `passes(command)`: would the guard allow it? → the reason to show, `d.reason` by default. */
export function refusalText(d, command, passes) {
  const name = NAMES.exec(command)?.[0];
  if (!name || (d.code && d.code !== "shell-config") || ACTS.test(command)) return d.reason;
  const guard = /^BLOCKED(?: \([\w-]+\))?/.exec(d.reason)?.[0];
  if (!guard) return d.reason;
  const user = "so to allow it the user runs it with the `!` prefix in the prompt.";
  const parts = pipelines(command) ?? [];
  const others = parts.filter((p) => !NAMES.test(p));
  if (
    parts.length > 1 &&
    others.length &&
    !others.some((p) => REPEATS.test(p)) &&
    parts.every((p) => passes(p))
  )
    return (
      `${guard}: this command names ${name} beside a step the guard cannot see into ` +
      `(${others[0].split(/\s+/).slice(0, 3).join(" ")}), ${user}\n` +
      "Agent: split this into separate commands; each one is allowed on its own."
    );
  const way = WAYS.find(([re]) => re.test(command));
  if (!way || (way[1] === "inline code" && name !== "config.json")) return d.reason;
  return (
    `${guard}: this command names ${name} and uses ${way[1]}, which the guard cannot follow to the end, ` +
    `${user}\nAgent: ${way[2]}`
  );
}
