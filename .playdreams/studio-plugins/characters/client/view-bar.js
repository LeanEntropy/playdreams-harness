// The camera controls on the stage. Left and right are the character's own sides.
const VIEWS = [["Front","front","From the front"],["3/4","three-quarter","Three-quarter view"],
  ["Left","left","The character's own left side"],["Right","right","The character's own right side"],["Back","back","From behind"]];

export function viewBar(viewport) {
  const bar = document.createElement("div");
  bar.className = "cs-views";
  bar.setAttribute("role","group");
  bar.setAttribute("aria-label","Camera");
  bar.hidden = true;
  viewport.append(bar);
  let camera;
  function group(...buttons) {
    const box = document.createElement("span");
    for (const [text,title,run] of buttons) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.title = title;
      button.onclick = run;
      box.append(button);
    }
    bar.append(box);
    return box;
  }
  const named = group(...VIEWS.map(([text,name,title])=>[text,title,()=>camera.look(name)]));
  const mark = now=>VIEWS.forEach(([,name],i)=>named.children[i].setAttribute("aria-pressed",String(name===now)));
  mark();
  const spin = group(["Spin","Turn the camera around the model",
    ()=>camera.spin(spin.getAttribute("aria-pressed")!=="true")]).children[0];
  spin.setAttribute("aria-pressed","false");
  const zoom = group(["−","Zoom out",()=>camera.zoom(-1)],["+","Zoom in",()=>camera.zoom(1)],
    ["Reset","Back to the opening view",()=>camera.resetView()]);
  zoom.children[0].setAttribute("aria-label","Zoom out");
  zoom.children[1].setAttribute("aria-label","Zoom in");
  zoom.children[2].setAttribute("aria-label","Reset view"); // other tools have a Reset of their own
  return {
    bar,
    /** `next` is what viewer.open returned, or nothing while no model is open. */
    use(next) {
      camera = next;
      bar.hidden = !next;
      spin.setAttribute("aria-pressed","false");
      mark();
      if (!next) return;
      next.onSpin = on=>spin.setAttribute("aria-pressed",String(on));
      next.onLook = mark;
    },
    /** Face has views of its own and puts the camera back when it closes. */
    pause(on) {
      if (on) camera?.spin(false);
      bar.hidden = on || !camera;
    }
  };
}
