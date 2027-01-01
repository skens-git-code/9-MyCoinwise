/* —————————————————————————————————————
 * Subscriptions Page
 * Recurring subscription management hub with:
 *   - Summary tiles (monthly cost, annual cost, % of income, active count).
 *   - Upcoming-charges preview for the next 30 days (cycle-aware).
 *   - Quick-add popular service presets.
 *   - Status filter tabs + search.
 *   - Per-subscription pause / resume / cancel / reactivate / delete.
 *   - Undo toast for deletes.
 *
 * Key behaviors:
 *   - Monthly equivalent is derived per cycle (daily, weekly, monthly,
 *     quarterly, yearly) for consistent cost comparisons.
 *   - Cancelled subscriptions remain in history but are excluded from
 *     active totals and the upcoming-charges preview.
 *   - Quick-add presets require the user to enter their actual price.
 *   - Billing dates are advanced using a cycle-aware helper that
 *     preserves the anchor day-of-month when possible.
 * ————————————————————————————————————— */

import React, {
  useState, useMemo, useCallback, useEffect, useRef,
} from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { FixedSizeList } from '../components/FixedSizeList';
import debounce from 'lodash.debounce';
import {
  Plus, Trash2, Edit3, RefreshCw, Calendar, TrendingDown,
  Pause, Play, XCircle, AlertCircle, Clock, CheckCircle2,
  CalendarDays, CreditCard, Zap, Tv, Music, PlaySquare, Cloud,
  Gamepad2, Package, Sparkles, Loader2, X, Palette, Search,
  ArrowUpRight, ArrowDownRight, PiggyBank, Undo2,
} from 'lucide-react';
import { useAppState, useAppActions } from '../contexts/AppContext';
import { api } from '../services/api';
import Modal from '../components/Modal';
import { useToast } from '../components/ToastProvider';
import { convertCurrency, getFallbackRatesToInr, readCachedRatesToInr } from '../utils/currencyRates';
import { dedupeTransactions, isTransferTransaction } from '../utils/transactionIntegrity';
import { projectBillingDates } from '../utils/subscriptionSchedule';
import { rafThrottle } from '../utils/performanceOptimizer';
import BrandLogo from '../components/BrandLogo';

/* ============================================================
 * Constants
 * ============================================================ */

// ── Map of named icons usable for subscription cards ──
const ICON_MAP = { Tv, Music, PlaySquare, Cloud, Gamepad2, Package, Sparkles };

// ── Preset color palette for subscription cards ──
const PRESET_COLORS = [
  '#ef4444', '#f59e0b', '#10b981', '#06b6d4',
  '#3b82f6', '#8b5cf6', '#ec4899', '#6b7280',
];

// ── Billing cycle options with approximate day counts ──
const CYCLE_OPTIONS = [
  { value: 'daily', labelKey: 'cycle_daily', fallback: 'Daily', days: 1 },
  { value: 'weekly', labelKey: 'cycle_weekly', fallback: 'Weekly', days: 7 },
  { value: 'monthly', labelKey: 'cycle_monthly', fallback: 'Monthly', days: 30 },
  { value: 'quarterly', labelKey: 'cycle_quarterly', fallback: 'Quarterly', days: 91 },
  { value: 'yearly', labelKey: 'cycle_yearly', fallback: 'Yearly', days: 365 },
];

// ── Payment method options for the form ──
const PAYMENT_METHODS = [
  { value: 'card', labelKey: 'pm_card', fallback: 'Credit / Debit Card' },
  { value: 'bank_transfer', labelKey: 'pm_bank', fallback: 'Bank Transfer / Direct Debit' },
  { value: 'upi', labelKey: 'pm_upi', fallback: 'UPI' },
  { value: 'wallet', labelKey: 'pm_wallet', fallback: 'Digital Wallet / PayPal' },
  { value: 'other', labelKey: 'pm_other', fallback: 'Other' },
];

// Presets identify services only; users enter their actual price.
const PRESETS = [
  { name: 'Netflix', icon: 'Tv', color: '#ef4444' },
  { name: 'Spotify', icon: 'Music', color: '#10b981' },
  { name: 'YouTube Premium', icon: 'PlaySquare', color: '#f59e0b' },
  { name: 'Apple iCloud', icon: 'Cloud', color: '#6b7280' },
  { name: 'Discord Nitro', icon: 'Gamepad2', color: '#059669' },
  { name: 'Xbox Game Pass', icon: 'Gamepad2', color: '#10b981' },
  { name: 'Amazon Prime', icon: 'Package', color: '#f59e0b' },
  { name: 'Disney+', icon: 'Sparkles', color: '#06b6d4' },
];

// ── Milliseconds per day ──
const DAYS_MS = 1000 * 60 * 60 * 24;

// ── Compare two ids across string / ObjectId representations ──
const matchesId = (a, b) => String(a ?? '') === String(b ?? '');

/* ============================================================
 * Helpers
 * ============================================================ */

// ── Zero-pad a number to 2 digits ──
const pad2 = (n) => String(n).padStart(2, '0');

// ── Coerce a value into a finite number with a fallback ──
const safeNumber = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

// ── Round to two decimals ──
const toFixed2 = (n) => Math.round(safeNumber(n) * 100) / 100;

// ── Normalize a date into YYYY-MM-DD local string ──
const toLocalDateInput = (value) => {
  if (!value) return '';
  if (typeof value === 'string') {
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

// ── Parse YYYY-MM-DD as a local Date (never UTC) ──
const parseLocalDate = (value) => {
  if (!value) return null;
  if (typeof value === 'string') {
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) {
      const year = Number(m[1]); const month = Number(m[2]) - 1; const day = Number(m[3]);
      const d = new Date(year, month, day);
      return d.getFullYear() === year && d.getMonth() === month && d.getDate() === day ? d : null;
    }
  }
  const d = value instanceof Date ? new Date(value) : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

// ── Start-of-today in local time ──
const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

// ── Whole-day difference between two dates ──
const daysBetween = (a, b) =>
  Math.round((a.getTime() - b.getTime()) / DAYS_MS);

/** Compute the monthly equivalent cost of a subscription. */
const getMonthlyEquivalent = (sub) => {
  if (!sub || sub.is_active === false || sub.is_paused || sub.cancelled_at) return 0;
  const amt = safeNumber(sub.amount, 0);
  switch (sub.cycle) {
    case 'yearly': return amt / 12;
    case 'quarterly': return amt / 3;
    case 'weekly': return amt * (52 / 12);
    case 'daily': return amt * (365.25 / 12);
    case 'monthly':
    default: return amt;
  }
};

/** Humanize a cycle for display. */
const getCycleLabel = (cycle, t) => {
  const opt = CYCLE_OPTIONS.find((c) => c.value === cycle);
  if (!opt) return cycle || 'monthly';
  return t?.(opt.labelKey) || opt.fallback;
};

const getNextBillDates = (sub, count = 32, now = new Date()) =>
  projectBillingDates(sub.next_billing_date, sub.cycle || 'monthly', now, count);

/* ============================================================
 * Main Component
 * ============================================================ */
export default function Subscriptions() {
  // ── App context: data + i18n + currency + actions ──
  const {
    currency,
    user,
    subscriptions: rawSubs = [],
    accounts = [],
    transactions = [],
    USER_ID,
    lang = 'en',
    loading: contextLoading,
  } = useAppState();
  const {
    fmt: actionFmt,
    refetch,
    t,
  } = useAppActions();
  const { showToast } = useToast();
  const prefersReducedMotion = useReducedMotion();

  // ── Robust currency formatter with multiple layers of fallback ──
  const fmt = useCallback(
    (amount) => {
      if (typeof actionFmt === 'function') {
        try {
          const res = actionFmt(amount);
          if (res != null) return res;
        } catch {
          // fall through to fallback
        }
      }
      const num = Number(amount || 0);
      const symbol = currency === 'USD' ? '$' : (currency === 'EUR' ? '€' : '₹');
      return `${symbol}${num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    },
    [actionFmt, currency]
  );

  // ── Translation helper with inline fallback ──
  const tr = useCallback((key, fallback) => t?.(key) || fallback, [t]);

  // ── Locale derived from the app language ──
  const locale = useMemo(() => {
    const map = { en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', bgc: 'hi-IN', kn: 'kn-IN' };
    return map[lang] || 'en-IN';
  }, [lang]);

  const targetCurrency = currency || user?.currency || 'INR';
  const rates = useMemo(() => readCachedRatesToInr() || getFallbackRatesToInr(), []);
  const subs = useMemo(() => rawSubs.map(sub => { const converted = convertCurrency(safeNumber(sub.amount), sub.currency || targetCurrency, targetCurrency, rates); return { ...sub, originalAmount: sub.amount, amount: converted ?? 0, conversionUnavailable: converted === null }; }), [rawSubs, targetCurrency, rates]);
  const accountCurrencies = useMemo(() => new Map(accounts.map(account => [String(account.id || account._id), account.currency || targetCurrency])), [accounts, targetCurrency]);

  /* ---------------- UI State ---------------- */

  // ── Modal visibility + target state ──
  const [showAdd, setShowAdd] = useState(false);
  const [editingSub, setEditingSub] = useState(null);
  const [subToDelete, setSubToDelete] = useState(null);
  const [subToCancel, setSubToCancel] = useState(null);

  // ── Filter + search ──
  // Refresh date-sensitive projections at the next local midnight or on return to the tab.
  const [todayKey, setTodayKey] = useState(() => toLocalDateInput(new Date()));
  useEffect(() => {
    let timer;
    const updateDay = () => {
      setTodayKey(toLocalDateInput(new Date()));
      const next = new Date(); next.setHours(24, 0, 0, 0);
      clearTimeout(timer);
      timer = setTimeout(updateDay, Math.max(1000, next.getTime() - Date.now() + 50));
    };
    const onVisible = () => { if (document.visibilityState === 'visible') updateDay(); };
    updateDay();
    window.addEventListener('focus', updateDay);
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearTimeout(timer); window.removeEventListener('focus', updateDay); document.removeEventListener('visibilitychange', onVisible); };
  }, []);

  const [statusFilter, setStatusFilter] = useState('all');
  const [sortBy, setSortBy] = useState('name');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');

  const debouncedSetSearch = useMemo(
    () => debounce((val) => setSearch(val), 300),
    []
  );

  useEffect(() => {
    return () => {
      debouncedSetSearch.cancel();
    };
  }, [debouncedSetSearch]);

  const handleSearchChange = useCallback((e) => {
    const val = e.target.value;
    setSearchInput(val);
    debouncedSetSearch(val);
  }, [debouncedSetSearch]);

  // ── Dynamic Mobile Viewport & Virtual Keypad Height Tracking for Modal ──
  const isFormModalOpen = showAdd || editingSub !== null;
  useEffect(() => {
    if (!isFormModalOpen || typeof window === 'undefined') return undefined;

    const updateViewportBounds = rafThrottle(() => {
      const vv = window.visualViewport;
      const height = vv ? vv.height : window.innerHeight;
      const offsetTop = vv ? vv.offsetTop : 0;
      document.documentElement.style.setProperty('--tx-modal-viewport-height', `${height}px`);
      document.documentElement.style.setProperty('--tx-modal-viewport-offset-top', `${offsetTop}px`);
    });

    updateViewportBounds();

    const vv = window.visualViewport;
    if (vv) {
      vv.addEventListener('resize', updateViewportBounds);
      vv.addEventListener('scroll', updateViewportBounds);
    }
    return () => {
      updateViewportBounds.cancel();
      if (vv) {
        vv.removeEventListener('resize', updateViewportBounds);
        vv.removeEventListener('scroll', updateViewportBounds);
      }
      document.documentElement.style.removeProperty('--tx-modal-viewport-height');
      document.documentElement.style.removeProperty('--tx-modal-viewport-offset-top');
    };
  }, [isFormModalOpen]);


  /* ---------------- Independent Loading Flags ---------------- */

  // ── Per-action in-flight flags ──
  const [isSaving, setIsSaving] = useState(false);
  const [actingIds, setActingIds] = useState(() => new Set()); // per-sub pause/resume/delete
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);

  /* ---------------- Form State ---------------- */

  // ── Fields for the add/edit subscription form ──
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('');
  const [cycle, setCycle] = useState('monthly');
  const [icon, setIcon] = useState('💳');
  const [color, setColor] = useState('#059669');
  const [nextBillingDate, setNextBillingDate] = useState('');
  const [notes, setNotes] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('card');
  const [formError, setFormError] = useState('');
  const saveInFlightRef = useRef(false);

  /* ---------------- Undo State ---------------- */

  // ── Undo toast: label + restore function + auto-dismiss timer ──
  const [undoAction, setUndoAction] = useState(null);
  const undoTimerRef = useRef(null);

  // ── Clear pending undo timer on unmount ──
  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  // ── Show the undo bar for 6 seconds ──
  const armUndo = useCallback((label, restoreFn) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoAction({ label, restoreFn });
    undoTimerRef.current = setTimeout(() => setUndoAction(null), 6000);
  }, []);

  // ── Execute the pending undo action ──
  const runUndo = useCallback(async () => {
    if (!undoAction) return;
    const { restoreFn } = undoAction;
    setUndoAction(null);
    try {
      await restoreFn();
      await refetch();
      showToast('success', tr('undo_success', 'Restored'));
    } catch {
      showToast('error', tr('undo_failed', 'Could not undo'));
    }
  }, [undoAction, refetch, showToast, tr]);

  /* ============================================================
   * Derived Metrics
   * ============================================================ */

  // ── Subscription buckets by status ──
  const activeSubs = useMemo(
    () => subs.filter((s) => s.is_active !== false && !s.is_paused && !s.cancelled_at),
    [subs]
  );

  const pausedSubs = useMemo(
    () => subs.filter((s) => s.is_paused && !s.cancelled_at),
    [subs]
  );

  const cancelledSubs = useMemo(
    () => subs.filter((s) => s.cancelled_at),
    [subs]
  );

  // ── Monthly and annual recurring cost of active subscriptions ──
  const monthlyTotal = useMemo(
    () => activeSubs.reduce((sum, s) => sum + getMonthlyEquivalent(s), 0),
    [activeSubs]
  );
  const yearlyTotal = monthlyTotal * 12;

  /** Average monthly income over the last 90 days (better than all-time). */
  const avgMonthlyIncome = useMemo(() => {
    if (!Array.isArray(transactions) || transactions.length === 0) return 0;
    const cutoff = parseLocalDate(todayKey) || new Date();
    cutoff.setDate(cutoff.getDate() - 90);
    const now = new Date();
    const clean = dedupeTransactions(transactions, { excludeFuture: false });
    const originals = new Map(clean.map(tx => [String(tx.id || tx._id), tx]));
    let total = 0;
    for (const tx of clean) {
      if (!tx || tx.is_deleted === true || tx.is_deleted === 'true' || isTransferTransaction(tx)) continue;
      const d = new Date(tx.date);
      if (Number.isNaN(d.getTime()) || d < cutoff || d > now) continue;
      const kind = String(tx.entry_kind || 'standard').toLowerCase();
      const type = String(tx.type || '').toLowerCase();
      let direction = type === 'income' ? 1 : 0;
      if (kind === 'refund' || kind === 'reversal') {
        const original = originals.get(String(tx.refund_of || tx.reversal_of || ''));
        direction = original && String(original.type).toLowerCase() === 'income' && type === 'expense' ? -1 : 0;
      }
      if (!direction) continue;
      const converted = convertCurrency(safeNumber(tx.amount, 0), tx.currency || accountCurrencies.get(String(tx.account_id || '')) || targetCurrency, targetCurrency, rates);
      if (converted !== null) total += direction * converted;
    }
    return total / 3; // 90 days ≈ 3 months
  }, [transactions, accountCurrencies, targetCurrency, rates, todayKey]);

  // ── Recurring cost as a percentage of average monthly income ──
  const incomePct = avgMonthlyIncome > 0
    ? ((monthlyTotal / avgMonthlyIncome) * 100).toFixed(1)
    : null;

  /** Savings opportunity: which subscriptions are the biggest cost? */
  const topExpensive = useMemo(() => {
    return [...activeSubs]
      .map((s) => ({ sub: s, monthly: getMonthlyEquivalent(s) }))
      .sort((a, b) => b.monthly - a.monthly)
      .slice(0, 3);
  }, [activeSubs]);

  const nextPayment = useMemo(() => {
    const now = parseLocalDate(todayKey) || startOfToday();
    return activeSubs.flatMap(sub => getNextBillDates(sub, 1, now).map(date => ({ sub, date, amount: sub.amount, daysLeft: daysBetween(date, now) }))).sort((a, b) => a.date - b.date)[0] || null;
  }, [activeSubs, todayKey]);

  /** ✨ NEW: upcoming charges within the next 30 days, cycle-aware. */
  const upcomingBills = useMemo(() => {
    const now = parseLocalDate(todayKey) || startOfToday();
    const horizon = new Date(now);
    horizon.setDate(horizon.getDate() + 30);

    const bills = [];
    for (const sub of activeSubs) {
      const dates = getNextBillDates(sub, 32, now);
      for (const d of dates) {
        if (d > horizon) break;
        const daysLeft = daysBetween(d, now);
        bills.push({
          sub,
          date: d,
          daysLeft,
          amount: safeNumber(sub.amount, 0),
        });
      }
    }
    return bills.sort((a, b) => a.daysLeft - b.daysLeft);
  }, [activeSubs, todayKey]);


  // ── Total due across upcoming bills + a capped preview list ──
  const totalDue = useMemo(
    () => upcomingBills.reduce((sum, b) => sum + b.amount, 0),
    [upcomingBills]
  );

  const upcomingPreview = useMemo(
    () => upcomingBills.slice(0, 8),
    [upcomingBills]
  );

  /* ============================================================
   * Filtering + Search
   * ============================================================ */

  // ── Apply status filter + search across name and notes ──
  const filteredSubs = useMemo(() => {
    let list = subs;
    if (statusFilter === 'active') list = activeSubs;
    else if (statusFilter === 'paused') list = pausedSubs;
    else if (statusFilter === 'cancelled') list = cancelledSubs;
    else if (statusFilter === 'upcoming') list = activeSubs.filter(sub => upcomingBills.some(bill => matchesId(bill.sub.id || bill.sub._id, sub.id || sub._id)));
    else if (statusFilter === 'trial') list = activeSubs.filter(sub => sub.trial_ends && new Date(sub.trial_ends) >= (parseLocalDate(todayKey) || startOfToday()));

    const q = search.trim().toLowerCase();
    if (q) {
      list = list.filter((s) =>
        String(s.name || '').toLowerCase().includes(q) ||
        String(s.notes || '').toLowerCase().includes(q)
      );
    }
    const nextDates = sortBy === 'renewal' ? new Map(list.map(sub => {
      const day = !sub.is_paused && !sub.cancelled_at && sub.is_active !== false
        ? getNextBillDates(sub, 1, parseLocalDate(todayKey) || startOfToday())[0]
        : null;
      return [sub, day ? day.getTime() : Infinity];
    })) : null;
    return [...list].sort((a, b) => sortBy === 'cost' ? getMonthlyEquivalent(b) - getMonthlyEquivalent(a) : sortBy === 'renewal' ? (nextDates.get(a) - nextDates.get(b) || String(a.name || '').localeCompare(String(b.name || ''))) : String(a.name || '').localeCompare(String(b.name || '')));
  }, [subs, statusFilter, activeSubs, pausedSubs, cancelledSubs, search, upcomingBills, sortBy, todayKey]);

  // ── True when a preset has already been added (and isn't cancelled) ──
  const presetAlreadyAdded = useCallback(
    (pName) => subs.some(
      (s) => { const existing = String(s.name || '').trim().toLowerCase(); const preset = pName.toLowerCase(); return (existing === preset || existing.startsWith(`${preset} `)) && !s.cancelled_at; }
    ),
    [subs]
  );

  /* ============================================================
   * Form Helpers
   * ============================================================ */

  // ── Reset the form to create-mode defaults ──
  const resetForm = useCallback(() => {
    setName('');
    setAmount('');
    setCycle('monthly');
    setIcon('💳');
    setColor('#059669');
    setNextBillingDate('');
    setNotes('');
    setPaymentMethod('card');
    setFormError('');
    setEditingSub(null);
  }, []);

  // ── Open the create modal ──
  const openAdd = useCallback(() => {
    resetForm();
    setShowAdd(true);
  }, [resetForm]);

  // ── Pre-fill the form from a preset and open the create modal ──
  const handlePresetClick = useCallback((preset) => {
    resetForm();
    setName(preset.name);
    setAmount('');
    setCycle('monthly');
    setIcon(preset.icon);
    setColor(preset.color);
    setNextBillingDate('');
    setShowAdd(true);
  }, [resetForm]);

  // ── Populate the form for editing an existing subscription ──
  const openEdit = useCallback((sub) => {
    if (!sub) return;
    setEditingSub(sub);
    setName(sub.name || '');
    setAmount(sub.originalAmount != null ? String(sub.originalAmount) : '');
    setCycle(sub.cycle || 'monthly');
    setIcon(sub.icon || '💳');
    setColor(sub.color || '#059669');
    setNextBillingDate(toLocalDateInput(sub.next_billing_date));
    setNotes(sub.notes || '');
    setPaymentMethod(sub.payment_method || 'card');
    setFormError('');
  }, []);

  // ── Close the form modal and reset the form ──
  const closeFormModal = useCallback(() => {
    setShowAdd(false);
    resetForm();
  }, [resetForm]);

  // ── Clear the form error when the user edits any field ──
  const clearError = useCallback(() => {
    setFormError((prev) => (prev ? '' : prev));
  }, []);

  /* ============================================================
   * Save
   * ============================================================ */
  const handleSaveSub = useCallback(async () => {
    if (saveInFlightRef.current || isSaving) return;

    // ── Read and validate form values ──
    const trimmedName = name.trim();
    const numAmt = parseFloat(amount);

    if (!trimmedName) {
      setFormError(tr('sub_name_required', 'Please enter a subscription name.'));
      return;
    }
    if (!Number.isFinite(numAmt) || numAmt <= 0) {
      setFormError(tr('sub_amount_positive', 'Amount must be a positive number.'));
      return;
    }
    if (numAmt > 1e9) {
      setFormError(tr('sub_amount_too_large', 'Amount is too large.'));
      return;
    }
    if (nextBillingDate) {
      const d = parseLocalDate(nextBillingDate);
      if (!d) {
        setFormError(tr('sub_date_invalid', 'Next renewal date is invalid.'));
        return;
      }
    }
    if (!USER_ID) {
      showToast('error', tr('session_expired', 'Session expired. Please log in again.'));
      return;
    }

    saveInFlightRef.current = true;
    setIsSaving(true);
    setFormError('');
    try {
      // ── Build the payload with normalized values ──
      const payload = {
        user_id: USER_ID,
        name: trimmedName,
        amount: toFixed2(numAmt),
        currency: editingSub?.currency || targetCurrency,
        cycle,
        color,
        icon,
        notes: notes.trim() || undefined,
        payment_method: paymentMethod,
        // Send local YYYY-MM-DD string — backend should treat as date-only
        next_billing_date: nextBillingDate || null,
      };

      // ── Update or create ──
      if (editingSub) {
        const id = editingSub.id || editingSub._id;
        if (!id) {
          showToast('error', tr('sub_invalid', 'Invalid subscription reference.'));
          return;
        }
        await api.updateSubscription(id, payload);
        showToast('success', tr('sub_updated', 'Subscription updated successfully!'));
      } else {
        await api.createSubscription(payload);
        showToast('success', tr('sub_created', 'Subscription created successfully!'));
      }

      await refetch();
      closeFormModal();
    } catch (err) {
      showToast('error', err?.response?.data?.error || tr('sub_save_failed', 'Failed to save subscription'));
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }, [
    isSaving, name, amount, cycle, color, icon, notes, paymentMethod,
    nextBillingDate, editingSub, USER_ID, refetch, closeFormModal, showToast, tr, targetCurrency,
  ]);

  /* ============================================================
   * Pause / Resume
   * ============================================================ */
  const togglePauseStatus = useCallback(async (sub) => {
    const subId = sub.id || sub._id;
    if (!subId || actingIds.has(subId)) return;

    const wasPaused = Boolean(sub.is_paused);
    // ── Mark this id as in-flight ──
    setActingIds((prev) => { const n = new Set(prev); n.add(subId); return n; });

    try {
      await api.updateSubscription(subId, { is_paused: !wasPaused });
      await refetch();
      showToast('success', wasPaused ? tr('sub_resumed', `Resumed ${sub.name}`) : tr('sub_paused', `Paused ${sub.name}`));
    } catch (err) {
      showToast('error', err?.response?.data?.error || tr('sub_status_failed', 'Failed to update status'));
    } finally {
      // ── Remove this id from the in-flight set ──
      setActingIds((prev) => { const n = new Set(prev); n.delete(subId); return n; });
    }
  }, [actingIds, refetch, showToast, tr]);

  /* ============================================================
   * Delete (with undo)
   * ============================================================ */
  const confirmDelete = useCallback(async () => {
    if (!subToDelete || isDeleting) return;
    const id = subToDelete;
    const sub = subs.find((s) => matchesId(s.id || s._id, id));
    if (!sub) {
      setSubToDelete(null);
      return;
    }
    setIsDeleting(true);
    try {
      await api.deleteSubscription(id);
      await refetch();
      setSubToDelete(null);
      showToast('success', tr('sub_deleted', 'Subscription deleted'));

      // Snapshot for potential undo
      const snapshot = {
        user_id: USER_ID,
        name: sub.name,
        amount: safeNumber(sub.originalAmount, 0),
        currency: sub.currency || targetCurrency,
        start_date: sub.start_date || null,
        trial_ends: sub.trial_ends || null,
        url: sub.url || undefined,
        cycle: sub.cycle || 'monthly',
        color: sub.color,
        icon: sub.icon,
        notes: sub.notes,
        payment_method: sub.payment_method,
        next_billing_date: sub.next_billing_date,
      };
      armUndo(tr('sub_deleted', 'Subscription deleted'), async () => {
        const restored = await api.createSubscription(snapshot);
        const restoredId = restored?.id || restored?.subscription?._id;
        if (sub.is_paused && restoredId) await api.updateSubscription(restoredId, { is_paused: true });
      });
    } catch (err) {
      showToast('error', err?.response?.data?.error || tr('sub_delete_failed', 'Failed to delete subscription'));
    } finally {
      setIsDeleting(false);
    }
  }, [subToDelete, isDeleting, subs, refetch, showToast, tr, armUndo, USER_ID, targetCurrency]);

  /* ============================================================
   * ✨ NEW: Cancel Subscription (keeps history)
   * ============================================================ */

  // ── Confirm and cancel a subscription (marks cancelled_at) ──
  const confirmCancel = useCallback(async () => {
    if (!subToCancel || isCancelling) return;
    const id = subToCancel;
    const sub = subs.find((s) => matchesId(s.id || s._id, id));
    if (!sub) {
      setSubToCancel(null);
      return;
    }
    setIsCancelling(true);
    try {
      await api.updateSubscription(id, { cancelled_at: new Date().toISOString(), is_paused: false });
      await refetch();
      setSubToCancel(null);
      showToast('success', tr('sub_cancelled', `Cancelled ${sub.name}`));
    } catch (err) {
      showToast('error', err?.response?.data?.error || tr('sub_cancel_failed', 'Failed to cancel'));
    } finally {
      setIsCancelling(false);
    }
  }, [subToCancel, isCancelling, subs, refetch, showToast, tr]);

  // ── Reactivate a previously cancelled subscription ──
  const reactivateSub = useCallback(async (sub) => {
    const subId = sub.id || sub._id;
    if (!subId || actingIds.has(subId)) return;
    setActingIds((prev) => { const n = new Set(prev); n.add(subId); return n; });
    try {
      await api.updateSubscription(subId, { cancelled_at: null, is_paused: false, is_active: true });
      await refetch();
      showToast('success', tr('sub_reactivated', `Reactivated ${sub.name}`));
    } catch (err) {
      showToast('error', err?.response?.data?.error || tr('sub_reactivate_failed', 'Failed to reactivate'));
    } finally {
      setActingIds((prev) => { const n = new Set(prev); n.delete(subId); return n; });
    }
  }, [actingIds, refetch, showToast, tr]);

  // ── Row component for virtualized subscriptions list (>20 items) ──
  const VirtualizedSubRow = useCallback(({ index, style }) => {
    const s = filteredSubs[index];
    if (!s) return null;
    const subId = s.id || s._id;
    const monthly = getMonthlyEquivalent(s);
    const isPaused = Boolean(s.is_paused);
    const isCancelled = Boolean(s.cancelled_at);
    const acting = actingIds.has(subId);
    const IconCmp = s.icon && ICON_MAP[s.icon] ? ICON_MAP[s.icon] : null;

    return (
      <div style={{ ...style, paddingBottom: 8, boxSizing: 'border-box' }}>
        <div
          className={`glass ${isPaused ? 'sub-paused' : ''} ${isCancelled ? 'sub-cancelled' : ''}`}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '12px 16px',
            borderRadius: 12,
            height: '100%',
            boxSizing: 'border-box',
            borderLeft: isCancelled ? '4px solid var(--danger)' : `4px solid ${s.color || 'var(--brand-primary)'}`,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
            <BrandLogo
              name={s.name}
              size={38}
              fallbackIcon={IconCmp ? <IconCmp size={18} /> : (s.icon || '💳')}
              fallbackColor={s.color}
            />
            <div style={{ minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontWeight: 700, fontSize: '0.95rem' }} className="truncate">{s.name}</span>
                {isPaused && !isCancelled && (
                  <span className="badge" style={{ background: 'rgba(245,158,11,0.2)', color: 'var(--warning)', fontSize: '0.68rem' }}>
                    {tr('paused', 'Paused')}
                  </span>
                )}
                {isCancelled && (
                  <span className="badge" style={{ background: 'rgba(239,68,68,0.15)', color: 'var(--danger)', fontSize: '0.68rem' }}>
                    {tr('cancelled', 'Cancelled')}
                  </span>
                )}
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {fmt(s.amount)} / {getCycleLabel(s.cycle, t)} · {isPaused || isCancelled ? tr('inactive', 'Inactive') : `~${fmt(monthly)}/mo`}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            {isCancelled ? (
              <button
                type="button"
                className="del-btn"
                onClick={() => reactivateSub(s)}
                disabled={acting}
                aria-label={`${tr('reactivate', 'Reactivate')} ${s.name || ''}`.trim()}
                title={tr('reactivate', 'Reactivate')}
              >
                {acting ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="del-btn"
                  onClick={() => togglePauseStatus(s)}
                  disabled={acting}
                  aria-label={isPaused
                    ? `${tr('resume', 'Resume')} ${s.name || ''}`.trim()
                    : `${tr('pause', 'Pause')} ${s.name || ''}`.trim()}
                  title={isPaused ? tr('resume', 'Resume') : tr('pause', 'Pause')}
                >
                  {acting ? <Loader2 size={14} className="spin" /> : (isPaused ? <Play size={14} /> : <Pause size={14} />)}
                </button>
                <button
                  type="button"
                  className="del-btn"
                  onClick={() => openEdit(s)}
                  aria-label={`${tr('edit', 'Edit')} ${s.name || ''}`.trim()}
                  title={tr('edit', 'Edit')}
                >
                  <Edit3 size={14} />
                </button>
                <button
                  type="button"
                  className="del-btn"
                  onClick={() => setSubToCancel(subId)}
                  aria-label={`${tr('cancel', 'Cancel')} ${s.name || ''}`.trim()}
                  title={tr('cancel', 'Cancel')}
                >
                  <XCircle size={14} />
                </button>
                <button
                  type="button"
                  className="del-btn"
                  onClick={() => setSubToDelete(subId)}
                  aria-label={`${tr('delete', 'Delete')} ${s.name || ''}`.trim()}
                  title={tr('delete', 'Delete')}
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }, [filteredSubs, actingIds, fmt, t, tr, reactivateSub, togglePauseStatus, openEdit]);

  /* ---------------- Loading State ---------------- */

  // ── Show loading state while subscriptions have not loaded yet ──
  if (contextLoading && subs.length === 0) {
    return (
      <div className="masonry-layout-page subscriptions-page-wrap premium-subscriptions">
        <div className="masonry-header">
          <div className="mh-titles">
            <h2>{'Subscriptions'}</h2>
          </div>
        </div>
        <div className="glass" style={{ padding: '3rem 1rem', textAlign: 'center', borderRadius: 14 }}>
          <Loader2 className="spin" size={36} style={{ margin: '0 auto 12px', opacity: 0.6 }} />
          <p style={{ color: 'var(--text-muted)' }}>{tr('loading', 'Loading…')}</p>
        </div>
      </div>
    );
  }

  /* ============================================================
   * Render
   * ============================================================ */
  return (
    <div className="masonry-layout-page subscriptions-page-wrap premium-subscriptions">
      {/* ===================== Header ===================== */}
      <header className="masonry-header island-header glass-sm">
        <div className="mh-titles">
          <div className="mh-title-row">
            <h2>{'Subscriptions'}</h2>
            <span className="mh-badge">
              {activeSubs.length}{' '}
              {activeSubs.length === 1
                ? tr('active_service_singular', 'Active Service')
                : tr('active_services_count', 'Active Services')}
            </span>
          </div>
          <p className="subscriptions-subtitle">Manage and plan your recurring expenses.</p>
        </div>
        <motion.button
          whileHover={prefersReducedMotion ? undefined : { scale: 1.04 }}
          whileTap={prefersReducedMotion ? undefined : { scale: 0.96 }}
          className="btn-primary"
          onClick={openAdd}
        >
          <Plus size={16} /> {tr('add_subscription_btn', 'Add Subscription')}
        </motion.button>
      </header>

      <p className="subscription-estimate-note">Forecasts are estimates, not recorded payments. Amounts in other currencies use available current exchange rates.{subs.some(sub => sub.conversionUnavailable) && ' Some amounts could not be converted and are excluded.'}</p>
      {/* ===================== Summary tiles ===================== */}
      <div className="carousel-wrapper" style={{ minHeight: 90 }}>
        <div className="carousel-track">
          {[
            { label: 'Estimated monthly cost', detail: `${activeSubs.length} active`, value: fmt(monthlyTotal), color: 'var(--danger)', icon: <Calendar size={18} /> },
            { label: 'Estimated annual cost', detail: 'At current rates', value: fmt(yearlyTotal), color: 'var(--warning)', icon: <TrendingDown size={18} /> },
            { label: 'Share of income', detail: 'Average income over 90 days', value: incomePct === null ? '—' : `${incomePct}%`, color: '#0ea5e9', icon: <Zap size={18} /> },
            { label: 'Next payment', detail: nextPayment ? `${nextPayment.sub.name} · ${fmt(nextPayment.amount)}` : 'No upcoming date', value: nextPayment ? (nextPayment.daysLeft === 0 ? 'Today' : `${nextPayment.daysLeft} days`) : '—', color: 'var(--brand-primary)', icon: <CreditCard size={18} /> },
          ].map((s, i) => (
            <motion.div
              key={s.label}
              className="carousel-item glass"
              initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.9, x: 20 }}
              animate={{ opacity: 1, scale: 1, x: 0 }}
              transition={{ delay: i * 0.08, type: 'spring' }}
              style={{ border: `1px solid ${s.color}33`, boxShadow: `0 8px 24px ${s.color}15` }}
            >
              {/* ── Tile icon badge ── */}
              <div className="ci-icon-box" style={{ background: `${s.color}15`, color: s.color }} aria-hidden>
                {s.icon}
              </div>
              <div className="ci-info">
                <p className="ci-val" style={{ color: s.color }}>{s.value}</p>
                <p className="ci-lbl">{s.label}</p><small className="subscription-summary-detail">{s.detail}</small>
              </div>
            </motion.div>
          ))}
        </div>
      </div>

      {/* ===================== ✨ NEW: Savings opportunity strip ===================== */}
      {topExpensive.length > 0 && monthlyTotal > 0 && (
        <motion.div
          className="glass"
          initial={prefersReducedMotion ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          style={{
            padding: '12px 16px', borderRadius: 14, marginBottom: 12,
            display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
            background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.2)',
          }}
        >
          <PiggyBank size={18} style={{ color: '#10b981', flexShrink: 0 }} aria-hidden />
          <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
            {topExpensive.length === 1
              ? tr('savings_tip_single', 'Biggest subscription:')
              : tr('savings_tip', 'Biggest subscriptions:')}{' '}
            {topExpensive.map(({ sub, monthly }, i) => (
              <React.Fragment key={sub.id || sub._id}>
                <strong>{sub.name}</strong> ({fmt(monthly)}/{tr('per_month', 'mo')})
                {i < topExpensive.length - 1 ? ', ' : ''}
              </React.Fragment>
            ))}
          </span>
        </motion.div>
      )}

      {/* ===================== Upcoming charges ===================== */}
      {upcomingPreview.length > 0 && (
        <motion.div className="sub-timeline-box glass" initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }}>
          {/* ── Header: title + total due ── */}
          <div className="stb-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <CalendarDays size={16} className="text-brand" aria-hidden />
              <h4>{tr('upcoming_charges', 'Upcoming Charges (Next 30 Days)')}</h4>
            </div>
            <span className="stb-total">
              {tr('total_due', 'Total due')}: <strong>{fmt(totalDue)}</strong>
            </span>
          </div>

          {/* ── Upcoming bill rows ── */}
          <div className="stb-track">
            {upcomingPreview.map(({ sub, date, daysLeft, amount }) => {
              const subId = sub.id || sub._id;
              const IconCmp = sub.icon && ICON_MAP[sub.icon] ? ICON_MAP[sub.icon] : null;
              return (
                <div key={`${subId}-${date.toISOString()}`} className={`stb-item glass ${daysLeft <= 3 ? 'due-soon' : ''}`}>
                  <BrandLogo
                    name={sub.name}
                    size={32}
                    fallbackIcon={IconCmp ? <IconCmp size={16} /> : '💳'}
                    fallbackColor={sub.color}
                  />
                  <div className="stb-info">
                    <strong>{sub.name}</strong>
                    <span>
                      {daysLeft === 0
                        ? tr('due_today', 'Due Today')
                        : `${tr('in', 'in')} ${daysLeft} ${tr('days_left', 'days')}`}{' '}
                      ({date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })})
                    </span>
                  </div>
                  <span className="stb-amt text-danger">-{fmt(amount)}</span>
                </div>
              );
            })}
          </div>
        </motion.div>
      )}

      {/* ===================== Quick-add presets ===================== */}
      <motion.div initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.15 }}>
        <h4
          style={{
            marginBottom: 14, fontWeight: 800, fontFamily: 'var(--font-head)',
            display: 'flex', alignItems: 'center', gap: 8, fontSize: '1.05rem',
          }}
        >
          {tr('quick_add_popular', 'Quick Add Popular Services')}
        </h4>
        <div className="carousel-wrapper" style={{ paddingBottom: 12 }}>
          <div className="carousel-track">
            {PRESETS.map((p) => {
              const added = presetAlreadyAdded(p.name);
              const IconCmp = ICON_MAP[p.icon];
              return (
                <motion.button
                  key={p.name}
                  type="button"
                  className="preset-btn"
                  disabled={added}
                  whileHover={added || prefersReducedMotion ? undefined : { scale: 1.05, y: -4 }}
                  whileTap={added || prefersReducedMotion ? undefined : { scale: 0.97 }}
                  onClick={() => !added && handlePresetClick(p)}
                  aria-label={added
                    ? `${p.name} — ${tr('already_added', 'already added')}`
                    : `${tr('add', 'Add')} ${p.name} ${tr('subscription', 'subscription')}`}
                  style={{
                    padding: added ? '30px 12px 16px' : '18px 12px 16px',
                    borderRadius: 16,
                    background: added ? 'var(--surface-card, #000000)' : 'var(--glass-1)',
                    border: added ? '1px solid rgba(32, 227, 162, 0.45)' : `1px solid ${p.color}44`,
                    boxShadow: 'none',
                    opacity: 1,
                    cursor: added ? 'default' : 'pointer',
                    position: 'relative',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 6,
                    width: '100%',
                    minWidth: 0,
                  }}
                >
                  {/* ── "Added" badge ── */}
                  {added && (
                    <span
                      className="preset-added-badge"
                      style={{
                        position: 'absolute',
                        top: 8,
                        right: 8,
                        zIndex: 3,
                        fontSize: '0.62rem',
                        letterSpacing: '0.03em',
                        background: 'rgba(32, 227, 162, 0.16)',
                        border: '1px solid rgba(32, 227, 162, 0.45)',
                        color: '#20e3a2',
                        padding: '2px 8px',
                        borderRadius: 9999,
                        fontWeight: 700,
                        lineHeight: 1.4,
                      }}
                    >
                      {tr('added', 'Added')}
                    </span>
                  )}
                  {/* ── Preset official brand logo ── */}
                  <div style={{ marginBottom: 10 }}>
                    <BrandLogo
                      name={p.name}
                      size={48}
                      fallbackIcon={IconCmp ? <IconCmp size={24} /> : '💳'}
                      fallbackColor={p.color}
                    />
                  </div>
                  <strong style={{ display: 'block', fontSize: '0.95rem', marginBottom: 4 }}>{p.name}</strong>
                  <span
                    style={{
                      color: p.color, fontWeight: 700, fontSize: '0.78rem',
                      background: `${p.color}15`, padding: '2px 8px', borderRadius: 100,
                    }}
                  >
                    Enter your price
                  </span>
                </motion.button>
              );
            })}
          </div>
        </div>
      </motion.div>

      {/* ===================== Toolbar: filter + search ===================== */}
      <div className="sub-filter-strip" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {/* ── Status filter tabs ── */}
        {[
          { id: 'all', label: `${tr('all', 'All')} (${subs.length})` },
          { id: 'active', label: `${tr('active', 'Active')} (${activeSubs.length})` },
          { id: 'paused', label: `${tr('paused', 'Paused')} (${pausedSubs.length})` },
          { id: 'cancelled', label: `${tr('cancelled', 'Cancelled')} (${cancelledSubs.length})` },
          { id: 'upcoming', label: 'Upcoming' },
          { id: 'trial', label: 'Trial' },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`sfs-btn ${statusFilter === tab.id ? 'active' : ''}`}
            onClick={() => setStatusFilter(tab.id)}
            aria-pressed={statusFilter === tab.id}
          >
            {tab.label}
          </button>
        ))}

        <label className="subscription-sort">Sort <select value={sortBy} onChange={event => setSortBy(event.target.value)} aria-label="Sort subscriptions"><option value="name">Name</option><option value="renewal">Next renewal</option><option value="cost">Monthly cost</option></select></label>
        {/* ── Search input ── */}
        <div className="subscription-search-wrap" style={{ position: 'relative', marginLeft: 'auto', minWidth: 220 }}>
          <Search
            size={14}
            aria-hidden
            style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', pointerEvents: 'none' }}
          />
          <input
            type="search"
            value={searchInput}
            onChange={handleSearchChange}
            placeholder={tr('search_subscriptions', 'Search subscriptions…')}
            aria-label={tr('search_subscriptions', 'Search subscriptions')}
            style={{ width: '100%', paddingLeft: 34, fontSize: '0.85rem', minHeight: 40, borderRadius: 12 }}
            enterKeyHint="search"
          />
        </div>
      </div>

      {/* ===================== Subscription list ===================== */}
      <motion.div initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25 }}>
        {filteredSubs.length === 0 ? (
          /* ── Empty state ── */
          <motion.div
            className="glass empty-state"
            initial={prefersReducedMotion ? false : { opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            style={{ padding: '40px 20px', textAlign: 'center' }}
          >
            <RefreshCw size={42} style={{ color: 'var(--text-muted)', margin: '0 auto 12px', opacity: 0.4 }} aria-hidden />
            <h3 style={{ color: 'var(--text-secondary)', marginBottom: 6, fontSize: '1rem' }}>
              {search
                ? tr('no_matches', 'No matching subscriptions')
                : tr('no_subscriptions_found', 'No Subscriptions Found')}
            </h3>
            <p style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>
              {search
                ? tr('try_different_search', 'Try a different search term.')
                : tr('add_custom_subs_desc', 'Add custom subscriptions or use the quick presets above.')}
            </p>
          </motion.div>
        ) : filteredSubs.length > 20 ? (
          <FixedSizeList
            height={Math.min(filteredSubs.length * 76, 600)}
            itemCount={filteredSubs.length}
            itemSize={76}
            width="100%"
          >
            {VirtualizedSubRow}
          </FixedSizeList>
        ) : (
          /* ── Grid of subscription cards ── */
          <div className="masonry-grid" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))' }}>
            <AnimatePresence>
              {filteredSubs.map((s, i) => {
                const subId = s.id || s._id;
                const monthly = getMonthlyEquivalent(s);
                const nextDate = !s.is_paused && !s.cancelled_at ? getNextBillDates(s, 1, parseLocalDate(todayKey) || startOfToday())[0] : null;
                const isPaused = Boolean(s.is_paused);
                const isCancelled = Boolean(s.cancelled_at);
                const acting = actingIds.has(subId);
                const IconCmp = s.icon && ICON_MAP[s.icon] ? ICON_MAP[s.icon] : null;

                return (
                  <motion.div
                    key={subId || `sub-${i}`}
                    className={`masonry-card glass ${isPaused ? 'sub-paused' : ''} ${isCancelled ? 'sub-cancelled' : ''}`}
                    initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.93, y: 16 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.88, y: 10 }}
                    layout={!prefersReducedMotion}
                    transition={{ delay: i * 0.04, type: 'spring', damping: 20 }}
                    style={{
                      '--mc-color': s.color,
                      padding: 18,
                      ...(isCancelled && {
                        borderLeft: '4px solid var(--danger)',
                        background: 'rgba(239,68,68,0.04)',
                      }),
                    }}
                  >
                    {/* ── Header: icon + status badges + action buttons ── */}
                    <div className="mc-header" style={{ marginBottom: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <BrandLogo
                          name={s.name}
                          size={44}
                          fallbackIcon={IconCmp ? <IconCmp size={22} /> : (s.icon || '💳')}
                          fallbackColor={s.color}
                        />
                        {isPaused && !isCancelled && (
                          <span
                            className="badge"
                            style={{ background: 'rgba(245,158,11,0.2)', color: 'var(--warning)' }}
                          >
                            {tr('paused', 'Paused')}
                          </span>
                        )}
                        {isCancelled && (
                          <span
                            className="badge"
                            style={{ background: 'rgba(239,68,68,0.15)', color: 'var(--danger)' }}
                          >
                            {tr('cancelled', 'Cancelled')}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', gap: 4 }}>
                        {/* ── Cancelled: reactivate only ── */}
                        {isCancelled ? (
                          <button
                            type="button"
                            className="del-btn"
                            onClick={() => reactivateSub(s)}
                            disabled={acting}
                            aria-label={`${tr('reactivate', 'Reactivate')} ${s.name || ''}`.trim()}
                            title={tr('reactivate', 'Reactivate')}
                          >
                            {acting ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                          </button>
                        ) : (
                          <>
                            {/* ── Pause / resume ── */}
                            <button
                              type="button"
                              className="del-btn"
                              onClick={() => togglePauseStatus(s)}
                              disabled={acting}
                              aria-label={isPaused
                                ? `${tr('resume', 'Resume')} ${s.name || ''}`.trim()
                                : `${tr('pause', 'Pause')} ${s.name || ''}`.trim()}
                              title={isPaused ? tr('resume', 'Resume') : tr('pause', 'Pause')}
                            >
                              {acting ? <Loader2 size={14} className="spin" /> : (isPaused ? <Play size={14} /> : <Pause size={14} />)}
                            </button>
                            {/* ── Edit ── */}
                            <button
                              type="button"
                              className="del-btn"
                              onClick={() => openEdit(s)}
                              aria-label={`${tr('edit', 'Edit')} ${s.name || ''}`.trim()}
                              title={tr('edit', 'Edit')}
                            >
                              <Edit3 size={14} />
                            </button>
                            {/* ── Cancel ── */}
                            <button
                              type="button"
                              className="del-btn"
                              onClick={() => setSubToCancel(subId)}
                              aria-label={`${tr('cancel', 'Cancel')} ${s.name || ''}`.trim()}
                              title={tr('cancel', 'Cancel')}
                            >
                              <XCircle size={14} />
                            </button>
                            {/* ── Delete ── */}
                            <button
                              type="button"
                              className="del-btn"
                              onClick={() => setSubToDelete(subId)}
                              aria-label={`${tr('delete', 'Delete')} ${s.name || ''}`.trim()}
                              title={tr('delete', 'Delete')}
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {/* ── Title ── */}
                    <h3 className="mc-title">{s.name}</h3><p className="subscription-renewal">{nextDate ? `Estimated renewal: ${toLocalDateInput(nextDate)}` : isPaused || isCancelled ? 'No active renewal' : 'Renewal date not set'}</p>

                    {/* ── Amount + cycle ── */}
                    <div className="mc-amounts" style={{ marginBottom: 12, alignItems: 'center' }}>
                      <span className="mc-saved" style={{ fontSize: '1.6rem', letterSpacing: '-0.5px' }}>
                        {fmt(s.amount)}
                      </span>
                      <span
                        className="mc-target"
                        style={{
                          textTransform: 'capitalize', background: 'var(--surface-1)',
                          padding: '2px 8px', borderRadius: 8, fontSize: '0.75rem',
                        }}
                      >
                        /{getCycleLabel(s.cycle, t)}
                      </span>
                    </div>

                    {/* ── Notes ── */}
                    {s.notes && (
                      <p style={{ fontSize: '0.75rem', color: 'var(--text-muted)', margin: '0 0 10px', fontStyle: 'italic' }}>
                        {s.notes}
                      </p>
                    )}

                    {/* ── Footer: monthly equivalent ── */}
                    <div
                      className="mc-footer"
                      style={{ marginTop: 'auto', borderTop: '1px solid var(--glass-border)', paddingTop: 12 }}
                    >
                      <div
                        className="mc-ai-pred"
                        style={{ justifyContent: 'space-between', background: 'var(--surface-1)', border: 'none' }}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--text-secondary)', fontWeight: 600, fontSize: '0.75rem' }}>
                          <Calendar size={12} aria-hidden /> {tr('monthly_equivalent', 'Monthly Equivalent')}
                        </span>
                        <span
                          style={{
                            color: isPaused || isCancelled ? 'var(--text-muted)' : 'var(--text-primary)',
                            fontWeight: 800, fontFamily: 'var(--font-mono)', fontSize: '0.85rem',
                          }}
                        >
                          {isPaused || isCancelled ? tr('inactive', 'Inactive') : `~${fmt(monthly)}`}
                        </span>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </motion.div>

      {/* ===================== Add / Edit modal ===================== */}
      <Modal
        isOpen={showAdd || editingSub !== null}
        onClose={closeFormModal}
        title={editingSub
          ? `✏️ ${tr('edit', 'Edit')} ${editingSub.name}`
          : `💳 ${tr('add_custom_subscription', 'Add Custom Subscription')}`}
        confirmText={editingSub ? tr('update_subscription', 'Update Subscription') : tr('save_subscription', 'Save Subscription')}
        onConfirm={handleSaveSub}
        isLoading={isSaving}
      >
        <div
          className="modal-form-scrollable"
          onFocusCapture={() => {
            if (typeof window !== 'undefined' && window.scrollY !== 0) {
              window.scrollTo({ top: 0, behavior: 'instant' });
            }
          }}
        >
          {/* ── Hero Amount Card ── */}
          <div className="tx-hero-amount" style={{ marginBottom: '1.25rem' }}>
            <label htmlFor="sub_amount" style={{ display: 'block', fontSize: '0.8rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', marginBottom: '0.5rem', fontWeight: 600 }}>
              {tr('recurring_amount', 'Recurring Cost')} *
            </label>
            <div className="tx-hero-row" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.35rem' }}>
              <span className="tx-hero-currency" style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--text-muted)' }}>
                {editingSub?.currency || targetCurrency}
              </span>
              <input
                id="sub_amount"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                className="tx-hero-input"
                value={amount}
                onChange={(e) => {
                  const clean = e.target.value.replace(/,/g, '.');
                  if (clean === '' || /^\d*\.?\d{0,2}$/.test(clean)) {
                    setAmount(clean);
                    clearError();
                  }
                }}
                placeholder="0.00"
              />
            </div>
            <div className="tx-presets-strip" style={{ display: 'flex', justifyContent: 'center', gap: '0.4rem', marginTop: '0.75rem', flexWrap: 'wrap' }}>
              {[100, 250, 500, 1000, 2500].map((presetVal) => (
                <button
                  key={presetVal}
                  type="button"
                  className="tx-preset-pill"
                  onClick={() => {
                    const cur = parseFloat(amount) || 0;
                    setAmount(String(Math.round((cur + presetVal) * 100) / 100));
                    clearError();
                  }}
                >
                  +{presetVal >= 1000 ? `${presetVal / 1000}k` : presetVal}
                </button>
              ))}
              {parseFloat(amount) > 0 && (
                <button
                  type="button"
                  className="tx-preset-pill"
                  style={{ color: 'var(--danger-color, #ef4444)' }}
                  onClick={() => { setAmount(''); clearError(); }}
                >
                  {tr('clear', 'Clear')}
                </button>
              )}
            </div>
          </div>

          {/* ── Service name with live official brand logo preview ── */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label htmlFor="sub_name">{tr('service_name', 'Service Name')} *</label>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <BrandLogo
                name={name || 'Service'}
                size={40}
                fallbackColor={color}
              />
              <input
                id="sub_name"
                value={name}
                onChange={(e) => { setName(e.target.value); clearError(); }}
                placeholder={tr('service_name_placeholder', 'e.g. Netflix, Gym, AWS')}
                autoFocus
                maxLength={80}
                style={{ flex: 1, minWidth: 0 }}
              />
            </div>
          </div>

          {/* ── Billing cycle ── */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label htmlFor="sub_cycle">{tr('billing_cycle', 'Billing Cycle')}</label>
            <div className="tx-presets-strip" style={{ display: 'flex', gap: '0.35rem', overflowX: 'auto', padding: '2px 0', marginTop: '4px' }}>
              {CYCLE_OPTIONS.map((c) => {
                const isSel = cycle === c.value;
                return (
                  <button
                    key={c.value}
                    type="button"
                    className={`tx-preset-pill ${isSel ? 'active' : ''}`}
                    style={{
                      flex: '1 1 auto',
                      padding: '0.45rem 0.65rem',
                      textAlign: 'center',
                      background: isSel ? 'var(--brand-primary)' : 'rgba(255,255,255,0.04)',
                      color: isSel ? '#fff' : 'var(--text-secondary)',
                      fontWeight: isSel ? 700 : 500,
                      border: isSel ? '1px solid var(--brand-primary)' : '1px solid var(--glass-border)',
                      borderRadius: '8px',
                      cursor: 'pointer',
                      fontSize: '0.8rem',
                    }}
                    onClick={() => { setCycle(c.value); clearError(); }}
                  >
                    {tr(c.labelKey, c.fallback)}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ✨ Icon picker */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label>{tr('icon', 'Icon')}</label>
            <div role="group" aria-label={tr('choose_icon', 'Choose icon')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
              {['💳', 'Tv', 'Music', 'PlaySquare', 'Cloud', 'Gamepad2', 'Package', 'Sparkles'].map((ic) => {
                const IconCmp = ICON_MAP[ic];
                const isSelected = icon === ic;
                return (
                  <button
                    key={ic}
                    type="button"
                    onClick={() => setIcon(ic)}
                    aria-pressed={isSelected}
                    aria-label={`${tr('choose_icon', 'Choose icon')} ${ic}`}
                    style={{
                      width: 40, height: 40, borderRadius: 10,
                      border: isSelected ? '2px solid var(--brand-primary)' : '1px solid var(--glass-border)',
                      background: isSelected ? 'rgba(var(--brand-primary-rgb),0.08)' : 'var(--surface-1)',
                      cursor: 'pointer', display: 'inline-flex',
                      alignItems: 'center', justifyContent: 'center',
                      fontSize: '1.1rem',
                    }}
                  >
                    {IconCmp ? <IconCmp size={18} /> : ic}
                  </button>
                );
              })}
            </div>
          </div>

          {/* ── Color picker ── */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label>{tr('color', 'Color')}</label>
            <div role="group" aria-label={tr('choose_color', 'Choose color')} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 4 }}>
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  aria-pressed={color === c}
                  aria-label={`${tr('choose_color', 'Choose color')} ${c}`}
                  style={{
                    width: 28, height: 28, borderRadius: '50%',
                    background: c,
                    border: color === c ? '3px solid var(--text-primary)' : '2px solid transparent',
                    cursor: 'pointer',
                  }}
                />
              ))}
            </div>
          </div>

          {/* ── Next renewal date ── */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label htmlFor="sub_next_date">{tr('next_renewal_date', 'Next Renewal Date')}</label>
            <input
              id="sub_next_date"
              type="date"
              value={nextBillingDate}
              onChange={(e) => { setNextBillingDate(e.target.value); clearError(); }}
            />
          </div>

          {/* ── Payment method ── */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label htmlFor="sub_pm">{tr('payment_method', 'Payment Method')}</label>
            <select
              id="sub_pm"
              value={paymentMethod}
              onChange={(e) => setPaymentMethod(e.target.value)}
              style={{ width: '100%' }}
            >
              {PAYMENT_METHODS.map((pm) => (
                <option key={pm.value} value={pm.value}>
                  {tr(pm.labelKey, pm.fallback)}
                </option>
              ))}
            </select>
          </div>

          {/* ── Notes ── */}
          <div className="form-group" style={{ marginBottom: 14 }}>
            <label htmlFor="sub_notes">
              {tr('notes', 'Notes')}{' '}
              <span className="form-label-hint">({tr('optional', 'optional')})</span>
            </label>
            <textarea
              id="sub_notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={tr('notes_placeholder', 'e.g. Shared with family, renews automatically')}
              maxLength={500}
              rows={3}
            />
          </div>

          {/* ── Form error ── */}
          {formError && (
            <p role="alert" style={{ color: 'var(--danger)', fontSize: '0.82rem', display: 'flex', gap: 6, alignItems: 'center' }}>
              <AlertCircle size={14} aria-hidden /> {formError}
            </p>
          )}
        </div>
      </Modal>

      {/* ===================== Delete modal ===================== */}
      <Modal
        isOpen={subToDelete !== null}
        onClose={() => (isDeleting ? null : setSubToDelete(null))}
        title={tr('delete_subscription', 'Delete Subscription')}
        confirmText={tr('delete', 'Delete')}
        onConfirm={confirmDelete}
        isLoading={isDeleting}
        danger
      >
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 20 }}>
          {tr('delete_subscription_confirm', 'Are you sure you want to permanently delete')}{' '}
          <strong>{subs.find((s) => matchesId(s.id || s._id, subToDelete))?.name || tr('this_subscription', 'this subscription')}</strong>?
        </p>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>
          {tr('delete_subscription_hint', 'Tip: cancel instead to keep a record of it.')}
        </p>
      </Modal>

      {/* ===================== ✨ NEW: Cancel modal ===================== */}
      <Modal
        isOpen={subToCancel !== null}
        onClose={() => (isCancelling ? null : setSubToCancel(null))}
        title={tr('cancel_subscription', 'Cancel Subscription')}
        confirmText={tr('confirm_cancel', 'Yes, Cancel It')}
        onConfirm={confirmCancel}
        isLoading={isCancelling}
      >
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 16, lineHeight: 1.55 }}>
          {tr('cancel_subscription_confirm', 'Mark')}{' '}
          <strong>{subs.find((s) => matchesId(s.id || s._id, subToCancel))?.name || tr('this_subscription', 'this subscription')}</strong>{' '}
          {tr('cancel_subscription_body', 'as cancelled? You can reactivate it later.')}
        </p>
        <p style={{ color: 'var(--text-muted)', fontSize: '0.82rem' }}>
          This only changes your MyCoinwise record. Cancel directly with the provider to stop external billing.
        </p>
      </Modal>

      {/* ===================== ✨ NEW: Undo bar ===================== */}
      <AnimatePresence>
        {undoAction && (
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: 30 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 30 }}
            role="status"
            aria-live="polite"
            style={{
              position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)',
              zIndex: 1100, display: 'flex', alignItems: 'center', gap: 12,
              padding: '10px 16px', borderRadius: 999,
              background: 'var(--glass-2)', border: '1px solid var(--glass-border)',
              boxShadow: '0 12px 32px rgba(0,0,0,0.28)', backdropFilter: 'blur(16px)',
            }}
          >
            <Undo2 size={16} aria-hidden />
            <span style={{ fontSize: '0.88rem' }}>{undoAction.label}</span>
            <button
              type="button"
              className="btn-secondary"
              onClick={runUndo}
              style={{ padding: '4px 12px', fontSize: '0.8rem' }}
            >
              {tr('undo', 'Undo')}
            </button>
            <button
              type="button"
              onClick={() => setUndoAction(null)}
              aria-label={tr('dismiss', 'Dismiss')}
              style={{
                background: 'transparent', border: 'none',
                color: 'var(--text-muted)', cursor: 'pointer',
              }}
            >
              <X size={14} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
}