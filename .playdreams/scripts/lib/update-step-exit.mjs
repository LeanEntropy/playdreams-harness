// An update first tries its after-steps on a copy of the project (lib/update-flow.mjs). There a local
// step that fails must say so by its exit code, so the update stops before it writes anything. Run
// any other way the steps keep exiting 0: an older updater must not break on them.
export const TRIAL_ENV = "PD_UPDATE_TRIAL";
export const localOnly = (env = process.env) => env[TRIAL_ENV] === "1";
export const stepExit = (failed, env = process.env) => (failed && localOnly(env) ? 1 : 0);

// What the after-steps have to say to the user (a moved folder, a line to change in a workflow, a missing
// key). Their other output is only of use to someone who runs them by hand.
const TELLS = /^\[(?:release-ledger|gds-stories|mcp-rename|playdreams-mcp|update|post-update)\]/;
export const stepNotices = (text) =>
  String(text ?? "")
    .split(/\r?\n/)
    .filter((l) => TELLS.test(l));

// Steps that ask a server or start a tool. Without a network or a key they stay pending and are
// tried again later, so they never stop an update: they run after it is in place.
export const needsNetwork = (script) => /migrations\/(pd-gdk|playdreams-mcp)\.mjs$/.test(script);
