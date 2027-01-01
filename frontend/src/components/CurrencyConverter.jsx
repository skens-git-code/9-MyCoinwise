/* —————————————————————————————————————
 * Currency Converter — Liquid Glass Edition
 * Bidirectional live currency converter with cached & offline fallbacks,
 * searchable picker (recent + favorites), copy feedback, rate freshness
 * indicators, and full keyboard/mobile bottom-sheet accessibility.
 * ————————————————————————————————————— */

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { createPortal } from 'react-dom';
import {
  ArrowLeftRight,
  ArrowUpDown,
  RefreshCw,
  X,
  AlertCircle,
  ChevronDown,
  Copy,
  Check,
  Search,
  Star,
} from 'lucide-react';
import { useAppState } from '../contexts/AppContext';
import './CurrencyConverter.scss';

/* ==================== Constants ==================== */

const LOCALE_MAP = {
  en: 'en-US', hi: 'hi-IN', mr: 'mr-IN', bgc: 'hi-IN', kn: 'kn-IN',
};
const resolveLocale = (lang) =>
  LOCALE_MAP[lang] || (typeof navigator !== 'undefined' ? navigator.language : 'en-US');

const ALL_CURRENCIES = {
  USD: { symbol: '$', name: 'US Dollar', flag: '🇺🇸', country: 'United States' },
  EUR: { symbol: '€', name: 'Euro', flag: '🇪🇺', country: 'European Union' },
  GBP: { symbol: '£', name: 'British Pound', flag: '🇬🇧', country: 'United Kingdom' },
  JPY: { symbol: '¥', name: 'Japanese Yen', flag: '🇯🇵', country: 'Japan' },
  INR: { symbol: '₹', name: 'Indian Rupee', flag: '🇮🇳', country: 'India' },
  CAD: { symbol: 'C$', name: 'Canadian Dollar', flag: '🇨🇦', country: 'Canada' },
  AUD: { symbol: 'A$', name: 'Australian Dollar', flag: '🇦🇺', country: 'Australia' },
  SGD: { symbol: 'S$', name: 'Singapore Dollar', flag: '🇸🇬', country: 'Singapore' },
  AED: { symbol: 'AED ', name: 'UAE Dirham', flag: '🇦🇪', country: 'United Arab Emirates' },
  CHF: { symbol: 'Fr', name: 'Swiss Franc', flag: '🇨🇭', country: 'Switzerland' },
  CNY: { symbol: '¥', name: 'Chinese Yuan', flag: '🇨🇳', country: 'China' },
  MXN: { symbol: '$', name: 'Mexican Peso', flag: '🇲🇽', country: 'Mexico' },
  BRL: { symbol: 'R$', name: 'Brazilian Real', flag: '🇧🇷', country: 'Brazil' },
  KRW: { symbol: '₩', name: 'South Korean Won', flag: '🇰🇷', country: 'South Korea' },
  THB: { symbol: '฿', name: 'Thai Baht', flag: '🇹🇭', country: 'Thailand' },
};

const FALLBACK_RATES_TO_INR = {
  INR: 1, USD: 83.5, EUR: 90.2, GBP: 105.8, JPY: 0.56,
  CAD: 61.2, AUD: 53.8, SGD: 61.5, AED: 22.7, CHF: 95.0,
  CNY: 11.5, MXN: 4.9, BRL: 16.4, KRW: 0.063, THB: 2.35,
};

// Units per 1 INR (matches exchangerate-api.com/v4/latest/INR)
const FALLBACK_RATES = Object.fromEntries(
  Object.entries(FALLBACK_RATES_TO_INR).map(([code, inrPerUnit]) => [
    code,
    code === 'INR' || !inrPerUnit ? 1 : 1 / inrPerUnit,
  ])
);

const API_CONFIG = {
  BASE_URL: 'https://api.exchangerate-api.com/v4/latest',
  CACHE_DURATION: 30 * 60 * 1000,
  MAX_AMOUNT: 1e9,
  TIMEOUT_MS: 7000,
  RETRY_ATTEMPTS: 2,
};

const ZERO_DECIMAL = new Set(['JPY', 'KRW', 'VND', 'CLP', 'ISK']);
const THREE_DECIMAL = new Set(['BHD', 'KWD', 'OMR', 'JOD', 'TND']);

const getDecimals = (code) => {
  if (ZERO_DECIMAL.has(code)) return 0;
  if (THREE_DECIMAL.has(code)) return 3;
  return 2;
};

const FAVS_KEY = 'mcw_cc_favorites_v1';
const RECENTS_KEY = 'mcw_cc_recents_v1';

const getCacheKey = (baseCurrency) => `exchange_rates_${baseCurrency}`;

const readJsonList = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) return parsed.filter((c) => ALL_CURRENCIES[c]);
  } catch { /* ignore */ }
  return fallback;
};

const sanitizeNumericInput = (raw) => {
  if (raw === '') return '';
  if (!/^\d*\.?\d*$/.test(raw)) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (n > API_CONFIG.MAX_AMOUNT) return String(API_CONFIG.MAX_AMOUNT);
  return raw;
};

const formatDisplayAmount = (num, code, locale) => {
  if (num === null || num === undefined || !Number.isFinite(num)) return '';
  const decimals = getDecimals(code);
  return num.toLocaleString(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: true,
  });
};

const formatEditable = (num, code) => {
  if (num === null || !Number.isFinite(num)) return '';
  if (num === 0) return '0';
  const decimals = getDecimals(code);
  return String(Number(num.toFixed(decimals)));
};

const convertValue = (amountValue, fromCode, toCode, exchangeRates) => {
  if (!exchangeRates) return null;
  const n = Number(amountValue);
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (fromCode === toCode) return n;
  const fromRate = exchangeRates[fromCode];
  const toRate = exchangeRates[toCode];
  if (!fromRate || !toRate) return null;
  return (n / fromRate) * toRate;
};

/* ==================== Rate Fetching Hook ==================== */

const useExchangeRates = (baseCurrency = 'INR') => {
  const [rates, setRates] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const [freshness, setFreshness] = useState('cached'); // 'live' | 'cached' | 'offline'
  const [lastUpdated, setLastUpdated] = useState(null);
  const abortRef = useRef(null);

  const fetchRates = useCallback(async ({ force = false } = {}) => {
    if (abortRef.current) abortRef.current.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    if (force) setRefreshing(true);
    const cacheKey = getCacheKey(baseCurrency);

    if (!force) {
      try {
        const cached = localStorage.getItem(cacheKey);
        const cachedTs = Number(localStorage.getItem(`${cacheKey}_timestamp`) || 0);
        if (cached && cachedTs && Date.now() - cachedTs < API_CONFIG.CACHE_DURATION) {
          const parsed = JSON.parse(cached);
          if (parsed?.rates) {
            setRates(parsed.rates);
            setLastUpdated(new Date(parsed.timestamp || cachedTs));
            setFreshness('cached');
            setError(null);
            setLoading(false);
            return;
          }
        }
      } catch { /* ignore bad cache */ }
    }

    try {
      let data = null;
      let lastErr = null;
      for (let attempt = 0; attempt < API_CONFIG.RETRY_ATTEMPTS; attempt += 1) {
        const timer = setTimeout(() => controller.abort(), API_CONFIG.TIMEOUT_MS);
        try {
          const res = await fetch(`${API_CONFIG.BASE_URL}/${baseCurrency}`, { signal: controller.signal });
          clearTimeout(timer);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          data = await res.json();
          break;
        } catch (err) {
          clearTimeout(timer);
          if (controller.signal.aborted && err?.name === 'AbortError' && attempt === API_CONFIG.RETRY_ATTEMPTS - 1) {
            throw err;
          }
          lastErr = err;
          if (attempt < API_CONFIG.RETRY_ATTEMPTS - 1) {
            await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
          }
        }
      }
      if (!data?.rates) throw lastErr || new Error('Invalid exchange rate response');

      const now = new Date();
      setRates(data.rates);
      setLastUpdated(now);
      setFreshness('live');
      setError(null);
      try {
        localStorage.setItem(cacheKey, JSON.stringify({ rates: data.rates, timestamp: now.toISOString(), base: baseCurrency }));
        localStorage.setItem(`${cacheKey}_timestamp`, String(now.getTime()));
      } catch { /* quota */ }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      setRates((prev) => prev || FALLBACK_RATES);
      setLastUpdated((prev) => prev || new Date());
      setFreshness('offline');
      setError('Live rates unavailable. Using offline indicative rates.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [baseCurrency]);

  useEffect(() => {
    fetchRates();
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, [fetchRates]);

  return { rates, loading, refreshing, error, freshness, lastUpdated, refetch: () => fetchRates({ force: true }) };
};

/* ==================== Main Component ==================== */

export default function CurrencyConverter({
  isOpen = true,
  onClose,
  initialFrom = 'USD',
  initialTo = 'INR',
  initialAmount = '1',
}) {
  const appState = useAppState();
  const locale = useMemo(() => resolveLocale(appState?.lang), [appState?.lang]);

  const [from, setFrom] = useState(ALL_CURRENCIES[initialFrom] ? initialFrom : 'USD');
  const [to, setTo] = useState(ALL_CURRENCIES[initialTo] ? initialTo : 'INR');
  const [sourceText, setSourceText] = useState(String(initialAmount ?? '1'));
  const [destText, setDestText] = useState('');
  const [activeField, setActiveField] = useState('source'); // 'source' | 'dest'
  const [swapAngle, setSwapAngle] = useState(0);
  const [copied, setCopied] = useState(false);
  const [pickerTarget, setPickerTarget] = useState(null); // null | 'from' | 'to'
  const [searchQuery, setSearchQuery] = useState('');
  const [favorites, setFavorites] = useState(() => readJsonList(FAVS_KEY, ['USD', 'EUR', 'INR']));
  const [recents, setRecents] = useState(() => readJsonList(RECENTS_KEY, ['USD', 'INR', 'EUR']));

  const { rates, loading, refreshing, error, freshness, lastUpdated, refetch } = useExchangeRates('INR');
  const modalRef = useRef(null);
  const lastFocusedRef = useRef(null);

  // Sync displayed bidirectional values when rates or currency pair change
  const computedDest = useMemo(() => {
    if (!rates || sourceText === '') return null;
    return convertValue(sourceText, from, to, rates);
  }, [rates, sourceText, from, to]);

  const computedSource = useMemo(() => {
    if (!rates || destText === '') return null;
    return convertValue(destText, to, from, rates);
  }, [rates, destText, from, to]);

  const displaySource = activeField === 'source' ? sourceText : formatEditable(computedSource, from);
  const displayDest = activeField === 'dest' ? destText : formatEditable(computedDest, to);

  const unitRate = useMemo(() => (rates ? convertValue(1, from, to, rates) : null), [rates, from, to]);
  const inverseRate = useMemo(() => (rates ? convertValue(1, to, from, rates) : null), [rates, from, to]);

  // Save focus, Escape dismissal, and cleanup
  useEffect(() => {
    if (!isOpen) return;
    lastFocusedRef.current = document.activeElement;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (pickerTarget) {
          setPickerTarget(null);
          setSearchQuery('');
        } else {
          onClose?.();
        }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (lastFocusedRef.current && typeof lastFocusedRef.current.focus === 'function') {
        lastFocusedRef.current.focus();
      }
    };
  }, [isOpen, pickerTarget, onClose]);

  const handleSourceChange = useCallback((e) => {
    const clean = sanitizeNumericInput(e.target.value);
    if (clean === null) return;
    setActiveField('source');
    setSourceText(clean);
  }, []);

  const handleDestChange = useCallback((e) => {
    const clean = sanitizeNumericInput(e.target.value);
    if (clean === null) return;
    setActiveField('dest');
    setDestText(clean);
  }, []);

  const handleSwap = useCallback(() => {
    setFrom(to);
    setTo(from);
    setActiveField('source');
    setSwapAngle((a) => a + 180);
  }, [from, to]);

  const selectCurrency = useCallback((code) => {
    if (pickerTarget === 'from') setFrom(code);
    if (pickerTarget === 'to') setTo(code);
    setRecents((prev) => {
      const next = [code, ...prev.filter((c) => c !== code)].slice(0, 4);
      try { localStorage.setItem(RECENTS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    setPickerTarget(null);
    setSearchQuery('');
  }, [pickerTarget]);

  const toggleFavorite = useCallback((code) => {
    setFavorites((prev) => {
      const next = prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code];
      try { localStorage.setItem(FAVS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const handleCopy = useCallback(async () => {
    const val = displayDest;
    if (!val) return;
    const text = `${ALL_CURRENCIES[to]?.symbol || ''}${formatDisplayAmount(Number(val), to, locale)} ${to}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch { /* clipboard unavailable */ }
  }, [displayDest, to, locale]);

  const popularCodes = useMemo(
    () => ['USD', 'EUR', 'GBP', 'JPY', 'AED', 'SGD', 'INR'].filter((c) => c !== from).slice(0, 6),
    [from]
  );

  const filteredCodes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return Object.entries(ALL_CURRENCIES)
      .filter(([code, info]) => {
        if (!q) return true;
        return (
          code.toLowerCase().includes(q) ||
          info.name.toLowerCase().includes(q) ||
          info.country.toLowerCase().includes(q)
        );
      })
      .map(([code]) => code);
  }, [searchQuery]);

  const freshnessLabel =
    freshness === 'live' ? 'Live rates' : freshness === 'cached' ? 'Cached' : 'Offline';

  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <motion.div
          key="lg-cc-overlay"
          className="lg-cc-overlay"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label="Currency Converter"
        >
          <motion.div
            key="lg-cc-modal"
            ref={modalRef}
            className="lg-cc-modal"
            initial={{ opacity: 0, scale: 0.94, y: 18 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 14 }}
            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="lg-cc-handle" aria-hidden="true" />

            {/* ── Header ── */}
            <div className="lg-cc-header">
              <div className="lg-cc-brand">
                <div className="lg-cc-icon-badge" aria-hidden="true">
                  <ArrowLeftRight size={19} strokeWidth={2.1} />
                </div>
                <div>
                  <h2 className="lg-cc-title">Currency Converter</h2>
                  <p className="lg-cc-subtitle">Global Currency Exchange</p>
                </div>
              </div>
              <div className="lg-cc-header-actions">
                <button
                  type="button"
                  className="lg-cc-circle-btn"
                  onClick={refetch}
                  disabled={refreshing || loading}
                  aria-label="Refresh exchange rates"
                  title="Refresh exchange rates"
                >
                  <RefreshCw size={16} className={refreshing ? 'lg-cc-spin' : ''} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="lg-cc-circle-btn"
                  onClick={onClose}
                  aria-label="Close currency converter"
                  title="Close"
                >
                  <X size={17} aria-hidden="true" />
                </button>
              </div>
            </div>

            {error && (
              <div className="lg-cc-notice" role="alert">
                <AlertCircle size={15} aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            {/* ── Dual Liquid Glass Currency Cards ── */}
            <div className="lg-cc-cards">
              {/* Source Card */}
              <div className="lg-cc-card">
                <div className="lg-cc-card-top">
                  <label htmlFor="lg-cc-source-input" className="lg-cc-card-label">
                    You convert
                  </label>
                </div>
                <div className="lg-cc-card-row">
                  <div className="lg-cc-amount-wrap">
                    <span className="lg-cc-symbol" aria-hidden="true">{ALL_CURRENCIES[from]?.symbol}</span>
                    <input
                      id="lg-cc-source-input"
                      type="text"
                      inputMode="decimal"
                      className="lg-cc-amount-input"
                      value={displaySource}
                      onChange={handleSourceChange}
                      placeholder="0.00"
                      autoFocus
                      aria-label={`Amount in ${ALL_CURRENCIES[from]?.name || from}`}
                    />
                  </div>
                  <button
                    type="button"
                    className="lg-cc-picker-btn"
                    onClick={() => setPickerTarget('from')}
                    aria-label={`Select source currency, currently ${from}`}
                  >
                    <span className="lg-cc-flag" aria-hidden="true">{ALL_CURRENCIES[from]?.flag}</span>
                    <span className="lg-cc-code">{from}</span>
                    <ChevronDown size={15} aria-hidden="true" />
                  </button>
                </div>
                <p className="lg-cc-card-name">{ALL_CURRENCIES[from]?.name}</p>
              </div>

              {/* Floating Swap Button */}
              <div className="lg-cc-swap-wrap">
                <button
                  type="button"
                  className="lg-cc-swap-btn"
                  onClick={handleSwap}
                  aria-label="Swap currencies"
                  title="Swap currencies"
                >
                  <motion.span
                    animate={{ rotate: swapAngle }}
                    transition={{ type: 'spring', stiffness: 320, damping: 22 }}
                    style={{ display: 'grid', placeItems: 'center' }}
                  >
                    <ArrowUpDown size={17} strokeWidth={2.2} aria-hidden="true" />
                  </motion.span>
                </button>
              </div>

              {/* Destination Card */}
              <div className="lg-cc-card lg-cc-card--dest">
                <div className="lg-cc-card-top">
                  <label htmlFor="lg-cc-dest-input" className="lg-cc-card-label">
                    Converted amount
                  </label>
                  <button
                    type="button"
                    className={`lg-cc-copy-btn ${copied ? 'is-copied' : ''}`}
                    onClick={handleCopy}
                    aria-label={copied ? 'Copied converted amount' : 'Copy converted amount'}
                  >
                    {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    <span>{copied ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
                <div className="lg-cc-card-row">
                  <div className="lg-cc-amount-wrap">
                    <span className="lg-cc-symbol" aria-hidden="true">{ALL_CURRENCIES[to]?.symbol}</span>
                    <input
                      id="lg-cc-dest-input"
                      type="text"
                      inputMode="decimal"
                      className="lg-cc-amount-input"
                      value={displayDest}
                      onChange={handleDestChange}
                      placeholder={loading ? '…' : '0.00'}
                      aria-live="polite"
                      aria-label={`Converted amount in ${ALL_CURRENCIES[to]?.name || to}`}
                    />
                  </div>
                  <button
                    type="button"
                    className="lg-cc-picker-btn"
                    onClick={() => setPickerTarget('to')}
                    aria-label={`Select destination currency, currently ${to}`}
                  >
                    <span className="lg-cc-flag" aria-hidden="true">{ALL_CURRENCIES[to]?.flag}</span>
                    <span className="lg-cc-code">{to}</span>
                    <ChevronDown size={15} aria-hidden="true" />
                  </button>
                </div>
                <p className="lg-cc-card-name">{ALL_CURRENCIES[to]?.name}</p>
              </div>
            </div>

            {/* ── Exchange-Rate Intelligence Panel ── */}
            <div className="lg-cc-rate-panel" role="status" aria-live="polite">
              <div className="lg-cc-rate-row">
                <span className="lg-cc-rate-main">
                  {unitRate !== null
                    ? `1 ${from} = ${ALL_CURRENCIES[to]?.symbol}${formatDisplayAmount(unitRate, to, locale)} ${to}`
                    : 'Fetching exchange rate…'}
                </span>
                <span className={`lg-cc-freshness is-${freshness}`}>
                  <span className="lg-cc-freshness-dot" aria-hidden="true" />
                  {freshnessLabel}
                </span>
              </div>
              <div className="lg-cc-meta-row">
                <span className="lg-cc-rate-inverse">
                  {inverseRate !== null
                    ? `1 ${to} = ${ALL_CURRENCIES[from]?.symbol}${formatDisplayAmount(inverseRate, from, locale)} ${from}`
                    : ''}
                </span>
                <span>
                  {lastUpdated
                    ? lastUpdated.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })
                    : ''}
                  {freshness === 'offline' ? ' · Offline table' : ' · exchangerate-api'}
                </span>
              </div>
            </div>

            {/* ── Popular Currency Glass Cards (relative to selected source) ── */}
            <div className="lg-cc-popular">
              <p className="lg-cc-section-title">Popular from {from}</p>
              <div className="lg-cc-popular-grid">
                {popularCodes.map((code) => {
                  const rate = rates ? convertValue(1, from, code, rates) : null;
                  const isActive = to === code;
                  return (
                    <button
                      key={code}
                      type="button"
                      className={`lg-cc-popular-card ${isActive ? 'is-active' : ''}`}
                      onClick={() => setTo(code)}
                      aria-pressed={isActive}
                      aria-label={`Convert ${from} to ${code}`}
                    >
                      <span className="lg-cc-popular-top">
                        <span aria-hidden="true">{ALL_CURRENCIES[code]?.flag}</span>
                        <span>{code}</span>
                      </span>
                      <span className="lg-cc-popular-rate">
                        {rate !== null ? `${ALL_CURRENCIES[code]?.symbol}${formatDisplayAmount(rate, code, locale)}` : '—'}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* ── Searchable Currency Picker Panel ── */}
            <AnimatePresence>
              {pickerTarget && (
                <motion.div
                  key="lg-cc-picker"
                  className="lg-cc-picker-panel"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 10 }}
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  role="dialog"
                  aria-label={`Select ${pickerTarget === 'from' ? 'source' : 'destination'} currency`}
                >
                  <div className="lg-cc-picker-head">
                    <h3 className="lg-cc-picker-title">
                      Select {pickerTarget === 'from' ? 'source' : 'destination'} currency
                    </h3>
                    <button
                      type="button"
                      className="lg-cc-circle-btn"
                      onClick={() => { setPickerTarget(null); setSearchQuery(''); }}
                      aria-label="Close currency picker"
                    >
                      <X size={16} aria-hidden="true" />
                    </button>
                  </div>

                  <div className="lg-cc-search-wrap">
                    <Search size={15} className="lg-cc-search-icon" aria-hidden="true" />
                    <input
                      type="text"
                      className="lg-cc-search-input"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search code, name, or country…"
                      autoFocus
                      aria-label="Search currencies"
                    />
                  </div>

                  <div className="lg-cc-picker-list">
                    {!searchQuery && favorites.length > 0 && (
                      <>
                        <div className="lg-cc-picker-group-label">Favorites</div>
                        {favorites.map((code) => {
                          const info = ALL_CURRENCIES[code];
                          if (!info) return null;
                          const selected = (pickerTarget === 'from' ? from : to) === code;
                          return (
                            <div key={`fav-${code}`} className="lg-cc-picker-row">
                              <button
                                type="button"
                                className={`lg-cc-picker-item ${selected ? 'is-selected' : ''}`}
                                onClick={() => selectCurrency(code)}
                              >
                                <span className="lg-cc-flag" aria-hidden="true">{info.flag}</span>
                                <span className="lg-cc-picker-info">
                                  <span className="lg-cc-picker-code">{code}</span>
                                  <span className="lg-cc-picker-name">{info.name}</span>
                                </span>
                                {selected && <Check size={16} aria-hidden="true" />}
                              </button>
                              <button
                                type="button"
                                className="lg-cc-star-btn is-fav"
                                onClick={() => toggleFavorite(code)}
                                aria-label={`Remove ${code} from favorites`}
                              >
                                <Star size={15} fill="currentColor" aria-hidden="true" />
                              </button>
                            </div>
                          );
                        })}
                      </>
                    )}

                    {!searchQuery && recents.length > 0 && (
                      <>
                        <div className="lg-cc-picker-group-label">Recent</div>
                        {recents.map((code) => {
                          const info = ALL_CURRENCIES[code];
                          if (!info) return null;
                          const selected = (pickerTarget === 'from' ? from : to) === code;
                          return (
                            <div key={`rec-${code}`} className="lg-cc-picker-row">
                              <button
                                type="button"
                                className={`lg-cc-picker-item ${selected ? 'is-selected' : ''}`}
                                onClick={() => selectCurrency(code)}
                              >
                                <span className="lg-cc-flag" aria-hidden="true">{info.flag}</span>
                                <span className="lg-cc-picker-info">
                                  <span className="lg-cc-picker-code">{code}</span>
                                  <span className="lg-cc-picker-name">{info.name}</span>
                                </span>
                                {selected && <Check size={16} aria-hidden="true" />}
                              </button>
                            </div>
                          );
                        })}
                      </>
                    )}

                    <div className="lg-cc-picker-group-label">All currencies</div>
                    {filteredCodes.length === 0 ? (
                      <div className="lg-cc-empty">No currencies match &ldquo;{searchQuery}&rdquo;</div>
                    ) : (
                      filteredCodes.map((code) => {
                        const info = ALL_CURRENCIES[code];
                        const selected = (pickerTarget === 'from' ? from : to) === code;
                        const isFav = favorites.includes(code);
                        return (
                          <div key={code} className="lg-cc-picker-row">
                            <button
                              type="button"
                              className={`lg-cc-picker-item ${selected ? 'is-selected' : ''}`}
                              onClick={() => selectCurrency(code)}
                            >
                              <span className="lg-cc-flag" aria-hidden="true">{info.flag}</span>
                              <span className="lg-cc-picker-info">
                                <span className="lg-cc-picker-code">{code}</span>
                                <span className="lg-cc-picker-name">{info.name} · {info.country}</span>
                              </span>
                              {selected && <Check size={16} aria-hidden="true" />}
                            </button>
                            <button
                              type="button"
                              className={`lg-cc-star-btn ${isFav ? 'is-fav' : ''}`}
                              onClick={() => toggleFavorite(code)}
                              aria-label={isFav ? `Remove ${code} from favorites` : `Add ${code} to favorites`}
                            >
                              <Star size={15} fill={isFav ? 'currentColor' : 'none'} aria-hidden="true" />
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>,
    document.body
  );
}
