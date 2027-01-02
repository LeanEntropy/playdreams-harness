---
name: unity-playmode-smoke
description: Runtime gate for a visible Unity 6 feature — PlayMode boot-and-soak smoke via tests-run (real boot scene, seeded state, screen walk); zero console errors tolerated. Run after building or changing a visible Unity feature, before calling it done.
---

# Unity play-mode smoke — "test like a user"

`unity-validate` proves the project **compiles**; `unity-capture` proves a screen **looks** right.
Neither proves it **runs**. This skill is the missing runtime gate: it verifies a feature the way a
human tester would — boot the real game, reach the screen through the real navigation on representative
save state, and watch the console the whole time.

## Why this exists (the trap it prevents)

Verifying a screen by **teleporting** straight to it (a debug jump hook) + a single screenshot + a
point-in-time console check, on **empty / cheat-injected** save state, misses real bugs:
- popups/triggers that only fire from `Update()` on the **real boot path** (a first-time daily-bonus
  popup NRE-crashing the game);
- gaps that only appear on **progressed** save state (currency, roster, unlocked buttons);
- exceptions that fire **outside** the moment you happened to check the console.

Captured from real use (`.playdreams/var/tracking/harness-insights.jsonl`, 2026-06-08). The fix is a standing gate.

## THE GATE

> **A Unity screen/feature is NOT verified until a boot-and-soak PlayMode smoke test passes with
> ZERO console errors on a real boot + navigation run with a SEEDED representative save.**
> Never sign off from a teleport-only jump, an empty/cheat save, or a single-moment console check.

**Zero tolerance:** any `LogType.Error` / `LogType.Exception` / `LogType.Assert` during the run is a
failure — there are **no "it's just a stub" exclusions** (a dead/stubbed backend must fail *gracefully*,
not throw). Collect across the **whole run** (subscribe `Application.logMessageReceived` in `[SetUp]`),
not point-in-time snapshots. A screen's `OnInit()` can throw **synchronously** (it does NOT route through
`logMessageReceived`) — `try/catch` the navigation call so the walk reports every broken screen instead
of aborting on the first.

## Run it with `tests-run`, not interactive MCP

Run the smoke test as a **PlayMode test** through the MCP's `tests-run` tool. This is deterministic and
**sidesteps the stale-assembly flake** that plagues interactive play after a recompile (newly-added
methods read "method not found", recent guards appear reverted). `tests-run` spins a clean play session.

The commands below use the raw CLI transport (the default): `MCPWRAP_FORCE_CLI=1` runs the
project-local `unity-mcp-cli` from `.playdreams/mcp-external` (PATH only as the labelled fallback;
PowerShell: `$env:MCPWRAP_FORCE_CLI='1'` first). If `PLAYDREAMS_UNITY_MCP_WRAP=1`, drop the prefix.

```bash
# Core gate (must PASS) — boot + seed + main-screen first-time-trigger soak:
MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool tests-run --path "<unityProjectDir>" --raw --timeout 300000 \
  --input '{"testMode":"PlayMode","testMethod":"PlaydreamsTests.BootSmokeTest.Boot_And_Soak_MainScreen","includePassingTests":true,"includeMessages":true,"includeStacktrace":true}'

# Prove the gate actually catches failures (run this so you can trust a PASS):
MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool tests-run --path "<unityProjectDir>" --raw --timeout 120000 \
  --input '{"testMode":"PlayMode","testClass":"ConsoleGateSelfTest","includePassingTests":true}'

# Full class (core gate + screen walk):
MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool tests-run --path "<unityProjectDir>" --raw --timeout 540000 \
  --input '{"testMode":"PlayMode","testClass":"BootSmokeTest","includePassingTests":true,"includeMessages":true,"includeStacktrace":true}'
```

## MANDATORY final step — record the verdict (never hand-write it)

The turn-end gate reads `.playdreams/var/state/feature-verify.json`. Unity has **no Node runner** (Godot
and web runners write their own record), so the record is authored by a wrap-CLI over the tool's ACTUAL
output — **save the `tests-run` result and pipe it through**, never type `{smoke:{ok:true}}` from memory:

```bash
# capture the raw result, then derive the record from it (NUnit pass/fail, mechanically).
# Results go in the project's scratch dir, never OS temp:
mkdir -p .playdreams/var/tmp
MCPWRAP_FORCE_CLI=1 node .playdreams/engines/unity/mcp-wrap/cli.mjs run-tool tests-run --path "<unityProjectDir>" --raw --timeout 540000 \
  --input '{"testMode":"PlayMode","testClass":"BootSmokeTest","includePassingTests":true}' > .playdreams/var/tmp/tests-run.json
node .playdreams/scripts/unity-verify-record.mjs --from-tests-run .playdreams/var/tmp/tests-run.json --section smoke
# the EditMode/PlayMode SUITE (the `tests` half of the gate) — same CLI, --section tests:
node .playdreams/scripts/unity-verify-record.mjs --from-tests-run .playdreams/var/tmp/suite.json --section tests
```

`--section both` writes `smoke` and `tests` from ONE result (only correct when that run WAS the whole
suite). The CLI **fails closed**: an unparseable payload or a zero-test run records `ok:false`, never a
silent green. Exit 1 = the record says the run failed.

- **Generous `--timeout`.** Real boot (logos + scene load + serial manager init) can be 45–60s; don't let
  a short timeout mask a genuine hang.
- **Precondition:** all open scenes saved (`tests-run` aborts on a dirty scene).
- **Ordering caveat:** PlayMode tests in one batch share a single play session and the screen cache, so a
  screen created by an earlier test won't be re-`OnInit`'d by a later one — a first-time-init bug can be
  masked by ordering. Run the **screen-walk test in isolation** for a deterministic per-screen result.

## Scaffold (drop into `Assets/Tests/PlayMode/`, fill the `TODO(project)` blanks)

Three files + an asmdef. `GameReflection.cs` is generic. In `BootSmokeTest.cs`, replace the `TODO(project)`
constants with your game's boot scene, screen-router type, seed hook, and screen list. Game code is called
by **reflection** (the same public static hooks the MCP bridge drives) so the test asmdef needs no
compile-time link to `Assembly-CSharp` (which a PlayMode asmdef can't reliably reference in Unity 6).

### `PlaydreamsTests.PlayMode.asmdef`
```json
{
  "name": "PlaydreamsTests.PlayMode",
  "references": ["UnityEngine.TestRunner", "UnityEditor.TestRunner"],
  "includePlatforms": [],
  "excludePlatforms": [],
  "overrideReferences": true,
  "precompiledReferences": ["nunit.framework.dll"],
  "autoReferenced": false,
  "defineConstraints": ["UNITY_INCLUDE_TESTS"]
}
```
Never add the legacy `"optionalUnityReferences": ["TestAssemblies"]` beside these references:
Unity 6 logs "Assembly has duplicate references" and does not build the test assembly (0 tests).

### `GameReflection.cs` (generic — only the namespace may change)

Copy `.playdreams/engines/unity/templates/GameReflection.cs` into `Assets/Tests/PlayMode/`.
Adjust the `namespace` if your project uses a different test namespace (default: `PlaydreamsTests`).

### `BootSmokeTest.cs` (template — fill every `TODO(project)`)
```csharp
using System;
using System.Collections;
using System.Collections.Generic;
using System.Text;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.TestTools;

namespace PlaydreamsTests
{
    // "Test like a user" boot smoke test. Boots the REAL scene, seeds representative state, lands on the
    // main screen so Update()-driven first-time triggers fire, soaks, then walks the core screens — with
    // a ZERO-TOLERANCE console gate the whole time.
    public class BootSmokeTest
    {
        // TODO(project): the DETERMINISTIC boot scene. Prefer an OFFLINE boot scene if the online one
        // blocks on dead backends (GameSparks/Facebook/etc.). Must exercise the real managers + router.
        private const string BOOT_SCENE_PATH = "Assets/Scenes/Boot.unity";

        // TODO(project): the screen-router / menu singleton type (the one the MCP bridge drives).
        private const string ROUTER_TYPE = "MenuManager";

        // TODO(project): public static hooks on ROUTER_TYPE. Seed = inject a representative save
        // (currencies, rank/unlocks, roster, a "first-time trigger due" condition). Show = navigate.
        private const string SEED_HOOK = "DebugSeedTesterProfile";
        private const string SHOW_HOOK = "DebugShowScreen";

        // TODO(project): the main screen + the param that forces its first-time Update() trigger flow,
        // and the core-loop/collection screens to walk.
        private const string MAIN_SCREEN = "BaseScreen";
        private const string MAIN_SCREEN_TRIGGER_PARAM = "reset";
        private static readonly string[] SCREENS_TO_WALK = new string[]
        {
            "BaseScreen", "CampaignScreen", "CreaturesScreen", "InventoryScreen", "BaseScreen"
        };

        // TODO(project): a public static hook returning a JSON snapshot of the gameplay scalars
        // (score, currency, roster...). This is what proves the soak ADVANCED the game rather than
        // just loading a scene — the Unity analog of Godot's GameState provider / progression floor.
        private const string STATE_TYPE = "GameState";
        private const string STATE_SNAPSHOT = "SnapshotJson";

        private const float BOOT_TIMEOUT_SECONDS = 120f; // serial manager init is slow; leave margin.
        private const float SOAK_SECONDS = 4f;           // let Update()-driven first-time triggers fire.

        private readonly List<string> m_consoleErrors = new List<string>();

        [SetUp]
        public void SetUp()
        {
            m_consoleErrors.Clear();
            Application.logMessageReceived += OnLog;
        }

        [TearDown]
        public void TearDown() { Application.logMessageReceived -= OnLog; }

        private void OnLog( string condition, string stack, LogType type )
        {
            if ( type == LogType.Error || type == LogType.Exception || type == LogType.Assert )
                m_consoleErrors.Add( "[" + type + "] " + condition + "\n" + stack );
        }

        private void AssertNoConsoleErrors( string phase )
        {
            if ( m_consoleErrors.Count == 0 ) return;
            StringBuilder sb = new StringBuilder();
            sb.AppendFormat( "{0} console error(s)/exception(s) during '{1}' (zero tolerance):\n", m_consoleErrors.Count, phase );
            for ( int i = 0 ; i < m_consoleErrors.Count ; i++ ) sb.AppendFormat( "--- #{0} ---\n{1}\n", i + 1, m_consoleErrors[ i ] );
            Assert.Fail( sb.ToString() );
        }

        // CORE GATE (must-have): boot -> seed -> main screen first-time-trigger soak, zero errors.
        [UnityTest]
        public IEnumerator Boot_And_Soak_MainScreen()
        {
            yield return BootSeedAndShowMain();
            int framesBefore = Time.frameCount;
            string stateBefore = GameReflection.GetStatic( STATE_TYPE, STATE_SNAPSHOT ) as string;
            float elapsed = 0f;
            while ( elapsed < SOAK_SECONDS ) { elapsed += Time.unscaledDeltaTime; yield return null; }
            AssertNoConsoleErrors( "main-screen-soak" );
            // PROGRESSION FLOOR (required — a smoke that walks nothing is NOT a pass; the Godot analog
            // is run-smoke.mjs's [SMOKE-PROGRESS] scan. Unity has no Node runner, so this ASSERT is the
            // floor: it turns a hollow soak into a failing NUnit test, which unity-verify-record.mjs
            // then records as smoke.ok:false.)
            Assert.Greater( Time.frameCount, framesBefore, "frames did not advance during soak" );
            string stateAfter = GameReflection.GetStatic( STATE_TYPE, STATE_SNAPSHOT ) as string;
            Assert.AreNotEqual( stateBefore, stateAfter,
                "no runtime state changed during the soak — expose a static " + STATE_TYPE + "." + STATE_SNAPSHOT +
                "() returning a JSON snapshot of your gameplay scalars, or this smoke proves nothing." );
            Debug.Log( "[SMOKE-PROGRESS] screens=" + SCREENS_TO_WALK.Length + " stateDelta=true" );
        }

        // SCREEN WALK: visit each key screen on the seeded state and gate each; report ALL broken ones.
        [UnityTest]
        public IEnumerator Walk_Core_Screens_Has_Zero_Console_Errors()
        {
            yield return BootSeedAndShowMain();
            List<string> broken = new List<string>();

            for ( int i = 0 ; i < SCREENS_TO_WALK.Length ; i++ )
            {
                string screen = SCREENS_TO_WALK[ i ];
                string param = ( screen == MAIN_SCREEN ) ? MAIN_SCREEN_TRIGGER_PARAM : null;
                int before = m_consoleErrors.Count;

                bool threw = false; string msg = null;
                try { Show( screen, param ); }
                catch ( Exception e )
                {
                    threw = true;
                    Exception inner = ( e is System.Reflection.TargetInvocationException && e.InnerException != null ) ? e.InnerException : e;
                    msg = inner.GetType().Name + ": " + inner.Message;
                }

                for ( int f = 0 ; f < 30 ; f++ ) yield return null; // let the screen's state machine tick.

                if ( threw ) broken.Add( screen + " -> THREW " + msg );
                else if ( m_consoleErrors.Count - before > 0 ) broken.Add( screen + " -> " + ( m_consoleErrors.Count - before ) + " console error(s)" );
            }

            if ( broken.Count > 0 || m_consoleErrors.Count > 0 )
            {
                StringBuilder sb = new StringBuilder();
                sb.AppendFormat( "{0} screen(s) failed the walk (zero tolerance):\n", broken.Count );
                foreach ( string b in broken ) sb.Append( "  - " ).Append( b ).Append( '\n' );
                Assert.Fail( sb.ToString() );
            }
        }

        private IEnumerator BootSeedAndShowMain()
        {
            yield return SceneManager.LoadSceneAsync( BOOT_SCENE_PATH, LoadSceneMode.Single );

            float elapsed = 0f;
            while ( RouterReady() == false && elapsed < BOOT_TIMEOUT_SECONDS ) { elapsed += Time.unscaledDeltaTime; yield return null; }
            Assert.IsTrue( RouterReady(), "Boot did not complete within " + BOOT_TIMEOUT_SECONDS + "s." );
            AssertNoConsoleErrors( "boot" );

            GameReflection.CallStatic( ROUTER_TYPE, SEED_HOOK );
            yield return null;
            AssertNoConsoleErrors( "seed-profile" );

            Show( MAIN_SCREEN, MAIN_SCREEN_TRIGGER_PARAM );
            yield return null;
        }

        private static void Show( string name, string param ) { GameReflection.CallStatic( ROUTER_TYPE, SHOW_HOOK, name, param ); }

        // TODO(project): adapt "Instance" / "currentScreenName" to your router's ready signal.
        private static bool RouterReady()
        {
            object instance = GameReflection.GetStatic( ROUTER_TYPE, "Instance" );
            if ( instance == null ) return false;
            object current = GameReflection.GetInstance( instance, "currentScreenName" );
            return string.IsNullOrEmpty( current as string ) == false;
        }
    }
}
```

### `ConsoleGateSelfTest.cs` (generic — proves the gate trips)
```csharp
using System.Collections;
using System.Collections.Generic;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace PlaydreamsTests
{
    // Proves the zero-tolerance console collector actually catches failures — so a PASS is trustworthy.
    public class ConsoleGateSelfTest
    {
        private readonly List<string> m_errors = new List<string>();
        [SetUp] public void SetUp() { m_errors.Clear(); Application.logMessageReceived += OnLog; }
        [TearDown] public void TearDown() { Application.logMessageReceived -= OnLog; }
        private void OnLog( string c, string s, LogType t )
        {
            if ( t == LogType.Error || t == LogType.Exception || t == LogType.Assert ) m_errors.Add( c );
        }

        [UnityTest]
        public IEnumerator Collector_Catches_LogError_And_Exception()
        {
            // The Test Framework fails any test on an unexpected LogError ("Unhandled log message");
            // the injected ones are the point here, so let them through for this frame only.
            LogAssert.ignoreFailingMessages = true;
            Debug.LogError( "self-test injected error" );
            Debug.LogException( new System.Exception( "self-test injected exception" ) );
            yield return null;
            LogAssert.ignoreFailingMessages = false;
            Assert.GreaterOrEqual( m_errors.Count, 2, "the console gate FAILED to catch an injected error/exception." );
        }
    }
}
```

## Wiring into a project (once)
1. Create `Assets/Tests/PlayMode/` and drop the four files in; fill the `TODO(project)` blanks.
2. Ensure the boot scene is in **Build Settings** (a freshly-imported project sometimes points at a
   non-existent `SampleScene`). An offline boot scene that avoids dead backends is ideal.
3. Add a public static **seed hook** (representative save) and **show hook** (navigate) to your router if
   they don't exist — these double as the hooks the MCP bridge drives for interactive runs.

## Interactive runs (when you must drive it by hand, not `tests-run`)
- Turn on the editor **Console → Error Pause** so a live NRE freezes on the frame it happened.
- After any refresh + play change (`cli.mjs refresh`, `cli.mjs play-state enter|exit` — the wrapper
  picks the tool the installed plugin lists): `wait-for-ready`, then **confirm a known NEW symbol resolves**
  before trusting the session (a "method not found" via reflection IS the stale-assembly signature) — see
  `_unity-mcp-workflow.md`. Before a screenshot, confirm the **expected screen is active** (not a stale
  frame), per `unity-capture`.

## Optional companion: capture-all-screens
A "boot → seed → walk every screen → screenshot each → write a `_report.json`" **editor menu** is a useful
visual sweep, but it needs a **focused** editor (Unity throttles the play loop when unfocused, and
`ScreenCapture` needs the Game View to render) so it can't run purely over the MCP bridge. Keep
**console-gating** on the headless PlayMode tests above; use a manual capture sweep only for the visual pass.
