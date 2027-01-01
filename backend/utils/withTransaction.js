/* —————————————————————————————————————
 * MongoDB Multi-Document Transaction Helper
 * Runs dependent financial mutations inside a single atomic MongoDB session
 * when connected to a replica set or sharded cluster (e.g., Atlas M0+, local rs0).
 *
 * Features:
 *   - Lets the MongoDB driver retry transient transaction errors and commit
 *     uncertainty through ClientSession.withTransaction.
 *   - Ensures a single session is cleanly ended even on errors/aborts.
 *   - Clearly exposes `transactionsSupported` so callers/tests never silently
 *     assume atomicity on a standalone non-replica-set mongod.
 * ————————————————————————————————————— */

'use strict';

const mongoose = require('mongoose');
const { logger } = require('./logger');

let cachedSupport = null;

/**
 * Checks whether the active Mongoose connection supports multi-document
 * transactions (requires replica set or mongos).
 *
 * @param {boolean} [forceRefresh=false]
 * @returns {Promise<boolean>}
 */
async function supportsTransactions(forceRefresh = false) {
  if (!forceRefresh && cachedSupport !== null && mongoose.connection.readyState === 1) {
    return cachedSupport;
  }
  if (mongoose.connection.readyState !== 1) return false;
  try {
    const admin = mongoose.connection.db.admin();
    const info = await admin.command({ hello: 1 });
    cachedSupport = Boolean(info.setName || info.msg === 'isdbgrid');
    return cachedSupport;
  } catch {
    try {
      const info = await mongoose.connection.db.admin().command({ isMaster: 1 });
      cachedSupport = Boolean(info.setName || info.msg === 'isdbgrid');
      return cachedSupport;
    } catch {
      cachedSupport = false;
      return false;
    }
  }
}

/**
 * Reset cached capability flag (useful after reconnect or in test suites).
 */
function resetTransactionSupportCache() {
  cachedSupport = null;
}

const hasLabel = (err, label) =>
  Boolean(err && typeof err.hasErrorLabel === 'function' && err.hasErrorLabel(label));

const isUnsupportedTxError = (err) => {
  const msg = String(err?.message || '');
  return (
    err?.code === 20 ||
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(msg)
  );
};

/**
 * Executes `work(session)` atomically inside a MongoDB multi-document transaction
 * with driver-managed retries. An uncertain commit must never cause the
 * application to run the mutation callback again in a fresh session.
 *
 * IMPORTANT: Inside `work(session)`, do NOT execute parallel queries on the same
 * session (use sequential `await`), and do NOT perform external HTTP calls.
 *
 * Standalone fallback is opt-in. Financial routes use the default fail-closed
 * behavior so dependent writes cannot partially commit.
 *
 * @template T
 * @param {(session: import('mongoose').ClientSession | null) => Promise<T>} work
 * @param {{ maxRetries?: number, allowStandaloneFallback?: boolean }} [options]
 * @returns {Promise<{ result: T, transactional: boolean }>}
 */
async function withMongoTransaction(work, options = {}) {
  const { maxRetries = 3, allowStandaloneFallback = false } = options;

  const canTransact = await supportsTransactions();
  if (!canTransact) {
    if (!allowStandaloneFallback) {
      throw new Error('MongoDB deployment does not support multi-document transactions (replica set required).');
    }
    logger.warn('[tx] MongoDB standalone detected; executing without multi-document transaction session.');
    const result = await work(null);
    return { result, transactional: false };
  }

  let attempt = 0;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    attempt += 1;
    const session = await mongoose.startSession();
    try {
      let result;
      await session.withTransaction(
        async () => {
          result = await work(session);
        },
        {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
          readPreference: 'primary',
        }
      );
      return { result, transactional: true };
    } catch (err) {
      if (isUnsupportedTxError(err)) {
        cachedSupport = false;
        if (!allowStandaloneFallback) throw err;
        logger.warn('[tx] Falling back to non-transactional execution on unsupported MongoDB topology.');
        const result = await work(null);
        return { result, transactional: false };
      }

      // withTransaction already retries commit uncertainty internally. If it
      // ultimately throws that label, the commit outcome is unknown: replaying
      // work in a new session could create a second financial mutation.
      const retryable = hasLabel(err, 'TransientTransactionError') &&
        !hasLabel(err, 'UnknownTransactionCommitResult');

      if (retryable && attempt <= maxRetries) {
        logger.warn(`[tx] Transient transaction error (attempt ${attempt}/${maxRetries}): ${err.message}`);
        await new Promise((r) => setTimeout(r, 50 * attempt));
        continue;
      }
      throw err;
    } finally {
      await session.endSession().catch(() => {});
    }
  }
}

module.exports = {
  withMongoTransaction,
  supportsTransactions,
  resetTransactionSupportCache,
};
