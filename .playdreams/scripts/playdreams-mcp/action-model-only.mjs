// The action-registry entries with no page button (`button: false`), each with the reason. Split
// out of action-registry.mjs (which re-exports it) when the write-target transport took that file
// past the 300-line cap.
import { projectActions } from "../project-tabs.mjs";
/**
 * Entries with no page button (`button: false`), each with the reason. The structural test pins
 * this set, so a new buttonless entry must be argued for here.
 */
export const MODEL_ONLY = new Map([
  [
    "studio_open",
    "opens the studio from the terminal; inside an open page there is nothing to open, and a new window needs a fresh bootstrap code from the session side",
  ],
  [
    "studio_state",
    "reports what the page shows to the session; the page already is that state, so a button would only echo it back to itself",
  ],
  [
    "studio_screenshot",
    "the session's view of the page; the artist already sees it, and a screenshot of the studio from inside the studio has no use a browser's own does not cover",
  ],
  [
    "art_list",
    "returns the gallery's records to the session; in the page the gallery grid IS that list (it renders it, it does not request it)",
  ],
  [
    "art_show",
    "returns one record to the session; in the page a tile click (studio_select) opens the same record in the drawer",
  ],
  [
    "art_lineage",
    "returns parents and children to the session; in the page they are the drawer's Parents/Children rows, which select (studio_select) rather than fetch",
  ],
  [
    "art_quote",
    "a price for the session before a paid call; the page's Generate modal computes the same upper bound live from the mode table with no request",
  ],
  [
    "art_register",
    "registers one file an agent wrote, by path; the page's only registration control (Rescan) registers every new file under the scan's actor and takes no path",
  ],
  [
    "art_import_version",
    "copies a version into the agent's own working copy by workdir; in the page the version viewer's Import button posts the same import (POST gallery/import) with the tab's edit target",
  ],
  [
    "art_generate_image",
    "the studio page has no image-generation control (images come from the session or the jen-generate CLI); a button would be new UI, not a mapping",
  ],
  [
    "art_extract",
    "a thin entry over art_generate_image's perceive job (same plan, quote and approval); the page has no generation control, and Jen offers an extraction only when flat-key QA fails",
  ],
  [
    "art_test_seam",
    "a measured verdict for the session; in the page the picker's live seam readout already shows the same score as the artist edits the loop",
  ],
  [
    "art_test_alpha",
    "a measured verdict for the session; in the page the artist judges the cut-out over the checkerboard and records the matte verdict (art_approve_take)",
  ],
  [
    "art_test_size",
    "a measured verdict for the session against art-direction.json; the page has no size control to map it to, so a button would be new UI",
  ],
  [
    "art_test_play",
    "a timing verdict and strip for the session; in the page the picker already plays the take live at its fps (the Play control), which is what the artist watches",
  ],
  [
    "art_test_overlay",
    "composites art onto a game capture the session made (run-capture.mjs); the studio page shows no game captures, so there is no control to map it to",
  ],
  [
    "art_retake",
    "re-runs a stored take's own request for the session; the artist's equivalent is Generate in the modal (art_generate_take), which composes a fresh request",
  ],
  [
    "art_delete",
    "moves one asset into the trash from the session's workdir; the page's Delete is the drawer's in-page confirm over POST gallery/delete, the same delete request with the tab's edit target",
  ],
  [
    "art_trash_list",
    "returns the trash to the session; in the page the Gallery's trash notice shows its size and the Empty trash panel lists its entries",
  ],
  [
    "art_trash_restore",
    "restores one trash entry into the session's workdir; the page has no restore control (the owner restores with `art-studio.mjs trash restore`), so the chat's path is this tool",
  ],
  [
    "studio_settings_get",
    "returns what the Settings page shows to the session; in the page the Settings view IS that state (it renders the same GET bodies)",
  ],
  [
    "studio_settings_set",
    "the session's Settings change: lowers apply, raises file a budget request, the video host waits for the owner's Yes; the page's Save posts its own page-key routes (/api/settings/budget, /api/settings/video)",
  ],
  [
    "art_trash_empty",
    "the session's Empty trash, gated on the owner's Yes to the server's own chat question; the page's Empty trash is its in-page confirm over POST gallery/trash/empty",
  ],
]);

// The 3D Character Studio's tools have no page button: the Characters tab is its own UI, and the
// tools are the linked session's way in. Writes say so; they stay fenced to the linked checkout.
for (const entry of projectActions)
  MODEL_ONLY.set(
    entry.name,
    entry.scope === "write"
      ? "3D Character Studio write for the linked session (checkout-fenced); the Characters tab has its own controls"
      : "3D Character Studio read for the linked session; the Characters tab shows the same data",
  );
