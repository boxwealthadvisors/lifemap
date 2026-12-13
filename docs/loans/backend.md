# Signed-in Loans service

## Isolation and verification

The development fixture and test suite use synthetic records and a new in-memory PostgreSQL instance per suite. They only listen on loopback and use neither production credentials nor an external database. The [fixture](../../backend/loans/fixture.sql) supplies the subset of legacy tables needed by the tests. It is for empty test databases only.

After installing the backend lock file, run `node --test backend/loans/*.test.js backend/vault/*.test.js` in the repository root. The integration tests use Node's module hooks to substitute an in-memory database for the existing database connector. Use Node 24 for this command. The suite exercises the actual JWT and session middleware for client and advisor reads and writes, synthetic stale updates, transaction rollback, cross-owner reference checks, loan conversions, plan shares, duplicate payments, lifecycle changes, activity records, estimates, expense links, private views, simulation isolation and action status.

The tests run the migration twice, including on previously populated loan tables. They do not prove production schema parity, service configuration, cross-device durability, operational retention, pool behaviour under load or concurrent PostgreSQL connections. PGlite serializes connection leases. A separate protected staging environment with independent sessions is required to test those conditions.

## Change control and recovery

1. Keep `LOANS_V2` off during preparation. Use an isolated database with the current LifeMap schema and mockup patches. Ensure the deployment layout contains the repository-level `shared` folder. Keep outgoing notifications and external services disabled in development. This branch makes no change to public registration or sign-in.
2. Before an approved database rollout, capture an encrypted, consistent PostgreSQL backup of the entire database, including links, sequences, register tables, access records, audit data and document tables. Keep vault keys protected separately. Verify a restore into an isolated database and reconcile counts and known balances. Check storage, retention and permissions, including the effect of document references on client purges.
3. Review existing tables against the fixture. In particular, the current loan table must already support a profile, optional dates and nullable lender, rate and payment fields. The oldest initialization scripts have different constraints. Review lock windows for ALTER TABLE and index creation. The migration requires PostgreSQL 14 or newer. Only the signed-in Loans migration is in scope. Leave the separate vault schema absent. The Render server has no public database initialization endpoint or startup reset script.
4. Reconcile row counts and totals. Verify two client sessions, an assigned advisor, a different advisor, a super admin, stale updates, linked cash flows and plan saves. Enable the API with `LOANS_V2=true` only after these checks in the target test environment. The signed-in frontend also has its own build flag. The production document router always declines file requests. Only the isolated preview can inject local document storage.
5. To suspend the workspace, disable both flags and restart/rebuild. Retain the additive schema and compatible financial routes. Previously managed loans remain protected against older editors. A pre-feature code checkout cannot interpret closure, archive, converted plans or suppressed repayments and may count them again. Keep affected writes paused if a full code reversal is necessary.
6. For a full reversal, snapshot the latest state first. Restore the pre-change backup into a separate database, reconcile newer writes including planned draws and linked expenses, then verify client isolation, current liabilities, expense totals, saved scenarios and available files before an approved switch. Removal of the new fields would lose observations, lifecycle states, links, preferences and scenarios. There is intentionally no destructive down migration. Never run the historical reinitialization scripts as a rollback.

## LM-003 deployment

Create a complete logical export in the Render database recovery panel and confirm completion. Record its time and the prior deployment IDs privately. Check the schema against [release.js](../../backend/loans/release.js). A new installation starts with zero matching fields, tables, triggers and indexes and no version function. Stop on a partial match.

On the backend, set `LOANS_MIGRATE_COMMIT` to the approved main commit's full SHA and `LOANS_V2=true` for one deployment. This allows the server to apply only [migration.sql](../../backend/loans/migration.sql) before serving requests, using the existing connection. The migration takes a short advisory lock, compares record counts and monetary totals for all three existing tables inside the database and rolls back on failure. No totals are logged. A feature flag alone never authorises a migration. The server only checks readiness on subsequent starts.

After checking the backend, set `LOANS_MIGRATE_COMMIT=off` for subsequent deploys. Verify 12 columns, three new tables, two triggers, eight indexes and the version function. Confirm both workspace routes require authentication and the backend is healthy. Only then build the signed-in client with `VITE_LOANS_V2=true`. Verify the public guest form and the signed-in build. Leave the document store disabled.

## API and data ownership

### Schema readiness before enabling

Check the target catalog and constraints in an isolated snapshot. Keep both workspace flags off on incompatible databases. Keep private uploads off without separately approved storage, keys, HTTPS and retention controls. No connection to a live database was used to validate this branch.

| Source or dependency | What to verify |
| --- | --- |
| `backend/scripts/init-render-db.js` plus existing schema patches | This combination is the development reference. The initialization script itself is destructive and must never be used to upgrade a database. Current loans require user and profile IDs. Principal, rate, EMI, lender, start and end dates must allow null for partial records. Verify a working ID sequence and 255-character name, lender and type fields. Verify four decimal digits of rate precision. |
| `backend/scripts/init-db.sql` | An older, stricter definition requires lender, type, term dates, principal, rate and EMI. Several profile ID and supporting columns are absent and old expense frequencies may be constrained. The workspace migration does not relax those constraints. A separate reviewed compatibility migration and retest are required before activation. Never invent dates or fill missing money with zero to bypass them. |
| Existing mockup and security migrations | Check `planned_loan`, loan names, frequency, principal, planned year, notes, creation and update timestamps, active user and advisor assignments, session tables, and `activity_log` with its JSON metadata. Confirm the user/profile foreign keys and ownership of historical rows. |
| Expenses and context | Check `financial_expense.profile_id`, `loan_id`, `insurance_id`, expiry, age limits, description, amount and all supported recurring frequencies. Check the profile, goal, asset, insurance and income columns listed in the fixture. Reconcile manually entered and duplicate linked expenses before adoption. |

If the checks fail, stop activation. Confirm that the original application can read the isolated copy before planning any separate schema repair. No production changes are implied by these checks.

### Service routes

The [router](../../backend/loans/router.js) mounts under `/api/loan-workspace` for clients and `/api/admin/loan-workspace` for staff. The client comes from the authenticated JWT and server session. Staff supply a positive integer `userId` query parameter. The service checks the live client and assignment before access and again inside transactions. Only the existing super admin role can cross assignments. Profile IDs are resolved on the server. Money and context queries use the authenticated client ID. Responses are private and marked no-store.

| Method and relative path | Behaviour |
| --- | --- |
| GET / | Portfolio, scoped planning context, actor-specific preferences, actions and scenarios |
| GET /loans/{id} | One loan, related records, latest 100 activity entries and latest 100 balance observations |
| POST /loans | Validate and persist a loan, related records and applicable expense link |
| PUT /loans/{id} | Save changes with the current version. Omitted fields survive. Explicit null or empty lists clear optional values |
| GET /loans/{id}/projection | Loan-specific schedule from the shared calculation engine |
| GET /analytics and GET /opportunities | Scoped calculations. Set includePlanned=true for projected plan flows where supported |
| POST /simulate | Validate the assumptions object and simulate using only authorized server records |
| PUT /preferences | Save an actor's views for this client. Include the returned version on later writes |
| POST /actions or /scenarios | Create an action or save validated scenario assumptions |
| PUT /actions/{id} or /scenarios/{id} | Replace an existing item with a matching version |
| DELETE /actions/{id} or /scenarios/{id} | Soft delete with a version query parameter. Unlink active actions first |
| /loans/{id}/documents | Delegated to the [vault router](../../backend/vault/router.js) after the same client checks |

A missing or invalid session is rejected before the register. Input failures return 400, unauthorized scopes 403, unavailable records 404 and stale edits 409. Response errors omit SQL and database parameters. The client row serializes writes for one portfolio. The loan row is locked and its version checked before editing. The version trigger also catches edits made through older code. Register updates, link changes, event records, EMI reconciliation and the existing activity log share one transaction.

The legacy financial endpoints now also require the requested client to match the resolved advisor context. Previously unscoped schema diagnostics no longer return sample assets or goals. The startup and advisor middleware no longer log local environment file contents or request bodies. These changes do not constitute a full platform security review.

## Storage and compatibility

* Existing `financial_loan` and `planned_loan` rows retain their original identifiers, links, amounts, rates and dates during migration. The workspace exposes `c-N` for current-origin records and `p-N` for planned-origin records. A confirmed draw inserts one current loan and leaves the old planning record marked converted. A unique origin prevents repeated draws. The public workspace key stays unchanged so linked records, files and history remain accessible. No scheduled task automatically draws a plan.
* `rai_status`, `rai_archived`, `rai_version` and validated optional fields in `rai_fields` extend each register. The editable schema lives in [shared/loanFields.js](../../shared/loanFields.js). Core name, lender, principal, rate, instalment, frequency and notes continue to use legacy columns. Closing requires an actual date. Archiving and restoring preserve the lifecycle and terms. Reopening a paid loan requires checking its last recorded balance. No hard-delete button is required for normal use.
* `loan_entry` holds participants, charges, disbursements, payment history, rate revisions, extra payments, irregular schedules, collateral, comments, reminders and balance observations. Generated parent identifiers enforce an owner-matched foreign key to the appropriate register. The service replaces only changed collections. It rejects duplicate payment records and repeated nonblank payment references within a loan. An observation records the submitted balance and source with a server timestamp whenever a balance, date or verification changes. Past repayments do not reduce this same statement balance again. The service does not infer historical lender observations.
* `loan_improvement` stores versioned action data and scenario assumptions with user-scoped UUIDs. Each scenario also records the calculation date, income and expense totals, asset and retirement inputs, and loan source IDs, versions, balances, rates, frequencies and instalments. A fingerprint of register versions and planning context flags changed inputs. It can become stale on a date change or an unrelated register edit. Recalculate before relying on any comparison. The service stores no cached offers or independent copies of financial plans. `loan_preference` keys views by client, actor role and actor ID. The activity log records operations and changed field names without financial values.
* Legacy imports and the original editor used different rate conventions. A positive legacy value below 1 is exposed as an unconfirmed raw rate until the user enters percentage points. Zero stays zero. Rates entered here use points, so 8.5 means 8.5% and an explicitly entered 0.25 means 0.25%. Legacy rows holding only a planned year retain it without inventing a day. Amounts use rupees with up to two fractional digits. Existing double-precision columns are unchanged. Calculations round cash postings to paise. Dates use ISO civil days with the current day taken in India.

## Integration boundaries

The service validates asset, income, goal, expense and policy ownership inside each write, including nested collateral. It caps combined active goal funding at the known cost. Deleting a linked record in a separate module may require removing the stale link on the next edit. Income sums the profile salary, active work streams and household entries. Current assets use the higher of each profile subtotal and its itemized financial or personal holdings. Liquidity counts non-personal cash holdings. Living expenses annualize current non-loan rows and include insurance expenses. Unknown income, liquidity or costs can leave estimates unavailable.

A current, participating loan with a recurring entered instalment maintains one active repayment expense at the recorded frequency and repayment share. Closing or archiving hides the linked repayment without deleting it. Explicitly linking a manual expense suppresses the generated entry and preserves the manual amount. Unlinking returns it to ordinary expenses. Users must review unmatched manual entries. The system does not infer matches by description. Historical payments remain separate. Loans with no entered instalment or with revolving, one-time or custom repayment terms do not generate a recurring fixed expense.

The signed-in calculator and advisor view consume `plan_principal` and `plan_emi` for workspace-managed records. They honour allocations, contribution shares, company opt-in and plan inclusion. Existing contractual amounts and legacy rows remain unchanged. Saving the calculator writes only its profile summary. The wider calculator still approximates loan duration from principal and monthly repayment. It cannot represent every irregular payment, future draw or charge. Use the dedicated Loans projections for dated schedules and planning alternatives. No automatic tax, bank payment, lending or notification service is introduced.

The initial request loads the portfolio and collections needed for calculations, with private comments, reminders, account suffixes, free-form notes, history and attachment content deferred. Current scope is a personal portfolio. Large portfolios still need load testing, pagination of calculation inputs and a retention review. The editor sends a random creation key. Repeating that submission returns the saved record. A different payload sent under the same key is rejected. After leaving the editor, check the register before re-entering a loan. Concurrent writes from different devices are checked against the record version.
