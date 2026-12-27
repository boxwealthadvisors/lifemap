# LifeMap Android preview (v0.7)

A small native shell (`MainActivity.java`, `SessionVault.java`) that serves the bundled LifeMap web app. `build-web.mjs` adds the phone layout (`Pocket.jsx`, `PocketChart.jsx`, `pocket.css`) and native hooks at build time. Each replacement must match the web source exactly once, so the build fails if the web app changes underneath it.

## Build

From the repository root, PowerShell 7.3+, npm dependencies installed:

    .\mobile-android\build.ps1        # LifeMap-0.7-debug.apk, uses the public HTTPS API
    .\mobile-android\build.ps1 -Qa    # LifeMap-0.7-emulator-qa.apk, local synthetic backend only

Outputs go to Downloads/LifeMap-Android-QA. Needs Android Studio's JBR and D8, SDK platform 35 and build-tools 35.0.0 in that folder's `sdk`, and cached apksig 7.4.2. The debug key there is for testing only. A store release needs its own signing key and standard Gradle tooling.

The QA build is a separate package (`finance.lifemap.pocket.qa`, "LifeMap QA") that allows web debugging, screenshots and cleartext to 127.0.0.1. Never share it as the app.

## Session storage

Sign-in tokens are encrypted with an Android Keystore key and never written to web storage. v0.2 tokens are moved once and erased. The app needs System WebView 100+ and shows an update screen otherwise.

## Test

    sh mobile-android/qa/start-backend.sh <folder with backend node_modules>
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
