// The Keys page entry (/art-studio/keys): the owner's key editor, grouped and foldable, with the
// PlayDreams sign-in under the PLAYDREAMS_MCP_TOKEN row in its card. Reads need the link token; every write needs the page key (this
// tab opened through studio_open / /playdreams-keys). No MCP tool reads or writes a key: for keys,
// the chat path is "open the Keys page". The markup is keys-view.js, the wiring keys-edit.js.
import { DETECT_GROUPS, detectButton } from "./keys-detect-view.js";
import { mountKeys } from "./keys-edit.js";
import { mountPdSignin } from "./settings-pd-signin.js";
import { createCall } from "./studio-call.js";
import "./studio-chat.js";

const root = document.getElementById("ss-root");
const { call, pageKey } = createCall();
// The sign-in block keeps its own state (polling, a pending code), so it is one element moved into
// its slot after every render, never re-rendered with the page.
const pd = document.createElement("div");
pd.className = "kp-pd";
let signin = null;

mountKeys(root, call, () => Boolean(pageKey()), {
  slots: (s) => ({
    slots: { PLAYDREAMS_MCP_TOKEN: '<div data-pd-slot=""></div>' },
    groupSlots: {
      ...(s.canEdit ? Object.fromEntries(DETECT_GROUPS.map((g) => [g, detectButton(g)])) : {}),
    },
  }),
  afterRender(host, s) {
    host.querySelector("[data-pd-slot]")?.replaceWith(pd);
    signin ??= mountPdSignin(pd, call, s.canEdit);
  },
  // A save or delete on the PlayDreams row: the sign-in's source (OS, .env, publisher, key file).
  afterSave(_file, keys) {
    if (keys.includes("PLAYDREAMS_MCP_TOKEN")) signin?.reprobe();
  },
});
