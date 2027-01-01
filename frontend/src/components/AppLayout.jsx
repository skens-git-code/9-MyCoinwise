/* —————————————————————————————————————
 * App Layout
 * Root layout that wraps every page with the app shell:
 *   - Error boundary
 *   - Desktop sidebar / mobile bottom dock + drawer
 *   - Top header (search, converter, AI, theme, alerts, profile)
 *   - Route transition container
 *   - Overlay surfaces (Command Palette, Shortcuts, Help, Onboarding,
 *     Transaction form, Currency converter, Alerts center, AI panel)
 *
 * Key behaviors:
 *   - Responsive layout driven by useMediaQuery (no resize debouncing).
 *   - Keyboard shortcuts: Ctrl/Cmd+K (search), ? (shortcuts), Ctrl/Cmd+B
 *     (sidebar), Escape (closes topmost overlay only).
 *   - Focus trap and Escape handling for modal overlays.
 *   - Online/offline/sync status surfaced in the header.
 *   - Optimistic balance = starting balance + net of live transactions.
 * ————————————————————————————————————— */

import React, { useState, useMemo, useCallback, useEffect, useRef, Suspense, lazy } from 'react';
import '../styles/authenticated.scss';
import { NavLink, useLocation, useNavigate, Outlet } from 'react-router-dom';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import throttle from 'lodash.throttle';
// [OPTIMIZATION: Removed external 'react-responsive' dependency in favor of native window.matchMedia hook]
// import { useMediaQuery } from 'react-responsive';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useFocusTrap } from '../hooks/useFocusTrap';
import {
  LayoutDashboard, ArrowLeftRight, BarChart3, Target, Activity, Briefcase,
  Settings, ChevronRight,
  Bell, AlertCircle, RefreshCw, LogOut, Sparkles, Calendar as CalendarIcon,
  Menu, X, Zap, Search, Keyboard, User, Users, Sun, Moon, Check,
  HelpCircle, ExternalLink, Languages, Coins, Info, PieChart, Repeat, Landmark, Calculator as CalculatorIcon, ReceiptText,
  Home as HomeIcon, Cloud, FileCheck, MoreVertical
} from 'lucide-react';
import { useAppState, useAppActions } from '../contexts/AppContext';
import { CURRENCIES } from '../services/api';
import { LANGUAGES } from '../services/i18n';
import Breadcrumbs from './Breadcrumbs';
import Footer from './Footer';
import DOMPurify from 'dompurify';
import QuantumRuntime from '../services/quantumRuntime';
import { CoinwiseMark } from './CoinwiseBrand';
import NavigationProgressBar from './NavigationProgressBar';
import { preloadRoute, getPrefetchHandlers } from '../utils/routePrefetch';
import { notificationManager } from '../utils/notificationManager';
import { useToast } from './ToastProvider';

const CurrencyConverter = lazy(() => import('./CurrencyConverter'));
const AlertsCenter = lazy(() => import('./AlertsCenter'));
const AIChat = lazy(() => import('./AIChat'));
const CommandPalette = lazy(() => import('./CommandPalette'));
const KeyboardShortcutsModal = lazy(() => import('./KeyboardShortcutsModal'));
const HelpModal = lazy(() => import('./HelpModal'));
const OnboardingTour = lazy(() => import('./OnboardingTour'));
const TransactionForm = lazy(() => import('./TransactionForm'));


/* ==============================
 * 1. Constants & Configuration
 * ============================== */

// ── Desktop sidebar navigation items ──
const NAV_ITEMS = [
  { to: '/', icon: HomeIcon, labelKey: 'dashboard' },
  { to: '/transactions', icon: ArrowLeftRight, labelKey: 'transactions' },
  { to: '/calendar', icon: CalendarIcon, labelKey: 'calendar' },
  { to: '/analytics', icon: BarChart3, labelKey: 'analytics' },
  { to: '/calculator', icon: CalculatorIcon, labelKey: 'calculator' },
  { to: '/tax', icon: ReceiptText, labelKey: 'tax' },
  { to: '/reports', icon: FileCheck, labelKey: 'reports' },
  { to: '/accounts', icon: Landmark, labelKey: 'accounts' },
  { to: '/budgets', icon: PieChart, labelKey: 'budgets' },
  { to: '/goals', icon: Target, labelKey: 'goals' },
  { to: '/subscriptions', icon: Repeat, labelKey: 'subscriptions' },
  { to: '/cashflow', icon: Activity, labelKey: 'cashflow' },
  { to: '/wealth', icon: Briefcase, labelKey: 'wealth' },
  { to: '/about', icon: Info, labelKey: 'about' },
];

// Mobile dock keeps the high-frequency calendar discoverable; long-term goals
// remain available in More alongside the rest of the workspace.
const MOBILE_NAV_ITEMS = [
  { to: '/', icon: HomeIcon, labelKey: 'dashboard', mobileLabel: 'Home' },
  { to: '/transactions', icon: ArrowLeftRight, labelKey: 'transactions', mobileLabel: 'Txns' },
  { to: '/calendar', icon: CalendarIcon, labelKey: 'calendar', mobileLabel: 'Calendar' },
  { to: '/analytics', icon: BarChart3, labelKey: 'analytics', mobileLabel: 'Analytics' },
];

// ── Rules for how user names are displayed ──
const USER_DISPLAY_RULES = {
  randomIdPattern: /^[0-9a-f]{24}$/i,
  defaultDisplayName: 'friend',
  excludedIds: new Set(['23e23']),
  maxDisplayNameLength: 50
};

// ── Responsive breakpoints (px) ──
const BREAKPOINTS = {
  mobile: 768,
  tablet: 1024,
  desktop: 1280
};

// ── Shared animation durations (seconds) ──
const ANIMATION_DURATIONS = {
  fast: 0.1,
  normal: 0.2,
  slow: 0.35
};

// ── localStorage key for the sync toggle ──
const SYNC_STORAGE_KEY = 'mcw-sync-enabled';

// Fallback labels for the page title. Keys must match `labelKey`
// values in NAV_ITEMS plus any aux routes (e.g. 'settings').
const PAGE_TITLE_FALLBACKS = {
  dashboard: 'Dashboard',
  transactions: 'Transactions',
  calendar: 'Calendar',
  analytics: 'Analytics',
  calculator: 'Calculator',
  tax: 'Tax Center',
  reports: 'Statements & Reports',
  accounts: 'Accounts',
  budgets: 'Budgets',
  goals: 'Savings Goals',
  subscriptions: 'Subscriptions',
  cashflow: 'Forecasting',
  wealth: 'Wealth Management',
  about: 'About',
  settings: 'Settings',
};

/* ==============================
 * 2. Utility Functions
 * ============================== */

// ── Return a valid hex color, or the fallback when invalid ──
const validateColorHex = (color) => {
  return /^#[0-9A-F]{6}$/i.test(color) ? color : '#059669';
};

// ── Sanitize a user-supplied display name ──
// Trims, caps length, and strips all HTML via DOMPurify.
const sanitizeUserInput = (input) => {
  if (!input) return null;
  if (typeof input === 'string') {
    const trimmed = input.trim().slice(0, USER_DISPLAY_RULES.maxDisplayNameLength);
    return DOMPurify.sanitize(trimmed, {
      ALLOWED_TAGS: [],
      ALLOWED_ATTR: [],
      KEEP_CONTENT: true
    });
  }
  return null;
};

// ── Map app language codes to BCP-47 locales ──
const LOCALE_MAP = {
  en: 'en-US', hi: 'hi-IN', mr: 'mr-IN', bgc: 'hi-IN', kn: 'kn-IN',
};

// ── Format a balance with the currency symbol and locale ──
const formatBalance = (balance, currencySymbol = '$', langOrLocale = 'en-US') => {
  const numBalance = Number(balance);
  if (!Number.isFinite(numBalance)) return `${currencySymbol}0.00`;
  const locale = LOCALE_MAP[langOrLocale] || langOrLocale ||
    (typeof navigator !== 'undefined' ? navigator.language : 'en-US');
  return `${currencySymbol}${numBalance.toLocaleString(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  })}`;
};


// ── Read the stored sync preference (default: enabled) ──
const getStoredSyncEnabled = () => {
  if (typeof window === 'undefined') return true;
  try {
    const storedValue = window.localStorage.getItem(SYNC_STORAGE_KEY);
    return storedValue === null ? true : storedValue !== 'false';
  } catch {
    return true;
  }
};

/* ==============================
 * 3. Inline Styles (for ErrorBoundary)
 * ============================== */
// [FIX #13] Moved styles ABOVE the ErrorBoundary class so the
// dependency is declared before use. Behaviorally identical, but
// no longer relies on hoisting order.
const styles = {
  // ── Fallback screen shown by ErrorBoundary ──
  errorFallback: {
    padding: '40px 20px',
    textAlign: 'center',
    minHeight: '100dvh',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#f9fafb'
  },
  errorIcon: {
    marginBottom: '20px',
    color: '#dc2626'
  },
  errorTitle: {
    fontSize: '24px',
    fontWeight: '600',
    marginBottom: '12px',
    color: '#111827'
  },
  errorMessage: {
    fontSize: '16px',
    color: '#6b7280',
    marginBottom: '24px',
    maxWidth: '400px'
  },
  errorActions: {
    display: 'flex',
    gap: '12px'
  },
  errorButton: {
    padding: '10px 20px',
    backgroundColor: '#059669',
    color: 'white',
    border: 'none',
    borderRadius: '8px',
    cursor: 'pointer',
    fontSize: '14px',
    fontWeight: '500',
    display: 'flex',
    alignItems: 'center',
    transition: 'transform 0.2s ease'
  },
  // [FIX #18] Removed: errorToast, toastClose, loadingContainer,
  // userTrigger, waveEmoji, avatarButton — none are referenced anywhere.
};

/* ==============================
 * 4. Custom Hooks
 * ============================== */

// ── Tracks which dropdown is open; toggles one at a time ──
const useDropdownManager = () => {
  const [activeDropdown, setActiveDropdown] = useState(null);
  const toggleDropdown = useCallback((name) => {
    setActiveDropdown(prev => (prev === name ? null : name));
  }, []);
  const closeAll = useCallback(() => setActiveDropdown(null), []);
  return { activeDropdown, toggleDropdown, closeAll };
};

// ── Derives the display name, avatar, role, and color from the user ──
const useUserDisplay = (user, t) => {
  return useMemo(() => {
    // ── Guest fallback ──
    if (!user) {
      return {
        displayName: t?.('guest') || 'Guest',
        avatar: '👤',
        avatarColor: '#6B7280',
        rawName: null,
        isBase64Avatar: false,
        role: t?.('role_trader') || 'Trader'
      };
    }

    // ── Combine first name and surname without duplicating ──
    const firstName = String(user?.username || user?.name || '').replace(/_/g, ' ').trim();
    const surname = String(user?.last_name || user?.surname || '').replace(/_/g, ' ').trim();
    const hasSurnameAlready = surname && firstName.toLocaleLowerCase().endsWith(surname.toLocaleLowerCase());
    const rawName = [firstName, surname && !hasSurnameAlready ? surname : '']
      .filter(Boolean)
      .join(' ');
    const sanitizedRawName = sanitizeUserInput(rawName);
    const isValidDisplayName = sanitizedRawName &&
      !USER_DISPLAY_RULES.randomIdPattern.test(sanitizedRawName) &&
      !USER_DISPLAY_RULES.excludedIds.has(sanitizedRawName);

    const fullDisplayName = isValidDisplayName ? sanitizedRawName : USER_DISPLAY_RULES.defaultDisplayName;

    // ── Avatar: emoji or image URL ──
    const avatarStr = String(user?.profile_avatar || fullDisplayName.charAt(0).toUpperCase()).trim();
    const isImageAvatar = /^(?:data:image\/|blob:|https?:\/\/|\/(?!\/))/i.test(avatarStr);

    // ── Role localization ──
    const rawRole = sanitizeUserInput(user?.profession || user?.role) || 'Trader';
    const lowerRole = rawRole.toLowerCase().trim();
    let localizedRole = rawRole;
    if (lowerRole === 'student') localizedRole = t?.('role_student') || 'Student';
    else if (lowerRole === 'trader') localizedRole = t?.('role_trader') || 'Trader';
    else if (lowerRole === 'freelancer') localizedRole = t?.('role_freelancer') || 'Freelancer';
    else if (lowerRole === 'professional') localizedRole = t?.('role_professional') || 'Professional';
    else if (lowerRole === 'engineer') localizedRole = t?.('role_engineer') || 'Engineer';
    else if (lowerRole === 'consultant') localizedRole = t?.('role_consultant') || 'Consultant';

    return {
      displayName: fullDisplayName,
      firstName: fullDisplayName.split(' ')[0] || fullDisplayName,
      avatar: avatarStr,
      avatarColor: validateColorHex(user?.profile_color),
      rawName: sanitizedRawName,
      isBase64Avatar: isImageAvatar,
      role: localizedRole
    };
  }, [user, t]);
};


// ── Sidebar open state + device type via live media queries ──
// Remembers the desktop preference so the sidebar returns to the
// same state when resizing back up from mobile.
const useResponsiveSidebar = (initialState = true) => {
  const isMobile = useMediaQuery(`(max-width: ${BREAKPOINTS.mobile - 1}px)`);
  const isTablet = useMediaQuery(`(min-width: ${BREAKPOINTS.mobile}px) and (max-width: ${BREAKPOINTS.tablet}px)`);
  const deviceType = isMobile ? 'mobile' : isTablet ? 'tablet' : 'desktop';

  const [desktopPreference, setDesktopPreference] = useState(initialState);
  const sidebarOpen = deviceType === 'mobile' ? false : desktopPreference;

  const setSidebarOpenWithMemory = useCallback((value) => {
    setDesktopPreference((prev) => {
      const next = typeof value === 'function' ? value(prev) : value;
      return next;
    });
  }, []);

  return { sidebarOpen, setSidebarOpen: setSidebarOpenWithMemory, deviceType };
};

// ── Close the active dropdown on outside click or Escape ──
const useClickOutside = (activeDropdown, onClose) => {
  useEffect(() => {
    if (!activeDropdown) return undefined;

    const handleClickOutside = (event) => {
      if (!event.target.closest('.dropdown-container')) {
        onClose();
      }
    };

    const handleEscapeKey = (event) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    const timer = setTimeout(() => {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('touchstart', handleClickOutside, { passive: true });
      document.addEventListener('keydown', handleEscapeKey);
    }, 0);

    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('touchstart', handleClickOutside);
      document.removeEventListener('keydown', handleEscapeKey);
    };
  }, [activeDropdown, onClose]);
};

/* ==============================
 * 5. Error Boundary Component
 * ============================== */

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      errorInfo: null,
      retryCount: 0
    };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    console.error('Layout Error:', error, errorInfo);
    this.setState({ errorInfo });

    if (window.errorTrackingService) {
      window.errorTrackingService.captureException(error, {
        extra: errorInfo,
        component: 'AppLayout'
      });
    }
  }

  // ── Reset error state gracefully without full browser reload ──
  handleReset = () => {
    this.setState({
      hasError: false,
      error: null,
      errorInfo: null,
      retryCount: 0
    });
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="error-fallback" style={styles.errorFallback}>
          <AlertCircle size={48} style={styles.errorIcon} />
          <h2 style={styles.errorTitle}>Something went wrong</h2>
          <p style={styles.errorMessage}>
            {this.state.error?.message || 'An unexpected error occurred'}
          </p>
          <div style={styles.errorActions}>
            <button
              type="button"
              onClick={this.handleReset}
              style={styles.errorButton}
            >
              <RefreshCw size={16} style={{ marginRight: '8px' }} />
              {this.state.retryCount < 3 ? 'Try Again' : 'Refresh Page'}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

// [FIX #9] Removed the dead LanguageDropdown component.
// It was defined but never rendered anywhere in this file or imported
// by any other module. Language switching lives in the profile dropdown.

/* ==============================
 * 6. Main Component
 * ============================== */

export default function AppLayout({ children }) {
  const { showToast } = useToast();
  const stateData = useAppState() || {};
  const actionData = useAppActions() || {};
  const contextData = { ...stateData, ...actionData };
  const {
    user, theme, toggleTheme, currencyInfo, alerts = [], transactions = [],
    accounts = [], addTransaction, t, lang, setLanguage, logout, fmt, refetch, isBackgroundSyncing,
    globalError, clearGlobalError
  } = contextData;

  // ── Overlay visibility state ──
  const [showConverter, setShowConverter] = useState(false);
  const [showAlerts, setShowAlerts] = useState(false);
  const [isAIOpen, setIsAIOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showCmdPalette, setShowCmdPalette] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [showOnboardingTour, setShowOnboardingTour] = useState(false);
  const [showAddTx, setShowAddTx] = useState(false);
  const [addTxInstanceKey, setAddTxInstanceKey] = useState(0);
  const [readAlertIds, setReadAlertIds] = useState(() => notificationManager.getReadIds());
  const [archivedAlertIds, setArchivedAlertIds] = useState(() => notificationManager.getArchivedIds());
  const [notifMode, setNotifMode] = useState(() => notificationManager.getMode());
  const notificationUserId = String(user?.id || user?._id || 'anonymous');

  useEffect(() => {
    notificationManager.setUserScope(notificationUserId);
    const syncNotificationState = () => {
      setReadAlertIds(notificationManager.getReadIds());
      setArchivedAlertIds(notificationManager.getArchivedIds());
      setNotifMode(notificationManager.getMode());
    };
    syncNotificationState();
    return notificationManager.subscribe(syncNotificationState);
  }, [notificationUserId]);

  // ── Shared hooks ──
  const { activeDropdown, toggleDropdown, closeAll } = useDropdownManager();
  const { sidebarOpen, setSidebarOpen, deviceType } = useResponsiveSidebar(true);

  // ── First-visit onboarding ──
  useEffect(() => {
    let timer;
    const scheduleTour = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!localStorage.getItem('mcw-onboarding-completed') && !document.querySelector('.cookie-consent-banner')) {
          setShowOnboardingTour(true);
        }
      }, 1200);
    };
    scheduleTour();
    window.addEventListener('cookie-consent-changed', scheduleTour);
    window.addEventListener('cookie-notice-dismissed', scheduleTour);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('cookie-consent-changed', scheduleTour);
      window.removeEventListener('cookie-notice-dismissed', scheduleTour);
    };
  }, []);

  // ── Progressive Background Route & Modal Preloader during Idle ──
  // Pre-caches remaining route chunks during browser idle periods so that tab
  // switching and modal launches feel instant with 0ms delay and no skeleton flicker.
  useEffect(() => {
    const idleCallback = typeof window !== 'undefined' && window.requestIdleCallback
      ? window.requestIdleCallback
      : (cb) => setTimeout(cb, 1000);

    const idleId = idleCallback(() => {
      const priorityModules = [
        () => import('../pages/Transactions'),
        () => import('../pages/Analytics'),
        () => import('../pages/Budgets'),
        () => import('../pages/Calendar'),
        () => import('../pages/Accounts'),
        () => import('../pages/Goals'),
        () => import('../pages/Cashflow'),
        () => import('../pages/Wealth'),
        () => import('../pages/Subscriptions'),
        () => import('../pages/Calculator'),
        () => import('../pages/Tax'),
        () => import('../pages/SettingsPage'),
        () => import('../pages/About'),
        () => import('./TransactionForm'),
        () => import('./CommandPalette'),
        () => import('./CurrencyConverter'),
      ];

      // Stagger background imports across idle ticks (100ms intervals) so main thread stays at 60 FPS
      priorityModules.forEach((loader, index) => {
        setTimeout(() => {
          loader().catch(() => {});
        }, index * 100);
      });
    });

    return () => {
      if (typeof window !== 'undefined' && window.cancelIdleCallback) {
        window.cancelIdleCallback(idleId);
      }
    };
  }, []);

  const location = useLocation();
  const navigate = useNavigate();

  // Close the mobile drawer and any active dropdowns whenever the route changes.
  const prevPathRef = useRef(location.pathname);
  useEffect(() => {
    if (prevPathRef.current !== location.pathname) {
      prevPathRef.current = location.pathname;
      setDrawerOpen(false);
      closeAll();
    }
  }, [location.pathname, closeAll]);

  // Lock body scroll while the mobile drawer is open.
  useEffect(() => {
    if (!drawerOpen || typeof document === 'undefined') return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [drawerOpen]);

  // ── Derived user display info; close dropdowns on outside click ──
  const userInfo = useUserDisplay(user, t);
  useClickOutside(activeDropdown, closeAll);

  // ── One-time setup: start QuantumRuntime with full unmount cleanup ──
  useEffect(() => {
    const runtime = QuantumRuntime?.create?.(document);
    return () => {
      runtime?.destroy?.();
    };
  }, []);

  // ── Active alerts = alerts minus archived ──
  const activeAlerts = useMemo(() => {
    const safeAlerts = Array.isArray(alerts) ? alerts : [];
    return safeAlerts.filter(a => a && !archivedAlertIds.has(String(a.id || a.title)));
  }, [alerts, archivedAlertIds]);

  // ── Urgent count (unread danger + warning, respecting silent mode) ──
  const urgentAlertsCount = useMemo(
    () => {
      if (notifMode === 'silent') return 0;
      return activeAlerts.filter(a => {
        const isUrgent = a.type === 'danger' || a.type === 'warning';
        const isUnread = !readAlertIds.has(String(a.id || a.title));
        return isUrgent && isUnread;
      }).length;
    },
    [activeAlerts, readAlertIds, notifMode]
  );

  const totalUnreadCount = useMemo(() => {
    return activeAlerts.filter(a => !readAlertIds.has(String(a.id || a.title))).length;
  }, [activeAlerts, readAlertIds]);

  // ── Mark single alert as dismissed/archived ──
  const handleDismissAlert = useCallback((id) => {
    notificationManager.archive(id);
  }, []);

  // ── Mark every active alert as dismissed/archived ──
  const handleDismissAllAlerts = useCallback(() => {
    const allIds = activeAlerts.map(a => a?.id || a?.title).filter(Boolean);
    notificationManager.archiveAll(allIds);
  }, [activeAlerts]);

  // ── Mark every active alert as read ──
  const handleMarkAllAlertsRead = useCallback(() => {
    const allIds = activeAlerts.map(a => a?.id || a?.title).filter(Boolean);
    notificationManager.markAllAsRead(allIds);
  }, [activeAlerts]);

  // [FIX #7] pageTitleKey is now derived from NAV_ITEMS so it can
  // never drift out of sync when routes are added or removed.
  const pageTitleKey = useMemo(() => {
    const map = { '/settings': 'settings' };
    NAV_ITEMS.forEach((item) => { map[item.to] = item.labelKey; });
    return map;
  }, []);

  // ── Localized page title ──
  const pageTitle = useMemo(() => {
    const key = pageTitleKey[location.pathname] || 'dashboard';
    const translated = t?.(key);
    return (translated && translated !== key ? translated : PAGE_TITLE_FALLBACKS[key]) || 'Dashboard';
  }, [location.pathname, t, pageTitleKey]);

  // ── Income / expense / net / savings-rate summary ──
  const financialSummary = useMemo(() => {
    const safeTxs = Array.isArray(transactions) ? transactions : [];
    const liveTxs = safeTxs.filter(t => t && t.is_deleted !== true);
    const income = liveTxs
      .filter(t => t.type === 'income')
      .reduce((sum, t) => {
        const val = Number(t.amount);
        return sum + (Number.isFinite(val) ? val : 0);
      }, 0);
    const expense = liveTxs
      .filter(t => t.type === 'expense')
      .reduce((sum, t) => {
        const val = Number(t.amount);
        return sum + (Number.isFinite(val) ? val : 0);
      }, 0);
    const net = income - expense;
    const rate = income > 0 ? ((net / income) * 100).toFixed(0) : '0';
    return { income, expense, net, rate, count: liveTxs.length };
  }, [transactions]);

  // ── Sum of initial balances for liquid-type accounts ──
  const startingBalance = useMemo(() => {
    if (!Array.isArray(accounts) || accounts.length === 0) return 0;
    const liquidTypes = new Set(['bank', 'wallet', 'cash', 'credit_card', 'other']);
    return accounts
      .filter((a) => a && a.is_active !== false && liquidTypes.has(String(a.type || '').toLowerCase()))
      .reduce((sum, a) => {
        const bal = Number(a.initial_balance);
        return sum + (Number.isFinite(bal) ? bal : 0);
      }, 0);
  }, [accounts]);

  // ── Effective balance = base + net of live transactions (matches Dashboard canonical rawBalance) ──
  const totalBalance = useMemo(() => {
    const net = financialSummary?.net ?? 0;
    const base = Number(user?.startingBalance ?? (startingBalance > 0 ? startingBalance : 0));
    if ((financialSummary?.count ?? 0) > 0 || net !== 0) {
      return base + net;
    }
    return base || Number(user?.balance ?? 0);
  }, [user, startingBalance, financialSummary?.net, financialSummary?.count]);

  // ── Format the balance for display ──
  const formattedBalance = useMemo(() => {
    if (fmt) {
      return fmt(totalBalance);
    }
    return formatBalance(totalBalance, currencyInfo?.symbol, lang);
  }, [totalBalance, currencyInfo?.symbol, fmt, lang]);

  // ── Handlers ──
  const handleSidebarToggle = useCallback(() => {
    setSidebarOpen(prev => !prev);
  }, [setSidebarOpen]);

  // [FIX #12] Guard optional context methods with optional chaining.
  const handleLanguageChange = useCallback((newLang) => {
    setLanguage?.(newLang);
    closeAll();
  }, [setLanguage, closeAll]);

  const handleLogout = useCallback(() => {
    if (typeof logout === 'function') logout();
    navigate('/login', { replace: true });
  }, [logout, navigate]);

  const handleToggleTheme = useCallback(() => {
    if (typeof toggleTheme === 'function') toggleTheme();
  }, [toggleTheme]);

  const handleOpenConverter = useCallback(() => setShowConverter(true), []);
  const handleOpenAlerts = useCallback(() => {
    closeAll();
    setShowAlerts(true);
  }, [closeAll]);
  const handleOpenAI = useCallback(() => setIsAIOpen(true), []);
  const handleOpenDrawer = useCallback(() => setDrawerOpen(true), []);
  const handleCloseDrawer = useCallback(() => setDrawerOpen(false), []);
  const handleOpenCmdPalette = useCallback(() => setShowCmdPalette(true), []);
  const handleOpenShortcuts = useCallback(() => {
    closeAll();
    setShowShortcuts(true);
  }, [closeAll]);

  const handleOpenProfile = useCallback(() => {
    toggleDropdown('profile');
  }, [toggleDropdown]);

  const handleDrawerConverter = useCallback(() => {
    setDrawerOpen(false); setShowConverter(true);
  }, []);
  const handleDrawerAlerts = useCallback(() => {
    setDrawerOpen(false); setShowAlerts(true);
  }, []);
  const handleDrawerAI = useCallback(() => {
    setDrawerOpen(false); setIsAIOpen(true);
  }, []);

  // [FIX #2, #3, #4, #10] Rewritten keyboard handler:
  //   - Ctrl+K now respects `isInput` (no more hijack while typing).
  //   - Escape closes the topmost overlay ONLY (priority order).
  //   - Help and Onboarding modals are now closable via Escape.
  //   - Deps array covers every reactive value read by the handler.
  useEffect(() => {
    const handleKeyboardShortcuts = (event) => {
      const isInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);

      // Cmd/Ctrl + K to open Search — only when not typing in a field
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k' && !isInput) {
        event.preventDefault();
        setShowCmdPalette(prev => !prev);
        return;
      }

      // ? (Shift + /) for shortcuts modal when not in input
      if (event.key === '?' && !isInput && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        setShowShortcuts(prev => !prev);
        return;
      }

      // Ctrl/Cmd + B to toggle sidebar
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        handleSidebarToggle();
        return;
      }

      // Escape — close ONLY the topmost overlay. Order defines priority.
      if (event.key === 'Escape') {
        const stack = [
          [showCmdPalette, () => setShowCmdPalette(false)],
          [showShortcuts, () => setShowShortcuts(false)],
          [showHelpModal, () => setShowHelpModal(false)],
          [showOnboardingTour, () => setShowOnboardingTour(false)],
          [showAddTx, () => { setShowAddTx(false); setAddTxInstanceKey((k) => k + 1); }],
          [drawerOpen, () => setDrawerOpen(false)],
          [isAIOpen, () => setIsAIOpen(false)],
          [showAlerts, () => setShowAlerts(false)],
          [showConverter, () => setShowConverter(false)],
          [Boolean(activeDropdown), () => closeAll()],
        ];
        for (const [isOpen, closeFn] of stack) {
          if (isOpen) {
            event.preventDefault();
            closeFn();
            return;
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyboardShortcuts);
    return () => window.removeEventListener('keydown', handleKeyboardShortcuts);
  }, [
    handleSidebarToggle,
    showConverter, showAlerts, isAIOpen, drawerOpen,
    closeAll, showCmdPalette, showShortcuts, showHelpModal,
    showOnboardingTour, showAddTx, activeDropdown,
  ]);

  // [FIX #8] Wrap in try/catch so a failing mutation doesn't blow up
  // the whole ErrorBoundary. TransactionForm owns its own error UI.
  const handleAddTransactionSubmit = useCallback(async (txData) => {
    if (typeof addTransaction !== 'function') return;
    try {
      await addTransaction(txData);
      setShowAddTx(false);
      setAddTxInstanceKey((k) => k + 1);
      showToast('success', t?.('tx_added') || 'Transaction added.');
    } catch (err) {
      console.error('addTransaction failed:', err);
      throw err;
    }
  }, [addTransaction, showToast, t]);

  return (
    <ErrorBoundary>
      {/* App.jsx wraps the full tree in <MotionConfig reducedMotion="user">,
          so we deliberately do not nest a second one here. */}
      <div className="app-island-layout" data-theme={theme}>
        <NavigationProgressBar isActive={isBackgroundSyncing} />
        {/* ── Ambient background layers (Desktop only) ── */}
        <div className="portfolio-bg-layer" aria-hidden="true" />
        {deviceType === 'desktop' && (
          <div className="d3-ambient" aria-hidden="true">
            <div className="d3-ambient__grid" />
            <div className="d3-ambient__shard" />
            <div className="d3-ambient__shard" />
            <div className="d3-ambient__shard" />
          </div>
        )}

        {/* ── Desktop Sidebar (+ backdrop when open) ── */}
        {deviceType === 'desktop' && (
          <>
            <AnimatePresence>
              {sidebarOpen && (
                <motion.div
                  className="sidebar-backdrop-overlay"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={handleSidebarToggle}
                  aria-hidden="true"
                />
              )}
            </AnimatePresence>
            <DesktopSidebar
              sidebarOpen={sidebarOpen}
              onToggle={handleSidebarToggle}
              userInfo={userInfo}
              currencyInfo={currencyInfo}
              lang={lang}
              t={t}
              logout={handleLogout}
            />
          </>
        )}

        {/* ── Main Content ── */}
        <main className="island-main">
          <Header
            sidebarOpen={sidebarOpen}
            onToggleSidebar={handleSidebarToggle}
            pageTitle={pageTitle}
            userInfo={userInfo}
            activeDropdown={activeDropdown}
            onDropdownToggle={toggleDropdown}
            onCloseDropdowns={closeAll}
            onShowConverter={handleOpenConverter}
            onShowAlerts={handleOpenAlerts}
            onShowAI={handleOpenAI}
            urgentAlertsCount={urgentAlertsCount}
            totalUnreadCount={totalUnreadCount}
            readAlertIds={readAlertIds}
            formattedBalance={formattedBalance}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            lang={lang}
            t={t}
            onLanguageChange={handleLanguageChange}
            onOpenProfile={handleOpenProfile}
            onOpenCmdPalette={handleOpenCmdPalette}
            onOpenShortcuts={handleOpenShortcuts}
            onOpenHelp={() => setShowHelpModal(true)}
            onOpenTour={() => setShowOnboardingTour(true)}
            activeAlerts={activeAlerts}
            onDismissAllAlerts={handleDismissAllAlerts}
            onMarkAllAlertsRead={handleMarkAllAlertsRead}
            financialSummary={financialSummary}
            currencySymbol={currencyInfo?.symbol || '$'}
            logout={handleLogout}
            user={user}
            fmt={fmt}
            navigate={navigate}
            refetch={refetch}
            isBackgroundSyncing={isBackgroundSyncing}
          />

          {/* ── Global error banner ── */}
          {globalError && (
            <div className="sync-error-banner" role="alert">
              <div className="sync-error-copy">
                <AlertCircle size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
                <span>{globalError}</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                <button type="button" className="sync-error-retry" onClick={() => refetch?.()} disabled={isBackgroundSyncing}>
                  <RefreshCw size={14} aria-hidden="true" className={isBackgroundSyncing ? 'spin' : ''} />
                  {isBackgroundSyncing ? (t?.('loading') || 'Retrying…') : (t?.('retry') || 'Retry')}
                </button>
                {clearGlobalError && (
                  <button
                    type="button"
                    onClick={clearGlobalError}
                    aria-label="Dismiss alert"
                    className="sync-error-dismiss"
                  >
                    <X size={15} aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="island-content-wrapper">

            {/* ── Route transition: non-blocking GPU enter transition (no mode="wait" exit stall) ── */}
            <motion.div
              key={location.pathname}
              className="island-page"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{
                duration: 0.16,
                ease: [0.16, 1, 0.3, 1]
              }}
              style={{
                willChange: 'opacity, transform',
                backfaceVisibility: 'hidden',
                WebkitBackfaceVisibility: 'hidden'
              }}
            >
              <Breadcrumbs />
              {children || <Outlet />}
            </motion.div>
            <Footer />
          </div>
        </main>

        {/* ── Mobile bottom dock ── */}
        <MobileBottomNav
          t={t}
          onOpenDrawer={handleOpenDrawer}
        />

        {/* ── Mobile drawer overlay + panel ── */}
        <AnimatePresence>
          {drawerOpen && (
            <>
              <motion.div
                className="mobile-drawer-overlay"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.22 }}
                onClick={handleCloseDrawer}
                aria-hidden="true"
              />
              <MobileDrawer
                userInfo={userInfo}
                currencyInfo={currencyInfo}
                formattedBalance={formattedBalance}
                theme={theme}
                onToggleTheme={handleToggleTheme}
                lang={lang}
                onLanguageChange={handleLanguageChange}
                onShowConverter={handleDrawerConverter}
                onShowAlerts={handleDrawerAlerts}
                onShowAI={handleDrawerAI}
                urgentAlertsCount={urgentAlertsCount}
                logout={handleLogout}
                onClose={handleCloseDrawer}
                t={t}
              />
            </>
          )}
        </AnimatePresence>

        {/* ── Overlay surfaces (lazy loaded to prevent initial bundle bloat) ── */}
        <Suspense fallback={null}>
          <CommandPalette
            isOpen={showCmdPalette}
            onClose={() => setShowCmdPalette(false)}
          />

          <KeyboardShortcutsModal
            isOpen={showShortcuts}
            onClose={() => setShowShortcuts(false)}
          />

          <HelpModal
            isOpen={showHelpModal}
            onClose={() => setShowHelpModal(false)}
          />

          <OnboardingTour
            isOpen={showOnboardingTour}
            onClose={() => setShowOnboardingTour(false)}
          />

          <AnimatePresence mode="wait">
            {showAddTx && (
              <TransactionForm
                key={`tx-form-${addTxInstanceKey}`}
                onClose={() => { setShowAddTx(false); setAddTxInstanceKey((k) => k + 1); }}
                onSubmit={handleAddTransactionSubmit}
              />
            )}
            {showConverter && (
              <CurrencyConverter
                key="currency-converter"
                onClose={() => setShowConverter(false)}
              />
            )}
            {showAlerts && (
              <AlertsCenter
                key="alerts-center"
                alerts={alerts}
                onDismissOne={handleDismissAlert}
                onDismissAll={handleDismissAllAlerts}
                onClose={() => setShowAlerts(false)}
              />
            )}
            {isAIOpen && (
              <AIPanelOverlay
                key="ai-panel"
                onClose={() => setIsAIOpen(false)}
                t={t}
              />
            )}
          </AnimatePresence>
        </Suspense>
      </div>
    </ErrorBoundary>
  );
}

/* ==============================
 * 7. Sub-Components
 * ============================== */

// ── Desktop sidebar: brand, user card, nav items, footer ──
const DesktopSidebar = React.memo(({
  sidebarOpen, onToggle,
  userInfo, t, logout
}) => {
  const isOpen = sidebarOpen;

  return (
    <aside
      className={`island-sidebar glass ${isOpen ? 'open' : 'collapsed'}`}
      aria-label="Main navigation sidebar"
      aria-expanded={isOpen}
      id="desktop-navigation"
    >
      {/* ── Brand block ── */}
      <div className="island-brand">
        <motion.div
          className="brand-icon"
          onClick={!sidebarOpen ? onToggle : undefined}
          style={{ cursor: !sidebarOpen ? 'pointer' : 'default' }}
          title={!sidebarOpen ? (t?.('expand_sidebar') || 'Expand sidebar') : undefined}
          whileHover={{ scale: 1.05 }}
          whileTap={{ scale: 0.95 }}
        >
          <CoinwiseMark size={20} />
        </motion.div>
        <AnimatePresence>
          {isOpen && (
            <motion.span
              className="brand-name"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              style={{ overflow: 'visible', whiteSpace: 'nowrap', display: 'inline-block' }}
            >
              MyCoinwise
            </motion.span>
          )}
        </AnimatePresence>
        <button
          type="button"
          className="collapse-toggle"
          onClick={onToggle}
          aria-label={sidebarOpen
            ? (t?.('collapse_sidebar') || 'Collapse sidebar')
            : (t?.('expand_sidebar') || 'Expand sidebar')}
          aria-expanded={sidebarOpen}
          aria-controls="desktop-navigation"
          title={sidebarOpen
            ? (t?.('collapse_sidebar') || 'Collapse sidebar')
            : (t?.('expand_sidebar') || 'Expand sidebar')}
        >
          <motion.span animate={{ rotate: isOpen ? 180 : 0 }}>
            <ChevronRight size={14} />
          </motion.span>
        </button>
      </div>

      {/* ── User card ── */}
      <div className="island-user dropdown-container">
        <div className="user-trigger">
          <div className="user-avatar-wrapper">
            <div className="ambient-glow" style={{ background: userInfo.avatarColor }} />
            <div className="user-avatar" style={{ background: userInfo.avatarColor }}>
              {userInfo.isBase64Avatar ? (
                <img src={userInfo.avatar} alt="" />
              ) : (
                userInfo.avatar
              )}
            </div>
          </div>
          <AnimatePresence>
            {isOpen && (
              <motion.div
                className="user-info"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
              >
                <p className="u-name" title={userInfo.displayName}>{userInfo.displayName}</p>
                <p className="u-role">{userInfo.role}</p>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      {/* ── Primary navigation ── */}
      <nav className="island-nav" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onMouseEnter={() => preloadRoute(item.to)}
            onFocus={() => preloadRoute(item.to)}
            className={({ isActive }) => `inav-item ${isActive ? 'active' : ''}`}
            title={!isOpen ? t?.(item.labelKey) : undefined}
          >
            {({ isActive }) => (
              <>
                <item.icon size={20} className={`inav-icon nav-icon-${item.labelKey}`} />
                <AnimatePresence>
                  {isOpen && (
                    <motion.span
                      className="inav-label"
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                    >
                      {t?.(item.labelKey) || item.labelKey}
                    </motion.span>
                  )}
                </AnimatePresence>
                {isActive && (
                  <motion.div
                    className="inav-active-pill"
                    layoutId="islandActive"
                    transition={{
                      type: 'spring',
                      stiffness: 300,
                      damping: 25,
                      layout: { duration: ANIMATION_DURATIONS.fast }
                    }}
                  />
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      {/* ── Footer: settings and logout ── */}
      <div className="island-footer">
        <NavLink
          to="/settings"
          onMouseEnter={() => preloadRoute('/settings')}
          onFocus={() => preloadRoute('/settings')}
          className={({ isActive }) => `inav-item ${isActive ? 'active' : ''}`}
          title={!isOpen ? (t?.('settings') || 'Settings') : undefined}
        >
          <Settings size={20} className="inav-icon nav-icon-settings" />
          <AnimatePresence>
            {isOpen && (
              <motion.span
                className="inav-label"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                {t?.('settings') || 'Settings'}
              </motion.span>
            )}
          </AnimatePresence>
        </NavLink>
        <button
          type="button"
          onClick={logout}
          className="inav-item text-danger"
          aria-label={t?.('logout') || 'Log Out'}
          title={!isOpen ? (t?.('logout') || 'Log Out') : undefined}
        >
          <LogOut size={20} className="inav-icon nav-icon-logout" />
          <AnimatePresence>
            {isOpen && (
              <motion.span
                className="inav-label"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                {t?.('logout') || 'Log Out'}
              </motion.span>
            )}
          </AnimatePresence>
        </button>
      </div>
    </aside>
  );
});
DesktopSidebar.displayName = 'DesktopSidebar';

// ── Official Coinwise brand mark used in the header brand link ──
const BrandLogo = ({ size = 22, className = 'brand-logo-svg' }) => (
  <CoinwiseMark size={size} className={className} />
);

// ── Header: brand, nav links, actions (search, converter, AI, theme,
//    alerts, profile) ──
const Header = React.memo(({
  sidebarOpen, onToggleSidebar,
  pageTitle, userInfo,
  activeDropdown, onDropdownToggle, onCloseDropdowns,
  onShowConverter, onShowAlerts, onShowAI, urgentAlertsCount,
  totalUnreadCount = 0, readAlertIds, onMarkAllAlertsRead,
  formattedBalance, theme, onToggleTheme,
  lang, t, onLanguageChange, onOpenProfile,
  onOpenCmdPalette, onOpenShortcuts,
  onOpenHelp, onOpenTour,
  activeAlerts, onDismissAllAlerts,
  financialSummary, currencySymbol,
  logout, user, fmt, navigate, refetch, isBackgroundSyncing
}) => {
  // ── Online/offline, sync preference, scroll state ──
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [syncEnabled, setSyncEnabled] = useState(getStoredSyncEnabled);
  const [isScrolled, setIsScrolled] = useState(false);
  const lastRefetchRef = useRef(0);

  // ── React to online/offline and tab visibility changes ──
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      if (syncEnabled) refetch?.();
    };
    const handleOffline = () => setIsOnline(false);
    const handleVisibilityChange = () => {
      const now = Date.now();
      if (document.visibilityState === 'visible' && navigator.onLine && syncEnabled) {
        if (now - lastRefetchRef.current < 30000) return;
        lastRefetchRef.current = now;
        refetch?.();
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refetch, syncEnabled]);

  // ── Persist the sync preference ──
  useEffect(() => {
    try {
      window.localStorage.setItem(SYNC_STORAGE_KEY, String(syncEnabled));
    } catch {
      // Storage may be unavailable in private browsing.
    }
  }, [syncEnabled]);

  // [FIX #11] Priority order: offline > saving. A failing request must
  // never be reported as "Saving" — the user must know the network is down.
  const syncState = !syncEnabled
    ? 'disabled'
    : !isOnline
      ? 'offline'
      : isBackgroundSyncing
        ? 'saving'
        : 'online';

  const syncCopy = {
    online: t?.('connection_online') || 'Online',
    offline: t?.('connection_offline') || 'Offline',
    saving: t?.('connection_saving') || 'Saving',
    disabled: t?.('connection_disabled') || 'Sync off',
  }[syncState];

  // ── Toggle sync (ignored while a sync is in flight) ──
  const toggleSync = () => {
    if (isBackgroundSyncing) return;
    setSyncEnabled((enabled) => {
      const next = !enabled;
      if (next && isOnline) refetch?.();
      return next;
    });
  };

  // [FIX #5] Scroll listener now watches the actual scroll container.
  // The app uses `html, body { overflow: hidden }` and scrolls inside
  // `.island-content-wrapper`, so `window.scrollY` is always 0.
  // Falls back to window if the wrapper is not found (e.g. during SSR
  // or if the class is renamed later).
  useEffect(() => {
    const scroller = document.querySelector('.island-content-wrapper');
    const target = scroller || window;
    const readScrollTop = () => scroller
      ? scroller.scrollTop
      : (window.scrollY || window.pageYOffset || 0);

    const handleScroll = throttle(() => setIsScrolled(readScrollTop() > 8), 100);

    target.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll();
    return () => {
      target.removeEventListener('scroll', handleScroll);
      handleScroll.cancel?.();
    };
  }, []);

  return (
    <header
      className={`portfolio-header ${isScrolled ? 'is-scrolled' : ''}`}
      aria-label={`Coinwise Navigation - ${pageTitle}`}
    >
      <div className={`nav-container ${isScrolled ? 'is-scrolled' : ''}`}>
        {/* ── Brand + mobile title ── */}
        <div className="nav-brand-group">
          <NavLink to="/" className="port" aria-label="Coinwise Home" {...getPrefetchHandlers('/')}>
            <BrandLogo size={22} className="brand-logo-svg" />
          </NavLink>
          <span className="mobile-header-title" aria-current="page">
            {pageTitle || 'MyCoinwise'}
          </span>
        </div>

        {/* ── Primary nav links ── */}
        <nav className="nav-links" aria-label="Main Navigation">
          <NavLink to="/" end {...getPrefetchHandlers('/')} className={({ isActive }) => `nav-link nav-link-core ${isActive ? 'active' : ''}`}>
            {t?.('dashboard') || 'Dashboard'}
          </NavLink>
          <NavLink to="/transactions" {...getPrefetchHandlers('/transactions')} className={({ isActive }) => `nav-link nav-link-core ${isActive ? 'active' : ''}`}>
            {t?.('transactions') || 'Transactions'}
          </NavLink>
          <NavLink to="/analytics" {...getPrefetchHandlers('/analytics')} className={({ isActive }) => `nav-link nav-link-core ${isActive ? 'active' : ''}`}>
            {t?.('analytics') || 'Analytics'}
          </NavLink>
          <NavLink to="/budgets" {...getPrefetchHandlers('/budgets')} className={({ isActive }) => `nav-link nav-link-secondary ${isActive ? 'active' : ''}`}>
            {t?.('budgets') || 'Budgets'}
          </NavLink>
          <NavLink to="/goals" {...getPrefetchHandlers('/goals')} className={({ isActive }) => `nav-link nav-link-secondary ${isActive ? 'active' : ''}`}>
            {t?.('goals') || 'Goals'}
          </NavLink>
          <NavLink to="/wealth" {...getPrefetchHandlers('/wealth')} className={({ isActive }) => `nav-link nav-link-tertiary ${isActive ? 'active' : ''}`}>
            {t?.('wealth') || 'Wealth'}
          </NavLink>
          <NavLink to="/about" {...getPrefetchHandlers('/about')} className={({ isActive }) => `nav-link nav-link-tertiary ${isActive ? 'active' : ''}`}>
            {t?.('about') || 'About'}
          </NavLink>
        </nav>

        <div className="nav-separator" aria-hidden="true" />

        {/* ── Action buttons ── */}
        <div className="nav-actions">
          {/* ── Sync toggle ── */}
          <button
            type="button"
            className={`connection-toggle nav-btn-sync connection-toggle-${syncState}`}
            onClick={toggleSync}
            disabled={isBackgroundSyncing}
            aria-pressed={syncEnabled}
            aria-label={`Cloud sync: ${syncCopy}`}
            title={`Cloud sync: ${syncCopy}`}
          >
            <Cloud size={16} strokeWidth={1.8} />
            <span className="connection-toggle-dot" aria-hidden="true" />
          </button>

          {/* ── Currency converter ── */}
          <button
            type="button"
            className="theme-toggle nav-btn-converter"
            onClick={onShowConverter}
            title="Currency Converter (FX Rates)"
            aria-label="Currency converter (FX rates)"
          >
            <Coins size={18} strokeWidth={1.75} />
          </button>

          {/* ── AI assistant ── */}
          <button
            type="button"
            className="theme-toggle nav-btn-ai"
            onClick={onShowAI}
            title="AI Financial Assistant"
            aria-label="AI Assistant"
          >
            <Sparkles size={18} strokeWidth={1.75} />
          </button>

          {/* ── Theme toggle ── */}
          <button
            type="button"
            className="theme-toggle nav-btn-theme"
            id="themeToggle"
            onClick={onToggleTheme}
            title={`Switch to ${theme === 'dark' || theme === 'amoled' ? 'Light' : 'Dark'} theme`}
            aria-label="Toggle theme"
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={theme === 'dark' || theme === 'amoled' ? 'sun' : 'moon'}
                initial={{ rotate: -90, scale: 0.6, opacity: 0 }}
                animate={{ rotate: 0, scale: 1, opacity: 1 }}
                exit={{ rotate: 90, scale: 0.6, opacity: 0 }}
                transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                {theme === 'dark' || theme === 'amoled' ? (
                  <Sun size={18} strokeWidth={1.75} />
                ) : (
                  <Moon size={18} strokeWidth={1.75} />
                )}
              </motion.span>
            </AnimatePresence>
          </button>

          {/* ── Alerts dropdown ── */}
          <div className="dropdown-container nav-dropdown-alerts" style={{ position: 'relative' }}>
            <button
              type="button"
              className="theme-toggle nav-btn-alerts"
              onClick={() => onDropdownToggle('notifications')}
              aria-expanded={activeDropdown === 'notifications'}
              aria-label={`Alerts${urgentAlertsCount > 0 ? `, ${urgentAlertsCount} urgent` : totalUnreadCount > 0 ? `, ${totalUnreadCount} unread` : ''}`}
              title="Notifications & Alerts"
            >
              <Bell size={18} strokeWidth={1.75} />
              {urgentAlertsCount > 0 ? (
                <span className="nav-unread-dot" />
              ) : totalUnreadCount > 0 ? (
                <span className="nav-unread-dot" style={{ background: 'var(--brand-primary)', boxShadow: '0 0 6px var(--brand-glow)' }} />
              ) : null}
            </button>

            <AnimatePresence>
              {activeDropdown === 'notifications' && (
                <motion.div
                  className="header-alerts-dropdown"
                  initial={{ opacity: 0, y: -10, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -10, scale: 0.95 }}
                  onClick={e => e.stopPropagation()}
                >
                  <div className="had-header">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="had-title">{t?.('smart_alerts') || 'Smart Alerts'}</span>
                      {totalUnreadCount > 0 && (
                        <span className="ac-unread-indicator-badge" style={{ fontSize: '0.62rem', padding: '1px 6px' }}>
                          {totalUnreadCount} unread
                        </span>
                      )}
                    </div>
                    {activeAlerts.length > 0 && (
                      <button
                        type="button"
                        className="had-mark-read"
                        onClick={onMarkAllAlertsRead || onDismissAllAlerts}
                        title="Mark all as read"
                      >
                        <Check size={13} /> {t?.('mark_read') || 'Mark read'}
                      </button>
                    )}
                  </div>
                  <div className="had-list">
                    {activeAlerts.length > 0 ? (
                      activeAlerts.slice(0, 4).map((a, idx) => {
                        const alertId = a.id || `${a.title}-${idx}`;
                        const isRead = readAlertIds?.has(String(a.id || a.title));
                        return (
                          <div
                            key={alertId}
                            className={`had-item ${a.type || 'info'} ${isRead ? 'read' : 'unread'}`}
                            onClick={() => {
                              notificationManager.markAsRead(a.id || a.title);
                              onCloseDropdowns?.();
                              if (a.actionRoute) navigate(a.actionRoute);
                              else onShowAlerts?.();
                            }}
                            style={{ cursor: 'pointer', opacity: isRead ? 0.72 : 1 }}
                          >
                            <span className="had-item-icon">{a.icon || '💡'}</span>
                            <div className="had-item-body">
                              {a.title && <div className="had-item-title">{a.title}</div>}
                              <div className="had-item-msg">{a.message || a.title}</div>
                            </div>
                            {!isRead && (
                              <span
                                style={{
                                  width: 6,
                                  height: 6,
                                  borderRadius: '50%',
                                  background: a.type === 'danger' || a.type === 'warning' ? 'var(--danger)' : 'var(--brand-primary)',
                                  flexShrink: 0,
                                  alignSelf: 'center',
                                }}
                              />
                            )}
                          </div>
                        );
                      })
                    ) : (
                      <div className="had-empty">
                        {t?.('no_unread_alerts') || 'No unread alerts'}
                      </div>
                    )}
                  </div>
                  <div className="had-footer">
                    <button
                      type="button"
                      className="had-view-all-btn"
                      onClick={() => {
                        onCloseDropdowns?.();
                        onShowAlerts?.();
                      }}
                    >
                      {t?.('open_alerts_center') || 'Open Notification Center'} <ExternalLink size={13} />
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

      
          {/* ── Profile dropdown ── */}
          <div className="dropdown-container nav-dropdown-profile" style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            <button
              type="button"
              className="theme-toggle nav-avatar-btn nav-btn-profile"
              onClick={onOpenProfile}
              title="User profile"
              aria-expanded={activeDropdown === 'profile'}
              aria-label="User profile"
              style={{
                background: userInfo.avatarColor,
                overflow: 'hidden',
                padding: 0,
                border: 'none',
                boxShadow: '0 1px 4px rgba(0, 0, 0, 0.12)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                verticalAlign: 'middle',
              }}
            >
              {userInfo.isBase64Avatar ? (
                <img
                  src={userInfo.avatar}
                  alt=""
                  className="nav-avatar-img"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: '50%' }}
                />
              ) : (
                <span className="nav-avatar-text" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: '100%', height: '100%', lineHeight: 1 }}>
                  {userInfo.avatar}
                </span>
              )}
            </button>

            <AnimatePresence>
              {activeDropdown === 'profile' && (
                <motion.div
                  className="header-profile-dropdown"
                  initial={{ opacity: 0, y: -10, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -10, scale: 0.95 }}
                  onClick={e => e.stopPropagation()}
                >
                  <button type="button" className="hpd-item mobile-utility-action" onClick={toggleSync} disabled={isBackgroundSyncing} aria-pressed={syncEnabled}>
                    <Cloud size={20} /> Cloud sync · {syncCopy}
                  </button>
                  {/* ── User card ── */}
                  <div className="hpd-user-card">
                    <div className="hpd-avatar" style={{ background: userInfo.avatarColor }}>
                      {userInfo.isBase64Avatar ? (
                        <img
                          src={userInfo.avatar}
                          alt=""
                          style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: '50%' }}
                        />
                      ) : (
                        userInfo.avatar
                      )}
                    </div>
                    <div className="hpd-info">
                      <p className="hpd-name">{userInfo.displayName}</p>
                      <p className="hpd-email">{user?.email || t?.('logged_in_user') || 'Logged in user'}</p>
                      {formattedBalance && (
                        <div className="hpd-balance-tag">
                          <span>{t?.('balance') || 'Balance'}:</span> <strong>{formattedBalance}</strong>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* ── Net & savings quick summary ── */}
                  {financialSummary && (
                    <div
                      className="hpd-quick-summary"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '8px 12px',
                        margin: '4px 12px 8px',
                        background: 'rgba(255, 255, 255, 0.04)',
                        borderRadius: '8px',
                        fontSize: '0.78rem'
                      }}
                    >
                      <div>
                        <span style={{ color: 'var(--text-secondary)' }}>{t?.('net') || 'Net'}: </span>
                        <span style={{ color: financialSummary.net >= 0 ? '#10b981' : '#ef4444', fontWeight: 600 }}>
                          {fmt
                            ? fmt(financialSummary.net)
                            : formatBalance(financialSummary.net, currencySymbol, lang)}
                        </span>
                      </div>
                      <div>
                        <span style={{ color: 'var(--text-secondary)' }}>{t?.('savings') || 'Savings'}: </span>
                        <span style={{ color: '#00d4ff', fontWeight: 600 }}>{financialSummary.rate}%</span>
                      </div>
                    </div>
                  )}

                  {/* ── Action list ── */}
                  <div className="hpd-actions">
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onLanguageChange?.(lang === 'en' ? 'hi' : 'en'); }}
                    >
                      <Languages size={16} />
                      <span>
                        {t?.('language') || 'Language'}:{' '}
                        {lang === 'en' ? 'English (Switch to हिन्दी)' : 'हिन्दी (Switch to English)'}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); navigate('/settings'); }}
                    >
                      <Settings size={16} />
                      <span>{t?.('settings') || 'Settings & Preferences'}</span>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); navigate('/settings?tab=users'); }}
                    >
                      <Users size={16} />
                      <span>{t?.('manage_users') || 'Manage Users'}</span>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); onOpenShortcuts(); }}
                    >
                      <Keyboard size={16} />
                      <span>{t?.('shortcuts') || 'Keyboard Shortcuts'}</span>
                      <kbd className="hpd-kbd">?</kbd>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); onOpenCmdPalette(); }}
                    >
                      <Search size={16} />
                      <span>{t?.('global_search') || 'Global Search'}</span>
                      <kbd className="hpd-kbd">⌘K</kbd>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); onOpenHelp(); }}
                    >
                      <HelpCircle size={16} />
                      <span>{t?.('help_center') || 'Help & Knowledge Base'}</span>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); onOpenTour(); }}
                    >
                      <Sparkles size={16} />
                      <span>{t?.('onboarding_tour') || 'Platform Onboarding Tour'}</span>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onCloseDropdowns(); onToggleSidebar?.(); }}
                    >
                      <Menu size={16} />
                      <span>{sidebarOpen
                        ? (t?.('collapse_sidebar') || 'Collapse Sidebar')
                        : (t?.('expand_sidebar') || 'Expand Sidebar')}</span>
                      <kbd className="hpd-kbd">⌘B</kbd>
                    </button>
                    <button
                      type="button"
                      className="hpd-action-btn"
                      onClick={() => { onToggleTheme(); }}
                    >
                      {theme === 'dark' || theme === 'amoled' ? <Sun size={16} /> : <Moon size={16} />}
                      <span>{t?.('theme') || 'Theme'}: {theme === 'dark' || theme === 'amoled' ? 'Dark' : 'Light'}</span>
                    </button>
                  </div>

                  {/* ── Logout ── */}
                  <div className="hpd-footer">
                    <button
                      type="button"
                      className="hpd-logout-btn text-danger"
                      onClick={() => { onCloseDropdowns(); logout(); }}
                    >
                      <LogOut size={16} />
                      <span>{t?.('logout') || 'Log Out'}</span>
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>
    </header>
  );
});
Header.displayName = 'Header';

// ── Mobile bottom dock (fixed nav for small screens) ──
const MobileBottomNav = React.memo(({ t, onOpenDrawer }) => {
  return (
    <nav className="mobile-bottom-dock glass" aria-label="Mobile navigation">
      {MOBILE_NAV_ITEMS.map((item) => {
        // [FIX #14] aria-label matches the VISIBLE label so screen
        // readers and sighted users hear/see the same name.
        const visibleLabel = item.mobileLabel || t?.(item.labelKey) || item.labelKey;
        return (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onMouseEnter={() => preloadRoute(item.to)}
            onTouchStart={() => preloadRoute(item.to)}
            className={({ isActive }) => `dock-item ${isActive ? 'active' : ''}`}
            aria-label={visibleLabel}
          >
            {({ isActive }) => (
              <>
                <motion.div className="dock-icon-wrapper" whileTap={{ scale: 0.88 }}>
                  {isActive && (
                    <motion.div
                      className="dock-active-dot"
                      layoutId="dockActive"
                      transition={{ type: 'spring', stiffness: 500, damping: 30 }}
                      style={{
                        position: 'absolute',
                        inset: 0,
                        width: '100%',
                        height: '100%',
                        zIndex: 1,
                        pointerEvents: 'none',
                      }}
                    />
                  )}
                  <item.icon
                    size={22}
                    strokeWidth={1.75}
                    className={`dock-icon nav-icon-${item.labelKey}`}
                    style={{ position: 'relative', zIndex: 10 }}
                  />
                </motion.div>
                <span className="dock-label">
                  <span className="dock-label-full">{t?.(item.labelKey) || item.labelKey}</span>
                  <span className="dock-label-short">{item.mobileLabel}</span>
                </span>
              </>
            )}
          </NavLink>
        );
      })}
      <button
        type="button"
        className="dock-item dock-item-menu"
        onClick={onOpenDrawer}
        aria-label={t?.('open_menu') || 'Open navigation menu'}
      >
        <motion.div className="dock-icon-wrapper" whileTap={{ scale: 0.88 }}>
          <MoreVertical size={22} strokeWidth={1.75} className="dock-icon nav-icon-menu" />
        </motion.div>
        <span className="dock-label">{t?.('more') || 'More'}</span>
      </button>
    </nav>
  );
});
MobileBottomNav.displayName = 'MobileBottomNav';

// ── Mobile drawer (slide-in nav for small screens) ──
const MobileDrawer = React.memo(({
  userInfo, formattedBalance, theme, onToggleTheme,
  lang, onLanguageChange, onShowConverter, onShowAlerts, onShowAI,
  urgentAlertsCount, logout, onClose, t
}) => {
  // SECURITY/ACCESSIBILITY: the drawer declares `aria-modal="true"` but had no
  // focus trap, no Escape handler and no focus restoration, so a keyboard or
  // screen-reader user could tab straight into the page behind it. The trap now
  // keeps focus inside, closes on Escape, restores focus to the trigger, and
  // locks background scroll. `isOpen` is hard-coded true because the parent
  // only mounts this component while the drawer is open, so the hook's lifetime
  // matches the drawer's exactly.
  const drawerRef = useRef(null);
  useFocusTrap({ isOpen: true, onClose, containerRef: drawerRef });

  return (
    <motion.aside
      ref={drawerRef}
      tabIndex={-1}
      className="mobile-drawer"
      role="dialog"
      aria-label="Navigation menu"
      aria-modal="true"
      initial={{ x: '-100%' }}
      animate={{ x: 0 }}
      exit={{ x: '-100%' }}
      transition={{ type: 'spring', stiffness: 320, damping: 32 }}
      drag="x"
      dragDirectionLock
      dragConstraints={{ left: -340, right: 0 }}
      dragElastic={{ left: 0.2, right: 0 }}
      onDragEnd={(_e, info) => {
        if (info.offset.x < -60 || info.velocity.x < -300) {
          onClose();
        }
      }}
    >
      {/* ── Drawer header ── */}
      <div className="mobile-drawer-header">
        <div className="drawer-brand">
          <div className="brand-icon" aria-hidden="true">
            <CoinwiseMark size={20} />
          </div>
          <span className="brand-name">MyCoinwise</span>
        </div>
        <button
          type="button"
          className="drawer-close-btn ibtn"
          onClick={onClose}
          aria-label={t?.('close_menu') || 'Close menu'}
        >
          <X size={18} />
        </button>
      </div>

      {/* ── User card ── */}
      <div className="drawer-user-card">
        <div className="user-avatar" style={{ background: userInfo.avatarColor }}>
          {userInfo.isBase64Avatar ? (
            <img
              src={userInfo.avatar}
              alt=""
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          ) : (
            userInfo.avatar
          )}
        </div>
        <div className="user-info">
          <p className="u-name">{userInfo.displayName}</p>
          <p className="u-role">{userInfo.role || (t?.('role_trader') || 'Trader')}</p>
        </div>
        <span className="drawer-balance-pill">{formattedBalance}</span>
      </div>

      {/* ── Navigation list ── */}
      <p className="drawer-section-title">{t?.('navigation') || 'Navigation'}</p>
      <div className="drawer-nav-list">
        {NAV_ITEMS.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onMouseEnter={() => preloadRoute(item.to)}
            onTouchStart={() => preloadRoute(item.to)}
            className={({ isActive }) => `drawer-nav-item ${isActive ? 'active' : ''}`}
            onClick={onClose}
          >
            {({ isActive }) => (
              <>
                <div className="drawer-nav-icon-box">
                  <item.icon size={18} style={{ width: 18, height: 18 }} className={`drawer-nav-icon nav-icon-${item.labelKey}`} />
                </div>
                <span className="drawer-nav-label">{t?.(item.labelKey) || item.labelKey}</span>
                {isActive && <div className="drawer-nav-active-indicator" />}
              </>
            )}
          </NavLink>
        ))}
        <NavLink
          to="/settings"
          onMouseEnter={() => preloadRoute('/settings')}
          onTouchStart={() => preloadRoute('/settings')}
          className={({ isActive }) => `drawer-nav-item ${isActive ? 'active' : ''}`}
          onClick={onClose}
        >
          {({ isActive }) => (
            <>
              <div className="drawer-nav-icon-box">
                <Settings size={16} className="drawer-nav-icon nav-icon-settings" />
              </div>
              <span className="drawer-nav-label">{t?.('settings') || 'Settings'}</span>
              {isActive && <div className="drawer-nav-active-indicator" />}
            </>
          )}
        </NavLink>
      </div>

      {/* ── Tools grid ── */}
      <p className="drawer-section-title">{t?.('tools') || 'Tools'}</p>
      <div className="drawer-tools-grid">
        <button type="button" className="drawer-tool-chip" onClick={onShowConverter}>
          <Coins size={14} /> {t?.('converter') || 'Converter'}
        </button>
        <button type="button" className="drawer-tool-chip" onClick={onShowAI}>
          <Sparkles size={14} /> {t?.('ai_chat') || 'AI Chat'}
        </button>
        <button type="button" className="drawer-tool-chip" onClick={onShowAlerts} style={{ position: 'relative' }}>
          <Bell size={14} />
          {t?.('alerts') || 'Alerts'}
          {urgentAlertsCount > 0 && (
            <span
              aria-label={`${urgentAlertsCount} ${t?.('urgent') || 'urgent'}`}
              style={{
                position: 'absolute', top: 6, right: 8,
                width: 16, height: 16, borderRadius: '50%',
                background: 'var(--danger)', color: '#fff',
                fontSize: '0.62rem', fontWeight: 700,
                display: 'flex', alignItems: 'center', justifyContent: 'center'
              }}
            >
              {urgentAlertsCount}
            </span>
          )}
        </button>
        <button type="button" className="drawer-tool-chip" onClick={onToggleTheme}>
          {theme === 'amoled' ? <Sun size={14} /> : <Moon size={14} />}
          {theme === 'amoled' ? (t?.('light') || 'Light') : (t?.('amoled') || 'AMOLED')}
        </button>
      </div>

      {/* ── Language selector ── */}
      <p className="drawer-section-title">{t?.('language') || 'Language'}</p>
      <div className="drawer-preferences-row">
        {Object.entries(LANGUAGES || {}).map(([code, info]) => (
          <button
            key={code}
            type="button"
            className="drawer-pref-btn"
            onClick={() => { onLanguageChange(code); }}
            aria-pressed={lang === code}
            style={lang === code
              ? { borderColor: 'var(--brand-primary)', color: 'var(--brand-primary)', background: 'var(--nav-active-bg)' }
              : undefined}
          >
            {info.flag} {info.name.split(' ')[0]}
          </button>
        ))}
      </div>

      {/* ── Logout ── */}
      <div className="drawer-footer">
        <button
          type="button"
          className="drawer-logout-btn"
          onClick={() => { logout(); onClose(); }}
        >
          <LogOut size={15} />
          {t?.('logout') || 'Log Out'}
        </button>
      </div>
    </motion.aside>
  );
});
MobileDrawer.displayName = 'MobileDrawer';

// ── AI panel: slide-in side panel wrapping AIChat with focus trap ──
const AIPanelOverlay = React.memo(({ onClose, t }) => {
  const panelRef = useRef(null);

  // [FIX #16] Focus trap now re-queries focusable elements on every
  // Tab press, so dynamically-loaded children (e.g. AIChat buttons)
  // are included in the cycle.
  useEffect(() => {
    const node = panelRef.current;
    if (!node) return undefined;

    // ── Collect focusable elements inside the panel ──
    const getFocusable = () =>
      Array.from(
        node.querySelectorAll(
          'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((el) => el.offsetParent !== null);

    // ── Focus the first focusable element on mount ──
    const initial = getFocusable();
    if (initial.length > 0) initial[0].focus();

    // ── Cycle Tab focus within the panel ──
    const handleTab = (e) => {
      if (e.key !== 'Tab') return;
      const list = getFocusable();
      if (list.length === 0) { e.preventDefault(); return; }
      const first = list[0];
      const last = list[list.length - 1];
      const current = document.activeElement;
      if (e.shiftKey && (current === first || !node.contains(current))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (current === last || !node.contains(current))) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleTab);
    return () => document.removeEventListener('keydown', handleTab);
  }, []);

  return (
    <>
      {/* ── Backdrop ── */}
      <motion.div
        className="ac-overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
        aria-hidden="true"
        style={{ zIndex: 'var(--z-modal)' }}
      />

      {/* ── Panel ── */}
      <motion.aside
        ref={panelRef}
        className="ai-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-panel-title"
        initial={{ x: '100%', opacity: 0 }}
        animate={{ x: 0, opacity: 1 }}
        exit={{ x: '100%', opacity: 0 }}
        transition={{ type: 'spring', damping: 25, stiffness: 200 }}
        style={{ zIndex: 'calc(var(--z-modal) + 1)' }}
      >
        <div className="ai-panel-header">
          <h2 id="ai-panel-title">{t?.('ai_assistant') || 'AI Financial Assistant'}</h2>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span className="ai-status-badge">{t?.('online') || 'Online'}</span>
            <button
              type="button"
              onClick={onClose}
              className="ibtn"
              style={{ width: '32px', height: '32px', borderRadius: '10px' }}
              aria-label={t?.('close_ai_assistant') || 'Close AI Assistant'}
            >
              <X size={18} />
            </button>
          </div>
        </div>
        <p style={{ fontSize: '0.875rem', color: 'var(--text-secondary)', marginBottom: '1rem' }}>
          {t?.('ai_panel_prompt') || 'Ask questions about your spending, forecasting, or investments.'}
        </p>
        <AIChat />
      </motion.aside>
    </>
  );
});
AIPanelOverlay.displayName = 'AIPanelOverlay';
