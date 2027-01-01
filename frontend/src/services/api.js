/* —————————————————————————————————————
 * API Service
 * Central Axios client for the backend.
 *
 * Responsibilities:
 *   - Resolve the API base URL from env or fallback.
 *   - Attach a JWT to every non-public request.
 *   - Clear auth state on 401 and emit `mcw:auth-expired`.
 *   - Expose currency / avatar constants used across the app.
 *   - Provide typed methods for every backend route.
 *
 * Auth token lookup:
 *   - Accepts a `?token=` query parameter once (auto-persists).
 *   - Otherwise reads from localStorage, then sessionStorage.
 *
 * Global timeout:
 *   - 50s by default; individual operations may use shorter limits.
 * ————————————————————————————————————— */

import axios from 'axios';

import { resolveApiOrigin } from '../utils/receiptUrl';

// In development the browser uses Vite's same-origin API proxy.
export const API_URL = `${resolveApiOrigin()}/api`;
export { resolveReceiptUrl } from '../utils/receiptUrl';

/* ─────────────────────────────────────
 * Get Stored Token
 * Priority:
 *   1. localStorage under `mcw-token`.
 *   2. sessionStorage under `mcw-token`.
 * Note: Never accept arbitrary `?token=` URL parameters (session-fixation risk).
 * ───────────────────────────────────── */
export const getStoredToken = () => {
  try {
    return localStorage.getItem('mcw-token') || sessionStorage.getItem('mcw-token');
  } catch {
    return null;
  }
};

export const getStoredUser = () => {
  try {
    const raw = localStorage.getItem('mcw-user') || sessionStorage.getItem('mcw-user');
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
};

// ── Dedicated instance (never mutates the shared axios defaults) ──
// Set to 50s to seamlessly accommodate free-tier Render container cold starts
const apiClient = axios.create({ timeout: 50000 });

// --- Axios Request Interceptor for JWT ---
// ── Attaches the auth token unless the route is public ──
apiClient.interceptors.request.use((config) => {
  const requestUrl = String(config.url || '');
  const isUnauthenticatedRoute =
    requestUrl.includes('/auth/login') ||
    requestUrl.includes('/auth/register') ||
    requestUrl.includes('/auth/check-username') ||
    requestUrl.includes('/auth/resend-verification') ||
    requestUrl.includes('/auth/forgot-password') ||
    requestUrl.includes('/auth/reset-password') ||
    requestUrl.includes('/auth/verify-email') ||
    requestUrl.includes('/health');

  if (!isUnauthenticatedRoute) {
    const token = getStoredToken();
    if (token && !config.headers.Authorization) {
      config.headers.Authorization = `Bearer ${token}`;
    }
  }
  return config;
}, (error) => {
  return Promise.reject(error);
});

// --- Axios Response Interceptor: clear token on 401 & retry cold starts ---
// ── Clears auth state, retries transient cold-start failures, and broadcasts auth-expired ──
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error.config;
    // Retry a transient GET failure once. A timed-out request has already
    // consumed its full deadline, so replaying it can stall the UI for minutes.
    if (config && !config.signal?.aborted && error.code !== 'ERR_CANCELED' && !config._skipRetry && config.method?.toLowerCase() === 'get' && !config._retryCount) {
      const isTransient = error.code !== 'ECONNABORTED' && (!error.response || (error.response?.status >= 502 && error.response?.status <= 504));
      if (isTransient) {
        config._retryCount = (config._retryCount || 0) + 1;
        const delayMs = config._retryCount * 1200;
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        return apiClient(config);
      }
    }

    if (error.response?.status === 401) {
      const requestUrl = String(error.config?.url || '');
      const requestToken = String(error.config?.headers?.Authorization || '').replace(/^Bearer\s+/i, '');
      if (!requestUrl.includes('/auth/') && requestToken && requestToken === getStoredToken()) {
        const reason = error.response?.data?.reason || 'token_expired';
        window.dispatchEvent(new CustomEvent('mcw:auth-expired', {
          detail: {
            reason,
            status: error.response?.status,
            url: requestUrl,
            timestamp: Date.now()
          }
        }));
      }
    }
    // Attach a user-friendly message so callers can render it directly
    // instead of a generic "server failed".
    error.userMessage = toUserErrorMessage(error);
    return Promise.reject(error);
  }
);

/* ─────────────────────────────────────
 * Friendly error messages
 * Maps HTTP/network failures to actionable text (429 retry, 413 too
 * large, timeout/cold-start, validation detail passthrough).
 * ───────────────────────────────────── */
export const toUserErrorMessage = (err) => {
  const status = err?.response?.status;
  const serverMsg =
    err?.response?.data?.error ||
    err?.response?.data?.errors?.[0]?.msg ||
    err?.response?.data?.message;
  if (serverMsg && typeof serverMsg === 'string') {
    if (status === 429) return `${serverMsg} Please wait a moment and try again.`;
    return serverMsg;
  }
  if (status === 413) return 'That file is too large to save. Try a smaller import (under 10 MB).';
  if (status === 429) return 'Too many requests. Please wait a moment and try again.';
  if (err?.code === 'ECONNABORTED' || /timeout/i.test(err?.message || '')) {
    return 'The server is taking too long (it may be waking up). Please try again in a few seconds.';
  }
  if (!err?.response) return 'Could not reach the server. Check your connection and try again.';
  return 'Something went wrong while saving. Please try again.';
};

/* ─────────────────────────────────────
 * Currency Map
 * Symbol + display name for each supported currency.
 * ───────────────────────────────────── */
export const CURRENCIES = {
  INR: { symbol: '₹', name: 'Indian Rupee', fractionDigits: 2 },
  USD: { symbol: '$', name: 'US Dollar', fractionDigits: 2 },
  EUR: { symbol: '€', name: 'Euro', fractionDigits: 2 },
  GBP: { symbol: '£', name: 'British Pound', fractionDigits: 2 },
  JPY: { symbol: '¥', name: 'Japanese Yen', fractionDigits: 0 },
  CAD: { symbol: 'CA$', name: 'Canadian Dollar', fractionDigits: 2 },
  AUD: { symbol: 'A$', name: 'Australian Dollar', fractionDigits: 2 },
  SGD: { symbol: 'S$', name: 'Singapore Dollar', fractionDigits: 2 },
  AED: { symbol: 'د.إ', name: 'UAE Dirham', fractionDigits: 2 },
  CHF: { symbol: 'Fr', name: 'Swiss Franc', fractionDigits: 2 },
  CNY: { symbol: '¥', name: 'Chinese Yuan', fractionDigits: 2 },
  MXN: { symbol: '$', name: 'Mexican Peso', fractionDigits: 2 },
  BRL: { symbol: 'R$', name: 'Brazilian Real', fractionDigits: 2 },
  KRW: { symbol: '₩', name: 'South Korean Won', fractionDigits: 0 },
  THB: { symbol: '฿', name: 'Thai Baht', fractionDigits: 2 },
};

// ── Avatar preset names + selectable accent colors ──
export const AVATARS = ['user1', 'user2', 'user3', 'user4', 'user5'];
export const AVATAR_COLORS = ['#059669', '#06b6d4', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#f97316', '#64748b'];

/* —————————————————————————————————————
 * API Client
 * All methods return `res.data` or (for blob / silent failures) a
 * documented fallback. Interceptors handle auth and error signalling.
 * ————————————————————————————————————— */
let pendingHealthCheck = null;

export const api = {
  /* ─────────────────────────────────────
   * Health & Server Wake-Up
   * ───────────────────────────────────── */

  // ── Ping the backend; returns null on failure (used for cold-start banners & pre-warming) ──
  healthCheck: (options = {}) => {
    if (pendingHealthCheck) return pendingHealthCheck;
    pendingHealthCheck = (async () => {
      try {
      const { timeout = 15000, ...rest } = options || {};
      const res = await apiClient.get(`${API_URL}/health`, {
        ...rest,
        timeout,
        _skipRetry: true,
        validateStatus: (status) => (status >= 200 && status < 300) || status === 503,
      });
      return res.status === 200 && res.data?.status === 'OK' ? res.data : null;
      } catch {
        return null;
      } finally {
        pendingHealthCheck = null;
      }
    })();
    return pendingHealthCheck;
  },

  // ── Lightweight process liveness check (never touches DB) ──
  livenessCheck: async (options = {}) => {
    try {
      const { timeout = 5000, ...rest } = options || {};
      const res = await apiClient.get(`${API_URL}/health/live`, {
        ...rest,
        timeout,
        _skipRetry: true,
      });
      return res.status === 200 && res.data?.status === 'LIVE' ? res.data : null;
    } catch {
      return null;
    }
  },

  /* ─────────────────────────────────────
   * Auth
   * ───────────────────────────────────── */

  // A login can create a session even if its response is lost; do not replay it.
  login: async (credentials, config = {}) => {
    const res = await apiClient.post(`${API_URL}/auth/login`, credentials, config);
    return res.data;
  },

  // ── Register a new account and return { token, user } ──
  register: async (data) => {
    const res = await apiClient.post(`${API_URL}/auth/register`, data);
    return res.data;
  },

  // ── Live check if username is available ──
  // Returns { available: null, error: true } on network failure so callers
  // never mistake "offline" for "available".
  checkUsername: async (username, config = {}) => {
    try {
      const { timeout = 4000, ...rest } = config || {};
      const res = await apiClient.get(`${API_URL}/auth/check-username`, {
        ...rest,
        params: { username },
        timeout,
        _skipRetry: true,
      });
      return res.data;
    } catch (err) {
      if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError') throw err;
      return { available: null, error: true };
    }
  },

  // ── Resend email verification ──
  // Throws on failure so the UI can show an explicit error instead of a
  // false "sent" confirmation.
  resendVerification: async (email) => {
    const res = await apiClient.post(`${API_URL}/auth/resend-verification`, { email }, { timeout: 6000 });
    return res.data;
  },

  // ── Fetch the currently authenticated user ──
  getMe: async () => {
    const res = await apiClient.get(`${API_URL}/auth/me`);
    return res.data;
  },

  // ── Invalidate the current session server-side ──
  logout: async () => {
    const token = getStoredToken();
    const res = await apiClient.post(`${API_URL}/auth/logout`, undefined, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return res.data;
  },

  // ── Request a password reset email ──
  forgotPassword: async (email) => {
    const res = await apiClient.post(`${API_URL}/auth/forgot-password`, { email });
    return res.data;
  },

  // ── Reset password using a token ──
  resetPassword: async (tokenOrObj, maybePassword) => {
    const payload = typeof tokenOrObj === 'object' && tokenOrObj !== null
      ? { token: tokenOrObj.token, password: tokenOrObj.newPassword || tokenOrObj.password }
      : { token: tokenOrObj, password: maybePassword };
    const res = await apiClient.post(`${API_URL}/auth/reset-password`, payload);
    return res.data;
  },

  // ── Verify email address using a token ──
  verifyEmail: async (token) => {
    const res = await apiClient.get(`${API_URL}/auth/verify-email`, { params: { token } });
    return res.data;
  },

  /* ─────────────────────────────────────
   * Users
   * ───────────────────────────────────── */

  // ── List users in the authenticated household ──
  getAllUsers: async () => {
    const res = await apiClient.get(`${API_URL}/users`);
    return res.data;
  },

  // ── Fetch a single user by id ──
  getUser: async (id) => {
    const res = await apiClient.get(`${API_URL}/users/${id}`);
    return res.data;
  },

  // ── Create a new household user ──
  createUser: async (data) => {
    const res = await apiClient.post(`${API_URL}/users`, data);
    return res.data;
  },

  // ── Reset a user's financial data (keeps the account) ──
  resetAccount: async (id) => {
    const res = await apiClient.post(`${API_URL}/users/${id}/reset`);
    return res.data;
  },

  // ── Issue a session token for a linked household profile ──
  // Switching to ANOTHER profile requires that profile's password: the endpoint
  // mints a full session token, so it is treated as a credential operation.
  // Passing no password (or switching to your own id) skips the check server-side.
  switchUser: async (id, password) => {
    const res = await apiClient.post(`${API_URL}/users/${id}/switch`, password ? { password } : {});
    return res.data;
  },

  /* ─────────────────────────────────────
   * Transactions
   * ───────────────────────────────────── */

  // ── List a user's transactions ──
  // Load legacy-sized pages for the shared dashboard data, including older
  // records restored from backups that exceed the current creation limit.
  getTransactions: async (userId, params = {}) => {
    const merged = { ...params };
    // Explicit paging requested → single page, preserve legacy shape.
    if (merged.cursor !== undefined || merged.page !== undefined) {
      const res = await apiClient.get(`${API_URL}/transactions/${userId}`, { params: merged });
      if (Array.isArray(res.data)) return res.data;
      if (res.data && Array.isArray(res.data.items)) return res.data.items;
      return [];
    }
    const MAX_ITEMS = Math.min(10000, Math.max(1, Number.parseInt(merged.limit, 10) || 10000));
    const pageSize = Math.min(2000, MAX_ITEMS);
    const res = await apiClient.get(`${API_URL}/transactions/${userId}`, {
      params: { ...merged, legacy: 1, limit: pageSize, include_total: 'true' },
    });
    if (Array.isArray(res.data)) return res.data;
    if (Array.isArray(res.data?.items)) {
      const items = [...res.data.items];
      const total = Number(res.data.total);
      if (Number.isFinite(total)) {
        for (let page = 2; (page - 1) * pageSize < Math.min(total, MAX_ITEMS); page += 1) {
          const next = await apiClient.get(`${API_URL}/transactions/${userId}`, {
            params: { ...merged, legacy: 1, limit: pageSize, page },
          });
          if (!Array.isArray(next.data)) throw new Error('Unexpected transaction page response');
          items.push(...next.data);
        }
        items.length = Math.min(items.length, MAX_ITEMS);
        Object.defineProperty(items, 'totalCount', { value: total });
      }
      return items;
    }
    throw new Error('Unexpected transaction list response');
  },

  // ── List transactions with cursor metadata for pagination ──
  getTransactionsPaginated: async (userId, params = {}) => {
    const res = await apiClient.get(`${API_URL}/transactions/${userId}`, { params });
    return res.data;
  },  

  // ── Create a transaction (supports optional Idempotency-Key for safe retries) ──
  addTransaction: async (data, options = {}) => {
    const headers = options?.idempotencyKey
      ? { 'Idempotency-Key': String(options.idempotencyKey) }
      : undefined;
    const res = await apiClient.post(`${API_URL}/transactions`, data, headers ? { headers } : undefined);
    return res.data;
  },

  getTransactionOperationStatus: async (key, scope = 'POST:/api/transactions') => {
    const res = await apiClient.get(
      `${API_URL}/transactions/operation-status/${encodeURIComponent(key)}`,
      { params: { scope }, _skipRetry: true }
    );
    return res.data;
  },

  // ── Atomic two-sided account transfer (excluded from income/expense) ──
  transferFunds: async (data, options = {}) => {
    const headers = options?.idempotencyKey
      ? { 'Idempotency-Key': String(options.idempotencyKey) }
      : undefined;
    const res = await apiClient.post(`${API_URL}/transactions/transfer`, data, headers ? { headers } : undefined);
    return res.data;
  },

  // ── Atomic reversal entry linked to an original transaction ──
  reverseTransaction: async (id, reason = null, options = {}) => {
    const headers = options?.idempotencyKey
      ? { 'Idempotency-Key': String(options.idempotencyKey) }
      : undefined;
    const body = reason ? { reason } : {};
    const res = await apiClient.post(`${API_URL}/transactions/${encodeURIComponent(id)}/reverse`, body, headers ? { headers } : undefined);
    return res.data;
  },

  // ── Read-only exact minor-unit ledger reconciliation report ──
  reconcileLedger: async (userId) => {
    const res = await apiClient.get(`${API_URL}/transactions/reconcile/${encodeURIComponent(userId)}`);
    return res.data;
  },

  // ── Atomic paired deletion of a transfer group ──
  deleteTransferGroup: async (groupId) => {
    const res = await apiClient.delete(`${API_URL}/transactions/transfer/${encodeURIComponent(groupId)}`);
    return res.data;
  },

  // ── Atomic full or partial refund linked to an original transaction ──
  refundTransaction: async (id, data = {}, options = {}) => {
    const headers = options?.idempotencyKey
      ? { 'Idempotency-Key': String(options.idempotencyKey) }
      : undefined;
    const res = await apiClient.post(`${API_URL}/transactions/${encodeURIComponent(id)}/refund`, data, headers ? { headers } : undefined);
    return res.data;
  },

  // ── Update a transaction by id ──
  editTransaction: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/transactions/${id}`, data);
    return res.data;
  },

  // ── Soft-delete a transaction by id ──
  deleteTransaction: async (id) => {
    const res = await apiClient.delete(`${API_URL}/transactions/${id}`);
    return res.data;
  },

  // ── Force-process overdue recurring transactions ──
  processRecurringTransactions: async () => {
    const res = await apiClient.post(`${API_URL}/transactions/process-recurring`);
    return res.data;
  },

  // ── Soft-delete multiple transactions in one request ──
  bulkDeleteTransactions: async (ids) => {
    const res = await apiClient.post(`${API_URL}/transactions/bulk-delete`, { ids });
    return res.data;
  },

  // ── Analyze a bank statement (CSV, Excel, or PDF) and return classified rows ──
  previewBankStatement: async (payload, fallbackFilename = 'statement.csv') => {
    const readAsBase64 = (file) =>
      new Promise((resolve, reject) => {
        if (typeof FileReader !== 'undefined') {
          const reader = new FileReader();
          reader.onload = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const commaIdx = result.indexOf(',');
            resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
          };
          reader.onerror = () => reject(reader.error || new Error('Failed to read statement file.'));
          reader.readAsDataURL(file);
          return;
        }
        if (typeof file?.arrayBuffer === 'function') {
          file.arrayBuffer().then((buf) => {
            const bytes = new Uint8Array(buf);
            let binary = '';
            const chunk = 0x8000;
            for (let i = 0; i < bytes.length; i += chunk) {
              binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
            }
            resolve(btoa(binary));
          }).catch(reject);
          return;
        }
        reject(new Error('Unsupported file upload runtime.'));
      });

    if (typeof FormData !== 'undefined' && payload instanceof FormData) {
      const res = await apiClient.post(`${API_URL}/transactions/statement/preview`, payload);
      return res.data;
    }
    if (payload && typeof payload === 'object' && payload.file && typeof FormData !== 'undefined') {
      const filename = payload.filename || payload.file.name || fallbackFilename;
      const formData = new FormData();
      formData.append('file', payload.file);
      formData.append('filename', filename);
      if (payload.password) formData.append('password', payload.password);
      if (payload.dateFormat) formData.append('dateFormat', payload.dateFormat);
      if (payload.accountId) formData.append('accountId', payload.accountId);
      const postWithColdStartRetry = async (url, data, config = { timeout: 90000 }) => {
        try {
          return await apiClient.post(url, data, config);
        } catch (err) {
          const status = err?.response?.status;
          if (status >= 502 && status <= 504) {
            await new Promise((resolve) => setTimeout(resolve, 1500));
            return apiClient.post(url, data, config);
          }
          throw err;
        }
      };

      try {
        const res = await postWithColdStartRetry(`${API_URL}/transactions/statement/preview`, formData);
        return res.data;
      } catch (err) {
        const errMsg = String(err?.response?.data?.error || '');
        const shouldFallbackToJson =
          err?.response?.status === 400 &&
          /upload a statement file/i.test(errMsg);
        if (!shouldFallbackToJson) throw err;

        // Fallback for backends/proxies without multipart multer parsing
        const fileData = await readAsBase64(payload.file);
        const fallbackBody = { fileData, filename };
        if (payload.password) fallbackBody.password = payload.password;
        if (payload.dateFormat) fallbackBody.dateFormat = payload.dateFormat;
        if (payload.accountId) fallbackBody.accountId = payload.accountId;
        const res = await postWithColdStartRetry(`${API_URL}/transactions/statement/preview`, fallbackBody);
        return res.data;
      }
    }

    let body = {};
    if (typeof payload === 'string') {
      body = { content: payload, filename: fallbackFilename };
    } else if (payload && typeof payload === 'object') {
      body = payload;
    }
    const res = await apiClient.post(`${API_URL}/transactions/statement/preview`, body, { timeout: 90000 });
    return res.data;
  },

  // ── Import the reviewed rows from a bank statement ──
  importBankStatement: async (transactions) => {
    const res = await apiClient.post(`${API_URL}/transactions/statement/import`, { transactions }, { timeout: 90000 });
    return res.data;
  },

  /* ─────────────────────────────────────
   * Goals
   * ───────────────────────────────────── */

  // ── List a user's savings goals ──
  getGoals: async (userId) => {
    const res = await apiClient.get(`${API_URL}/goals/${userId}`);
    return res.data;
  },

  // ── Create a savings goal ──
  createGoal: async (data) => {
    const res = await apiClient.post(`${API_URL}/goals`, data);
    return res.data;
  },

  // ── Update a savings goal ──
  updateGoal: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/goals/${id}`, data);
    return res.data;
  },

  // ── Fetch persisted contribution history for a savings goal ──
  getGoalContributions: async (id) => {
    const res = await apiClient.get(`${API_URL}/goals/${id}/contributions`);
    return res.data;
  },

  // ── MongoDB-persisted workspace state (allocations, notification state, anomaly reviews, forecasting prefs) ──
  getWorkspaceState: async (userId) => {
    const res = await apiClient.get(`${API_URL}/users/${userId}/workspace-state`);
    return res.data;
  },
  saveWorkspaceState: async (userId, patch) => {
    const res = await apiClient.put(`${API_URL}/users/${userId}/workspace-state`, patch);
    return res.data;
  },

  // ── Delete a savings goal ──
  deleteGoal: async (id) => {
    const res = await apiClient.delete(`${API_URL}/goals/${id}`);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Subscriptions
   * ───────────────────────────────────── */

  // ── List a user's subscriptions ──
  getSubscriptions: async (userId) => {
    const res = await apiClient.get(`${API_URL}/subscriptions/${userId}`);
    return res.data;
  },

  // ── Create a subscription ──
  createSubscription: async (data) => {
    const res = await apiClient.post(`${API_URL}/subscriptions`, data);
    return res.data;
  },

  // ── Update a subscription ──
  updateSubscription: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/subscriptions/${id}`, data);
    return res.data;
  },

  // ── Delete a subscription ──
  deleteSubscription: async (id) => {
    const res = await apiClient.delete(`${API_URL}/subscriptions/${id}`);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Budgets
   * ───────────────────────────────────── */

  // ── List a user's budgets ──
  getBudgets: async (userId) => {
    const res = await apiClient.get(`${API_URL}/budgets/${userId}`);
    return res.data;
  },

  // ── Create a budget ──
  createBudget: async (data) => {
    const res = await apiClient.post(`${API_URL}/budgets`, data);
    return res.data;
  },

  // ── Update a budget ──
  updateBudget: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/budgets/${id}`, data);
    return res.data;
  },

  // ── Delete a budget ──
  deleteBudget: async (id) => {
    const res = await apiClient.delete(`${API_URL}/budgets/${id}`);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Accounts
   * ───────────────────────────────────── */

  // ── List a user's accounts ──
  getAccounts: async (userId) => {
    const res = await apiClient.get(`${API_URL}/accounts/${userId}`);
    return res.data;
  },

  // ── Create an account ──
  createAccount: async (data) => {
    const res = await apiClient.post(`${API_URL}/accounts`, data);
    return res.data;
  },

  // ── Update an account ──
  updateAccount: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/accounts/${id}`, data);
    return res.data;
  },

  // ── Delete an account ──
  deleteAccount: async (id) => {
    const res = await apiClient.delete(`${API_URL}/accounts/${id}`);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Scientific Calculator History
   * ───────────────────────────────────── */

  // ── List recent calculation entries for a user ──
  getCalculations: async (userId, limit = 30) => {
    const res = await apiClient.get(`${API_URL}/calculations/${userId}`, { params: { limit } });
    return res.data;
  },

  // ── Save (upsert) a calculation entry ──
  saveCalculation: async (data) => {
    const res = await apiClient.post(`${API_URL}/calculations`, data);
    return res.data;
  },

  // ── Clear all calculations for a user ──
  clearCalculations: async (userId) => {
    const res = await apiClient.delete(`${API_URL}/calculations/${userId}`, { params: { confirm: 'true' } });
    return res.data;
  },

  // ── Delete a single calculation by client id ──
  deleteCalculation: async (userId, clientId) => {
    const res = await apiClient.delete(`${API_URL}/calculations/${userId}/${encodeURIComponent(clientId)}`);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Export
   * ───────────────────────────────────── */

  // ── Download export (CSV or Excel) from the backend ──
  exportData: async (userId, options = {}) => {
    const safeId = String(userId || 'export').replace(/[^a-zA-Z0-9_-]/g, '');
    const { format = 'csv', start, end, ...rest } = options;
    const params = { format, ...rest };
    if (start) params.start = start;
    if (end) params.end = end;

    const res = await apiClient.get(`${API_URL}/export/${userId}`, {
      responseType: 'blob',
      params,
    });

    if (res.data instanceof Blob && String(res.data.type || '').includes('application/json')) {
      const errText = await res.data.text().catch(() => '');
      let errMsg = 'Export failed.';
      try {
        errMsg = JSON.parse(errText)?.error || errMsg;
      } catch {
        // Ignore non-JSON error payloads
      }
      throw new Error(errMsg);
    }

    const isXlsx = format === 'xlsx';
    const ext = isXlsx ? 'xlsx' : 'csv';
    const mime = isXlsx
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : 'text/csv;charset=utf-8;';

    const blob = new Blob([res.data], { type: mime });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    try {
      link.href = url;
      link.setAttribute('download', `MyCoinwise_export_${safeId}_${dateStamp}.${ext}`);
      document.body.appendChild(link);
      link.click();
      link.remove();
    } finally {
      setTimeout(() => window.URL.revokeObjectURL(url), 1000);
    }
    return true;
  },

  // ── Download the Excel export as a file ──
  exportToExcel: async (userId, options = {}) => {
    return api.exportData(userId, { format: 'xlsx', ...options });
  },

  /* ─────────────────────────────────────
   * AI Chat
   * The API key remains server-side.
   * ───────────────────────────────────── */

  // ── Send a chat message + history; returns the assistant reply ──
  chatWithAI: async (message, history) => {
    const res = await apiClient.post(`${API_URL}/ai/chat`, { message, history });
    return res.data;
  },

  /* ─────────────────────────────────────
   * Wealth
   * ───────────────────────────────────── */

  // ── List wealth items (hydrated with live prices) ──
  getWealthItems: async () => {
    const res = await apiClient.get(`${API_URL}/wealth/items`);
    return res.data;
  },

  // ── Create a wealth item ──
  createWealthItem: async (data) => {
    const res = await apiClient.post(`${API_URL}/wealth/items`, data);
    return res.data;
  },

  // ── Update a wealth item ──
  updateWealthItem: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/wealth/items/${id}`, data);
    return res.data;
  },

  // ── Delete a wealth item ──
  deleteWealthItem: async (id) => {
    const res = await apiClient.delete(`${API_URL}/wealth/items/${id}`);
    return res.data;
  },

  // ── Fetch net-worth history snapshots ──
  getWealthHistory: async (params) => {
    const res = await apiClient.get(`${API_URL}/wealth/history`, { params });
    return res.data;
  },

  // ── Request AI wealth insights for the given metrics ──
  getWealthAiInsights: async (payload) => {
    const res = await apiClient.post(`${API_URL}/wealth/ai-insights`, payload);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Cashflow
   * ───────────────────────────────────── */

  // ── Request AI cashflow insights; accepts an abort signal ──
  getCashflowAiInsights: async (payload, config = {}) => {
    const res = await apiClient.post(`${API_URL}/cashflow/ai-insights`, payload, config);
    return res.data;
  },

  // ── Calendar Events ────────────────────────────────────────────────────────

  // ── List a user's calendar events ──
  getEvents: async (userId) => {
    const res = await apiClient.get(`${API_URL}/events/${userId}`);
    return res.data;
  },

  // ── Create a calendar event ──
  addEvent: async (data) => {
    const res = await apiClient.post(`${API_URL}/events`, data);
    return res.data;
  },

  // ── Update a calendar event ──
  editEvent: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/events/${id}`, data);
    return res.data;
  },

  // ── Delete a calendar event ──
  deleteEvent: async (id) => {
    const res = await apiClient.delete(`${API_URL}/events/${id}`);
    return res.data;
  },

  // ── Security ──────────────────────────────────────────────────────────────

  // ── Verify current user's password for re-auth gating ──
  verifyPassword: async (userIdOrPassword, maybePassword) => {
    const password = maybePassword || userIdOrPassword;
    const res = await apiClient.post(`${API_URL}/security/verify-password`, { password });
    return res.data?.verified || res.data?.success || false;
  },

  // ── Change the current user's password ──
  changePassword: async (userId, data) => {
    const res = await apiClient.post(`${API_URL}/security/change-password`, data);
    return res.data;
  },

  // ── Change the current user's email ──
  changeEmail: async (data) => {
    const res = await apiClient.post(`${API_URL}/security/change-email`, data);
    return res.data;
  },

  // ── List the user's active sessions ──
  getActiveSessions: async () => {
    const res = await apiClient.get(`${API_URL}/security/sessions`);
    return res.data;
  },

  // ── Revoke a single session (userId unused; kept for signature compat) ──
  revokeSession: async (_userId, sessionId) => {
    const res = await apiClient.delete(`${API_URL}/security/sessions/${sessionId}`);
    return res.data;
  },

  // ── Revoke every session except the current one ──
  revokeAllOtherSessions: async () => {
    const res = await apiClient.delete(`${API_URL}/security/sessions`);
    return res.data;
  },

  // ── Notification Preferences ──────────────────────────────────────────────

  // ── Fetch notification preferences; returns null on failure (use defaults) ──
  // 401s are rethrown so auth expiry is never swallowed.
  getNotificationPreferences: async (userId) => {
    try {
      const res = await apiClient.get(`${API_URL}/users/${userId}/notifications`);
      return res.data;
    } catch (err) {
      if (err?.response?.status === 401) throw err;
      return null; // silently fail — use component defaults
    }
  },

  // ── Update notification preferences ──
  updateNotificationPreferences: async (userId, prefs) => {
    const res = await apiClient.put(`${API_URL}/users/${userId}/notifications`, prefs);
    return res.data;
  },

  // ── Advanced Preferences ──────────────────────────────────────────────────

  // ── Fetch advanced preferences; returns null on failure ──
  getAdvancedPreferences: async (userId) => {
    try {
      const res = await apiClient.get(`${API_URL}/users/${userId}/advanced-preferences`);
      return res.data;
    } catch {
      return null;
    }
  },

  // ── Update advanced preferences ──
  updateAdvancedPreferences: async (userId, prefs) => {
    const res = await apiClient.put(`${API_URL}/users/${userId}/advanced-preferences`, prefs);
    return res.data;
  },

  // ── Data Backup / Restore ─────────────────────────────────────────────────

  // ── Export the full user backup as JSON ──
  exportAllData: async (userId) => {
    const res = await apiClient.get(`${API_URL}/export/backup/${userId}`);
    return res.data;
  },

  // ── Restore a previously exported JSON backup ──
  importAllData: async (userId, data) => {
    const res = await apiClient.post(`${API_URL}/users/${userId}/import`, data);
    return res.data;
  },

  // ── Settings & Account ────────────────────────────────────────────────────

  // ── Update user settings via atomic PATCH ──
  updateSettings: async (userId, settings) => {
    const res = await apiClient.patch(`${API_URL}/users/${userId}/settings`, settings); // Now using atomic PATCH
    return res.data;
  },

  // ── Delete a user and all associated data ──
  deleteUser: async (userId) => {
    const res = await apiClient.delete(`${API_URL}/users/${userId}`);
    return res.data;
  },

  /* ─────────────────────────────────────
   * Tax Center (feature-flagged on the server)
   * ───────────────────────────────────── */

  // ── List the user's tax profiles ──
  getTaxProfiles: async () => {
    const res = await apiClient.get(`${API_URL}/tax/profiles`);
    return res.data;
  },

  // ── Create a new tax profile ──
  createTaxProfile: async (data) => {
    const res = await apiClient.post(`${API_URL}/tax/profiles`, data);
    return res.data;
  },

  // ── Update an existing tax profile ──
  updateTaxProfile: async (id, data) => {
    const res = await apiClient.put(`${API_URL}/tax/profiles/${id}`, data);
    return res.data;
  },

  // ── Delete a tax profile and its related records ──
  deleteTaxProfile: async (id) => {
    const res = await apiClient.delete(`${API_URL}/tax/profiles/${id}`);
    return res.data;
  },

  // ── Estimate annual tax; accepts an optional income override ──
  estimateTax: async (profileId, incomeOverride) => {
    const payload = { profile_id: profileId };
    if (incomeOverride !== undefined && incomeOverride !== '') payload.income_override = incomeOverride;
    const res = await apiClient.post(`${API_URL}/tax/estimate`, payload);
    return res.data;
  },

  // ── Compare India new vs. old regime for a profile ──
  compareIndiaTaxRegimes: async (profileId) => {
    const res = await apiClient.post(`${API_URL}/tax/estimate/compare`, { profile_id: profileId });
    return res.data;
  },

  // ── Estimate capital gains tax for a profile ──
  estimateCapitalGainsTax: async (profileId) => {
    const res = await apiClient.post(`${API_URL}/tax/estimate/capital-gains`, { profile_id: profileId });
    return res.data;
  },

  // ── List tax-tagged transactions, optionally filtered by profile ──
  getTaxTaggedTransactions: async (params = {}) => {
    const res = await apiClient.get(`${API_URL}/tax/tagged-transactions`, { params });
    return res.data;
  },

  // ── Tag a transaction for tax (upsert) ──
  tagTransactionForTax: async (data) => {
    const res = await apiClient.post(`${API_URL}/tax/tag`, data);
    return res.data;
  },

  // ── Remove a transaction's tax tag ──
  removeTaxTag: async (transactionId) => {
    const res = await apiClient.delete(`${API_URL}/tax/tag/${transactionId}`);
    return res.data;
  },

  // ── List tax payments, optionally scoped to a profile ──
  getTaxPayments: async (params = {}) => {
    const res = await apiClient.get(`${API_URL}/tax/payments`, { params });
    return res.data;
  },

  // ── Record a tax payment ──
  createTaxPayment: async (data) => {
    const res = await apiClient.post(`${API_URL}/tax/payments`, data);
    return res.data;
  },

  // ── Delete a tax payment ──
  deleteTaxPayment: async (id) => {
    const res = await apiClient.delete(`${API_URL}/tax/payments/${id}`);
    return res.data;
  },

  // ── List tax documents, optionally scoped to a profile ──
  getTaxDocuments: async (params = {}) => {
    const res = await apiClient.get(`${API_URL}/tax/documents`, { params });
    return res.data;
  },

  // ── Index a new tax document reference ──
  createTaxDocument: async (data) => {
    const res = await apiClient.post(`${API_URL}/tax/documents`, data);
    return res.data;
  },

  // ── Delete a tax document ──
  deleteTaxDocument: async (id) => {
    const res = await apiClient.delete(`${API_URL}/tax/documents/${id}`);
    return res.data;
  },

  // ── Fetch a tax report (json | csv | pdf via server) ──
  getTaxReport: async (profileId, format = 'json') => {
    const res = await apiClient.get(`${API_URL}/tax/report/${profileId}`, { params: { format } });
    return res.data;
  },
};
