// AdMob id shape rules for the iOS release preflight. Pure: string in, problem sentence (or null) out.
//
// An app id joins publisher and app with `~`; an ad unit joins publisher and unit with `/`. They are
// not interchangeable. Blank, a test-publisher id, or the wrong shape all degrade the same way at
// runtime — the SDK serves Google's demo inventory and the account earns nothing, with no error — so
// "non-empty" is not a check; the id has to be positively shaped and under a real publisher.
export const APP_ID_RE = /^ca-app-pub-\d{16}~\d+$/;
export const UNIT_ID_RE = /^ca-app-pub-\d{16}\/\d+$/;

// Every Google sample id (app ids AND units, iOS and Android) is issued under this one publisher.
// Matching the publisher rather than a list of literals catches any future sample id too.
export const ADMOB_TEST_PUBLISHER = "ca-app-pub-3940256099942544";

export function admobPublisherOf(id) {
  const m = /^(ca-app-pub-\d{16})[~/]/.exec(String(id ?? ""));
  return m ? m[1] : null;
}

export function admobIdProblem(id, kind) {
  const v = String(id ?? "").trim();
  if (!v) return `is empty, so the build falls back to Google's public test ${kind} id`;
  if (admobPublisherOf(v) === ADMOB_TEST_PUBLISHER)
    return `belongs to Google's test publisher ${ADMOB_TEST_PUBLISHER}`;
  const re = kind === "app" ? APP_ID_RE : UNIT_ID_RE;
  if (!re.test(v))
    return `is not a well-formed AdMob ${kind} id (expected ca-app-pub-<16 digits>${kind === "app" ? "~" : "/"}<digits>): ${v}`;
  return null;
}
