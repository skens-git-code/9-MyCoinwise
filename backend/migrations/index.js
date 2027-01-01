/**
 * One-time, versioned data migrations.
 *
 * Replaces the previous "self-healing" pattern in `server.js`, which ran a
 * `User.updateMany` UPDATE on every single boot. Migrations now run only when
 * the recorded schema version is behind, and the applied version is persisted,
 * so subsequent boots skip the work entirely.
 *
 * Adding a migration:
 *   1. Increment `LATEST_VERSION`.
 *   2. Add an `if (currentVersion < N) { ... }` block.
 *   3. Keep each block idempotent anyway — a crash between the data change and
 *      the version bump will re-run it on the next boot.
 */

const mongoose = require('mongoose');
const { logger } = require('../utils/logger');
const { repairBalances } = require('./repair-balances');

/** Key under which the applied schema version is stored. */
const SCHEMA_VERSION_KEY = 'schema_version';

/**
 * Current schema version. Bump this when adding a migration block.
 *
 *   1 — backfill household_id on legacy root accounts
 *   2 — repair balances zeroed by the missing-`date` projection bug
 *   3 — drop obsolete unique index on username_1 to allow full name editing
 *   4 — ensure durable IdempotencyKey unique & TTL indexes exist
 */
const LATEST_VERSION = 4;

/**
 * Tiny key/value collection holding migration bookkeeping.
 * Declared here rather than in models/ because it is infrastructure, not
 * application domain data.
 */
const MetaSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    value: { type: mongoose.Schema.Types.Mixed },
    applied_at: { type: Date },
  },
  { collection: 'meta', versionKey: false }
);

const Meta = mongoose.models.Meta || mongoose.model('Meta', MetaSchema);

async function verifyIdempotencyIndexes() {
  const { IdempotencyKey } = require('../models/IdempotencyKey');
  const indexes = await IdempotencyKey.collection.indexes();
  const unique = indexes.find((index) => index.name === 'user_scope_idempotency_key_unique');
  const ttl = indexes.find((index) => index.name === 'idempotency_key_ttl');
  if (
    !unique?.unique ||
    JSON.stringify(unique.key) !== JSON.stringify({ user_id: 1, scope: 1, key: 1 }) ||
    !ttl || ttl.expireAfterSeconds !== 0 ||
    JSON.stringify(ttl.key) !== JSON.stringify({ expires_at: 1 })
  ) {
    throw new Error('Required durable idempotency indexes are missing or invalid.');
  }
}

/**
 * Apply every pending migration.
 *
 * @returns {Promise<{ from: number, to: number, applied: number[] }>}
 *   The version range migrated and which migration numbers ran.
 */
async function runMigrations() {
  const record = await Meta.findOne({ key: SCHEMA_VERSION_KEY }).lean();
  const fromRaw = record?.value;
  const from = Number.isFinite(Number(fromRaw)) ? Number(fromRaw) : 0;
  if (record?.value != null && !Number.isFinite(Number(fromRaw))) {
    logger.warn(`[migrations] Invalid schema version "${fromRaw}"; treating as 0.`);
  }

  if (from >= LATEST_VERSION) {
    await verifyIdempotencyIndexes();
    logger.info(`Migrations up to date (schema v${from}).`);
    return { from, to: from, applied: [] };
  }

  logger.info(`Running migrations from schema v${from} to v${LATEST_VERSION}...`);
  const applied = [];

  if (from < 1) {
    // ── v1: backfill household_id on legacy root accounts ──
    // Each account becomes its own household. Expressed as a single
    // aggregation-pipeline update, so it runs server-side in one operation.
    const User = require('../models/User');
    const result = await User.updateMany(
      { $or: [{ household_id: null }, { household_id: { $exists: false } }] },
      [{ $set: { household_id: '$_id' } }],
      { updatePipeline: true }
    );
    logger.info(`Migration v1: backfilled household_id on ${result.modifiedCount} user(s).`);
    applied.push(1);
  }

  if (from < 2) {
    // ── v2: repair balances zeroed by the missing-`date` projection ──
    // `syncUserBalance` persisted 0 for every user whose transactions were all
    // misclassified as future-dated. Idempotent: it recomputes from source.
    const { scanned, updated, changes } = await repairBalances();
    logger.info(`Migration v2: scanned ${scanned} user(s), corrected ${updated} balance(s).`);
    for (const change of changes.slice(0, 20)) {
      logger.info(`  balance repair ${change.username}: ${change.before} -> ${change.after}`);
    }
    if (changes.length > 20) logger.info(`  ...and ${changes.length - 20} more.`);
    applied.push(2);
  }

  if (from < 3) {
    // ── v3: drop obsolete unique index on username_1 if present ──
    const User = require('../models/User');
    try {
      const indexes = await User.collection.indexes();
      const usernameIndex = indexes.find((idx) => idx.name === 'username_1');
      if (usernameIndex && usernameIndex.unique) {
        logger.info('Migration v3: dropping obsolete unique index on username_1...');
        await User.collection.dropIndex('username_1');
      }
    } catch (dropErr) {
      const ignorable = [26, 27];
      if (!ignorable.includes(dropErr?.code) && dropErr?.codeName !== 'IndexNotFound' && dropErr?.codeName !== 'NamespaceNotFound') {
        logger.warn(`Migration v3: Could not inspect/drop username index: ${dropErr.message}`);
      }
    }
    try {
      await User.syncIndexes();
      logger.info('Migration v3: user indexes synchronized.');
    } catch (syncErr) {
      logger.warn(`Migration v3: Could not sync user indexes: ${syncErr.message}`);
    }
    applied.push(3);
  }

  if (from < 4) {
    // ── v4: ensure durable IdempotencyKey unique + TTL indexes exist ──
    const { IdempotencyKey } = require('../models/IdempotencyKey');
    await IdempotencyKey.createIndexes();
    logger.info('Migration v4: IdempotencyKey indexes created.');
    applied.push(4);
  }

  await verifyIdempotencyIndexes();

  await Meta.updateOne(
    { key: SCHEMA_VERSION_KEY },
    { $set: { key: SCHEMA_VERSION_KEY, value: LATEST_VERSION, applied_at: new Date() } },
    { upsert: true }
  );

  logger.info(`Migrations complete (schema v${LATEST_VERSION}).`);
  return { from, to: LATEST_VERSION, applied };
}

module.exports = { runMigrations, Meta, LATEST_VERSION };
