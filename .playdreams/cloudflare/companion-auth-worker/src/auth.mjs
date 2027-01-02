// .playdreams/cloudflare/companion-auth-worker/src/auth.mjs
// No platform crypto: a pure-JS constant-time compare keeps this importable by
// both the Worker runtime and `node --test`. Adequate for a shared dev password.

export function parseBasicAuth(headerValue) {
  if (!headerValue) return null;
  const [scheme, encoded] = String(headerValue).split(" ");
  if (scheme !== "Basic" || !encoded) return null;
  let decoded;
  try { decoded = atob(encoded); } catch { return null; }
  const i = decoded.indexOf(":");
  if (i < 0) return null;
  return { user: decoded.slice(0, i), pass: decoded.slice(i + 1) };
}

export function constantTimeEqual(a, b) {
  a = String(a); b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i < b.length ? i : 0);
  return diff === 0;
}

// `base` is the deployment's zone (COMPANION_CLOUDFLARE_BASE_DOMAIN); no default.
export function subdomainOf(hostname, base) {
  if (!base) return null;
  const h = String(hostname).toLowerCase();
  const suffix = `.${base}`;
  if (!h.endsWith(suffix)) return null;
  const label = h.slice(0, -suffix.length).split(".")[0]; // leftmost label, e.g. "my-game-companion"
  const cs = "-companion";
  // Only "<project>-companion" hosts are companions; anything else under the zone is not ours.
  if (!label.endsWith(cs) || label.length === cs.length) return null;
  return label.slice(0, -cs.length); // -> "my-game"
}

export function isAuthorized(authHeader, expectedUser, expectedPass) {
  const c = parseBasicAuth(authHeader);
  if (!c) return false;
  const u = constantTimeEqual(c.user, expectedUser);
  const p = constantTimeEqual(c.pass, expectedPass);
  return u && p; // evaluate both before returning (no field-level short-circuit)
}
