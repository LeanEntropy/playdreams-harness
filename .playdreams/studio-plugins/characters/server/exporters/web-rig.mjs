import { playback } from "../../client/playback.js";
import { strandSpring } from "../../client/spring.js";

// One mixer per loaded instance. Resolve colliders inside that instance even
// when several characters with identically named bones share a world.
export function createRigPlayer(T,{scene,animations,spring}) {
  const settings=spring?.settings;
  if (!settings || settings.joints.length!==settings.lengths.length || !settings.joints.length)
    throw Error("Missing spring chain");
  const bones=settings.joints.map(name=>scene.getObjectByName(name));
  if (bones.some((b,i)=>!b?.isBone || (i && b.parent!==bones[i-1])) ||
      settings.colliders?.some(c=>!scene.getObjectByName(c.bone)?.isBone))
    throw Error("Incompatible spring skeleton");
  const motion=strandSpring(T,bones,settings,()=>{},scene);
  const mixer=new T.AnimationMixer(scene);
  const player=playback(mixer,animations,()=>scene.updateMatrixWorld(true),()=>{});
  player.setSpring(motion);
  return {
    play(name) {
      const index=animations.findIndex(clip=>clip.name===name);
      if (index<0) throw Error("Unknown rig clip");
      player.select(index);
    },
    tick:player.tick, seek:player.seek, toggle:player.toggle, setSpeed:player.setSpeed,
    stop() { player.select(-1); }
  };
}
