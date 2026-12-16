# LifeMap.finance commercial launch security review

**16 December 2026 · Pre-deployment assessment · Hold commercial launch pending verification**

The local candidate is on `codex/launch-security`, based on GitHub main `a1e30b6`. Both Render web services reported that revision live on 16 December. The review made no production changes, sent no emails and accessed no customer records. It checked configuration names, database metadata, transport and local behavior with synthetic data. These checks provide no formal certification, full penetration test or breach assessment.

## Decisions before launch

| Priority | Owner | What needs to be true before releasing |
| --- | --- | --- |
| Blocker | Infrastructure | The [database](https://dashboard.render.com/d/dpg-da2l4tm417fc73f3tbmg-a) currently permits connection attempts from all IPv4 addresses. Confirm the API uses the private Render URL, inventory authorized external consumers and test a private connection before closing external access. An empty database allowlist blocks external traffic. If an external dependency is essential, restrict it to documented egress addresses, verify certificates and set an expiry for the exception. Confirm a fresh API connection after the change. |
| Blocker | Engineering | Validate browser privacy on a shared computer. Browser storage still contains bearer tokens and may retain financial drafts. Test two synthetic clients, staff switching clients, sign-out, the Back button, a restored tab and a second tab. Prevent previously saved plans from appearing to another person. Plan an authenticated, user-scoped draft migration and session redesign with a recovery path for unsaved work. Existing local data has been left intact. |
| Blocker | Engineering | Stage the exact candidate in an isolated environment. Complete the account, session, plan and recovery checks below. The candidate has not been deployed. Separate the two releases to keep emailed links working. |
| Blocker | Operations | Verify privileged access for GitHub, Render, domain, email and LifeMap staff. Enforce strong MFA with recovery access. Check that log access is restricted, monitoring reaches a named responder, and backup restoration has been rehearsed in isolation. Review historical diagnostics for possible exposure and preserve evidence. Rotate affected secrets using a tested migration if needed. |
| Before go-live | Product and security | Obtain an independent review against [OWASP ASVS](https://owasp.org/www-project-application-security-verification-standard/) with financial data, advisor permissions, session handling and recovery in scope. Resolve material findings before public use. Review privacy disclosures and service-provider access with the responsible owner. |

The broad network rule does not imply anonymous access or an intrusion. The live database and services were all in Oregon. [Render describes private connections, TLS and IP restrictions](https://render.com/docs/postgresql-creating-connecting). The database reported TLS enabled, one other visible network connection using TLS and zero visible plaintext network connections at that instant. That snapshot cannot establish which URL the API uses. All 35 columns referenced by the new startup check were present across nine security tables. No credential values were retrieved from Render.

## Post-quantum coverage

| Connection | Evidence and remaining work |
| --- | --- |
| Browser to website | `lifemap.finance` accepted a fresh, certificate-verified TLS 1.3 connection offering only `X25519MLKEM768`. Negotiated cipher was `TLS_AES_256_GCM_SHA384`. |
| Browser to API | The Render backend at `lifemaps-backend-yzb6.onrender.com` passed the same check. Verify that the built frontend uses this host, and check any alternate production hostname separately. |
| Render to application | [Render terminates public TLS at its load balancer](https://render.com/docs/web-services). The public handshake does not attest to internal hops. Confirm provider controls and encryption boundaries before making claims about the full path. |
| API to PostgreSQL | The candidate requires TLS for database URLs, checks certificates on external DNS hosts and confines the self-signed exception to Render's private database host format on Render. Private Render database TLS does not authenticate the server certificate. Hybrid key exchange on this hop is unverified. |
| Data, backups and other vendors | Confirm storage and backup protection, key ownership, restore permissions, email delivery and any other processor separately. No post-quantum claim has been established for these components or certificate signatures. |

[NIST FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) standardizes ML-KEM. The [hybrid TLS group](https://developers.cloudflare.com/ssl/origin-configuration/automatic-key-exchange/) combines classical X25519 and ML-KEM-768. Success establishes capability for compatible clients. It does not establish usage by every visitor. AES-256 alone does not prove a hybrid key exchange. Keep existing compatible HTTPS support and use the provider's managed TLS implementation.

## What the candidate changes

- Account and session controls separate the short sign-in challenge from the signed-in session. Codes are bound to their intended use and account where applicable. Database transactions handle single-use proofs, resets, session revocation and account changes. Staff may use their enrolled authenticator or an email code. New passwords are limited to 72 UTF-8 bytes for bcrypt.
- The server expires sessions after 60 minutes without an authenticated request. A long edit can outlast this window even when the browser detects activity. The UI warns of failed saves. Reauthentication and draft recovery still need a shared-device rehearsal.
- Financial writes check client ownership, advisor assignment, profile references and related expenses. Expense suggestions use local rules and fixed categories by default. Unknown items fall back to Other and can be edited. Keep `ENABLE_EXTERNAL_CLASSIFICATION` unset or false unless a privacy review approves sending descriptions to a separate processor. The optional Python classifier no longer needs database access.
- The browser limits scripts and embedding, verifies calculator message sources and escapes financial labels. Reset and invite tokens move to URL fragments and are cleared from the address bar. The frontend accepts older query links during rollout.
- The API uses an exact HTTPS origin list in production, private no-store responses, bounded requests and low-detail health and error responses. Rate limits count successes and are per process. Confirm the nearest proxy supplies the correct client address, and review shared limits before adding instances. Private document storage stays disabled.
- The API no longer prints SQL, parameters or raw database errors. Mail and archive errors omit content. New CSV exports protect formula-like text. Historical logs and previously generated CSV archives are unchanged. Review access and retention using [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

## Safe release sequence

1. **Prepare recovery.** Record both current deployment revisions, confirm a fresh protected backup and a tested restore point, and confirm the rollback owner. Preserve the loan feature flags and leave `LOANS_MIGRATE_COMMIT=off`. There is no new database migration for this candidate. Use the least-privileged application role that passes staging. Keep DDL privileges with migrations. Production boot now checks schema prerequisites instead of applying legacy schema patches.
2. **Check configuration privately.** Verify `NODE_ENV=production`, the internal `DATABASE_URL`, sufficient random signing key material (at least 32 bytes), valid email delivery, the exact public HTTPS `APP_BASE_URL` and the smallest valid `CORS_ORIGIN` allowlist. Confirm TLS and origin checks on a disposable staging deployment. No staging environment should share live data, keys or email recipients.
3. **Protect authenticators.** The service variable list has no dedicated `TOTP_ENC_KEY`. Check for any inherited configuration privately. Existing staff authenticator records may derive encryption from `JWT_SECRET`. Never replace either key blindly. Back up the old key securely, rehearse re-encryption and verify enrollment and recovery before rotating. A fresh environment should use distinct high-entropy keys.
4. **Control deployment.** Both services reported automatic deploys from main. Use an approved, ordered rollout. Do not synchronize the new-environment `render.yaml` over existing resources. The template uses an internal-only database, requires separate schema provisioning, and leaves external classification off. Its defaults do not change the current services.
5. **Frontend first.** Use an identical HTTPS `VITE_API_URL` at build and runtime. Verify the custom domain, the six calculator pages, old and new invitation and reset links, and signed-in plan navigation. Use synthetic accounts and a controlled test mailbox. Wait for a verified deployment before changing the API.
6. **Backend second.** Give users time to save before release. Old sessions and pending codes will require a fresh sign-in. Test signup, sign-in, staff verification, expiry, password reset, revocation, advisor assignment, plan saves and export permissions. Confirm client separation and check that no sensitive values appear in logs. Complete the network restriction and reconnect checks before go-live.
7. **Observe and recover.** Watch failed logins, lockouts, mail errors, authorization failures, 429s, 5xx responses, failed saves and archive failures. If the API fails, restore the prior API revision while retaining the compatible frontend. Preserve data and security settings, stop new sign-ins if needed, revoke outstanding sessions during a controlled rollback and issue new codes. Older backend code may accept unexpired legacy tokens again. Avoid rolling the frontend back while fragment links are outstanding. Never reset the database. Record the outcome and actual deployed revisions.

## Rollout controls

On Render, `LIFEMAP_PRIVATE_DB_HOST` can bind the API to the short internal name of its existing Oregon database. Only enable it after confirming the workspace, region and instance. The application rejects mismatched database names in the host, nonstandard ports and unexpected URL options. It keeps the original credentials and database name. Internal TLS requires encryption and uses Render's private network for endpoint trust because the certificate is self-signed. Check for TLS on a fresh `lifemap-api-private` connection in the database before changing any firewall rules. The binding does not change those rules.

Startup reads schema definitions. The readiness endpoint checks connectivity with `SELECT 1` and caches success for five seconds. Daily cleanup and archiving run at 08:20 UTC independently of restarts. Check archive delivery after the first daily run. Frontend builds keep the 18 distinct hash-verified public modules from the two earlier builds for open tabs until 23 December 2026 at 05:30 UTC. Remove the temporary build step, fallback and compressed archive after that window. Older tabs need a fresh page load to receive the new browser controls.

## Shared-browser follow-up

A synthetic shared-device rehearsal showed that an already-open tab could display a signed-out plan and an empty profile could inherit the previous profile's assumptions. The follow-up locks the view when a tab's credentials no longer match, isolates pending requests and requires server confirmation of the same client before reopening it. Staff reopen a fresh authorized view. Failed plan reads pause editing until retry. The active application reads current profile values and leaves earlier unowned browser caches untouched. Financial plans continue to save to the API. Sign out on shared devices and use separate browser profiles.

The view lock protects ordinary use. Anyone with local access to the browser profile may still be able to inspect stored credentials, earlier caches and in-memory edits. Review the older caches with a recovery process before any removal. Rehearse staff switching, recovery of unsaved edits and permission changes before launch. Keep legacy components that still read shared browser storage outside the route tree.

## Verification record

| Check | Result on the candidate |
| --- | --- |
| Node tests, including in-memory PostgreSQL | 73 passed, zero failures or skips |
| Shared-browser regression | Three synthetic clients with two tabs. Passed with empty storage and pre-existing drafts, including a failed read and retry, blank profile, account switching and same-client recovery. |
| Python classifier with mocked provider | 3 passed |
| Frontend build and offline Chromium | Passed reset and invitation links, guest estimate, signed-in Register, Analytics, Improvement, navigation and mobile widths. Vite reports a large main bundle. |
| npm advisories, both full locked dependency trees | Initially 28 frontend and 14 backend findings, including development dependencies. After updating, both reported zero on 16 December. This result is limited to advisories known to npm. |
| Render template | Parsed locally and verified the internal-only database default. No Render changes applied. |
| Hybrid TLS | Two verified TLS 1.3 handshakes on the current public endpoints. No HTTP payloads or customer data sent. |

Run the following from a fresh isolated checkout with a current Node 24 runtime. Use an isolated Python environment with dependencies from `requirements.txt` for the optional classifier tests. The dependency and edge checks use the network. The application test suite uses local fixtures.

```sh
npm ci --ignore-scripts
npm --prefix backend ci --ignore-scripts
npm run test:launch
python -B -m unittest discover -s tests -p test_classifier.py
npm run check:dependencies
npm run check:edge
```

For the Chromium regression, build with `VITE_LOANS_V2=true` and `VITE_API_URL=http://127.0.0.1:4318/api`. Run `npm run build`, `node tests/loanShell.cjs` and `node tests/sharedBrowser.mjs` with Playwright and Chrome available. This build is for local tests only. Rebuild with the approved deployment configuration for staging or production. The live configuration values, provider account controls, historical logs and recovery drill remain to be verified.
