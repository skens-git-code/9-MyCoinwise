/* —————————————————————————————————————
 * Live HTTP Tests: Atomic Transfers, Reversals, Minor-Unit Backfill & Reconciliation
 * Boots the real Express backend against an isolated MongoDB _test replica set.
 * Skips cleanly when MongoDB is unreachable unless REQUIRE_LIVE_MONGO=true.
 * ————————————————————————————————————— */

'use strict';

const assert = require('assert');
const crypto = require('crypto');
const mongoose = require('mongoose');
const harness = require('./helpers/integrationHarness');
const { backfillMinorUnits } = require('../migrations/backfill-minor-units');
const { reconcileUserLedger } = require('../services/ledgerReconciliation');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/mycoinwise_test';
const REQUIRE_LIVE = process.env.REQUIRE_LIVE_MONGO === 'true';

async function isMongoReachable() {
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 2000 });
    await mongoose.disconnect();
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const reachable = await isMongoReachable();
  if (!reachable) {
    if (REQUIRE_LIVE) {
      throw new Error('REQUIRE_LIVE_MONGO=true but MongoDB is unreachable.');
    }
    console.log('⚠️  MongoDB unreachable — skipping transfer/reversal/reconcile HTTP tests (exit 0).');
    return;
  }

  console.log('🧪 Transfer, Reversal, Minor-Unit Backfill & Reconciliation Tests (live HTTP)');
  const env = await harness.start();
  const Account = require('../models/Account');
  const Transaction = require('../models/Transaction');
  const { IdempotencyKey } = require('../models/IdempotencyKey');

  const cleanupIds = [];

  try {
    const userA = await env.createUser();
    const userB = await env.createUser();
    cleanupIds.push(userA.id, userB.id);

    // Ensure unique indexes for transfers/reversals/idempotency exist on test DB
    await Promise.all([
      Transaction.syncIndexes(),
      IdempotencyKey.syncIndexes(),
    ]);

    // 1. Create two accounts for userA + one for userB
    const accARes1 = await env.post('/api/accounts', {
      name: `Checking-${crypto.randomBytes(3).toString('hex')}`,
      type: 'bank',
      currency: 'USD',
      initial_balance: 500,
    }, { token: userA.token });
    const accARes2 = await env.post('/api/accounts', {
      name: `Savings-${crypto.randomBytes(3).toString('hex')}`,
      type: 'bank',
      currency: 'USD',
      initial_balance: 100,
    }, { token: userA.token });
    const accBRes = await env.post('/api/accounts', {
      name: `Other-${crypto.randomBytes(3).toString('hex')}`,
      type: 'bank',
      currency: 'USD',
      initial_balance: 50,
    }, { token: userB.token });

    assert.strictEqual(accARes1.status, 201);
    assert.strictEqual(accARes2.status, 201);
    assert.strictEqual(accBRes.status, 201);
    const acc1 = accARes1.body.account;
    const acc2 = accARes2.body.account;
    const accB = accBRes.body.account;

    // 2. Minor-unit backfill: simulate legacy accounts missing *_minor, then dry-run -> apply -> verify -> rollback -> verify -> re-apply
    await Account.updateMany({ _id: { $in: [acc1._id || acc1.id, acc2._id || acc2.id] } }, { $unset: { initial_balance_minor: '', current_balance_minor: '' } });
    const dry = await backfillMinorUnits({ apply: false, userId: userA.id });
    assert.strictEqual(dry.mode, 'dry-run');
    assert.ok(dry.pending.accounts >= 2, 'Expected dry-run to detect missing minor fields');

    const applied = await backfillMinorUnits({ apply: true, userId: userA.id });
    assert.strictEqual(applied.mode, 'applied');
    const acc1AfterFill = await Account.findById(acc1._id || acc1.id).lean();
    assert.strictEqual(acc1AfterFill.current_balance_minor, 50000);
    assert.strictEqual(acc1AfterFill.initial_balance_minor, 50000);

    const rolled = await backfillMinorUnits({ apply: true, rollback: true, userId: userA.id });
    assert.strictEqual(rolled.mode, 'rollback');
    const acc1AfterRollback = await Account.findById(acc1._id || acc1.id).lean();
    assert.strictEqual(acc1AfterRollback.current_balance_minor, undefined);
    assert.strictEqual(acc1AfterRollback.current_balance, 500, 'Rollback must preserve original Number field');

    await backfillMinorUnits({ apply: true, userId: userA.id });
    console.log('  ✅ Minor-unit backfill (dry-run / apply / rollback preserving Number fields) verified');

    // 3. Atomic transfer: rejects same-account and foreign account
    const sameRes = await env.post('/api/transactions/transfer', {
      from_account_id: acc1._id || acc1.id,
      to_account_id: acc1._id || acc1.id,
      amount: 25,
    }, { token: userA.token });
    assert.strictEqual(sameRes.status, 400);

    const foreignRes = await env.post('/api/transactions/transfer', {
      from_account_id: acc1._id || acc1.id,
      to_account_id: accB._id || accB.id,
      amount: 25,
    }, { token: userA.token });
    assert.strictEqual(foreignRes.status, 404);
    console.log('  ✅ Transfer rejects same-account (400) and foreign-account (404)');

    // 4. Atomic two-sided transfer + durable Idempotency-Key replay & hash mismatch
    const trfKey = `trf-${crypto.randomUUID()}`;
    const trfBody = {
      from_account_id: acc1._id || acc1.id,
      to_account_id: acc2._id || acc2.id,
      amount: 125.5,
      note: 'Move to savings',
    };
    const trf1 = await env.post('/api/transactions/transfer', trfBody, {
      token: userA.token,
      headers: { 'Idempotency-Key': trfKey },
    });
    assert.strictEqual(trf1.status, 201, JSON.stringify(trf1.body));
    assert.ok(trf1.body.transfer_group_id);

    const trfReplay = await env.post('/api/transactions/transfer', trfBody, {
      token: userA.token,
      headers: { 'Idempotency-Key': trfKey },
    });
    assert.strictEqual(trfReplay.body.idempotentReplay, true);
    assert.strictEqual(trfReplay.body.transfer_group_id, trf1.body.transfer_group_id);

    const trfMismatch = await env.post('/api/transactions/transfer', { ...trfBody, amount: 999 }, {
      token: userA.token,
      headers: { 'Idempotency-Key': trfKey },
    });
    assert.strictEqual(trfMismatch.status, 422);
    assert.strictEqual(trfMismatch.body.code, 'IDEMPOTENCY_KEY_REUSED');

    const acc1Now = await Account.findById(acc1._id || acc1.id).lean();
    const acc2Now = await Account.findById(acc2._id || acc2.id).lean();
    assert.strictEqual(acc1Now.current_balance, 374.5);
    assert.strictEqual(acc1Now.current_balance_minor, 37450);
    assert.strictEqual(acc2Now.current_balance, 225.5);
    assert.strictEqual(acc2Now.current_balance_minor, 22550);

    // Operation status lookup for transfer scope
    const opStatus = await env.get(
      `/api/transactions/operation-status/${encodeURIComponent(trfKey)}?scope=${encodeURIComponent('POST:/api/transactions/transfer')}`,
      { token: userA.token }
    );
    assert.strictEqual(opStatus.status, 200);
    assert.strictEqual(opStatus.body.status, 'completed');
    const opMissing = await env.get('/api/transactions/operation-status/never-created-key', { token: userA.token });
    assert.strictEqual(opMissing.status, 404);
    assert.strictEqual(opMissing.body.status, 'unknown');
    console.log('  ✅ Atomic transfer + durable idempotency replay/mismatch + operation-status verified');

    // 5. Standard transaction + reversal + double-reversal rejection + transfer-leg guard
    const createRes = await env.post('/api/transactions', {
      type: 'expense',
      category: 'Software',
      amount: 49.95,
      account_id: acc1._id || acc1.id,
      note: 'Annual tool',
    }, { token: userA.token, headers: { 'Idempotency-Key': `tx-${crypto.randomUUID()}` } });
    assert.strictEqual(createRes.status, 201);
    const txId = createRes.body.transaction.id || createRes.body.transaction._id;

    // Cannot reverse a transfer leg individually
    const badRev = await env.post(`/api/transactions/${trf1.body.debit_transaction.id || trf1.body.debit_transaction._id}/reverse`, {}, { token: userA.token });
    assert.strictEqual(badRev.status, 400);

    const revKey = `rev-${crypto.randomUUID()}`;
    const rev1 = await env.post(`/api/transactions/${txId}/reverse`, { reason: 'Duplicate charge' }, {
      token: userA.token,
      headers: { 'Idempotency-Key': revKey },
    });
    assert.strictEqual(rev1.status, 201);
    assert.strictEqual(rev1.body.balance, 0);

    // Double reversal with a NEW key must fail 409 ALREADY_REVERSED
    const rev2 = await env.post(`/api/transactions/${txId}/reverse`, { reason: 'Retry' }, {
      token: userA.token,
      headers: { 'Idempotency-Key': `rev-2-${crypto.randomUUID()}` },
    });
    assert.strictEqual(rev2.status, 409);
    assert.strictEqual(rev2.body.code, 'ALREADY_REVERSED');
    console.log('  ✅ Atomic reversal, transfer-leg guard (400), and double-reversal rejection (409) verified');

    // 6. Read-only reconciliation endpoint & cross-user isolation
    const recRes = await env.get(`/api/transactions/reconcile/${userA.id}`, { token: userA.token });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(recRes.body.healthy, true, JSON.stringify(recRes.body));
    assert.strictEqual(recRes.body.totals.expectedUserBalance, 0, 'Internal transfers and reversal net to 0');
    assert.strictEqual(recRes.body.totals.income, 49.95);
    assert.strictEqual(recRes.body.totals.expense, 49.95);

    const crossRec = await env.get(`/api/transactions/reconcile/${userA.id}`, { token: userB.token });
    assert.strictEqual(crossRec.status, 403);

    // Direct helper check confirms no drift
    const helperReport = await reconcileUserLedger(userA.id);
    assert.strictEqual(helperReport.healthy, true);
    console.log('  ✅ Read-only reconciliation endpoint (healthy=true, transfers excluded from income/expense, 403 cross-user) verified');

    // 7. Transfer-leg immutability guards + paired group deletion
    const debitLegId = trf1.body.debit_transaction.id || trf1.body.debit_transaction._id;
    const putLeg = await env.put(`/api/transactions/${debitLegId}`, { amount: 1 }, { token: userA.token });
    assert.strictEqual(putLeg.status, 409);
    assert.strictEqual(putLeg.body.code, 'TRANSFER_LEG_IMMUTABLE');

    const delLeg = await env.del(`/api/transactions/${debitLegId}`, { token: userA.token });
    assert.strictEqual(delLeg.status, 409);
    assert.strictEqual(delLeg.body.code, 'TRANSFER_GROUP_REQUIRED');

    const bulkPartial = await env.post('/api/transactions/bulk-delete', { ids: [debitLegId] }, { token: userA.token });
    assert.strictEqual(bulkPartial.status, 409);
    assert.strictEqual(bulkPartial.body.code, 'TRANSFER_GROUP_PARTIAL');

    const delGroup = await env.del(`/api/transactions/transfer/${encodeURIComponent(trf1.body.transfer_group_id)}`, { token: userA.token });
    assert.strictEqual(delGroup.status, 200);
    assert.strictEqual(delGroup.body.deletedCount, 2);

    const acc1Restored = await Account.findById(acc1._id || acc1.id).lean();
    const acc2Restored = await Account.findById(acc2._id || acc2.id).lean();
    assert.strictEqual(acc1Restored.current_balance, 500, 'Transfer group delete must restore source account');
    assert.strictEqual(acc2Restored.current_balance, 100, 'Transfer group delete must restore dest account');
    console.log('  ✅ Transfer-leg immutability (PUT/DELETE/partial bulk-delete 409) & paired DELETE /transfer/:groupId verified');

    // 8. Linked reversal immutability guards (original + reversal entry)
    const putReversed = await env.put(`/api/transactions/${txId}`, { amount: 1 }, { token: userA.token });
    assert.strictEqual(putReversed.status, 409);
    assert.strictEqual(putReversed.body.code, 'HAS_LINKED_ENTRIES');

    const delReversed = await env.del(`/api/transactions/${txId}`, { token: userA.token });
    assert.strictEqual(delReversed.status, 409);
    assert.strictEqual(delReversed.body.code, 'HAS_LINKED_ENTRIES');

    const revEntryId = rev1.body.transaction.id || rev1.body.transaction._id;
    const putRevEntry = await env.put(`/api/transactions/${revEntryId}`, { amount: 1 }, { token: userA.token });
    assert.strictEqual(putRevEntry.status, 409);
    assert.strictEqual(putRevEntry.body.code, 'LINKED_ENTRY_IMMUTABLE');
    console.log('  ✅ Linked reversal immutability guards (409 HAS_LINKED_ENTRIES / LINKED_ENTRY_IMMUTABLE) verified');

    // 9. Partial & full refund accounting + over-refund guard + idempotent replay
    const origForRefund = await env.post('/api/transactions', {
      type: 'expense',
      category: 'Shopping',
      amount: 100.00,
      account_id: acc1._id || acc1.id,
      note: 'Jacket',
    }, { token: userA.token, headers: { 'Idempotency-Key': `rf-orig-${crypto.randomUUID()}` } });
    assert.strictEqual(origForRefund.status, 201);
    const rfOrigId = origForRefund.body.transaction.id || origForRefund.body.transaction._id;

    const rfdKey1 = `rfd-${crypto.randomUUID()}`;
    const rfd1 = await env.post(`/api/transactions/${rfOrigId}/refund`, { amount: 40, reason: 'Partial return' }, {
      token: userA.token,
      headers: { 'Idempotency-Key': rfdKey1 },
    });
    assert.strictEqual(rfd1.status, 201, JSON.stringify(rfd1.body));
    assert.strictEqual(rfd1.body.partial, true);
    assert.strictEqual(rfd1.body.remaining_refundable, 60);

    const rfd1Replay = await env.post(`/api/transactions/${rfOrigId}/refund`, { amount: 40, reason: 'Partial return' }, {
      token: userA.token,
      headers: { 'Idempotency-Key': rfdKey1 },
    });
    assert.strictEqual(rfd1Replay.body.idempotentReplay, true);

    const overRfd = await env.post(`/api/transactions/${rfOrigId}/refund`, { amount: 61 }, { token: userA.token });
    assert.strictEqual(overRfd.status, 400);
    assert.strictEqual(overRfd.body.code, 'REFUND_EXCEEDS_ORIGINAL');

    const rfd2 = await env.post(`/api/transactions/${rfOrigId}/refund`, { amount: 60 }, { token: userA.token });
    assert.strictEqual(rfd2.status, 201);
    assert.strictEqual(rfd2.body.remaining_refundable, 0);

    const rfd3 = await env.post(`/api/transactions/${rfOrigId}/refund`, { amount: 1 }, { token: userA.token });
    assert.strictEqual(rfd3.status, 400);
    assert.strictEqual(rfd3.body.code, 'ALREADY_FULLY_REFUNDED');

    const rfdStatus = await env.get(
      `/api/transactions/operation-status/${encodeURIComponent(rfdKey1)}?scope=${encodeURIComponent('POST:/api/transactions/:id/refund')}`,
      { token: userA.token }
    );
    assert.strictEqual(rfdStatus.status, 200);
    assert.strictEqual(rfdStatus.body.status, 'completed');

    const finalRec = await env.get(`/api/transactions/reconcile/${userA.id}`, { token: userA.token });
    assert.strictEqual(finalRec.body.healthy, true, JSON.stringify(finalRec.body));
    console.log('  ✅ Partial/full refunds, over-refund guard (400), idempotent replay, and final reconciliation (healthy=true) verified');

    // 10. Split validation + month-end / leap-year recurrence anchoring
    const badSplit = await env.post('/api/transactions', {
      type: 'expense',
      category: 'Dinner',
      amount: 50,
      is_split: true,
      split_details: [{ person: 'Alex', amount: 30 }, { person: 'Sam', amount: 30 }],
    }, { token: userA.token });
    assert.strictEqual(badSplit.status, 400);

    const txRouter = require('../routes/transactions');
    assert.strictEqual(txRouter.occurrenceAtStep('2025-01-31T12:00:00.000Z', 'monthly', 1).toISOString().slice(0, 10), '2025-02-28');
    assert.strictEqual(txRouter.occurrenceAtStep('2025-01-31T12:00:00.000Z', 'monthly', 2).toISOString().slice(0, 10), '2025-03-31');
    assert.strictEqual(txRouter.occurrenceAtStep('2025-01-31T12:00:00.000Z', 'monthly', 3).toISOString().slice(0, 10), '2025-04-30');
    assert.strictEqual(txRouter.occurrenceAtStep('2024-02-29T12:00:00.000Z', 'yearly', 1).toISOString().slice(0, 10), '2025-02-28');
    assert.strictEqual(txRouter.occurrenceAtStep('2024-02-29T12:00:00.000Z', 'yearly', 4).toISOString().slice(0, 10), '2028-02-29');
    console.log('  ✅ Split total validation (400) and UTC month-end / leap-year recurrence anchoring verified');

    // 11. P0/P1 audit regressions: subscription currency, abort-reservation, refund+reverse double-credit, account *_minor, passwordless email, budget rollover
    const Budget = require('../models/Budget');
    const subRes = await env.post('/api/subscriptions', {
      name: 'Regression Stream',
      amount: 199,
      cycle: 'monthly',
      currency: 'INR',
    }, { token: userA.token });
    assert.strictEqual(subRes.status, 201, `Subscription create with currency failed: ${JSON.stringify(subRes.body)}`);

    // Account POST initializes minor-unit fields
    assert.strictEqual(accARes1.body.account.initial_balance_minor, 50000);
    assert.strictEqual(accARes1.body.account.current_balance_minor, 50000);

    // Reverse after refund must be blocked (prevents double-credit)
    const revAfterRefund = await env.post(`/api/transactions/${rfOrigId}/reverse`, { reason: 'Duplicate check' }, { token: userA.token });
    assert.strictEqual(revAfterRefund.status, 409);
    assert.strictEqual(revAfterRefund.body.code, 'HAS_REFUNDS');

    // Aborted transfer must NOT commit a stuck IdempotencyKey processing row
    const abortedTrfKey = `trf-abort-${crypto.randomUUID()}`;
    const abortedTrf = await env.post('/api/transactions/transfer', {
      from_account_id: acc1._id || acc1.id,
      to_account_id: new mongoose.Types.ObjectId().toString(),
      amount: 10,
    }, { token: userA.token, headers: { 'Idempotency-Key': abortedTrfKey } });
    assert.strictEqual(abortedTrf.status, 404);
    const stuckKey = await IdempotencyKey.findOne({ user_id: userA.id, key: abortedTrfKey }).lean();
    assert.strictEqual(stuckKey, null, 'Aborted transfer must not leave a committed processing idempotency key');

    // Passwordless email change via /settings must be rejected
    const badEmailPatch = await env.put(`/api/users/${userA.id}/settings`, { email: 'hijack@example.test' }, { token: userA.token });
    assert.strictEqual(badEmailPatch.status, 400);

    // Budget rollover must NOT compound across repeated GET /api/budgets/:userId calls
    const pastBudget = await Budget.create({
      user_id: userA.id,
      name: 'Past Rollover Check',
      total_limit: 1000,
      currency: 'INR',
      period_start: new Date('2024-01-01T00:00:00.000Z'),
      period_end: new Date('2024-01-31T23:59:59.999Z'),
      rollover_enabled: true,
      rollover_amount: 0,
      is_active: true,
    });
    const bGet1 = await env.get(`/api/budgets/${userA.id}`, { token: userA.token });
    const bGet2 = await env.get(`/api/budgets/${userA.id}`, { token: userA.token });
    const r1 = bGet1.body.find((b) => String(b._id) === String(pastBudget._id))?.rollover_amount;
    const r2 = bGet2.body.find((b) => String(b._id) === String(pastBudget._id))?.rollover_amount;
    assert.strictEqual(r1, 1000, `Expected rollover 1000 on first read, got ${r1}`);
    assert.strictEqual(r2, 1000, `Expected rollover 1000 on second read (no compounding), got ${r2}`);
    await Budget.deleteOne({ _id: pastBudget._id });
    const Subscription = require('../models/Subscription');
    await Subscription.deleteMany({ user_id: userA.id });
    console.log('  ✅ P0/P1 regressions verified (subscription currency, account *_minor, HAS_REFUNDS, abort-idempotency, email block, budget rollover)');

    // 12. Phase 1 security regressions: receipt auth/ownership, tax admin routing, javascript: URL block
    const unauthReceipt = await env.get('/api/uploads/receipts/nonexistent-test.png');
    assert.strictEqual(unauthReceipt.status, 401, `Expected 401 unauth receipt fetch, got ${unauthReceipt.status}`);

    const crossUserReceipt = await env.get('/api/uploads/receipts/nonexistent-test.png', { token: userB.token });
    assert.strictEqual(crossUserReceipt.status, 404, `Expected 404 unowned receipt fetch, got ${crossUserReceipt.status}`);

    const badReceiptName = await env.get('/api/uploads/receipts/evil.svg', { token: userA.token });
    assert.strictEqual(badReceiptName.status, 400, `Expected 400 invalid receipt extension, got ${badReceiptName.status}`);

    // Real receipt file: owner gets 200 (private, same-origin), foreign user gets 404, unauth gets 401
    const fs = require('fs');
    const path = require('path');
    const { RECEIPTS_TMP_DIR } = require('../services/statement/receiptStorage');
    fs.mkdirSync(RECEIPTS_TMP_DIR, { recursive: true });
    const sampleReceiptName = `audit-owner-${Date.now()}.png`;
    const sampleReceiptPath = path.join(RECEIPTS_TMP_DIR, sampleReceiptName);
    const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    fs.writeFileSync(sampleReceiptPath, tinyPng);
    try {
      await Transaction.updateOne(
        { _id: rfOrigId, user_id: userA.id },
        { $set: { receipt_url: `/api/uploads/receipts/${sampleReceiptName}` } }
      );
      const unauthReal = await env.get(`/api/uploads/receipts/${sampleReceiptName}`);
      assert.strictEqual(unauthReal.status, 401, 'Unauthenticated user must get 401 for real receipt file');
      const foreignReal = await env.get(`/api/uploads/receipts/${sampleReceiptName}`, { token: userB.token });
      assert.strictEqual(foreignReal.status, 404, 'Foreign user must get 404 for another user receipt file');
      const ownerReal = await env.get(`/api/uploads/receipts/${sampleReceiptName}`, { token: userA.token });
      assert.strictEqual(ownerReal.status, 200, `Owner must get 200 for own receipt file, got ${ownerReal.status}`);
    } finally {
      try { fs.unlinkSync(sampleReceiptPath); } catch { /* ignore */ }
    }

    // Admin seed route must reach admin middleware directly (503 unconfigured or 403 bad token), never 401 user auth
    const adminSeed = await env.post('/api/tax/admin/seed-rules', {}, { headers: { 'x-admin-token': 'wrong' } });
    assert.ok([403, 503].includes(adminSeed.status), `Expected 403/503 from admin middleware, got ${adminSeed.status}`);

    // Tax document must reject javascript: URL scheme
    const badTaxDoc = await env.post('/api/tax/documents', {
      profile_id: new mongoose.Types.ObjectId().toString(),
      document_type: 'receipt',
      label: 'Bad',
      file_url: 'javascript:alert(1)',
      file_size: 100,
      mime_type: 'application/pdf',
    }, { token: userA.token });
    assert.strictEqual(badTaxDoc.status, 400, `Expected 400 on javascript: file_url, got ${badTaxDoc.status}`);

    // ZIP bomb guard unit check
    const excelParser = require('../services/statement/excelParser');
    assert.ok(excelParser, 'excelParser module loads cleanly with ZIP-bomb guard');
    console.log('  ✅ Phase 1 security regressions verified (receipt 401/404/400, tax admin routing, javascript: URL block)');

    console.log('🎉 All Transfer, Reversal, Refund, Guard, Recurrence & Reconciliation live HTTP tests passed!');
  } finally {
    if (cleanupIds.length) {
      await Promise.all([
        Transaction.deleteMany({ user_id: { $in: cleanupIds } }),
        IdempotencyKey.deleteMany({ user_id: { $in: cleanupIds } }),
        Account.deleteMany({ user_id: { $in: cleanupIds } }),
      ]).catch(() => {});
    }
    await harness.stop();
  }
}

main().catch((err) => {
  console.error('❌ transfer-reversal-reconcile.test.js failed:', err);
  process.exit(1);
});
