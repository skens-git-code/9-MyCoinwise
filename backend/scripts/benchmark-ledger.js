'use strict';

// Synthetic indexed read benchmark; refuses non-local or non-test databases.
const mongoose = require('mongoose');
const { performance } = require('perf_hooks');
const Transaction = require('../models/Transaction');

async function main() {
  const uri = process.env.MONGO_URI;
  if (!uri || process.env.NODE_ENV !== 'test') throw new Error('Set NODE_ENV=test and a local test MONGO_URI.');
  const parsed = new URL(uri);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) || !/_test$/.test(decodeURIComponent(parsed.pathname.slice(1)))) {
    throw new Error('Benchmark is restricted to an isolated local database ending in _test.');
  }
  await mongoose.connect(uri, { autoIndex: false, serverSelectionTimeoutMS: 5000 });
  const userId = new mongoose.Types.ObjectId();
  try {
    await Transaction.createIndexes();
    const base = Date.UTC(2025, 0, 1);
    const rows = Array.from({ length: 1000 }, (_, i) => ({
      user_id: userId, type: i % 2 ? 'income' : 'expense', category: 'Benchmark',
      amount: 0.07, currency: 'USD', date: new Date(base + i * 60000),
    }));
    await Transaction.insertMany(rows);
    const query = () => Transaction.find({ user_id: userId, is_deleted: { $ne: true } }).sort({ date: -1, _id: -1 }).limit(50).lean();
    await query();
    const elapsed = [];
    for (let i = 0; i < 100; i += 1) {
      const started = performance.now();
      await query();
      elapsed.push(performance.now() - started);
    }
    elapsed.sort((a, b) => a - b);
    const stats = (await query().explain('executionStats')).executionStats;
    const percentile = (p) => Number(elapsed[Math.ceil(elapsed.length * p) - 1].toFixed(3));
    console.log(JSON.stringify({ records: rows.length, pageSize: 50, warmQueries: elapsed.length, concurrency: 1, p50Ms: percentile(0.5), p95Ms: percentile(0.95), p99Ms: percentile(0.99), docsExamined: stats.totalDocsExamined, keysExamined: stats.totalKeysExamined }));
  } finally {
    await Transaction.deleteMany({ user_id: userId });
    await mongoose.disconnect();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
