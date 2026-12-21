// Each state starts with the same open RGBA8 image, even on reverse seeks.
export function eyeAtlasPixels(open,{left,right},bits) {
  if (!(open instanceof Uint8ClampedArray || open instanceof Uint8Array) || !open.length || open.length%4)
    throw TypeError("Expected RGBA8 pixels");
  if (!Number.isInteger(bits) || bits<0 || bits>3) throw RangeError("Invalid eye atlas state");
  const data=new Uint8ClampedArray(open);
  function blend(mask) {
    for (const row of mask) {
      const [pixel,opacity]=row;
      if (!Number.isInteger(pixel) || pixel<0 || pixel>=data.length/4)
        throw RangeError("Eye mask outside image");
      // Clamped writes round ties to even after each row, including overlaps.
      for (let c=0;c<3;c++) {
        const i=4*pixel+c;
        data[i]+=(row[c+2]-data[i])*opacity;
      }
    }
  }
  if (bits&1) blend(left);
  if (bits&2) blend(right);
  return data;
}

// Playback v1 stores final lid bits. Never threshold a baked frame again.
export function eyeAtlasPlayback(track,setLids) {
  const {version,dur,fps,frames}=track??{};
  if (version!==1 || fps!==100 || !Number.isInteger(dur) || dur<1 || dur>10 ||
      !Array.isArray(frames) || frames.length!==dur*fps+1)
    throw RangeError("Invalid eye atlas track");
  const samples=[...frames];
  if (samples.some(bits=>!Number.isInteger(bits) || bits<0 || bits>3))
    throw RangeError("Invalid eye atlas frame");
  let current;
  function apply(bits) {
    if (bits!==current) setLids(bits);
    current=bits;
    return bits;
  }
  return {
    seek(seconds) {
      if (!Number.isFinite(seconds)) throw RangeError("Expected finite seconds");
      const time=Math.max(0,Math.min(dur,seconds));
      // Compare in seconds so 0.29 * 100 rounding down cannot lose a frame.
      const nearest=Math.round(time*fps);
      return apply(samples[nearest/fps>time?nearest-1:nearest]);
    },
    reset:()=>apply(0)
  };
}
