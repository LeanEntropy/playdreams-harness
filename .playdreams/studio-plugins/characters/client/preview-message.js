// What the stage says when it shows no model. `step` is how far opening it got: "ticket", "download",
// "webgl" or "parse". Without one, the record itself has nothing to open.
export const NEEDS_MODEL = "Needs a loaded model.";

export function previewMessage(step,{issue}) {
  if (step==="ticket" || step==="download") return {text:"Could not load the model.",action:"retry"};
  if (step==="webgl") return {text:"3D needs WebGL, which this browser has turned off.",action:undefined};
  if (step==="parse") return {text:"This model could not be opened.",action:"retry"};
  if (issue) return {text:"This model could not be checked. "+issue+".",action:"sources"};
  return {text:"No 3D model yet.",action:undefined};
}
