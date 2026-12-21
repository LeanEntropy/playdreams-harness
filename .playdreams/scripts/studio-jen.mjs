// The dedicated Jen studio session from the command line (the MCP tools studio_jen_open/close/status
// do the same from a session):
//   node .playdreams/scripts/studio-jen.mjs open [--resume-id <session id>] [--dry-run]
//   node .playdreams/scripts/studio-jen.mjs close
//   node .playdreams/scripts/studio-jen.mjs status [--json]
//   node .playdreams/scripts/studio-jen.mjs migrate [--apply --digest <sha256>]
// open matches the permission mode of the Claude Code session that runs it (never bypass unless
// studio.jen.allowBypass); --dry-run prints the argv, the tab script and the terminal command and
// changes nothing. Exit 0 on success, 1 on a failure (named on stderr).
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { claudePidOf } from "./lib/claude-pid.mjs";
import { readIdentity } from "./lib/proc-identity.mjs";
import { idProblem, jenClose, jenOpen, jenStatus } from "./lib/studio-jen.mjs";
import { EXIT, report, verdict } from "./verdict.mjs";

const TOOL = "studio-jen";
const EXIT_FAIL = EXIT.fail;

const USAGE =
  "usage: studio-jen.mjs open [--resume-id <id>] [--dry-run] | close | status [--json] | migrate [--apply --digest <sha256>]";

export async function main(
  argv = process.argv.slice(2),
  { root = process.cwd(), out = console.log, err = console.error } = {},
) {
  const fail = (reason) =>
    report(TOOL, verdict({ status: "fail", reason }), { log: out, error: err });
  const [cmd, ...rest] = argv;
  const flag = (n) => rest.includes(n);
  const val = (n) => {
    const i = rest.indexOf(n);
    return i >= 0 ? rest[i + 1] : null;
  };
  if (cmd === "status") {
    const s = jenStatus(root);
    out(flag("--json") ? JSON.stringify(s, null, 2) : s.line);
    return 0;
  }
  if (cmd === "open") {
    const resumeId = rest.includes("--resume-id") ? val("--resume-id") : null;
    if (rest.includes("--resume-id")) {
      const bad = idProblem(resumeId, "resume id");
      if (bad) {
        fail(bad);
        return EXIT_FAIL;
      }
    }
    const claudePid = claudePidOf({});
    const identity = claudePid ? await readIdentity(claudePid) : null;
    const r = await jenOpen(root, {
      caller: { claudePid, identity },
      resumeId,
      dryRun: flag("--dry-run"),
    });
    if (!r.ok) {
      fail(r.error);
      if (r.manual) err(`  run it yourself in a terminal: ${r.manual}`);
      return EXIT_FAIL;
    }
    if (r.dryRun) {
      out(
        JSON.stringify(
          { push: r.push, permission: r.permission, argv: r.argv, terminal: r.terminal },
          null,
          2,
        ),
      );
      out(r.script);
      return 0;
    }
    out(r.already ? r.line : `Jen's window is opening (${r.terminal}, mode ${r.permission.mode}).`);
    if (r.permission?.reason) out(`  permission: ${r.permission.reason}`);
    return 0;
  }
  if (cmd === "close") {
    const r = await jenClose(root);
    if (!r.ok) {
      fail(r.error);
      return EXIT_FAIL;
    }
    out(r.line);
    return 0;
  }
  if (cmd === "migrate") {
    const { migrate } = await import("./lib/studio-jen-migrate.mjs");
    const r = migrate(root, { apply: flag("--apply"), digest: val("--digest") });
    for (const l of r.lines) (r.ok ? out : err)(l);
    return r.ok ? 0 : fail("migrate stopped: nothing was changed");
  }
  fail(USAGE);
  return EXIT_FAIL;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  main().then((code) => {
    process.exitCode = code;
  });
}
