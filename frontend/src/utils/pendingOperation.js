/* —————————————————————————————————————
 * Non-Sensitive Pending Financial Operation Tracker
 * Supports refresh recovery by remembering ONLY the opaque idempotency key,
 * owning userId, scope, and timestamp in sessionStorage.
 *
 * SECURITY: Never stores financial amounts, merchants, notes, or account IDs.
 * CORRECTNESS: A 404 / 'unknown' status response does NOT prove rollback —
 * an in-flight server mutation may still commit. Callers must keep the same
 * key when retrying an uncertain operation.
 * ————————————————————————————————————— */

const STORAGE_KEY = 'mcw-pending-op';
const MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes

export function savePendingOperation({ key, userId, scope = 'POST:/api/transactions' }) {
  if (!key || !userId) return;
  try {
    sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ key: String(key), userId: String(userId), scope: String(scope), createdAt: Date.now() })
    );
  } catch {
    /* ignore storage quota/privacy failures */
  }
}

export function getPendingOperation(expectedUserId) {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.key || !parsed?.userId) return null;
    if (Date.now() - Number(parsed.createdAt || 0) > MAX_AGE_MS) {
      clearPendingOperation();
      return null;
    }
    if (expectedUserId && String(parsed.userId) !== String(expectedUserId)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearPendingOperation(expectedKey = null) {
  try {
    if (expectedKey) {
      const current = getPendingOperation();
      if (current && current.key !== String(expectedKey)) return;
    }
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Checks authoritative backend status for a saved pending operation.
 * Returns { state: 'none' | 'completed' | 'processing' | 'unknown' | 'error', result, key, scope }.
 * Note: 'unknown' (404) explicitly means the server has no record yet — NOT confirmed rollback.
 */
export async function reconcilePendingOperation(apiClient, userId) {
  const pending = getPendingOperation(userId);
  if (!pending) return { state: 'none', result: null, key: null, scope: null };
  if (typeof apiClient?.getTransactionOperationStatus !== 'function') {
    return { state: 'error', result: null, key: pending.key, scope: pending.scope };
  }
  try {
    const res = await apiClient.getTransactionOperationStatus(pending.key, pending.scope);
    if (res?.status === 'completed') {
      clearPendingOperation(pending.key);
      return { state: 'completed', result: res.result || null, key: pending.key, scope: pending.scope };
    }
    if (res?.status === 'processing') {
      return { state: 'processing', result: null, key: pending.key, scope: pending.scope };
    }
    return { state: 'unknown', result: null, key: pending.key, scope: pending.scope };
  } catch (err) {
    if (err?.response?.status === 404) {
      return { state: 'unknown', result: null, key: pending.key, scope: pending.scope };
    }
    return { state: 'error', result: null, key: pending.key, scope: pending.scope };
  }
}
