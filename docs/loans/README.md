# LifeMap · Signed-in Loans

**Development review · 13 December 2026 · Code through `05f0b14`**

[Local preview](http://127.0.0.1:4318/) · [Field dictionary](fields.csv) · [Calculation and rule specifications](finance.md) · [API, migration and recovery](backend.md)

## Decision

Ready for product review with synthetic data. Production remains on its existing release. No code was published. No production schema or document store was accessed. The module invokes no payment, communication or AI service. The preview uses a private, temporary local database. **Use invented data and sample scans only.** A server restart clears that preview's records and encryption key.

To review the changes, select **Flat, Sector 62**, open **Repayments** and inspect the projected schedule. In **Analytics**, switch from Current to Combined and examine the future education borrowing. In **Improvement → Scenario Lab**, try a one-time ₹1,00,000 prepayment on the flat, keeping the existing instalment. The comparison should leave the register unchanged. Try a higher fee or a smaller reserve to see which assumptions change the result.

## Branch and rollback register

The React client and Express API share [boxwealthadvisors/lifemap](https://github.com/boxwealthadvisors/lifemap). The working branch is local to the linked Git worktree. It starts from the GitHub and local `main` baseline `aec65451469de48679cd6bcfcdcf2c1ad2abc03c`. GitHub still reported only `main` at the last check. There was no earlier authenticated redesign branch to import. The first, superseded brief did not produce a development branch.

| Reference | Branch | Revision | Scope and recovery |
| --- | --- | --- | --- |
| LM-000 | main | 87019cf | Before the public loan changes. Historical reference only |
| LM-001 | main and local feature/home-loan-breakdown | 26ebf95 | Guest total and optional details. Already an ancestor of main |
| LM-002 | main | aec6545 | Guest number formatting and wording. Stable source baseline |
| Separate draft | feature/signed-in-asset-register | 2338ed7 | Separate checkout. Untracked documents and the asset work were left untouched |
| Loans review | feature/loans-register-analytics-improvement | 05f0b14 | Authenticated module only. No release number assigned. Leave main unchanged to discard this review |

Both flags are opt-in. The prior branch log in the asset checkout was left in place. See the final branch head in the review package. Git revisions identify source states. Reversing a database change requires separate recovery steps.

## What changed

| Workflow | Earlier behaviour | New behaviour |
| --- | --- | --- |
| Home and guest | Guest loan estimate and optional breakdown | Same guest implementation. No guest HTML, page copy, signup, login or public navigation changes |
| Signed-in loans | HTML register, aggregate charts and a separate planned list | Register, Analytics and Improvement share records, context, projections and access checks |
| Finding a loan | One fixed layout | Search, filter, order, group, reset, CSV, nine predefined views and custom columns, personal defaults |
| Editing | Most interactions use register rows | Inline edits, wide detail panel, full-page option, keyboard activation and a mobile list opening full-screen records |
| Loan life cycle | Current and planned records | Confirmation before drawing a plan, deferral through its expected date, cancellation, closure, reopening, archive and recovery |
| Evidence | Limited loan metadata | Dated observations, payment history, comments, reminders, private scan folders and actor history |
| Forecasts | Standard fixed periodic model | Date-wise principal, charges, interest, draws, extra payments and transparent unsupported states |
| Decisions | Primarily descriptive charts | Explainable opportunities, comparisons of alternatives, saved assumptions, stale inputs, actions and status tracking |

**Register.** The core columns show name and type, lender, borrower, principal, annual rate, instalment, frequency and projected closure. The summary separates planned borrowing. The totals row avoids adding incompatible instalment frequencies. The editor accepts a name-only draft, flags incomplete projections and accepts older classifications. Optional fields remain present when a conditional section is hidden. Amount fields use Indian grouping. Unknown and zero remain distinct. The account inputs store only the last four digits.

**Individual records.** Overview contains basic terms, ownership, status, dates, credit facilities and current obligations. Loan Terms contains drawdowns, revised rates, charges and security. Repayments separates recorded payments from projected cash flows and exports a detailed schedule. Planning & Analytics connects existing assets, income streams, goals, expenses and insurance to the record. Documents presents protected folders and image actions. Activity shows comments, in-app reminders, dated balance observations and audit entries. No automated notification is sent. An edited balance loses its previous verification in the UI until confirmed again.

**Analytics.** Filters and current, planned and combined modes cover the balance journey, mix of debt, repayment components, cost, income commitments, retirement exposure and gaps. Weekly through annual payment intervals, one-time and explicitly dated schedules have distinct handling. An incomplete loan can prevent a full projection. An explicitly labelled subset can be reviewed separately. Minimum dues never stand in for fixed card repayments. Interest continues at the recorded rate except where revisions are supplied.

**Improvement.** The rules identify recorded risks, relative costs, missing data, loan maturity beyond retirement, planned debt, floating rates, affordability constraints and collateral review. Each observation explains its priority and what could change the comparison. The lab handles prepayment, recurring extras, changes in instalment, tenure and rates, refinancing, consolidation, repayment priority, borrowing, target dates and custom schedules. Alternatives are independent. Saved comparisons preserve assumptions and selected source figures, detect changed source versions and recalculate against current records. Actions can be saved, deferred, dismissed and completed without changing a loan. No scenario can execute a payment or automatically alter the base plan. See [methods and limits](finance.md).

## Financial checks

I captured the original function from the stable HTML before implementation. The branch tests run both the original function and the new engine. The baseline used unrounded intermediate interest. The new calculator rounds each posted amount to paise. These synthetic cases use a calculation date of 13 December 2026.

| Principal, rate and payment | Original result | New result |
| --- | --- | --- |
| ₹42,00,000 at 8.5%, ₹38,000 monthly | 217 months, ₹40,22,924.62 interest | 217 months, ₹40,22,924.55 |
| ₹1,00,000 at 0%, ₹9,000 monthly | 12 months, zero interest | 12 months, ₹1,000 final payment |
| ₹3,00,000 at 10%, ₹25,000 quarterly | 45 months, ₹61,191.28 interest | 45 months, ₹61,191.29 |
| ₹1,00,000 at 12%, ₹500 monthly | Flagged never repaid, accumulated a 40-year interest value | Insufficient payment, no closure date or lifetime total |

The module separates recorded principal and interest payments, consistent with the [CFPB amortisation explanation](https://www.consumerfinance.gov/ask-cfpb/what-is-amortization-and-how-could-it-affect-my-auto-loan-en-771/). It keeps the lender’s APR separate from nominal rates, following the [distinction between rate and APR](https://www.consumerfinance.gov/ask-cfpb/what-is-the-difference-between-a-loan-interest-rate-and-the-apr-en-733/). These references explain general concepts only. No tax or Indian lender eligibility rules were introduced.

The signed-in calculator receives allocated principal and monthly-equivalent payments for managed loans. It previously interpreted every instalment as monthly. The signed-in calculator still approximates duration. Planned draw dates, exact daily cash flows, goal feasibility and all retirement assumptions do not propagate into the wider lifetime engine. The dedicated Analytics timeline is more detailed. Recorded payments never silently reduce an already confirmed statement balance twice. The user updates the current statement balance separately. Expense creation reuses a linked row or an explicitly selected manual expense. It cannot infer whether an unrelated manually entered expense is an EMI by reading its name.

## Data, authorisation and storage

- The [additive migration](../../backend/loans/migration.sql) preserves original IDs, columns and amounts in `financial_loan` and `planned_loan`. Additional scalar details use typed, validated JSON. Loan entries store dated and repeating data with owner-checked parent relationships. Preferences, planned conversions, actions, scenarios, versions and audit records are separate. The conversion retains the original plan and a stable reference. The old form can contain percentage points and fractional rates. Positive legacy values below one remain unconfirmed until explicitly resolved.
- Authenticated client and assigned-advisor middleware protects the workspace. Scope is rechecked in transactions, linked owner IDs are checked server-side, and user-specific settings include the actor. Saved views, exported rows, comparisons and attachments use the same scoped records. Stored content and private document metadata are excluded from aggregate queries. The old schema diagnostic no longer exposes customer sample rows. Existing session and registration flows are unchanged.
- The [vault migration](../../backend/vault/migration.sql) separates metadata, file content and events. Authenticated requests recheck both client and loan ownership. Each scan is decoded, stripped of source metadata, re-encoded and encrypted with AES-256-GCM using a random nonce and owner, loan, file and type binding. No public bucket, direct public URL or browser document store is used. File names travel in request headers. The configurable proxy must redact file headers and the encrypted database volume must protect metadata. Suppress body logging.
- JPEG and PNG are limited to 5 MB and 20 megapixels. Multiple uploads report progress by file. Nested folders, movement, categorisation, date, financial year, search, sorting, verification, preview, download, recoverable removal and a basic checklist are available. The [OWASP upload guidance](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html) informed the restricted formats, content checks and limits. Format validation does not establish malware clearance. PDF, Word and Excel are disabled. Full binary version history, cross-module sharing, external scanner integration, key rotation and automatic permanent purge are outstanding. File revision counters reflect metadata changes. Re-encoded scans are not byte-identical originals.
- The synthetic preview injects a temporary key and loopback-only mode. Outside it, the router requires a separate 32-byte key encoded as 64 hex characters in `LOAN_VAULT_KEY` and a secure Express request. Configure and test the real TLS termination and trusted proxy boundary in staging. Never trust an arbitrary forwarded header. Leave attachments disabled pending security review.

## Verification and limits

| Area | Evidence | Remaining work |
| --- | --- | --- |
| Backend and calculations | 33 Node tests passed, including 17 engine cases, 4 legacy comparisons and 12 database, access and vault tests | Reconcile representative lender statements, test concurrent connections and deployment-specific schema |
| Register and documents | Real browser against local Express and PGlite. Create, edit, conditional retention, grouping, views across reload, CSV, close, archive, recover, upload multiple files, preview, download and restore passed | Physical device camera, OS file selectors and other browsers remain unverified |
| Responsive layout | 360, 390, 768, 1024, 1280, 1440 and 1920 pixel width checks across all three areas, the record and six sections | Real touch devices, assistive technologies and accessibility audit |
| Signed-in integration | Synthetic JWT/session and advisor middleware tests. Built app navigation with intercepted synthetic responses, guest loan formatting, FP save and cross-page smoke checks passed | Combined real OTP, device and advisor session testing requires private staging |
| Analytics and improvement | Projection consistency, missing data, fees, action persistence, stale scenarios and unchanged base loans tested. Synthetic UI comparisons and action edits were also exercised | Complex refinancing offers, lender-specific schedules, full income transitions and liquidity forecasts require more validation |
| Build and lint | Vite preview and both application builds passed. With the flag disabled, the build excludes the new Loans chunks. Focused lint passed. No dedicated project type-check command | Existing large main bundle warning. Repository-wide lint reports 226 errors and 50 warnings. Changed legacy files introduce no new lint findings |

The initial portfolio fetch includes financial events required by the local engine. Notes, reminders, history, account suffixes and files are loaded on demand. Charts, records and the Improvement view are lazy-loaded. Queries use indexed owner and link keys. This approach suits household portfolios. Very large registers, simultaneous editors, pagination and peak file loads need staging capacity tests.

The [Excel-compatible inventory](fields.csv) covers 505 entries across 18 columns. Each row describes source, validation, storage, visibility and dependency. The field inventory labels **434 implemented, 65 partial and 6 deferred**. The test results above cover representative workflows and do not certify each row. Deferred rows cover full lifetime net-worth impact, goal affordability, action attachments, and three document formats. Other limitations include unsupported reverse mortgages, repayment strategies requiring aligned monthly instalments, actual daily accrual variations, no automatic loan data extraction and no bank or lender integrations. Additional funding assumptions, other currencies and unverified future events are not silently substituted. The module has a local light palette even under dark application chrome.

## Preview, deployment gates and recovery

The preview serves only the three signed-in sub-modules behind an isolated synthetic session. All local browser sessions on this computer share one fictional household. Reloading a browser preserves changes while that preview process runs. The actual PostgreSQL writes have been tested against isolated PGlite. Durable cross-device service operation needs an independently provisioned environment. No new service or infrastructure cost was incurred. Private staging, managed keys, encrypted backup capacity, monitoring, security review and future scanning or object storage may involve additional costs. No vendor quote was obtained.

From the feature checkout with Node 24, the preview can be reproduced with the following commands. The preview never imports the deployed server, production database connector, OTP sender or email configuration.

```powershell
npm.cmd ci --legacy-peer-deps
npm.cmd ci --prefix backend
node backend/preview/build.js
node backend/preview/server.js 4318
```

The browser tests require Playwright, playwright-core and a local Chrome installation. Set CHROME_BIN to the Chrome executable for the Shell check if necessary. Run the following in an isolated development shell.

```powershell
node --test backend/loans/*.test.js backend/vault/*.test.js tests/*.test.js
node tests/loanRegister.cjs
$env:VITE_LOANS_V2='true'
$env:VITE_API_URL='http://127.0.0.1:4318/api'
npm.cmd run build
node tests/loanShell.cjs
```

1. **Current review.** To discard the experiment, stop the synthetic preview and continue using the untouched main branch. No production rollback is needed. Preserve this branch for comparison. A Git bundle of the feature history can be verified against the baseline checkout.
2. **Private staging.** Obtain an independent database, isolated storage and separate test identities. Prepare encrypted backups, test restoration, verify schema and database privileges, and run both reviewed SQL migrations manually in order. Neither migration runs on API startup. Test with separate client, advisor, unassigned and revoked sessions.
3. **Disable.** Set `VITE_LOANS_V2=false` and rebuild the client. Set `LOANS_V2=false` and restart the API. Leave the compatibility reads and additive database structures in place. Keep vault access disabled without a separately managed key and secure connection. Older editors cannot safely update managed records.
4. **Future source rollback.** Use a reviewed revert on a new branch based on the then-current stable revision. Preserve unrelated changes. The original source reference is `aec6545`. After real writes, a plain code rollback could reactivate historical liabilities and duplicate expenses. Pause affected writes and use the [recovery procedure](backend.md) before switching versions.
5. **Data recovery.** Capture changes since the previous backup, restore into an isolated environment, retain file keys independently, and reconcile IDs, converted plans, closed and archived rows, balances, expenses, documents and audit records. Restoring the database alone cannot recover files without the key. New history would be lost by dropping tables. No destructive down migration is provided.
6. **Approval.** Before any merge, production data migration, storage change, paid infrastructure, external processing or live deployment, obtain explicit approval. The current branch does none of these.

## Implementation commits

| Local commit | Change |
| --- | --- |
| `dd70fff` | Add opt-in loan migration, isolated schema and owner-scoped transactions |
| `02b441e` | Define signed-in loan fields, conditional sections and shared validation |
| `b115094` | Derive clear INR repayment schedules and portfolio analytics from loan terms |
| `d49f758` | Add owner-scoped encrypted image attachments and isolated Postgres tests |
| `d20898a` | Persist the signed-in register, advisor-scoped plans, EMI links and improvements |
| `b3d1624` | Compare borrowing alternatives, prioritise review items and test contractual constraints |
| `4f7f0e3` | Connect client and advisor loans to active expenses and personal plan shares |
| `338507e` | Handle incomplete form edits and expose historical progress and collateral shortfalls |
| `376db7e` | Include payoff markers and preserve planned terms and composition |
| `20a79b1` | Track balance observations, verify parent ownership and exercise loan recovery |
| `ebfdfc2` | Add loan projections, explainable opportunity review, Scenario Lab and action planning |
| `0f697a6` | Persist scenario inputs, guard creation retries and check legacy calculations |
| `ea531cf` | Connect responsive signed-in register, records and document folders behind a flag |
| `7af768b` | Provide a loopback-only synthetic preview and browser lifecycle checks |
| `733ae3d` | Map loan fields, analytics, scenario inputs and document limits |
| `a954d7b` | Exercise the built app with synthetic session fixtures and offline route checks |
| `419908c` | Keep loan insight panels readable under the dark application theme |
| `72eb9b3` | Respect rollover settlement costs and withhold uncertain ownership metrics |
| `5b3426c` | Add personal reminder windows and keep edited balances unverified until reconfirmed |
| `05f0b14` | Skip loading the new Loans bundle when the signed-in feature is disabled |

## Changed files

- `backend/loans/access.js`
- `backend/loans/context.js`
- `backend/loans/fixture.sql`
- `backend/loans/improvement.js`
- `backend/loans/integration.test.js`
- `backend/loans/migration.sql`
- `backend/loans/register.js`
- `backend/loans/router.js`
- `backend/loans/router.test.js`
- `backend/middleware/adminUserContext.js`
- `backend/package-lock.json`
- `backend/package.json`
- `backend/preview/build.js`
- `backend/preview/database.js`
- `backend/preview/index.html`
- `backend/preview/main.jsx`
- `backend/preview/server.js`
- `backend/routes/financial.js`
- `backend/server.js`
- `backend/vault/migration.sql`
- `backend/vault/router.js`
- `backend/vault/vault.test.js`
- `docs/loans/README.md`
- `docs/loans/backend.md`
- `docs/loans/fields.csv`
- `docs/loans/finance.md`
- `shared/finance/analyse.js`
- `shared/finance/common.js`
- `shared/finance/index.js`
- `shared/finance/opportunities.js`
- `shared/finance/project.js`
- `shared/finance/scenario.js`
- `shared/loanFields.js`
- `src/components/MockupHost.jsx`
- `src/components/Shell.jsx`
- `src/lib/mockupSync.js`
- `src/lib/planLinks.js`
- `src/loans/Analytics.jsx`
- `src/loans/Documents.jsx`
- `src/loans/Improvement.jsx`
- `src/loans/InsightBits.jsx`
- `src/loans/Record.jsx`
- `src/loans/Register.jsx`
- `src/loans/ScenarioLab.jsx`
- `src/loans/SignedInLoans.jsx`
- `src/loans/Workspace.jsx`
- `src/loans/api.js`
- `src/loans/insights.css`
- `src/loans/insights.js`
- `src/loans/loans.css`
- `tests/finance.test.js`
- `tests/financeScenarios.test.js`
- `tests/legacyLoans.test.js`
- `tests/loanRegister.cjs`
- `tests/loanShell.cjs`
