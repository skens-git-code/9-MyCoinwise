/* —————————————————————————————————————
 * Transaction Integrity Utilities
 * Helpers for detecting duplicate transactions and filtering
 * future-dated rows. Used by balance calculations, import flows,
 * recurring processing, and the dashboard.
 *
 * Exports:
 *   - dedupeTransactions      : Filter out duplicates and (optionally) future-dated rows.
 *   - isFutureTransaction     : True when a date is after the end of today.
 *   - transactionIntegrityKey : Stable identity for a transaction.
 * ————————————————————————————————————— */

// ── Normalize text for case-insensitive, whitespace-insensitive comparison ──
const normalizeText = (value) => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');

// ── Extract a YYYY-MM-DD day key from a date value ──
// String inputs already in `YYYY-MM-DD…` form are returned as-is,
// so no UTC shift is introduced. Otherwise, the value is parsed via
// `new Date()` and converted to an ISO day key.
const dayKey = (value) => {
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4}-\d{2}-\d{2})/);
    if (match) return match[1];
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

// ── True when the date is after the end of today ──
// Incorporates a 24-hour timezone grace period to prevent transactions submitted
// by users east of UTC (e.g. IST UTC+5:30, JST UTC+9, Kiribati UTC+14) from being
// falsely classified as "future" on UTC-hosted production servers (such as Render).
export const isFutureTransaction = (value, now = new Date()) => {
  if (value === null || value === undefined || value === '') return false;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return false;
  const endOfGracePeriod = new Date(now);
  endOfGracePeriod.setDate(endOfGracePeriod.getDate() + 1);
  endOfGracePeriod.setHours(23, 59, 59, 999);
  return date.getTime() > endOfGracePeriod.getTime();
};

/* —————————————————————————————————————
 * Transaction Integrity Key
 * Produces a stable identity for a transaction so duplicates can be
 * detected across imports, recurring instances, and manual rows.
 *
 * Priority:
 *   1. Import fingerprint (bank statement imports).
 *   2. Recurrence instance key (generated recurring rows).
 *   3. Composite key from date, type, amount, category, merchant,
 *      currency, and account.
 * ————————————————————————————————————— */
export const transactionIntegrityKey = (transaction) => {
  // ── Use the import fingerprint when present ──
  if (transaction?.import_fingerprint) return `import:${transaction.import_fingerprint}`;

  // ── Use the recurrence instance key when present ──
  if (transaction?.recurrence_instance_key) return `recurrence:${transaction.recurrence_instance_key}`;

  // ── Explicit transaction number (cheque, receipt number, or reference) ──
  if (transaction?.transaction_number) {
    return `txnum:${normalizeText(transaction.transaction_number)}`;
  }

  // ── Persistent database creation timestamp / ID ──
  if (transaction?.created_at) {
    const createdTime = new Date(transaction.created_at).getTime();
    if (!Number.isNaN(createdTime) && createdTime > 0) {
      return `created:${transaction._id || transaction.id || ''}:${createdTime}`;
    }
  }

  // ── Fall back to a composite manual key ──
  return [
    'manual',
    dayKey(transaction?.date),
    normalizeText(transaction?.type),
    Number(transaction?.amount || 0).toFixed(2),
    normalizeText(transaction?.category),
    normalizeText(transaction?.merchant || transaction?.note),
    normalizeText(transaction?.currency),
    String(transaction?.account_id || ''),
  ].join('|');
};

/* —————————————————————————————————————
 * Dedupe Transactions
 * Filters out duplicates and (optionally) future-dated rows.
 *
 * Behavior:
 *   - Rows with `is_deleted: true` are always excluded.
 *   - Future-dated rows are excluded when `excludeFuture` is true.
 *     Default is false to ensure valid transactions are never dropped.
 *   - Saved rows are deduplicated only by database ID. Distinct saved entries
 *     may legitimately share a reference, amount, date, and merchant.
 *   - Unsaved rows without an ID use the integrity key.
 * ————————————————————————————————————— */
export const dedupeTransactions = (transactions = [], { excludeFuture = false } = {}) => {
  const seenKeys = new Set();
  const seenIds = new Set();

  return transactions.filter((transaction) => {
    // ── Skip missing or soft-deleted rows ──
    if (!transaction || transaction.is_deleted === true) return false;

    // ── Skip future-dated rows when requested ──
    if (excludeFuture && isFutureTransaction(transaction.date)) return false;

    // ── Skip duplicates by identical database ID if present ──
    const id = transaction._id || transaction.id;
    if (id) {
      const idStr = String(id);
      if (seenIds.has(idStr)) return false;
      seenIds.add(idStr);
      return true;
    }

    // ── Skip duplicates by integrity key ──
    const key = transactionIntegrityKey(transaction);
    if (seenKeys.has(key)) return false;
    seenKeys.add(key);
    return true;
  });
};

// ── Return true when a transaction is an internal account-transfer leg ──
export const isTransferTransaction = (transaction) => transaction?.entry_kind === 'transfer';

// ── Exclude internal transfers from income/expense/cashflow aggregations ──
export const excludeTransfers = (transactions = []) =>
  transactions.filter((transaction) => !isTransferTransaction(transaction));
