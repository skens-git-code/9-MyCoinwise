# MyCoinwise engineering audit — 2027-01-01

## Executive summary and release decision

**NOT READY FOR UNRESTRICTED PRODUCTION RELEASE.** This audit verified important code paths against an isolated local MongoDB replica set and corrected financial record identity, import ownership, transaction fallback, startup index checking, and dependency vulnerabilities. It did not verify the deployed database, production indexes, backups, deployment, full browser behavior, or all 98 route declarations. Several financial features still have incomplete durability or atomicity. The worktree already contained substantial uncommitted changes when this audit began; those changes were preserved.

The status terms in this report are **IMPLEMENTED AND VERIFIED**, **IMPLEMENTED BUT NOT VERIFIED**, **PARTIALLY IMPLEMENTED**, **FAILED**, **BLOCKED**, and **NOT APPLICABLE**. A passing test or build does not certify an entire feature.

## Scope and reproducible evidence

- Inspected the application route map (`frontend/src/App.jsx`), backend mounts (`backend/server.js:454-480`), models, transaction/account/auth routes, migration and database connection code, frontend API and state paths, CI, themes, and test harness. The repository contains 292 tracked/source file paths and 98 backend route declarations. This was a targeted deep review of critical paths, not a line-by-line certification of every file or control.
- Test environment: macOS, Node 25.9.0, npm 11.21.0, isolated local `mongod` replica set `mycoinwise_audit_rs` on port 27117, database `mycoinwise_audit_test`. No production database was modified. The project declares Node >=22 and CI uses Node 22; the local run does not prove behavior on CI's exact runtime.
- Full backend regression command: `MONGO_URI='mongodb://127.0.0.1:27117/mycoinwise_audit_test?replicaSet=mycoinwise_audit_rs' NODE_ENV=test JWT_SECRET='<test-only secret>' npm --prefix backend test`. Evidence: 91 syntax checks, 15 suites, live rollback/idempotency/reconciliation/explain checks, and 46 live HTTP security integration cases. The earlier run failed one test because it expected distinct persisted entries to collapse; the corrected expectation and subsequent full run passed. The Mongoose 9 upgrade initially failed callback-based hooks; those hooks were migrated and the subsequent full run passed.
- Frontend: `npm --prefix frontend test` → 33 files, 255 tests passed; `npm --prefix frontend run lint` → passed; `npm --prefix frontend run build` → passed in 9.25 s; `npm --prefix frontend run size` → 836.09 kB brotlied under 1.5 MB. An initial frontend run timed out on Dashboard while build/lint ran concurrently; isolated rerun and later full run passed. Build duration is not page load time.
- Browser smoke: system Chrome via Playwright against the isolated backend and Vite dev server, one synthetic account, desktop 1440×900 and mobile 390×844, light and AMOLED, routes `/`, `/transactions`, `/accounts`, `/wealth`: 16 HTTP 200 loads, no uncaught page errors, no document-level horizontal overflow. Root theme matched the selected mode. JSON results and four Dashboard screenshots are in `audit-evidence/`. This does not establish tablet, form interactions, WCAG conformance, or all-page visual quality.
- Local query evidence: 1,001 synthetic transactions, 50-row cursor query, `IXSCAN`, 50 keys and 50 documents examined, 5 ms `executionTimeMillis` in the final Mongoose 9 suite. This is one query in a local test database, not p50/p95/p99 production latency.
- Local index inspection: `transactions` has a non-unique `{user_id, import_fingerprint}` index, a unique recurrence instance index; `idempotencykeys` has the unique user/scope/key index and TTL index; `accounts` has the active-name unique index. Actual deployed indexes were not accessible through the available Atlas connection (project listing returned `INVALID_ARGUMENT`).

## Corrections implemented during this audit

| Area | Status | Change and evidence |
|---|---|---|
| Ledger identity | IMPLEMENTED AND VERIFIED | `backend/utils/transactionIntegrity.js` and `frontend/src/utils/transactionIntegrity.js` retain distinct persisted IDs even with identical amount, reference, merchant, and date. Backend unit/live reconciliation and `frontend/src/test/transaction-integrity.test.js` cover this. |
| Statement import ownership | IMPLEMENTED AND VERIFIED | `backend/routes/transactions.js` accepts an import account only when it belongs to the authenticated user. Live HTTP integration checks a foreign account and two legitimate same-amount rows. |
| Statement import false deduplication | IMPLEMENTED AND VERIFIED | Import no longer discards rows based only on equal date, amount, and merchant. The live case verifies both distinct fingerprints persist. |
| Financial transaction fallback | IMPLEMENTED AND VERIFIED | `backend/utils/withTransaction.js` now fails closed by default if MongoDB has no multi-document transaction support. A no-connection unit check proves the callback does not run; local replica-set rollback test proves no partial commit in its injected failure. The helper no longer reruns work after an unknown commit result, but that specific error label was not injected. |
| Durable idempotency startup gate | IMPLEMENTED BUT NOT VERIFIED | `backend/migrations/index.js` creates indexes for v4 and verifies unique and TTL keys on every boot. Local indexes were inspected, but startup with intentionally missing/invalid indexes was not exercised and deployed indexes remain unknown. |
| Test database guard | IMPLEMENTED BUT NOT VERIFIED | `backend/scripts/run-tests.js`, `backend/test/financial-integrity-live.test.js`, and the integration harness require `NODE_ENV=test` and a database ending `_test` before destructive fixtures run. A deliberate rejection test against a non-test URI was not run. |
| Dependency chain | IMPLEMENTED AND VERIFIED | Compatible lockfile updates removed audited frontend production advisories. `backend/package.json` upgrades Mongoose to 9.14.2 and pins `unzipper` 0.12.5; callback middleware in User, Goal, Budget, LoginLog, Subscription, and schema standardizer was adapted. The final full backend suite passed after the unzipper pin, including XLSX/PDF parser cases. Backend critical and high advisory counts changed from 2 and 5 to 0 and 0. Five moderate advisories remain. |

## Database, financial integrity, and pipeline findings

| Finding | Status | Evidence / release impact |
|---|---|---|
| Live transaction create/idempotency and rollback | IMPLEMENTED AND VERIFIED | `backend/test/financial-integrity-live.test.js` ran a 5-request same-key race, replay, different-payload rejection, and injected rollback against the isolated replica set. This does not verify every mutation endpoint. |
| Multi-document mutations outside the transaction router | PARTIALLY IMPLEMENTED | `backend/routes/transactions.js:759` imports via `insertMany` and then updates user/account balances separately. `processRecurringForUser` upserts entries before later balance sync. Failures can leave cached balances stale. |
| Import duplicate protection | PARTIALLY IMPLEMENTED | `backend/models/Transaction.js:363` declares a sparse **non-unique** import fingerprint index. Application-side prechecks are race-prone across instances; concurrent imports may create duplicates. Existing data must be checked for duplicate fingerprints before adding a unique index. |
| Client retry identity | PARTIALLY IMPLEMENTED | `frontend/src/App.jsx` generates a new idempotency key when `addTransaction` is called without an explicit key. A retry after an uncertain network outcome can therefore use a different key and save a second entry. The same key must survive retry of one logical submission. |
| Idempotency crash recovery | PARTIALLY IMPLEMENTED | `backend/routes/transactions.js` reserves a processing key before the transaction. A process crash before completion can leave it in `processing` until TTL expiry, so an identical retry receives a conflict rather than a reconciled outcome. No crash-recovery test ran. |
| Transfer/refund semantics | PARTIALLY IMPLEMENTED | Transaction schema has only `income` and `expense`; no dedicated account-transfer/reversal operation was found. The UI recognizes Transfer/Refund categories, but category text cannot guarantee internal transfers are excluded from income/expense totals. |
| Currency and future-date consistency | PARTIALLY IMPLEMENTED | Backend reconciliation uses `dedupeTransactions(..., {excludeFuture:true})` with a next-day timezone grace; incremental balance updates compare `date > Date.now()`. These rules can disagree for accepted future timestamps. FX conversion is also dependent on rate source/rounding behavior not exhaustively reconciled here. |
| Monetary precision | PARTIALLY IMPLEMENTED | Minor-unit helpers pass 0.1+0.2 and 10,000×0.07 tests; many stored monetary fields remain Mongoose `Number`, and not every route/report calculation was checked against independent fixtures. |
| Client-side persistence | PARTIALLY IMPLEMENTED | `frontend/src/App.jsx` hydrates and writes financial collection snapshots to shared `localStorage`; `Goals.jsx` keeps contribution history locally; `Wealth.jsx` keeps target allocations locally; notification read/archive state uses `notificationManager`. Device persistence and account isolation of these client records are not proven. MongoDB remains the source for core transaction documents, but these related states need a durability design. |
| Production database integrity, indexes, pooling | BLOCKED | No authorized deployed database connection or production profiling result. Only local isolated indexes and one explain plan were inspected. `backend/db.js` configures a shared connection/pool; actual tier, pool pressure, orphan rate, duplicate rate, and stored summary reconciliation remain unknown. |
| Backup restoration | BLOCKED | A live application-level import and a failed-import rollback case ran in the isolated test database. No infrastructure backup was restored into staging, and no production backup policy was verified. |
| Cold start and deployment | BLOCKED | `backend/server.js` still runs migrations, index reconciliation, and tax-rule seeding before listen. No production cold-start breakdown, deployment smoke test, resource profile, or rollout/rollback exercise was performed. |

## Security and dependency evidence

- **IMPLEMENTED AND VERIFIED:** The isolated live HTTP suite checked session revocation, expired/invalid tokens, password reset, household claim isolation, profile switching rules, foreign account and tax-tag rejection, export authorization, and request sanitization. These are specific tested paths, not a complete endpoint authorization proof.
- **IMPLEMENTED AND VERIFIED:** `npm audit --omit=dev --json` after lockfile updates reports 0 frontend production advisories and 0 backend critical advisories.
- **PARTIALLY IMPLEMENTED:** Backend production audit after the `unzipper` override reports 5 moderate, 0 high, and 0 critical advisories. Remaining affected packages include Sentry-related dependencies, `exceljs`, `glob`, and `uuid`. Parser regression tests passed; production file varieties remain unverified.
- **BLOCKED:** Production credentials, DB roles, network access list, TLS posture, backup encryption, live cross-user isolation, and actual deployed index state were not inspected.

## Feature verification matrix

Legend: `code` means implementation was located; `test` means a named automated test touched that path; `—` means NOT APPLICABLE; `unverified` means no direct evidence for that cell. In the Display column, `D/T/M` denotes desktop/tablet/mobile and `L/A` light/AMOLED. Browser smoke covered only Dashboard, Transactions, Accounts, and Wealth on desktop/mobile and both themes; tablet and interaction states remain unverified. API paths are mounted in `backend/server.js:454-480`; specific handlers are in the corresponding route module. Authentication/authorization cells reflect route mounting and only the tests indicated, not a universal proof.

| Feature | Frontend | Backend/API | Database | Money | Auth / authorization | Sync | D/T/M; L/A | Automated / manual | Performance | Remaining issue | Final status |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Landing, About, Terms, Privacy | code | — | — | — | — | — | unverified | render tests / unverified | unverified | visual/accessibility audit absent | IMPLEMENTED BUT NOT VERIFIED |
| Register, sign-in, reset, verify | code | `/api/auth`, test | User, Session, test | — | test / test | unverified | unverified | live HTTP + render / unverified | unverified | production session behavior unknown | IMPLEMENTED BUT NOT VERIFIED |
| Dashboard | code | aggregated source calls | multiple collections | unverified | mount / unverified | unverified | D/M L/A smoke; T unverified | render + browser smoke | unverified | cross-feature totals not reconciled | IMPLEMENTED BUT NOT VERIFIED |
| Transactions CRUD | code | `/api/transactions`, test | Transaction, test | partial test | test / partial test | unverified | D/M L/A smoke; T unverified | live tests + browser load | one indexed query | edit/delete concurrency not tested | PARTIALLY IMPLEMENTED |
| Bank statement preview/import | code | `/api/transactions/statement`, test | Transaction, test | partial test | test / foreign-account test | unverified | unverified | parser + live HTTP / unverified | unverified | import atomicity and concurrent uniqueness | PARTIALLY IMPLEMENTED |
| Recurring transactions | code | `/api/transactions/process-recurring` | Transaction | unverified | mount / unverified | unverified | unverified | unit only / unverified | unverified | balance sync outside upsert transaction | PARTIALLY IMPLEMENTED |
| Accounts | code | `/api/accounts`, code | Account, local index | partial | mount / foreign-account test | unverified | D/M L/A smoke; T unverified | schema/security + browser load | unverified | no dedicated transfer operation | PARTIALLY IMPLEMENTED |
| Budgets | code | `/api/budgets`, code | Budget, schema test | partial | mount / unverified | unverified | unverified | model test / unverified | unverified | full CRUD/reconciliation not exercised | IMPLEMENTED BUT NOT VERIFIED |
| Savings goals | code | `/api/goals`, code | Goal; local contribution history | partial | mount / unverified | unverified | unverified | render only / unverified | unverified | contribution history is client-local | PARTIALLY IMPLEMENTED |
| Subscriptions | code | `/api/subscriptions`, code | Subscription, schema test | partial | mount / unverified | unverified | unverified | model test / unverified | unverified | billing integration not verified | IMPLEMENTED BUT NOT VERIFIED |
| Calendar | code | `/api/events`, test | Event, test | unverified | mount / unverified | unverified | unverified | live event type tests / unverified | unverified | cross-feature sync not verified | IMPLEMENTED BUT NOT VERIFIED |
| Analytics | code | derived from app data | Transaction and others | unverified | mount / unverified | unverified | unverified | render only / unverified | unverified | reviewed anomaly state local | PARTIALLY IMPLEMENTED |
| Cashflow/forecast | code | `/api/cashflow`, code | derived/settings local | unverified | mount / unverified | unverified | unverified | render only / unverified | unverified | settings local, forecast fixtures absent | PARTIALLY IMPLEMENTED |
| Wealth/assets | code | `/api/wealth`, sale test | WealthItem, test | unverified | mount / unverified | unverified | D/M L/A smoke; T unverified | live sale + browser load | unverified | target allocation local; valuations unverified | PARTIALLY IMPLEMENTED |
| Tax Center | code | `/api/tax`, tag test | Tax models | unverified | mount / tag ownership test | unverified | unverified | tax engine + tag / unverified | unverified | full year/rules audit absent | IMPLEMENTED BUT NOT VERIFIED |
| Statements/reports/export | code | `/api/export`, test | source collections | unverified | mount / export ownership test | unverified | unverified | CSV/XLSX HTTP tests / unverified | unverified | report totals and large exports unverified | IMPLEMENTED BUT NOT VERIFIED |
| Calculator | code | `/api/calculations`, test | Calculation, test | partial | mount / ownership unit | unverified | unverified | model/route unit / unverified | unverified | local memory/history semantics not cross-device | PARTIALLY IMPLEMENTED |
| Settings/profile/security | code | `/api/users`, `/api/security`, test | User, Session, test | — | test / partial test | unverified | unverified | live HTTP / unverified | unverified | all preferences/device sync unverified | IMPLEMENTED BUT NOT VERIFIED |
| Notifications | code | preference routes only | User prefs; alert state local | — | mount / unverified | local-window only | unverified | component tests / unverified | unverified | read/archive not durably stored | PARTIALLY IMPLEMENTED |
| AI chat | code | `/api/ai`, auth test | history unverified | — | test / unverified | unverified | unverified | unauthenticated test / unverified | unverified | provider, privacy, history unverified | IMPLEMENTED BUT NOT VERIFIED |
| Theme controller | code | user theme field | User + local preference | — | mount / unverified | cross-device unverified | unverified | theme unit / unverified | unverified | device/browser visual sweep absent | IMPLEMENTED BUT NOT VERIFIED |

## Acceptance targets, skipped verification, and remaining work

- **BLOCKED:** p50/p95/p99 warm/cold API, auth, mutation, dashboard, browser Web Vitals, database resource, 10k/100k row, and concurrent user targets were not measured. The existing live pagination benchmark skipped because its `bench_5k` fixture was absent. `USER_TRANSACTION_LIMIT = 1000` in `backend/routes/transactions.js` prevents the requested 10k/100k per-user workload without a product change.
- **BLOCKED:** Unknown-commit-result, backend-crash, concurrent edit/transfer, and network-interruption failure injection did not run. The one injected rollback and same-key race do not cover these scenarios.
- **PARTIALLY IMPLEMENTED:** Desktop/mobile light/AMOLED smoke ran on four routes. Tablet, real devices, interactive states, WCAG 2.2 AA, animation, and cross-device workflows remain unverified. JSX render tests and CSS tokens do not establish them.
- **PARTIALLY IMPLEMENTED:** `frontend/src/App.jsx` uses both manual collection state and TanStack Query; user-scoped cache isolation, stale-response ordering, and cross-tab synchronization were not demonstrated.
- **BLOCKED:** CI's `mongo:7` service in `.github/workflows/ci.yml` is configured as a standalone server, so its live transaction rollback suite can skip even while CI passes. CI should run a replica set and fail if required integration checks skip.
- **BLOCKED:** Staging restore, real deployment smoke, production DB read-only integrity scan, production index comparison, pool sizing, cold-start profiling, all-endpoint negative tests, and monitoring review need connected environment access and controlled test infrastructure.
- **IMPLEMENTED BUT NOT VERIFIED:** Mongoose 9 passed the current suite, but its major-version upgrade needs a staging deployment and real workflow exercise before release.

## Direct answers to the 13 release questions

1. Every feature pipeline connected? **PARTIALLY VERIFIED** — route map exists; full interaction/API/database sweep did not run.
2. All necessary financial records persisted? **NO** — contribution history, notification state, and allocations still use browser storage.
3. All calculations accurate and reconciled? **PARTIALLY VERIFIED** — focused minor-unit and local ledger cases passed; all reports, FX, dates, and production records did not.
4. All financial mutations atomic and duplicate-safe? **NO** — transaction create tests passed; import and recurring paths remain incomplete, import fingerprint index is non-unique.
5. All frontend/backend/database pipelines synchronized? **PARTIALLY VERIFIED** — selected live paths passed; cross-tab/device and failure cases did not.
6. Authentication, authorization, isolation verified? **PARTIALLY VERIFIED** — 46 selected live HTTP cases passed locally; all routes and production were not exercised.
7. All critical operations optimized and benchmarked? **NO** — one local explain plan only; no representative p95/p99 benchmark.
8. Desktop, tablet, mobile verified? **PARTIALLY VERIFIED** — desktop/mobile browser smoke on four routes passed; tablet and full workflows did not run.
9. Light and AMOLED fully consistent? **PARTIALLY VERIFIED** — two-theme smoke and Dashboard screenshots exist; complete visual/state sweep did not run.
10. All critical tests executed successfully? **NO** — local suites passed; required production/staging, load, device, and recovery gates did not run.
11. Backup restoration and failure recovery verified? **PARTIALLY VERIFIED** — isolated application import rollback and transaction rollback passed; infrastructure restore and broad failure injection did not.
12. Remaining errors, risks, blockers, or unverified work? **YES** — items above remain.
13. Genuinely ready for unrestricted production? **NO** — mandatory release gates remain incomplete.
