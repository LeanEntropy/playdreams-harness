// Sample absolute local time so scrubbing to the last key never wraps to zero.
export function playback(mixer, clips, draw, report, baked) {
  let motion;
  let action, duration=0, time = 0, speed = 1, playing = false, looping = true;
  let spring, remainder=0, springTime=0, preview, saved;
  const step=1/120;
  function pose(at) {
    action.time=at;
    if (motion) motion.seek(at,()=>mixer.update(0));
    else mixer.update(0);
  }
  function reset() {
    remainder=0;
    springTime=time;
    spring?.restore();
    if (preview || !spring || !action) return;
    // Rebuild recent history on scrub without unbounded work on long clips.
    const steps=Math.min(240,Math.floor(time/step));
    pose(time-steps*step);
    spring.init();
    for(let i=steps-1;i>=0;i--) {
      pose(time-i*step);
      spring.advance(step);
    }
  }
  function sample() {
    if (preview) preview.sample(time);
    else if (action) {
      pose(time);
    }
    draw();
    report(time, duration, playing);
  }
  return {
    preview(next) {
      if (preview) {
        preview.stop();
        ({time,duration,playing}=saved);
        action?.play();
      }
      preview=next;
      if (next) {
        saved={time,duration,playing};
        motion?.reset();
        action?.stop();
        duration=next.duration;
        time=0;
        playing=true;
      }
      reset();
      sample();
    },
    redraw:sample,
    setSpring(next) {
      spring?.restore();
      spring=next;
      reset();
      sample();
    },
    pose() { return {clip:action?.getClip().name??"",time,restPose:!action}; },
    select(index) {
      if (preview) this.preview(null);
      motion?.reset();
      action?.stop();
      const clip = clips[index];
      motion=baked && clip===baked.clip?baked.driver:null;
      duration = clip?.duration ?? 0;
      action = duration > 0 ? mixer.clipAction(clip).reset().play() : null;
      time = 0;
      playing = !!action;
      reset();
      sample();
    },
    toggle() {
      if (!action && !preview) return;
      playing = !playing;
      if (playing && time === duration) { time=0; reset(); }
      sample();
    },
    seek(fraction) {
      if (!action && !preview) return;
      playing = false;
      time = Math.max(0, Math.min(1, fraction)) * duration;
      preview?.seek?.(time);
      reset();
      sample();
    },
    // Previews compare clips over and over, so they always repeat.
    setLoop(on) { looping = on; },
    setSpeed(value) { speed = Math.max(0.1, Math.min(2, value)); },
    tick(seconds) {
      if (!playing) return;
      const ends=!looping && !preview && time+seconds*speed>=duration;
      const elapsed=ends?duration-time:seconds*speed;
      preview?.advance?.(elapsed);
      time=ends?duration:(time+elapsed)%duration;
      if (ends) playing=false;
      if (spring && !preview) {
        remainder+=elapsed;
        if (remainder>2) reset();
        while (remainder+1e-10>=step) {
          remainder-=step;
          const at=ends?Math.max(0,time-remainder):((time-remainder)%duration+duration)%duration;
          pose(at);
          spring.advance(step,at<springTime);
          springTime=at;
        }
      }
      sample();
    },
  };
}

// Fixed walk and run contact fixture for a mixer-only slide check. Time wraps in the mixer,
// travel stays continuous.
export function contactSlide(sampleToe) {
  const measurements = [];
  for (const [name,frames,stride,contacts] of [
    ["walk",70,2.561548,[[12,27,"R"],[31,45,"L"],[48,62,"R"],[64,80,"L"]]],
    ["run",19,2.564344,[[8,13,"L"],[17,22,"R"]]]
  ]) {
    for (const [start,end,side] of contacts) {
      const samples = [];
      let drift = 0;
      for (let i=start*4;i<=end*4;i++) {
        const phase = i/(frames*4);
        const {x,z} = sampleToe(name,side,phase,-phase*stride);
        for (const prev of samples)
          drift = Math.max(drift,Math.hypot(x-prev.x,z-prev.z));
        samples.push({x,z});
      }
      measurements.push({name,side,start,end,cm:drift*100});
    }
  }
  return measurements;
}
