// The dedicated Jen session's wrapper: the tab script a terminal window runs (lib/terminal-script.mjs)
// calls `node studio-jen-run.mjs <ticket id>` in the studio home. It claims the one-time ticket under
// the state lock (an expired, used or superseded ticket starts nothing), leases itself, and starts
// claude through the studio launcher with PLAYDREAMS_STUDIO_LAUNCH=<generation>.<credential> in
// claude's environment (the host binds the "jen" role to a link only on that credential's hash plus
// the leased claude pid). It leases the claude child, waits for it, and exits CLOSED_EXIT when
// studio_jen_close asked for the end (the tab then closes without a pause), else claude's own code.
import "./lib/script-run.mjs";
import { pathToFileURL } from "node:url";
import { readIdentity } from "./lib/proc-identity.mjs";
import { captureLease, removeLease, writeLease } from "./lib/proc-lease.mjs";
import { CLAUDE_KIND, jenArgvProblem, WRAPPER_KIND } from "./lib/studio-jen.mjs";
import { credentialHash, takeTicket, withLock } from "./lib/studio-jen-state.mjs";
import { CLOSED_EXIT } from "./lib/terminal-script.mjs";
import { runLauncher } from "./studio-launch.mjs";
import { report, verdict } from "./verdict.mjs";

const TOOL = "studio-jen-run";

/** → the exit code. Every dependency is injectable (tests never start claude). */
export async function runWrapper(
  ticketId,
  {
    root = process.cwd(),
    launch = runLauncher,
    identityOf = readIdentity,
    capture = captureLease,
    now = Date.now,
    wait = sleep,
    log = (s) => console.error(s),
  } = {},
) {
  const fail = (reason) => report(TOOL, verdict({ status: "fail", reason }), { log, error: log });
  const t = takeTicket(root, ticketId, { now });
  if (t.error) return fail(t.error);
  const badArgv = jenArgvProblem(t.argv);
  if (badArgv) return fail(`refused the ticket: ${badArgv}`);
  const gen = t.generation;
  const claim = withLock(root, (s) => {
    if (s.generation !== gen || s.pending?.ticketId !== t.id) return { result: false };
    const active = {
      generation: gen,
      wrapperPid: process.pid,
      credentialHash: credentialHash(t.credential),
    };
    return { state: { ...s, pending: null, active }, result: true };
  });
  if (!claim.ok || !claim.result)
    return fail(claim.error ?? "a newer open replaced this window: nothing started");
  // Cancellation checkpoints: after every await between the claim and the spawn, and again at the
  // spawn and after the claude lease, a close (closing set, or active no longer ours) wins.
  const lease = {
    ...{ v: 1, kind: WRAPPER_KIND, id: String(gen), pid: process.pid, group: false },
    identity: await identityOf(process.pid),
    ...{ launcherPid: process.pid, startedAt: new Date(now()).toISOString(), meta: {} },
  };
  if (!(await stillOurs(root, gen, { wait, inLock: () => writeLease(root, lease) })))
    return CLOSED_EXIT;
  let code = 1;
  let cancelled = false;
  const cancel = (child) => {
    cancelled = true;
    try {
      child.kill?.();
    } catch {
      /* already gone */
    }
    removeLease(root, CLAUDE_KIND, String(gen));
  };
  try {
    code = await launch({
      argv: t.argv,
      channel: t.channel === true,
      extraEnv: { PLAYDREAMS_STUDIO_LAUNCH: `${gen}.${t.credential}` },
      onChild: (child) => {
        if (ownedNow(root, gen) === false) return cancel(child);
        capture(child, {
          root,
          kind: CLAUDE_KIND,
          id: String(gen),
          meta: { generation: gen },
        }).then(async (r) => {
          const record = (s) => {
            if (!r?.written) return;
            const active = {
              ...s.active,
              claudePid: r.lease.pid,
              claudeIdentity: r.lease.identity,
            };
            return { ...s, active };
          };
          if (!(await stillOurs(root, gen, { wait, record }))) cancel(child);
        });
      },
    });
  } finally {
    removeLease(root, WRAPPER_KIND, String(gen));
  }
  let closing = false;
  withLock(root, (s) => {
    if (s.generation !== gen) return {};
    closing = s.closing === gen;
    if (closing) return {};
    const entry = {
      generation: gen,
      sessionId: s.observed?.sessionId ?? null,
      transcriptPath: s.observed?.transcriptPath ?? null,
      endedAt: new Date(now()).toISOString(),
      code,
    };
    return { state: { ...s, active: null, history: [...s.history, entry] } };
  });
  return closing || cancelled ? CLOSED_EXIT : code;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ours = (s, gen, pid) =>
  s.generation === gen &&
  s.closing !== gen &&
  s.active?.generation === gen &&
  s.active?.wrapperPid === pid;

/** One locked look: true/false, or null when the lock is busy. */
function ownedNow(root, gen, pid = process.pid) {
  const r = withLock(root, (s) => ({ result: ours(s, gen, pid) }));
  return r.ok ? r.result : null;
}

/**
 * The locked checkpoint: is this wrapper still the launch for `gen`? When it is, `inLock()` runs and
 * `record(state)` may return a new state, both inside the lock. A busy lock is retried; one that
 * stays busy (or fails) counts as cancelled.
 */
async function stillOurs(root, gen, { wait = sleep, inLock, record, pid = process.pid } = {}) {
  for (let i = 0; i < 40; i++) {
    const r = withLock(root, (s) => {
      if (!ours(s, gen, pid)) return { result: false };
      inLock?.();
      const next = record?.(s);
      return next ? { state: next, result: true } : { result: true };
    });
    if (r.ok) return r.result === true;
    if (!/^busy/.test(r.error ?? "")) return false;
    await wait(25);
  }
  return false;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  runWrapper(process.argv[2]).then((code) => {
    process.exitCode = code;
  });
}
