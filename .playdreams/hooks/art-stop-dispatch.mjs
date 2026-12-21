// Retired Stop hook of the ART-ONLY install profile. The art registry is no longer scanned at turn
// end (its readers refresh it: scripts/art-registry-refresh.mjs), so this does nothing and prints
// nothing. It stays on disk, importing no art module, only so an install whose settings.json still
// wires it keeps a working Stop hook; the stock art-profile settings no longer reference it, and
// the updater's settings merge removes that wiring.
import { isEntrypoint } from "../scripts/entrypoint.mjs";

if (isEntrypoint(import.meta.url)) process.exit(0);
