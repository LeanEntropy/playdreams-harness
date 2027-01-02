// NAMES KEPT FOR OLD COPIES. An update keeps a script the
// project edited; an old copy that imports one of these must still load beside the new modules. The
// modules that had them re-export them. No current code uses them, and none of them writes a log.
import { REPLAY_CEILING } from "./memory-block.mjs";

export const LOG_TAIL_BUDGET = REPLAY_CEILING;
export const LOG_PREAMBLE = "";
export const renderMetaLine = () => "";
export const renderLogEntry = () => "";
export const lessonAdvice = () => "";
export const projectAgentMemory = () => ({ block: "", count: 0, emitted: 0 });
