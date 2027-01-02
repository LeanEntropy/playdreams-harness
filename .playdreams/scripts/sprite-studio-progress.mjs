// The one-line protocol the import CLI emits on stderr and the upload queue
// parses: `<PROGRESS_PREFIX>{"raw":N,"clean":K,"total":N}`. It lives on its own
// so neither the importer's pixel pipeline nor the queue's spawn/receive graph is
// pulled into the other just to share one string. stderr keeps the importer's
// stdout as pure result JSON; the queue diverts these lines into the upload
// status and leaves the importer's `[X]` failure line intact.
export const PROGRESS_PREFIX = "@@ss-progress ";
