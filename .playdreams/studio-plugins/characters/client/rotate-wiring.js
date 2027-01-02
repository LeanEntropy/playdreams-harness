// Page wiring for the rotate gizmo (rotate-gizmo.js) in Rig, sockets and item placement.
// Blender keys: R starts a free rotation under the pointer; X/Y/Z then constrain it (twice = local).
// A commit only edits the object: panels save through their own routes (socketDraftBody for
// sockets), so CAS and parity are unchanged. A cancel restores the start rotation and writes nothing.
import { createRotateGizmo } from "./rotate-gizmo.js";

const FIELD = /^(?:INPUT|TEXTAREA|SELECT)$/;
// Euler degrees -> quaternion [x,y,z,w], three.js order "XYZ" (what the numeric fields mean).
export function eulerDegToQuat([x,y,z]) {
  const r=Math.PI/360, c1=Math.cos(x*r), c2=Math.cos(y*r), c3=Math.cos(z*r), s1=Math.sin(x*r), s2=Math.sin(y*r), s3=Math.sin(z*r);
  return [s1*c2*c3+c1*s2*s3, c1*s2*c3-s1*c2*s3, c1*c2*s3+s1*s2*c3, c1*c2*c3-s1*s2*s3];
}
// The socket draft body POSTed to plugin/characters/sockets (the numeric fields and the gizmo share it).
export const socketDraftBody = (previous,anchor) => ({ previous, pos:anchor.position.toArray(), quat:anchor.quaternion.toArray() });

export function wireRotateGizmo({ enabled=()=>true, beforeBegin=()=>{}, draw=()=>{}, onChange=()=>{}, onCommit=()=>{}, onCancel=()=>{}, ...view }) {
  const gizmo = createRotateGizmo({ ...view,
    onChange:(o,r)=>{ onChange(o,r); draw(); }, onCommit:(o,r)=>{ onCommit(o,r); draw(); }, onCancel:o=>{ onCancel(o); draw(); } });
  const win = view.dom.ownerDocument?.defaultView ?? globalThis;
  const key = e => {
    if ((e.key!=="r" && e.key!=="R") || e.ctrlKey || e.metaKey || e.altKey || gizmo.active || !enabled()) return;
    const t = e.target;
    if (t && (FIELD.test(t.tagName) || t.isContentEditable)) return;
    beforeBegin();
    if (gizmo.begin("view")) { e.preventDefault(); draw(); }
  };
  win.addEventListener("keydown",key);
  const dispose = gizmo.dispose;
  gizmo.dispose = () => { win.removeEventListener("keydown",key); dispose(); };
  return gizmo;
}
