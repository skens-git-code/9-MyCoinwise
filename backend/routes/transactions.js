/* —————————————————————————————————————
 * Transaction Routes
 * Management, statement import, and recurring processing.
 *
 * Endpoints:
 *   POST   /statement/preview    Parse + classify a bank CSV
 *   POST   /statement/import     Import selected rows
 *   GET    /:userId              List (processes recurring first)
 *   POST   /process-recurring    Force-process recurring
 *   POST   /                     Create
 *   PUT    /:id                  Update
 *   DELETE /:id                  Hard delete (permanent)
 *   POST   /bulk-delete          Hard delete many (permanent)
 *
 * Key behaviors:
 *   - Statement parsing supports CSV, Excel (.xlsx), and PDF up to 10 MB
 *     and 1000 rows per request.
 *   - Recurring instances are created via an atomic upsert keyed on
 *     `recurrence_instance_key`, so concurrent requests cannot
 *     produce duplicates.
 *   - GET /:userId throttles recurring processing with a 15-minute
 *     per-user cooldown to avoid heavy loops on every read.
 *   - Balances are re-synced (user + affected accounts) after every
 *     mutation.
 *
 * Fixes applied vs. the original:
 *   CRITICAL
 *   - parseTransactionAmount no longer uses a raw float comparison to
 *     enforce 2 decimal places. The original check
 *       `Math.round(amount * 100) !== amount * 100`
 *     rejected most normal amounts (12.34, 0.10, 5.55, …) because of
 *     IEEE 754 imprecision. Now uses an epsilon comparison.
 *   HIGH
 *   - Router-level auth guard. Without it, POST /statement/* and
 *     POST /process-recurring read req.user.id unguarded and would
 *     throw if authentication was ever skipped upstream.
 *   - processRecurringForUser is now race-safe. The original did
 *     `exists()` then `create()`, allowing two concurrent GETs to
 *     generate duplicate instances of the same recurrence. Now uses
 *     an atomic upsert keyed on recurrence_instance_key.
 *   MEDIUM
 *   - syncAccountBalances runs in parallel and validates ObjectIds.
 *     The original could pass an invalid id to `new ObjectId(...)`
 *     and crash.
 *   - audit_logs is initialised defensively on PUT. The original
 *     crashed if the field was missing on legacy documents.
 *   - Ownership comparisons use String() on both sides. The original
 *     compared `t.user_id.toString() !== req.user.id`, which fails
 *     when req.user.id is an ObjectId rather than a string.
 *   - Statement preview and import now apply ownership on the
 *     fingerprint query, and empty-string fingerprints are rejected
 *     up front.
 *   LOW
 *   - logger.error instead of console.error for consistency.
 *   - Cache-Control middleware on every response.
 *   - Response shapes aligned across mutation endpoints.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const express = require('express');
const crypto = require('crypto');
const mongoose = require('mongoose');
const multer = require('multer');
const { LRUCache } = require('lru-cache');
const Transaction = require('../models/Transaction');
const User = require('../models/User');
const Account = require('../models/Account');
const Budget = require('../models/Budget');
const checkOwnership = require('../middleware/ownership');
const auth = require('../middleware/auth');
const { logger } = require('../utils/logger');
const { dedupeTransactions, isFutureTransaction } = require('../utils/transactionIntegrity');
const { normalizeCurrency, convertToCurrency, getExchangeRate } = require('../utils/currency');
const { toMinorUnits, fromMinorUnits, roundMoney } = require('../utils/money');
const { reconcileUserLedger } = require('../services/ledgerReconciliation');
const { withMongoTransaction } = require('../utils/withTransaction');
const {
  IdempotencyKey,
  hashIdempotencyPayload,
  sanitizeIdempotencyKey,
} = require('../models/IdempotencyKey');
const {
  prepareIdempotency,
  replayIdempotencyIfExists,
  reserveIdempotency,
  completeIdempotency,
  handleIdempotencyError,
} = require('../utils/idempotency');
const { parseStatement, IMPORT_LIMIT, toIsoDay } = require('../services/statementParser');
const { sanitizeReceiptUrl } = require('../services/statement/receiptStorage');

// ── Create router ──
const router = express.Router();

// ── Multipart memory uploader for statement files (10 MB max) ──
const statementUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024,
    files: 1,
  },
});

const sanitizeMultipartBody = (value, depth = 0) => {
  if (!value || typeof value !== 'object' || depth > 4) {
    return depth > 4 ? undefined : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeMultipartBody(item, depth + 1)).filter((item) => item !== undefined);
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith('$') || key.includes('.')) {
      delete value[key];
      continue;
    }
    const sanitized = sanitizeMultipartBody(value[key], depth + 1);
    if (sanitized === undefined) {
      delete value[key];
    } else {
      value[key] = sanitized;
    }
  }
  return value;
};

const handleStatementUpload = (req, res, next) => {
  if (!req.is('multipart/form-data')) return next();
  return statementUpload.single('file')(req, res, (err) => {
    if (!err) {
      if (req.body && typeof req.body === 'object') {
        sanitizeMultipartBody(req.body);
      }
      return next();
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Statement file must be smaller than 10 MB.' });
    }
    return res.status(400).json({ error: err.message || 'Invalid file upload payload.' });
  });
};

// ── Per-user maximum transaction cap ──
const USER_TRANSACTION_LIMIT = 1000;

/* —————————————————————————————————————
 * Constants
 * ————————————————————————————————————— */

// ── Allowed transaction types ──
const TRANSACTION_TYPES = new Set(['income', 'expense']);

// ── Enum mirrors of models/Transaction.js ──
// Kept in sync by hand so an invalid value is rejected with a 400 here instead of
// surfacing as an opaque 500 from a Mongoose ValidationError at insert time.
const PAYMENT_METHODS = new Set(['cash', 'card', 'upi', 'bank_transfer', 'wallet', 'cheque', 'other']);
const RECURRENCE_INTERVALS = new Set(['daily', 'weekly', 'monthly', 'yearly']);

// ── Amount bounds ──
const MAX_AMOUNT = 999_999_999.99;

// ── Safety cap on recurring instances generated per template ──
const RECURRING_SAFETY_CAP = 240;

/* —————————————————————————————————————
 * Text / Amount / Date Parsing Helpers
 * ————————————————————————————————————— */

// ── Collapse whitespace and trim ──
const cleanText = (value) => String(value || '').replace(/\s+/g, ' ').trim();

// ── Normalize a string for fuzzy merchant matching ──
const normalizeForMatch = (value) =>
  cleanText(value).toLowerCase().replace(/[^a-z0-9@]/g, '');

// ── Validate and normalize a transaction amount ──
// Enforces at most two decimals using an epsilon tolerance (see the
// CRITICAL fix note in the header). Rejects sub-paisa amounts (e.g. 1e-8).
const parseTransactionAmount = (value) => {
  const amount =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) return null;

  // Reject values with more than two decimal places using an epsilon
  // tolerance so legitimate amounts like 12.34 or MAX_AMOUNT (999,999,999.99)
  // are accepted despite IEEE 754 float drift (~2.4e-5 for MAX_AMOUNT * 100).
  // Also reject sub-paisa amounts (e.g. 1e-8) where rounded <= 0.
  const scaled = amount * 100;
  const rounded = Math.round(scaled);
  const tolerance = Math.max(1e-4, Math.abs(scaled) * 1e-12);
  if (Math.abs(scaled - rounded) > tolerance || rounded <= 0) return null;

  return rounded / 100;
};

// ── Parse a transaction date (defaults to now when absent) ──
// `YYYY-MM-DD` is interpreted as UTC noon so calendar dates never shift
// across day boundaries regardless of the host server's local timezone.
const parseTransactionDate = (value) => {
  if (value === undefined || value === null || value === '') return new Date();
  const dateOnly = typeof value === 'string' && value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const date = new Date(Date.UTC(year, month - 1, day, 12));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) return null;
    return date;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

// ── Return true when the date is more than 1 day in the future ──
// Allows a 1-day grace period to accommodate client timezones up to UTC+14 (e.g., Kiribati)
// without rejecting valid local-date transactions submitted by users east of UTC.
const isFutureDate = (date) => {
  if (!date) return false;
  const localGrace = new Date();
  localGrace.setDate(localGrace.getDate() + 1);
  localGrace.setHours(23, 59, 59, 999);

  const utcGrace = new Date();
  utcGrace.setUTCDate(utcGrace.getUTCDate() + 1);
  utcGrace.setUTCHours(23, 59, 59, 999);

  const endOfGracePeriod = Math.max(localGrace.getTime(), utcGrace.getTime());
  return date.getTime() > endOfGracePeriod;
};

/* —————————————————————————————————————
 * Payload Validation
 * ————————————————————————————————————— */

// ── Validate and normalize a transaction payload ──
// Returns { error } on failure, or a normalized object of parsed
// fields on success.
const validateTransactionPayload = (payload) => {
  const {
    type, category, amount, date, note, merchant, tags, payment_method,
    account_id, is_recurring, recurrence_interval, recurrence_ends_at,
    is_split, split_details, transaction_number, currency,
    bank_name, sender_name, receiver_name,
    budget_category, budget_id, receipt_url,
  } = payload;

  const numericAmount = parseTransactionAmount(amount);
  if (!TRANSACTION_TYPES.has(type)) return { error: 'Type must be income or expense.' };
  if (typeof category !== 'string' || !category.trim() || category.trim().length > 80) {
    return { error: 'A valid category is required.' };
  }
  if (numericAmount === null) {
    return { error: 'Amount must be a positive number with at most 2 decimals.' };
  }
  const parsedDate = parseTransactionDate(date);
  if (!parsedDate) return { error: 'Date must be valid.' };
  if (isFutureDate(parsedDate)) return { error: 'Transaction date cannot be more than 1 day in the future.' };
  if (currency !== undefined && currency !== null && currency !== '' && !/^[A-Z]{3}$/i.test(String(currency).trim())) {
    return { error: 'Currency must be a valid 3-letter code.' };
  }
  if (note !== undefined && note !== null && String(note).length > 500) {
    return { error: 'Note must be 500 characters or fewer.' };
  }
  if (
    account_id !== undefined &&
    account_id !== null &&
    account_id !== '' &&
    !mongoose.isValidObjectId(account_id)
  ) {
    return { error: 'Account ID is invalid.' };
  }

  // ── Build normalized output ──
  const parsed = { numericAmount, parsedDate };
  if (currency !== undefined) parsed.currency = normalizeCurrency(currency);
  if (merchant !== undefined) parsed.merchant = merchant ? String(merchant).trim() : null;
  if (tags !== undefined) {
    parsed.tags = Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean) : [];
  }
  if (payment_method !== undefined) {
    // Validate against the model enum so a bad value returns 400 rather than an
    // opaque 500 from a Mongoose ValidationError.
    if (!PAYMENT_METHODS.has(payment_method)) {
      return { error: `Invalid payment_method. Allowed: ${[...PAYMENT_METHODS].join(', ')}` };
    }
    parsed.payment_method = payment_method;
  }
  if (account_id !== undefined) parsed.account_id = account_id || null;
  if (transaction_number !== undefined) {
    parsed.transaction_number = transaction_number ? String(transaction_number).trim() : null;
  }
  if (bank_name !== undefined) {
    parsed.bank_name = bank_name ? String(bank_name).trim().slice(0, 100) : null;
  }
  if (sender_name !== undefined) {
    parsed.sender_name = sender_name ? String(sender_name).trim().slice(0, 150) : null;
  }
  if (receiver_name !== undefined) {
    parsed.receiver_name = receiver_name ? String(receiver_name).trim().slice(0, 150) : null;
  }
  if (budget_category !== undefined) {
    parsed.budget_category = budget_category ? String(budget_category).trim().slice(0, 80) : null;
  }
  if (receipt_url !== undefined) {
    parsed.receipt_url = receipt_url ? sanitizeReceiptUrl(receipt_url) : null;
  }
  if (budget_id !== undefined) {
    if (budget_id && !mongoose.isValidObjectId(budget_id)) {
      return { error: 'Budget ID is invalid.' };
    }
    parsed.budget_id = budget_id || null;
  }
  if (is_recurring !== undefined) parsed.is_recurring = Boolean(is_recurring);
  if (recurrence_interval !== undefined) {
    if (recurrence_interval !== null && !RECURRENCE_INTERVALS.has(recurrence_interval)) {
      return { error: `Invalid recurrence_interval. Allowed: ${[...RECURRENCE_INTERVALS].join(', ')}` };
    }
    parsed.recurrence_interval = recurrence_interval;
  }
  if (parsed.is_recurring && (!parsed.recurrence_interval || !RECURRENCE_INTERVALS.has(parsed.recurrence_interval))) {
    return { error: 'Recurring transactions require a valid recurrence interval (daily, weekly, monthly, yearly).' };
  }
  if (recurrence_ends_at !== undefined) {
    if (recurrence_ends_at === null || recurrence_ends_at === '') {
      parsed.recurrence_ends_at = null;
    } else {
      const endsAt = new Date(recurrence_ends_at);
      if (Number.isNaN(endsAt.getTime())) {
        return { error: 'Recurrence end date must be valid.' };
      }
      if (parsedDate && endsAt.getTime() <= parsedDate.getTime()) {
        return { error: 'Recurrence end date must be after the transaction date.' };
      }
      parsed.recurrence_ends_at = endsAt;
    }
  }
  if (is_split !== undefined) parsed.is_split = Boolean(is_split);
  if (split_details !== undefined) {
    if (!Array.isArray(split_details)) {
      return { error: 'Split details must be an array.' };
    }
    if (split_details.length > 50) {
      return { error: 'Split details cannot exceed 50 items.' };
    }
    const splitCurrency = normalizeCurrency(currency);
    const txAmountMinor = toMinorUnits(numericAmount, splitCurrency);
    let splitTotalMinor = 0;
    const normalizedSplits = [];
    for (const entry of split_details) {
      const person = typeof entry?.person === 'string' ? entry.person.trim().slice(0, 100) : '';
      if (!person) {
        return { error: 'Each split entry requires a person name.' };
      }
      const splitAmt = parseTransactionAmount(entry?.amount);
      if (splitAmt === null) {
        return { error: 'Each split amount must be a positive number with at most 2 decimals.' };
      }
      splitTotalMinor += toMinorUnits(splitAmt, splitCurrency);
      if (!Number.isSafeInteger(splitTotalMinor)) {
        return { error: 'Split total exceeds safe integer range.' };
      }
      normalizedSplits.push({
        person,
        amount: splitAmt,
        paid: Boolean(entry?.paid),
      });
    }
    if (splitTotalMinor > txAmountMinor) {
      return { error: 'Total split amounts cannot exceed the transaction amount.' };
    }
    parsed.split_details = normalizedSplits;
  }
  return parsed;
};

/* —————————————————————————————————————
 * Balance Sync
 * ————————————————————————————————————— */

const getTransactionBalance = async (userId, { session } = {}) => {
  if (!mongoose.isValidObjectId(userId)) return 0;
  const userQuery = User.findById(userId).select('currency').lean();
  const transactionQuery = Transaction.find({
      user_id: new mongoose.Types.ObjectId(String(userId)),
      is_deleted: { $ne: true },
      entry_kind: { $ne: 'transfer' },
    })
      .select('type amount amount_minor currency account_id date entry_kind import_fingerprint recurrence_instance_key category merchant note')
      .lean();
  const accountQuery = Account.find({ user_id: userId }).select('_id currency').lean();
  // MongoDB transactions do not support parallel operations on one session.
  const [user, transactions, accounts] = session
    ? [await userQuery.session(session), await transactionQuery.session(session), await accountQuery.session(session)]
    : await Promise.all([userQuery, transactionQuery, accountQuery]);
  const displayCurrency = normalizeCurrency(user?.currency);
  const accountCurrencies = new Map(
    (accounts || []).map((account) => [String(account._id), normalizeCurrency(account.currency, displayCurrency)])
  );
  // Sum in integer minor units to prevent IEEE 754 drift across large ledgers.
  let balanceMinor = 0;
  for (const transaction of dedupeTransactions(transactions, { excludeFuture: true })) {
    if (transaction.entry_kind === 'transfer') continue;
    const sourceCurrency = normalizeCurrency(
      transaction.currency || accountCurrencies.get(String(transaction.account_id || '')),
      displayCurrency
    );
    const minor = transaction.amount_minor != null && sourceCurrency === displayCurrency
      ? transaction.amount_minor
      : toMinorUnits(convertToCurrency(transaction.amount, sourceCurrency, displayCurrency), displayCurrency);
    const type = String(transaction.type || '').trim().toLowerCase();
    if (type === 'income') balanceMinor += minor;
    else if (type === 'expense') balanceMinor -= minor;
  }
  return fromMinorUnits(balanceMinor, displayCurrency);
};

// ── Calculate signed amount in user's display currency ──
const getTransactionSignedAmountForUser = async (
  userId,
  transaction,
  displayCurrency = null
) => {
  if (!transaction || !Number.isFinite(transaction.amount)) return 0;
  let currency = displayCurrency;
  if (!currency) {
    const user = await User.findById(userId).select('currency').lean();
    currency = normalizeCurrency(user?.currency);
  }
  const sourceCurrency = normalizeCurrency(transaction.currency, currency);
  const convertedAmount = convertToCurrency(transaction.amount, sourceCurrency, currency);
  const type = String(transaction.type || '').trim().toLowerCase();
  return type === 'income' ? convertedAmount : type === 'expense' ? -convertedAmount : 0;
};

// ── Incremental balance update for a user (O(1)) ──
// signedDelta is only applied if the transaction date is today or earlier.
// Future-dated transactions (allowed up to the 1-day grace window) are not
// counted until their day arrives — matching getTransactionBalance,
// which uses excludeFuture: true.
const adjustUserBalanceIncrementally = async (userId, signedDelta, txnDate = null, { session, currency = 'INR' } = {}) => {
  if (!mongoose.isValidObjectId(userId)) return 0;
  const queryOpts = session ? { session } : {};
  if (txnDate && isFutureTransaction(txnDate)) {
    const user = await User.findById(userId).select('balance').session(session || null).lean();
    return roundMoney(user?.balance || 0, currency);
  }
  const deltaMinor = toMinorUnits(signedDelta, currency);
  const delta = fromMinorUnits(deltaMinor, currency);
  if (!Number.isFinite(delta) || deltaMinor === 0) {
    const user = await User.findById(userId).select('balance').session(session || null).lean();
    return roundMoney(user?.balance || 0, currency);
  }
  // Keep authoritative minor-unit field aligned alongside legacy Number field.
  const current = await User.findById(userId).select('balance balance_minor').session(session || null).lean();
  const baseMinor = current?.balance_minor != null
    ? current.balance_minor
    : toMinorUnits(current?.balance || 0, currency);
  const nextMinor = baseMinor + deltaMinor;
  if (!Number.isSafeInteger(nextMinor)) {
    throw new RangeError('User balance exceeds safe integer range.');
  }
  const nextMajor = fromMinorUnits(nextMinor, currency);
  await User.updateOne(
    { _id: userId },
    { $set: { balance: nextMajor, balance_minor: nextMinor } },
    queryOpts
  );
  return nextMajor;
};

// ── Exact minor-unit balance adjustment for an Account (no float $inc) ──
const adjustAccountBalanceMinor = async (accountId, userId, signedDelta, accountCurrency, { session } = {}) => {
  const acc = await Account.findOne({ _id: accountId, user_id: userId })
    .select('current_balance current_balance_minor currency')
    .session(session || null)
    .lean();
  if (!acc) return null;
  const cur = normalizeCurrency(accountCurrency || acc.currency);
  const deltaMinor = toMinorUnits(signedDelta, cur);
  if (deltaMinor === 0) return acc.current_balance;
  const baseMinor = acc.current_balance_minor != null
    ? acc.current_balance_minor
    : toMinorUnits(acc.current_balance || 0, cur);
  const nextMinor = baseMinor + deltaMinor;
  if (!Number.isSafeInteger(nextMinor)) {
    throw new RangeError('Account balance exceeds safe integer range.');
  }
  const nextMajor = fromMinorUnits(nextMinor, cur);
  await Account.updateOne(
    { _id: accountId, user_id: userId },
    { $set: { current_balance: nextMajor, current_balance_minor: nextMinor } },
    session ? { session } : {}
  );
  return nextMajor;
};

// ── Recalculate and persist the user's cached balance (Reconciliation) ──
const syncUserBalance = async (userId, { session } = {}) => {
  const owner = await User.findById(userId).select('currency').session(session || null).lean();
  const displayCurrency = normalizeCurrency(owner?.currency);
  const balance = await getTransactionBalance(userId, { session });
  const balanceMinor = toMinorUnits(balance, displayCurrency);
  await User.findByIdAndUpdate(
    userId,
    { $set: { balance, balance_minor: balanceMinor } },
    session ? { session } : {}
  );
  return balance;
};

// ── Recalculate current_balance for the given accounts ──
// Runs in parallel; skips invalid ids instead of throwing.
// Converts each transaction's amount into the account's currency so mixed-currency
// accounts reconcile with accurate balances matching incremental adjustments.
const syncAccountBalances = async (userId, accountIds = [], { session } = {}) => {
  if (!userId) throw new Error('syncAccountBalances requires a userId.');
  if (!mongoose.isValidObjectId(userId)) return;

  const uniqueIds = [...new Set(accountIds.filter(Boolean).map(String))].filter(
    (id) => mongoose.isValidObjectId(id)
  );

  const syncOne = async (accountId) => {
    const account = await Account.findOne({
      _id: accountId,
      user_id: userId,
    })
      .select('initial_balance initial_balance_minor currency')
      .session(session || null)
      .lean();
    if (!account) return;

    const accountCurrency = normalizeCurrency(account.currency);

    const transactions = await Transaction.find({
      account_id: accountId,
      user_id: userId,
      is_deleted: { $ne: true },
    })
      .select('type amount amount_minor currency account_id date entry_kind import_fingerprint recurrence_instance_key category merchant note')
      .session(session || null)
      .lean();

    const deduped = dedupeTransactions(transactions, { excludeFuture: true });
    let incomeMinor = 0;
    let expenseMinor = 0;

    for (const t of deduped) {
      const txCurrency = normalizeCurrency(t.currency, accountCurrency);
      const minor = t.amount_minor != null && txCurrency === accountCurrency
        ? t.amount_minor
        : toMinorUnits(convertToCurrency(Number(t.amount) || 0, txCurrency, accountCurrency), accountCurrency);
      const lowerType = String(t.type || '').toLowerCase();
      if (lowerType === 'income') {
        incomeMinor += minor;
      } else if (lowerType === 'expense') {
        expenseMinor += minor;
      }
      if (!Number.isSafeInteger(incomeMinor) || !Number.isSafeInteger(expenseMinor)) {
        throw new RangeError('Account balance total exceeds safe integer range.');
      }
    }

    const initialMinor = account.initial_balance_minor != null
      ? account.initial_balance_minor
      : toMinorUnits(Number(account.initial_balance || 0), accountCurrency);
    const nextMinor = initialMinor + incomeMinor - expenseMinor;
    if (!Number.isSafeInteger(nextMinor)) {
      throw new RangeError('Account balance exceeds safe integer range.');
    }
    const balance = fromMinorUnits(nextMinor, accountCurrency);
    await Account.updateOne(
      { _id: accountId, user_id: userId },
      { $set: { current_balance: balance, current_balance_minor: nextMinor } },
      session ? { session } : {}
    );
  };

  // MongoDB transactions prohibit parallel ops on a single session.
  if (session) {
    for (const accountId of uniqueIds) {
      await syncOne(accountId);
    }
  } else {
    await Promise.all(uniqueIds.map(syncOne));
  }
};

/* —————————————————————————————————————
 * Recurring Transactions
 * ————————————————————————————————————— */

// ── Anchor-preserving UTC recurrence calculator ──
// Prevents month-end drift (Jan 31 → Feb 28 → Mar 31, not Mar 28) and
// preserves Feb 29 on future leap years across UTC containers.
const occurrenceAtStep = (anchorDate, interval, step = 1) => {
  const anchor = new Date(anchorDate);
  if (Number.isNaN(anchor.getTime()) || !Number.isInteger(step) || step < 1) return null;

  const h = anchor.getUTCHours();
  const min = anchor.getUTCMinutes();
  const sec = anchor.getUTCSeconds();
  const ms = anchor.getUTCMilliseconds();

  if (interval === 'daily') {
    return new Date(anchor.getTime() + step * 24 * 60 * 60 * 1000);
  }
  if (interval === 'weekly') {
    return new Date(anchor.getTime() + step * 7 * 24 * 60 * 60 * 1000);
  }
  if (interval === 'monthly') {
    const anchorDay = anchor.getUTCDate();
    const totalMonths = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + step;
    const targetYear = Math.floor(totalMonths / 12);
    const targetMonth = totalMonths % 12;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
    return new Date(Date.UTC(targetYear, targetMonth, Math.min(anchorDay, lastDay), h, min, sec, ms));
  }
  if (interval === 'yearly') {
    const anchorMonth = anchor.getUTCMonth();
    const anchorDay = anchor.getUTCDate();
    const targetYear = anchor.getUTCFullYear() + step;
    const lastDay = new Date(Date.UTC(targetYear, anchorMonth + 1, 0)).getUTCDate();
    return new Date(Date.UTC(targetYear, anchorMonth, Math.min(anchorDay, lastDay), h, min, sec, ms));
  }
  return null;
};

// Backward-compatible single-step helper (UTC-consistent)
const nextOccurrence = (date, interval) => occurrenceAtStep(date, interval, 1);

// ── Materialise overdue occurrences of recurring transactions ──
// Uses an atomic upsert keyed on `recurrence_instance_key`, so two
// concurrent requests cannot create the same instance twice. A unique
// index on { user_id, recurrence_instance_key } in models/Transaction.js
// strengthens the guarantee at the DB level.
const processRecurringForUser = async (userId) => {
  const { result } = await withMongoTransaction(async (session) => {
  // Serialize ledger writers that use this lock before taking their snapshot.
  await User.updateOne({ _id: userId }, { $inc: { ledger_revision: 1 } }, { session });
  const now = new Date();
  const templates = await Transaction.find({
    user_id: userId,
    is_recurring: true,
    is_deleted: { $ne: true },
    recurrence_interval: { $ne: null },
  }).select('+recurrence_instance_key').session(session);

  let created = 0;
  let hasMore = false;
  const affectedAccountIds = new Set();
  let userTxCount = await Transaction.countDocuments({
    user_id: userId,
    is_deleted: { $ne: true },
  }).session(session);

  for (const template of templates) {
    if (userTxCount >= USER_TRANSACTION_LIMIT) break;
    if (template.account_id) affectedAccountIds.add(String(template.account_id));

    let step = 1;
    let occurrence = occurrenceAtStep(template.date, template.recurrence_interval, step);
    let safety = 0;

    while (occurrence && occurrence <= now && safety < RECURRING_SAFETY_CAP) {
      if (userTxCount >= USER_TRANSACTION_LIMIT) break;
      if (template.recurrence_ends_at && occurrence > template.recurrence_ends_at) break;

      const instanceKey = `${template._id.toString()}:${occurrence
        .toISOString()
        .slice(0, 10)}`;

      const templateCurrency = normalizeCurrency(template.currency);
      const amountMinor = template.amount_minor != null
        ? template.amount_minor
        : toMinorUnits(template.amount, templateCurrency);

      {
        const result = await Transaction.updateOne(
          { user_id: userId, recurrence_instance_key: instanceKey },
          {
            $setOnInsert: {
              user_id: userId,
              type: template.type,
              entry_kind: 'standard',
              category: template.category,
              amount: template.amount,
              amount_minor: amountMinor,
              date: occurrence,
              note: template.note,
              currency: template.currency,
              payment_method: template.payment_method,
              location: template.location,
              tags: template.tags,
              merchant: template.merchant,
              transaction_number: template.transaction_number,
              account_id: template.account_id,
              receipt_url: template.receipt_url,
              is_one_time: true,
              is_recurring: false,
              recurrence_interval: null,
              parent_transaction_id: template._id,
              recurrence_instance_key: instanceKey,
              audit_logs: [
                { action: 'Generated recurring transaction', timestamp: new Date() },
              ],
            },
          },
          { upsert: true, session }
        );

        if (result.upsertedCount > 0) {
          created += 1;
          userTxCount += 1;
        }
      }

      step += 1;
      occurrence = occurrenceAtStep(template.date, template.recurrence_interval, step);
      safety += 1;
    }

    if (
      safety >= RECURRING_SAFETY_CAP &&
      occurrence &&
      occurrence <= now &&
      userTxCount < USER_TRANSACTION_LIMIT &&
      (!template.recurrence_ends_at || occurrence <= template.recurrence_ends_at)
    ) {
      hasMore = true;
    }
  }

  if (created > 0) {
    await syncUserBalance(userId, { session });
    await syncAccountBalances(userId, [...affectedAccountIds], { session });
  }
  return { created, hasMore };
  });
  return result;
};

/* —————————————————————————————————————
 * Recurring Cooldown
 * Prevents running heavy upsert loops on every single GET request.
 * ————————————————————————————————————— */
// Max 10,000 entries prevents unbounded memory growth.
const lastRecurringProcessMap = new LRUCache({ max: 10000, ttl: 5 * 60 * 1000 });
const RECURRING_CHECK_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
const RECURRING_LEASE_MS = 60 * 1000; // 60s self-healing multi-instance lease

// ── Durable multi-instance lease & cooldown backed by MongoDB User document ──
const acquireRecurringLease = async (userId) => {
  const now = new Date();
  const cooldownCutoff = new Date(now.getTime() - RECURRING_CHECK_COOLDOWN_MS);
  const leaseUntil = new Date(now.getTime() + RECURRING_LEASE_MS);
  const claimed = await User.findOneAndUpdate(
    {
      _id: userId,
      $and: [
        { $or: [{ recurring_processing_until: null }, { recurring_processing_until: { $lte: now } }] },
        { $or: [{ recurring_last_run_at: null }, { recurring_last_run_at: { $lte: cooldownCutoff } }] },
      ],
    },
    { $set: { recurring_processing_until: leaseUntil, recurring_last_run_at: now } },
    { returnDocument: 'after', projection: { _id: 1 } }
  ).lean();
  return Boolean(claimed);
};

const releaseRecurringLease = async (userId, { resetCooldown = false } = {}) => {
  const update = resetCooldown
    ? { $set: { recurring_processing_until: null, recurring_last_run_at: null } }
    : { $set: { recurring_processing_until: null } };
  await User.updateOne({ _id: userId }, update).catch(() => {});
};

// ── Trigger durable recurring check in background without blocking GET reads ──
const triggerRecurringCheck = (userId) => {
  if (!shouldProcessRecurring(userId)) return;
  const uid = userId;
  setImmediate(async () => {
    let leased = false;
    try {
      leased = await acquireRecurringLease(uid);
      if (!leased) return;
      const { hasMore } = await processRecurringForUser(uid);
      if (hasMore) {
        lastRecurringProcessMap.delete(String(uid));
      }
      await releaseRecurringLease(uid, { resetCooldown: Boolean(hasMore) });
    } catch (err) {
      if (leased) await releaseRecurringLease(uid, { resetCooldown: true });
      logger.error('[Transactions] Recurring background process error:', err);
    }
  });
};

// ── Return true when the fast local cooldown for this user has elapsed ──
const shouldProcessRecurring = (userId) => {
  const key = String(userId);
  const last = lastRecurringProcessMap.get(key);
  const now = Date.now();
  if (!last || now - last > RECURRING_CHECK_COOLDOWN_MS) {
    lastRecurringProcessMap.set(key, now);
    return true;
  }
  return false;
};

/* —————————————————————————————————————
 * Router Middleware
 * ————————————————————————————————————— */

// ── Auth + user-id guard + Cache-Control applied to every route ──
router.use(auth);

router.use((req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  if (!req.user || (!req.user.id && !req.user._id)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.userId = req.user.id || req.user._id;
  return next();
});

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  next();
});

/* —————————————————————————————————————
 * POST /statement/preview
 * Parse and classify bank statement files (CSV, Excel, PDF).
 * Automatically extracts credited/debited amounts, transaction IDs,
 * bank names, sender names, and receiver names.
 * ————————————————————————————————————— */
router.post('/statement/preview', handleStatementUpload, async (req, res) => {
  try {
    const fileBuffer = req.file?.buffer || null;
    const content = fileBuffer || req.body?.content;
    const fileData = req.body?.fileData;
    const rawFilename = req.file?.originalname || req.body?.filename || 'statement.csv';
    const filename = typeof rawFilename === 'string' ? rawFilename.slice(0, 255) : 'statement.csv';
    const password = typeof req.body?.password === 'string' && req.body.password.length > 0 ? req.body.password : null;
    const rawDateFormat = req.body?.dateFormat ?? req.query?.dateFormat;
    const dateFormat = typeof rawDateFormat === 'string' ? rawDateFormat : null;
    const rawAccountId = req.body?.account_id ?? req.query?.account_id ?? req.body?.accountId ?? req.query?.accountId ?? null;
    const accountId = typeof rawAccountId === 'string' ? rawAccountId : null;

    if (!content && !fileData) {
      return res.status(400).json({ error: 'Upload a statement file.' });
    }

    // ── Load user history and current count in parallel ──
    const [userTransactions, currentTxCount] = await Promise.all([
      Transaction.find({
        user_id: req.userId,
        is_deleted: { $ne: true },
      })
        .select('merchant receiver_name sender_name bank_name category note date type amount import_fingerprint account_id')
        .sort({ date: -1 })
        .limit(5000)
        .lean(),
      Transaction.countDocuments({
        user_id: req.userId,
        is_deleted: { $ne: true },
      }),
    ]);

    const parsed = await parseStatement({
      content,
      fileData,
      filename,
      userTransactions,
      password,
      dateFormat,
      accountId,
      userId: req.userId,
    });

    return res.json({
      transactions: parsed.transactions,
      summary: {
        ...parsed.summary,
        warnings: parsed.summary?.warnings || [],
        truncated: parsed.summary?.truncated || false,
        currentTxCount,
        maxLimit: USER_TRANSACTION_LIMIT,
        remainingSlots: Math.max(0, USER_TRANSACTION_LIMIT - currentTxCount),
      },
    });
  } catch (error) {
    logger.error('Statement preview failed', {
      message: error?.message,
      code: error?.code,
      filename: req.file?.originalname || req.body?.filename || 'unknown',
      hasFileBuffer: Boolean(req.file?.buffer),
      stack: error?.stack,
    });
    return res.status(400).json({
      error: error.message || 'Could not analyze this statement.',
      code: error.code || undefined,
      ocr_required: error.ocr_required || false,
    });
  }
});

/* —————————————————————————————————————
 * POST /statement/import
 * Import selected statement rows into the user's wallet.
 * Enforces the strict 1,000 transactions limit per user.
 * ————————————————————————————————————— */
router.post('/statement/import', async (req, res) => {
  const requestedRaw = Array.isArray(req.body?.transactions) ? req.body.transactions : [];
  const idemFingerprints = requestedRaw
    .map((item) => String(item?.import_fingerprint || `${item?.date || ''}|${item?.amount || ''}|${item?.note || ''}`))
    .sort();
  const idem = prepareIdempotency(req, 'statement_import', { count: requestedRaw.length, fingerprints: idemFingerprints });
  if (idem.error) return res.status(400).json({ error: idem.error });

  try {
    if (await replayIdempotencyIfExists(res, idem.query, idem.requestHash)) return;

    // ── Enforce 1,000 transactions limit per user ──
    const currentCount = await Transaction.countDocuments({
      user_id: req.userId,
      is_deleted: { $ne: true },
    });

    if (currentCount >= USER_TRANSACTION_LIMIT) {
      return res.status(400).json({
        error: `You have reached the maximum limit of ${USER_TRANSACTION_LIMIT} transactions per user. Please delete older transactions to import more.`,
      });
    }

    const remainingSlots = Math.max(0, USER_TRANSACTION_LIMIT - currentCount);

    // ── Validate the request payload ──
    const requested = Array.isArray(req.body?.transactions) ? req.body.transactions : [];
    if (!requested.length || requested.length > IMPORT_LIMIT) {
      return res.status(400).json({
        error: `Select between 1 and ${IMPORT_LIMIT} transactions to add.`,
      });
    }

    // ── Look up fingerprints and owner currency in parallel ──
    const fingerprints = requested
      .map((item) => String(item.import_fingerprint || ''))
      .filter(Boolean);

    const requestedAccountIds = [...new Set(requested
      .map((item) => item?.account_id)
      .filter((id) => mongoose.isValidObjectId(id))
      .map(String))];
    const [existingDocs, owner, ownedAccounts] = await Promise.all([
      Transaction.find({
        user_id: req.userId,
        import_fingerprint: { $in: fingerprints },
      })
        .select('import_fingerprint')
        .lean(),
      User.findById(req.userId).select('currency').lean(),
      Account.find({ _id: { $in: requestedAccountIds }, user_id: req.userId })
        .select('_id').lean(),
    ]);
    const existing = new Set(existingDocs.map((tx) => tx.import_fingerprint));
    const ownedAccountIds = new Set(ownedAccounts.map((account) => String(account._id)));

    // ── Filter and normalize the batch ──
    const batchFingerprints = new Set();
    const accepted = [];
    const defaultCurrency = normalizeCurrency(owner?.currency);
    let skipped = 0;

    for (const item of requested) {
      const safePaymentMethod = PAYMENT_METHODS.has(item.payment_method)
        ? item.payment_method
        : 'bank_transfer';
      const safeItem = {
        ...item,
        payment_method: safePaymentMethod,
      };
      const validation = validateTransactionPayload(safeItem);
      const merchant = cleanText(item.merchant || item.receiver_name).slice(0, 150) || null;
      const fingerprint = String(item.import_fingerprint || '').slice(0, 64);
      const itemAccountId = validation.account_id || null;

      if (
        validation.error ||
        !fingerprint ||
        existing.has(fingerprint) ||
        batchFingerprints.has(fingerprint) ||
        (itemAccountId && !ownedAccountIds.has(String(itemAccountId)))
      ) {
        skipped += 1;
        continue;
      }

      if (accepted.length >= remainingSlots) {
        skipped += 1;
        continue;
      }

      const effectiveTxCurrency = validation.currency || defaultCurrency;
      batchFingerprints.add(fingerprint);
      accepted.push({
        user_id: req.userId,
        account_id: itemAccountId,
        type: item.type,
        entry_kind: 'standard',
        category: cleanText(item.category).slice(0, 80),
        amount: validation.numericAmount,
        amount_minor: toMinorUnits(validation.numericAmount, effectiveTxCurrency),
        currency: effectiveTxCurrency,
        date: validation.parsedDate,
        note: cleanText(item.note).slice(0, 500) || null,
        merchant,
        bank_name: cleanText(item.bank_name).slice(0, 100) || null,
        sender_name: cleanText(item.sender_name).slice(0, 150) || null,
        receiver_name: cleanText(item.receiver_name).slice(0, 150) || null,
        payment_method: safePaymentMethod,
        counterparty_bank: cleanText(item.counterparty_bank).slice(0, 200) || null,
        transaction_number: cleanText(item.transaction_number || item.external_reference).slice(0, 100) || null,
        external_reference: cleanText(item.external_reference || item.transaction_number).slice(0, 150) || null,
        import_fingerprint: fingerprint,
        import_identity_version: item.import_identity_version === 1 ? 1 : null,
        import_source: cleanText(item.import_source || 'bank_statement').slice(0, 40),
        receipt_url: validation.receipt_url || null,
        audit_logs: [{ action: 'Imported from bank statement', timestamp: new Date() }],
      });
    }

    if (!accepted.length) {
      return res.json({
        created: 0,
        skipped,
        message: currentCount >= USER_TRANSACTION_LIMIT
          ? `Reached the ${USER_TRANSACTION_LIMIT} transaction limit.`
          : 'All selected transactions were already imported or invalid.',
      });
    }

    // A matching date, amount, and merchant is not a duplicate. Two real bank
    // entries can share all three; only the row fingerprint is an identity.
    const newTransactions = accepted;

    if (!newTransactions.length) {
      return res.json({
        created: 0,
        skipped,
        message: 'All selected transactions were already in your wallet.',
      });
    }

    // Lock the user's ledger before rechecking fingerprints. Concurrent imports
    // conflict on this document and retry against the committed ledger.
    const { result: committed } = await withMongoTransaction(async (session) => {
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, { session });
      const latestCount = await Transaction.countDocuments({ user_id: req.userId, is_deleted: { $ne: true } }).session(session);
      const latest = await Transaction.find({
        user_id: req.userId,
        import_fingerprint: { $in: newTransactions.map((tx) => tx.import_fingerprint) },
      }).select('import_fingerprint').session(session).lean();
      const seen = new Set(latest.map((tx) => tx.import_fingerprint));
      const pending = newTransactions.filter((tx) => !seen.has(tx.import_fingerprint))
        .slice(0, Math.max(0, USER_TRANSACTION_LIMIT - latestCount));
      const created = pending.length ? await Transaction.insertMany(pending, { session, ordered: true }) : [];
      const balance = created.length ? await syncUserBalance(req.userId, { session }) : null;
      const affectedAccountIds = [...new Set(created.map((tx) => tx.account_id).filter(Boolean).map(String))];
      if (affectedAccountIds.length) await syncAccountBalances(req.userId, affectedAccountIds, { session });
      const createdCount = created.length;
      const totalSkipped = skipped + (newTransactions.length - createdCount);
      const responseBody = {
        created: createdCount,
        skipped: totalSkipped,
        balance,
        userLimitReached: latestCount + createdCount >= USER_TRANSACTION_LIMIT,
        message: `${createdCount} transaction(s) added to wallet.${totalSkipped ? ` (${totalSkipped} skipped)` : ''}`,
      };
      const idempotencyRecordId = await reserveIdempotency(idem.query, idem.requestHash, session);
      await completeIdempotency(idempotencyRecordId, 201, responseBody, session);
      return { created: createdCount, balance, count: latestCount + createdCount, responseBody };
    });

    return res.status(201).json(committed.responseBody);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idem.query, idem.requestHash, 'Transactions:statementImport')) return;
    logger.error('Statement import failed:', error);
    return res.status(500).json({ error: 'Could not import the selected transactions.' });
  }
});

// ── Cursor Pagination Helpers (Sub-PR 3.1) ──
const encodeCursor = (doc) => {
  if (!doc || !doc.date || !doc._id) return null;
  const payload = {
    date: doc.date instanceof Date ? doc.date.toISOString() : new Date(doc.date).toISOString(),
    _id: String(doc._id),
  };
  return Buffer.from(JSON.stringify(payload)).toString('base64');
};

const decodeCursor = (cursorStr) => {
  if (!cursorStr || typeof cursorStr !== 'string') return null;
  try {
    const raw = Buffer.from(cursorStr, 'base64').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Cursor must be a JSON object');
    }
    const { date, _id } = parsed;
    if (!date || !_id || !mongoose.isValidObjectId(_id)) {
      throw new Error('Invalid cursor shape');
    }
    const parsedDate = new Date(date);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new Error('Invalid cursor date');
    }
    return {
      date: parsedDate,
      _id: new mongoose.Types.ObjectId(_id),
    };
  } catch {
    const error = new Error('Malformed or invalid pagination cursor.');
    error.statusCode = 400;
    throw error;
  }
};

/* —————————————————————————————————————
 * POST /process-recurring
 * Force-process recurring transactions for the authenticated user.
 * Registered before dynamic /:userId and /:id routes.
 * ————————————————————————————————————— */
router.post('/process-recurring', async (req, res) => {
  try {
    // ── Reset the cooldown since this was an explicit request ──
    lastRecurringProcessMap.set(String(req.userId), Date.now());

    // ── Process and report ──
    const { created, hasMore } = await processRecurringForUser(req.userId);
    if (hasMore) {
      lastRecurringProcessMap.delete(String(req.userId));
    }
    return res.json({
      created,
      hasMore,
      message: created
        ? `Generated ${created} recurring transaction(s).`
        : 'Recurring transactions are up to date.',
    });
  } catch (error) {
    logger.error('[Transactions] process-recurring error:', error);
    return res.status(500).json({ error: 'Failed to process recurring transactions.' });
  }
});

/* —————————————————————————————————————
 * POST /bulk-delete
 * Permanently delete many transactions owned by the authenticated user.
 * All matched documents are fully removed from the database.
 * ————————————————————————————————————— */
router.post('/bulk-delete', async (req, res) => {
  const { ids } = req.body || {};

  // ── Validate the request shape ──
  if (!Array.isArray(ids) || ids.length === 0) {
    return res.status(400).json({ error: 'Array of transaction IDs is required' });
  }

  // ── Filter to valid ObjectIds ──
  const validIds = ids.filter((id) => mongoose.isValidObjectId(id));
  if (validIds.length === 0) {
    return res.status(400).json({ error: 'No valid transaction IDs provided' });
  }

  const normalizedIds = [...new Set(validIds.map(String))].sort();
  const idem = prepareIdempotency(req, 'bulk_delete', { ids: normalizedIds });
  if (idem.error) return res.status(400).json({ error: idem.error });

  try {
    if (await replayIdempotencyIfExists(res, idem.query, idem.requestHash)) return;

    // ── Snapshot affected accounts, validate integrity guards, delete, and reconcile atomically ──
    const { result: outcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const targetDocs = await Transaction.find({
        _id: { $in: validIds },
        user_id: req.userId,
      })
        .select('_id account_id entry_kind transfer_group_id')
        .session(session || null)
        .lean();

      if (targetDocs.length === 0) {
        return { status: 200, body: { balance: await syncUserBalance(req.userId, { session }), deletedCount: 0, message: '0 transactions permanently deleted' } };
      }

      const targetIdSet = new Set(targetDocs.map((d) => String(d._id)));

      // Prevent partial deletion of paired transfer groups.
      const transferGroups = [...new Set(targetDocs.map((d) => d.transfer_group_id).filter(Boolean))];
      if (transferGroups.length > 0) {
        const allLegs = await Transaction.find({
          user_id: req.userId,
          transfer_group_id: { $in: transferGroups },
        })
          .select('_id transfer_group_id')
          .session(session || null)
          .lean();
        const missingLeg = allLegs.find((leg) => !targetIdSet.has(String(leg._id)));
        if (missingLeg) {
          return {
            status: 409,
            body: {
              error: 'Cannot delete only one leg of a transfer group. Include both legs or delete the transfer group.',
              code: 'TRANSFER_GROUP_PARTIAL',
              transfer_group_id: missingLeg.transfer_group_id,
            },
          };
        }
      }

      // Prevent deleting transactions that have linked reversals or refunds outside the delete batch.
      const targetObjectIds = targetDocs.map((d) => d._id);
      const linkedOutside = await Transaction.findOne({
        user_id: req.userId,
        _id: { $nin: targetObjectIds },
        $or: [
          { reversal_of: { $in: targetObjectIds } },
          { refund_of: { $in: targetObjectIds } },
        ],
      })
        .select('_id reversal_of refund_of')
        .session(session || null)
        .lean();
      if (linkedOutside) {
        return {
          status: 409,
          body: {
            error: 'Cannot delete a transaction that has linked reversal or refund entries.',
            code: 'HAS_LINKED_ENTRIES',
          },
        };
      }

      const idempotencyRecordId = await reserveIdempotency(idem.query, idem.requestHash, session);
      const affectedAccountIds = [...new Set(targetDocs.map((d) => d.account_id).filter(Boolean).map(String))];
      const result = await Transaction.deleteMany(
        { _id: { $in: targetObjectIds }, user_id: req.userId },
        sOpt
      );

      const balance = await syncUserBalance(req.userId, { session });
      await syncAccountBalances(req.userId, affectedAccountIds, { session });

      const body = {
        balance,
        deletedCount: result.deletedCount,
        message: `${result.deletedCount} transactions permanently deleted`,
      };
      await completeIdempotency(idempotencyRecordId, 200, body, session);
      return { status: 200, body };
    });

    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idem.query, idem.requestHash, 'Transactions:bulkDelete')) return;
    logger.error('[Transactions] bulk-delete error:', error);
    return res.status(500).json({ error: 'Unable to delete transactions.' });
  }
});

// A missing key is not proof that an in-flight transaction rolled back. The
// caller must keep the same key when retrying an uncertain operation.
const OPERATION_STATUS_SCOPES = new Set([
  'POST:/api/transactions',
  'POST:/api/transactions/transfer',
  'POST:/api/transactions/:id/reverse',
  'POST:/api/transactions/:id/refund',
]);

router.get('/operation-status/:key', async (req, res) => {
  const key = sanitizeIdempotencyKey(req.params.key);
  if (!key) return res.status(400).json({ error: 'Invalid operation key.' });
  const requestedScope = String(req.query.scope || 'POST:/api/transactions');
  if (!OPERATION_STATUS_SCOPES.has(requestedScope)) {
    return res.status(400).json({ error: 'Invalid operation scope.' });
  }
  try {
    const record = await IdempotencyKey.findOne({
      user_id: req.userId, scope: requestedScope, key,
    }).select('status status_code response_body expires_at').lean();
    if (!record) return res.status(404).json({ status: 'unknown', message: 'No completed operation was found. An in-flight operation may still commit; retry only with the same key.' });
    return res.json({ status: record.status, statusCode: record.status_code, result: record.status === 'completed' ? record.response_body : null, expiresAt: record.expires_at });
  } catch (error) {
    logger.error('[Transactions] operation status lookup error:', { errorType: error.name });
    return res.status(503).json({ error: 'Unable to determine operation status.' });
  }
});

/* —————————————————————————————————————
 * GET /reconcile/:userId
 * Read-only exact minor-unit ledger reconciliation report.
 * Never mutates stored records.
 * ————————————————————————————————————— */
router.get('/reconcile/:userId', checkOwnership('userId'), async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.userId)) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (String(req.userId) !== String(req.params.userId)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  try {
    const report = await reconcileUserLedger(req.params.userId);
    return res.json(report);
  } catch (error) {
    logger.error('[Transactions] reconcile error:', error);
    return res.status(500).json({ error: 'Unable to reconcile ledger.' });
  }
});

/* —————————————————————————————————————
 * POST /transfer
 * Atomic two-sided account transfer (debit source, credit destination).
 * Excluded from user income/expense/net balance totals.
 * Supports durable Idempotency-Key inside the same MongoDB transaction.
 * ————————————————————————————————————— */
router.post('/transfer', async (req, res) => {
  const idempKey = sanitizeIdempotencyKey(req.header('Idempotency-Key'));
  if (req.header('Idempotency-Key') && !idempKey) {
    return res.status(400).json({ error: 'Invalid Idempotency-Key.' });
  }
  const { from_account_id, to_account_id, amount, date, note } = req.body || {};
  const numericAmount = parseTransactionAmount(amount);
  if (!from_account_id || !to_account_id || !mongoose.isValidObjectId(from_account_id) || !mongoose.isValidObjectId(to_account_id)) {
    return res.status(400).json({ error: 'Valid source and destination account IDs are required.' });
  }
  if (String(from_account_id) === String(to_account_id)) {
    return res.status(400).json({ error: 'Source and destination accounts must be different.' });
  }
  if (numericAmount === null) {
    return res.status(400).json({ error: 'Amount must be a positive number with at most 2 decimals.' });
  }
  const parsedDate = parseTransactionDate(date);
  if (!parsedDate || isFutureDate(parsedDate)) {
    return res.status(400).json({ error: 'Transfer date must be valid and not in the future.' });
  }

  const scope = 'POST:/api/transactions/transfer';
  const requestHash = idempKey ? hashIdempotencyPayload({ from_account_id, to_account_id, amount: numericAmount, date: date ?? null, note: note ? String(note).trim() : null }) : null;
  const idempQuery = { user_id: req.userId, scope, key: idempKey };
  const replayExisting = async () => {
    const existing = await IdempotencyKey.findOne(idempQuery).lean();
    if (!existing) return false;
    if (existing.request_hash !== requestHash) {
      res.status(422).json({ error: 'Idempotency-Key was already used with a different request payload.', code: 'IDEMPOTENCY_KEY_REUSED' });
    } else if (existing.status === 'completed' && existing.response_body) {
      res.status(existing.status_code || 200).json({ ...existing.response_body, idempotentReplay: true });
    } else {
      res.status(409).json({ error: 'A matching transfer is already being processed.', code: 'IDEMPOTENCY_CONFLICT' });
    }
    return true;
  };

  try {
    if (idempKey && await replayExisting()) return;

    const { result: outcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const fromAcc = await Account.findOne({ _id: from_account_id, user_id: req.userId, is_active: { $ne: false } }).session(session || null).lean();
      const toAcc = await Account.findOne({ _id: to_account_id, user_id: req.userId, is_active: { $ne: false } }).session(session || null).lean();
      if (!fromAcc || !toAcc) {
        return { abort: true, status: 404, body: { error: 'Source or destination account not found or inactive.' } };
      }

      // Reserve idempotency AFTER validation so aborted requests never commit a stuck processing key.
      let idempRecordId = null;
      if (idempKey) {
        const [record] = await IdempotencyKey.create([{ ...idempQuery, request_hash: requestHash, status: 'processing' }], sOpt);
        idempRecordId = record._id;
      }

      const fromCurrency = normalizeCurrency(fromAcc.currency);
      const toCurrency = normalizeCurrency(toAcc.currency);
      const debitMinor = toMinorUnits(numericAmount, fromCurrency);
      const creditAmount = roundMoney(convertToCurrency(numericAmount, fromCurrency, toCurrency), toCurrency);
      const creditMinor = toMinorUnits(creditAmount, toCurrency);
      const transferGroupId = `TRF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      const cleanNote = note ? String(note).trim().slice(0, 500) : null;

      const transferFxSnap = fromCurrency !== toCurrency ? getExchangeRate(fromCurrency, toCurrency) : null;
      const fxMeta = transferFxSnap
        ? {
            fx_rate: transferFxSnap.rate,
            fx_base_currency: transferFxSnap.base,
            fx_source: transferFxSnap.source,
            fx_as_of: transferFxSnap.asOf,
          }
        : {};

      const [debitTx] = await Transaction.create([{
        user_id: req.userId,
        account_id: fromAcc._id,
        counterparty_account_id: toAcc._id,
        type: 'expense',
        entry_kind: 'transfer',
        transfer_group_id: transferGroupId,
        category: 'Transfer',
        amount: numericAmount,
        amount_minor: debitMinor,
        currency: fromCurrency,
        ...fxMeta,
        date: parsedDate,
        note: cleanNote || `Transfer to ${toAcc.name}`,
        payment_method: 'bank_transfer',
        transaction_number: `${transferGroupId}-OUT`,
        audit_logs: [{ action: 'Transfer Out', timestamp: new Date() }],
      }], sOpt);

      const [creditTx] = await Transaction.create([{
        user_id: req.userId,
        account_id: toAcc._id,
        counterparty_account_id: fromAcc._id,
        type: 'income',
        entry_kind: 'transfer',
        transfer_group_id: transferGroupId,
        category: 'Transfer',
        amount: creditAmount,
        amount_minor: creditMinor,
        currency: toCurrency,
        ...fxMeta,
        date: parsedDate,
        note: cleanNote || `Transfer from ${fromAcc.name}`,
        payment_method: 'bank_transfer',
        transaction_number: `${transferGroupId}-IN`,
        audit_logs: [{ action: 'Transfer In', timestamp: new Date() }],
      }], sOpt);

      if (parsedDate.getTime() <= Date.now()) {
        const fromBaseMinor = fromAcc.current_balance_minor != null ? fromAcc.current_balance_minor : toMinorUnits(fromAcc.current_balance || 0, fromCurrency);
        const toBaseMinor = toAcc.current_balance_minor != null ? toAcc.current_balance_minor : toMinorUnits(toAcc.current_balance || 0, toCurrency);
        const nextFromMinor = fromBaseMinor - debitMinor;
        const nextToMinor = toBaseMinor + creditMinor;
        await Account.updateOne(
          { _id: fromAcc._id, user_id: req.userId },
          { $set: { current_balance: fromMinorUnits(nextFromMinor, fromCurrency), current_balance_minor: nextFromMinor } },
          sOpt
        );
        await Account.updateOne(
          { _id: toAcc._id, user_id: req.userId },
          { $set: { current_balance: fromMinorUnits(nextToMinor, toCurrency), current_balance_minor: nextToMinor } },
          sOpt
        );
      }

      const payload = {
        transfer_group_id: transferGroupId,
        debit_transaction: typeof debitTx.toJSON === 'function' ? debitTx.toJSON() : debitTx,
        credit_transaction: typeof creditTx.toJSON === 'function' ? creditTx.toJSON() : creditTx,
        message: 'Transfer completed',
      };

      if (idempRecordId) {
        await IdempotencyKey.updateOne(
          { _id: idempRecordId },
          { $set: { status: 'completed', status_code: 201, response_body: payload } },
          sOpt
        );
      }

      return { abort: false, status: 201, body: payload };
    });

    if (outcome.abort && idempKey) {
      await IdempotencyKey.deleteOne({ ...idempQuery, status: 'processing' }).catch(() => {});
    }
    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idempQuery, requestHash, 'Transfer')) return;
    logger.error('[Transactions] transfer error:', error);
    return res.status(500).json({ error: 'Unable to complete transfer.' });
  }
});

/* —————————————————————————————————————
 * DELETE /transfer/:groupId
 * Atomically delete BOTH legs of a paired transfer group and restore
 * both linked account balances inside one MongoDB transaction.
 * ————————————————————————————————————— */
router.delete('/transfer/:groupId', async (req, res) => {
  const groupId = String(req.params.groupId || '').trim();
  if (!groupId || groupId.length > 100 || !/^[\w.:-]+$/.test(groupId)) {
    return res.status(400).json({ error: 'Invalid transfer group ID.' });
  }

  const idem = prepareIdempotency(req, 'transfer_delete', { groupId });
  if (idem.error) return res.status(400).json({ error: idem.error });

  try {
    if (await replayIdempotencyIfExists(res, idem.query, idem.requestHash)) return;

    const { result: outcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const legs = await Transaction.find({
        user_id: req.userId,
        transfer_group_id: groupId,
        entry_kind: 'transfer',
      })
        .session(session || null)
        .lean();

      if (legs.length === 0) {
        return { status: 404, body: { error: 'Transfer group not found.' } };
      }

      const idempotencyRecordId = await reserveIdempotency(idem.query, idem.requestHash, session);

      const affectedAccountIds = [...new Set(legs.map((l) => l.account_id).filter(Boolean).map(String))];
      await Transaction.deleteMany(
        { _id: { $in: legs.map((l) => l._id) }, user_id: req.userId },
        sOpt
      );
      await syncAccountBalances(req.userId, affectedAccountIds, { session });

      const body = {
        transfer_group_id: groupId,
        deletedCount: legs.length,
        message: 'Transfer group deleted',
      };
      await completeIdempotency(idempotencyRecordId, 200, body, session);
      return { status: 200, body };
    });

    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idem.query, idem.requestHash, 'Transactions:transferDelete')) return;
    logger.error('[Transactions] delete transfer group error:', error);
    return res.status(500).json({ error: 'Unable to delete transfer group.' });
  }
});

/* —————————————————————————————————————
 * POST /:id/refund
 * Atomic full or partial refund linked to an original transaction via `refund_of`.
 * Prevents refunding more than the remaining unrefunded amount in minor units.
 * ————————————————————————————————————— */
router.post('/:id/refund', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid transaction ID.' });
  }
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 300) : null;
  const requestedAmountRaw = req.body?.amount;
  const parsedRefundAmount = requestedAmountRaw === undefined || requestedAmountRaw === null || requestedAmountRaw === ''
    ? null
    : parseTransactionAmount(requestedAmountRaw);
  if (requestedAmountRaw !== undefined && requestedAmountRaw !== null && requestedAmountRaw !== '' && parsedRefundAmount === null) {
    return res.status(400).json({ error: 'Refund amount must be a positive number with at most 2 decimals.' });
  }
  const parsedDate = parseTransactionDate(req.body?.date);
  if (!parsedDate || isFutureDate(parsedDate)) {
    return res.status(400).json({ error: 'Refund date must be valid and not in the future.' });
  }

  const scope = 'POST:/api/transactions/:id/refund';
  const idemp = prepareIdempotency(req, scope, {
    target_id: String(req.params.id),
    amount: parsedRefundAmount,
    date: req.body?.date ?? null,
    reason,
  });
  if (idemp.error) return res.status(400).json({ error: idemp.error });

  try {
    if (idemp.key && await replayIdempotencyIfExists(res, idemp.query, idemp.requestHash)) return;

    const { result: outcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const original = await Transaction.findOne({
        _id: req.params.id,
        user_id: req.userId,
        is_deleted: { $ne: true },
      })
        .session(session || null)
        .lean();
      if (!original) {
        return { abort: true, status: 404, body: { error: 'Transaction not found.' } };
      }
      if (original.entry_kind && original.entry_kind !== 'standard') {
        return { abort: true, status: 400, body: { error: 'Only standard transactions can be refunded.' } };
      }
      const alreadyReversed = await Transaction.exists({ user_id: req.userId, reversal_of: original._id }).session(session || null);
      if (alreadyReversed) {
        return { abort: true, status: 409, body: { error: 'Cannot refund a transaction that has already been reversed.', code: 'ALREADY_REVERSED' } };
      }

      const owner = await User.findById(req.userId).select('currency').session(session || null).lean();
      const userCurrency = normalizeCurrency(owner?.currency);
      const txCurrency = normalizeCurrency(original.currency, userCurrency);
      const originalMinor = original.amount_minor != null
        ? original.amount_minor
        : toMinorUnits(original.amount, txCurrency);

      const priorRefunds = await Transaction.find({
        user_id: req.userId,
        refund_of: original._id,
        is_deleted: { $ne: true },
      })
        .select('amount amount_minor currency')
        .session(session || null)
        .lean();

      let priorRefundedMinor = 0;
      for (const rf of priorRefunds) {
        priorRefundedMinor += rf.amount_minor != null && normalizeCurrency(rf.currency, txCurrency) === txCurrency
          ? rf.amount_minor
          : toMinorUnits(convertToCurrency(rf.amount, normalizeCurrency(rf.currency, txCurrency), txCurrency), txCurrency);
      }

      const remainingMinor = originalMinor - priorRefundedMinor;
      const refundMinor = parsedRefundAmount === null
        ? remainingMinor
        : toMinorUnits(parsedRefundAmount, txCurrency);

      if (remainingMinor <= 0 || refundMinor <= 0) {
        return { abort: true, status: 400, body: { error: 'This transaction has already been fully refunded.', code: 'ALREADY_FULLY_REFUNDED' } };
      }
      if (refundMinor > remainingMinor) {
        return {
          abort: true,
          status: 400,
          body: {
            error: `Refund amount exceeds the remaining refundable amount (${fromMinorUnits(remainingMinor, txCurrency)} ${txCurrency}).`,
            code: 'REFUND_EXCEEDS_ORIGINAL',
            remaining_amount: fromMinorUnits(remainingMinor, txCurrency),
          },
        };
      }

      const refundMajor = fromMinorUnits(refundMinor, txCurrency);
      const refundType = original.type === 'income' ? 'expense' : 'income';

      // Reserve idempotency AFTER validation so aborted requests never commit a stuck processing key.
      const idempRecordId = await reserveIdempotency(idemp.query, idemp.requestHash, session);

      const [refundTx] = await Transaction.create([{
        user_id: req.userId,
        account_id: original.account_id || null,
        type: refundType,
        entry_kind: 'refund',
        refund_of: original._id,
        category: original.category,
        amount: refundMajor,
        amount_minor: refundMinor,
        currency: txCurrency,
        date: parsedDate,
        note: reason || `Refund for ${original.transaction_number || original.category}`,
        merchant: original.merchant || null,
        payment_method: original.payment_method || 'other',
        transaction_number: `RFD-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        audit_logs: [{ action: 'Refund Created', timestamp: new Date(), details: { refund_of: String(original._id), partial: refundMinor < originalMinor } }],
      }], sOpt);

      const signed = await getTransactionSignedAmountForUser(req.userId, refundTx, userCurrency);
      const balance = await adjustUserBalanceIncrementally(req.userId, signed, refundTx.date, { session, currency: userCurrency });

      if (refundTx.account_id && refundTx.date.getTime() <= Date.now()) {
        const accDoc = await Account.findOne({ _id: refundTx.account_id, user_id: req.userId }).select('currency').session(session || null).lean();
        if (accDoc) {
          const accCurrency = normalizeCurrency(accDoc.currency, userCurrency);
          const accDelta = convertToCurrency(refundTx.amount, txCurrency, accCurrency) * (refundType === 'income' ? 1 : -1);
          await adjustAccountBalanceMinor(refundTx.account_id, req.userId, accDelta, accCurrency, { session });
        }
      }

      const payload = {
        transaction: typeof refundTx.toJSON === 'function' ? refundTx.toJSON() : refundTx,
        refund_of: String(original._id),
        remaining_refundable: fromMinorUnits(remainingMinor - refundMinor, txCurrency),
        partial: refundMinor < originalMinor,
        balance,
        message: refundMinor < originalMinor ? 'Partial refund recorded' : 'Full refund recorded',
      };

      await completeIdempotency(idempRecordId, 201, payload, session);
      return { abort: false, status: 201, body: payload };
    });

    if (outcome.abort && idemp.key) {
      await IdempotencyKey.deleteOne({ ...idemp.query, status: 'processing' }).catch(() => {});
    }
    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idemp.query, idemp.requestHash, 'Refund')) return;
    logger.error('[Transactions] refund error:', error);
    return res.status(500).json({ error: 'Unable to record refund.' });
  }
});

/* —————————————————————————————————————
 * POST /:id/reverse
 * Atomic reversal entry linked to an original standard/refund transaction.
 * Prevents double reversal at both app and DB index levels.
 * ————————————————————————————————————— */
router.post('/:id/reverse', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid transaction ID.' });
  }
  const idempKey = sanitizeIdempotencyKey(req.header('Idempotency-Key'));
  if (req.header('Idempotency-Key') && !idempKey) {
    return res.status(400).json({ error: 'Invalid Idempotency-Key.' });
  }
  const reason = req.body?.reason ? String(req.body.reason).trim().slice(0, 300) : null;
  const scope = 'POST:/api/transactions/:id/reverse';
  const requestHash = idempKey ? hashIdempotencyPayload({ target_id: String(req.params.id), reason }) : null;
  const idempQuery = { user_id: req.userId, scope, key: idempKey };
  const replayExisting = async () => {
    const existing = await IdempotencyKey.findOne(idempQuery).lean();
    if (!existing) return false;
    if (existing.request_hash !== requestHash) {
      res.status(422).json({ error: 'Idempotency-Key was already used with a different request payload.', code: 'IDEMPOTENCY_KEY_REUSED' });
    } else if (existing.status === 'completed' && existing.response_body) {
      res.status(existing.status_code || 200).json({ ...existing.response_body, idempotentReplay: true });
    } else {
      res.status(409).json({ error: 'A matching reversal is already being processed.', code: 'IDEMPOTENCY_CONFLICT' });
    }
    return true;
  };

  try {
    if (idempKey && await replayExisting()) return;

    const { result: outcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const original = await Transaction.findOne({ _id: req.params.id, user_id: req.userId, is_deleted: { $ne: true } })
        .session(session || null)
        .lean();
      if (!original) {
        return { abort: true, status: 404, body: { error: 'Transaction not found.' } };
      }
      if (original.entry_kind === 'transfer') {
        return { abort: true, status: 400, body: { error: 'Transfer legs must be reversed as a paired transfer group, not individually.' } };
      }
      if (original.entry_kind === 'reversal') {
        return { abort: true, status: 400, body: { error: 'A reversal entry cannot be reversed again.' } };
      }
      const alreadyReversed = await Transaction.exists({ user_id: req.userId, reversal_of: original._id }).session(session || null);
      if (alreadyReversed) {
        return { abort: true, status: 409, body: { error: 'This transaction has already been reversed.', code: 'ALREADY_REVERSED' } };
      }
      const hasRefunds = await Transaction.exists({ user_id: req.userId, refund_of: original._id, is_deleted: { $ne: true } }).session(session || null);
      if (hasRefunds) {
        return { abort: true, status: 409, body: { error: 'Cannot reverse a transaction that already has refund entries. Issue a refund for any remaining amount instead.', code: 'HAS_REFUNDS' } };
      }

      const owner = await User.findById(req.userId).select('currency').session(session || null).lean();
      const userCurrency = normalizeCurrency(owner?.currency);
      const txCurrency = normalizeCurrency(original.currency, userCurrency);
      const revType = original.type === 'income' ? 'expense' : 'income';
      const revMinor = original.amount_minor != null ? original.amount_minor : toMinorUnits(original.amount, txCurrency);

      // Reserve idempotency AFTER validation so aborted requests never commit a stuck processing key.
      let idempRecordId = null;
      if (idempKey) {
        const [record] = await IdempotencyKey.create([{ ...idempQuery, request_hash: requestHash, status: 'processing' }], sOpt);
        idempRecordId = record._id;
      }

      const [reversalTx] = await Transaction.create([{
        user_id: req.userId,
        account_id: original.account_id || null,
        type: revType,
        entry_kind: 'reversal',
        reversal_of: original._id,
        category: original.category,
        amount: original.amount,
        amount_minor: revMinor,
        currency: txCurrency,
        date: new Date(),
        note: reason || `Reversal of ${original.transaction_number || original.category}`,
        merchant: original.merchant || null,
        payment_method: original.payment_method || 'other',
        transaction_number: `REV-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`,
        audit_logs: [{ action: 'Reversal Created', timestamp: new Date(), details: { reversal_of: String(original._id) } }],
      }], sOpt);

      const signed = await getTransactionSignedAmountForUser(req.userId, reversalTx, userCurrency);
      const balance = await adjustUserBalanceIncrementally(req.userId, signed, reversalTx.date, { session, currency: userCurrency });

      if (reversalTx.account_id) {
        const acc = await Account.findOne({ _id: reversalTx.account_id, user_id: req.userId }).select('currency current_balance current_balance_minor').session(session || null).lean();
        if (acc) {
          const accCurrency = normalizeCurrency(acc.currency, userCurrency);
          const accDeltaMinor = toMinorUnits(convertToCurrency(reversalTx.amount, txCurrency, accCurrency), accCurrency) * (revType === 'income' ? 1 : -1);
          const accBaseMinor = acc.current_balance_minor != null ? acc.current_balance_minor : toMinorUnits(acc.current_balance || 0, accCurrency);
          const nextAccMinor = accBaseMinor + accDeltaMinor;
          await Account.updateOne(
            { _id: acc._id, user_id: req.userId },
            { $set: { current_balance: fromMinorUnits(nextAccMinor, accCurrency), current_balance_minor: nextAccMinor } },
            sOpt
          );
        }
      }

      const payload = {
        transaction: typeof reversalTx.toJSON === 'function' ? reversalTx.toJSON() : reversalTx,
        reversal_of: String(original._id),
        balance,
        message: 'Transaction reversed',
      };

      if (idempRecordId) {
        await IdempotencyKey.updateOne(
          { _id: idempRecordId },
          { $set: { status: 'completed', status_code: 201, response_body: payload } },
          sOpt
        );
      }

      return { abort: false, status: 201, body: payload };
    });

    if (outcome.abort && idempKey) {
      await IdempotencyKey.deleteOne({ ...idempQuery, status: 'processing' }).catch(() => {});
    }
    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idempQuery, requestHash, 'Reverse')) return;
    if (error?.code === 11000) {
      return res.status(409).json({ error: 'This transaction has already been reversed.', code: 'ALREADY_REVERSED' });
    }
    logger.error('[Transactions] reverse error:', error);
    return res.status(500).json({ error: 'Unable to reverse transaction.' });
  }
});

/* —————————————————————————————————————
 * GET /:userId
 * List a user's transactions with cursor pagination.
 * Supports ?legacy=true for backward compatibility.
 * ————————————————————————————————————— */
router.get('/:userId', checkOwnership('userId'), async (req, res) => {
  // ── Validate and authorize the target user ──
  if (!mongoose.isValidObjectId(req.params.userId)) {
    return res.status(400).json({ error: 'Invalid user ID.' });
  }
  if (String(req.userId) !== String(req.params.userId)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }

    if (req.query.legacy === 'true' || req.query.legacy === '1') {
    try {
      triggerRecurringCheck(req.params.userId);

      const limit = Math.min(
        2000,
        Math.max(1, Number.parseInt(req.query.limit, 10) || 2000)
      );
      const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
      const skip = (page - 1) * limit;

      const transactions = await Transaction.find({
        user_id: req.params.userId,
        is_deleted: { $ne: true },
      })
        .sort({ date: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean();

      for (let i = 0; i < transactions.length; i++) {
        if (!transactions[i].id && transactions[i]._id) {
          transactions[i].id = String(transactions[i]._id);
        }
      }

      const items = dedupeTransactions(transactions, { excludeFuture: false });
      if (req.query.include_total === 'true') {
        const total = await Transaction.countDocuments({ user_id: req.params.userId, is_deleted: { $ne: true } });
        return res.json({ items, total });
      }
      return res.json(items);
    } catch (error) {
      logger.error('[Transactions] legacy list error:', error);
      return res.status(500).json({ error: 'Unable to load transactions.' });
    }
  }

  // ── Cursor-based pagination (Sub-PR 3.1) ──
  let cursorObj = null;
  if (req.query.cursor) {
    try {
      cursorObj = decodeCursor(req.query.cursor);
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Malformed or invalid pagination cursor.' });
    }
  }

  const limit = Math.min(
    200,
    Math.max(1, Number.parseInt(req.query.limit, 10) || 50)
  );

  try {
    triggerRecurringCheck(req.params.userId);

    // `{ $ne: true }` (not `false`) for consistency with every other query in the
    // codebase: documents created before `is_deleted` existed have the field
    // missing, so `false` silently hid them from listings while balances and
    // exports still counted them.
    const query = {
      user_id: req.params.userId,
      is_deleted: { $ne: true },
    };

    if (cursorObj) {
      query.$or = [
        { date: { $lt: cursorObj.date } },
        { date: cursorObj.date, _id: { $lt: cursorObj._id } },
      ];
    }

    const docs = await Transaction.find(query)
      .sort({ date: -1, _id: -1 })
      .limit(limit + 1)
      .lean();

    const hasMore = docs.length > limit;
    const rawItems = hasMore ? docs.slice(0, limit) : docs;
    const items = dedupeTransactions(rawItems, { excludeFuture: false });
    // Advance cursor using the last RAW fetched doc so deduped trailing entries
    // can never stall or rewind cursor progression.
    const lastRawItem = rawItems.length > 0 ? rawItems[rawItems.length - 1] : null;
    const nextCursor = (hasMore && lastRawItem) ? encodeCursor(lastRawItem) : null;

    const responsePayload = {
      items,
      nextCursor,
      hasMore,
    };

    // Total count is optional per spec (only computed when explicitly requested via ?total=true)
    if (req.query.total === 'true' || req.query.include_total === 'true') {
      responsePayload.total = await Transaction.countDocuments({
        user_id: req.params.userId,
        is_deleted: { $ne: true },
      });
    }

    return res.json(responsePayload);
  } catch (error) {
    logger.error('[Transactions] list error:', error);
    return res.status(500).json({ error: 'Unable to load transactions.' });
  }
});

/* —————————————————————————————————————
 * POST /
 * Create a new transaction.
 * ————————————————————————————————————— */
router.post('/', async (req, res) => {
  const idempKey = sanitizeIdempotencyKey(req.header('Idempotency-Key'));
  if (req.header('Idempotency-Key') && !idempKey) {
    return res.status(400).json({ error: 'Invalid Idempotency-Key.' });
  }
  const requestHash = idempKey ? hashIdempotencyPayload(req.body) : null;
  const idempQuery = { user_id: req.userId, scope: 'POST:/api/transactions', key: idempKey };
  const replayExisting = async () => {
    const existing = await IdempotencyKey.findOne(idempQuery).lean();
    if (!existing) return false;
    if (existing.request_hash !== requestHash) {
      res.status(422).json({ error: 'Idempotency-Key was already used with a different request payload.', code: 'IDEMPOTENCY_KEY_REUSED' });
    } else if (existing.status === 'completed' && existing.response_body) {
      res.status(existing.status_code || 200).json({ ...existing.response_body, idempotentReplay: true });
    } else {
      res.status(409).json({ error: 'A matching request is already being processed. Please wait.', code: 'IDEMPOTENCY_CONFLICT' });
    }
    return true;
  };

  try {
    // ── Validate payload before reserving idempotency lock ──
    const validation = validateTransactionPayload(req.body);
    if (validation.error) return res.status(400).json({ error: validation.error });

    if (idempKey && await replayExisting()) return;

    // ── Pre-validate ownership/limit in parallel OUTSIDE the transaction ──
    const [userTxCount, selectedAccount, selectedBudget, owner] = await Promise.all([
      Transaction.countDocuments({
        user_id: req.userId,
        is_deleted: { $ne: true },
      }),
      validation.account_id
        ? Account.findOne({ _id: validation.account_id, user_id: req.userId }).select('currency').lean()
        : Promise.resolve(null),
      validation.budget_id
        ? Budget.findOne({ _id: validation.budget_id, user_id: req.userId }).select('_id').lean()
        : Promise.resolve(null),
      User.findById(req.userId).select('currency').lean(),
    ]);

    if (userTxCount >= USER_TRANSACTION_LIMIT) {
      return res.status(400).json({
        error: `Maximum limit of ${USER_TRANSACTION_LIMIT} transactions per user reached. Please delete older transactions to create new ones.`,
      });
    }

    if (validation.account_id && !selectedAccount) {
      return res.status(400).json({ error: 'Selected account was not found.' });
    }

    if (validation.budget_id && !selectedBudget) {
      return res.status(400).json({ error: 'Selected budget was not found.' });
    }

    const userDisplayCurrency = normalizeCurrency(owner?.currency);
    const transactionCurrency = normalizeCurrency(
      validation.currency || selectedAccount?.currency || owner?.currency
    );

    const generatedTxNumber = validation.transaction_number ||
      `CW-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

    const txDocPayload = {
      user_id: req.userId,
      type: req.body.type,
      category: req.body.category.trim(),
      amount: validation.numericAmount,
      amount_minor: toMinorUnits(validation.numericAmount, transactionCurrency),
      currency: transactionCurrency,
      date: validation.parsedDate,
      note: req.body.note ? String(req.body.note).trim() : null,
      merchant: validation.merchant,
      bank_name: validation.bank_name || null,
      sender_name: validation.sender_name || null,
      receiver_name: validation.receiver_name || null,
      tags: validation.tags,
      payment_method: validation.payment_method,
      transaction_number: generatedTxNumber,
      account_id: validation.account_id || null,
      budget_category: validation.budget_category || null,
      budget_id: validation.budget_id || null,
      receipt_url: validation.receipt_url || null,
      is_recurring: validation.is_recurring,
      recurrence_interval: validation.recurrence_interval,
      recurrence_ends_at: validation.recurrence_ends_at,
      is_split: validation.is_split,
      split_details: validation.split_details,
      audit_logs: [{ action: 'Created', timestamp: new Date() }],
    };

    // ── Atomic MongoDB multi-document transaction with ledger lock + in-tx revalidation ──
    const { result: committedOutcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      // Serialize concurrent ledger writers before revalidating limit/ownership.
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const liveTxCount = await Transaction.countDocuments({
        user_id: req.userId,
        is_deleted: { $ne: true },
      }).session(session || null);
      if (liveTxCount >= USER_TRANSACTION_LIMIT) {
        return {
          abort: true,
          status: 400,
          body: { error: `Maximum limit of ${USER_TRANSACTION_LIMIT} transactions per user reached. Please delete older transactions to create new ones.` },
        };
      }

      const liveAccount = validation.account_id
        ? await Account.findOne({ _id: validation.account_id, user_id: req.userId }).select('currency').session(session || null).lean()
        : null;
      if (validation.account_id && !liveAccount) {
        return { abort: true, status: 400, body: { error: 'Selected account was not found.' } };
      }

      if (validation.budget_id) {
        const liveBudget = await Budget.findOne({ _id: validation.budget_id, user_id: req.userId }).select('_id').session(session || null).lean();
        if (!liveBudget) {
          return { abort: true, status: 400, body: { error: 'Selected budget was not found.' } };
        }
      }

      // ── Record historical FX snapshot for cross-currency durability ──
      const fxSourceCurr = normalizeCurrency(txDocPayload.currency, userDisplayCurrency);
      if (fxSourceCurr !== userDisplayCurrency) {
        const fxSnap = getExchangeRate(fxSourceCurr, userDisplayCurrency);
        if (fxSnap) {
          txDocPayload.fx_rate = fxSnap.rate;
          txDocPayload.fx_base_currency = fxSnap.base;
          txDocPayload.fx_source = fxSnap.source;
          txDocPayload.fx_as_of = fxSnap.asOf;
        }
      }

      // Reservation and completed response commit with the ledger mutation.
      const idempRecordId = idempKey
        ? await reserveIdempotency(idempQuery, requestHash, session)
        : null;
      const createdDocs = session
        ? await Transaction.create([txDocPayload], { session })
        : await Transaction.create([txDocPayload]);
      const transaction = createdDocs[0];

      const signedAmount = await getTransactionSignedAmountForUser(
        req.userId,
        transaction,
        userDisplayCurrency
      );
      const balance = await adjustUserBalanceIncrementally(
        req.userId,
        signedAmount,
        transaction.date,
        { session, currency: userDisplayCurrency }
      );

      if (transaction.account_id && transaction.date.getTime() <= Date.now()) {
        const accountCurrency = normalizeCurrency(liveAccount?.currency, userDisplayCurrency);
        const convertedToAccount = convertToCurrency(transaction.amount, transactionCurrency, accountCurrency);
        const accountSigned = transaction.type === 'income' ? convertedToAccount : -convertedToAccount;
        await adjustAccountBalanceMinor(
          transaction.account_id,
          req.userId,
          accountSigned,
          accountCurrency,
          { session }
        );
      }

      const serializedTx = typeof transaction.toJSON === 'function' ? transaction.toJSON() : transaction;
      const payload = { transaction: serializedTx, balance, message: 'Transaction added' };

      await completeIdempotency(idempRecordId, 201, payload, session);
      return { abort: false, status: 201, body: payload };
    });

    return res.status(committedOutcome.status).json(committedOutcome.body);
  } catch (error) {
    const unknownCommit = typeof error?.hasErrorLabel === 'function' && error.hasErrorLabel('UnknownTransactionCommitResult');
    if (idempKey && (error?.code === 11000 || unknownCommit)) {
      try {
        if (await replayExisting()) return;
      } catch (lookupError) {
        logger.warn('[Transactions] idempotency lookup failed', { errorType: lookupError.name });
      }
      if (unknownCommit) return res.status(503).json({ error: 'The save outcome is still being determined. Retry with the same idempotency key.', code: 'IDEMPOTENCY_OUTCOME_UNKNOWN' });
    }
    logger.error('[Transactions] create error:', error);
    if (error?.name === 'ValidationError') {
      const details = Object.values(error.errors || {}).map((e) => e.message).filter(Boolean);
      return res.status(400).json({ error: details[0] || 'Invalid transaction data.', details });
    }
    if (error?.name === 'CastError') {
      return res.status(400).json({ error: 'Invalid transaction data format.' });
    }
    return res.status(500).json({ error: 'Unable to create transaction.' });
  }
});

/* —————————————————————————————————————
 * PUT /:id
 * Update a transaction owned by the authenticated user.
 * ————————————————————————————————————— */
router.put('/:id', async (req, res) => {
  // ── Validate transaction ID ──
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid transaction ID' });
  }

  const idem = prepareIdempotency(req, 'tx_update', { id: String(req.params.id), body: req.body || {} });
  if (idem.error) return res.status(400).json({ error: idem.error });

  try {
    if (await replayIdempotencyIfExists(res, idem.query, idem.requestHash)) return;

    // ── Execute read + validation + write + balance delta inside ONE snapshot-isolated transaction ──
    const { result: outcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const t = await Transaction.findOne({
        _id: req.params.id,
        is_deleted: { $ne: true },
      }).session(session || null);
      if (!t) return { status: 404, body: { error: 'Transaction not found' } };

      if (String(t.user_id) !== String(req.userId)) {
        return { status: 403, body: { error: 'Access denied' } };
      }

      // Integrity guards: never allow independent mutation of transfer legs, reversals, refunds, or reversed/refunded originals.
      if (t.entry_kind === 'transfer') {
        return {
          status: 409,
          body: { error: 'Transfer legs cannot be modified independently. Delete and recreate the transfer group.', code: 'TRANSFER_LEG_IMMUTABLE' },
        };
      }
      if (t.entry_kind === 'reversal' || t.entry_kind === 'refund') {
        return {
          status: 409,
          body: { error: 'Reversal and refund entries are immutable audit records.', code: 'LINKED_ENTRY_IMMUTABLE' },
        };
      }
      const hasLinked = await Transaction.exists({
        user_id: req.userId,
        $or: [{ reversal_of: t._id }, { refund_of: t._id }],
      }).session(session || null);
      if (hasLinked) {
        return {
          status: 409,
          body: { error: 'Cannot modify a transaction that has linked reversal or refund entries.', code: 'HAS_LINKED_ENTRIES' },
        };
      }

      const next = { ...req.body };
      if (next.type === undefined) next.type = t.type;
      if (next.category === undefined) next.category = t.category;
      if (next.amount === undefined) next.amount = t.amount;
      if (next.date === undefined) next.date = t.date;
      if (next.account_id === undefined) next.account_id = t.account_id;

      const validation = validateTransactionPayload(next);
      if (validation.error) return { status: 400, body: { error: validation.error } };

      // Sequential session reads (MongoDB prohibits parallel ops on a single session)
      const selectedAccount = validation.account_id
        ? await Account.findOne({ _id: validation.account_id, user_id: req.userId })
            .select('currency')
            .session(session || null)
            .lean()
        : null;
      if (validation.account_id && !selectedAccount) {
        return { status: 400, body: { error: 'Selected account was not found.' } };
      }

      if (validation.budget_id) {
        const selectedBudget = await Budget.findOne({ _id: validation.budget_id, user_id: req.userId })
          .select('_id')
          .session(session || null)
          .lean();
        if (!selectedBudget) {
          return { status: 400, body: { error: 'Selected budget was not found.' } };
        }
      }

      const owner = await User.findById(req.userId)
        .select('currency')
        .session(session || null)
        .lean();

      const transactionCurrency = normalizeCurrency(
        validation.currency || selectedAccount?.currency || t.currency || owner?.currency
      );

      const previousDate = t.date;
      const previousAccountId = t.account_id;
      const oldType = t.type;
      const oldAmount = t.amount;
      const oldCurrency = t.currency;

      t.type = next.type;
      t.amount = validation.numericAmount;
      t.amount_minor = toMinorUnits(validation.numericAmount, transactionCurrency);
      t.currency = transactionCurrency;
      t.category = next.category.trim();
      t.note =
        next.note !== undefined ? (next.note ? String(next.note).trim() : null) : t.note;
      t.date = validation.parsedDate;
      t.account_id = validation.account_id || null;

      if (validation.merchant !== undefined) t.merchant = validation.merchant;
      if (validation.bank_name !== undefined) t.bank_name = validation.bank_name;
      if (validation.sender_name !== undefined) t.sender_name = validation.sender_name;
      if (validation.receiver_name !== undefined) t.receiver_name = validation.receiver_name;
      if (validation.tags !== undefined) t.tags = validation.tags;
      if (validation.payment_method !== undefined) t.payment_method = validation.payment_method;
      if (validation.transaction_number !== undefined) t.transaction_number = validation.transaction_number;
      if (validation.is_recurring !== undefined) t.is_recurring = validation.is_recurring;
      if (validation.recurrence_interval !== undefined) t.recurrence_interval = validation.recurrence_interval;
      if (validation.recurrence_ends_at !== undefined) t.recurrence_ends_at = validation.recurrence_ends_at;
      if (validation.is_split !== undefined) t.is_split = validation.is_split;
      if (validation.split_details !== undefined) t.split_details = validation.split_details;
      if (validation.budget_category !== undefined) t.budget_category = validation.budget_category;
      if (validation.budget_id !== undefined) t.budget_id = validation.budget_id;
      if (validation.receipt_url !== undefined) t.receipt_url = validation.receipt_url;

      if (!Array.isArray(t.audit_logs)) t.audit_logs = [];
      t.audit_logs.push({ action: 'Updated', timestamp: new Date() });
      if (t.audit_logs.length > 50) {
        t.audit_logs = t.audit_logs.slice(-50);
      }

      const userDisplayCurrency = normalizeCurrency(owner?.currency);
      const oldWasPast = previousDate.getTime() <= Date.now();
      const newIsPast = t.date.getTime() <= Date.now();

      const oldSigned = await getTransactionSignedAmountForUser(
        req.userId,
        { type: oldType, amount: oldAmount, currency: oldCurrency },
        userDisplayCurrency
      );
      const newSigned = await getTransactionSignedAmountForUser(req.userId, t, userDisplayCurrency);
      const delta = roundMoney((newIsPast ? newSigned : 0) - (oldWasPast ? oldSigned : 0), userDisplayCurrency);

      const oldAccId = previousAccountId ? String(previousAccountId) : null;
      const newAccId = t.account_id ? String(t.account_id) : null;

      let oldAccountCurrency = userDisplayCurrency;
      if (oldAccId) {
        if (oldAccId === newAccId && selectedAccount) {
          oldAccountCurrency = normalizeCurrency(selectedAccount.currency, userDisplayCurrency);
        } else {
          const oldAccDoc = await Account.findOne({ _id: oldAccId, user_id: req.userId })
            .select('currency')
            .session(session || null)
            .lean();
          oldAccountCurrency = normalizeCurrency(oldAccDoc?.currency, userDisplayCurrency);
        }
      }
      const newAccountCurrency = normalizeCurrency(selectedAccount?.currency, userDisplayCurrency);

      const oldConverted = convertToCurrency(oldAmount, oldCurrency, oldAccountCurrency);
      const oldAccSigned = oldType === 'income' ? oldConverted : -oldConverted;
      const newConverted = convertToCurrency(t.amount, t.currency, newAccountCurrency);
      const newAccSigned = t.type === 'income' ? newConverted : -newConverted;

      await t.save(sOpt);
      // Exclude transfer legs from User.balance adjustments.
      const isTransferLeg = t.entry_kind === 'transfer';
      const balance = isTransferLeg
        ? roundMoney((await User.findById(req.userId).select('balance').session(session || null).lean())?.balance || 0, userDisplayCurrency)
        : await adjustUserBalanceIncrementally(req.userId, delta, null, {
            session,
            currency: userDisplayCurrency,
          });

      if (oldAccId === newAccId && oldAccId) {
        const accDelta = (newIsPast ? newAccSigned : 0) - (oldWasPast ? oldAccSigned : 0);
        if (toMinorUnits(accDelta, oldAccountCurrency) !== 0) {
          await adjustAccountBalanceMinor(oldAccId, req.userId, accDelta, oldAccountCurrency, { session });
        }
      } else {
        if (oldAccId && oldWasPast) {
          await adjustAccountBalanceMinor(oldAccId, req.userId, -oldAccSigned, oldAccountCurrency, { session });
        }
        if (newAccId && newIsPast) {
          await adjustAccountBalanceMinor(newAccId, req.userId, newAccSigned, newAccountCurrency, { session });
        }
      }

      const responseBody = { transaction: t, balance, message: 'Transaction updated' };
      const idempotencyRecordId = await reserveIdempotency(idem.query, idem.requestHash, session);
      await completeIdempotency(idempotencyRecordId, 200, responseBody, session);
      return { status: 200, body: responseBody };
    });

    return res.status(outcome.status).json(outcome.body);
  } catch (error) {
    if (await handleIdempotencyError(res, error, idem.query, idem.requestHash, 'Transactions:update')) return;
    logger.error('[Transactions] update error:', error);
    if (error?.name === 'ValidationError') {
      const details = Object.values(error.errors || {}).map((e) => e.message).filter(Boolean);
      return res.status(400).json({ error: details[0] || 'Invalid transaction data.', details });
    }
    if (error?.name === 'CastError') {
      return res.status(400).json({ error: 'Invalid transaction data format.' });
    }
    return res.status(500).json({ error: 'Unable to update transaction.' });
  }
});

/* —————————————————————————————————————
 * DELETE /:id
 * Permanently delete a transaction owned by the authenticated user.
 * The document is fully removed from the database.
 * ————————————————————————————————————— */
router.delete('/:id', async (req, res) => {
  // ── Validate transaction ID ──
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ error: 'Invalid transaction ID' });
  }

  const idem = prepareIdempotency(req, 'tx_delete', { id: String(req.params.id) });
  if (idem.error) return res.status(400).json({ error: idem.error });

  try {
    if (await replayIdempotencyIfExists(res, idem.query, idem.requestHash)) return;

    // ── Pre-fetch owner currency for minor-unit precision ──
    const ownerDoc = await User.findById(req.userId).select('currency').lean();
    const userDisplayCurrency = normalizeCurrency(ownerDoc?.currency);

    // ── Atomically guard, delete transaction + reverse user/account balances ──
    const { result: txOutcome } = await withMongoTransaction(async (session) => {
      const sOpt = session ? { session } : {};
      await User.updateOne({ _id: req.userId }, { $inc: { ledger_revision: 1 } }, sOpt);

      const candidate = await Transaction.findOne({ _id: req.params.id, user_id: req.userId })
        .select('_id entry_kind transfer_group_id')
        .session(session || null)
        .lean();
      if (!candidate) return { status: 404, notFound: true };

      if (candidate.entry_kind === 'transfer') {
        return {
          status: 409,
          body: {
            error: 'Transfer legs cannot be deleted individually. Use DELETE /api/transactions/transfer/:groupId.',
            code: 'TRANSFER_GROUP_REQUIRED',
            transfer_group_id: candidate.transfer_group_id,
          },
        };
      }

      const hasLinked = await Transaction.exists({
        user_id: req.userId,
        $or: [{ reversal_of: candidate._id }, { refund_of: candidate._id }],
      }).session(session || null);
      if (hasLinked) {
        return {
          status: 409,
          body: {
            error: 'Cannot delete a transaction that has linked reversal or refund entries.',
            code: 'HAS_LINKED_ENTRIES',
          },
        };
      }

      const idempotencyRecordId = await reserveIdempotency(idem.query, idem.requestHash, session);
      const deleted = await Transaction.findOneAndDelete(
        { _id: req.params.id, user_id: req.userId },
        sOpt
      );
      if (!deleted) return { status: 404, notFound: true };

      const isTransferLeg = deleted.entry_kind === 'transfer';
      const oldSigned = isTransferLeg
        ? 0
        : await getTransactionSignedAmountForUser(
            req.userId,
            deleted,
            userDisplayCurrency
          );

      if (deleted.account_id && deleted.date && deleted.date.getTime() <= Date.now()) {
        const accountDoc = await Account.findOne({ _id: deleted.account_id, user_id: req.userId })
          .select('currency')
          .session(session || null)
          .lean();
        const accountCurrency = normalizeCurrency(accountDoc?.currency, deleted.currency);
        const converted = convertToCurrency(deleted.amount, deleted.currency, accountCurrency);
        const accDelta = deleted.type === 'income' ? -converted : converted;
        await adjustAccountBalanceMinor(
          deleted.account_id,
          req.userId,
          accDelta,
          accountCurrency,
          { session }
        );
      }

      const balance = isTransferLeg
        ? roundMoney((await User.findById(req.userId).select('balance').session(session || null).lean())?.balance || 0, userDisplayCurrency)
        : await adjustUserBalanceIncrementally(
            req.userId,
            -oldSigned,
            deleted.date,
            { session, currency: userDisplayCurrency }
          );

      const body = { balance, message: 'Transaction permanently deleted' };
      await completeIdempotency(idempotencyRecordId, 200, body, session);
      return { notFound: false, balance };
    });

    if (txOutcome.status === 409) {
      return res.status(409).json(txOutcome.body);
    }

    if (txOutcome.notFound) {
      const existsOther = await Transaction.exists({ _id: req.params.id });
      if (existsOther) {
        return res.status(403).json({ error: 'Access denied' });
      }
      return res.status(404).json({ error: 'Transaction not found' });
    }

    return res.json({ balance: txOutcome.balance, message: 'Transaction permanently deleted' });
  } catch (error) {
    if (await handleIdempotencyError(res, error, idem.query, idem.requestHash, 'Transactions:delete')) return;
    logger.error('[Transactions] delete error:', error);
    return res.status(500).json({ error: 'Unable to delete transaction.' });
  }
});

/* —————————————————————————————————————
 * Export
 * ————————————————————————————————————— */

// ── Export router and reconciliation helpers ──
router.syncUserBalance = syncUserBalance;
router.adjustUserBalanceIncrementally = adjustUserBalanceIncrementally;
router.encodeCursor = encodeCursor;
router.decodeCursor = decodeCursor;
router.isFutureDate = isFutureDate;
router.validateTransactionPayload = validateTransactionPayload;
router.parseTransactionAmount = parseTransactionAmount;
router.getTransactionSignedAmountForUser = getTransactionSignedAmountForUser;
router.nextOccurrence = nextOccurrence;
router.occurrenceAtStep = occurrenceAtStep;
router.toIsoDay = toIsoDay;
module.exports = router;
