/* —————————————————————————————————————
 * IdempotencyKey Model (Durable Database-Level Deduplication)
 * Provides crash-safe, multi-instance idempotency for financial mutations
 * scoped strictly by (user_id, scope, key).
 *
 * Lifecycle:
 *   1. Route computes deterministic SHA-256 request_hash of canonical payload.
 *   2. Inserts status='processing' inside the financial transaction.
 *      - If duplicate key (11000), reads existing document:
 *          * If request_hash differs -> 422 IDEMPOTENCY_KEY_REUSED
 *          * If status === 'completed' -> replay stored status_code + response_body
 *          * If status === 'processing' -> 409 IDEMPOTENCY_CONFLICT
 *   3. Upon transaction commit, marks status='completed' with response payload.
 *   4. An aborted transaction rolls the new reservation back with the mutation.
 *      Legacy processing records created before this behavior require review.
 *   5. TTL index automatically expires records after 24 hours.
 * ————————————————————————————————————— */

'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const idempotencyKeySchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    scope: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    key: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    request_hash: {
      type: String,
      required: true,
      maxlength: 64,
    },
    status: {
      type: String,
      enum: ['processing', 'completed', 'failed'],
      default: 'processing',
      required: true,
    },
    status_code: {
      type: Number,
      default: null,
    },
    response_body: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    expires_at: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + DEFAULT_IDEMPOTENCY_TTL_MS),
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
    versionKey: false,
  }
);

// Unique compound constraint enforces cross-instance & cross-restart idempotency.
idempotencyKeySchema.index(
  { user_id: 1, scope: 1, key: 1 },
  { unique: true, name: 'user_scope_idempotency_key_unique' }
);

// Automatic TTL cleanup after 24 hours.
idempotencyKeySchema.index(
  { expires_at: 1 },
  { expireAfterSeconds: 0, name: 'idempotency_key_ttl' }
);

/**
 * Produces a canonical SHA-256 fingerprint of a request payload so reusing the
 * same Idempotency-Key with different parameters is deterministically rejected.
 *
 * @param {object} payload
 * @returns {string}
 */
function hashIdempotencyPayload(payload) {
  const canonicalize = (val) => {
    if (val === null || val === undefined) return null;
    if (val instanceof Date) return val.toISOString();
    if (Array.isArray(val)) return val.map(canonicalize);
    if (typeof val === 'object') {
      const sorted = {};
      for (const k of Object.keys(val).sort()) {
        if (val[k] !== undefined) sorted[k] = canonicalize(val[k]);
      }
      return sorted;
    }
    return val;
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize(payload)))
    .digest('hex');
}

/**
 * Validates and sanitizes an incoming Idempotency-Key header.
 * Returns null if missing, too long, or containing unsafe characters.
 */
function sanitizeIdempotencyKey(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  return /^[\w.:-]+$/.test(trimmed) ? trimmed : null;
}

const IdempotencyKey = mongoose.models.IdempotencyKey || mongoose.model('IdempotencyKey', idempotencyKeySchema);

module.exports = {
  IdempotencyKey,
  hashIdempotencyPayload,
  sanitizeIdempotencyKey,
  DEFAULT_IDEMPOTENCY_TTL_MS,
};
