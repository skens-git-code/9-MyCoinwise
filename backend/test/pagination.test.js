/**
 * Cursor unit checks and isolated live HTTP pagination with 1,000 synthetic
 * transactions, the application's current per-user limit.
 */

const assert = require('assert');
const path = require('path');
const mongoose = require('mongoose');

require('dotenv').config({ path: path.join(__dirname, '../.env') });

const Transaction = require('../models/Transaction');
const { encodeCursor, decodeCursor } = require('../routes/transactions');


// ── Unit Tests: Pure functions (always run in CI without DB) ──
function runUnitTests() {
  console.log('🧪 Running Cursor Pagination Unit Tests (CI-compatible)...');

  // Test U1: encodeCursor produces valid base64
  const mockTx = {
    date: new Date('2026-09-29T10:00:00.000Z'),
    _id: new mongoose.Types.ObjectId('6abb41eefee13a3aa9ac9320'),
  };
  const cursor = encodeCursor(mockTx);
  assert(typeof cursor === 'string' && cursor.length > 0, 'Cursor must be a non-empty string');

  // Test U2: decodeCursor recovers original date and ObjectId
  const decoded = decodeCursor(cursor);
  assert(decoded.date instanceof Date, 'Decoded date must be Date instance');
  assert.strictEqual(decoded.date.toISOString(), mockTx.date.toISOString());
  assert(decoded._id instanceof mongoose.Types.ObjectId, 'Decoded _id must be ObjectId');
  assert.strictEqual(decoded._id.toString(), mockTx._id.toString());

  // Test U3: decodeCursor returns null for null or non-string input
  assert.strictEqual(decodeCursor(null), null);
  assert.strictEqual(decodeCursor(undefined), null);
  assert.strictEqual(decodeCursor(12345), null);

  // Test U4: decodeCursor throws for malformed base64 or invalid JSON
  assert.throws(() => decodeCursor('not-valid-base64!@#$'), /Malformed or invalid pagination cursor/);
  assert.throws(() => decodeCursor(Buffer.from('not-json').toString('base64')), /Malformed or invalid pagination cursor/);

  // Test U5: decodeCursor throws for missing or invalid fields
  assert.throws(
    () => decodeCursor(Buffer.from(JSON.stringify({ date: '2026-09-29' })).toString('base64')),
    /Malformed or invalid pagination cursor/
  );
  assert.throws(
    () => decodeCursor(Buffer.from(JSON.stringify({ _id: '6abb41eefee13a3aa9ac9320' })).toString('base64')),
    /Malformed or invalid pagination cursor/
  );
  assert.throws(
    () => decodeCursor(Buffer.from(JSON.stringify({ date: 'invalid-date', _id: '6abb41eefee13a3aa9ac9320' })).toString('base64')),
    /Malformed or invalid pagination cursor/
  );
  assert.throws(
    () => decodeCursor(Buffer.from(JSON.stringify({ date: '2026-09-29T10:00:00.000Z', _id: '123' })).toString('base64')),
    /Malformed or invalid pagination cursor/
  );

  console.log('  ✅ All 5 Cursor Unit Tests Passed.');
}

async function runLiveIntegrationTests() {
  if (process.env.REQUIRE_LIVE_MONGO !== 'true') {
    console.log('Live pagination tests require REQUIRE_LIVE_MONGO=true and an isolated replica set.');
    return;
  }
  const harness = require('./helpers/integrationHarness');
  let h;
  let user;
  try {
    h = await harness.start();
    user = await h.createUser();
    const userId = new mongoose.Types.ObjectId(user.id);
    const base = Date.UTC(2025, 0, 1);
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      user_id: userId, type: i % 2 ? 'income' : 'expense', category: 'Pagination fixture',
      amount: 0.07, currency: 'USD', date: new Date(base + i * 60000),
    }));
    await Transaction.insertMany(rows);
    const ids = new Set();
    let cursor = null;
    let pageCount = 0;
    do {
      const url = `/api/transactions/${user.id}?limit=200&total=true${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const response = await h.get(url, { token: user.token });
      assert.strictEqual(response.status, 200, response.raw);
      assert.strictEqual(response.body.total, 1000);
      for (const tx of response.body.items) {
        const id = String(tx._id || tx.id);
        assert(!ids.has(id), 'cursor pages must not overlap');
        ids.add(id);
      }
      cursor = response.body.nextCursor;
      pageCount += 1;
      assert(pageCount <= 6, 'pagination did not terminate');
    } while (cursor);
    assert.strictEqual(ids.size, 1000);
    const malformed = await h.get(`/api/transactions/${user.id}?cursor=invalid`, { token: user.token });
    assert.strictEqual(malformed.status, 400);
    console.log(`✅ Live pagination: ${ids.size} synthetic transactions across ${pageCount} pages; no overlaps.`);
  } finally {
    if (h && user) await Transaction.deleteMany({ user_id: user.id });
    await harness.stop();
  }
}

async function main() {
  runUnitTests();
  await runLiveIntegrationTests();
}

main().catch(err => {
  console.error('❌ Pagination test failed:', err);
  process.exit(1);
});
