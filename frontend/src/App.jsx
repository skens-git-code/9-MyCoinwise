/* eslint-disable react-refresh/only-export-components, react-hooks/exhaustive-deps */
import React, { useState, useEffect, useMemo, useCallback, useRef, Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { I18nextProvider } from 'react-i18next';
import { MotionConfig } from 'framer-motion';
import ProtectedRoute from './components/ProtectedRoute';
import Loader from './components/Loader';
import { api, CURRENCIES, getStoredToken, getStoredUser } from './services/api';
import { generateAlerts, getSpendingInsights } from './services/aiEngine';
import i18n, { getT, LANGUAGES } from './services/i18n';
import ErrorBoundary from './components/ErrorBoundary';
import { ToastProvider } from './components/ToastProvider';
import CookieBanner from './components/CookieBanner';
import { initClarityOnAppStart } from './services/clarity';

import { AppStateContext, AppActionsContext } from './contexts/AppContext';
import { dedupeTransactions } from './utils/transactionIntegrity';

const Dashboard = lazy(() => import('./pages/Dashboard'));
const Transactions = lazy(() => import('./pages/Transactions'));
const Analytics = lazy(() => import('./pages/Analytics'));
const Goals = lazy(() => import('./pages/Goals'));
const Budgets = lazy(() => import('./pages/Budgets'));
const Accounts = lazy(() => import('./pages/Accounts'));
const Subscriptions = lazy(() => import('./pages/Subscriptions'));
const Cashflow = lazy(() => import('./pages/Cashflow'));
const Wealth = lazy(() => import('./pages/Wealth'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const Calendar = lazy(() => import('./pages/Calendar'));
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const ResetPassword = lazy(() => import('./pages/ResetPassword'));
const VerifyEmail = lazy(() => import('./pages/VerifyEmail'));
const About = lazy(() => import('./pages/About'));
const Calculator = lazy(() => import('./pages/Calculator'));
const Tax = lazy(() => import('./pages/Tax'));
const Terms = lazy(() => import('./pages/Terms'));
const Privacy = lazy(() => import('./pages/Privacy'));
const Reports = lazy(() => import('./pages/Reports'));
const NotFound = lazy(() => import('./pages/NotFound'));
const Landing = lazy(() => import('./pages/Landing/Landing'));
const AppLayout = lazy(() => import('./components/AppLayout'));

import ScrollToTop from './components/ScrollToTop';

import {
  DashboardSkeleton,
  TransactionsSkeleton,
  GoalsSkeleton,
  AccountsSkeleton,
  BudgetsSkeleton,
  AnalyticsSkeleton,
  SubscriptionsSkeleton,
  CashflowSkeleton,
  WealthSkeleton,
  CalendarSkeleton,
  PageSkeleton,
} from './components/skeletons';

function AppRoutes() {
  const location = useLocation();
  return (
    <ErrorBoundary resetKeys={[location.pathname]} fullScreen={false}>
      <Routes location={location}>
        <Route path="/" element={<Suspense fallback={<DashboardSkeleton />}><Dashboard /></Suspense>} />
        <Route path="/dashboard" element={<Navigate to="/" replace />} />
        <Route path="/home" element={<Navigate to="/" replace />} />
        <Route path="/transactions" element={<Suspense fallback={<TransactionsSkeleton />}><Transactions /></Suspense>} />
        <Route path="/txns" element={<Navigate to="/transactions" replace />} />
        <Route path="/analytics" element={<Suspense fallback={<AnalyticsSkeleton />}><Analytics /></Suspense>} />
        <Route path="/accounts" element={<Suspense fallback={<AccountsSkeleton />}><Accounts /></Suspense>} />
        <Route path="/banking" element={<Navigate to="/accounts" replace />} />
        <Route path="/bank" element={<Navigate to="/accounts" replace />} />
        <Route path="/wallets" element={<Navigate to="/accounts" replace />} />
        <Route path="/budgets" element={<Suspense fallback={<BudgetsSkeleton />}><Budgets /></Suspense>} />
        <Route path="/goals" element={<Suspense fallback={<GoalsSkeleton />}><Goals /></Suspense>} />
        <Route path="/savings" element={<Navigate to="/goals" replace />} />
        <Route path="/saving-goals" element={<Navigate to="/goals" replace />} />
        <Route path="/saving" element={<Navigate to="/goals" replace />} />
        <Route path="/subscriptions" element={<Suspense fallback={<SubscriptionsSkeleton />}><Subscriptions /></Suspense>} />
        <Route path="/recurring" element={<Navigate to="/subscriptions" replace />} />
        <Route path="/bills" element={<Navigate to="/subscriptions" replace />} />
        <Route path="/cashflow" element={<Suspense fallback={<CashflowSkeleton />}><Cashflow /></Suspense>} />
        <Route path="/forecasting" element={<Navigate to="/cashflow" replace />} />
        <Route path="/forecast" element={<Navigate to="/cashflow" replace />} />
        <Route path="/wealth" element={<Suspense fallback={<WealthSkeleton />}><Wealth /></Suspense>} />
        <Route path="/assets" element={<Navigate to="/wealth" replace />} />
        <Route path="/calendar" element={<Suspense fallback={<CalendarSkeleton />}><Calendar /></Suspense>} />
        <Route path="/settings" element={<Suspense fallback={<PageSkeleton title="Settings" />}><SettingsPage /></Suspense>} />
        <Route path="/preferences" element={<Navigate to="/settings" replace />} />
        <Route path="/account" element={<Navigate to="/settings" replace />} />
        <Route path="/security" element={<Navigate to="/settings" replace />} />
        <Route path="/about" element={<Suspense fallback={<PageSkeleton title="About" />}><About /></Suspense>} />
        <Route path="/about-us" element={<Navigate to="/about" replace />} />
        <Route path="/calculator" element={<Suspense fallback={<PageSkeleton title="Calculator" />}><Calculator /></Suspense>} />
        <Route path="/tax" element={<Suspense fallback={<PageSkeleton title="Tax" />}><Tax /></Suspense>} />
        <Route path="/reports" element={<Suspense fallback={<PageSkeleton title="Statements & Reports" />}><Reports /></Suspense>} />
        <Route path="/download" element={<Navigate to="/reports" replace />} />
        <Route path="/statements" element={<Navigate to="/reports" replace />} />
        <Route path="/statement" element={<Navigate to="/reports" replace />} />
        <Route path="/report" element={<Navigate to="/reports" replace />} />
        <Route path="/export" element={<Navigate to="/reports" replace />} />
        <Route path="/statement-upload" element={<Navigate to="/reports" replace />} />
        <Route path="/tax-center" element={<Navigate to="/tax" replace />} />
        <Route path="/taxes" element={<Navigate to="/tax" replace />} />
        <Route path="/history" element={<Navigate to="/transactions" replace />} />
        <Route path="/overview" element={<Navigate to="/" replace />} />
        <Route path="/profile" element={<Navigate to="/settings" replace />} />
        <Route path="/terms" element={<Suspense fallback={<PageSkeleton title="Terms" />}><Terms /></Suspense>} />
        <Route path="/privacy" element={<Suspense fallback={<PageSkeleton title="Privacy" />}><Privacy /></Suspense>} />
        <Route path="/404" element={<Suspense fallback={<PageSkeleton title="Not Found" />}><NotFound /></Suspense>} />
        <Route path="*" element={<Suspense fallback={<PageSkeleton title="Not Found" />}><NotFound /></Suspense>} />
      </Routes>
    </ErrorBoundary>
  );
}

const AVAILABLE_THEMES = ['light', 'amoled', 'auto'];
const normalizeTheme = (value) => AVAILABLE_THEMES.includes(value) ? value : 'light';
const resolveEffectiveTheme = (themeValue) => {
  if (themeValue === 'auto') {
    if (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      return 'amoled';
    }
    return 'light';
  }
  return themeValue === 'amoled' ? 'amoled' : 'light';
};
const DEFAULT_DOCUMENT_TITLE = 'MyCoinwise – Smart Budget Tracker';

const getUserNameForBranding = (userData) => {
  const firstName = String(userData?.username || userData?.name || '').trim();
  const lastName = String(userData?.last_name || userData?.surname || '').trim();
  const name = [firstName, lastName]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  return name;
};

const isUsableImageSource = (value) => {
  const source = String(value || '').trim();
  return source.length > 10 && (
    /^data:image\//i.test(source) || /^blob:/i.test(source) ||
    /^https?:\/\//i.test(source) || /^\/(?!\/)/.test(source)
  );
};

const isEmojiAvatar = (value) => {
  const source = String(value || '').trim();
  return Boolean(source) && !isUsableImageSource(source) && source.length <= 8 && /\p{Extended_Pictographic}/u.test(source);
};

const createCircleImageFavicon = (src) => {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 64;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }

        // Clean circular clipping (no outer border)
        ctx.save();
        ctx.beginPath();
        ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();

        // Calculate aspect ratio cover
        const minDim = Math.min(img.width, img.height);
        const sx = (img.width - minDim) / 2;
        const sy = (img.height - minDim) / 2;
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size);
        ctx.restore();

        resolve(canvas.toDataURL('image/png'));
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => {
      resolve(src);
    };
    img.src = src;
  });
};

const createEmojiFavicon = (emoji, color = '#059669') => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><circle cx="32" cy="32" r="30" fill="${color}" fill-opacity="0.18"/><circle cx="32" cy="32" r="29" fill="none" stroke="${color}" stroke-opacity="0.5" stroke-width="2.5"/><text x="32" y="44" text-anchor="middle" font-size="34" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI Emoji','Apple Color Emoji','Noto Color Emoji',sans-serif">${emoji}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};

const createLetterFavicon = (letter, color = '#059669') => {
  const char = String(letter || 'M').charAt(0).toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${color}"/><stop offset="100%" stop-color="#0284c7"/></linearGradient></defs><circle cx="32" cy="32" r="30" fill="url(#g)"/><circle cx="32" cy="32" r="29" fill="none" stroke="#ffffff" stroke-opacity="0.4" stroke-width="2.5"/><text x="32" y="44" text-anchor="middle" fill="#ffffff" font-size="32" font-weight="800" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,sans-serif">${char}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};

const getFaviconMimeType = (source) => {
  const dataMime = source.match(/^data:(image\/[\w.+-]+)/i)?.[1];
  if (dataMime) return dataMime;
  if (source === '/favicon.svg' || source.toLowerCase().endsWith('.svg')) return 'image/svg+xml';
  return '';
};

const LOCALE_MAP = {
  en: 'en-US', hi: 'hi-IN', mr: 'mr-IN', bgc: 'hi-IN', kn: 'kn-IN',
};

const numberFormatCache = new Map();
function getCachedNumberFormatter(locale, fractionDigits) {
  const cacheKey = `${locale}:${fractionDigits}`;
  let formatter = numberFormatCache.get(cacheKey);
  if (!formatter) {
    try {
      formatter = new Intl.NumberFormat(locale, {
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      });
    } catch {
      formatter = new Intl.NumberFormat('en-US', {
        minimumFractionDigits: fractionDigits,
        maximumFractionDigits: fractionDigits,
      });
    }
    numberFormatCache.set(cacheKey, formatter);
  }
  return formatter;
}

export function formatCurrency(amount, currency = 'INR', localeOrLang = 'en-IN') {
  const info = CURRENCIES[currency] || CURRENCIES.INR;
  const parsedAmount = Number(amount);
  const val = Number.isFinite(parsedAmount) ? parsedAmount : 0;
  const isNeg = val < 0;
  const defaultLocale = currency === 'INR' ? 'en-IN' : 'en-US';
  const resolvedLocale = currency === 'INR' ? 'en-IN' : (LOCALE_MAP[localeOrLang] || localeOrLang || defaultLocale);
  const fractionDigits = Number.isInteger(info.fractionDigits) ? info.fractionDigits : 2;
  const formatter = getCachedNumberFormatter(resolvedLocale, fractionDigits);
  const numStr = formatter.format(Math.abs(val));
  return `${isNeg ? '-' : ''}${info.symbol}${numStr}`;
}

const getStoredCollection = (key) => {
  try {
    const raw = localStorage.getItem(key) || sessionStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const clearStoredCollections = () => {
  for (const key of ['mcw-transactions', 'mcw-goals', 'mcw-budgets', 'mcw-accounts', 'mcw-subscriptions', 'mcw-events']) {
    localStorage.removeItem(key);
    sessionStorage.removeItem(key);
  }
};

export default function App() {
  const [theme, setTheme] = useState(() => normalizeTheme(localStorage.getItem('mcw-theme')));
  const [lang, setLang] = useState(() => localStorage.getItem('mcw-lang') || 'en');
  const t = useMemo(() => getT(lang), [lang]);
  const [token, setToken] = useState(() => getStoredToken());
  const [user, setUser] = useState(() => getStoredUser());
  const [allUsers, setAllUsers] = useState([]);
  const [transactions, setTransactions] = useState(() => getStoredCollection('mcw-transactions'));
  const [goals, setGoals] = useState(() => getStoredCollection('mcw-goals'));
  const [subscriptions, setSubscriptions] = useState(() => getStoredCollection('mcw-subscriptions'));
  const [budgets, setBudgets] = useState(() => getStoredCollection('mcw-budgets'));
  const [accounts, setAccounts] = useState(() => getStoredCollection('mcw-accounts'));
  const [events, setEvents] = useState(() => getStoredCollection('mcw-events'));
  const [isInitialAuthLoad, setIsInitialAuthLoad] = useState(() => {
    const hasToken = Boolean(getStoredToken());
    const hasUser = Boolean(getStoredUser());
    const cachedTxs = getStoredCollection('mcw-transactions');
    return hasToken && (!hasUser && cachedTxs.length === 0);
  });
  const [isBackgroundSyncing, setIsBackgroundSyncing] = useState(false);
  const [globalError, setGlobalError] = useState(null);
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [previousSession, setPreviousSession] = useState(() => {
    try {
      const stored = sessionStorage.getItem('mcw-previous-session');
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  // ── Pre-emptive backend wake-up & active session keep-alive ──
  useEffect(() => {
    // Fire immediate non-blocking health check on mount to warm up Render container
    try {
      const p = api?.healthCheck?.({ timeout: 50000 });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* best effort */ }

    // Initialize Microsoft Clarity if user has previously granted consent
    try {
      initClarityOnAppStart();
    } catch { /* non-blocking */ }

    // Keep active sessions warm: Render sleeps after 15 min; ping every 10 min while visible
    const keepAliveInterval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        try {
          const p = api?.healthCheck?.({ timeout: 15000 });
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch { /* best effort */ }
      }
    }, 10 * 60 * 1000);

    return () => window.clearInterval(keepAliveInterval);
  }, []);

  useEffect(() => {
    const handler = (e) => { e.preventDefault(); setDeferredPrompt(e); };
    window.addEventListener('beforeinstallprompt', handler);
    return () => window.removeEventListener('beforeinstallprompt', handler);
  }, []);

  useEffect(() => {
    if ('serviceWorker' in navigator) {
      if (import.meta.env.PROD) {
        navigator.serviceWorker.register('/sw.js').catch(() => { });
      } else {
        navigator.serviceWorker.getRegistrations().then((regs) => {
          for (const reg of regs) reg.unregister();
        });
        if ('caches' in window) {
          caches.keys().then((keys) => {
            for (const key of keys) caches.delete(key);
          });
        }
      }
    }
  }, []);

  const previousSessionRef = useRef(previousSession);
  useEffect(() => {
    previousSessionRef.current = previousSession;
  }, [previousSession]);

  const installPWA = useCallback(async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    setDeferredPrompt(null);
  }, [deferredPrompt]);

  const toggleTheme = useCallback(() => {
    const applyNext = () => {
      setTheme(prev => {
        const idx = AVAILABLE_THEMES.indexOf(prev);
        const next = AVAILABLE_THEMES[(idx + 1) % AVAILABLE_THEMES.length];
        localStorage.setItem('mcw-theme', next);
        document.documentElement.setAttribute('data-theme', resolveEffectiveTheme(next));
        return next;
      });
    };

    if (
      typeof document !== 'undefined' &&
      typeof document.startViewTransition === 'function' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      document.startViewTransition(applyNext);
    } else {
      applyNext();
    }
  }, []);

  const setThemeDirect = useCallback((t) => {
    const nextTheme = normalizeTheme(t);
    const applyNext = () => {
      setTheme(nextTheme);
      localStorage.setItem('mcw-theme', nextTheme);
      document.documentElement.setAttribute('data-theme', resolveEffectiveTheme(nextTheme));
    };

    if (
      typeof document !== 'undefined' &&
      typeof document.startViewTransition === 'function' &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      document.startViewTransition(applyNext);
    } else {
      applyNext();
    }
  }, []);

  const setLanguage = useCallback((code) => {
    if (!LANGUAGES[code]) return;
    setLang(code);
    localStorage.setItem('mcw-lang', code);
  }, []);

  useEffect(() => {
    const applyThemeToDOM = () => {
      const effective = resolveEffectiveTheme(theme);
      document.documentElement.setAttribute('data-theme', effective);
    };

    applyThemeToDOM();
    localStorage.setItem('mcw-theme', theme);

    if (theme === 'auto' && typeof window !== 'undefined' && window.matchMedia) {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = () => applyThemeToDOM();
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', listener);
        return () => mediaQuery.removeEventListener('change', listener);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(listener);
        return () => mediaQuery.removeListener(listener);
      }
    }
  }, [theme]);

  useEffect(() => {
    document.documentElement.lang = LANGUAGES[lang]?.code || LANGUAGES.en.code;
    document.documentElement.dir = 'ltr';
  }, [lang]);

  // Keep the browser chrome personalized with the same saved profile image
  // shown throughout the app. Invalid/placeholder avatar values fall back to
  // the branded favicon instead of creating a broken browser-tab icon.
  useEffect(() => {
    let isCancelled = false;
    const userName = getUserNameForBranding(user);
    const documentTitle = !userName
      ? DEFAULT_DOCUMENT_TITLE
      : `${userName}’s Coinwise`;
    const avatar = String(user?.profile_avatar || '').trim();
    const userColor = user?.profile_color || '#059669';

    document.title = documentTitle;

    const appleTitle = document.querySelector('meta[name="apple-mobile-web-app-title"]');
    appleTitle?.setAttribute('content', documentTitle);

    const socialTitle = document.querySelector('meta[property="og:title"]');
    socialTitle?.setAttribute('content', documentTitle);

    const updateFavicon = async () => {
      let profileImage = '/favicon.svg';
      if (isUsableImageSource(avatar)) {
        profileImage = await createCircleImageFavicon(avatar);
      } else if (isEmojiAvatar(avatar)) {
        profileImage = createEmojiFavicon(avatar, userColor);
      } else if (user) {
        const initial = userName?.charAt(0) || 'U';
        profileImage = createLetterFavicon(initial, userColor);
      }

      if (isCancelled) return;

      let favicon = document.getElementById('app-favicon');
      if (!favicon) {
        favicon = document.createElement('link');
        favicon.id = 'app-favicon';
        document.head.appendChild(favicon);
      }
      favicon.rel = 'icon';
      favicon.setAttribute('data-personalized', user ? 'true' : 'false');
      const faviconMimeType = getFaviconMimeType(profileImage);
      if (faviconMimeType) favicon.type = faviconMimeType;
      else favicon.removeAttribute('type');
      favicon.href = profileImage;

      // Remove competing static icon links so the browser cannot keep showing
      // the default tab icon after a user changes their avatar.
      document.querySelectorAll('link[rel~="icon"]').forEach((link) => {
        if (link !== favicon) link.remove();
      });
    };

    updateFavicon();

    return () => {
      isCancelled = true;
    };
  }, [user]);

  const userRef = useRef(user);
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  const updateUser = useCallback((updatedUserData) => {
    if (!updatedUserData) return;
    setUser((prev) => {
      const merged = prev ? { ...prev, ...updatedUserData } : updatedUserData;
      try {
        if (sessionStorage.getItem('mcw-token')) {
          sessionStorage.setItem('mcw-user', JSON.stringify(merged));
        } else {
          localStorage.setItem('mcw-user', JSON.stringify(merged));
        }
      } catch { /* ignore */ }
      return merged;
    });
  }, []);

  const logout = useCallback(() => {
    api.logout().catch(() => { });
    userRef.current = null;
    localStorage.removeItem('mcw-token');
    sessionStorage.removeItem('mcw-token');
    localStorage.removeItem('mcw-user');
    sessionStorage.removeItem('mcw-user');
    sessionStorage.removeItem('mcw-previous-session');
    clearStoredCollections();
    setPreviousSession(null);
    setToken(null);
    setUser(null);
    setAllUsers([]);
    setTransactions([]);
    setGoals([]);
    setBudgets([]);
    setAccounts([]);
    setSubscriptions([]);
    setEvents([]);
    setIsInitialAuthLoad(false);
    setIsBackgroundSyncing(false);
    setGlobalError(null);
  }, []);
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  const inFlightFetchRef = useRef(null);
  const lastFetchedTokenRef = useRef(null);

  useEffect(() => {
    const handleAuthExpired = () => {
      localStorage.removeItem('mcw-token');
      sessionStorage.removeItem('mcw-token');
      localStorage.removeItem('mcw-user');
      sessionStorage.removeItem('mcw-user');
      clearStoredCollections();
      userRef.current = null;
      setToken(null);
      setUser(null);
      sessionStorage.removeItem('mcw-previous-session');
      setPreviousSession(null);
      setAllUsers([]);
      setTransactions([]);
      setGoals([]);
      setBudgets([]);
      setAccounts([]);
      setSubscriptions([]);
      setEvents([]);
      setIsInitialAuthLoad(false);
      setIsBackgroundSyncing(false);
      setGlobalError(null);
    };
    window.addEventListener('mcw:auth-expired', handleAuthExpired);
    return () => window.removeEventListener('mcw:auth-expired', handleAuthExpired);
  }, []);

  const fetchData = useCallback((overrideToken, overrideUser) => {
    const activeToken = overrideToken || token;
    if (!activeToken) {
      setIsInitialAuthLoad(false);
      return Promise.resolve();
    }

    // Deduplicate concurrent in-flight fetch calls for the same token to prevent redundant bursts on login
    if (inFlightFetchRef.current && inFlightFetchRef.current.token === activeToken) {
      return inFlightFetchRef.current.promise;
    }

    const activeUser = overrideUser || userRef.current || getStoredUser();
    const hasExistingUser = Boolean(activeUser && (activeUser._id || activeUser.id));

    let currentPromise;
    const executeFetch = async () => {
      try {
        if (!hasExistingUser) setIsInitialAuthLoad(true);
        else setIsBackgroundSyncing(true);
        setGlobalError(null);

        const knownUserId = activeUser?._id || activeUser?.id;
      let me;
      let txResult, goalsResult, subsResult, eventsResult, budgetsResult, accountsResult, usersResult;

      if (knownUserId) {
        // Fast-path: Execute profile verification and all resource requests concurrently in parallel
        const [meRes, ...resourceResults] = await Promise.allSettled([
          api.getMe(),
          api.getTransactions(knownUserId),
          api.getGoals(knownUserId),
          api.getSubscriptions(knownUserId),
          api.getEvents(knownUserId),
          api.getBudgets(knownUserId),
          api.getAccounts(knownUserId),
          api.getAllUsers()
        ]);

        if (getStoredToken() !== activeToken) return;

        if (meRes.status === 'fulfilled' && (meRes.value?._id || meRes.value?.id)) {
          me = meRes.value;
        } else if (meRes.status === 'rejected' && (meRes.reason?.response?.status === 401 || meRes.reason?.response?.status === 404)) {
          throw meRes.reason;
        } else {
          // If profile check had a non-auth blip (cold start/timeout), gracefully fallback to active cached user
          me = activeUser;
        }

        [txResult, goalsResult, subsResult, eventsResult, budgetsResult, accountsResult, usersResult] = resourceResults;
      } else {
        me = await api.getMe();
        if (getStoredToken() !== activeToken) return;
        if (!me || (!me._id && !me.id)) {
          throw new Error('Invalid user profile response');
        }
        const activeId = me._id || me.id;

        const results = await Promise.allSettled([
          api.getTransactions(activeId),
          api.getGoals(activeId),
          api.getSubscriptions(activeId),
          api.getEvents(activeId),
          api.getBudgets(activeId),
          api.getAccounts(activeId),
          api.getAllUsers()
        ]);
        if (getStoredToken() !== activeToken) return;
        [txResult, goalsResult, subsResult, eventsResult, budgetsResult, accountsResult, usersResult] = results;
      }

      const activeId = me._id || me.id;

      const settledArray = (result) => {
        if (result?.status !== 'fulfilled' || result.value === undefined || result.value === null) return null;
        if (Array.isArray(result.value)) return result.value;
        if (Array.isArray(result.value.items)) return result.value.items;
        if (Array.isArray(result.value.data)) return result.value.data;
        return null;
      };
      const txData = settledArray(txResult);
      const goalsData = settledArray(goalsResult);
      const subsData = settledArray(subsResult);
      const eventsData = settledArray(eventsResult);
      const budgetsData = settledArray(budgetsResult);
      const accountsData = settledArray(accountsResult);
      const usersData = settledArray(usersResult);
      const failedResources = [
        ['transactions', txData],
        ['goals', goalsData],
        ['subscriptions', subsData],
        ['calendar', eventsData],
        ['budgets', budgetsData],
        ['accounts', accountsData],
        ['workspace users', usersData]
      ].filter(([, data]) => data === null).map(([name]) => name);
      const localTheme = localStorage.getItem('mcw-theme');
      const backendTheme = normalizeTheme(me?.theme);
      const resolvedTheme = (localTheme && AVAILABLE_THEMES.includes(localTheme)) ? localTheme : backendTheme;

      if (me?.language && ['en', 'hi', 'mr', 'bgc', 'kn'].includes(me.language)) {
        const localLang = localStorage.getItem('mcw-lang');
        if (!localLang) {
          setLang(me.language);
          localStorage.setItem('mcw-lang', me.language);
        }
      }

      const resolvedUser = { ...me, theme: resolvedTheme };
      setUser(resolvedUser);
      try {
        const isSession = Boolean(sessionStorage.getItem('mcw-token'));
        (isSession ? sessionStorage : localStorage).setItem('mcw-user', JSON.stringify(resolvedUser));
      } catch { /* ignore */ }

      // Keep the last known good collection when one endpoint fails. Treating
      // a transient database/network failure as [] was erasing real data and
      // made the UI look like a successful empty state.
      if (usersData !== null) setAllUsers(usersData);
      if (txData !== null) {
        const cleanTxs = dedupeTransactions(txData, { excludeFuture: false });
        setTransactions(cleanTxs);
        try { localStorage.setItem('mcw-transactions', JSON.stringify(cleanTxs)); } catch { /* ignore storage error */ }
      }
      if (goalsData !== null) {
        setGoals(goalsData);
        try { localStorage.setItem('mcw-goals', JSON.stringify(goalsData)); } catch { /* ignore storage error */ }
      }
      if (budgetsData !== null) {
        setBudgets(budgetsData);
        try { localStorage.setItem('mcw-budgets', JSON.stringify(budgetsData)); } catch { /* ignore storage error */ }
      }
      if (accountsData !== null) {
        setAccounts(accountsData);
        try { localStorage.setItem('mcw-accounts', JSON.stringify(accountsData)); } catch { /* ignore storage error */ }
      }
      if (subsData !== null) {
        setSubscriptions(subsData);
        try { localStorage.setItem('mcw-subscriptions', JSON.stringify(subsData)); } catch { /* ignore storage error */ }
      }
      if (eventsData !== null) setEvents(eventsData);

      if (failedResources.length >= 5) {
        setGlobalError("Offline or syncing with server. Displaying cached data. Retrying in background...");
      } else if (txData === null && accountsData === null && (!transactions.length || !accounts.length)) {
        setGlobalError("Unable to connect to live services. Retrying in background...");
      } else if (Number.isFinite(txData?.totalCount) && txData.totalCount > 10000) {
        setGlobalError(`This account contains ${txData.totalCount.toLocaleString()} transaction records. Only the latest 10,000 are loaded; totals and reports may be incomplete.`);
      } else {
        if (failedResources.length > 0) {
          console.warn(`[Coinwise Sync] Secondary resources pending: ${failedResources.join(', ')}`);
        }
        setGlobalError(null);
      }

      if (me?.theme !== resolvedTheme) {
        api.updateSettings(activeId, { theme: resolvedTheme }).catch(() => { });
      }
      setTheme(resolvedTheme);
      document.documentElement.setAttribute('data-theme', resolveEffectiveTheme(resolvedTheme));
      localStorage.setItem('mcw-theme', resolvedTheme);
    } catch (err) {
      if (getStoredToken() !== activeToken) return;
      console.error('Error loading data:', err);
      if (err.response?.status === 401 || err.response?.status === 404) {
        logout();
      } else {
        // If we have a cached user, avoid popping up a blocking error on cold-start
        if (!userRef.current && !getStoredUser()) {
          setGlobalError(tRef.current?.('sync_error') || "Failed to synchronize live data. Retrying in background...");
        } else {
          console.warn('Background sync failed to refresh data:', err?.message || err);
        }
      }
      } finally {
        if (getStoredToken() === activeToken) {
          setIsInitialAuthLoad(false);
          setIsBackgroundSyncing(false);
        }
        if (inFlightFetchRef.current?.promise === currentPromise) {
          inFlightFetchRef.current = null;
        }
      }
    };

    currentPromise = executeFetch();
    inFlightFetchRef.current = { token: activeToken, promise: currentPromise };
    return currentPromise;
  }, [token, logout]);

  const clearDisplayedCollections = useCallback(() => {
    clearStoredCollections();
    setAllUsers([]);
    setTransactions([]);
    setGoals([]);
    setBudgets([]);
    setAccounts([]);
    setSubscriptions([]);
    setEvents([]);
  }, []);

  const login = useCallback(async (newToken, userData, rememberMe = true) => {
    clearDisplayedCollections();
    localStorage.removeItem('mcw-token');
    sessionStorage.removeItem('mcw-token');
    localStorage.removeItem('mcw-user');
    sessionStorage.removeItem('mcw-user');
    const storage = rememberMe ? localStorage : sessionStorage;
    storage.setItem('mcw-token', newToken);
    if (userData) {
      storage.setItem('mcw-user', JSON.stringify(userData));
      userRef.current = userData;
      setUser(userData);
      setIsInitialAuthLoad(false);
    }
    setToken(newToken);
    lastFetchedTokenRef.current = newToken;
    fetchData(newToken, userData);
  }, [fetchData, clearDisplayedCollections]);

  useEffect(() => {
    if (token && lastFetchedTokenRef.current === token) return;
    if (token) lastFetchedTokenRef.current = token;
    fetchData();
  }, [token, fetchData]);

  const applyBalance = useCallback((balance) => {
    if (balance === undefined || balance === null) return;
    setUser(prev => prev ? { ...prev, balance: Number(balance) } : prev);
  }, []);

  const syncAccountsSilently = useCallback(async () => {
    const activeId = userRef.current?.id || userRef.current?._id;
    if (!activeId) return;
    try {
      const refreshedAccounts = await api.getAccounts(activeId);
      if (Array.isArray(refreshedAccounts)) setAccounts(refreshedAccounts);
    } catch { /* best effort */ }
  }, []);

  const addTransaction = useCallback(async (tx) => {
    const result = await api.addTransaction({ ...tx, user_id: userRef.current?.id || userRef.current?._id });
    if (result?.transaction) {
      setTransactions(prev => {
        const next = [result.transaction, ...prev];
        try { localStorage.setItem('mcw-transactions', JSON.stringify(next)); } catch { /* ignore storage error */ }
        return next;
      });
    } else {
      await fetchData().catch(() => {});
    }
    applyBalance(result?.balance);
    syncAccountsSilently();
    return result;
  }, [applyBalance, syncAccountsSilently, fetchData]);

  const deleteTransaction = useCallback(async (id) => {
    const result = await api.deleteTransaction(id);
    setTransactions(prev => {
      const next = prev.filter(tx => tx.id !== id && tx._id !== id);
      try { localStorage.setItem('mcw-transactions', JSON.stringify(next)); } catch { /* ignore storage error */ }
      return next;
    });
    applyBalance(result?.balance);
    syncAccountsSilently();
    return result;
  }, [applyBalance, syncAccountsSilently]);

  const editTransaction = useCallback(async (id, data) => {
    const result = await api.editTransaction(id, data);
    if (result?.transaction) {
      setTransactions(prev => {
        const next = prev.map(tx => (tx.id === id || tx._id === id) ? result.transaction : tx);
        try { localStorage.setItem('mcw-transactions', JSON.stringify(next)); } catch { /* ignore storage error */ }
        return next;
      });
    } else {
      await fetchData().catch(() => {});
    }
    applyBalance(result?.balance);
    syncAccountsSilently();
    return result;
  }, [applyBalance, syncAccountsSilently, fetchData]);

  const resetAccount = useCallback(async (explicitUserId) => {
    const targetId = explicitUserId || userRef.current?.id || userRef.current?._id;
    if (!targetId) throw new Error('No user ID found for reset.');
    await api.resetAccount(targetId);
  }, []);

  const createUser = useCallback(async (data, { autoSwitch = true } = {}) => {
    const originalToken = getStoredToken();
    const result = await api.createUser(data);
    if (getStoredToken() !== originalToken) throw new Error('Your session changed. Please try again.');
    if (autoSwitch && result?.token && result?.user) {
      const curUser = userRef.current;
      if (curUser) {
        const prevSessionData = {
          id: curUser.id || curUser._id,
          username: curUser.username,
          last_name: curUser.last_name || '',
          profile_avatar: curUser.profile_avatar,
          profile_color: curUser.profile_color,
          email: curUser.email,
          switchedAt: Date.now(),
        };
        sessionStorage.setItem('mcw-previous-session', JSON.stringify(prevSessionData));
        setPreviousSession(prevSessionData);
      }

      const usedSessionStorage = !!sessionStorage.getItem('mcw-token');
      clearDisplayedCollections();
      localStorage.removeItem('mcw-token');
      sessionStorage.removeItem('mcw-token');
      localStorage.removeItem('mcw-user');
      sessionStorage.removeItem('mcw-user');
      const storage = usedSessionStorage ? sessionStorage : localStorage;
      storage.setItem('mcw-token', result.token);
      storage.setItem('mcw-user', JSON.stringify(result.user));
      userRef.current = result.user;
      setUser(result.user);
      setToken(result.token);
      await fetchData(result.token, result.user);
    } else {
      await fetchData();
    }
    return result;
  }, [fetchData, clearDisplayedCollections]);

  const switchUser = useCallback(async (userId, password) => {
    try {
      setIsBackgroundSyncing(true);
      const originalToken = getStoredToken();
      const curSession = previousSessionRef.current;
      const curUser = userRef.current;
      const response = await api.switchUser(userId, password);
      if (getStoredToken() !== originalToken) throw new Error('Your session changed. Please try again.');
      if (response && response.token) {
        // Update the return target only after the server accepts the switch.
        if (curSession && String(curSession.id) === String(userId)) {
          sessionStorage.removeItem('mcw-previous-session');
          setPreviousSession(null);
        } else if (curUser) {
          const prevSessionData = {
            id: curUser.id || curUser._id,
            username: curUser.username,
            last_name: curUser.last_name || '',
            profile_avatar: curUser.profile_avatar,
            profile_color: curUser.profile_color,
            email: curUser.email,
            switchedAt: Date.now(),
          };
          sessionStorage.setItem('mcw-previous-session', JSON.stringify(prevSessionData));
          setPreviousSession(prevSessionData);
        }
        // Preserve the original storage type (respects the "remember me" login preference)
        const usedSessionStorage = !!sessionStorage.getItem('mcw-token');
        clearDisplayedCollections();
        localStorage.removeItem('mcw-token');
        sessionStorage.removeItem('mcw-token');
        localStorage.removeItem('mcw-user');
        sessionStorage.removeItem('mcw-user');
        const storage = usedSessionStorage ? sessionStorage : localStorage;
        storage.setItem('mcw-token', response.token);
        if (response.user) {
          storage.setItem('mcw-user', JSON.stringify(response.user));
          userRef.current = response.user;
          setUser(response.user);
        } else {
          localStorage.removeItem('mcw-user');
          sessionStorage.removeItem('mcw-user');
          userRef.current = null;
          setUser(null);
        }
        setToken(response.token);
        await fetchData(response.token, response.user);
        return response;
      }
    } catch (error) {
      console.error('Switch user failed:', error);
      throw error;
    } finally {
      setIsBackgroundSyncing(false);
      setIsInitialAuthLoad(false);
    }
  }, [fetchData, clearDisplayedCollections]);

  const revertSession = useCallback(async () => {
    if (!previousSessionRef.current?.id) return;
    return await switchUser(previousSessionRef.current.id);
  }, [switchUser]);

  const currency = user?.currency || 'INR';
  const currencyInfo = CURRENCIES[currency] || CURRENCIES.INR;
  const fmt = useCallback((amount) => formatCurrency(amount, currency, lang), [currency, lang]);

  const alerts = useMemo(() => generateAlerts(transactions, user, goals), [transactions, user, goals]);
  const insights = useMemo(() => getSpendingInsights(transactions, fmt), [transactions, fmt]);

  // Memoized State Context (data and status)
  const stateValue = useMemo(() => ({
    user,
    allUsers,
    transactions,
    theme,
    lang,
    token,
    alerts,
    insights,
    deferredPrompt,
    goals,
    budgets,
    accounts,
    subscriptions,
    events,
    isInitialAuthLoad,
    isBackgroundSyncing,
    globalError,
    loading: isInitialAuthLoad || isBackgroundSyncing,
    USER_ID: user?.id || user?._id,
    currency,
    currencyInfo,
    previousSession,
    fmt,
  }), [
    user, allUsers, transactions, theme, lang, token,
    alerts, insights, deferredPrompt, goals, budgets,
    accounts, subscriptions, events, isInitialAuthLoad,
    isBackgroundSyncing, globalError, currency, currencyInfo, previousSession,
    fmt,
  ]);

  // Memoized Actions Context (functions only - stable references)
  const actionsValue = useMemo(() => ({
    toggleTheme,
    setThemeDirect,
    setLanguage,
    t,
    login,
    logout,
    updateUser,
    fetchTransactions: fetchData,
    refetch: fetchData,
    addTransaction,
    deleteTransaction,
    editTransaction,
    updateTransaction: editTransaction,
    resetAccount,
    createUser,
    switchUser,
    revertSession,
    fmt,
    installPWA,
    clearGlobalError: () => setGlobalError(null),
  }), [
    toggleTheme, setThemeDirect, setLanguage, t,
    login, logout, fetchData, addTransaction,
    deleteTransaction, editTransaction, resetAccount,
    createUser, switchUser, revertSession, fmt, installPWA
  ]);

  // Keep the entire application shell unified to prevent hook ordering mismatch
  return (
    <ErrorBoundary>
      {/* App-wide reduced-motion contract.
          `reducedMotion="user"` makes Framer Motion honour the OS
          `prefers-reduced-motion` setting for every descendant animation.
          CSS `!important` overrides cannot reach the inline styles Framer
          writes, so without this wrapper the CSS-only reduced-motion blocks
          leave ~180 Framer animations unaffected.
          AppLayout.jsx previously claimed this wrapper already existed; it did
          not, which made that file's reduced-motion assumptions false. */}
      <MotionConfig reducedMotion="user">
      <I18nextProvider i18n={i18n}>
        <AppStateContext.Provider value={stateValue}>
          <AppActionsContext.Provider value={actionsValue}>
            <ToastProvider>
              {isInitialAuthLoad ? (
                <Loader fullScreen mode={token ? "auth" : "inline"} />
              ) : (
                <Router>
                  <ScrollToTop />
                  <CookieBanner />
                  <Suspense fallback={<Loader />}>
                    <Routes>
                      <Route path="/welcome" element={<Landing />} />
                      <Route path="/landing" element={<Navigate to="/welcome" replace />} />
                      <Route path="/login" element={!user ? <Login /> : <Navigate to="/" replace />} />
                      <Route path="/signin" element={<Navigate to="/login" replace />} />
                      <Route path="/sign-in" element={<Navigate to="/login" replace />} />
                      <Route path="/register" element={!user ? <Register /> : <Navigate to="/" replace />} />
                      <Route path="/signup" element={<Navigate to="/register" replace />} />
                      <Route path="/sign-up" element={<Navigate to="/register" replace />} />
                      <Route path="/forgot-password" element={!user ? <ForgotPassword /> : <Navigate to="/" replace />} />
                      <Route path="/reset-password" element={!user ? <ResetPassword /> : <Navigate to="/" replace />} />
                      <Route path="/verify-email" element={<VerifyEmail />} />
                      <Route path="/terms" element={<Terms />} />
                      <Route path="/privacy" element={<Privacy />} />
                      <Route path="/404" element={<NotFound />} />
                      {!user && !token && <Route path="/" element={<Landing />} />}
                      <Route path="/*" element={
                        <ProtectedRoute>
                          <AppLayout>
                            <AppRoutes />
                          </AppLayout>
                        </ProtectedRoute>
                      } />
                    </Routes>
                  </Suspense>
                </Router>
              )}
            </ToastProvider>
          </AppActionsContext.Provider>
        </AppStateContext.Provider>
      </I18nextProvider>
      </MotionConfig>
    </ErrorBoundary>
  );
}

