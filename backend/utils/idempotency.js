/* —————————————————————————————————————
 * Reusable Durable Idempotency Helper
 * Centralizes header validation, canonical payload hashing, replay responses,
 * mismatch rejection (422), in-flight conflicts (409), and unknown-commit
 * handling (503) across all financial mutation routes.
 * ————————————————————————————————————— */

'use strict';

const {
  IdempotencyKey,
  hashIdempotencyPayload,
  sanitizeIdempotencyKey,
} = require('../models/IdempotencyKey');
const { logger } = require('./logger');

/**
 * Extracts and validates the Idempotency-Key header and computes a canonical
 * SHA-256 request fingerprint from caller-supplied fields.
 *
 * Returns `{ error }` if a header was supplied but malformed, otherwise
 * `{ key, requestHash, query }` (`key` is null when header is omitted).
 */
function prepareIdempotency(req, scope, fingerprintPayload) {
  const raw = req.header('Idempotency-Key');
  if (raw === undefined) {
    return { key: null, requestHash: null, query: null };
  }
  const key = sanitizeIdempotencyKey(raw);
  if (!key) {
    return { error: 'Invalid Idempotency-Key.' };
  }
  const requestHash = hashIdempotencyPayload(fingerprintPayload);
  const query = { user_id: req.userId, scope, key };
  return { key, requestHash, query };
}

/**
 * Looks up an existing durable idempotency record and writes the appropriate
 * HTTP response if found. Returns `true` when the response has been sent.
 */
async function replayIdempotencyIfExists(res, query, requestHash) {
  if (!query?.key) return false;
  const existing = await IdempotencyKey.findOne(query).lean();
  if (!existing) return false;

  if (existing.request_hash !== requestHash) {
    res.status(422).json({
      error: 'Idempotency-Key was already used with a different request payload.',
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  } else if (existing.status === 'completed' && existing.response_body) {
    res.status(existing.status_code || 200).json({
      ...existing.response_body,
      idempotentReplay: true,
    });
  } else {
    res.status(409).json({
      error: 'A matching request is already being processed. Please wait.',
      code: 'IDEMPOTENCY_CONFLICT',
    });
  }
  return true;
}

/**
 * Reserves an idempotency record INSIDE an active MongoDB transaction session.
 * If the transaction aborts, the reservation rolls back cleanly.
 */
async function reserveIdempotency(query, requestHash, session) {
  if (!query?.key) return null;
  const sOpt = session ? { session } : {};
  const [record] = await IdempotencyKey.create(
    [{ ...query, request_hash: requestHash, status: 'processing' }],
    sOpt
  );
  return record._id;
}

/**
 * Marks a reserved idempotency record as completed INSIDE the same session.
 */
async function completeIdempotency(recordId, statusCode, responseBody, session) {
  if (!recordId) return;
  const sOpt = session ? { session } : {};
  await IdempotencyKey.updateOne(
    { _id: recordId },
    { $set: { status: 'completed', status_code: statusCode, response_body: responseBody } },
    sOpt
  );
}

/**
 * Handles duplicate-key (11000) and UnknownTransactionCommitResult errors for
 * idempotent financial routes. Returns `true` if a response was sent.
 */
async function handleIdempotencyError(res, error, query, requestHash, logTag = 'Transactions') {
  const unknownCommit =
    typeof error?.hasErrorLabel === 'function' &&
    error.hasErrorLabel('UnknownTransactionCommitResult');

  if (!query?.key || (error?.code !== 11000 && !unknownCommit)) {
    return false;
  }

  try {
    if (await replayIdempotencyIfExists(res, query, requestHash)) return true;
  } catch (lookupError) {
    logger.warn(`[${logTag}] idempotency lookup failed`, { errorType: lookupError.name });
  }

  if (unknownCommit) {
    res.status(503).json({
      error: 'The save outcome is still being determined. Retry with the same idempotency key.',
      code: 'IDEMPOTENCY_OUTCOME_UNKNOWN',
    });
    return true;
  }

  return false;
}

module.exports = {
  prepareIdempotency,
  replayIdempotencyIfExists,
  reserveIdempotency,
  completeIdempotency,
  handleIdempotencyError,
};
