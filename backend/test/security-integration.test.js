/**
 * Security integration tests — live HTTP against the real server.
 *
 * These prove the security fixes from the audit and would FAIL if the fix were
 * reverted. Unlike `request-sanitize.test.js` (pure unit), every test here goes
 * through the full mounted middleware stack and real database documents.
 *
 * Requires a reachable MongoDB; skips cleanly (exit 0) without one, matching the
 * convention in `auth-middleware.test.js`.
 *
 * Run standalone:
 *   node backend/test/security-integration.test.js
 * Run with the query sanitization probe (needs the opt-in echo route):
 *   HARNESS_DIAGNOSTIC_ECHO=true node backend/test/security-integration.test.js
 *
 * NOTE: the harness boots the server with NODE_ENV=test, and the app deliberately
 * RELAXES rate limits outside production (e.g. authLimiter 1000 vs 10). Rate
 * limiting therefore cannot be exercised type-2 here; see the RATE-LIMIT section
 * at the bottom for what is asserted instead and what remains UNVERIFIED.
 */

const assert = require('assert');
const crypto = require('crypto');

let passed = 0;
let failed = 0;
const failures = [];

/**
 * Run one named async test.
 *
 * @param {string} name Test name.
 * @param {() => Promise<void>} fn Test body.
 */
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, message: err.message });
    console.error(`  ❌ ${name}\n     ${err.message}`);
  }
}

/** @returns {Promise<boolean>} True when MongoDB is reachable. */
async function mongoReachable() {
  try {
    const { config } = require('../config/env');
    const mongoose = require('mongoose');
    await mongoose.connect(config.MONGO_URI, { serverSelectionTimeoutMS: 4000 });
    await mongoose.disconnect();
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (!(await mongoReachable())) {
    if (process.env.REQUIRE_LIVE_MONGO === 'true') throw new Error('Required MongoDB security integration tests cannot run.');
    console.log('⚠️  MongoDB unreachable — skipping security integration tests (exit 0).');
    process.exit(0);
  }

  const harness = require('./helpers/integrationHarness');
  console.log('🧪 Security Integration Tests (live HTTP)');

  let h;
  try {
    h = await harness.start();
    const topology = await h.mongoose.connection.db.admin().command({ hello: 1 });
    const supportsTransactions = Boolean(topology.setName || topology.msg === 'isdbgrid');

    await test('logout immediately revokes a previously authenticated session', async () => {
      const user = await h.createUser();
      const token = await h.tokenFor(user.id);
      assert.strictEqual((await h.get('/api/auth/me', { token })).status, 200);
      assert.strictEqual((await h.post('/api/auth/logout', {}, { token })).status, 200);
      assert.strictEqual((await h.get('/api/auth/me', { token })).status, 401);
    });

    await test('a recently deleted session cannot be recreated by its token', async () => {
      const user = await h.createUser();
      assert.strictEqual((await h.get('/api/auth/me', { token: user.token })).status, 200);
      await h.Session.deleteMany({ user_id: user.id });
      assert.strictEqual((await h.get('/api/auth/me', { token: user.token })).status, 401);
      assert.strictEqual(await h.Session.countDocuments({ user_id: user.id }), 0);
    });

    await test('disabling an account invalidates an existing session immediately', async () => {
      const user = await h.createUser();
      assert.strictEqual((await h.get('/api/auth/me', { token: user.token })).status, 200);
      await h.User.updateOne({ _id: user.id }, { $set: { is_active: false } });
      assert.strictEqual((await h.get('/api/auth/me', { token: user.token })).status, 401);
    });

    // ── P1-03: NoSQL sanitization, live through the mounted middleware ───────
    // The harness passes ENABLE_DIAGNOSTIC_ECHO through to the child server.
    // HARNESS_DIAGNOSTIC_ECHO is kept as an alias for running the file directly.
    if (process.env.ENABLE_DIAGNOSTIC_ECHO === 'true' || process.env.HARNESS_DIAGNOSTIC_ECHO === 'true') {
      await test('P1-03 live: bare $where is stripped before the handler sees it', async () => {
        const res = await h.get('/api/__diagnostic/echo-query?name=ok&%24where=' + encodeURIComponent('sleep(1)'));
        assert.strictEqual(res.status, 200, `expected 200, got ${res.status}`);
        assert.strictEqual(res.body.query.$where, undefined, '$where must be stripped');
        assert.strictEqual(res.body.query.name, 'ok', 'legitimate params must survive');
      });

      await test('P1-03 live: $ne operator keys are stripped', async () => {
        const res = await h.get('/api/__diagnostic/echo-query?%24ne=1&keep=yes');
        assert.strictEqual(res.body.query.$ne, undefined, '$ne must be stripped');
        assert.strictEqual(res.body.query.keep, 'yes');
      });

      await test('P1-03 live: bracket notation stays a literal key, not an operator object', async () => {
        const res = await h.get('/api/__diagnostic/echo-query?amount%5B%24gt%5D=0');
        // Express 5's parser yields the flat literal string key "amount[$gt]";
        // it must NOT become { amount: { $gt: 0 } }.
        assert.strictEqual(typeof res.body.query['amount[$gt]'], 'string');
        assert.strictEqual(res.body.query.amount, undefined, 'must not nest into an operator object');
      });
    }

    await test('P1-03 live: injection attempts do not 500 and are logged with a request id', async () => {
      const res = await h.get('/api/transactions/%24where');
      assert.ok([400, 401, 403, 404].includes(res.status), `expected a 4xx, got ${res.status}`);
      assert.ok(res.headers['x-request-id'], 'response must carry X-Request-ID');
    });

    // ── P5-14: JWT claims cannot shadow server-derived values ────────────────
    await test('P5-14: forged household_id claim does not override the server-resolved household', async () => {
      // Two unrelated households.
      const userA = await h.createUser();
      const outsider = await h.createUser();

      // Forge a token for A that CLAIMS to be in the outsider's household.
      const forged = await h.tokenFor(userA.id, { household_id: outsider.householdId });

      // Switching to the outsider must still be refused: a household-scoped check
      // that trusted the claim would allow it.
      const res = await h.post(`/api/users/${outsider.id}/switch`, { password: outsider.password }, { token: forged });
      assert.strictEqual(
        res.status, 403,
        `forged household claim must not grant cross-household access (got ${res.status})`
      );
    });

    // ── P5-11: switch requires the target's password ─────────────────────────
    await test('P5-11: switching to another user without a password is rejected', async () => {
      const owner = await h.createUser();
      const member = await h.createUser({ householdId: owner.id });

      const res = await h.post(`/api/users/${member.id}/switch`, {}, { token: owner.token });
      assert.ok(
        [400, 401].includes(res.status),
        `expected 400/401 when no password is supplied, got ${res.status}`
      );
      assert.ok(!res.body.token, 'no token may be issued');
    });

    await test('P5-11: switching to another user with a WRONG password is rejected', async () => {
      const owner = await h.createUser();
      const member = await h.createUser({ householdId: owner.id });

      const res = await h.post(`/api/users/${member.id}/switch`, { password: 'DefinitelyWrong123!' }, { token: owner.token });
      assert.ok([400, 401].includes(res.status), `expected 400/401, got ${res.status}`);
      assert.ok(!res.body.token, 'no token may be issued');
    });

    await test('P5-11: switching to another user with the CORRECT password succeeds', async () => {
      const owner = await h.createUser();
      const member = await h.createUser({ householdId: owner.id });

      const res = await h.post(`/api/users/${member.id}/switch`, { password: member.password }, { token: owner.token });
      assert.strictEqual(res.status, 200, `expected 200, got ${res.status}: ${res.raw}`);
      assert.ok(res.body.token, 'a token must be issued for a valid switch');
      assert.strictEqual(String(res.body.user.id), member.id, 'the switched user must be the target');
    });

    await test('P5-11: self-switch (Revert) still works WITHOUT a password', async () => {
      const user = await h.createUser();
      const res = await h.post(`/api/users/${user.id}/switch`, {}, { token: user.token });
      assert.strictEqual(res.status, 200, `self-switch must not require a password, got ${res.status}: ${res.raw}`);
      assert.ok(res.body.token, 'a token must be issued');
    });

    // ── P5-12: delete is strictly self-scoped ───────────────────────────────
    await test('P5-12: a user cannot delete another unrelated user', async () => {
      const victim = await h.createUser();
      const attacker = await h.createUser();

      const res = await h.del(`/api/users/${victim.id}`, { token: attacker.token });
      assert.ok([403, 404].includes(res.status), `expected 403/404, got ${res.status}`);

      const stillThere = await h.User.findById(victim.id).lean();
      assert.ok(stillThere, 'the victim account must still exist');
    });

    await test('P5-12: a household member cannot delete the household ROOT account', async () => {
      const root = await h.createUser();
      const member = await h.createUser({ householdId: root.id });

      const res = await h.del(`/api/users/${root.id}`, { token: member.token });
      assert.ok([403, 404].includes(res.status), `member must not delete the root, got ${res.status}`);

      const stillThere = await h.User.findById(root.id).lean();
      assert.ok(stillThere, 'the root account must still exist');
    });

    await test('P5-12: a user CAN delete their own account', async () => {
      const self = await h.createUser();
      const res = await h.del(`/api/users/${self.id}`, { token: self.token });
      assert.strictEqual(res.status, 200, `self-delete must succeed, got ${res.status}: ${res.raw}`);

      const gone = await h.User.findById(self.id).lean();
      assert.strictEqual(gone, null, 'the account must be removed');
    });

    await test('P5-12: a household ROOT CAN delete a child profile in their household', async () => {
      const root = await h.createUser();
      const child = await h.createUser({ householdId: root.id });

      const res = await h.del(`/api/users/${child.id}`, { token: root.token });
      assert.strictEqual(res.status, 200, `root deleting child must succeed, got ${res.status}: ${res.raw}`);

      const childGone = await h.User.findById(child.id).lean();
      assert.strictEqual(childGone, null, 'the child account must be removed');

      const rootStillThere = await h.User.findById(root.id).lean();
      assert.ok(rootStillThere, 'the root account must still exist');
    });

    await test('Security: POST /api/security/verify-password verifies password correctly', async () => {
      const user = await h.createUser({ password: 'VerifyPassword123!' });

      const wrongRes = await h.post('/api/security/verify-password', { password: 'WrongPassword!' }, { token: user.token });
      assert.strictEqual(wrongRes.status, 401, 'wrong password must be rejected with 401');

      const rightRes = await h.post('/api/security/verify-password', { password: 'VerifyPassword123!' }, { token: user.token });
      assert.strictEqual(rightRes.status, 200, 'correct password must be verified with 200');
      assert.strictEqual(rightRes.body.verified, true);
    });

    // ── P5-13: cross-tenant Account writes ──────────────────────────────────
    await test('P5-13: a transaction cannot reference another user\'s account', async () => {
      const victim = await h.createUser();
      const attacker = await h.createUser();

      const Account = require('../models/Account');
      const victimAccount = await Account.create({
        user_id: victim.id,
        name: 'Victim account',
        type: 'bank',
        initial_balance: 1000,
        current_balance: 1000,
        currency: 'USD',
      });

      // Attempt to create a transaction against the victim's account.
      const res = await h.post('/api/transactions', {
        type: 'income',
        category: 'Salary',
        amount: 999999,
        date: new Date().toISOString(),
        account_id: String(victimAccount._id),
      }, { token: attacker.token });

      assert.ok([400, 403, 404].includes(res.status), `cross-tenant account must be rejected, got ${res.status}: ${res.raw}`);

      const after = await Account.findById(victimAccount._id).lean();
      assert.strictEqual(after.current_balance, 1000, 'victim balance must be unchanged');
    });

    await test('P5-13: bulk-delete cannot touch another user\'s transactions or balances', async () => {
      const victim = await h.createUser();
      const attacker = await h.createUser();

      const Account = require('../models/Account');
      const Transaction = require('../models/Transaction');

      const victimAccount = await Account.create({
        user_id: victim.id,
        name: 'Victim account',
        type: 'bank',
        initial_balance: 500,
        current_balance: 500,
        currency: 'USD',
      });
      const victimTx = await Transaction.create({
        user_id: victim.id,
        type: 'income',
        category: 'Salary',
        amount: 500,
        date: new Date(),
        account_id: victimAccount._id,
      });

      const res = await h.post('/api/transactions/bulk-delete', { ids: [String(victimTx._id)] }, { token: attacker.token });
      assert.ok([200, 400, 404].includes(res.status), `unexpected status ${res.status}`);

      const txAfter = await Transaction.findById(victimTx._id).lean();
      assert.notStrictEqual(txAfter.is_deleted, true, 'victim transaction must NOT be soft-deleted');
    });

    // ── P3-06: TaxTag is scoped by user ─────────────────────────────────────
    await test('P3-06: tagging a foreign transaction is rejected', async () => {
      const victim = await h.createUser();
      const attacker = await h.createUser();

      const Account = require('../models/Account');
      const Transaction = require('../models/Transaction');
      const TaxProfile = require('../models/TaxProfile');

      const victimAccount = await Account.create({
        user_id: victim.id, name: 'V', type: 'bank', initial_balance: 0, current_balance: 0, currency: 'USD',
      });
      const victimTx = await Transaction.create({
        user_id: victim.id, type: 'expense', category: 'Medical', amount: 100,
        date: new Date(), account_id: victimAccount._id,
      });
      await TaxProfile.create({
        user_id: attacker.id,
        name: 'Harness profile',
        jurisdiction: 'US',
        filing_status: 'single',
        fiscal_year: new Date().getFullYear(),
        currency: 'USD',
      });

      const res = await h.post('/api/tax/tag', {
        transaction_id: String(victimTx._id),
        treatment: 'deductible',
      }, { token: attacker.token });

      assert.ok(res.status >= 400, `tagging a foreign transaction must fail, got ${res.status}: ${res.raw}`);
    });

    await test('statement import rejects foreign accounts and keeps distinct same-amount rows', async () => {
      const owner = await h.createUser();
      const other = await h.createUser();
      const Account = require('../models/Account');
      const Transaction = require('../models/Transaction');
      const ownAccount = await Account.create({
        user_id: owner.id, name: 'Own import account', type: 'bank', currency: 'USD',
      });
      const foreignAccount = await Account.create({
        user_id: other.id, name: 'Foreign import account', type: 'bank', currency: 'USD',
      });
      const base = {
        type: 'expense', category: 'Food', amount: 12.5,
        merchant: 'Cafe', date: '2026-01-15', currency: 'USD',
      };
      const response = await h.post('/api/transactions/statement/import', {
        transactions: [
          { ...base, account_id: String(ownAccount._id), import_fingerprint: `own-a-${owner.id}` },
          { ...base, account_id: String(ownAccount._id), import_fingerprint: `own-b-${owner.id}` },
          { ...base, account_id: String(foreignAccount._id), import_fingerprint: `foreign-${owner.id}` },
        ],
      }, { token: owner.token });
      assert.strictEqual(response.status, 201, response.raw);
      assert.strictEqual(response.body.created, 2, response.raw);
      assert.strictEqual(response.body.skipped, 1, response.raw);
      assert.strictEqual(await Transaction.countDocuments({ user_id: owner.id, account_id: ownAccount._id }), 2);
      assert.strictEqual(await Transaction.countDocuments({ user_id: owner.id, account_id: foreignAccount._id }), 0);
    });

    await test('concurrent statement imports commit each fingerprint once with reconciled balances', async () => {
      const user = await h.createUser();
      const Account = require('../models/Account');
      const Transaction = require('../models/Transaction');
      const account = await Account.create({ user_id: user.id, name: 'Concurrent import', type: 'bank', currency: 'USD', initial_balance: 100, current_balance: 100 });
      const row = { type: 'expense', category: 'Food', amount: 12.5, date: '2026-01-15', currency: 'USD', account_id: String(account._id), import_fingerprint: `race-${user.id}` };
      const responses = await Promise.all(Array.from({ length: 4 }, () => h.post('/api/transactions/statement/import', { transactions: [row] }, { token: user.token })));
      assert.ok(responses.every((response) => response.status < 300), responses.map((response) => response.raw).join('\n'));
      assert.strictEqual(await Transaction.countDocuments({ user_id: user.id, import_fingerprint: row.import_fingerprint }), 1);
      assert.strictEqual((await Account.findById(account._id).lean()).current_balance, 87.5);
      assert.strictEqual((await h.User.findById(user.id).lean()).balance, -12.5);
    });

    await test('identical statement rows persist separately and exact reimport does not repeat them', async () => {
      const user = await h.createUser();
      const Transaction = require('../models/Transaction');
      const csv = 'Date,Description,Amount,Type\n2026-01-15,Cafe,12.50,Debit\n2026-01-15,Cafe,12.50,Debit\n';
      const preview = await h.post('/api/transactions/statement/preview', { content: csv, filename: 'statement.csv' }, { token: user.token });
      assert.strictEqual(preview.status, 200, preview.raw);
      const rows = preview.body.transactions;
      assert.strictEqual(rows.length, 2);
      assert.notStrictEqual(rows[0].import_fingerprint, rows[1].import_fingerprint);
      const first = await h.post('/api/transactions/statement/import', { transactions: rows }, { token: user.token });
      assert.strictEqual(first.body.created, 2, first.raw);
      const retry = await h.post('/api/transactions/statement/import', { transactions: rows }, { token: user.token });
      assert.strictEqual(retry.body.created, 0, retry.raw);
      assert.strictEqual(await Transaction.countDocuments({ user_id: user.id }), 2);
    });

    await test('transaction idempotency replays the original result and rejects changed optional fields', async () => {
      const user = await h.createUser();
      const Transaction = require('../models/Transaction');
      const IdempotencyKey = require('../models/IdempotencyKey').IdempotencyKey;
      const key = `create-${user.id}`;
      const payload = { type: 'expense', category: 'Food', amount: 12.5, currency: 'USD', note: 'original', tags: ['one'] };
      const opts = { token: user.token, headers: { 'Idempotency-Key': key } };
      const first = await h.post('/api/transactions', payload, opts);
      assert.strictEqual(first.status, 201, first.raw);
      const replay = await h.post('/api/transactions', payload, opts);
      assert.strictEqual(replay.status, 201, replay.raw);
      assert.strictEqual(replay.body.idempotentReplay, true);
      assert.strictEqual(String(replay.body.transaction._id), String(first.body.transaction._id));
      const changed = await h.post('/api/transactions', { ...payload, tags: ['two'] }, opts);
      assert.strictEqual(changed.status, 422, changed.raw);
      assert.strictEqual(await Transaction.countDocuments({ user_id: user.id }), 1);
      assert.strictEqual((await IdempotencyKey.findOne({ user_id: user.id, key }).lean()).status, 'completed');
      const status = await h.get(`/api/transactions/operation-status/${key}`, { token: user.token });
      assert.strictEqual(status.status, 200, status.raw);
      assert.strictEqual(status.body.status, 'completed');
      assert.strictEqual(String(status.body.result.transaction._id), String(first.body.transaction._id));
      const other = await h.createUser();
      const foreign = await h.get(`/api/transactions/operation-status/${key}`, { token: other.token });
      assert.strictEqual(foreign.status, 404, foreign.raw);
    });

    await test('concurrent transaction creates with the same key persist once', async () => {
      const user = await h.createUser();
      const Transaction = require('../models/Transaction');
      const key = `concurrent-create-${user.id}`;
      const payload = { type: 'income', category: 'Salary', amount: 25, currency: 'USD', date: '2026-01-15' };
      const options = { token: user.token, headers: { 'Idempotency-Key': key } };
      const responses = await Promise.all(Array.from({ length: 4 }, () => h.post('/api/transactions', payload, options)));
      assert.ok(responses.every((r) => [201, 409].includes(r.status)), responses.map((r) => r.raw).join('\n'));
      const replay = await h.post('/api/transactions', payload, options);
      assert.strictEqual(replay.status, 201, replay.raw);
      assert.strictEqual(replay.body.idempotentReplay, true);
      assert.strictEqual(await Transaction.countDocuments({ user_id: user.id }), 1);
      assert.strictEqual((await h.User.findById(user.id).lean()).balance, 25);
    });

    await test('auth balance reconciliation does not overwrite concurrent ledger mutations', async () => {
      const user = await h.createUser();
      const payload = { type: 'income', category: 'Salary', amount: 0.1, currency: 'USD', date: '2026-01-15' };
      const requests = [h.get('/api/auth/me', { token: user.token })];
      for (let i = 0; i < 10; i += 1) {
        requests.push(h.post('/api/transactions', payload, { token: user.token, headers: { 'Idempotency-Key': `reconcile-${user.id}-${i}` } }));
      }
      const responses = await Promise.all(requests);
      assert.ok(responses.every((r) => r.status < 300), responses.map((r) => r.raw).join('\n'));
      const deadline = Date.now() + 5000;
      let stored;
      do {
        stored = await h.User.findById(user.id).select('+ledger_revision balance').lean();
        if (stored.ledger_revision >= 1) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      } while (Date.now() < deadline);
      assert.ok(stored.ledger_revision >= 1, 'background reconciliation did not complete');
      assert.strictEqual(Number(stored.balance.toFixed(2)), 1, 'ten 0.10 credits must reconcile to 1.00');
    });

    await test('concurrent recurring processing creates one occurrence and reconciles balances', async () => {
      const user = await h.createUser();
      const Account = require('../models/Account');
      const Transaction = require('../models/Transaction');
      const account = await Account.create({ user_id: user.id, name: 'Recurring test', type: 'bank', currency: 'USD', initial_balance: 100, current_balance: 90 });
      const yesterday = new Date(Date.now() - 86400000);
      const end = new Date(Date.now() + 3600000);
      await Transaction.create({ user_id: user.id, account_id: account._id, type: 'expense', category: 'Food', amount: 10, currency: 'USD', date: yesterday, is_recurring: true, recurrence_interval: 'daily', recurrence_ends_at: end });
      const responses = await Promise.all(Array.from({ length: 3 }, () => h.post('/api/transactions/process-recurring', {}, { token: user.token })));
      assert.ok(responses.every((response) => response.status === 200), responses.map((response) => response.raw).join('\n'));
      assert.strictEqual(await Transaction.countDocuments({ user_id: user.id }), 2);
      assert.strictEqual((await Account.findById(account._id).lean()).current_balance, 80);
      assert.strictEqual((await h.User.findById(user.id).lean()).balance, -20);
    });

    // ── P3-05: enum validation returns 400, not 500 ─────────────────────────
    await test('P3-05: invalid payment_method returns 400 (not 500)', async () => {
      const user = await h.createUser();
      const res = await h.post('/api/transactions', {
        type: 'expense',
        category: 'Food',
        amount: 10,
        date: new Date().toISOString(),
        payment_method: 'cryptocurrency',
      }, { token: user.token });

      assert.strictEqual(res.status, 400, `expected 400, got ${res.status}: ${res.raw}`);
    });

    await test('P3-05: invalid recurrence_interval returns 400 (not 500)', async () => {
      const user = await h.createUser();
      const res = await h.post('/api/transactions', {
        type: 'expense',
        category: 'Food',
        amount: 10,
        date: new Date().toISOString(),
        recurrence_interval: 'hourly',
      }, { token: user.token });

      assert.strictEqual(res.status, 400, `expected 400, got ${res.status}: ${res.raw}`);
    });

    // ── P3-01: every Event.type value is accepted by the route AND the model ─
    const EVENT_TYPES = ['bill', 'income', 'expense', 'reminder', 'payment', 'meeting', 'other', 'general'];
    for (const type of EVENT_TYPES) {
      await test(`P3-01: POST /api/events accepts type="${type}"`, async () => {
        const user = await h.createUser();
        const res = await h.post('/api/events', {
          title: `Harness ${type}`,
          date: new Date().toISOString(),
          type,
        }, { token: user.token });

        assert.ok(
          [200, 201].includes(res.status),
          `type "${type}" must be accepted (route+model must agree), got ${res.status}: ${res.raw}`
        );
      });
    }

    await test('P3-01: PUT /api/events accepts a changed type (expense)', async () => {
      const user = await h.createUser();
      const created = await h.post('/api/events', {
        title: 'Harness put', date: new Date().toISOString(), type: 'bill',
      }, { token: user.token });
      assert.ok([200, 201].includes(created.status), `setup failed: ${created.raw}`);

      const eventId = created.body.event?.id || created.body.event?._id || created.body.id;
      assert.ok(eventId, `could not read created event id from ${created.raw}`);

      const res = await h.put(`/api/events/${eventId}`, { type: 'expense' }, { token: user.token });
      assert.ok([200, 201].includes(res.status), `PUT with type=expense must succeed, got ${res.status}: ${res.raw}`);
    });

    // ── P3-02: wealth sale fields persist on PUT ────────────────────────────
    await test('P3-02: PUT /api/wealth/items/:id persists sold_at, sale_price, sale_fees', async () => {
      const user = await h.createUser();

      const created = await h.post('/api/wealth/items', {
        name: 'Harness stock',
        asset_class: 'liquid_asset',
        base_value: 1000,
        acquisition_date: new Date('2026-01-01T00:00:00.000Z').toISOString(),
      }, { token: user.token });
      assert.ok([200, 201].includes(created.status), `setup failed: ${created.raw}`);

      // POST /api/wealth/items returns the created item document itself.
      const itemId = created.body.item?.id
        || created.body.item?._id
        || created.body._id
        || created.body.id;
      assert.ok(itemId, `could not read created item id from ${created.raw}`);

      const soldAt = new Date('2026-03-15T00:00:00.000Z').toISOString();
      const putRes = await h.put(`/api/wealth/items/${itemId}`, {
        sold_at: soldAt,
        sale_price: 1500,
        sale_fees: 25,
      }, { token: user.token });
      assert.ok([200, 201].includes(putRes.status), `PUT failed: ${putRes.raw}`);

      // Re-fetch and assert persistence.
      const fetched = await h.get('/api/wealth/items', { token: user.token });
      assert.strictEqual(fetched.status, 200, `list failed: ${fetched.raw}`);
      const list = Array.isArray(fetched.body)
        ? fetched.body
        : (fetched.body.items || fetched.body.wealthItems || []);
      const item = list.find((x) => String(x.id || x._id) === String(itemId));
      assert.ok(item, 'item must appear in the list');

      assert.ok(item.sold_at, `sold_at must persist, got ${JSON.stringify(item.sold_at)}`);
      assert.strictEqual(Number(item.sale_price), 1500, 'sale_price must persist');
      assert.strictEqual(Number(item.sale_fees), 25, 'sale_fees must persist');
    });

    // ── P3-04: legacy rows without is_deleted are still listed ──────────────
    await test('P3-04: a legacy transaction with NO is_deleted field is still listed', async () => {
      const user = await h.createUser();
      const Transaction = require('../models/Transaction');

      // Insert directly, bypassing the schema default, to simulate a pre-field row.
      const legacyId = new (require('mongoose').Types.ObjectId)();
      await Transaction.collection.insertOne({
        _id: legacyId,
        user_id: new (require('mongoose').Types.ObjectId)(user.id),
        type: 'expense',
        category: 'Legacy',
        amount: 42,
        date: new Date(),
        currency: 'USD',
        created_at: new Date(),
        updated_at: new Date(),
      });

      const res = await h.get(`/api/transactions/${user.id}`, { token: user.token });
      assert.strictEqual(res.status, 200, `list failed: ${res.raw}`);
      // The cursor-paginated listing returns { items, nextCursor, hasMore }.
      const items = Array.isArray(res.body) ? res.body : (res.body.items || res.body.transactions || []);
      const found = items.some((t) => String(t.id || t._id) === String(legacyId));
      assert.ok(found, 'a row with no is_deleted field must NOT be hidden by the listing filter');
    });

    // ── REGRESSION: balance must not collapse to 0 ─────────────────────────
    await test('REGRESSION: syncUserBalance reflects real income (was forced to 0 by a missing date projection)', async () => {
      const user = await h.createUser();
      const Account = require('../models/Account');
      const Transaction = require('../models/Transaction');

      const account = await Account.create({
        user_id: user.id, name: 'Balance acct', type: 'bank',
        initial_balance: 0, current_balance: 0, currency: 'USD',
      });

      await Transaction.create([
        {
          user_id: user.id, type: 'income', category: 'Salary', amount: 2500,
          currency: 'USD', date: new Date('2026-01-10'), account_id: account._id,
        },
        {
          user_id: user.id, type: 'expense', category: 'Rent', amount: 400,
          currency: 'USD', date: new Date('2026-01-12'), account_id: account._id,
        },
      ]);

      const TransactionsRoute = require('../routes/transactions');
      const balance = await TransactionsRoute.syncUserBalance(user.id);

      assert.strictEqual(
        Number(balance), 2100,
        `expected 2500 - 400 = 2100; got ${balance}. ` +
        'A result of 0 means every row was dropped as "future-dated" because `date` was not projected.'
      );

      const persisted = await h.User.findById(user.id).select('balance').lean();
      assert.strictEqual(Number(persisted.balance), 2100, 'the canonical balance must be persisted');
    });

    await test('REGRESSION: isFutureTransaction does not treat a missing date as future', () => {
      const { isFutureTransaction, dedupeTransactions } = require('../utils/transactionIntegrity');
      assert.strictEqual(isFutureTransaction(undefined), false, 'undefined must NOT be future');
      assert.strictEqual(isFutureTransaction(null), false, 'null must NOT be future');
      assert.strictEqual(isFutureTransaction('not-a-date'), false, 'an invalid date must NOT be future');
      assert.strictEqual(isFutureTransaction(new Date(Date.now() + 5 * 864e5)), true, 'a real future date MUST be future');
      assert.strictEqual(dedupeTransactions([{ type: 'income', amount: 5 }]).length, 1, 'a row without a date must survive dedupe');
    });

    await test('failed backup restore rolls back prior records', async () => {
      const owner = await h.createUser();
      const other = await h.createUser();
      const Transaction = require('../models/Transaction');
      const fields = { type: 'income', category: 'Salary', amount: 100, currency: 'USD', date: new Date() };
      const original = await Transaction.create({ ...fields, user_id: owner.id });
      const collision = await Transaction.create({ ...fields, user_id: other.id });
      const response = await h.post(`/api/users/${owner.id}/import`, {
        version: 5,
        transactions: [{ ...fields, _id: String(collision._id) }],
      }, { token: owner.token });
      assert.ok(response.status >= 400, `restore unexpectedly succeeded: ${response.status}`);
      assert.ok(await Transaction.exists({ _id: original._id, user_id: owner.id }), 'original transaction must survive failed restore');
      assert.ok(await Transaction.exists({ _id: collision._id, user_id: other.id }), 'another user’s transaction must remain intact');
    });

    // ── P3-03: import must use the canonical balance helper ────────────────
    await test('P3-03: import persists the CANONICAL balance, not a naive income-minus-expense sum', async () => {
      const user = await h.createUser();
      const Account = require('../models/Account');

      const accountId = new (require('mongoose').Types.ObjectId)();
      const day = '2026-01-15';

      // Distinct persisted entries with identical visible fields both count.
      // The future-dated row is excluded by the balance policy.
      const dupA = new (require('mongoose').Types.ObjectId)();
      const dupB = new (require('mongoose').Types.ObjectId)();
      const futureId = new (require('mongoose').Types.ObjectId)();
      const futureDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();

      const baseTx = {
        type: 'income', category: 'Salary', amount: 1000,
        merchant: 'Acme', currency: 'USD', date: day, account_id: String(accountId),
      };

      const backup = {
        version: 5,
        accounts: [{
          _id: String(accountId), name: 'Harness acct', type: 'bank',
          initial_balance: 0, current_balance: 0, currency: 'USD',
        }],
        transactions: [
          { ...baseTx, _id: String(dupA) },
          { ...baseTx, _id: String(dupB) },
          { ...baseTx, _id: String(futureId), amount: 5000, date: futureDate },
        ],
      };

      const res = await h.post(`/api/users/${user.id}/import`, backup, { token: user.token });
      if (!supportsTransactions) {
        assert.strictEqual(res.status, 503, 'standalone MongoDB must reject non-atomic restore');
        return;
      }
      assert.ok([200, 201].includes(res.status), `import failed: ${res.status} ${res.raw}`);

      // Both saved entries count, while the future row does not. A naive sum
      // including future rows would be 7000.
      const refreshed = await h.User.findById(user.id).select('balance').lean();
      const storedBalance = Number(refreshed.balance);

      // `syncUserBalance` is the canonical implementation exported by the
      // transactions router; recomputing with it must reproduce what the import
      // persisted.
      const TransactionsRoute = require('../routes/transactions');
      const canonical = await TransactionsRoute.syncUserBalance(user.id);

      assert.strictEqual(
        storedBalance, 2000,
        `expected the canonical balance 2000, got ${storedBalance} (naive would be 7000)`
      );
      assert.strictEqual(
        storedBalance, Number(canonical),
        `stored balance must equal syncUserBalance output (${canonical})`
      );
    });

    // ── P5-16: AI fails closed without a user ───────────────────────────────
    await test('P5-16: /api/ai/chat returns 401 without authentication', async () => {
      const res = await h.post('/api/ai/chat', { message: 'hello', history: [] });
      assert.strictEqual(res.status, 401, `expected 401, got ${res.status}: ${res.raw}`);
    });

    // ── Password Reset Flow: database alignment, hashing, session invalidation, single-use ──
    await test('Password Reset Flow: live end-to-end verification and database alignment', async () => {
      const oldPassword = 'OldPassword123!';
      const newPassword = 'NewSecretPassword456!';
      const user = await h.createUser({ password: oldPassword });

      // 1. Forgot password request for unknown email (anti-enumeration check)
      const fakeRes = await h.post('/api/auth/forgot-password', { email: 'nonexistent@example.com' });
      assert.strictEqual(fakeRes.status, 200, 'must return 200 for unknown email');
      assert.strictEqual(fakeRes.body.message, 'If an account with that email exists, a password reset link has been sent.');

      // 2. Forgot password request for existing user
      const forgotRes = await h.post('/api/auth/forgot-password', { email: user.email });
      assert.strictEqual(forgotRes.status, 200);

      // Verify token in database
      const dbUser = await h.User.findById(user.id).select('+reset_password_token +reset_password_expires');
      assert.ok(dbUser.reset_password_token, 'reset_password_token must be set in database');
      assert.ok(dbUser.reset_password_expires, 'reset_password_expires must be set in database');
      assert.ok(new Date(dbUser.reset_password_expires) > new Date(), 'expiry must be in future');

      // The raw token in email was generated with crypto.randomBytes(32).toString('hex').
      // For this test, generate a known token & store its hash to test the reset endpoint directly:
      const rawToken = crypto.randomBytes(32).toString('hex');
      const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
      dbUser.reset_password_token = hashedToken;
      dbUser.reset_password_expires = new Date(Date.now() + 3600000);
      await dbUser.save({ validateBeforeSave: false });

      // 3. Reset with same password must be rejected
      const sameRes = await h.post('/api/auth/reset-password', { token: rawToken, password: oldPassword });
      assert.strictEqual(sameRes.status, 400);
      assert.strictEqual(sameRes.body.error, 'New password must be different from your current password.');

      // 4. Reset with weak password must be rejected by validator
      const weakRes = await h.post('/api/auth/reset-password', { token: rawToken, password: 'weak' });
      assert.strictEqual(weakRes.status, 400);
      assert.ok(Array.isArray(weakRes.body.errors), 'validation errors must be returned');

      // 5. Successful reset with valid new password
      const resetRes = await h.post('/api/auth/reset-password', { token: rawToken, password: newPassword });
      assert.strictEqual(resetRes.status, 200);
      assert.strictEqual(resetRes.body.message, 'Password has been reset. Please log in with your new password.');

      // 6. Verify database state after reset
      const updatedUser = await h.User.findById(user.id).select('+reset_password_token +reset_password_expires +password');
      assert.strictEqual(updatedUser.reset_password_token, null, 'reset_password_token must be cleared (single-use)');
      assert.strictEqual(updatedUser.reset_password_expires, null, 'reset_password_expires must be cleared');
      assert.ok(updatedUser.session_version > 0, 'session_version must be incremented');

      // 7. Verify old sessions are marked inactive in Session collection
      const activeSessions = await h.Session.find({ user_id: user.id, is_active: true });
      assert.strictEqual(activeSessions.length, 0, 'all old user sessions must be inactivated');

      // 8. Single-use: attempting to reuse the same token must fail
      const reuseRes = await h.post('/api/auth/reset-password', { token: rawToken, password: 'AnotherPassword789!' });
      assert.strictEqual(reuseRes.status, 400);
      assert.strictEqual(reuseRes.body.error, 'Reset link is invalid or has expired. Please request a new one.');

      // 9. Login with old password must fail; login with new password must succeed
      const oldLogin = await h.post('/api/auth/login', { email: user.email, password: oldPassword });
      assert.strictEqual(oldLogin.status, 401, `expected 401 for old password, got ${oldLogin.status}`);

      const newLogin = await h.post('/api/auth/login', { email: user.email, password: newPassword });
      assert.strictEqual(newLogin.status, 200, `login with new password must succeed (got ${newLogin.status}: ${newLogin.raw})`);
      assert.ok(newLogin.body.token, 'login must return JWT');
    });

    // ── RATE-LIMIT configuration assertions (see note at top of file) ───────
    await test('P5-15: a dedicated limiter is attached to POST /api/auth/resend-verification', () => {
      const src = require('fs').readFileSync(
        require('path').join(__dirname, '..', 'routes', 'auth.js'), 'utf8'
      );
      assert.ok(
        /router\.post\(\s*'\/resend-verification'\s*,\s*emailLimiter/.test(src),
        'resend-verification must be mounted with emailLimiter'
      );
      assert.ok(/const emailLimiter = rateLimit\(/.test(src), 'emailLimiter must be defined');
    });

    // ── Export endpoint functional and security assertions ───────
    await test('Backend Export: GET /api/export/:userId?format=csv returns valid UTF-8 CSV with headers', async () => {
      const user = await h.createUser();
      const res = await h.get(`/api/export/${user.id}?format=csv`, { token: user.token });
      assert.strictEqual(res.status, 200, `expected 200, got ${res.status}`);
      assert.ok(res.headers['content-type'].includes('text/csv'), `expected text/csv content type, got ${res.headers['content-type']}`);
      assert.ok(res.headers['content-disposition'].includes('.csv'), `expected csv filename in content disposition, got ${res.headers['content-disposition']}`);
      assert.ok(res.raw.startsWith('\uFEFF'), 'CSV must start with UTF-8 BOM');
      assert.ok(res.raw.includes('"Date"'), 'CSV must include Date header');
      assert.ok(res.raw.includes('"Amount"'), 'CSV must include Amount header');
    });

    await test('Backend Export: GET /api/export/:userId?format=xlsx returns valid Excel workbook', async () => {
      const user = await h.createUser();
      const res = await h.get(`/api/export/${user.id}?format=xlsx`, { token: user.token });
      assert.strictEqual(res.status, 200, `expected 200, got ${res.status}`);
      assert.ok(res.headers['content-type'].includes('spreadsheetml'), `expected spreadsheetml content type, got ${res.headers['content-type']}`);
    });

    await test('Backend Export Security: Foreign user cannot export another user data', async () => {
      const victim = await h.createUser();
      const attacker = await h.createUser();
      const res = await h.get(`/api/export/${victim.id}?format=csv`, { token: attacker.token });
      assert.strictEqual(res.status, 403, `expected 403 forbidden for foreign export, got ${res.status}`);
    });

    // ── Database Wipe & Reset Integrity ───────
    await test('Account Reset: POST /api/users/:id/reset completely wipes user and old credentials cannot log in', async () => {
      const user = await h.createUser({ password: 'ResetMePassword123!' });

      // Verify the user can log in before reset
      const preLogin = await h.post('/api/auth/login', { email: user.email, password: 'ResetMePassword123!' });
      assert.strictEqual(preLogin.status, 200, 'must be able to log in before reset');

      // Execute account reset
      const resetRes = await h.post(`/api/users/${user.id}/reset`, {}, { token: user.token });
      assert.strictEqual(resetRes.status, 200, `expected 200 for reset, got ${resetRes.status}: ${resetRes.raw}`);
      assert.strictEqual(resetRes.body.success, true);

      // Verify that old session token is rejected
      const profileCheck = await h.get('/api/users/me', { token: user.token });
      assert.strictEqual(profileCheck.status, 401, 'old token must be rejected after reset');

      // Verify that old credentials cannot log in
      const postLogin = await h.post('/api/auth/login', { email: user.email, password: 'ResetMePassword123!' });
      assert.strictEqual(postLogin.status, 401, 'old credentials must be rejected with 401');

      // Direct database assertions: user and sessions are purged
      const dbUser = await h.User.findById(user.id);
      assert.strictEqual(dbUser, null, 'User document must be completely removed from database');
      const dbSessions = await h.Session.find({ user_id: user.id });
      assert.strictEqual(dbSessions.length, 0, 'All active sessions must be deleted from database');
    });

    // ── Create Profile & Instant Auth Flow ───────
    await test('Create Profile: POST /api/users returns session token, user, seeds account, and authenticates', async () => {
      const parent = await h.createUser();
      const uniqueSuffix = crypto.randomBytes(4).toString('hex');
      const createRes = await h.post('/api/users', {
        username: `child_${uniqueSuffix}`,
        name: 'Child Profile',
        email: `child_${uniqueSuffix}@harness.test`,
        password: 'ChildSecurePass123!',
        currency: 'EUR',
        role: 'Designer',
      }, { token: parent.token });

      assert.strictEqual(createRes.status, 201, `expected 201, got ${createRes.status}: ${createRes.raw}`);
      assert.ok(createRes.body.token, 'must return a signed JWT session token');
      assert.ok(createRes.body.user, 'must return the created user object');
      assert.strictEqual(createRes.body.user.role, 'Designer');
      assert.strictEqual(createRes.body.user.currency, 'EUR');

      // The new profile token must authenticate immediately without a password prompt
      const childToken = createRes.body.token;
      const profileRes = await h.get('/api/users/me', { token: childToken });
      assert.strictEqual(profileRes.status, 200, 'new token must immediately authenticate');
      assert.strictEqual(profileRes.body._id, String(createRes.body.user.id));

      // Verify primary account was automatically seeded
      const Account = require('../models/Account');
      const accounts = await Account.find({ user_id: createRes.body.user.id });
      assert.strictEqual(accounts.length, 1, 'Profile must have 1 seeded account');
      assert.strictEqual(accounts[0].is_active, true, 'Seeded account must be active');
      assert.strictEqual(accounts[0].type, 'wallet', 'Seeded account must be a wallet');
    });
  } finally {
    await harness.stop();
  }

  console.log(`\n════════════════════════════════════════`);
  if (failed > 0) {
    console.error(`❌ Security integration: ${passed} passed, ${failed} failed`);
    for (const f of failures) console.error(`   - ${f.name}: ${f.message}`);
    console.error('════════════════════════════════════════');
    process.exit(1);
  }
  console.log(`✅ All ${passed} security integration tests passed.`);
  console.log('════════════════════════════════════════');
  process.exit(0);
}

main().catch((err) => {
  console.error('HARNESS ERROR:', err.stack || err.message);
  process.exit(1);
});
