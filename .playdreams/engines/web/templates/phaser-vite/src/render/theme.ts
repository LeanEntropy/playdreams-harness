// Visual tokens (colours only). Gameplay numbers live in tuning.ts; this file
// is the art layer, kept separate so a redressing pass never touches the sim.
// Colours are 0xRRGGBB ints (Phaser fill colours) plus CSS strings for text.

export const THEME = {
  font: "Segoe UI, Roboto, system-ui, sans-serif",
  background: 0x0b0e14,
  backgroundCss: "#0b0e14",
  grid: 0x1d2740,
  wall: 0x2f3d63,
  player: 0x66ccff,
  playerHighlight: 0xffffff,
  pickup: 0xffd166,
  pickupCore: 0xfff3c4,
  hazard: 0xff5a5f,
  hazardCore: 0xffd2d3,
  spark: 0xffffff,
  hudText: "#e6edf7",
  hudDim: "#7d8aa6",
  win: "#7cf29c",
  lose: "#ff8b8f",
} as const;
