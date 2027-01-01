const OWNER_KEY = 'mcw-financial-cache-owner';
const COLLECTIONS = ['mcw-transactions', 'mcw-goals', 'mcw-budgets', 'mcw-accounts', 'mcw-subscriptions', 'mcw-events'];

export function clearFinancialCache() {
  for (const key of [...COLLECTIONS, OWNER_KEY]) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
}

export function readFinancialCache(key, userId) {
  if (!userId || localStorage.getItem(OWNER_KEY) !== String(userId)) return [];
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function writeFinancialCache(key, userId, value) {
  if (!userId || !COLLECTIONS.includes(key) || !Array.isArray(value)) return;
  try {
    if (localStorage.getItem(OWNER_KEY) !== String(userId)) clearFinancialCache();
    localStorage.setItem(OWNER_KEY, String(userId));
    localStorage.setItem(key, JSON.stringify(value));
  } catch { /* storage may be unavailable */ }
}
