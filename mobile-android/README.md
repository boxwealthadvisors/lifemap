# LifeMap Android preview (v0.9)

A small native shell (in `app/src/main/java/finance/lifemap/pocket/`) that serves the bundled LifeMap web app. `build-web.mjs` adds the phone layout (`Pocket.jsx`, `PocketChart.jsx`, `pocket.css`) and native hooks at build time. Each replacement must match the web source exactly once, so the build fails if the web app changes underneath it.

## Build

From the repository root, PowerShell 7.3+, Python 3 and npm dependencies installed:

    .\mobile-android\build.ps1        # LifeMap-0.9-debug.apk, uses the public HTTPS API
    .\mobile-android\build.ps1 -Qa    # LifeMap-0.9-emulator-qa.apk, local synthetic backend only

The Android project is Gradle (`mobile-android/settings.gradle`) so it can use the official Credential Manager and Google ID libraries. Outputs go to Downloads/LifeMap-Android-QA. Needs Android Studio's JBR, SDK platform 35 and build-tools 35.0.0 in that folder's `sdk`, and Gradle 8.10. The existing registered debug key there is for testing only; builds refuse to silently generate a replacement, because that would break Google OAuth. A store release needs its own signing key.

The QA build is a separate package (`finance.lifemap.pocket.qa`, "LifeMap QA") that allows web debugging, screenshots and cleartext to 127.0.0.1. Its WebView origin is `https://qa.lifemap.local`, not the live site. Never share it as the app.

## Session storage

Sign-in tokens are encrypted with an Android Keystore key and never written to web storage. v0.2 tokens are moved once and erased. The app needs System WebView 100+ and shows an update screen otherwise.

Google sign-in never runs inside the WebView. The native button uses Android Credential Manager and `com.google.android.libraries.identity.googleid`. The ID token audience is the web/server client ID. Android OAuth clients are registered in Google Auth Platform by package name and signing-certificate SHA-1. Custom URI scheme redirects are not used. Cancel, missing account, or Play services errors fall back to email and password. Preview APKs keep the v0.7 debug signer so upgrades keep the same package and certificate. A Play release still needs its own signing key, Play App Signing SHA-1/SHA-256, and matching Android OAuth clients.

## Release gate

Run from a clean committed checkout before delivering any private preview APK:

    .\mobile-android\release-gate.ps1 -Python python

This builds the web distribution and installable preview APK from exactly one Git revision,
clean-compiles and verifies the DEX launcher, session vault, Google authentication and registered signer,
starts a fresh loopback-only in-memory backend, and compares the built web bundle with the
actual APK's bundled assets through the browser. Both use authenticated synthetic client and
staff accounts. No requests are sent to production. It checks every planner section/tab in
both modes, visible actions, fields, KPI values, charts, insurance shortcuts/badges, account
dialog reopen, staff navigation/actions and screen layouts. Failure exits nonzero; successful
runs write an APK and web SHA-256 manifest, revision, and test log in Downloads/LifeMap-Android-QA.
Use a separate emulator QA build to check Android keystore, system behavior and physical touch;
real Google account authorization and physical-device testing are not simulated by this gate.

## Test

    sh mobile-android/qa/start-backend.sh <folder with backend node_modules>
    python -X utf8 mobile-android/qa/parity.py dist <apk>  # exact web vs APK; use current builds
    python -X utf8 mobile-android/qa/browser.py <apk> layout
    python -X utf8 mobile-android/qa/browser.py <apk> flows
    python -X utf8 mobile-android/qa/advisor.py <apk> 390x844,841x701   # advisor and client settle an asset total
    python -X utf8 mobile-android/qa/blockers.py <apk>                      # the two release blockers found in v0.4
    python -X utf8 mobile-android/qa/conflicts.py <apk> 390x844,841x701     # two people editing one plan
    python -X utf8 mobile-android/qa/loans.py <apk> 390x844,841x701         # loan figures agree on every screen
    sh mobile-android/qa/prepare.sh emulator-5588
    python -X utf8 mobile-android/qa/device.py emulator-5588 phone signin,totals,together,cutoff,disk,state,back,keyboard,offline,death,crash,migrate,export,reader,sweep,fonts,land

Server tests run in memory. To also run them on a real PostgreSQL (needed for `overlappingSaves.test.js`), start a separate throwaway server on this computer, never port 5432, and set `LIFEMAP_TEST_PG=postgres://user@127.0.0.1:<port>/postgres`. Each test file creates its own database there.

The backend runs the real API routes on an in-memory database with invented users and a captured email code. Run one sign-in at a time: the API limits codes per account. Use the label `fold` on a foldable. `qa.py` is the old v0.2 fixture test and writes over v0.2 screenshots.
