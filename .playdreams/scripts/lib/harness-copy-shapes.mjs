// Two whole commands on the harness's own scripts that the guards may let pass by their shape: adopting
// the `.harness-new` files an update left, one or several, and copying scripts out to a temporary folder.
// harness-files.mjs still checks that an adopted file is a released version. Pure.
const FOLDER = String.raw`(?:\./)?\.playdreams/(?:scripts|hooks)/`;
const NEW = "\\.harness-new";
const ONE = new RegExp(
  `^(?:mv|cp)(?: -f| --force| --)? (${FOLDER}[\\w./-]+)${NEW} (?:\\./)?(\\S+)$`,
);
const LOOP = new RegExp(
  `^for ([a-z]\\w*) in ((?:${FOLDER}[\\w./*-]+ ?)+); ?do (?:mv|cp)(?: -f| --force| --)? (?:` +
    `"\\$\\1" "\\$\\{\\1%${NEW}\\}"|"\\$\\1${NEW}" "\\$\\1"|"\\$\\{\\1\\}${NEW}" "\\$\\{?\\1\\}?"); ?done$`,
);

/** The `.harness-new` files (or globs of them) a command adopts and nothing else, or null. */
export function adoptsOnly(command) {
  const cmd = String(command).trim();
  if (cmd.includes("..")) return null;
  const one = ONE.exec(cmd);
  if (one) return one[1].replace(/^\.\//, "") === one[2] ? [`${one[1]}.harness-new`] : null;
  const loop = LOOP.exec(cmd);
  if (!loop) return null;
  const words = loop[2].trim().split(/ +/);
  const spelled = cmd.includes("%.harness-new");
  if (!spelled)
    return words.some((w) => /\*|\.harness-new$/.test(w))
      ? null
      : words.map((w) => `${w}.harness-new`);
  return words.every((w) => w.endsWith(".harness-new")) ? words : null;
}

const FROM = String.raw`(?:\./)?\.playdreams/(?:scripts|hooks)(?:/[\w./*{},-]*)?`;
const TO = String.raw`(?:(?:/var)?/tmp|[A-Za-z]:/tmp|"\$\{?(?:TMP|TEMP|TMPDIR)\}?"?)(?:/(?!\.playdreams)[\w.-]+)*/?"?`;
const COPIES = [
  new RegExp(`^cp(?: -[rRapfv]+)*(?: ${FROM})+ ${TO}$`),
  new RegExp(
    `^for ([a-z]\\w*) in(?: ${FROM})+; ?do cp(?: -[pfv]+)* (?:"\\$\\1"|\\$\\1) ${TO}; ?done$`,
  ),
];
// The files that record the user's approvals are copied by nobody (approval-entry-guard.mjs).
const APPROVES = /prompt|approval|budget|spend/i;
/** `cp .playdreams/scripts/{a,b}.mjs /tmp/`, also as a loop: read, and written outside the project. */
export const copiesOut = (command) =>
  !command.includes("..") && !APPROVES.test(command) && COPIES.some((re) => re.test(command));
