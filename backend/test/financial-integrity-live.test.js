/* —————————————————————————————————————
 * Financial Integrity, Precision, Durable Idempotency & Live Transaction Tests
 *
 * Always runs unit checks (CI-compatible without MongoDB).
 * When MONGO_URI points to a reachable MongoDB replica set (e.g. Atlas or local rs0),
 * executes live multi-document transaction rollback, durable idempotency replay /
 * payload-mismatch / concurrency race, balance reconciliation, and explain() benchmarks.
 * ————————————————————————————————————— */

'use strict';

const assert = require('assert');
const mongoose = require('mongoose');
const {
  toMinorUnits,
  fromMinorUnits,
  roundMoney,
  addMoney,
  subtractMoney,
  sumMoney,
} = require('../utils/money');
const {
  IdempotencyKey,
  hashIdempotencyPayload,
  sanitizeIdempotencyKey,
} = require('../models/IdempotencyKey');
const {
  withMongoTransaction,
  supportsTransactions,
  resetTransactionSupportCache,
} = require('../utils/withTransaction');
const { dedupeTransactions } = require('../utils/transactionIntegrity');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/mycoinwise_test';

function runUnitTests() {
  console.log('🧪 Running Financial Precision & Idempotency Unit Tests...');

  // 1. Exact IEEE 754 drift elimination
  assert.strictEqual(addMoney(0.1, 0.2), 0.3, '0.1 + 0.2 must equal exactly 0.3');
  assert.strictEqual(subtractMoney(100.1, 0.3), 99.8, '100.1 - 0.3 must equal exactly 99.8');
  assert.strictEqual(roundMoney(1.005), 1.01, '1.005 must round half-away-from-zero to 1.01');

  // 2. Zero-decimal currency support (JPY / KRW)
  assert.strictEqual(toMinorUnits(1234.6, 'JPY'), 1235, 'JPY uses 0 decimal minor units');
  assert.strictEqual(fromMinorUnits(1235, 'JPY'), 1235, 'JPY round-trip matches integer');
  assert.strictEqual(addMoney(500, 750, 'KRW'), 1250, 'KRW integer addition');

  // 3. Cumulative drift over 10,000 entries of 0.07
  const tenThousand = Array.from({ length: 10000 }, () => 0.07);
  assert.strictEqual(sumMoney(tenThousand, 'INR'), 700, '10,000 × 0.07 must equal exactly 700.00');

  // 4. Negative minor-unit arithmetic
  assert.strictEqual(subtractMoney(50, 75.25), -25.25, 'negative difference must be exact');
  assert.strictEqual(roundMoney(-1.005), -1.01, 'negative half-away-from-zero rounding');
  assert.strictEqual(toMinorUnits('1.004999999999', 'USD'), 100, 'amount below half-cent must round down');
  assert.strictEqual(toMinorUnits('1.005', 'USD'), 101, 'half-cent rounds away from zero');
  assert.strictEqual(toMinorUnits('-0.005', 'USD'), -1, 'negative half-cent rounds away from zero');
  assert.strictEqual(toMinorUnits('.07', 'USD'), 7);
  assert.strictEqual(toMinorUnits('1e-2', 'USD'), 1);
  assert.throws(() => toMinorUnits('90071992547409.92', 'USD'), RangeError);

  // 5. IdempotencyKey schema indexes
  const indexes = IdempotencyKey.schema.indexes();
  const uniqueIdx = indexes.find(([, opts]) => opts?.name === 'user_scope_idempotency_key_unique');
  const ttlIdx = indexes.find(([, opts]) => opts?.name === 'idempotency_key_ttl');
  assert.ok(uniqueIdx && uniqueIdx[1].unique === true, 'Unique compound index required');
  assert.deepStrictEqual(uniqueIdx[0], { user_id: 1, scope: 1, key: 1 });
  assert.ok(ttlIdx && ttlIdx[1].expireAfterSeconds === 0, 'TTL index on expires_at required');

  // 6. Canonical SHA-256 request fingerprint
  const h1 = hashIdempotencyPayload({ b: 2, a: 1, c: { y: 2, x: 1 } });
  const h2 = hashIdempotencyPayload({ a: 1, c: { x: 1, y: 2 }, b: 2 });
  const h3 = hashIdempotencyPayload({ a: 1, c: { x: 1, y: 99 }, b: 2 });
  assert.strictEqual(h1, h2, 'Canonical hash must be invariant to key order');
  assert.notStrictEqual(h1, h3, 'Canonical hash must change when payload changes');

  // 7. Header sanitization
  assert.strictEqual(sanitizeIdempotencyKey('abc-123.XYZ:1'), 'abc-123.XYZ:1');
  assert.strictEqual(sanitizeIdempotencyKey('bad key with spaces'), null);
  assert.strictEqual(sanitizeIdempotencyKey('$ne'), null);
  assert.strictEqual(sanitizeIdempotencyKey('a'.repeat(129)), null);

  // Distinct persisted entries are both authoritative, even when their
  // visible fields and external reference are identical.
  const sameReference = [
    { _id: '1', type: 'expense', amount: 10, transaction_number: 'ABC' },
    { _id: '2', type: 'expense', amount: 10, transaction_number: 'ABC' },
  ];
  assert.strictEqual(dedupeTransactions(sameReference).length, 2);
  assert.strictEqual(dedupeTransactions([sameReference[0], sameReference[0]]).length, 1);

  console.log('  ✅ All Financial Precision & Idempotency Unit Tests Passed.');
}

async function runLiveReplicaSetTests() {
  console.log('🧪 Attempting Live MongoDB Transaction & Idempotency Integration Tests...');
  try {
    await mongoose.connect(MONGO_URI, { serverSelectionTimeoutMS: 2500 });
  } catch {
    if (process.env.REQUIRE_LIVE_MONGO === 'true') throw new Error('Required MongoDB replica set is unreachable.');
    console.log('⚠️  MongoDB unreachable at configured MONGO_URI. Skipping live transaction/idempotency tests.');
    return;
  }
  if (process.env.NODE_ENV !== 'test' || !/_test$/.test(mongoose.connection.name)) {
    await mongoose.disconnect();
    throw new Error('Live financial tests require NODE_ENV=test and an isolated database ending in _test.');
  }

  const User = require('../models/User');
  const Account = require('../models/Account');
  const Transaction = require('../models/Transaction');

  resetTransactionSupportCache();
  const canTx = await supportsTransactions(true);
  console.log(`  ℹ️  Connected to MongoDB (replica-set transactions supported: ${canTx})`);

  if (!canTx) {
    if (process.env.REQUIRE_LIVE_MONGO === 'true') throw new Error('Required MongoDB replica set does not support transactions.');
    console.log('⚠️  Connected MongoDB is standalone (no replica set). Skipping rollback test.');
    await mongoose.disconnect();
    return;
  }

  const runSuffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  let testUser = null;
  let testAccount = null;

  try {
    // Ensure indexes exist for durable idempotency + cursor queries
    await Promise.all([
      IdempotencyKey.syncIndexes(),
      Transaction.syncIndexes(),
      Account.syncIndexes(),
    ]);

    testUser = await User.create({
      username: `tx_test_${runSuffix}`,
      email: `tx_test_${runSuffix}@example.com`,
      password: 'TestPassword!12345',
      currency: 'INR',
      balance: 1000,
    });

    testAccount = await Account.create({
      user_id: testUser._id,
      name: `Checking-${runSuffix}`,
      type: 'bank',
      currency: 'INR',
      initial_balance: 1000,
      current_balance: 1000,
      is_active: true,
    });

    // ── Live Test 1: Atomic rollback leaves zero partial state ──
    let threw = false;
    try {
      await withMongoTransaction(
        async (session) => {
          await Transaction.create(
            [
              {
                user_id: testUser._id,
                account_id: testAccount._id,
                type: 'expense',
                category: 'RollbackTest',
                amount: 250,
                currency: 'INR',
                date: new Date(),
              },
            ],
            { session }
          );
          await User.updateOne(
            { _id: testUser._id },
            { $inc: { balance: -250 } },
            { session }
          );
          // Simulated crash/failure before account update commits
          throw new Error('SIMULATED_FAILURE_BEFORE_ACCOUNT_UPDATE');
        },
        { allowStandaloneFallback: false }
      );
    } catch (err) {
      threw = /SIMULATED_FAILURE_BEFORE_ACCOUNT_UPDATE/.test(err.message);
    }

    assert.ok(threw, 'Expected simulated failure to propagate');
    const afterRollbackUser = await User.findById(testUser._id).lean();
    const afterRollbackTxCount = await Transaction.countDocuments({ user_id: testUser._id });
    assert.strictEqual(afterRollbackUser.balance, 1000, 'User balance MUST roll back to 1000');
    assert.strictEqual(afterRollbackTxCount, 0, 'Transaction MUST roll back (0 docs)');
    console.log('  ✅ Live Test 1: Multi-document transaction rollback verified (zero partial state)');

    // A reservation inserted inside an aborted financial transaction must not
    // survive and block a later retry.
    const abortedKey = `aborted-${runSuffix}`;
    await assert.rejects(withMongoTransaction(async (session) => {
      await IdempotencyKey.create([{ user_id: testUser._id, scope: 'POST:/api/transactions', key: abortedKey, request_hash: 'test', status: 'processing' }], { session });
      await Transaction.create([{ user_id: testUser._id, account_id: testAccount._id, type: 'expense', category: 'Interrupted', amount: 10, currency: 'INR', date: new Date() }], { session });
      throw new Error('SIMULATED_ABORT_AFTER_RESERVATION');
    }), /SIMULATED_ABORT_AFTER_RESERVATION/);
    assert.strictEqual(await IdempotencyKey.countDocuments({ user_id: testUser._id, key: abortedKey }), 0);
    assert.strictEqual(await Transaction.countDocuments({ user_id: testUser._id }), 0);
    console.log('  ✅ Live Test 1b: Aborted reservation and financial write both rolled back');

    // ── Live Test 2: Atomic commit + durable IdempotencyKey ──
    const idempKey = `idem-${runSuffix}`;
    const reqHash = hashIdempotencyPayload({ amount: 125.5, category: 'Salary', type: 'income' });

    const runIdempotentCommit = async (key, hash) => {
      try {
        const reserved = await IdempotencyKey.create({
          user_id: testUser._id,
          scope: 'POST:/api/transactions',
          key,
          request_hash: hash,
          status: 'processing',
        });
        await withMongoTransaction(
          async (session) => {
            await Transaction.create(
              [
                {
                  user_id: testUser._id,
                  account_id: testAccount._id,
                  type: 'income',
                  category: 'Salary',
                  amount: 125.5,
                  currency: 'INR',
                  date: new Date(),
                },
              ],
              { session }
            );
            await User.updateOne({ _id: testUser._id }, { $inc: { balance: 125.5 } }, { session });
            await Account.updateOne({ _id: testAccount._id }, { $inc: { current_balance: 125.5 } }, { session });
            await IdempotencyKey.updateOne(
              { _id: reserved._id },
              { $set: { status: 'completed', status_code: 201, response_body: { ok: true, amount: 125.5 } } },
              { session }
            );
          },
          { allowStandaloneFallback: false }
        );
        return 'CREATED';
      } catch (err) {
        if (err?.code === 11000) {
          const existing = await IdempotencyKey.findOne({
            user_id: testUser._id,
            scope: 'POST:/api/transactions',
            key,
          }).lean();
          if (existing && existing.request_hash !== hash) return 'HASH_MISMATCH';
          if (existing && existing.status === 'completed') return 'REPLAY';
          return 'CONFLICT';
        }
        throw err;
      }
    };

    // Concurrent race: 5 simultaneous requests with the SAME idempotency key
    const raceResults = await Promise.all(
      Array.from({ length: 5 }, () => runIdempotentCommit(idempKey, reqHash))
    );
    const createdCount = raceResults.filter((r) => r === 'CREATED').length;
    assert.strictEqual(createdCount, 1, `Expected exactly 1 CREATED in race, got ${raceResults.join(',')}`);
    assert.strictEqual(await runIdempotentCommit(idempKey, reqHash), 'REPLAY', 'Subsequent retry must REPLAY');
    assert.strictEqual(
      await runIdempotentCommit(idempKey, hashIdempotencyPayload({ amount: 999 })),
      'HASH_MISMATCH',
      'Reusing key with different payload must fail HASH_MISMATCH'
    );

    const afterCommitUser = await User.findById(testUser._id).lean();
    const afterCommitAcc = await Account.findById(testAccount._id).lean();
    const txCount = await Transaction.countDocuments({ user_id: testUser._id });
    assert.strictEqual(txCount, 1, 'Exactly 1 transaction persisted despite 5 concurrent requests + replay');
    assert.strictEqual(afterCommitUser.balance, 1125.5, 'User balance incremented exactly once');
    assert.strictEqual(afterCommitAcc.current_balance, 1125.5, 'Account balance incremented exactly once');
    console.log('  ✅ Live Test 2: Durable DB idempotency (5× concurrent race + replay + payload mismatch) verified');

    // ── Live Test 3: Explain executionStats on cursor index ──
    const synthetic = [];
    const baseMs = Date.now() - 365 * 24 * 3600 * 1000;
    for (let i = 0; i < 1000; i += 1) {
      synthetic.push({
        user_id: testUser._id,
        account_id: testAccount._id,
        type: i % 3 === 0 ? 'income' : 'expense',
        category: i % 2 === 0 ? 'Food' : 'Transport',
        amount: 0.07,
        currency: 'INR',
        date: new Date(baseMs + i * 3600 * 1000),
      });
    }
    await Transaction.insertMany(synthetic, { ordered: false });

    const explain = await Transaction.find({ user_id: testUser._id, is_deleted: { $ne: true } })
      .sort({ date: -1, _id: -1 })
      .limit(50)
      .explain('executionStats');
    const stats = explain.executionStats || explain;
    const winningStage = JSON.stringify(explain.queryPlanner?.winningPlan || {});
    assert.ok(winningStage.includes('IXSCAN'), `Expected IXSCAN, got ${winningStage}`);
    console.log(
      `  ✅ Live Test 3: 1,001-tx cursor query explain — stage=IXSCAN, docsExamined=${stats.totalDocsExamined}, keysExamined=${stats.totalKeysExamined}, execMs=${stats.executionTimeMillis}ms`
    );

    // ── Live Test 4: Minor-unit reconciliation check on 1,000 × 0.07 ──
    const foodTxs = await Transaction.find({ user_id: testUser._id, amount: 0.07 }).select('amount').lean();
    assert.strictEqual(sumMoney(foodTxs.map((t) => t.amount), 'INR'), 70, 'DB-backed sum of 1,000 × 0.07 must equal exactly 70');
    console.log('  ✅ Live Test 4: Minor-unit DB reconciliation (1,000 × 0.07 === 70.00) verified');
  } finally {
    if (testUser) {
      await Promise.all([
        Transaction.deleteMany({ user_id: testUser._id }),
        IdempotencyKey.deleteMany({ user_id: testUser._id }),
        Account.deleteMany({ user_id: testUser._id }),
        User.deleteOne({ _id: testUser._id }),
      ]).catch(() => {});
    }
    await mongoose.disconnect();
  }
}

async function main() {
  runUnitTests();
  if (mongoose.connection.readyState !== 1) {
    let ranWithoutSession = false;
    await assert.rejects(
      withMongoTransaction(async () => { ranWithoutSession = true; }),
      /does not support multi-document transactions/
    );
    assert.strictEqual(ranWithoutSession, false, 'financial work must not run without a transaction');
  }
  await runLiveReplicaSetTests();
}

main().catch((err) => {
  console.error('❌ financial-integrity-live.test.js failed:', err);
  process.exit(1);
});
