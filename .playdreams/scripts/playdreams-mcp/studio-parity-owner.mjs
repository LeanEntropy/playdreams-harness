// The parity entries of the Settings page's Owner controls (owner request 2026-12-17; split out of
// studio-parity.mjs, which spreads them into PAGE_ACTIONS). Raising a fix budget, skipping the
// template scan and clearing a review rejection are the owner's own decisions, so each control is
// EXEMPT: no tool may do it (studio_settings_set only LOWERS a fix budget and refuses the rest with
// OWNER_ONLY; settings-owner.mjs). The page's write needs the page key.

/** The entries, built with studio-parity.mjs's own helpers. */
export const ownerControls = ({ E, exempt, OWNER }) => [
  E(
    "owner_fix_budget",
    "settings",
    "Owner controls: fix budget Save / Built-in / Use the default",
    null,
    ["pageKey"],
    {
      action: "owner_fix_budget",
      exempt: OWNER,
    },
  ),
  E(
    "owner_template_skip",
    "settings",
    "Owner controls: Skip the template scan",
    null,
    ["pageKey"],
    {
      action: "owner_template_skip",
      exempt: OWNER,
    },
  ),
  E("owner_rejection_clear", "settings", "Owner controls: Clear rejection", null, ["pageKey"], {
    action: "owner_rejection_clear",
    exempt: OWNER,
  }),
  exempt(
    "POST /api/settings/owner",
    "settings",
    "Owner controls (fix budget, template scan, review rejections)",
    OWNER,
    ["pageKey"],
  ),
];
