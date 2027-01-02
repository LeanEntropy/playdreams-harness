// The parity entries of the 3D Character Studio page (plan 2026-12-20 Task 8; split out of
// studio-parity.mjs, which spreads them into PAGE_ACTIONS). The page ships from the characters
// plugin (studio-plugins/characters/client); studio-parity.test.mjs scans it with the rest. Every
// write the page sends runs through the same plugin writer as its char_ tool, fenced to the linked
// checkout (editTarget). View-only controls (orbit, playback, overlays, previews, resize) carry
// data-local in the markup and need no entry here.
const P = "plugin/characters/";
const DRAFT_ROUTES = [
  ["draft", "Jumper tint: Save draft"],
  ["sockets", "Edit hand socket: Save socket"],
  ["loadouts", "Loadout: Save loadout"],
  ["rig-map", "Rig map: Save map"],
  ["events", "Event markers: Save events"],
  ["elements", "Part labels: Save labels"],
  ["extension-values", "Game look: Save"],
];
const JOB_ROUTES = [
  ["job", "Bake saved tint"],
  ["job-rig", "Edit bones and weights: Create draft ($0)"],
  ["job-render", "Rest pose: Render portrait"],
  ["job-spring", "Spring settings: Save on a reviewed rig draft"],
];

/** The entries, built with studio-parity.mjs's own helpers. */
export const characterEntries = ({ act, route, exempt, E, OWNER, TRANSPORT }) => {
  const write = ["editTarget"];
  const page = "characters";
  return [
    // Controls (data-action values in the page markup)
    act(
      "char_draft",
      page,
      "tint, socket, events, part labels: fields and Save",
      "char_draft",
      write,
    ),
    act("char_job", page, "Bake, Render portrait, bone and weight edits", "char_job", write),
    act("char_job_status", page, "a job's Check again", "char_job_status", []),
    act("char_job_cancel", page, "Cancel bake, Cancel render", "char_job_cancel", write),
    act("char_job_review", page, "Review draft, Retry review", "char_job_review", write),
    act("char_extension_preview", page, "Stage: Refresh", "char_extension_preview", write),
    // Publish into the game: the artist's own click (page key); char_publish asks for the card.
    act("char_publish", page, "Export: Publish to game", "char_publish", [...write, "pageKey"]),
    act(
      "char_select",
      page,
      "selection tools, Grow / Shrink / Clear, Save selection",
      "char_select",
      write,
    ),
    act(
      "char_request",
      page,
      "Request a fix: fields, File, Diagnose, Rebake",
      "char_request",
      write,
    ),
    act("char_request_status", page, "Request a fix: pick, Show me", "char_request_status", []),
    act("char_sketchfab_search", page, "Sketchfab search and Search", "char_sketchfab_search", []),
    E("char_settings_jobs", page, "Settings: Local Blender jobs", null, [], {
      action: "char_settings_jobs",
      exempt: `${OWNER}. Local Blender jobs run Blender on this machine for agent tools; off by default`,
    }),
    // Writes (the routes the page posts)
    ...DRAFT_ROUTES.map(([leaf, c]) => route(`POST ${P}${leaf}`, page, c, "char_draft", write)),
    route(`POST ${P}poses`, page, "Face: Save pose", "char_face_pose", write),
    route(`POST ${P}face-clips`, page, "Face: Save clip", "char_face_clip", write),
    route(`POST ${P}selections`, page, "Part labels: Save selection", "char_select", write),
    route(`POST ${P}requests`, page, "Request a fix (every op)", "char_request", write),
    ...JOB_ROUTES.map(([leaf, c]) => route(`POST ${P}${leaf}`, page, c, "char_job", write)),
    route(`POST ${P}job-status`, page, "a job's progress", "char_job_status", []),
    route(`POST ${P}job-cancel`, page, "Cancel", "char_job_cancel", write),
    route(`POST ${P}job-review`, page, "Review draft", "char_job_review", write),
    route(`POST ${P}publish`, page, "Export: Publish to game", "char_publish", [
      ...write,
      "pageKey",
    ]),
    route(
      `POST ${P}extension-preview`,
      page,
      "Stage: a picture from the game's engine",
      "char_extension_preview",
      write,
    ),
    exempt(
      `POST ${P}extension-engine`,
      page,
      "Game look: the project's Godot, ready while the tab is open",
      `${TRANSPORT}: it draws and writes nothing, and char_extension_preview starts Godot itself`,
    ),
    exempt(
      `POST ${P}extension-import`,
      page,
      "Import in Godot",
      `${OWNER}. It changes the game's .import, .uid and .godot files, so only the user's click on the page starts it`,
      ["pageKey"],
    ),
    exempt(
      `POST ${P}publish-plan`,
      page,
      "Export: the Game look settings a publish would send",
      "read: writes nothing; char_publish shows the same list on its approval card",
    ),
    route(`POST ${P}job-model`, page, "the reviewed draft in the viewer", "char_job_review", write),
    route(
      `POST ${P}job-preview`,
      page,
      "the reviewed draft's export preview",
      "char_job_review",
      write,
    ),
    exempt(
      `POST ${P}job-image`,
      page,
      "the finished portrait PNG",
      "read: the bytes of a finished render for this tab's image; no state changes, and char_job_status reports the job",
    ),
    exempt(
      `POST ${P}settings`,
      page,
      "Settings: Local Blender jobs, auto-parts colour priors",
      `${OWNER}. Local Blender jobs run Blender on this machine for agent tools (off by default), so the save needs the page key; the colour priors share this fenced route`,
      ["pageKey"],
    ),
    exempt(
      `POST ${P}ticket`,
      page,
      "the viewer's model download",
      `${TRANSPORT}: it mints a read ticket for the viewer's GET model; no state changes`,
    ),
  ];
};
