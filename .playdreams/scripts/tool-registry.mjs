// tool-registry — the CODE half of tool currency: every external tool the harness tracks, its class,
// version parser and track rule, where its installed version is read, where its upstream latest is
// read, the surface the harness uses (MCP tool names, CLI subcommands and flags), and the guided
// update steps with the official URL. Changes only in a harness release; the POLICY half (min,
// knownBad, verified, release age, pairs) is data in tool-compat.json. Pure data plus lookups.
//
// Classes: npm-mcp, npm-internal (never shown to users), upm, npm-cli, web-dep, editor, sdk,
// cli-guided. `uses` decides whether a project uses a tool at all: engines (from config/scope-state),
// targets (declared platforms), mcpServer (the composed .mcp.json launches that server) — a tool a
// project does not use is never checked or installed.
// `surface.mcpArgs` is the argument shape the harness sends each MCP tool (mcp-probe.mjs probe:schemas)
// and `launch` how .mcp.json starts the server (extra args, --map env mappings, fixed env;
// `required`: the mapped keys it cannot start without, default all).
// Editor bridges are not listed here: each adapter's `tool` (lib/editor-bridge.mjs) joins the
// registry with `uses.editorBridge`, so only the project's ACTIVE bridge is ever checked.
import { defaultBridgeId, installedAdapters } from "./lib/editor-bridge.mjs";

const NPM = (pkg) => ({ source: "npm", pkg });
const npmUrl = (pkg) => `https://www.npmjs.com/package/${pkg}`;
const MCP_SERVERS = ".playdreams/mcp-servers";
// The project-owned tree (lib/local-pkg.mjs resolves its active tree): external MCP servers + CLIs.
const MCP_EXTERNAL = ".playdreams/mcp-external";

const bridgeTools = () =>
  Object.fromEntries(
    installedAdapters()
      .filter((a) => a.tool && typeof a.tool === "object" && typeof a.tool.class === "string")
      .map((a) => [
        a.id,
        { ...a.tool, name: a.tool.name ?? a.id, uses: { engines: [a.engine], editorBridge: a.id } },
      ]),
  );

const npmMcpSteps = (pkg, spec = `${pkg}@{version}`) => [
  `In .playdreams/mcp-external/, run: npm install ${spec} --save-exact --no-audit --no-fund`,
  "Restart Claude Code so the MCP server relaunches on the new version.",
  "Check the server's tools appear in the new session (/mcp).",
];
const webSteps = (pkg) => [
  "Stop the dev server and any Playwright run for this game.",
  `In {where}, run: npm install ${pkg}@{version} --save-exact --no-audit --no-fund`,
  "Run web-validate and the web smoke (run-web-smoke.mjs) before you keep it.",
];

const STATIC_TOOLS = {
  context7: {
    class: "npm-mcp",
    name: "context7",
    pkg: "@upstash/context7-mcp",
    bin: "context7-mcp",
    tree: MCP_EXTERNAL,
    parser: "semver",
    track: "stable",
    latest: NPM("@upstash/context7-mcp"),
    uses: {},
    surface: {
      mcpTools: ["resolve-library-id", "query-docs"],
      mcpArgs: {
        "resolve-library-id": { libraryName: "string", query: "string" },
        "query-docs": { libraryId: "string", query: "string" },
      },
    },
    launch: {},
    steps: npmMcpSteps("@upstash/context7-mcp"),
    url: npmUrl("@upstash/context7-mcp"),
  },
  "figma-developer-mcp": {
    class: "npm-mcp",
    name: "figma-developer-mcp",
    pkg: "figma-developer-mcp",
    bin: "figma-developer-mcp",
    tree: MCP_EXTERNAL,
    parser: "semver",
    track: "stable",
    latest: NPM("figma-developer-mcp"),
    uses: { mcpServer: "framelink-figma" },
    surface: {
      mcpTools: ["get_figma_data", "download_figma_images"],
      mcpArgs: {
        get_figma_data: { fileKey: "string", nodeId: "string" },
        download_figma_images: { fileKey: "string", nodes: "array", localPath: "string" },
      },
    },
    launch: { args: ["--stdio"], map: { FIGMA_API_KEY: "FIGMA_PAT" } },
    steps: npmMcpSteps("figma-developer-mcp"),
    url: npmUrl("figma-developer-mcp"),
  },
  "web-tree-sitter": internal("web-tree-sitter"),
  "unity-plugin": {
    class: "upm",
    name: "Unity MCP plugin",
    pkg: "com.ivanmurzak.unity.mcp",
    parser: "semver",
    track: "stable",
    latest: { source: "openupm", pkg: "com.ivanmurzak.unity.mcp" },
    uses: { engines: ["unity"] },
    steps: [
      "Close the Unity editor, and check no gamedev-mcp-server process of this project is still running (an open editor's MCP server locks its own binary on Windows, so the new plugin cannot replace it).",
      'In <gameDir>/Packages/manifest.json set "com.ivanmurzak.unity.mcp": "{version}".',
      "Open the project, let Package Manager resolve, then run unity-validate (0 console errors).",
      "Update unity-mcp-cli to the same major version (pair rule).",
    ],
    url: "https://openupm.com/packages/com.ivanmurzak.unity.mcp/",
  },
  "unity-mcp-cli": {
    class: "npm-cli",
    name: "unity-mcp-cli",
    pkg: "unity-mcp-cli",
    bin: "unity-mcp-cli",
    tree: MCP_EXTERNAL,
    parser: "semver",
    track: "stable",
    latest: NPM("unity-mcp-cli"),
    uses: { engines: ["unity"] },
    // `--version` is proven by cliSurface's version print; 2.x --help no longer names the flag.
    surface: { cliCommands: ["run-tool", "wait-for-ready", "status"] },
    steps: [
      "In .playdreams/mcp-external/, run: npm install unity-mcp-cli@{version} --save-exact --no-audit --no-fund",
      "Check: node .playdreams/engines/unity/mcp-wrap/cli.mjs version prints unity-mcp-cli {version}.",
      "Run unity-validate and the mcp-wrap gate.",
    ],
    url: npmUrl("unity-mcp-cli"),
  },
  codex: {
    class: "npm-cli",
    name: "codex",
    pkg: "@openai/codex",
    bin: "codex",
    global: true,
    parser: "semver",
    track: "stable",
    latest: NPM("@openai/codex"),
    uses: {},
    surface: {
      cliFlags: ["exec", "--model", "--dangerously-bypass-approvals-and-sandbox"],
      cliHelp: [
        { args: ["--help"], expect: ["exec"] },
        {
          args: ["exec", "--help"],
          expect: ["--model", "--dangerously-bypass-approvals-and-sandbox"],
        },
      ],
    },
    steps: [
      "Run (from any folder outside the project): npm install -g @openai/codex@{version}",
      "Check: codex --version prints {version}, and codex exec --help still lists --model.",
      "Keep passing --model explicitly on every codex exec.",
    ],
    url: npmUrl("@openai/codex"),
  },
  phaser: web("phaser"),
  three: web("three"),
  vite: web("vite"),
  playwright: web("@playwright/test", "playwright"),
  biome: web("@biomejs/biome", "biome"),
  typescript: web("typescript"),
  godot: {
    class: "editor",
    name: "Godot",
    parser: "godot",
    track: "major-minor",
    latest: { source: "github-releases", repo: "godotengine/godot" },
    uses: { engines: ["godot"] },
    steps: [
      "Download Godot {version} for your OS from the official page below.",
      "Point GODOT_BIN in the project .env at the new binary.",
      "Run /upgrade-engine to reconcile the project, then boot-smoke.",
    ],
    url: "https://godotengine.org/download/archive/",
  },
  "unity-editor": {
    class: "editor",
    name: "Unity editor (project editor version)",
    parser: "unity",
    track: "stream",
    latest: null,
    uses: { engines: ["unity"] },
    steps: [
      "Install Unity {version} through Unity Hub.",
      "Open the project with it in Unity Hub (this rewrites ProjectSettings/ProjectVersion.txt).",
      "Run unity-validate and the PlayMode smoke.",
    ],
    url: "https://unity.com/releases/editor/archive",
  },
  "android-cmdline-tools": sdk("cmdline-tools", "Android SDK command-line tools"),
  "android-platform-tools": sdk("platform-tools", "Android SDK platform-tools"),
  "android-build-tools": sdk("build-tools;{version}", "Android SDK build-tools"),
  "android-platform": sdk("platforms;android-{version}", "Android SDK platform"),
  blender: guided("Blender", "https://www.blender.org/download/", {}),
  jdk: guided("JDK", "https://adoptium.net/temurin/releases/?version=17", { targets: ["android"] }),
  fastlane: guided("fastlane", "https://docs.fastlane.tools/getting-started/", {
    targets: ["android", "ios"],
  }),
};

// The bridges sit after context7, where their entries always stood; a bridge id never shadows a tool.
const { context7, ...restTools } = STATIC_TOOLS;
const bridges = Object.entries(bridgeTools()).filter(([id]) => !Object.hasOwn(STATIC_TOOLS, id));
export const TOOLS = { context7, ...Object.fromEntries(bridges), ...restTools };

function internal(pkg) {
  return {
    class: "npm-internal",
    name: pkg,
    pkg,
    tree: MCP_SERVERS,
    parser: "semver",
    track: "stable",
    latest: null, // canary only; never shown to users and never offered
    uses: {},
    hidden: true,
    steps: ["Moves in a harness release; run /update-playdreams-harness."],
    url: npmUrl(pkg),
  };
}

function web(pkg, id = pkg) {
  return {
    class: "web-dep",
    name: id === pkg ? pkg : `${id} (${pkg})`,
    pkg,
    parser: "semver",
    track: "stable",
    latest: NPM(pkg),
    uses: { engines: ["web"] },
    steps: webSteps(pkg),
    url: npmUrl(pkg),
  };
}

function sdk(component, name) {
  return {
    class: "sdk",
    name,
    component,
    parser: "dotted",
    track: "stable",
    latest: null, // policy note per component
    uses: { targets: ["android"] },
    steps: [
      `Run: node .playdreams/scripts/android-doctor.mjs --fix (or sdkmanager "${component}").`,
      "Then re-run the Android export preflight.",
    ],
    url: "https://developer.android.com/tools/releases/platform-tools",
  };
}

function guided(name, url, uses) {
  return {
    class: "cli-guided",
    name,
    parser: "dotted",
    track: "stable",
    latest: null, // policy note
    uses,
    steps: [`Install ${name} {version} from the official page below, then re-run preflight.`],
    url,
  };
}

export const TOOL_IDS = Object.keys(TOOLS);
export const CLASSES = "npm-mcp npm-internal upm npm-cli web-dep editor sdk cli-guided".split(" ");

/** The registry entry for an id, own keys only (`__proto__` is not a tool). */
export const toolById = (id) => (Object.hasOwn(TOOLS, id) ? TOOLS[id] : null);

/**
 * Does a project with {engine, targets, editorBridge} use `tool` at all? An unknown engine uses no
 * engine tool. A bridge tool is used only when it is the active bridge: `editorBridge` undefined =
 * the engine's default adapter, null = none, "<id>" = that one (lib/editor-bridge.mjs bridgeSettingOf).
 */
export function projectUses(
  tool,
  { engine = null, targets = null, editorBridge, mcpServers } = {},
) {
  const u = tool?.uses ?? {};
  if (u.engines && !u.engines.includes(engine)) return false;
  // An unreadable .mcp.json (mcpServers not an array) never hides a tool.
  if (u.mcpServer && Array.isArray(mcpServers) && !mcpServers.includes(u.mcpServer)) return false;
  if (u.editorBridge) {
    const active =
      editorBridge === undefined ? defaultBridgeId(installedAdapters(), engine) : editorBridge;
    if (active !== u.editorBridge) return false;
  }
  if (u.targets && !(Array.isArray(targets) && u.targets.some((t) => targets.includes(t))))
    return false;
  return true;
}

/** The guided steps with {version} and {where} filled in. */
export function guidedSteps(tool, { version = "<version>", where = "<dir>" } = {}) {
  return (tool?.steps ?? []).map((s) =>
    s.replaceAll("{version}", () => version).replaceAll("{where}", () => where),
  );
}
