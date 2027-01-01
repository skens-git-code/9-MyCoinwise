/* eslint-disable react-refresh/only-export-components */
/* —————————————————————————————————————
 * Transactions Page
 * Full transaction management hub with:
 *   - Search, filter, sort, and preset quick filters.
 *   - Multi-select for bulk edit and bulk delete.
 *   - CSV / JSON / PDF export.
 *   - Bank statement import with duplicate detection.
 *   - Split-pane UI: list on the left, receipt-style detail on the right.
 *   - Undo toast for deletes.
 *
 * Key behaviors:
 *   - Only live (non-deleted, non-future) transactions are shown.
 *   - Search uses `useDeferredValue` for responsive typing.
 *   - Bulk operations use `Promise.allSettled` so one failure doesn't
 *     abort the rest.
 *   - CSV exports are BOM-prefixed and formula-injection guarded.
 *   - Receipt ticket can be shared via Web Share API or downloaded.
 *   - Keyboard shortcuts: `/` focuses search, `N` opens add, `Escape`
 *     clears selection or filters.
 * ————————————————————————————————————— */

import React, {
  useState, useMemo, useDeferredValue, useRef, useEffect, useCallback, useId,
} from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { FixedSizeList } from '../components/FixedSizeList';
import debounce from 'lodash.debounce';
import {
  Search, Filter, ArrowUpRight, ArrowDownRight,
  Trash2, Edit3, Plus, Wallet, FileText, X,
  Download, Upload, Copy, CheckSquare, Square,
  FileSpreadsheet, FileCode, CheckCircle2, ChevronDown,
  Layers, Undo2, AlertTriangle, Loader2, Tag,
  Calendar, DollarSign, Keyboard, Receipt, Share2, Landmark, User, Lock, Target, ShieldCheck,
  CreditCard, Repeat, ShoppingBag, Utensils, Car, Zap, TrendingUp, Briefcase, Heart, Home, Smartphone,
  MoreHorizontal, ArrowDownLeft, Image as ImageIcon, Printer, ChevronRight,
} from 'lucide-react';
import { CoinwiseMark } from '../components/CoinwiseBrand';
import BrandLogo from '../components/BrandLogo';
import { resolveBrandLogo } from '../utils/brandLogoMatcher';
import { useAppState, useAppActions } from '../contexts/AppContext';
import { resolveEffectiveTheme } from '../utils/themeController';
import TransactionForm from '../components/TransactionForm';
import Modal from '../components/Modal';
import ErrorBoundary from '../components/ErrorBoundary';
import { useToast } from '../components/ToastProvider';
import { api } from '../services/api';
import { resolveReceiptUrl } from '../utils/receiptUrl';
import { getAppDate } from '../utils/dateUtils';
import { isTransferTransaction } from '../utils/transactionIntegrity';

const getSafeReceiptUrl = (url) => resolveReceiptUrl(url);

/**
 * Sanitize raw transaction note/description by removing SMS scraper artifacts,
 * raw UPI IDs, UPI references, emails, and scraper tags.
 *
 * @param {string} raw
 * @param {number} [maxLen=120]
 * @returns {string}
 */
export function cleanNoteText(raw, maxLen = 120) {
  if (!raw) return '';
  let str = String(raw)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Strip scraper tags like "Tag: # Groceries Union Bank Of India - 39 - Rs.20"
  str = str.replace(/\bTag:\s*#.*$/i, '');

  // Strip "on UPI Ref No: 631579260664" or "UPI Ref: 12345"
  str = str.replace(/\b(?:on\s+)?UPI Ref(?:\s*No)?[:\s]*\w+/gi, '');

  // Strip "| UPI ID: paytm... @pty" or "UPI ID: ..."
  str = str.replace(/\s*\|\s*UPI ID:[^|]*/gi, '');
  str = str.replace(/\bUPI ID:[^\s,|]*/gi, '');

  // Strip email addresses
  str = str.replace(/[\w.-]+@[\w.-]+/g, '');

  // Strip phone numbers / account numbers (10+ digits)
  str = str.replace(/\b\d{10,}\b/g, '');

  // Strip trailing pipes, dashes, colons, or periods
  str = str.replace(/\s*[|–\-:]\s*$/g, '').replace(/\s{2,}/g, ' ').trim();

  if (maxLen && str.length > maxLen) {
    return `${str.slice(0, maxLen - 3).trim()}...`;
  }
  return str;
}

/**
 * Format payment method into standardized executive casing (e.g., 'UPI', 'Card', 'Net Banking').
 */
export function formatPaymentMethod(method) {
  if (!method) return 'UPI';
  const m = String(method).trim();
  const lower = m.toLowerCase();
  if (lower === 'upi') return 'UPI';
  if (lower === 'card' || lower === 'debit_card' || lower === 'credit_card') return 'Card';
  if (lower === 'net_banking' || lower === 'netbanking') return 'Net Banking';
  if (lower === 'cash') return 'Cash';
  if (lower === 'cheque' || lower === 'check') return 'Cheque';
  if (lower === 'neft' || lower === 'rtgs' || lower === 'imps') return lower.toUpperCase();
  return m.replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Robust receipt attachment viewer that fetches internal receipt files with
 * Bearer authentication into a revocable Blob URL, and hides gracefully on error.
 */
function ReceiptAttachment({ receiptUrl, tr }) {
  const [hasError, setHasError] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [blobUrl, setBlobUrl] = useState(null);
  const receiptSrc = getSafeReceiptUrl(receiptUrl);
  const isInternalReceipt = Boolean(receiptSrc && /\/(?:api\/)?uploads\/receipts\//.test(receiptSrc));

  useEffect(() => {
    if (!isInternalReceipt || typeof fetch !== 'function') return undefined;
    let active = true;
    let objectUrl = null;
    const token = (() => {
      try { return localStorage.getItem('mcw-token') || sessionStorage.getItem('mcw-token'); } catch { return null; }
    })();
    if (!token) return undefined;

    fetch(receiptSrc, { headers: { Authorization: `Bearer ${token}` } })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((blob) => {
        if (!active || typeof URL === 'undefined' || !URL.createObjectURL) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        // In test environments where fetch is unmocked, allow direct <img> src fallback to drive onError
      });

    return () => {
      active = false;
      if (objectUrl && typeof URL !== 'undefined' && URL.revokeObjectURL) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [receiptSrc, isInternalReceipt]);

  const effectiveSrc = isInternalReceipt ? (blobUrl || receiptSrc) : receiptSrc;
  if (!receiptSrc || hasError) return null;

  return (
    <div className="tx-ticket-row tags-row tx-ticket-receipt-attachment" style={{ display: 'block' }}>
      <span className="ttr-label" style={{ display: 'block', marginBottom: 8 }}>
        <ShieldCheck size={12} aria-hidden /> {tr('attachment', 'Receipt Attachment')}
      </span>
      <a href={effectiveSrc} target="_blank" rel="noopener noreferrer" style={{ display: 'block' }}>
        <img
          src={effectiveSrc}
          alt={tr('transaction_receipt', 'Transaction receipt')}
          onLoad={() => setIsLoaded(true)}
          onError={() => setHasError(true)}
          style={{
            display: isLoaded ? 'block' : 'none',
            width: '100%',
            maxHeight: 200,
            objectFit: 'contain',
            borderRadius: 8,
            border: '1px solid var(--glass-border)',
            background: 'var(--glass-1)',
          }}
        />
        {!isLoaded && !hasError && (
          <div
            style={{
              padding: '12px',
              textAlign: 'center',
              borderRadius: 8,
              border: '1px dashed var(--glass-border)',
              background: 'var(--glass-1)',
              fontSize: '0.78rem',
              color: 'var(--text-muted)',
            }}
          >
            Loading receipt...
          </div>
        )}
      </a>
    </div>
  );
}

/* ============================================================
 * Constants
 * ============================================================ */

// ── Default category suggestions (merged with user's actual categories) ──
const DEFAULT_CATEGORIES = [
  'Food', 'Groceries', 'Transport', 'Shopping', 'Entertainment',
  'Health', 'Education', 'Bills', 'Salary', 'Freelance', 'Gift',
  'Rent', 'Travel', 'Fitness', 'Subscriptions', 'Utilities',
  'Insurance', 'Investment', 'Income', 'Refund', 'Transfer', 'Other', 'Allowance',
];

// ── App language → locale map ──
const LOCALE_MAP = {
  en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', bgc: 'hi-IN', kn: 'kn-IN',
};
const resolveLocale = (lang) =>
  LOCALE_MAP[lang] || (typeof navigator !== 'undefined' ? navigator.language : 'en-IN');

// ── Framer Motion variants for list items ──
const ITEM_VARIANTS = {
  hidden: { opacity: 0, x: -12 },
  show: { opacity: 1, x: 0 },
};

// ── Undo window in milliseconds ──
const UNDO_TIMEOUT_MS = 6000;

// ── Bank-statement review columns ──
// Single source of truth for both the <th> header row and each cell's
// `data-label`. The label is what lets the table reflow into stacked cards on
// narrow viewports (see the `.statement-review-table` mobile block in
// _components.scss) — without it the six columns were unreachable on a phone,
// because the table forced `min-width: 800px` inside an `overflow-y`-only
// wrapper beneath `overflow: hidden` ancestors.
const STATEMENT_COLUMNS = [
  { key: 'wallet', i18nKey: 'import_wallet_col', fallback: 'Wallet' },
  { key: 'date', i18nKey: 'import_date_col', fallback: 'Date' },
  { key: 'merchant', i18nKey: 'import_merchant_col', fallback: 'Bank & Details' },
  { key: 'parties', i18nKey: 'import_parties_col', fallback: 'Sender / Receiver' },
  { key: 'category', i18nKey: 'import_category_col', fallback: 'Category' },
  { key: 'amount', i18nKey: 'import_amount_col', fallback: 'Amount' },
  { key: 'status', i18nKey: 'import_status_col', fallback: 'Status' },
];

/* ============================================================
 * Helpers
 * ============================================================ */

// ── Zero-pad a number to 2 digits ──
const pad2 = (n) => String(n).padStart(2, '0');

/** Local YYYY-MM-DD (no UTC shift). */
const toLocalDateKey = (value) => {
  if (!value) return '';
  if (typeof value === 'string') {
    const m = value.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

// ── Coerce a value into a finite number with fallback ──
const safeNumber = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

/** Extracts the effective numerical amount in display currency (or stored fallback). */
const getTxAmount = (tx) => safeNumber(tx?.displayAmount ?? tx?.amount, 0);

/** Converts a YYYY-MM-DD or date object into local-midnight timestamp without UTC drift. */
const parseLocalDateToTimestamp = (dateInput) => {
  const key = toLocalDateKey(dateInput);
  if (!key) return null;
  const match = key.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  const dt = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt.getTime();
};

/** CSV escape + injection prevention (RFC 4180). */
const escapeCsvField = (raw) => {
  const str = raw == null ? '' : String(raw);
  const needsPrefix = /^[=+\-@\t\r]/.test(str.trimStart());
  const escaped = str.replace(/"/g, '""');
  const prefixed = needsPrefix ? `'${escaped}` : escaped;
  const needsQuotes = needsPrefix || /[",\n\r\t]/.test(prefixed);
  return needsQuotes ? `"${prefixed}"` : prefixed;
};

/** Stable transaction id that never collides. */
const getTransactionId = (transaction) => {
  const id = transaction?.id ?? transaction?._id;
  return id == null ? '' : String(id);
};

/** Whitelist fields for restoring transactions to prevent sending server-managed attributes (user_id, created_at, etc.) */
const sanitizeTransactionForRestore = (tx) => {
  if (!tx || typeof tx !== 'object') return null;
  return {
    type: tx.type,
    category: tx.category,
    amount: Number(tx.amount) || 0,
    note: tx.note || '',
    date: toLocalDateKey(tx.date),
    merchant: tx.merchant || '',
    tags: Array.isArray(tx.tags) ? tx.tags : [],
    payment_method: tx.payment_method || '',
    account_id: tx.account_id || undefined,
    budget_category: tx.budget_category || undefined,
    sender_name: tx.sender_name || undefined,
    receiver_name: tx.receiver_name || undefined,
    is_recurring: Boolean(tx.is_recurring),
    recurrence_interval: tx.recurrence_interval || undefined,
  };
};

// ── True when the transaction is not soft-deleted ──
const isLiveTransaction = (tx) =>
  tx && typeof tx === 'object' && tx.is_deleted !== true && tx.is_deleted !== 'true' && tx.is_deleted !== 1;

// ── True when the transaction date is in the future ──
const isFutureTransaction = (tx) => {
  const dateKey = toLocalDateKey(tx?.date);
  const todayKey = toLocalDateKey(new Date());
  return Boolean(dateKey && todayKey && dateKey > todayKey);
};

/** Highlight a search term inside text across all matches (returns JSX fragments). */
const highlight = (text, query) => {
  const str = String(text || '');
  const q = String(query || '').trim();
  if (!q) return str;
  const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(${escaped})`, 'gi');
  const parts = str.split(regex);
  if (parts.length <= 1) return str;
  return (
    <>
      {parts.map((part, i) =>
        part.toLowerCase() === q.toLowerCase() ? (
          <mark key={i} className="tx-highlight">{part}</mark>
        ) : (
          part
        )
      )}
    </>
  );
};

/* ============================================================
 * Main Component
 * ============================================================ */
const getCategoryVisual = (category, type) => {
  const c = String(category || '').toLowerCase();
  if (c.includes('subscri') || c.includes('recurring') || c.includes('ott')) return { Icon: Repeat, cls: 'cat-lavender' };
  if (c.includes('grocer') || c.includes('shop') || c.includes('mart') || c.includes('retail')) return { Icon: ShoppingBag, cls: 'cat-amber' };
  if (c.includes('food') || c.includes('dining') || c.includes('restaurant') || c.includes('cafe')) return { Icon: Utensils, cls: 'cat-amber' };
  if (c.includes('transport') || c.includes('travel') || c.includes('fuel') || c.includes('cab') || c.includes('uber')) return { Icon: Car, cls: 'cat-teal' };
  if (c.includes('bill') || c.includes('rent') || c.includes('tax') || c.includes('emi')) return { Icon: Receipt, cls: 'cat-lavender' };
  if (c.includes('utilit') || c.includes('electric') || c.includes('power') || c.includes('internet')) return { Icon: Zap, cls: 'cat-amber' };
  if (c.includes('recharge') || c.includes('phone') || c.includes('mobile') || c.includes('telecom')) return { Icon: Smartphone, cls: 'cat-teal' };
  if (c.includes('invest') || c.includes('trad') || c.includes('stock') || c.includes('sip') || c.includes('mutual')) return { Icon: TrendingUp, cls: 'cat-emerald' };
  if (c.includes('salary') || c.includes('freelance') || c.includes('income') || c.includes('bonus')) return { Icon: Briefcase, cls: 'cat-emerald' };
  if (c.includes('health') || c.includes('medical') || c.includes('pharma')) return { Icon: Heart, cls: 'cat-rose' };
  if (c.includes('home') || c.includes('house')) return { Icon: Home, cls: 'cat-teal' };
  return { Icon: type === 'income' ? ArrowUpRight : ArrowDownRight, cls: type === 'income' ? 'income' : 'expense' };
};

export default function Transactions() {
  const navigate = useNavigate();

  // ── App context: data, actions, i18n ──
  const {
    transactions: rawTransactions = [],
    user,
    theme = 'dark',
    currencyInfo,
    USER_ID,
    lang = 'en',
    loading: contextLoading,
  } = useAppState();
  const {
    deleteTransaction,
    editTransaction,
    addTransaction,
    fmt,
    refetch,
    t,
  } = useAppActions();
  const { showToast } = useToast();

  // ── Auth guard: redirect unauthenticated users to login ──
  useEffect(() => {
    if (!contextLoading && !user) {
      navigate('/login', { replace: true });
    }
  }, [contextLoading, user, navigate]);

  // ── Track current day to auto-recompute date-dependent calculations at midnight / on focus ──
  const [currentDay, setCurrentDay] = useState(() => getAppDate().toDateString());
  useEffect(() => {
    const checkDay = () => {
      const today = getAppDate().toDateString();
      setCurrentDay((prev) => (prev !== today ? today : prev));
    };
    window.addEventListener('focus', checkDay);
    document.addEventListener('visibilitychange', checkDay);
    const interval = setInterval(checkDay, 60000);
    return () => {
      window.removeEventListener('focus', checkDay);
      document.removeEventListener('visibilitychange', checkDay);
      clearInterval(interval);
    };
  }, []);

  // ── Translation helper with inline fallback ──
  const tr = useCallback((key, fallback) => t?.(key) || fallback, [t]);

  // ── Locale derived from the app language ──
  const locale = useMemo(() => resolveLocale(lang), [lang]);

  /* ---------------- Live Transactions ---------------- */

  // ── Only live, non-future transactions ──
  const transactions = useMemo(
    () => (Array.isArray(rawTransactions)
      ? rawTransactions.filter((tx) => isLiveTransaction(tx) && !isFutureTransaction(tx))
      : []),
    [rawTransactions]
  );

  /* ---------------- Search / Filter State ---------------- */

  // ── Search query + debounced/deferred values for typing performance ──
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const deferredSearchTerm = useDeferredValue(searchTerm);

  const debouncedSetSearch = useMemo(
    () => debounce((val) => setSearchTerm(val), 300),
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

  const handleClearSearch = useCallback(() => {
    setSearchInput('');
    setSearchTerm('');
    debouncedSetSearch.cancel();
  }, [debouncedSetSearch]);


  // ── Primary filters ──
  const [filterType, setFilterType] = useState('all');
  const [filterCategory, setFilterCategory] = useState('all');
  const [filterTag, setFilterTag] = useState('all');
  const [activePreset, setActivePreset] = useState('all');
  const [sortBy, setSortBy] = useState('date-desc');

  // ── Advanced filters ──
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [amountMin, setAmountMin] = useState('');
  const [amountMax, setAmountMax] = useState('');

  /* ---------------- Selection ---------------- */

  // ── Bulk selection + focused transaction ──
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [selectedTxId, setSelectedTxId] = useState(null);
  const [bulkMode, setBulkMode] = useState(false);
  const [showReceiptMenu, setShowReceiptMenu] = useState(false);
  const [showReceiptExportMenu, setShowReceiptExportMenu] = useState(false);
  const [activeReceiptAction, setActiveReceiptAction] = useState(null);
  const receiptActionBusyRef = useRef(false);
  const showCheckboxes = bulkMode || selectedIds.size > 0;

  /* ---------------- Bulk Action State ---------------- */

  // ── Bulk edit / delete modal state ──
  const [showBulkEditModal, setShowBulkEditModal] = useState(false);
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);
  const [isBulkOperating, setIsBulkOperating] = useState(false);
  const [bulkEdit, setBulkEdit] = useState({
    category: '',
    type: '',
    date: '',
  });

  /* ---------------- CRUD State ---------------- */

  // ── Single transaction operations ──
  const [deletingTx, setDeletingTx] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [reversingTx, setReversingTx] = useState(null);
  const [isReversing, setIsReversing] = useState(false);
  const [refundingTx, setRefundingTx] = useState(null);
  const [refundAmountInput, setRefundAmountInput] = useState('');
  const [isRefunding, setIsRefunding] = useState(false);
  const [editingTx, setEditingTx] = useState(null);
  const [isAdding, setIsAdding] = useState(false);
  const [duplicateTxData, setDuplicateTxData] = useState(null);
  const [formInstanceId, setFormInstanceId] = useState(0);

  const handleOpenAdd = useCallback(() => {
    setEditingTx(null);
    setDuplicateTxData(null);
    setFormInstanceId((prev) => prev + 1);
    setIsAdding(true);
  }, []);

  /* ---------------- Import State ---------------- */

  // ── Bank statement import workflow ──
  const [showImportModal, setShowImportModal] = useState(false);
  const [statementRows, setStatementRows] = useState([]);
  const [importSummary, setImportSummary] = useState(null);
  const [walletUsage, setWalletUsage] = useState({ current: 0, limit: 1000, available: 1000 });
  const [isImporting, setIsImporting] = useState(false);
  const [isAnalyzingStatement, setIsAnalyzingStatement] = useState(false);
  const [pdfPasswordPrompt, setPdfPasswordPrompt] = useState(null);
  const [pdfPasswordInput, setPdfPasswordInput] = useState('');
  const [pdfPasswordError, setPdfPasswordError] = useState('');
  const [statementFileCtx, setStatementFileCtx] = useState(null);
  const [statementDateFormat, setStatementDateFormat] = useState('');
  const [isDragActive, setIsDragActive] = useState(false);
  const fileInputRef = useRef(null);
  const statementInputId = useId();

  /* ---------------- Export State ---------------- */

  // ── Export menu + in-flight flag ──
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [isExporting, setIsExporting] = useState(false);

  /* ---------------- Undo State ---------------- */

  // ── Undo toast + refs ──
  const [undoState, setUndoState] = useState(null);
  const undoTimerRef = useRef(null);
  const searchInputRef = useRef(null);
  const detailPaneRef = useRef(null);
  const ticketCardRef = useRef(null);
  const isMobile = useMediaQuery('(max-width: 768px)');
  const mobileReceiptModalRef = useRef(null);

  // ── Focus trap for mobile receipt modal dialog ──
  useFocusTrap({
    isOpen: Boolean(isMobile && selectedTxId),
    onClose: () => setSelectedTxId(null),
    containerRef: mobileReceiptModalRef,
  });

  // ── Escape key closes active receipt ──
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && selectedTxId) {
        // If an explicit modal dialog is open, let that modal handle Escape
        if (document.querySelector('[role="dialog"]:not(.tx-mobile-receipt-overlay)')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        setSelectedTxId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [selectedTxId]);

  // ── Prevent background scroll on mobile when receipt modal is active ──
  useEffect(() => {
    if (isMobile && selectedTxId) {
      const prevOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      return () => {
        document.body.style.overflow = prevOverflow;
      };
    }
  }, [isMobile, selectedTxId]);

  // ── Scroll detail pane into view on mobile/tablet when a transaction is selected ──
  useEffect(() => {
    if (selectedTxId && detailPaneRef.current && window.innerWidth <= 992 && !isMobile) {
      detailPaneRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedTxId, isMobile]);

  // ── Clear pending undo timer on unmount ──
  useEffect(() => () => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
  }, []);

  // ── Show the undo bar for the configured window ──
  const armUndo = useCallback((label, restoreFn) => {
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoState({ label, restoreFn });
    undoTimerRef.current = setTimeout(() => setUndoState(null), UNDO_TIMEOUT_MS);
  }, []);

  // ── Execute the pending undo action ──
  const runUndo = useCallback(async () => {
    if (!undoState) return;
    const { restoreFn } = undoState;
    setUndoState(null);
    try {
      await restoreFn();
      await refetch();
      showToast('success', tr('undo_success', 'Restored'));
    } catch {
      showToast('error', tr('undo_failed', 'Could not undo'));
    }
  }, [undoState, refetch, showToast, tr]);

  /* ============================================================
   * Categories + Tags (derived from data)
   * ============================================================ */

  // ── Union of default categories and categories seen in transactions / statement preview ──
  const categories = useMemo(() => {
    const set = new Set(DEFAULT_CATEGORIES);
    transactions.forEach((tx) => { if (tx.category) set.add(String(tx.category)); });
    statementRows.forEach((row) => { if (row.category) set.add(String(row.category)); });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [transactions, statementRows]);

  // ── All tags seen in transactions ──
  const allTags = useMemo(() => {
    const set = new Set();
    transactions.forEach((tx) => {
      if (Array.isArray(tx.tags)) tx.tags.forEach((tg) => tg && set.add(String(tg)));
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [transactions]);

  /* ============================================================
   * Filter + Sort
   * ============================================================ */

  // ── Apply filters, search, presets, and sort ──
  const filtered = useMemo(() => {
    const now = currentDay ? getAppDate() : getAppDate();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    const search = deferredSearchTerm.trim().toLowerCase();
    const fromTs = dateFrom ? parseLocalDateToTimestamp(dateFrom) : null;
    const toTs = dateTo ? (parseLocalDateToTimestamp(dateTo) != null ? parseLocalDateToTimestamp(dateTo) + 86399999 : null) : null;
    const minAmt = amountMin !== '' ? Number(amountMin) : null;
    const maxAmt = amountMax !== '' ? Number(amountMax) : null;

    let result = transactions.filter((tx) => {
      if (filterType !== 'all' && tx.type !== filterType) return false;
      if (filterCategory !== 'all' && tx.category !== filterCategory) return false;
      if (filterTag !== 'all' && !(Array.isArray(tx.tags) && tx.tags.includes(filterTag))) return false;

      const amt = getTxAmount(tx);

      if (search) {
        const hay = `${tx.category || ''} ${tx.note || ''} ${tx.merchant || ''} ${amt} ${tx.bank_name || ''} ${tx.sender_name || ''} ${tx.receiver_name || ''} ${tx.transaction_number || ''}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }

      const txDateKey = toLocalDateKey(tx.date);
      const txTs = txDateKey ? parseLocalDateToTimestamp(txDateKey) : new Date(tx.date).getTime();
      if (Number.isFinite(txTs)) {
        if (fromTs != null && txTs < fromTs) return false;
        if (toTs != null && txTs > toTs) return false;
      }

      if (minAmt != null && Number.isFinite(minAmt) && amt < minAmt) return false;
      if (maxAmt != null && Number.isFinite(maxAmt) && amt > maxAmt) return false;

      // Presets
      if (activePreset === 'thisMonth') {
        if (!txDateKey) return false;
        const [y, m] = txDateKey.split('-').map(Number);
        if ((m - 1) !== currentMonth || y !== currentYear) return false;
      } else if (activePreset === 'highValue') {
        if (amt < 500) return false;
      } else if (activePreset === 'uncategorized') {
        if (tx.category && tx.category !== 'Other' && tx.category !== 'Uncategorized') return false;
      } else if (activePreset === 'income') {
        if (tx.type !== 'income') return false;
      } else if (activePreset === 'expense') {
        if (tx.type !== 'expense') return false;
      }

      return true;
    });

    // ── Sort with safe timestamp fallback ──
    const safeTime = (d) => {
      const key = toLocalDateKey(d);
      if (key) {
        const ts = parseLocalDateToTimestamp(key);
        if (ts != null) return ts;
      }
      const ts = new Date(d).getTime();
      return Number.isFinite(ts) ? ts : 0;
    };

    result.sort((a, b) => {
      switch (sortBy) {
        case 'date-desc': return safeTime(b.date) - safeTime(a.date);
        case 'date-asc': return safeTime(a.date) - safeTime(b.date);
        case 'amount-desc': return getTxAmount(b) - getTxAmount(a);
        case 'amount-asc': return getTxAmount(a) - getTxAmount(b);
        case 'category-asc':
          return String(a.category || '').localeCompare(String(b.category || ''));
        default: return 0;
      }
    });

    return result;
  }, [
    transactions, deferredSearchTerm, filterType, filterCategory, filterTag,
    activePreset, sortBy, dateFrom, dateTo, amountMin, amountMax, currentDay,
  ]);

  // ── Whether any filter is currently active (checks immediate searchInput) ──
  const hasActiveFilters =
    Boolean(searchInput || searchTerm) || filterType !== 'all' || filterCategory !== 'all' ||
    filterTag !== 'all' || activePreset !== 'all' || Boolean(dateFrom) || Boolean(dateTo) ||
    amountMin !== '' || amountMax !== '';

  // ── Reset all filters to their defaults ──
  const clearAllFilters = useCallback(() => {
    setSearchInput('');
    setSearchTerm('');
    setFilterType('all');
    setFilterCategory('all');
    setFilterTag('all');
    setActivePreset('all');
    setDateFrom('');
    setDateTo('');
    setAmountMin('');
    setAmountMax('');
    setShowAdvancedFilters(false);
  }, []);

  /* ============================================================
   * Selected Transaction
   * ============================================================ */

  // ── Currently focused transaction (from the list) ──
  const selectedTx = useMemo(() => {
    if (!selectedTxId) return null;
    return transactions.find((tx) => getTransactionId(tx) === String(selectedTxId)) || null;
  }, [selectedTxId, transactions]);

  /* ============================================================
   * Selection Handlers
   * ============================================================ */

  // ── Toggle select-all for the filtered list with set containment ──
  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const allFilteredIds = filtered.map(getTransactionId).filter(Boolean);
      if (allFilteredIds.length === 0) return prev;
      const allAreSelected = allFilteredIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allAreSelected) {
        allFilteredIds.forEach((id) => next.delete(id));
      } else {
        allFilteredIds.forEach((id) => next.add(id));
      }
      return next;
    });
  }, [filtered]);

  // ── Toggle selection for a single row ──
  const toggleSelectOne = useCallback((id, e) => {
    if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
    if (!id) return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // ── Clear all selections ──
  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  // ── Row component for virtualized transaction list (>25 items) ──
  const VirtualizedTxRow = useCallback(({ index, style }) => {
    const tx = filtered[index];
    if (!tx) return null;
    const transactionId = getTransactionId(tx);
    const isSelected = selectedIds.has(transactionId);
    const isActive = String(selectedTxId) === transactionId;
    const rowKey = transactionId || `tx-${index}`;

    return (
      <div style={{ ...style, paddingBottom: 6 }}>
        <div
          key={rowKey}
          className={`il-item ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}`}
          onClick={() => setSelectedTxId(transactionId)}
          role="button"
          tabIndex={0}
          aria-label={`${tx.category}, ${tx.type}, ${fmt(getTxAmount(tx))}`}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setSelectedTxId(transactionId);
            }
          }}
        >
          {/* ── Selection checkbox (only shown during bulk-selection mode) ── */}
          {showCheckboxes && (
            <button
              type="button"
              className="il-checkbox-btn"
              onClick={(e) => toggleSelectOne(transactionId, e)}
              aria-label={isSelected
                ? tr('deselect_transaction', 'Deselect transaction')
                : tr('select_transaction', 'Select transaction')}
              aria-pressed={isSelected}
            >
              {isSelected ? (
                <CheckSquare size={16} className="text-brand" aria-hidden />
              ) : (
                <Square size={16} aria-hidden />
              )}
            </button>
          )}

          {/* ── Category-specific icon ── */}
          {(() => {
            const { Icon, cls } = getCategoryVisual(tx.category, tx.type);
            return (
              <div className={`ili-icon ${tx.type} ${cls}`} aria-hidden>
                {(() => {
                  const matched = resolveBrandLogo(tx.merchant || tx.receiver_name || tx.bank_name || tx.note);
                  if (matched) {
                    return <BrandLogo brandId={matched.id} name={matched.name} size={30} />;
                  }
                  return <Icon size={16} strokeWidth={2} />;
                })()}
              </div>
            );
          })()}

          {/* ── Category, date, snippet ── */}
          <div className="ili-info">
            <p className="ili-cat">
              {highlight(tx.category || '', deferredSearchTerm)}
              {tx.budget_category && tx.budget_category !== 'auto' && (
                <span
                  style={{
                    marginLeft: 6,
                    fontSize: '0.70rem',
                    padding: '1px 6px',
                    borderRadius: 4,
                    background: tx.budget_category === 'none' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(var(--brand-primary-rgb), 0.12)',
                    color: tx.budget_category === 'none' ? 'var(--danger-color, #ef4444)' : 'var(--brand-primary)',
                    fontWeight: 600,
                  }}
                >
                  {tx.budget_category === 'none' ? 'No Budget' : `Budget: ${tx.budget_category}`}
                </span>
              )}
            </p>
            <p className="ili-date">
              {(() => {
                const k = toLocalDateKey(tx.date);
                if (k) {
                  const [y, m, d] = k.split('-').map(Number);
                  return new Date(y, m - 1, d).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
                }
                return new Date(tx.date).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
              })()}
              {tx.bank_name && <span className="ili-note-snip" style={{ color: 'var(--brand-primary)', fontWeight: 600 }}> · {highlight(tx.bank_name, deferredSearchTerm)}</span>}
              {(() => {
                const noteSnippet = cleanNoteText(tx.note, 36);
                if (tx.merchant) {
                  return <span className="ili-note-snip"> · {highlight(tx.merchant, deferredSearchTerm)}</span>;
                }
                if (noteSnippet && noteSnippet.toLowerCase() !== (tx.category || '').toLowerCase()) {
                  return <span className="ili-note-snip"> · {highlight(noteSnippet, deferredSearchTerm)}</span>;
                }
                return null;
              })()}
              {tx.type === 'income' && tx.sender_name && !['you', 'self'].includes(tx.sender_name.trim().toLowerCase()) && (
                <span className="ili-note-snip"> · From: {highlight(tx.sender_name, deferredSearchTerm)}</span>
              )}
              {tx.type === 'expense' && !tx.merchant && tx.receiver_name && !['you', 'self'].includes(tx.receiver_name.trim().toLowerCase()) && (
                <span className="ili-note-snip"> · To: {highlight(tx.receiver_name, deferredSearchTerm)}</span>
              )}
            </p>
          </div>

          {/* ── Amount ── */}
          <div className="ili-amount">
            <span className={tx.type}>
              {tx.type === 'income' ? '+' : '-'}{fmt(getTxAmount(tx))}
            </span>
          </div>
        </div>
      </div>
    );
  }, [filtered, selectedIds, selectedTxId, showCheckboxes, fmt, toggleSelectOne, tr, deferredSearchTerm, locale]);


  /* ============================================================
   * Bulk Delete (with undo)
   * ============================================================ */
  const handleBulkDelete = useCallback(async () => {
    if (selectedIds.size === 0 || isBulkOperating) return;
    const idsToDelete = Array.from(selectedIds);
    const snapshot = idsToDelete
      .map((id) => transactions.find((tx) => getTransactionId(tx) === id))
      .filter(Boolean);

    setIsBulkOperating(true);
    try {
      if (typeof api.bulkDeleteTransactions === 'function') {
        await api.bulkDeleteTransactions(idsToDelete);
      } else {
        // Fallback: parallel single deletes
        const results = await Promise.allSettled(idsToDelete.map((id) => deleteTransaction(id)));
        const failures = results.filter((r) => r.status === 'rejected');
        if (failures.length > 0) throw new Error(`${failures.length} of ${idsToDelete.length} failed`);
      }
      showToast('success', tr('bulk_deleted', `Deleted ${idsToDelete.length} transactions`));

      setSelectedIds(new Set());
      setShowBulkDeleteModal(false);
      if (selectedIds.has(String(selectedTxId))) setSelectedTxId(null);
      try {
        await refetch();
      } catch {
        /* quiet fallback */
      }

      // Snapshot for undo with whitelisted attributes to avoid echoing server-managed fields
      const restoreFn = async () => {
        const results = await Promise.allSettled(
          snapshot.map((tx) => addTransaction(sanitizeTransactionForRestore(tx)))
        );
        const failures = results.filter((r) => r.status === 'rejected');
        if (failures.length > 0) {
          throw new Error(`Restored ${snapshot.length - failures.length}/${snapshot.length}`);
        }
      };
      armUndo(tr('bulk_deleted_undo', `${idsToDelete.length} deleted`), restoreFn);
      try {
        await refetch();
      } catch (refetchErr) {
        console.warn('Post-bulk-delete refetch error:', refetchErr);
      }
    } catch (err) {
      showToast('error', err?.message || tr('bulk_delete_failed', 'Failed to delete some transactions'));
    } finally {
      setIsBulkOperating(false);
    }
  }, [selectedIds, isBulkOperating, transactions, deleteTransaction, addTransaction, refetch, showToast, tr, armUndo, selectedTxId]);

  /* ============================================================
   * Bulk Edit (category, type, date) — parallel with allSettled
   * ============================================================ */
  const handleBulkEdit = useCallback(async () => {
    if (selectedIds.size === 0 || isBulkOperating) return;
    const patch = {};
    if (bulkEdit.category) patch.category = bulkEdit.category;
    if (bulkEdit.type) patch.type = bulkEdit.type;
    if (bulkEdit.date) patch.date = bulkEdit.date;
    if (Object.keys(patch).length === 0) {
      showToast('error', tr('bulk_no_change', 'Choose at least one field to update.'));
      return;
    }

    setIsBulkOperating(true);
    try {
      const ids = Array.from(selectedIds);
      const results = await Promise.allSettled(
        ids.map((id) => editTransaction(id, patch))
      );
      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed > 0) {
        showToast('error', tr('bulk_edit_partial', `${failed} of ${ids.length} failed to update.`));
      } else {
        showToast('success', tr('bulk_edit_success', `Updated ${ids.length} transactions.`));
      }
      setSelectedIds(new Set());
      setShowBulkEditModal(false);
      setBulkEdit({ category: '', type: '', date: '' });
      await refetch();
    } catch (err) {
      showToast('error', err?.message || tr('bulk_edit_failed', 'Failed to update transactions.'));
    } finally {
      setIsBulkOperating(false);
    }
  }, [selectedIds, isBulkOperating, bulkEdit, editTransaction, refetch, showToast, tr]);

  /* ============================================================
   * Single Delete (with undo)
   * ============================================================ */
  const confirmDelete = useCallback(async () => {
    if (!deletingTx || isDeleting) return;
    const id = getTransactionId(deletingTx);
    if (!id) {
      showToast('error', tr('tx_invalid', 'Invalid transaction.'));
      setDeletingTx(null);
      return;
    }
    const snapshot = { ...deletingTx };
    const isTransferLeg = snapshot.entry_kind === 'transfer' && Boolean(snapshot.transfer_group_id);
    setIsDeleting(true);
    try {
      if (isTransferLeg) {
        await api.deleteTransferGroup(snapshot.transfer_group_id);
        showToast('success', tr('transfer_deleted', 'Transfer pair deleted'));
      } else {
        await deleteTransaction(id);
        showToast('success', tr('tx_deleted', 'Transaction deleted'));
      }
      if (String(selectedTxId) === id) setSelectedTxId(null);
      setDeletingTx(null);
      await refetch();

      if (!isTransferLeg) {
        const restoreFn = async () => {
          await addTransaction(sanitizeTransactionForRestore(snapshot));
        };
        armUndo(tr('tx_deleted', 'Transaction deleted'), restoreFn);
      }
    } catch (err) {
      showToast('error', err?.response?.data?.error || err?.message || tr('tx_delete_failed', 'Failed to delete transaction'));
    } finally {
      setIsDeleting(false);
    }
  }, [deletingTx, isDeleting, deleteTransaction, refetch, showToast, tr, selectedTxId, addTransaction, armUndo]);

  const confirmReverse = useCallback(async () => {
    if (!reversingTx || isReversing) return;
    const id = getTransactionId(reversingTx);
    if (!id) return;
    setIsReversing(true);
    try {
      const idempotencyKey = `rev-${id}-${crypto?.randomUUID ? crypto.randomUUID() : Date.now()}`;
      await api.reverseTransaction(id, null, { idempotencyKey });
      showToast('success', tr('tx_reversed', 'Reversal entry recorded'));
      setReversingTx(null);
      setSelectedTxId(null);
      await refetch();
    } catch (err) {
      showToast('error', err?.response?.data?.error || err?.message || tr('tx_reverse_failed', 'Could not reverse transaction'));
    } finally {
      setIsReversing(false);
    }
  }, [reversingTx, isReversing, refetch, showToast, tr]);

  const confirmRefund = useCallback(async () => {
    if (!refundingTx || isRefunding) return;
    const id = getTransactionId(refundingTx);
    if (!id) return;
    const rawVal = String(refundAmountInput || '').trim();
    const numericVal = rawVal === '' ? undefined : Number(rawVal);
    if (numericVal !== undefined && (!Number.isFinite(numericVal) || numericVal <= 0)) {
      showToast('error', tr('invalid_refund_amount', 'Enter a valid positive refund amount.'));
      return;
    }
    setIsRefunding(true);
    try {
      const idempotencyKey = `rfd-${id}-${crypto?.randomUUID ? crypto.randomUUID() : Date.now()}`;
      await api.refundTransaction(id, numericVal !== undefined ? { amount: numericVal } : {}, { idempotencyKey });
      showToast('success', tr('tx_refunded', 'Refund entry recorded'));
      setRefundingTx(null);
      setRefundAmountInput('');
      setSelectedTxId(null);
      await refetch();
    } catch (err) {
      showToast('error', err?.response?.data?.error || err?.message || tr('tx_refund_failed', 'Could not refund transaction'));
    } finally {
      setIsRefunding(false);
    }
  }, [refundingTx, isRefunding, refundAmountInput, refetch, showToast, tr]);

  /* ============================================================
   * Add / Edit / Duplicate Submits — with error toasts
   * ============================================================ */

  // ── Add a new transaction ──
  const handleAdd = useCallback(async (tx) => {
    await addTransaction(tx);
    setIsAdding(false);
    showToast('success', tr('tx_added', 'Transaction added'));
  }, [addTransaction, showToast, tr]);

  // ── Duplicate a transaction ──
  const handleDuplicate = useCallback(async (tx) => {
    await addTransaction(tx);
    setDuplicateTxData(null);
    showToast('success', tr('tx_duplicated', 'Transaction duplicated'));
  }, [addTransaction, showToast, tr]);

  // ── Edit an existing transaction ──
  const handleEdit = useCallback(async (tx) => {
    const id = getTransactionId(editingTx);
    await editTransaction(id, tx);
    setEditingTx(null);
    showToast('success', tr('tx_updated', 'Transaction updated'));
  }, [editTransaction, editingTx, showToast, tr]);

  /* ============================================================
   * Duplicate Action
   * ============================================================ */

  // ── Prepare a copy of the given transaction for the form ──
  const prepareDuplicate = useCallback((tx) => {
    setFormInstanceId((prev) => prev + 1);
    setDuplicateTxData({
      type: tx.type,
      category: tx.category,
      amount: getTxAmount(tx),
      note: tx.note ? `${tx.note} (Copy)` : 'Copy',
      date: toLocalDateKey(new Date()),  // local date, not UTC
      merchant: tx.merchant,
      tags: tx.tags,
      payment_method: tx.payment_method,
      is_recurring: tx.is_recurring,
      recurrence_interval: tx.recurrence_interval,
    });
  }, []);

  /* ============================================================
   * CSV Export (RFC 4180 + BOM)
   * ============================================================ */
  const handleExportCSV = useCallback((exportSelected = false) => {
    const listToExport = exportSelected
      ? filtered.filter((t) => selectedIds.has(getTransactionId(t)))
      : filtered;

    if (listToExport.length === 0) {
      showToast('error', tr('nothing_to_export', 'No transactions to export'));
      return;
    }

    try {
      const headers = ['Date', 'Type', 'Category', 'Merchant', 'Bank', 'Sender', 'Receiver', 'Txn ID', 'Note', 'Tags', 'Amount'];
      const rows = listToExport.map((t) => [
        toLocalDateKey(t.date),
        t.type,
        t.category || '',
        t.merchant || '',
        t.bank_name || '',
        t.sender_name || '',
        t.receiver_name || '',
        t.transaction_number || '',
        t.note || '',
        Array.isArray(t.tags) ? t.tags.join(',') : '',
        getTxAmount(t).toFixed(2),
      ]);

      const csvContent = [
        headers.map(escapeCsvField).join(','),
        ...rows.map((r) => r.map(escapeCsvField).join(',')),
      ].join('\n');

      const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `transactions_${exportSelected ? 'selected_' : ''}${toLocalDateKey(new Date())}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setShowExportMenu(false);
      showToast('success', tr('csv_exported', 'CSV downloaded'));
    } catch (err) {
      console.error(err);
      showToast('error', tr('export_failed', 'Export failed'));
    }
  }, [filtered, selectedIds, showToast, tr]);

  /* ============================================================
   * JSON Export (sanitized payload)
   * ============================================================ */
  const handleExportJSON = useCallback((exportSelected = false) => {
    try {
      const listToExport = exportSelected
        ? filtered.filter((t) => selectedIds.has(getTransactionId(t)))
        : filtered;

      if (listToExport.length === 0) {
        showToast('error', tr('nothing_to_export', 'No transactions to export'));
        return;
      }

      const sanitized = listToExport.map((t) => ({
        date: toLocalDateKey(t.date),
        type: t.type,
        category: t.category,
        merchant: t.merchant,
        note: t.note,
        tags: t.tags,
        amount: getTxAmount(t),
        payment_method: t.payment_method,
      }));
      const blob = new Blob([JSON.stringify(sanitized, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `transactions_${exportSelected ? 'selected_' : ''}${toLocalDateKey(new Date())}.json`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setShowExportMenu(false);
      showToast('success', tr('json_exported', 'JSON downloaded'));
    } catch (err) {
      console.error(err);
      showToast('error', tr('export_failed', 'Export failed'));
    }
  }, [filtered, selectedIds, showToast, tr]);

  /* ============================================================
   * PDF Export (lazy-loaded)
   * ============================================================ */
  const handleExportPDF = useCallback(async (exportSelected = false) => {
    setShowExportMenu(false);
    if (isExporting) return;
    setIsExporting(true);
    try {
      const listToExport = exportSelected
        ? filtered.filter((t) => selectedIds.has(getTransactionId(t)))
        : filtered;

      if (listToExport.length === 0) {
        showToast('error', tr('nothing_to_export', 'No transactions to export'));
        return;
      }

      const { exportToPDF } = await import('../services/pdfExport');
      await exportToPDF(user, listToExport, currencyInfo, locale);
      showToast('success', tr('pdf_generated', 'PDF report generated'));
    } catch (err) {
      console.error(err);
      showToast('error', tr('pdf_failed', 'Failed to generate PDF'));
    } finally {
      setIsExporting(false);
    }
  }, [user, filtered, selectedIds, currencyInfo, locale, showToast, tr, isExporting]);

  /* ============================================================
   * Excel Export (streaming .xlsx via backend)
   * ============================================================ */
  const handleExportExcel = useCallback(async () => {
    setShowExportMenu(false);
    if (isExporting || !USER_ID) return;
    setIsExporting(true);
    try {
      await api.exportToExcel(USER_ID);
      showToast('success', tr('excel_generated', 'Excel workbook exported!'));
    } catch (err) {
      console.error(err);
      showToast('error', err?.message || err?.response?.data?.error || tr('excel_failed', 'Failed to export Excel workbook'));
    } finally {
      setIsExporting(false);
    }
  }, [USER_ID, isExporting, showToast, tr]);

  /* ============================================================
   * Bank Statement Import (CSV, Excel, PDF)
   * ============================================================ */
  const applyStatementPreview = useCallback((analysis) => {
    if (!analysis || !Array.isArray(analysis.transactions)) {
      showToast('error', tr('statement_failed', 'Could not analyze this statement. The file may be corrupted or unsupported.'));
      return;
    }
    const rows = analysis.transactions.map((row) => ({
      ...row,
      selected: !row.duplicate,
      id: row.id || `${row.date}-${row.merchant}-${row.amount}-${Math.random().toString(36).slice(2, 8)}`,
    }));

    setImportSummary(analysis.summary || null);
    setWalletUsage({
      current: analysis.summary?.currentTxCount ?? analysis.currentCount ?? rawTransactions.length,
      limit: analysis.summary?.maxLimit ?? analysis.userLimit ?? 1000,
      available: analysis.summary?.remainingSlots ?? analysis.availableSlots ?? Math.max(0, 1000 - rawTransactions.length),
    });

    setStatementRows(rows);
    setShowImportModal(true);
    showToast('success', tr(
      'statement_detected',
      `${analysis.summary?.detected || rows.length} transactions detected. Review before adding.`
    ));
  }, [showToast, tr, rawTransactions.length]);

  const handleOpenImportPicker = useCallback(() => {
    if (isAnalyzingStatement) return;
    const input = fileInputRef.current;
    if (!input) return;
    // Clear previous selection synchronously so re-selecting the same file still fires onChange.
    input.value = '';
    input.click();
  }, [isAnalyzingStatement]);

  const processStatementFile = useCallback(async (file) => {
    if (!file || isAnalyzingStatement) return;
    if (file.size > 10 * 1024 * 1024) {
      showToast('error', tr('file_too_large', 'Please choose a file smaller than 10 MB.'));
      return;
    }
    setIsAnalyzingStatement(true);
    setStatementDateFormat('');
    setStatementFileCtx({ file, filename: file.name, password: null });
    try {
      const analysis = await api.previewBankStatement({
        file,
        filename: file.name,
      });
      applyStatementPreview(analysis);
    } catch (error) {
      if (error?.response?.data?.code === 'PDF_PASSWORD_REQUIRED') {
        setPdfPasswordPrompt({
          file,
          filename: file.name,
          fileType: file.type || '',
        });
        setPdfPasswordError('');
        setPdfPasswordInput('');
        return;
      }
      if (error?.response?.data?.ocr_required || error?.response?.data?.code === 'PDF_OCR_REQUIRED') {
        showToast('error', tr(
          'pdf_ocr_required',
          'This PDF appears to be a scanned image with no selectable text. Please export as CSV/XLSX or enable OCR.'
        ));
        return;
      }
      const status = error?.response?.status;
      const errMessage = String(error?.response?.data?.error || error?.response?.data?.message || error?.message || '');
      if (/anchors/i.test(errMessage)) {
        showToast('error', tr(
          'statement_unsupported_layout',
          'This file has an unsupported layout. Please export as CSV if the issue persists.'
        ));
        return;
      }
      if (error?.code === 'ECONNABORTED' || /timeout/i.test(errMessage)) {
        showToast('error', tr(
          'statement_timeout',
          'Statement analysis timed out while waking the server or running OCR. Please retry in a few seconds.'
        ));
        return;
      }
      if (!error?.response) {
        showToast('error', tr(
          'statement_network_error',
          'Could not reach the API server. Check your network connection or CORS/VITE_API_URL deployment settings.'
        ));
        return;
      }
      if (status === 413) {
        showToast('error', tr('file_too_large', 'Statement file is too large for the server limit (max 10 MB).'));
        return;
      }
      showToast('error', errMessage || tr(
        'statement_failed',
        'Could not analyze this statement. Supported formats: CSV, Excel (.xlsx, .xls), and PDF (Paytm, GPay, PhonePe, BharatPe, Banks).'
      ));
    } finally {
      setIsAnalyzingStatement(false);
    }
  }, [applyStatementPreview, isAnalyzingStatement, showToast, tr]);

  const handleFileUpload = useCallback(async (e) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      await processStatementFile(file);
    } finally {
      input.value = '';
    }
  }, [processStatementFile]);

  const handlePageDragOver = useCallback((e) => {
    if (!Array.from(e.dataTransfer?.types || []).includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    if (!isDragActive) setIsDragActive(true);
  }, [isDragActive]);

  const handlePageDragLeave = useCallback((e) => {
    if (e.currentTarget && e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragActive(false);
  }, []);

  const handlePageDrop = useCallback(async (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    setIsDragActive(false);
    const file = e.dataTransfer.files[0];
    if (file) {
      await processStatementFile(file);
    }
  }, [processStatementFile]);

  // ── Re-analyze current statement with explicit dateFormat (DMY vs MDY) ──
  const handleReanalyzeDateFormat = useCallback(async (nextFormat) => {
    if (!statementFileCtx?.file || isAnalyzingStatement) return;
    const previousFormat = statementDateFormat;
    setStatementDateFormat(nextFormat);
    setIsAnalyzingStatement(true);
    try {
      const analysis = await api.previewBankStatement({
        file: statementFileCtx.file,
        filename: statementFileCtx.filename,
        password: statementFileCtx.password || undefined,
        dateFormat: nextFormat || undefined,
      });
      applyStatementPreview(analysis);
    } catch (error) {
      setStatementDateFormat(previousFormat);
      showToast('error', error?.response?.data?.error || tr('statement_failed', 'Could not re-analyze statement.'));
    } finally {
      setIsAnalyzingStatement(false);
    }
  }, [statementFileCtx, isAnalyzingStatement, statementDateFormat, applyStatementPreview, showToast, tr]);

  // ── Unlock and analyze password-protected PDF statement ──
  const handleUnlockPdf = useCallback(async (e) => {
    if (e) e.preventDefault();
    if (!pdfPasswordInput.trim() || !pdfPasswordPrompt || !pdfPasswordPrompt.file) return;
    setIsAnalyzingStatement(true);
    setPdfPasswordError('');
    try {
      const pwd = pdfPasswordInput.trim();
      const analysis = await api.previewBankStatement({
        file: pdfPasswordPrompt.file,
        filename: pdfPasswordPrompt.filename,
        fileType: pdfPasswordPrompt.fileType,
        password: pwd,
      });

      setStatementFileCtx({
        file: pdfPasswordPrompt.file,
        filename: pdfPasswordPrompt.filename,
        password: pwd,
      });
      setPdfPasswordPrompt(null);
      setPdfPasswordInput('');
      applyStatementPreview(analysis);
    } catch (error) {
      if (error?.response?.data?.ocr_required || error?.response?.data?.code === 'PDF_OCR_REQUIRED') {
        setPdfPasswordPrompt(null);
        setPdfPasswordInput('');
        showToast('error', tr(
          'pdf_ocr_required',
          'This PDF appears to be a scanned image with no selectable text. Please export as CSV/XLSX or enable OCR.'
        ));
        return;
      }
      setPdfPasswordError(
        error?.response?.data?.error ||
        tr('pdf_password_incorrect', 'Incorrect password for this protected PDF statement.')
      );
    } finally {
      setIsAnalyzingStatement(false);
    }
  }, [pdfPasswordInput, pdfPasswordPrompt, applyStatementPreview, showToast, tr]);

  // ── Update a single statement row during review ──
  const updateStatementRow = useCallback((id, patch) => {
    setStatementRows((rows) => rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  }, []);

  // ── Count of statement rows marked for import ──
  const selectedStatementCount = useMemo(
    () => statementRows.filter((row) => row.selected).length,
    [statementRows]
  );

  // ── Confirm and import the selected statement rows ──
  const handleConfirmImport = useCallback(async () => {
    const selections = statementRows.filter((row) => row.selected);
    if (selections.length === 0 || isImporting) return;

    if ((walletUsage.current + selections.length) > walletUsage.limit) {
      showToast('error', tr(
        'limit_exceeded',
        `Cannot import ${selections.length} transactions. User limit is ${walletUsage.limit} transactions (${Math.max(0, walletUsage.limit - walletUsage.current)} slots available).`
      ));
      return;
    }

    setIsImporting(true);
    try {
      const result = await api.importBankStatement(selections);
      showToast('success', tr(
        'import_success',
        `${result.created} transaction${result.created === 1 ? '' : 's'} added${result.skipped ? `; ${result.skipped} skipped.` : ''}${result.userLimitReached ? ` (Reached maximum limit of 1,000 transactions)` : '.'}`
      ));
      setShowImportModal(false);
      setStatementRows([]);
      setImportSummary(null);
      await refetch();
    } catch (error) {
      const msg = error?.response?.data?.error || error?.response?.data?.message || error?.message;
      showToast('error', msg || tr('import_failed', 'Could not add the selected transactions.'));
    } finally {
      setIsImporting(false);
    }
  }, [statementRows, isImporting, showToast, tr, refetch, walletUsage]);

  /* ============================================================
   * Unified Signature Receipt Actions (Single Source of Truth + Mutex)
   * Every button shares one descriptor and one synchronous in-flight guard
   * so one click produces EXACTLY one operation and one toast notification.
   * ============================================================ */
  const buildReceiptDescriptor = useCallback((tx) => {
    const isIncome = tx.type === 'income';
    const entryKind = String(tx.entry_kind || '').toLowerCase();
    const isTransfer = entryKind === 'transfer' || (!entryKind && String(tx.category || '').toLowerCase().includes('transfer'));
    const isRefund = entryKind === 'refund' || (!entryKind && String(tx.category || '').toLowerCase().includes('refund'));
    const isReversal = entryKind === 'reversal';
    const tone = isTransfer ? 'lavender' : isRefund ? 'teal' : isReversal ? 'amber' : 'lime';
    const flowLabel = isTransfer
      ? 'Internal / Transfer'
      : isRefund
        ? 'Refund / Credit'
        : isReversal
          ? 'Reversal / Entry'
          : isIncome
            ? 'Incoming / Income'
            : 'Outgoing / Expense';

    const k = toLocalDateKey(tx.date);
    const txDateObj = k
      ? (() => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); })()
      : new Date(tx.date);
    const validDate = !Number.isNaN(txDateObj.getTime());
    const dayNum = validDate ? String(txDateObj.getDate()).padStart(2, '0') : '--';
    const monthName = validDate ? txDateObj.toLocaleDateString(locale, { month: 'long' }) : '';
    const yearWeekday = validDate
      ? `${txDateObj.getFullYear()} / ${txDateObj.toLocaleDateString(locale, { weekday: 'long' })}`
      : '';
    const payMethod = formatPaymentMethod(tx.payment_method);
    const refId = tx.transaction_number || (tx._id ? `REF-${String(tx._id).slice(-10).toUpperCase()}` : (tx.id ? `REF-${String(tx.id).slice(-10).toUpperCase()}` : 'RECORD'));
    const recordIdx = String(Math.max(1, filtered.findIndex((item) => getTransactionId(item) === getTransactionId(tx)) + 1)).padStart(2, '0');
    const noteToShow = cleanNoteText(tx.note);
    const signedAmount = `${isIncome ? '+' : '-'}${fmt(getTxAmount(tx))}`;
    const payee = tx.merchant || tx.receiver_name || tx.sender_name || tx.category || tr('uncategorized', 'Uncategorized');
    const sourceLabel = isIncome ? tr('source_or_sender', 'Source / From') : tr('source_account', 'Source Account');
    const budgetLink = !isTransfer && tx.type === 'expense'
      ? (tx.budget_category === 'none'
        ? tr('unlinked', 'None (Unlinked)')
        : (tx.budget_category && tx.budget_category !== 'auto'
          ? tx.budget_category
          : `${tx.category || 'General'} / Auto`))
      : '';

    return {
      flowLabel,
      tone,
      isIncome,
      formattedSignedAmount: signedAmount,
      payee,
      category: tx.category || tr('uncategorized', 'Uncategorized'),
      payMethod,
      dayNum,
      monthName,
      yearWeekday,
      dateLabel: k || '',
      sourceAccount: tx.bank_name || tx.sender_name || tx.receiver_name || '',
      sourceLabel,
      budgetLink,
      note: noteToShow,
      tags: Array.isArray(tx.tags) ? tx.tags : [],
      refId,
      recordIdx,
      darkMode: resolveEffectiveTheme(theme) === 'amoled',
    };
  }, [locale, filtered, fmt, tr, theme]);

  const handleDownloadReceiptPNG = useCallback(async (txArg) => {
    const tx = txArg && typeof txArg === 'object' && ('amount' in txArg || '_id' in txArg || 'id' in txArg)
      ? txArg
      : selectedTx;
    if (!tx || receiptActionBusyRef.current) return;
    receiptActionBusyRef.current = true;
    setShowReceiptExportMenu(false);
    setActiveReceiptAction('png');

    try {
      const { generateReceiptAsset, sanitizeReceiptFileName, downloadBlobFile } = await import('../utils/receiptImage');
      const descriptor = buildReceiptDescriptor(tx);
      const { blob } = await generateReceiptAsset(descriptor);
      downloadBlobFile(blob, sanitizeReceiptFileName(descriptor.refId, 'png'));
      showToast('success', tr('receipt_downloaded', 'Receipt PNG downloaded!'));
    } catch (err) {
      console.error('Failed to download PNG receipt:', err);
      showToast('error', tr('receipt_share_failed', 'Failed to generate receipt image'));
    } finally {
      receiptActionBusyRef.current = false;
      setActiveReceiptAction(null);
    }
  }, [selectedTx, buildReceiptDescriptor, showToast, tr]);

  const handleCopyReceiptImage = useCallback(async (txArg) => {
    const tx = txArg && typeof txArg === 'object' && ('amount' in txArg || '_id' in txArg || 'id' in txArg)
      ? txArg
      : selectedTx;
    if (!tx || receiptActionBusyRef.current) return;
    receiptActionBusyRef.current = true;
    setShowReceiptExportMenu(false);
    setActiveReceiptAction('copy');

    try {
      const { copyReceiptImageToClipboard } = await import('../utils/receiptImage');
      const result = await copyReceiptImageToClipboard(buildReceiptDescriptor(tx));
      if (!result.supported) {
        showToast('info', tr('copy_image_unsupported', 'Image copy is unsupported in this browser. Use Download PNG instead.'));
        return;
      }
      showToast('success', tr('receipt_image_copied', 'Receipt image copied to clipboard!'));
    } catch (err) {
      console.error('Failed to copy receipt image:', err);
      showToast('error', tr('copy_image_failed', 'Could not copy receipt image. Try Download PNG instead.'));
    } finally {
      receiptActionBusyRef.current = false;
      setActiveReceiptAction(null);
    }
  }, [selectedTx, buildReceiptDescriptor, showToast, tr]);

  const handlePrintReceipt = useCallback(() => {
    if (receiptActionBusyRef.current) return;
    receiptActionBusyRef.current = true;
    setShowReceiptExportMenu(false);
    setShowReceiptMenu(false);
    setActiveReceiptAction('print');
    try {
      document.body.classList.add('is-printing-receipt');
      const cleanup = () => {
        document.body.classList.remove('is-printing-receipt');
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup);
      setTimeout(() => {
        try { window.print(); } finally {
          setTimeout(cleanup, 1500);
        }
      }, 60);
    } finally {
      receiptActionBusyRef.current = false;
      setActiveReceiptAction(null);
    }
  }, []);

  const handleShareTicketPic = useCallback(async (txArg) => {
    const tx = txArg && typeof txArg === 'object' && ('amount' in txArg || '_id' in txArg || 'id' in txArg)
      ? txArg
      : selectedTx;
    if (!tx || receiptActionBusyRef.current) return;
    receiptActionBusyRef.current = true;
    setShowReceiptExportMenu(false);
    setActiveReceiptAction('share');

    try {
      const {
        generateReceiptAsset,
        buildReceiptShareText,
        sanitizeReceiptFileName,
        downloadBlobFile,
      } = await import('../utils/receiptImage');
      const descriptor = buildReceiptDescriptor(tx);
      const shareText = buildReceiptShareText(descriptor);
      const fileName = sanitizeReceiptFileName(descriptor.refId, 'png');
      const { blob } = await generateReceiptAsset(descriptor);

      // 1. Native Web Share API with PNG file (iOS Safari, Android Chrome, supported desktop)
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        let canShareFiles = false;
        let file = null;
        try {
          file = new File([blob], fileName, { type: 'image/png' });
          canShareFiles = typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
        } catch {
          canShareFiles = false;
        }

        if (canShareFiles && file) {
          try {
            await navigator.share({
              files: [file],
              title: `${tr('payment_receipt', 'Payment Receipt')} - ${descriptor.formattedSignedAmount}`,
              text: shareText,
            });
            showToast('success', tr('receipt_shared', 'Receipt picture shared!'));
            return;
          } catch (shareErr) {
            if (shareErr?.name === 'AbortError') return;
          }
        }
      }

      // 2. Download fallback when native file sharing is unavailable
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        downloadBlobFile(blob, fileName);
        showToast('success', tr('receipt_downloaded', 'Receipt picture downloaded!'));
        return;
      }

      // 3. Last-resort text share fallback
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try {
          await navigator.share({ title: 'MyCoinwise Receipt', text: shareText });
          showToast('success', tr('receipt_shared', 'Receipt shared!'));
          return;
        } catch (err) {
          if (err?.name === 'AbortError') return;
        }
      }
      showToast('error', tr('receipt_share_failed', 'Failed to share receipt image'));
    } catch (err) {
      console.error('Failed to generate receipt picture:', err);
      showToast('error', tr('receipt_share_failed', 'Failed to share receipt image'));
    } finally {
      receiptActionBusyRef.current = false;
      setActiveReceiptAction(null);
    }
  }, [selectedTx, buildReceiptDescriptor, tr, showToast]);

  /* ---------------- Download Signature PDF Receipt ---------------- */
  const handleDownloadReceiptPDF = useCallback(async (txArg) => {
    const targetTx = txArg && typeof txArg === 'object' && ('amount' in txArg || '_id' in txArg || 'id' in txArg)
      ? txArg
      : selectedTx;
    if (!targetTx || receiptActionBusyRef.current) return;
    receiptActionBusyRef.current = true;
    setShowReceiptExportMenu(false);
    setActiveReceiptAction('pdf');
    try {
      const { exportSignatureReceiptPDF } = await import('../utils/receiptImage');
      const res = await exportSignatureReceiptPDF(buildReceiptDescriptor(targetTx));
      if (res?.success) {
        showToast('success', tr('receipt_pdf_downloaded', 'PDF receipt downloaded!'));
      } else {
        showToast('error', res?.error || tr('pdf_failed', 'Failed to generate PDF'));
      }
    } catch (err) {
      console.error('Failed to export receipt PDF:', err);
      showToast('error', tr('pdf_failed', 'Failed to generate PDF'));
    } finally {
      receiptActionBusyRef.current = false;
      setActiveReceiptAction(null);
    }
  }, [selectedTx, buildReceiptDescriptor, showToast, tr]);

  /* ============================================================
   * Keyboard Shortcuts
   * ============================================================ */
  useEffect(() => {
    const onKey = (e) => {
      const target = e.target;
      const inField = target instanceof HTMLElement && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.isContentEditable ||
        target.tagName === 'SELECT'
      );

      if (e.key === '/' && !inField) {
        e.preventDefault();
        searchInputRef.current?.focus();
        return;
      }
      if ((e.key === 'n' || e.key === 'N') && !inField && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleOpenAdd();
        return;
      }
      if (e.key === 'Escape' && !inField) {
        if (e.defaultPrevented || selectedTxId) {
          return;
        }
        if (selectedIds.size > 0) {
          clearSelection();
        } else if (hasActiveFilters) {
          clearAllFilters();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedIds.size, hasActiveFilters, clearSelection, clearAllFilters, handleOpenAdd, selectedTxId]);

  /* ============================================================
   * Memoized Totals & Selection Stats
   * ============================================================ */

  // ── Income / expense / net across all live non-transfer transactions ──
  const totals = useMemo(() => {
    let income = 0;
    let expense = 0;
    for (const tx of transactions) {
      if (isTransferTransaction(tx)) continue;
      const amt = getTxAmount(tx);
      if (tx.type === 'income') income += amt;
      else if (tx.type === 'expense') expense += amt;
    }
    return { income, expense, net: income - expense };
  }, [transactions]);

  const allFilteredIds = useMemo(() => filtered.map(getTransactionId).filter(Boolean), [filtered]);
  const allFilteredSelected = allFilteredIds.length > 0 && allFilteredIds.every((id) => selectedIds.has(id));
  const visibleSelectedCount = useMemo(() => allFilteredIds.filter((id) => selectedIds.has(id)).length, [allFilteredIds, selectedIds]);

  /* ============================================================
   * Loading State
   * ============================================================ */

  // ── Skeleton while auth or data load is in progress ──
  if ((contextLoading && !user) || !user || (contextLoading && transactions.length === 0)) {
    return (
      <div className="inbox-layout-page tx-page">
        <div className="inbox-header">
          <div className="ih-titles">
            <h2>{tr('transactions', 'Transactions')}</h2>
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
    <ErrorBoundary>
      <div
        className={`inbox-layout-page tx-page ${isDragActive ? 'tx-drop-active' : ''}`}
        onDragOver={handlePageDragOver}
        onDragLeave={handlePageDragLeave}
        onDrop={handlePageDrop}
      >
      {/* ── Visually-hidden file input for statement import (avoids display:none picker blocks) ── */}
      <input
        id={statementInputId}
        type="file"
        ref={fileInputRef}
        className="sr-only"
        accept=".csv,.tsv,.xlsx,.xlsm,.xls,.pdf,.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp,text/csv,application/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,application/vnd.ms-excel,application/pdf"
        style={{
          position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
          overflow: 'hidden', clip: 'rect(0, 0, 0, 0)', whiteSpace: 'nowrap', border: 0, zIndex: -1,
        }}
        onChange={handleFileUpload}
        tabIndex={-1}
      />

      {/* ===================== Header ===================== */}
      <div className="inbox-header">
        <div className="ih-titles">
          <h2>{tr('transactions', 'Transactions')}</h2>
          <span className="ih-badge">
            {filtered.length} / {transactions.length}
          </span>
        </div>

        <div className="inbox-header-actions">
          {/* ── Add new transaction ── */}
          <motion.button
            type="button"
            aria-label={tr('add_transaction', 'Add transaction')}
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            className="btn-primary tx-add-btn"
            onClick={handleOpenAdd}
          >
            <Plus size={15} />
            <span className="tx-btn-text-full">{tr('add_transaction', 'Add Transaction')}</span>
            <span className="tx-btn-text-short">{tr('add', 'Add')}</span>
          </motion.button>

          {/* ── Import statement button ── */}
          <motion.button
            type="button"
            whileHover={{ scale: 1.02 }}
            whileTap={{ scale: 0.98 }}
            className="btn-secondary tx-import-btn"
            onClick={handleOpenImportPicker}
            aria-controls={statementInputId}
            title={tr('import_title', 'Import bank statements or receipt images (CSV, Excel, PDF, PNG, JPG from Paytm, GPay, PhonePe, BharatPe, Banks)')}
            disabled={isAnalyzingStatement}
          >
            {isAnalyzingStatement ? <Loader2 size={14} className="spin" /> : <Upload size={14} />}
            <span className="btn-label">{isAnalyzingStatement ? tr('analyzing', 'Analyzing…') : tr('import_statement', 'Import')}</span>
          </motion.button>

          {/* ── Export dropdown ── */}
          <div className="dropdown-container" style={{ position: 'relative' }}>
            <motion.button
              type="button"
              whileHover={{ scale: 1.02 }}
              whileTap={{ scale: 0.98 }}
              className="btn-secondary tx-export-btn"
              onClick={() => setShowExportMenu((v) => !v)}
              aria-expanded={showExportMenu}
              aria-haspopup="menu"
            >
              <Download size={14} /> <span className="btn-label">{tr('export', 'Export')}</span> <ChevronDown size={13} />
            </motion.button>

            <AnimatePresence>
              {showExportMenu && (
                <motion.div
                  className="tx-export-dropdown glass"
                  role="menu"
                  initial={{ opacity: 0, y: -8, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -8, scale: 0.95 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button type="button" role="menuitem" className="tx-export-item" onClick={() => handleExportCSV(false)}>
                    <FileSpreadsheet size={15} className="text-success" aria-hidden /> {tr('export_csv', 'Export CSV (Excel)')}
                  </button>
                  <button type="button" role="menuitem" className="tx-export-item" onClick={handleExportExcel} disabled={isExporting || !USER_ID}>
                    {isExporting ? <Loader2 size={15} className="spin" /> : <FileSpreadsheet size={15} className="text-success" aria-hidden />}
                    {tr('export_xlsx', 'Export Excel (.xlsx)')}
                  </button>
                  <button type="button" role="menuitem" className="tx-export-item" onClick={handleExportPDF} disabled={isExporting}>
                    {isExporting ? <Loader2 size={15} className="spin" /> : <FileText size={15} className="text-danger" aria-hidden />}
                    {isExporting ? tr('generating', 'Generating…') : tr('export_pdf', 'Export PDF Report')}
                  </button>
                  <button type="button" role="menuitem" className="tx-export-item" onClick={handleExportJSON}>
                    <FileCode size={15} className="text-brand" aria-hidden /> {tr('export_json', 'Export JSON')}
                  </button>
                  {selectedIds.size > 0 && (
                    <>
                      <button type="button" role="menuitem" className="tx-export-item" onClick={() => handleExportCSV(true)}>
                        <CheckSquare size={15} aria-hidden /> {tr('export_selected_csv', 'Export Selected (CSV)')} ({selectedIds.size})
                      </button>
                      <button type="button" role="menuitem" className="tx-export-item" onClick={() => handleExportJSON(true)}>
                        <FileCode size={15} className="text-brand" aria-hidden /> {tr('export_selected_json', 'Export Selected (JSON)')} ({selectedIds.size})
                      </button>
                      <button type="button" role="menuitem" className="tx-export-item" onClick={() => handleExportPDF(true)} disabled={isExporting}>
                        <FileText size={15} className="text-danger" aria-hidden /> {tr('export_selected_pdf', 'Export Selected (PDF)')} ({selectedIds.size})
                      </button>
                    </>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* ===================== Quick Presets ===================== */}
      <div className="tx-presets-strip" role="group" aria-label={tr('quick_filters', 'Quick filters')}>
        {[
          { id: 'all', label: tr('category_all', 'All') },
          { id: 'thisMonth', label: tr('this_month', 'This Month') },
          { id: 'highValue', label: tr('high_value', 'High Value (>500)') },
          { id: 'uncategorized', label: tr('uncategorized', 'Uncategorized') },
          { id: 'income', label: tr('income_label', 'Income') },
          { id: 'expense', label: tr('expense_label', 'Expense') },
        ].map((p) => (
          <button
            key={p.id}
            type="button"
            className={`tx-preset-pill ${activePreset === p.id ? 'active' : ''}`}
            onClick={() => setActivePreset(p.id)}
            aria-pressed={activePreset === p.id}
          >
            {p.label}
          </button>
        ))}
      </div>

      {/* ===================== Flow Summary Strip ===================== */}
      {filtered.length > 0 && (
        <div className="tx-summary-strip glass" role="region" aria-label={tr('summary', 'Summary')}>
          <div className="tss-col income">
            <span className="tss-label">
              <ArrowUpRight size={13} className="tss-label-icon income" aria-hidden />
              {tr('income_label', 'Income')}
            </span>
            <span className="tss-val income">+{fmt(totals.income)}</span>
          </div>
          <div className="tss-divider" />
          <div className="tss-col expense">
            <span className="tss-label">
              <ArrowDownRight size={13} className="tss-label-icon expense" aria-hidden />
              {tr('expense_label', 'Expense')}
            </span>
            <span className="tss-val expense">-{fmt(totals.expense)}</span>
          </div>
          <div className="tss-divider" />
          <div className="tss-col net">
            <span className="tss-label net-label">
              <Wallet size={13} className="tss-label-icon net" aria-hidden />
              {tr('total_balance', 'Total Balance')}
            </span>
            <span className={`tss-val net ${totals.net >= 0 ? 'positive' : 'negative'}`}>
              {totals.net >= 0 ? '+' : ''}{fmt(totals.net)}
            </span>
          </div>
        </div>
      )}

      {/* ===================== Bulk Toolbar ===================== */}
      <AnimatePresence>
        {selectedIds.size > 0 && (
          <motion.div
            className="tx-bulk-toolbar glass"
            initial={{ opacity: 0, y: -14 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -14 }}
            role="region"
            aria-label={tr('bulk_actions', 'Bulk actions')}
          >
            <div className="tbt-left">
              <span className="tbt-count">
                <CheckCircle2 size={16} className="text-success" aria-hidden />
                {visibleSelectedCount < selectedIds.size
                  ? `${selectedIds.size} ${tr('selected', 'selected')} (${visibleSelectedCount} ${tr('visible', 'visible')})`
                  : `${selectedIds.size} ${tr('selected', 'selected')}`}
              </span>
            </div>
            <div className="tbt-actions">
              <button type="button" className="tbt-btn" onClick={() => setShowBulkEditModal(true)}>
                <Layers size={14} aria-hidden /> {tr('bulk_edit', 'Bulk Edit')}
              </button>
              <button type="button" className="tbt-btn danger" onClick={() => setShowBulkDeleteModal(true)}>
                <Trash2 size={14} aria-hidden /> {tr('delete_selected', 'Delete Selected')}
              </button>
              <button
                type="button"
                className="tbt-btn-close"
                onClick={clearSelection}
                aria-label={tr('deselect_all', 'Deselect all')}
                title={tr('deselect_all', 'Deselect all')}
              >
                <X size={15} />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="inbox-split-pane">
        {/* ===================== LEFT: List Pane ===================== */}
        <div className="inbox-list-pane glass">
          {/* ── Filters block ── */}
          <div className="il-filters">
            {/* ── Search input ── */}
            <div className="il-search">
              <Search className="il-search-icon" size={16} aria-hidden />
              <input
                ref={searchInputRef}
                aria-label={tr('search_transactions', 'Search transactions')}
                placeholder={tr('search_transactions_placeholder', 'Search category, note, merchant, amount…')}
                value={searchInput}
                onChange={handleSearchChange}
              />
              {searchInput && (
                <button
                  type="button"
                  className="icon-btn il-search-clear"
                  onClick={handleClearSearch}
                  aria-label={tr('clear_search', 'Clear search')}
                >
                  <X size={14} />
                </button>
              )}

            </div>

            {/* ── Type / category / tag / sort ── */}
            <div className="il-controls">
              <select
                aria-label={tr('filter_by_type', 'Filter by type')}
                value={filterType}
                onChange={(e) => setFilterType(e.target.value)}
              >
                <option value="all">{tr('all_types', 'All Types')}</option>
                <option value="income">{tr('income_label', 'Income')}</option>
                <option value="expense">{tr('expense_label', 'Expense')}</option>
              </select>

              <select
                aria-label={tr('filter_by_category', 'Filter by category')}
                value={filterCategory}
                onChange={(e) => setFilterCategory(e.target.value)}
              >
                <option value="all">{tr('category', 'Category')}</option>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>

              {allTags.length > 0 && (
                <select
                  aria-label={tr('filter_by_tag', 'Filter by tag')}
                  value={filterTag}
                  onChange={(e) => setFilterTag(e.target.value)}
                >
                  <option value="all">{tr('all_tags', 'All Tags')}</option>
                  {allTags.map((tg) => <option key={tg} value={tg}>#{tg}</option>)}
                </select>
              )}

              <select
                aria-label={tr('sort_transactions', 'Sort transactions')}
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
              >
                <option value="date-desc">{tr('newest', 'Newest')}</option>
                <option value="date-asc">{tr('oldest', 'Oldest')}</option>
                <option value="amount-desc">{tr('highest_amount', 'Highest')}</option>
                <option value="amount-asc">{tr('lowest_amount', 'Lowest')}</option>
                <option value="category-asc">{tr('by_category', 'Category')}</option>
              </select>

              <div className="il-controls-actions">
                <button
                  type="button"
                  className={`icon-btn ${showAdvancedFilters ? 'active' : ''}`}
                  onClick={() => setShowAdvancedFilters((v) => !v)}
                  aria-label={tr('advanced_filters', 'Advanced filters')}
                  aria-expanded={showAdvancedFilters}
                  title={tr('advanced_filters', 'Advanced filters')}
                >
                  <Filter size={15} />
                  <span className="il-filter-btn-label">{tr('filters', 'Filters')}</span>
                </button>

                {hasActiveFilters && (
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={clearAllFilters}
                    aria-label={tr('clear_filters', 'Clear filters')}
                    title={tr('clear_filters', 'Clear filters')}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </div>

            {/* ── Advanced filters drawer ── */}
            <AnimatePresence>
              {showAdvancedFilters && (
                <motion.div
                  className="il-advanced-filters"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  style={{ overflow: 'hidden' }}
                >
                  <div className="ilaf-row">
                    <label>
                      <Calendar size={12} aria-hidden /> {tr('from', 'From')}
                      <input
                        type="date"
                        value={dateFrom}
                        onChange={(e) => setDateFrom(e.target.value)}
                      />
                    </label>
                    <label>
                      <Calendar size={12} aria-hidden /> {tr('to', 'To')}
                      <input
                        type="date"
                        value={dateTo}
                        onChange={(e) => setDateTo(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="ilaf-row">
                    <label>
                      <DollarSign size={12} aria-hidden /> {tr('min_amount', 'Min amount')}
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={amountMin}
                        onChange={(e) => {
                          const v = e.target.value;
                          setAmountMin(v === '' ? '' : String(Math.max(0, Number(v))));
                        }}
                        placeholder="0"
                      />
                    </label>
                    <label>
                      <DollarSign size={12} aria-hidden /> {tr('max_amount', 'Max amount')}
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        value={amountMax}
                        onChange={(e) => {
                          const v = e.target.value;
                          setAmountMax(v === '' ? '' : String(Math.max(0, Number(v))));
                        }}
                        placeholder="—"
                      />
                    </label>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* ── Compact select / bulk-mode bar ── */}
          {filtered.length > 0 && (
            <div className="il-select-all-bar">
              {showCheckboxes ? (
                <button
                  type="button"
                  className="il-select-all-btn"
                  onClick={toggleSelectAll}
                  aria-pressed={allFilteredSelected}
                >
                  {allFilteredSelected ? (
                    <CheckSquare size={16} className="text-brand" aria-hidden />
                  ) : (
                    <Square size={16} aria-hidden />
                  )}
                  <span>{tr('select_all', 'Select All')} ({filtered.length})</span>
                </button>
              ) : (
                <span className="il-count-caption">
                  {filtered.length} {filtered.length === 1 ? tr('transaction', 'transaction') : tr('transactions', 'transactions')}
                </span>
              )}
              <button
                type="button"
                className={`il-bulk-toggle-btn ${showCheckboxes ? 'is-active' : ''}`}
                onClick={() => {
                  if (showCheckboxes) {
                    setBulkMode(false);
                    clearSelection();
                  } else {
                    setBulkMode(true);
                  }
                }}
              >
                {showCheckboxes ? tr('done', 'Done') : tr('select', 'Select')}
              </button>
            </div>
          )}

          {/* ── Screen reader announcement ── */}
          <div className="sr-only" aria-live="polite">
            {tr('showing', 'Showing')} {filtered.length} {tr('of', 'of')} {transactions.length}
          </div>

          {/* ── List items ── */}
          <div className={`il-scrollable ${filtered.length > 25 ? 'is-virtualized' : ''}`}>
            {transactions.length === 0 ? (
              <div className="il-empty">
                <Wallet size={36} opacity={0.3} aria-hidden />
                <p>{tr('no_transactions', 'No transactions yet')}</p>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 10 }}>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={handleOpenAdd}
                  >
                    <Plus size={14} aria-hidden /> {tr('add_first_transaction', 'Add First Transaction')}
                  </button>
                  <button
                    type="button"
                    className="btn-secondary tx-import-btn"
                    onClick={handleOpenImportPicker}
                    disabled={isAnalyzingStatement}
                  >
                    {isAnalyzingStatement ? <Loader2 size={14} className="spin" /> : <Upload size={14} aria-hidden />}
                    <span>{isAnalyzingStatement ? tr('analyzing', 'Analyzing…') : tr('import_statement_btn', 'Import CSV / Excel / PDF')}</span>
                  </button>
                </div>
              </div>
            ) : filtered.length === 0 ? (
              <div className="il-empty">
                <Filter size={36} opacity={0.3} aria-hidden />
                <p>{tr('no_tx_found', 'No matching transactions')}</p>
                <button type="button" className="btn-secondary" onClick={clearAllFilters}>
                  {tr('clear_filters', 'Reset Filters')}
                </button>
              </div>
            ) : filtered.length > 25 ? (
              <FixedSizeList
                height={isMobile ? Math.min(filtered.length * 76, 436) : Math.min(filtered.length * 76, 680)}
                itemCount={filtered.length}
                itemSize={76}
                width="100%"
              >
                {VirtualizedTxRow}
              </FixedSizeList>
            ) : (
              <AnimatePresence>
                {filtered.map((tx, idx) => {
                  const transactionId = getTransactionId(tx);
                  const isSelected = selectedIds.has(transactionId);
                  const isActive = String(selectedTxId) === transactionId;
                  const rowKey = transactionId || tx?._id || tx?.id || `tx-row-${idx}`;
                  const getGroupDateLabel = (rawDate) => {
                    if (!rawDate) return '';
                    const k = toLocalDateKey(rawDate);
                    const dt = k ? (() => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); })() : new Date(rawDate);
                    if (Number.isNaN(dt.getTime())) return '';
                    return dt.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' });
                  };
                  const dateStr = getGroupDateLabel(tx.date);
                  const prevDateStr = idx > 0 ? getGroupDateLabel(filtered[idx - 1]?.date) : '';
                  const showDateHeader = dateStr && dateStr !== prevDateStr;
                  return (
                    <React.Fragment key={rowKey}>
                    {showDateHeader && (
                      <div className="il-date-header" aria-hidden="true">
                        {dateStr}
                      </div>
                    )}
                    <motion.div
                      variants={ITEM_VARIANTS}
                      initial="hidden"
                      animate="show"
                      exit={{ opacity: 0, height: 0 }}
                      layout
                      className={`il-item ${isActive ? 'active' : ''} ${isSelected ? 'selected' : ''}`}
                      onClick={() => setSelectedTxId(transactionId)}
                      role="button"
                      tabIndex={0}
                      aria-label={`${tx.category}, ${tx.type}, ${fmt(getTxAmount(tx))}`}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setSelectedTxId(transactionId);
                        }
                      }}
                    >
                      {/* ── Selection checkbox (shown during bulk-selection mode) ── */}
                      {showCheckboxes && (
                        <button
                          type="button"
                          className="il-checkbox-btn"
                          onClick={(e) => toggleSelectOne(transactionId, e)}
                          aria-label={isSelected
                            ? tr('deselect_transaction', 'Deselect transaction')
                            : tr('select_transaction', 'Select transaction')}
                          aria-pressed={isSelected}
                        >
                          {isSelected ? (
                            <CheckSquare size={16} className="text-brand" aria-hidden />
                          ) : (
                            <Square size={16} aria-hidden />
                          )}
                        </button>
                      )}

                      {/* ── Category-specific icon ── */}
                      {(() => {
                        const { Icon, cls } = getCategoryVisual(tx.category, tx.type);
                        return (
                          <div className={`ili-icon ${tx.type} ${cls}`} aria-hidden>
                            {(() => {
                              const matched = resolveBrandLogo(tx.merchant || tx.receiver_name || tx.bank_name || tx.note);
                              if (matched) {
                                return <BrandLogo brandId={matched.id} name={matched.name} size={30} />;
                              }
                              return <Icon size={16} strokeWidth={2} />;
                            })()}
                          </div>
                        );
                      })()}

                      {/* ── Category, date, snippet ── */}
                      <div className="ili-info">
                        <p className="ili-cat">
                          {highlight(tx.category || '', deferredSearchTerm)}
                          {tx.budget_category && tx.budget_category !== 'auto' && (
                            <span
                              style={{
                                marginLeft: 6,
                                fontSize: '0.70rem',
                                padding: '1px 6px',
                                borderRadius: 4,
                                background: tx.budget_category === 'none' ? 'rgba(239, 68, 68, 0.12)' : 'rgba(var(--brand-primary-rgb), 0.12)',
                                color: tx.budget_category === 'none' ? 'var(--danger-color, #ef4444)' : 'var(--brand-primary)',
                                fontWeight: 600,
                              }}
                            >
                              {tx.budget_category === 'none' ? 'No Budget' : `Budget: ${tx.budget_category}`}
                            </span>
                          )}
                        </p>
                        <p className="ili-date">
                          {(() => {
                            const k = toLocalDateKey(tx.date);
                            if (k) {
                              const [y, m, d] = k.split('-').map(Number);
                              return new Date(y, m - 1, d).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
                            }
                            return new Date(tx.date).toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
                          })()}
                          {tx.bank_name && <span className="ili-note-snip" style={{ color: 'var(--finance-retained)', fontWeight: 600 }}> · {highlight(tx.bank_name, deferredSearchTerm)}</span>}
                          {(() => {
                            const noteSnippet = cleanNoteText(tx.note, 36);
                            if (tx.merchant) {
                              return <span className="ili-note-snip"> · {highlight(tx.merchant, deferredSearchTerm)}</span>;
                            }
                            if (noteSnippet && noteSnippet.toLowerCase() !== (tx.category || '').toLowerCase()) {
                              return <span className="ili-note-snip"> · {highlight(noteSnippet, deferredSearchTerm)}</span>;
                            }
                            return null;
                          })()}
                          {tx.type === 'income' && tx.sender_name && !['you', 'self'].includes(tx.sender_name.trim().toLowerCase()) && (
                            <span className="ili-note-snip"> · From: {highlight(tx.sender_name, deferredSearchTerm)}</span>
                          )}
                          {tx.type === 'expense' && !tx.merchant && tx.receiver_name && !['you', 'self'].includes(tx.receiver_name.trim().toLowerCase()) && (
                            <span className="ili-note-snip"> · To: {highlight(tx.receiver_name, deferredSearchTerm)}</span>
                          )}
                        </p>
                      </div>

                      {/* ── Amount ── */}
                      <div className="ili-amount">
                        <span className={tx.type}>
                          {tx.type === 'income' ? '+' : '-'}{fmt(getTxAmount(tx))}
                        </span>
                      </div>
                    </motion.div>
                    </React.Fragment>
                  );
                })}
              </AnimatePresence>
            )}
          </div>
        </div>

        {/* ===================== RIGHT: Details Pane ===================== */}
        <div
          className={`inbox-detail-pane ${selectedTx ? 'has-ticket' : 'glass'}`}
          ref={detailPaneRef}
          onClick={(e) => {
            if (e.target === detailPaneRef.current) setSelectedTxId(null);
          }}
        >
          {(() => {
            const renderTicketCard = (tx, isMobileModal = false) => {
              if (!tx) return null;
              const isIncome = tx.type === 'income';
              const entryKind = String(tx.entry_kind || '').toLowerCase();
              const isTransfer = entryKind === 'transfer' || (!entryKind && String(tx.category || '').toLowerCase().includes('transfer'));
              const isRefund = entryKind === 'refund' || (!entryKind && String(tx.category || '').toLowerCase().includes('refund'));
              const isReversal = entryKind === 'reversal';
              const heroTone = isTransfer
                ? 'tone-lavender'
                : isRefund
                  ? 'tone-teal'
                  : isReversal
                    ? 'tone-amber'
                    : 'tone-lime';
              const flowLabel = isTransfer
                ? 'Internal / Transfer'
                : isRefund
                  ? 'Refund / Credit'
                  : isReversal
                    ? 'Reversal / Entry'
                    : isIncome
                      ? 'Incoming / Income'
                      : 'Outgoing / Expense';
              const k = toLocalDateKey(tx.date);
              const txDateObj = k
                ? (() => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); })()
                : new Date(tx.date);
              const validDate = !Number.isNaN(txDateObj.getTime());
              const dayNum = validDate ? String(txDateObj.getDate()).padStart(2, '0') : '--';
              const monthName = validDate ? txDateObj.toLocaleDateString(locale, { month: 'long' }) : '';
              const yearWeekday = validDate
                ? `${txDateObj.getFullYear()} / ${txDateObj.toLocaleDateString(locale, { weekday: 'long' })}`
                : '';
              const payMethod = formatPaymentMethod(tx.payment_method);
              const refId = tx.transaction_number || (tx._id ? `REF-${String(tx._id).slice(-10).toUpperCase()}` : (tx.id ? `REF-${String(tx.id).slice(-10).toUpperCase()}` : 'RECORD'));
              const recordIdx = String(Math.max(1, filtered.findIndex((item) => getTransactionId(item) === getTransactionId(tx)) + 1)).padStart(2, '0');
              const noteToShow = cleanNoteText(tx.note);

              return (
                <motion.div
                  key={isMobileModal ? `mobile-${getTransactionId(tx)}` : getTransactionId(tx)}
                  ref={ticketCardRef}
                  className={`tx-ticket-card sig-receipt ${isMobileModal ? 'tx-ticket-card-mobile' : ''}`}
                  initial={isMobileModal ? { opacity: 0, y: 40, scale: 0.97 } : { opacity: 0, y: 12, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={isMobileModal ? { opacity: 0, y: 40, scale: 0.97 } : { opacity: 0, y: -12, scale: 0.98 }}
                  transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (showReceiptMenu) setShowReceiptMenu(false);
                    if (showReceiptExportMenu) setShowReceiptExportMenu(false);
                  }}
                >
                  {/* ── Sculptural Signature Hero ── */}
                  <div className={`sig-hero ${heroTone}`}>
                    <div className="sig-hero-rings" aria-hidden="true" />
                    <div className="sig-topbar">
                      <div className="sig-brand">
                        <CoinwiseMark size={20} color="#101010" className="tx-ticket-logo-img" />
                        <span>MYCOINWISE.</span>
                      </div>
                      <div className="sig-top-right">
                        <span className="sig-record-label">RECORD / {recordIdx}</span>
                        <button
                          type="button"
                          className="tx-ticket-close-btn"
                          onClick={() => { setShowReceiptMenu(false); setSelectedTxId(null); }}
                          aria-label={tr('close', 'Close')}
                          title={tr('close', 'Close')}
                        >
                          <X size={15} />
                        </button>
                      </div>
                    </div>

                    <div className="sig-hero-body">
                      <span className="sig-flow-label">{flowLabel}</span>
                      <h3 className={`tx-ticket-amount sig-amount ${tx.type}`}>
                        {isIncome ? '+' : '-'}{fmt(getTxAmount(tx))}
                      </h3>
                      <div className="sig-hero-bottom">
                        <div style={{ minWidth: 0 }}>
                          <p className="sig-payee">
                            {tx.merchant || tx.receiver_name || tx.sender_name || tx.category || tr('uncategorized', 'Uncategorized')}
                          </p>
                          <p className="sig-cat-method">
                            {tx.category || tr('uncategorized', 'Uncategorized')} / {payMethod}
                          </p>
                        </div>
                        <span className="sig-dir-arrow" aria-hidden="true">
                          {isIncome ? <ArrowUpRight size={40} strokeWidth={2.2} /> : <ArrowDownLeft size={40} strokeWidth={2.2} />}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* ── Transaction Anatomy Editorial Grid ── */}
                  <div className="sig-anatomy">
                    <span className="sig-eyebrow">{tr('transaction_anatomy', 'Transaction Anatomy')}</span>

                    <div className="sig-date-pay-row">
                      <div className="sig-date-block">
                        <span className="sig-day">{dayNum}</span>
                        <span className="sig-month-year">
                          <span className="sig-month">{monthName}</span>
                          <span className="sig-year">{yearWeekday}</span>
                        </span>
                      </div>
                      <span className="sig-v-divider" aria-hidden="true" />
                      <div className="sig-pay-block">
                        <span className="sig-eyebrow">{tr('payment_via', 'Payment via')}</span>
                        <span className="sig-pay-val">{payMethod}</span>
                      </div>
                    </div>

                    {(tx.bank_name || tx.sender_name || tx.receiver_name) && (
                      <div className="sig-detail-row">
                        <span className="sig-eyebrow">
                          {isIncome ? tr('source_or_sender', 'Source / From') : tr('source_account', 'Source Account')}
                        </span>
                        <span className="sig-detail-val">
                          {tx.bank_name || tx.sender_name || tx.receiver_name}
                        </span>
                      </div>
                    )}

                    {!isTransfer && tx.type === 'expense' && (
                      <div className="sig-detail-row inline">
                        <span className="sig-eyebrow">{tr('budget_link', 'Budget Link')}</span>
                        <span className="sig-detail-val accent-text">
                          {tx.budget_category === 'none'
                            ? tr('unlinked', 'None (Unlinked)')
                            : (tx.budget_category && tx.budget_category !== 'auto'
                              ? tx.budget_category
                              : `${tx.category || 'General'} / Auto`)}
                        </span>
                      </div>
                    )}

                    {noteToShow && (
                      <div className="sig-detail-row">
                        <span className="sig-eyebrow">{tr('note', 'Note')}</span>
                        <span className="sig-detail-val">{noteToShow}</span>
                      </div>
                    )}

                    <ReceiptAttachment
                      key={tx._id || tx.id || tx.receipt_url}
                      receiptUrl={tx.receipt_url}
                      tr={tr}
                    />

                    {Array.isArray(tx.tags) && tx.tags.length > 0 && (
                      <div className="sig-detail-row">
                        <span className="sig-eyebrow">{tr('tags', 'Tags')}</span>
                        <div className="ttr-tags">
                          {tx.tags.map((tg) => (
                            <span key={tg} className="ttr-tag-chip">#{tg}</span>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="sig-detail-row" style={{ borderBottom: 0, paddingBottom: 0 }}>
                      <span className="sig-eyebrow">{tr('transaction_reference', 'Transaction Reference')}</span>
                      <div className="sig-ref-row allow-copy" data-allow-copy="true">
                        <code className="sig-ref-code allow-copy" data-allow-copy="true">{refId}</code>
                        <button
                          type="button"
                          className="sig-copy-btn"
                          onClick={async () => {
                            try {
                              if (navigator?.clipboard?.writeText) {
                                await navigator.clipboard.writeText(refId);
                              } else {
                                const el = document.createElement('textarea');
                                el.value = refId;
                                el.setAttribute('readonly', '');
                                el.style.position = 'fixed';
                                el.style.opacity = '0';
                                document.body.appendChild(el);
                                el.select();
                                document.execCommand('copy');
                                el.remove();
                              }
                              showToast('success', tr('copied', 'Copied'));
                            } catch {
                              showToast('error', tr('copy_failed', 'Failed to copy'));
                            }
                          }}
                          title={tr('copy', 'Copy reference')}
                          aria-label={tr('copy_transaction_number', 'Copy transaction number')}
                        >
                          <Copy size={14} aria-hidden />
                        </button>
                      </div>
                    </div>

                    <div className="sig-record-footer">
                      <span>{tr('personal_financial_record', 'Personal Financial Record')}</span>
                      <span className="sig-record-dot" aria-hidden="true" />
                    </div>
                  </div>

                  {/* ── Integrated Signature Action Dock ── */}
                  <div className="sig-action-dock tx-ticket-actions">
                    <button
                      type="button"
                      className="sig-dock-btn primary tx-ticket-pdf-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowReceiptMenu(false);
                        setShowReceiptExportMenu((v) => !v);
                      }}
                      disabled={Boolean(activeReceiptAction)}
                      aria-expanded={showReceiptExportMenu}
                      aria-haspopup="menu"
                      title={tr('export_receipt', 'Export receipt')}
                    >
                      {activeReceiptAction === 'png' || activeReceiptAction === 'pdf' || activeReceiptAction === 'copy'
                        ? <Loader2 size={15} className="spin" aria-hidden />
                        : <Download size={15} aria-hidden />}
                      <span>{tr('export_receipt', 'Export receipt')}</span>
                      <ChevronDown size={14} className={showReceiptExportMenu ? 'sig-chev open' : 'sig-chev'} aria-hidden />
                    </button>

                    <button
                      type="button"
                      className="sig-dock-btn secondary tx-ticket-btn share"
                      onClick={() => handleShareTicketPic(tx)}
                      disabled={Boolean(activeReceiptAction)}
                      title={tr('share_ticket_pic', 'Share receipt')}
                    >
                      {activeReceiptAction === 'share' ? <Loader2 size={15} className="spin" aria-hidden /> : <Share2 size={15} aria-hidden />}
                      <span>{activeReceiptAction === 'share' ? tr('analyzing', 'Sharing…') : tr('share', 'Share')}</span>
                    </button>

                    <button
                      type="button"
                      className="sig-dock-btn more"
                      aria-label={tr('more_actions', 'More transaction actions')}
                      aria-expanded={showReceiptMenu}
                      aria-haspopup="menu"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShowReceiptExportMenu(false);
                        setShowReceiptMenu((v) => !v);
                      }}
                    >
                      <MoreHorizontal size={18} aria-hidden />
                    </button>

                    <AnimatePresence>
                      {showReceiptExportMenu && (
                        <motion.div
                          className="sig-export-menu"
                          role="menu"
                          aria-label={tr('export_receipt', 'Export receipt')}
                          initial={{ opacity: 0, y: 8, scale: 0.97 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 8, scale: 0.97 }}
                          transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="sig-export-menu-header">
                            {tr('export_receipt_upper', 'EXPORT RECEIPT')}
                          </div>

                          <button
                            type="button"
                            role="menuitem"
                            className="sig-export-menu-item"
                            onClick={() => handleDownloadReceiptPNG(tx)}
                            disabled={Boolean(activeReceiptAction)}
                          >
                            <span className="sig-export-icon" aria-hidden><ImageIcon size={17} /></span>
                            <span className="sig-export-copy">
                              <span className="sig-export-title">{tr('download_png', 'Download PNG')}</span>
                              <span className="sig-export-sub">{tr('download_png_sub', 'High-resolution signature receipt')}</span>
                            </span>
                            <ChevronRight size={16} className="sig-export-arrow" aria-hidden />
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className="sig-export-menu-item"
                            onClick={() => handleDownloadReceiptPDF(tx)}
                            disabled={Boolean(activeReceiptAction)}
                          >
                            <span className="sig-export-icon" aria-hidden><FileText size={17} /></span>
                            <span className="sig-export-copy">
                              <span className="sig-export-title">{tr('export_receipt_pdf', 'Export PDF')}</span>
                              <span className="sig-export-sub">{tr('export_pdf_sub', 'Original receipt design in PDF format')}</span>
                            </span>
                            <ChevronRight size={16} className="sig-export-arrow" aria-hidden />
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className="sig-export-menu-item"
                            onClick={() => handleCopyReceiptImage(tx)}
                            disabled={Boolean(activeReceiptAction)}
                          >
                            <span className="sig-export-icon" aria-hidden><Copy size={17} /></span>
                            <span className="sig-export-copy">
                              <span className="sig-export-title">{tr('copy_receipt_image', 'Copy receipt image')}</span>
                              <span className="sig-export-sub">{tr('copy_receipt_image_sub', 'Copy directly to clipboard')}</span>
                            </span>
                            <ChevronRight size={16} className="sig-export-arrow" aria-hidden />
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className="sig-export-menu-item"
                            onClick={handlePrintReceipt}
                            disabled={Boolean(activeReceiptAction)}
                          >
                            <span className="sig-export-icon" aria-hidden><Printer size={17} /></span>
                            <span className="sig-export-copy">
                              <span className="sig-export-title">{tr('print_receipt', 'Print receipt')}</span>
                              <span className="sig-export-sub">{tr('print_receipt_sub', 'Print the complete receipt')}</span>
                            </span>
                            <ChevronRight size={16} className="sig-export-arrow" aria-hidden />
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <AnimatePresence>
                      {showReceiptMenu && (
                        <motion.div
                          className="sig-overflow-menu"
                          role="menu"
                          initial={{ opacity: 0, y: 6, scale: 0.96 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 6, scale: 0.96 }}
                          transition={{ duration: 0.14 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            role="menuitem"
                            className="sig-overflow-item tx-ticket-btn edit"
                            onClick={() => {
                              setShowReceiptMenu(false);
                              setFormInstanceId((prev) => prev + 1);
                              setEditingTx(tx);
                              if (isMobileModal) setSelectedTxId(null);
                            }}
                          >
                            <Edit3 size={15} aria-hidden />
                            <span>{tr('edit', 'Edit')}</span>
                          </button>

                          <button
                            type="button"
                            role="menuitem"
                            className="sig-overflow-item tx-ticket-btn duplicate"
                            onClick={() => {
                              setShowReceiptMenu(false);
                              prepareDuplicate(tx);
                              if (isMobileModal) setSelectedTxId(null);
                            }}
                          >
                            <Copy size={15} aria-hidden />
                            <span>{tr('duplicate', 'Duplicate')}</span>
                          </button>

                          {(!tx.entry_kind || tx.entry_kind === 'standard') && (
                            <>
                              <button
                                type="button"
                                role="menuitem"
                                className="sig-overflow-item tx-ticket-btn refund"
                                onClick={() => {
                                  setShowReceiptMenu(false);
                                  setRefundAmountInput(String(tx.amount || ''));
                                  setRefundingTx(tx);
                                }}
                              >
                                <Undo2 size={15} aria-hidden />
                                <span>{tr('refund', 'Refund')}</span>
                              </button>

                              <button
                                type="button"
                                role="menuitem"
                                className="sig-overflow-item tx-ticket-btn reverse"
                                onClick={() => {
                                  setShowReceiptMenu(false);
                                  setReversingTx(tx);
                                }}
                              >
                                <Repeat size={15} aria-hidden />
                                <span>{tr('reverse', 'Reverse')}</span>
                              </button>
                            </>
                          )}

                          <button
                            type="button"
                            role="menuitem"
                            className="sig-overflow-item danger tx-ticket-btn delete"
                            onClick={() => {
                              setShowReceiptMenu(false);
                              setDeletingTx(tx);
                            }}
                          >
                            <Trash2 size={15} aria-hidden />
                            <span>{tx.entry_kind === 'transfer' ? tr('delete_transfer', 'Delete transfer') : tr('delete', 'Delete')}</span>
                          </button>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </motion.div>
              );
            };

            return (
              <>
                {!isMobile && (
                  <AnimatePresence>
                    {selectedTx ? (
                      renderTicketCard(selectedTx, false)
                    ) : (
                      /* ── Empty state when no transaction is selected ── */
                      <motion.div
                        key="empty"
                        className="idp-empty"
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                      >
                        <div style={{ width: 80, height: 80, borderRadius: '50%', background: 'rgba(59, 130, 246, 0.08)', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 16px' }}>
                          <Wallet size={40} className="idp-empty-icon" style={{ color: 'var(--brand-primary)', margin: 0 }} aria-hidden />
                        </div>
                        <h3 style={{ fontSize: '1.25rem', fontWeight: 800, margin: '0 0 6px', color: 'var(--text-primary)' }}>
                          {tr('select_a_transaction', 'Select a Transaction')}
                        </h3>
                        <p style={{ fontSize: '0.88rem', color: '#64748B', maxWidth: 320, lineHeight: 1.5, margin: '0 auto 12px' }}>
                          {tr('click_transaction_to_inspect', 'Click on any transaction to view, edit, duplicate, or inspect its details.')}
                        </p>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 12px', borderRadius: 9999, background: 'var(--glass-2)', border: '1px solid var(--border-subtle)', fontSize: '0.75rem', color: '#64748B', marginBottom: 20 }}>
                          <Keyboard size={13} aria-hidden /> {tr('shortcuts_hint', 'Press / to search, N for new')}
                        </div>

                        <div className="idp-quick-stats">
                          <div className="iqs-box iqs-earned glass">
                            <label>{tr('earned', 'EARNED')}</label>
                            <span className="success">{fmt(totals.income)}</span>
                          </div>
                          <div className="iqs-box iqs-spent glass">
                            <label>{tr('spent_upper', 'SPENT')}</label>
                            <span className="danger">{fmt(totals.expense)}</span>
                          </div>
                          <div className="iqs-box iqs-net glass">
                            <label>{tr('net_upper', 'NET')}</label>
                            <span className="primary">{fmt(totals.net)}</span>
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                )}

                {/* ── Mobile Portal Receipt Modal: Mounts to document.body with full-screen coverage & dialog semantics ── */}
                {isMobile && selectedTx && typeof document !== 'undefined' && createPortal(
                  <div
                    ref={mobileReceiptModalRef}
                    className="tx-mobile-receipt-overlay"
                    role="dialog"
                    aria-modal="true"
                    aria-label={tr('transaction_details', 'Transaction Details')}
                    tabIndex={-1}
                    onClick={(e) => {
                      if (e.target === e.currentTarget) setSelectedTxId(null);
                    }}
                  >
                    {renderTicketCard(selectedTx, true)}
                  </div>,
                  document.body
                )}
              </>
            );
          })()}
        </div>
      </div>

      {/* ===================== Single Transaction Form ===================== */}
      {(isAdding || duplicateTxData || editingTx) && (
        <TransactionForm
          key={
            isAdding ? `add-${formInstanceId}`
              : duplicateTxData ? `duplicate-${formInstanceId}`
                : editingTx ? `edit-${getTransactionId(editingTx)}-${formInstanceId}`
                  : `tx-${formInstanceId}`
          }
          isOpen={Boolean(isAdding || duplicateTxData || editingTx)}
          initialData={duplicateTxData || editingTx || undefined}
          onClose={() => {
            setIsAdding(false);
            setDuplicateTxData(null);
            setEditingTx(null);
          }}
          onSubmit={
            isAdding ? handleAdd
              : duplicateTxData ? handleDuplicate
                : handleEdit
          }
        />
      )}

      {/* ===================== Reverse Modal ===================== */}
      <Modal
        isOpen={reversingTx !== null}
        onClose={() => (isReversing ? null : setReversingTx(null))}
        title={tr('reverse_transaction_title', 'Reverse Transaction?')}
        confirmText={tr('reverse', 'Reverse')}
        onConfirm={confirmReverse}
        isLoading={isReversing}
      >
        {reversingTx && (
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 20 }}>
            {tr('reverse_transaction_body', 'This creates a linked offsetting reversal entry for')}{' '}
            <strong>{fmt(getTxAmount(reversingTx))}</strong> ({reversingTx.category || 'Transaction'}).
          </p>
        )}
      </Modal>

      {/* ===================== Refund Modal ===================== */}
      <Modal
        isOpen={refundingTx !== null}
        onClose={() => (isRefunding ? null : setRefundingTx(null))}
        title={tr('refund_transaction_title', 'Issue Refund')}
        confirmText={tr('record_refund', 'Record Refund')}
        onConfirm={confirmRefund}
        isLoading={isRefunding}
      >
        {refundingTx && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginBottom: 16 }}>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', margin: 0 }}>
              {tr('refund_transaction_body', 'Record a full or partial linked refund for')}{' '}
              <strong>{refundingTx.category || 'Transaction'}</strong> ({fmt(getTxAmount(refundingTx))}).
            </p>
            <label htmlFor="refund-amount-input" style={{ fontSize: '0.82rem', fontWeight: 600 }}>
              {tr('refund_amount', 'Refund amount')}
            </label>
            <input
              id="refund-amount-input"
              type="number"
              min="0.01"
              step="0.01"
              value={refundAmountInput}
              onChange={(e) => setRefundAmountInput(e.target.value)}
              placeholder={String(refundingTx.amount || '')}
              style={{ width: '100%', padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border-subtle)' }}
            />
          </div>
        )}
      </Modal>

      {/* ===================== Delete Modal ===================== */}
      <Modal
        isOpen={deletingTx !== null}
        onClose={() => (isDeleting ? null : setDeletingTx(null))}
        title={tr('delete_transaction_title', 'Delete Transaction?')}
        confirmText={tr('delete', 'Delete')}
        onConfirm={confirmDelete}
        isLoading={isDeleting}
        danger
      >
        {deletingTx && (
          <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 20 }}>
            {tr('delete_transaction_body', 'Delete this')}{' '}
            <strong>{deletingTx.type}</strong> {tr('of', 'of')}{' '}
            <strong>{fmt(getTxAmount(deletingTx))}</strong> {tr('for', 'for')}{' '}
            <strong>{deletingTx.category}</strong>?
          </p>
        )}
      </Modal>

      {/* ===================== Bulk Delete Modal ===================== */}
      <Modal
        isOpen={showBulkDeleteModal}
        onClose={() => (isBulkOperating ? null : setShowBulkDeleteModal(false))}
        title={tr('delete_bulk_title', `Delete ${selectedIds.size} transactions?`)}
        confirmText={tr('delete', 'Delete')}
        onConfirm={handleBulkDelete}
        isLoading={isBulkOperating}
        danger
      >
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginBottom: 20 }}>
          {tr('delete_bulk_body', `This will permanently remove the ${selectedIds.size} selected transactions. You can undo for ${Math.floor(UNDO_TIMEOUT_MS / 1000)} seconds after.`)}
        </p>
      </Modal>

      {/* ===================== Bulk Edit Modal ===================== */}
      <Modal
        isOpen={showBulkEditModal}
        onClose={() => (isBulkOperating ? null : setShowBulkEditModal(false))}
        title={tr('bulk_edit_title', `Edit ${selectedIds.size} transactions`)}
        confirmText={tr('apply', 'Apply Changes')}
        onConfirm={handleBulkEdit}
        isLoading={isBulkOperating}
      >
        <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: 16 }}>
          {tr('bulk_edit_hint', 'Leave fields blank to keep their current value.')}
        </p>

        <div className="form-group" style={{ marginBottom: 14 }}>
          <label htmlFor="bulk_category">{tr('category', 'Category')}</label>
          <select
            id="bulk_category"
            value={bulkEdit.category}
            onChange={(e) => setBulkEdit((p) => ({ ...p, category: e.target.value }))}
            style={{ width: '100%' }}
          >
            <option value="">{tr('no_change', '— No change —')}</option>
            {categories.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>

        <div className="form-group" style={{ marginBottom: 14 }}>
          <label htmlFor="bulk_type">{tr('type', 'Type')}</label>
          <select
            id="bulk_type"
            value={bulkEdit.type}
            onChange={(e) => setBulkEdit((p) => ({ ...p, type: e.target.value }))}
            style={{ width: '100%' }}
          >
            <option value="">{tr('no_change', '— No change —')}</option>
            <option value="income">{tr('income_label', 'Income')}</option>
            <option value="expense">{tr('expense_label', 'Expense')}</option>
          </select>
        </div>

        <div className="form-group" style={{ marginBottom: 14 }}>
          <label htmlFor="bulk_date">{tr('date', 'Date')}</label>
          <input
            id="bulk_date"
            type="date"
            value={bulkEdit.date}
            onChange={(e) => setBulkEdit((p) => ({ ...p, date: e.target.value }))}
          />
        </div>
      </Modal>

      {/* ===================== PDF Password Unlock Modal ===================== */}
      <Modal
        isOpen={Boolean(pdfPasswordPrompt)}
        onClose={() => {
          if (!isAnalyzingStatement) {
            setPdfPasswordPrompt(null);
            setPdfPasswordInput('');
            setPdfPasswordError('');
          }
        }}
        title={tr('unlock_pdf_title', 'Unlock Protected Statement PDF')}
        confirmText={isAnalyzingStatement ? tr('unlocking', 'Unlocking...') : tr('unlock_and_analyze', 'Unlock & Analyze')}
        onConfirm={handleUnlockPdf}
        isLoading={isAnalyzingStatement}
        confirmDisabled={!pdfPasswordInput.trim() || isAnalyzingStatement}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', background: 'var(--glass-2)', border: '1px solid var(--glass-border)', borderRadius: 10 }}>
            <Lock size={22} style={{ color: '#FC0100', flexShrink: 0 }} />
            <div>
              <p style={{ margin: 0, fontSize: '0.88rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                {pdfPasswordPrompt?.filename}
              </p>
              <p style={{ margin: '3px 0 0', fontSize: '0.78rem', color: 'var(--text-secondary)', lineHeight: 1.4 }}>
                {tr('pdf_password_hint', 'Bank statements are commonly locked with your PAN in UPPERCASE (e.g. ABCDE1234F) or Date of Birth (DDMMYYYY).')}
              </p>
            </div>
          </div>

          <form onSubmit={handleUnlockPdf} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <label style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-secondary)' }}>
              {tr('statement_password', 'Statement Password')}
            </label>
            <input
              type="password"
              className="text-input"
              value={pdfPasswordInput}
              onChange={(e) => {
                setPdfPasswordInput(e.target.value);
                if (pdfPasswordError) setPdfPasswordError('');
              }}
              placeholder={tr('enter_pdf_password', 'Enter password to unlock...')}
              autoFocus
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: 8,
                border: pdfPasswordError ? '1px solid #ef4444' : '1px solid var(--glass-border)',
                background: 'var(--glass-1)',
                color: 'var(--text-primary)',
                fontSize: '0.9rem',
              }}
            />
            {pdfPasswordError && (
              <p style={{ margin: 0, fontSize: '0.78rem', color: '#ef4444', display: 'flex', alignItems: 'center', gap: 5 }}>
                <AlertTriangle size={13} /> {pdfPasswordError}
              </p>
            )}
          </form>
        </div>
      </Modal>

      {/* ===================== Import Review Modal ===================== */}
      <Modal
        isOpen={showImportModal}
        onClose={() => {
          if (!isImporting) {
            setShowImportModal(false);
            setStatementRows([]);
            setImportSummary(null);
          }
        }}
        size="wide"
        title={tr('import_review_title', `Review ${statementRows.length} detected transactions`)}
        confirmText={tr('import_confirm', `Add ${selectedStatementCount} to Wallet`)}
        onConfirm={handleConfirmImport}
        isLoading={isImporting}
        confirmDisabled={selectedStatementCount === 0 || (walletUsage.current + selectedStatementCount) > walletUsage.limit}
      >
        <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginBottom: 12 }}>
          {tr('import_review_hint', 'We automatically identify credit/debit direction, transaction IDs, banks, and sender/receiver names. Duplicates are ignored by default.')}
        </p>

        {/* Capacity & Platform Banner */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: 10,
            justifyContent: 'space-between',
            alignItems: 'center',
            padding: '10px 14px',
            background: 'var(--glass-2)',
            border: '1px solid var(--glass-border)',
            borderRadius: 10,
            marginBottom: 12,
            fontSize: '0.82rem',
          }}
        >
          <div>
            <strong>{tr('source', 'Platform')}:</strong>{' '}
            <span style={{ color: 'var(--brand-primary)', fontWeight: 600 }}>
              {importSummary?.detectedBank || importSummary?.detectedFormat?.toUpperCase() || 'Bank Statement'}
            </span>
            {importSummary?.diagnostics?.ocrUsed && (
              <span style={{ marginLeft: 6, padding: '2px 6px', borderRadius: 6, background: 'rgba(16, 185, 129, 0.15)', color: 'var(--success)', fontSize: '0.72rem', fontWeight: 600 }}>
                OCR
              </span>
            )}
            {importSummary && (
              <span style={{ marginLeft: 8, color: 'var(--text-muted)' }}>
                ({importSummary.credits || 0} Credits: +{fmt(importSummary.totalCreditAmount || 0)} · {importSummary.debits || 0} Debits: -{fmt(importSummary.totalDebitAmount || 0)})
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {statementFileCtx?.file && (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: 'var(--text-secondary)' }}>
                <span>{tr('date_order', 'Date Format')}:</span>
                <select
                  aria-label={tr('date_order', 'Date Format')}
                  value={statementDateFormat}
                  disabled={isAnalyzingStatement}
                  onChange={(event) => handleReanalyzeDateFormat(event.target.value)}
                  style={{
                    padding: '3px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--glass-border)',
                    background: 'var(--glass-1)',
                    color: 'var(--text-primary)',
                    fontSize: '0.76rem',
                  }}
                >
                  <option value="">Auto</option>
                  <option value="DMY">DD/MM/YYYY</option>
                  <option value="MDY">MM/DD/YYYY</option>
                </select>
              </label>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span>{tr('wallet_capacity', 'Wallet Capacity')}:</span>
              <span
                style={{
                  fontWeight: 700,
                  color: (walletUsage.current + selectedStatementCount) > walletUsage.limit ? 'var(--danger)' : 'var(--text-primary)',
                }}
              >
                {walletUsage.current} / {walletUsage.limit} used ({Math.max(0, walletUsage.limit - walletUsage.current)} slots left)
              </span>
            </div>
          </div>
        </div>

        {/* Parser Warnings (skipped rows, truncation, quoting recovery) */}
        {Array.isArray(importSummary?.warnings) && importSummary.warnings.length > 0 && (
          <div
            style={{
              padding: '8px 12px',
              marginBottom: 10,
              borderRadius: 8,
              background: 'rgba(245, 158, 11, 0.12)',
              border: '1px solid rgba(245, 158, 11, 0.3)',
              color: 'var(--warning, #f59e0b)',
              fontSize: '0.78rem',
              display: 'flex',
              flexDirection: 'column',
              gap: 4,
            }}
          >
            {importSummary.warnings.map((w, idx) => (
              <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <AlertTriangle size={14} style={{ flexShrink: 0 }} />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}

        {/* Warning if selections exceed 1,000 user limit */}
        {(walletUsage.current + selectedStatementCount) > walletUsage.limit && (
          <div
            style={{
              padding: '8px 12px',
              marginBottom: 10,
              borderRadius: 8,
              background: 'rgba(239, 68, 68, 0.15)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              color: 'var(--danger)',
              fontSize: '0.82rem',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <AlertTriangle size={16} />
            <span>
              {tr(
                'limit_exceeded_warning',
                `Adding ${selectedStatementCount} transactions exceeds your remaining capacity (${Math.max(0, walletUsage.limit - walletUsage.current)} slots). Maximum 1,000 transactions allowed per user.`
              )}
            </span>
          </div>
        )}

        <div className="statement-review-summary">
          <span>{selectedStatementCount} {tr('selected', 'selected')}</span>
          <button
            type="button"
            onClick={handleOpenImportPicker}
            disabled={isAnalyzingStatement || isImporting}
          >
            {tr('choose_another_file', 'Choose another file')}
          </button>
          <button
            type="button"
            onClick={() => setStatementRows((rows) => rows.map((row) => ({ ...row, selected: !row.duplicate })))}
          >
            {tr('add_all_new', 'Add all new')}
          </button>
          <button
            type="button"
            onClick={() => setStatementRows((rows) => rows.map((row) => ({ ...row, selected: false })))}
          >
            {tr('ignore_all', 'Ignore all')}
          </button>
        </div>
        {statementRows.length === 0 ? (
          <div style={{ padding: '24px 16px', textAlign: 'center', borderRadius: 10, background: 'var(--glass-2)', border: '1px solid var(--glass-border)' }}>
            <p style={{ margin: '0 0 10px', color: 'var(--text-secondary)', fontSize: '0.88rem' }}>
              {tr('no_rows_detected', 'No valid transactions matched in this file. Try switching Date Format above or uploading another CSV, Excel (.xlsx/.xls), or PDF statement.')}
            </p>
            <button
              type="button"
              className="btn-secondary"
              onClick={handleOpenImportPicker}
              disabled={isAnalyzingStatement || isImporting}
            >
              <Upload size={14} aria-hidden /> {tr('choose_another_file', 'Choose another file')}
            </button>
          </div>
        ) : (
          <div className="csv-preview-table-wrap statement-review-wrap">
            <table className="csv-preview-table statement-review-table">
              <thead>
                <tr>
                  {STATEMENT_COLUMNS.map((column) => (
                    <th key={column.key} scope="col">{tr(column.i18nKey, column.fallback)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {statementRows.map((row) => (
                  <tr key={row.id} className={row.selected ? '' : 'statement-row-ignored'}>
                    <td data-label={tr(STATEMENT_COLUMNS[0].i18nKey, STATEMENT_COLUMNS[0].fallback)}>
                      <button
                        type="button"
                        className={`statement-choice ${row.selected ? 'selected' : ''}`}
                        onClick={() => updateStatementRow(row.id, { selected: !row.selected })}
                        aria-pressed={row.selected}
                      >
                        {row.selected ? tr('add_to_wallet', 'Add to Wallet') : tr('ignore', 'Ignore')}
                      </button>
                    </td>
                    <td data-label={tr(STATEMENT_COLUMNS[1].i18nKey, STATEMENT_COLUMNS[1].fallback)}>{row.date}</td>
                    <td data-label={tr(STATEMENT_COLUMNS[2].i18nKey, STATEMENT_COLUMNS[2].fallback)}>
                      <strong>{row.merchant || tr('bank_transaction', 'Bank transaction')}</strong>
                      <small>
                        {row.bank_name ? `🏦 ${row.bank_name}` : (row.payment_method || 'bank_transfer').replace('_', ' ')}
                        {row.transaction_number ? ` · ID: ${row.transaction_number}` : ''}
                      </small>
                      {(() => {
                        const thumbSrc = getSafeReceiptUrl(row.receipt_url);
                        if (!thumbSrc) return null;
                        return (
                          <a
                            href={thumbSrc}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ display: 'inline-block', marginTop: 4 }}
                          >
                            <img
                              src={thumbSrc}
                              alt="Receipt"
                              style={{ height: 30, borderRadius: 4, border: '1px solid var(--glass-border)' }}
                            />
                          </a>
                        );
                      })()}
                    </td>
                    <td data-label={tr(STATEMENT_COLUMNS[3].i18nKey, STATEMENT_COLUMNS[3].fallback)}>
                      {row.sender_name && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          <span style={{ color: 'var(--text-muted)' }}>From:</span> <strong>{row.sender_name}</strong>
                        </div>
                      )}
                      {row.receiver_name && (
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                          <span style={{ color: 'var(--text-muted)' }}>To:</span> <strong>{row.receiver_name}</strong>
                        </div>
                      )}
                      {!row.sender_name && !row.receiver_name && (
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>—</span>
                      )}
                    </td>
                    <td data-label={tr(STATEMENT_COLUMNS[4].i18nKey, STATEMENT_COLUMNS[4].fallback)}>
                      <select
                        aria-label={`${tr('category_for', 'Category for')} ${row.merchant || ''}`.trim()}
                        value={row.category}
                        onChange={(event) => updateStatementRow(row.id, { category: event.target.value })}
                      >
                        {categories.map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </td>
                    <td data-label={tr(STATEMENT_COLUMNS[5].i18nKey, STATEMENT_COLUMNS[5].fallback)} style={{ whiteSpace: 'nowrap', color: row.type === 'income' ? 'var(--success)' : 'var(--danger)' }}>
                      <div style={{ fontWeight: 600 }}>{row.type === 'income' ? '+' : '-'}{fmt(row.amount)}</div>
                      <div style={{ fontSize: '0.68rem', textTransform: 'uppercase', opacity: 0.8 }}>
                        {row.type === 'income' ? 'Credit' : 'Debit'}
                      </div>
                    </td>
                    <td data-label={tr(STATEMENT_COLUMNS[6].i18nKey, STATEMENT_COLUMNS[6].fallback)}>
                      {row.duplicate ? (
                        <span className="statement-status duplicate">{row.duplicate_reason === 'same_statement_row' ? 'Already imported from this statement' : tr('possible_duplicate', 'Possible duplicate — review before adding')}</span>
                      ) : (
                        <span className={`statement-status ${row.confidence || ''}`}>
                          {row.confidence || tr('detected', 'detected')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Modal>

      {/* ===================== Undo Bar ===================== */}
      <AnimatePresence>
        {undoState && (
          <motion.div
            initial={{ opacity: 0, y: 30 }}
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
            <span style={{ fontSize: '0.88rem' }}>{undoState.label}</span>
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
              onClick={() => setUndoState(null)}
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
  </ErrorBoundary>
  );
}
