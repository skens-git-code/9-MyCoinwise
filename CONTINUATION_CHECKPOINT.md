# Continuation checkpoint

The work remains **in progress** and MyCoinwise is **not ready for unrestricted production release**. Continue automatically with the ordered tasks in `MASTER_REMEDIATION_TRACKER.md`. Do not reset or discard the extensive pre-existing uncommitted worktree.

## Work completed in this execution

- `backend/utils/money.js`: decimal digit / BigInt conversion with half-away-from-zero rounding and safe-integer guards. Regression cases in `backend/test/financial-integrity-live.test.js` include below-half and exact-half values, scientific notation and overflow. This does not migrate existing Number fields or eliminate floating-point elsewhere.
- `backend/routes/auth.js`: removed separate balance calculator and moved background reconciliation through the existing ledger calculation inside a MongoDB transaction, taking the user ledger revision lock. `backend/test/security-integration.test.js` exercises concurrent auth refresh and transaction creation.
- `backend/routes/transactions.js`, `frontend/src/services/api.js`: added an authenticated, user-scoped status lookup for transaction-create idempotency keys. A 404 is explicitly unknown and does not prove a rollback. The live security test checks completed-result replay and cross-user isolation. Browser refresh recovery is not implemented.
- `frontend/src/utils/financialCache.js`, `frontend/src/App.jsx`: owner-tagged cached financial collections and guarded transaction/account response updates against account switching. `frontend/src/test/financial-cache.test.js` verifies owner isolation and legacy untagged cache rejection. This does not prove cross-tab or same-user stale-response safety.
- `backend/test/pagination.test.js`: replaced the externally seeded 5k-user dependency with a self-contained required-live HTTP fixture of 1,000 rows (the current application limit); it traversed five nonoverlapping pages.
- `backend/scripts/benchmark-ledger.js`: isolated local 1,000-row indexed-read benchmark. One run, 100 warm 50-row queries at concurrency 1 while other tests were running: p50 4.779 ms, p95 33.448 ms, p99 89.196 ms; 50 documents and 50 index keys examined. These are local figures, not production/API/mutation benchmarks.
- Dependency audit: `npm audit --omit=dev` reports frontend 0 and backend 5 moderate, 0 high, 0 critical. Backend paths include `@sentry/node` → `@sentry/bundler-plugins` → `glob` and `exceljs` → `uuid`. Compatible fixes have not been verified; do not force a major change without testing.

## Verification status

- `npm --prefix frontend test`: 34 files, 258 tests passed; `npm --prefix frontend run lint` and `npm --prefix frontend run build` passed after the cache changes.
- `MONGO_URI='mongodb://127.0.0.1:27121/mcw_master_test?replicaSet=mcw_master' NODE_ENV=test REQUIRE_LIVE_MONGO=true npm --prefix backend test` with a test-only JWT secret: 94 syntax checks and 15 suites passed, including 52 security integration cases and live pagination with 1,000 rows across five pages.
- No production database, staging environment, backup or deployment was modified. No claim of full correctness, transfer/refund accounting, durable refresh recovery, or deployment readiness is supported.

## Exact next implementation step

Continue Task 1: inventory all authoritative monetary fields and writes, beginning with MongoDB Number `$inc` operations in `backend/routes/transactions.js` and legacy records. Design a backward-compatible exact-storage representation with read-only reconciliation and migration/rollback tests; do not silently round or overwrite existing balances. Then implement Task 2 with an explicit transfer/refund/reversal domain and atomic accounting, including independent fixtures, before proceeding through the remaining master tracker tasks. Also wire the operation-status endpoint into a user-scoped refresh-recovery workflow without storing sensitive payloads and without treating a missing status as proof ofa rollback.

Open issues include inconsistent future-date policies; overlapping-import ambiguity and production index rollout; legacy processing reservations and 24-hour retention; floating-point models and FX rules; browser-local goal contribution history, wealth allocations and notifications; full account isolation; concurrent mutation recovery; remote CI; representative p95/p99 API and saving performance; staging, production integrity and verified backup restoration.
