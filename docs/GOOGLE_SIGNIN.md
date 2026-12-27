# Google Sign-In for LifeMap (feature branch)

This is configuration for Dot. It contains no client secrets. Production `GOOGLE_SIGNIN_ENABLED` stays unset until review, backup, additive schema, and Amit’s approval. There is no email allowlist and no separate pilot flag. When Google is enabled, the same button is available on the public web app and the private debug APK. The Google Auth Platform project stays in Testing. Do not create a Play Store listing or AAB, and do not publish the Google project, until Arun completes branding later.

## Local test project

Google Auth Platform project `lifemap-authentication` is External testing only. It is not published. The web client has JavaScript origins `http://localhost:5174` and `http://127.0.0.1:5174` and no redirect URIs.

Public client IDs stay in the gitignored local env file `backend/.env.google-local`. Do not copy them into source, docs, or the APK.

Both v0.7 APKs and the local 0.8 APKs use SHA-1 `F6:42:C5:7D:DD:74:B5:36:DE:F0:1C:4C:0B:B8:EE:FB:81:A4:B5:EA`.

Amit is the only Google test user. Do not sign into his Google account or complete consent for him. He has to do that himself at `http://localhost:5174`.

Local API uses an in-memory database. It never reads `DATABASE_URL` and never talks to the production database.

```powershell
# gitignored env file already lists the public IDs above
.\backend\scripts\start-google-local.ps1
# second terminal, from the repo root, if Vite is not already on 5174:
npm run dev
```

Vite and both local APIs listen on loopback only. Open `http://localhost:5174` or `http://127.0.0.1:5174`, then Sign in or Sign up. The Google button uses the web client ID. Email codes for linking are captured at `http://127.0.0.1:10001/otp?email=...` because this local server does not send mail. The web API CORS allows only those two loopback origins. The QA API also allows the QA WebView origin `https://qa.lifemap.local`. Neither local API allows `https://lifemap.finance`. Each API start uses a fresh random JWT secret.

For the QA APK, start the same isolated API on the port the APK already calls, then reverse that port to the emulator. Do not bind the QA API to the LAN:

```powershell
.\backend\scripts\start-google-local.ps1 -Port 4410
adb reverse tcp:4410 tcp:4410
```

The debug APK calls the public production API. After this branch is reviewed, migrated and enabled, that private debug APK uses the same Google sign-in as the website. The QA APK remains a local isolated package and is not the store app. Genuine native login is for Amit to complete on his own phone.

## Environment variables

| Name | Where | Purpose |
|---|---|---|
| `GOOGLE_SIGNIN_ENABLED` | backend | `true` only after clients and schema exist |
| `GOOGLE_CLIENT_ID_WEB` | backend | Web OAuth client ID; GIS and Android ID-token audience |
| `GOOGLE_CLIENT_ID_ANDROID` | backend | Android OAuth client for `finance.lifemap.pocket.debug` (package + SHA-1 registration) |
| `GOOGLE_CLIENT_ID_ANDROID_QA` | backend | Android OAuth client for `finance.lifemap.pocket.qa` (package + SHA-1 registration) |
| `GOOGLE_SIGNIN_TEST` | tests only | Never set in production |

Client IDs are public. Do not put a Google client secret in git, the APK, frontend env, or logs. This flow verifies Google ID tokens and does not use a client secret.

Android Credential Manager requests a Google ID token with the **web/server client ID**. The backend accepts that web client ID as `aud`. When Google includes `azp`, it must be the web client or one of the Android clients in this same project. Android client IDs stay in Google Auth Platform so Google can bind the request to the installed package and signing certificate. They are not passed to Credential Manager and are not accepted as token audiences.

## Google Auth Platform

Use separate Cloud projects for development/test and production.

OAuth consent / branding:

- App name: LifeMap
- Support email: a generic BOX address, not a personal mailbox
- Authorized domains: `lifemap.finance` (and `www.lifemap.finance` if that host is served)
- Homepage: `https://lifemap.finance`
- Privacy: `https://lifemap.finance/privacy`
- Terms: `https://lifemap.finance/terms`
- Scopes: `openid`, `email`, `profile` only
- Audience: External
- Test users: named Google accounts used for QA, until brand verification is done

Web client (GIS):

- Authorized JavaScript origins:
  - `https://lifemap.finance`
  - `https://www.lifemap.finance`
  - local: `http://localhost:5174` and `http://127.0.0.1:5174`
- Redirect URIs if GIS redirect mode is used later:
  - `https://lifemap.finance`
  - `https://www.lifemap.finance`
- Current web flow uses the GIS popup/button callback, not an embedded WebView

Android clients (one per package + certificate):

- Debug package: `finance.lifemap.pocket.debug`
- QA package: `finance.lifemap.pocket.qa`
- Play package, when created: the store application id
- SHA-1 and SHA-256 of the certificate that actually signs that APK
- Google no longer supports custom URI scheme redirects for Android OAuth. This app uses Credential Manager and the Google ID library. Do not create a custom-scheme Android client.

The current preview APK is signed with the local debug keystore at `%USERPROFILE%\Downloads\LifeMap-Android-QA\local-debug.jks`, alias `androiddebugkey`.

Recorded debug certificate:

- SHA-1: `F6:42:C5:7D:DD:74:B5:36:DE:F0:1C:4C:0B:B8:EE:FB:81:A4:B5:EA`
- SHA-256: `C9:A6:DC:70:B0:B3:30:81:9C:34:87:E1:51:F9:34:AD:48:9B:40:14:31:6E:7A:1A:09:FB:E8:E7:0C:0A:9C:01`

A Play release must use Play App Signing. Record both the upload key and the Play app-signing key fingerprints.

## Android sign-in

The WebView never loads Google accounts pages. The native button asks Credential Manager for a Google ID token:

1. `GetSignInWithGoogleOption` shows the Sign in with Google account picker.
2. If no credential is available, `GetGoogleIdOption` shows the account bottom sheet, first for previously authorized accounts and then for every Google account on the device.
3. The nonce from `/api/google/nonce` is set on the request and checked on the ID token before it is returned to the page.
4. Cancel, missing Google account, missing Play services, or offline errors return to email and password.

## Migration and rollback

Use `backend/scripts/migrate-google-signin.js`. Additive schema, run before enabling the flag:

- `"user".password_login`
- `google_identity` unique on `(provider, subject)` and `(user_id, provider)`, plus `disconnected_at`
- `google_auth_nonce`
- `google_token_use`

New Google sign-up is limited to Gmail or Google Workspace addresses. Other Google emails must create the account with email OTP first, then connect Google. Audience must be exactly the web client ID. When `azp` is present it must be the web client or a registered Android client in the same project.

Email change, unlink, and soft-delete disconnect the Google subject in the same transaction as session revoke. Restore does not turn Google back on. A Google-only user can set a password through the reset link.

Rollback: set `GOOGLE_SIGNIN_ENABLED=false`. Password + OTP + staff TOTP stay available even if the Google columns have not been added yet. Do not drop the new tables until no account depends on Google-only sign-in.

## Safe deployment plan

Do not deploy until the reviewer confirms. Amit approved Privacy Notice `v1.2-2026-12-27`.

1. **Review.** Confirm this branch, the 195/195 launch suite, APK package/signer, and the privacy diff. Keep `GOOGLE_SIGNIN_ENABLED` unset.
2. **Backup.** Take a Render Postgres backup of `lifemaps-db` and keep the current backend/frontend deploy IDs for rollback.
3. **Additive migration.** From a machine with the Render External Database URL, run `node backend/scripts/migrate-google-signin.js`. That script is Google-only, transactional and idempotent. Do not use the broad schema-maintenance script for this release. Production boot does not create tables. Confirm `"user".password_login`, `google_identity`, `google_auth_nonce` and `google_token_use`. Do not set `DATABASE_INIT=true`. Do not drop or rewrite existing rows.
4. **Google Auth Platform, still Testing.** Keep the project unpublished. The web client origin `https://lifemap.finance` is already saved. Keep local origins for development. Add `https://www.lifemap.finance` only if that host is still served. Add Amit as a test user if he is not already listed. Do not add a client secret to Render, git, or the APK.
5. **Backend env, flag still off.** Set `GOOGLE_CLIENT_ID_WEB`, `GOOGLE_CLIENT_ID_ANDROID` and `GOOGLE_CLIENT_ID_ANDROID_QA` from the Testing project. Leave `GOOGLE_SIGNIN_ENABLED` unset. Never set `GOOGLE_SIGNIN_TEST` in production. Keep existing `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGIN=https://lifemap.finance,https://www.lifemap.finance`, mail and privacy env unchanged.
6. **Deploy backend, then frontend.** Push only after review. Backend build `cd backend && npm install`, start `cd backend && node start-render.js`. Frontend `VITE_API_URL=https://lifemaps-backend-yzb6.onrender.com/api`, rebuild required. Confirm `/api/google/config` still reports `enabled: false`.
7. **Privacy notice.** Amit approved `v1.2-2026-12-27`. Existing password users are not forced to re-consent until they connect Google, which requires the updated notice and explicit consent.
8. **Enable.** Set `GOOGLE_SIGNIN_ENABLED=true` and restart the backend. Confirm the web Sign in button and the private debug APK button. Only Google Testing users can complete consent while the project remains in Testing.
9. **Phone check.** Amit installs the private debug APK on his phone and completes native Google sign-in himself.

## Rollback

1. Set `GOOGLE_SIGNIN_ENABLED` unset or `false` and restart the backend. Password, email OTP and staff TOTP stay available.
2. If the frontend must also hide Google immediately, redeploy the previous frontend. The button already hides when `/api/google/config` returns `enabled: false`.
3. Leave the additive Google tables in place. Do not drop them while any account may still have `password_login = false`.
4. Restore the Render Postgres backup only if the additive migration itself failed. A flag rollback does not need a database restore.

## What still needs a person

Amit completes genuine Google consent on the website and on his phone. Publishing the Google project, Play Store packaging, and Arun branding stay later and separate. Production remains off until the deployment plan above is confirmed.
