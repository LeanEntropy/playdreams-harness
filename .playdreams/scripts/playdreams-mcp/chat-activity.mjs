// Activity lines for the studio chat: when the session that holds an artist message calls a studio
// or art action, the page shows a muted step ("Generating an image…") above the coming reply, like
// a tool-use row. Only the ACTION NAME is ever mapped or sent — never its arguments, which can carry
// prompts, paths or keys. An unknown name gets a generic line built from the name alone.

const LABELS = Object.freeze({
  art_list: "Reading the gallery",
  art_show: "Looking at a piece of art",
  art_lineage: "Tracing where it came from",
  art_register: "Registering art",
  art_export: "Exporting art",
  art_import_version: "Importing a version of art",
  art_quote: "Pricing a generation",
  art_generate_image: "Generating an image",
  art_extract: "Extracting a layer from an image",
  art_generate_take: "Generating a take",
  art_retake: "Generating a new take",
  art_reclean: "Cleaning up frames",
  art_approve_take: "Approving a take",
  art_cancel: "Cancelling a job",
  art_star: "Starring art",
  art_set_source: "Recording where the image came from",
  art_test: "Testing the art",
  art_test_alpha: "Checking transparency",
  art_test_overlay: "Checking the overlay",
  art_test_play: "Playing the animation",
  art_test_seam: "Checking the loop seam",
  art_test_size: "Checking the size",
  studio_navigate: "Opening a studio page",
  studio_filter: "Filtering the studio page",
  studio_select: "Selecting art",
  studio_set_view: "Changing the view",
  studio_state: "Looking at your screen",
  studio_screenshot: "Taking a screenshot",
  studio_work_on: "Opening the image thread",
  studio_sprites_open: "Opening art on the Sprites page",
});

const NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;

/** The step text for an action name, or null for a name that is not a plain action identifier. */
export function activityLabel(name) {
  if (typeof name !== "string" || !NAME_RE.test(name)) return null;
  if (Object.hasOwn(LABELS, name)) return LABELS[name];
  return `Running ${name.replace(/_/g, " ")}`;
}
