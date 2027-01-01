'use strict';

// Read-only preflight: report counts only; never print financial records.
const mongoose = require('mongoose');
const { config } = require('../config/env');

async function main() {
  await mongoose.connect(config.MONGO_URI, { serverSelectionTimeoutMS: 8000, autoIndex: false });
  try {
    const result = await mongoose.connection.collection('transactions').aggregate([
      { $match: { import_fingerprint: { $type: 'string', $ne: '' } } },
      { $group: { _id: { user: '$user_id', fingerprint: '$import_fingerprint' }, count: { $sum: 1 } } },
      { $match: { count: { $gt: 1 } } },
      { $group: { _id: null, groups: { $sum: 1 }, records: { $sum: '$count' } } },
    ], { allowDiskUse: true }).toArray();
    console.log(JSON.stringify({ duplicateGroups: result[0]?.groups || 0, recordsInGroups: result[0]?.records || 0 }));
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((error) => {
  console.error(`Fingerprint preflight failed: ${error.name}`);
  process.exitCode = 1;
});
