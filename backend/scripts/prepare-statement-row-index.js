'use strict';

// Read-only by default. Index creation is restricted to isolated test databases.
const mongoose = require('mongoose');
const { config } = require('../config/env');

async function main() {
  const apply = process.argv.includes('--apply-isolated');
  const databaseName = decodeURIComponent(new URL(config.MONGO_URI).pathname.slice(1));
  if (apply && (process.env.NODE_ENV !== 'test' || !/_test$/.test(databaseName))) {
    throw new Error('Index creation is restricted to isolated test databases.');
  }
  await mongoose.connect(config.MONGO_URI, { autoIndex: false, serverSelectionTimeoutMS: 8000 });
  try {
    const collection = mongoose.connection.collection('transactions');
    const duplicates = await collection.aggregate([
      { $match: { import_identity_version: 1, import_fingerprint: { $type: 'string' } } },
      { $group: { _id: { user_id: '$user_id', fingerprint: '$import_fingerprint' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $count: 'groups' },
    ]).toArray();
    const groups = duplicates[0]?.groups || 0;
    if (groups > 0) throw new Error(`Cannot create index: ${groups} duplicate identity groups require review.`);
    if (apply) {
      await collection.createIndex(
        { user_id: 1, import_fingerprint: 1 },
        { name: 'user_statement_row_identity_v1_unique', unique: true, partialFilterExpression: { import_identity_version: 1, import_fingerprint: { $type: 'string' } } }
      );
    }
    console.log(JSON.stringify({ duplicateGroups: groups, applied: apply }));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(`Statement identity index preflight failed: ${error.message}`);
  process.exitCode = 1;
});
