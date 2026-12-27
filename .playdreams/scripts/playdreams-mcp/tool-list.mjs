// The local tool list without a server (MCP & tokens plan E7): the definitions the playdreams
// server lists for its own groups (pd, chat, studio, art, char, civcharts) under `config` (char_
// tools need the project facts attached, char-tools-gate.mjs), assembled from the same
// factories server.mjs registers, with stub runtimes. No handler runs, nothing is spawned or read.
// tool-list.test.mjs pins it to the server's in-process tools/list.
import { toolsFor } from "./action-registry.mjs";
import { charToolShape } from "./char-tools-gate.mjs";
import { chatTools } from "./chat-tools.mjs";
import { civchartsTools } from "./civcharts-tools.mjs";
import { jenTools } from "./jen-tools.mjs";
import { mailboxTools } from "./mailbox-tools.mjs";
import { pdTools } from "./pd-tools.mjs";
import { toolEnabled } from "./tool-registry.mjs";

const refuse = () => {
  throw new Error("tool-list: definitions only, no handler runs");
};
const STUB_RUNTIME = { chat: refuse, action: refuse };

/**
 * listLocalTools(config, { git }) -> [{ name, description, inputSchema, annotations? }], sorted by
 * name, as the server lists them. `git` (default true) mirrors isGitRoot: a write tool then
 * requires `workdir`.
 */
export function listLocalTools(config = {}, { git = true } = {}) {
  const tools = [
    ...pdTools({ getConfig: () => config, env: {} }),
    ...toolsFor({ forward: refuse, git, local: refuse }),
    ...chatTools({ runtime: STUB_RUNTIME }),
    ...jenTools({ root: null, runtime: STUB_RUNTIME, open: refuse, close: refuse }),
    ...mailboxTools({ runtime: STUB_RUNTIME }),
    ...civchartsTools({ get: refuse }),
  ];
  return tools
    .filter((t) => toolEnabled(t.name, config))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(({ handler: _h, ...def }) => charToolShape(def, config));
}
