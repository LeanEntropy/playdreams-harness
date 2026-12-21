// The session banner's degraded-registry line (plan U5): printed once per SessionStart when
// .playdreams/personas/roles.json is missing, unparseable or schema-invalid and the shipped roles
// (roles-fallback.mjs) are in use. One memoized read, no spawn; null when the registry is healthy.
import { loadRoles } from "./roles.mjs";

export const ROLES_DEGRADED_LINE =
  "[roles] roles.json unreadable — shipped roles in use; run /update-playdreams-harness";

export const rolesBannerLine = (reg = loadRoles()) => (reg.degraded ? ROLES_DEGRADED_LINE : null);
