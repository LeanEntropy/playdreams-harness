// footage-sweep-rate — the sampling-rate guard for a sweep. A frame period is 1000/fps ms; an event
// shorter than one frame period cannot be seen, so a motion or timing claim taken from frames sampled
// that far apart rests on evidence that cannot establish it. `--min-event-ms <n>` refuses a sweep
// whose frame period exceeds the shortest event the reader intends to measure.

/** The refusal string when the sweep's frame period is coarser than `minEventMs`, else null. An
 *  undefined `minEventMs` means the caller declared no floor, so nothing is refused. */
export function framePeriodProblem({ fps, minEventMs } = {}) {
  if (minEventMs == null) return null;
  const period = 1000 / Number(fps);
  if (!Number.isFinite(period) || period <= Number(minEventMs)) return null;
  return (
    `the sweep samples at ${Number(fps)} fps — a frame every ${period.toFixed(1)} ms — but ` +
    `--min-event-ms is ${minEventMs}: an event shorter than one frame period cannot be seen, so a ` +
    `motion or timing claim from this sweep would rest on frames too far apart to establish it. ` +
    `Re-sweep at a higher --fps.`
  );
}
