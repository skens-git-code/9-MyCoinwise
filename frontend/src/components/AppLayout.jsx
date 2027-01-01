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

import { isTransferTransaction } from '../utils/transactionIntegrity';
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
  Settings, ChevronRight, ChevronDown, ChevronsUpDown, PanelLeftClose, PanelLeftOpen, SlidersHorizontal, Shield, Pencil,
  Bell, AlertCircle, RefreshCw, LogOut, Sparkles, Calendar as CalendarIcon,
  Menu, X, Zap, Search, Keyboard, User, Users, Sun, Moon, Check,
  HelpCircle, ExternalLink, Languages, Coins, Info, PieChart, Repeat, Landmark, Calculator as CalculatorIcon, ReceiptText,
  Home as HomeIcon, Cloud, FileCheck, MoreHorizontal, Plus
} from 'lucide-react';
import { useAppState, useAppActions } from '../contexts/AppContext';
import { resolveEffectiveTheme } from '../utils/themeController';
import { CURRENCIES } from '../services/api';
import { LANGUAGES } from '../services/i18n';
import Breadcrumbs from './Breadcrumbs';
import Footer from './Footer';
import DOMPurify from 'dompurify';
import QuantumRuntime from '../services/quantumRuntime';
import { CoinwiseMark, MyCoinwiseWordmark } from './CoinwiseBrand';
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

// ── Desktop sidebar navigation items organized into 4 meaningful sections ──
const NAV_ITEMS = [
  { to: '/', icon: HomeIcon, labelKey: 'dashboard', section: 'workspace' },
  { to: '/transactions', icon: ArrowLeftRight, labelKey: 'transactions', section: 'workspace' },
  { to: '/calendar', icon: CalendarIcon, labelKey: 'calendar', section: 'workspace' },
  { to: '/accounts', icon: Landmark, labelKey: 'accounts', section: 'management' },
  { to: '/budgets', icon: PieChart, labelKey: 'budgets', section: 'management' },
  { to: '/goals', icon: Target, labelKey: 'goals', section: 'management' },
  { to: '/subscriptions', icon: Repeat, labelKey: 'subscriptions', section: 'management' },
  { to: '/wealth', icon: Briefcase, labelKey: 'wealth', section: 'management' },
  { to: '/analytics', icon: BarChart3, labelKey: 'analytics', section: 'intelligence' },
  { to: '/cashflow', icon: Activity, labelKey: 'cashflow', section: 'intelligence' },
  { to: '/calculator', icon: CalculatorIcon, labelKey: 'calculator', section: 'intelligence' },
  { to: '/tax', icon: ReceiptText, labelKey: 'tax', section: 'intelligence' },
  { to: '/reports', icon: FileCheck, labelKey: 'reports', section: 'intelligence' },
  { to: '/about', icon: Info, labelKey: 'about', section: 'system' },
];

const SIDEBAR_SECTIONS = [
  { id: 'workspace', label: 'Workspace' },
  { id: 'management', label: 'Financial Management' },
  { id: 'intelligence', label: 'Financial Intelligence' },
  { id: 'system', label: 'System' },
];

// Mobile dock keeps the high-frequency calendar discoverable; long-term goals
// remain available in More alongside the rest of the workspace.
const MOBILE_NAV_ITEMS = [
  { to: '/', icon: HomeIcon, labelKey: 'dashboard', mobileLabel: 'Home' },
  { to: '/transactions', icon: ArrowLeftRight, labelKey: 'transactions', mobileLabel: 'Txns' },
  { to: '/calendar', icon: CalendarIcon, labelKey: 'calendar', mobileLabel: 'Calendar' },
  { to: '/analytics', icon: BarChart3, labelKey: 'analytics', mobileLabel: 'Analytics' },
];

// Primary destinations rendered inside the desktop center Navigation Island.
// Tier classes drive progressive overflow disclosure at narrow desktop widths.
const HEADER_NAV_ITEMS = [
  { to: '/', labelKey: 'dashboard', fallback: 'Dashboard', tier: 'core', end: true },
  { to: '/transactions', labelKey: 'transactions', fallback: 'Transactions', tier: 'core' },
  { to: '/analytics', labelKey: 'analytics', fallback: 'Analytics', tier: 'core' },
  { to: '/budgets', labelKey: 'budgets', fallback: 'Budgets', tier: 'secondary' },
  { to: '/goals', labelKey: 'goals', fallback: 'Savings Goals', tier: 'secondary' },
  { to: '/wealth', labelKey: 'wealth', fallback: 'Wealth', title: 'Wealth Management', tier: 'tertiary' },
  { to: '/about', labelKey: 'about', fallback: 'About', title: 'About Us', tier: 'tertiary' },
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
    const rawRole = sanitizeUserInput(user?.profession || user?.role) || 'Personal account';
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
    user, theme, effectiveTheme, toggleTheme, currencyInfo, alerts = [], transactions = [],
    accounts = [], addTransaction, t, lang, setLanguage, logout, fmt, refetch, isBackgroundSyncing,
    globalError, clearGlobalError
  } = contextData;
  const resolvedTheme = effectiveTheme || resolveEffectiveTheme(theme);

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
    const liveTxs = safeTxs.filter(t => t && t.is_deleted !== true && !isTransferTransaction(t));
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

  // ── Effective balance = base + net of live transactions (preserve negative opening balances) ──
  const totalBalance = useMemo(() => {
    const net = financialSummary?.net ?? 0;
    const base = Number(user?.startingBalance ?? startingBalance);
    if ((financialSummary?.count ?? 0) > 0 || net !== 0) {
      return base + net;
    }
    return base !== 0 ? base : Number(user?.balance ?? 0);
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
      <div className="app-island-layout" data-theme={resolvedTheme} data-theme-preference={theme || resolvedTheme}>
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
            theme={resolvedTheme}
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
            globalError={globalError}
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

        {/* ── Dual-island floating mobile bottom dock ── */}
        <MobileBottomNav
          t={t}
          drawerOpen={drawerOpen}
          onOpenDrawer={handleOpenDrawer}
          onOpenAddTx={() => setShowAddTx(true)}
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
                theme={resolvedTheme}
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
function SidebarAvatar({ userInfo }) {
  const [failed, setFailed] = useState(false);
  const rawName = String(userInfo.displayName || '').trim();
  const initials = rawName
    ? rawName
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part.charAt(0).toUpperCase())
        .join('')
    : 'U';
  const showImage = Boolean(userInfo.isBase64Avatar && userInfo.avatar && !failed);

  return (
    <div className="user-avatar" style={{ background: userInfo.avatarColor }}>
      {showImage ? (
        <img
          src={userInfo.avatar}
          alt=""
          width={42}
          height={42}
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : userInfo.isBase64Avatar ? (
        <span className="user-avatar-initials" aria-hidden="true">{initials}</span>
      ) : (
        userInfo.avatar
      )}
    </div>
  );
}

const DesktopSidebar = React.memo(({
  sidebarOpen, onToggle,
  userInfo, t, logout
}) => {
  const isOpen = sidebarOpen;
  const [profileOpen, setProfileOpen] = useState(false);
  const profileRef = useRef(null);
  const profileButtonRef = useRef(null);
  const menuOpen = isOpen && profileOpen;

  useEffect(() => {
    if (!menuOpen) return undefined;
    const closeOutside = (event) => {
      if (!profileRef.current?.contains(event.target)) setProfileOpen(false);
    };
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setProfileOpen(false);
        profileButtonRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [menuOpen]);

  const handleMenuKeyDown = useCallback((event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(profileRef.current?.querySelectorAll('#sidebar-profile-menu [role="menuitem"]') || []);
    if (!items.length) return;
    event.preventDefault();
    const currentIndex = items.indexOf(document.activeElement);
    let nextIndex = 0;
    if (event.key === 'ArrowDown') nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
    else if (event.key === 'ArrowUp') nextIndex = currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = items.length - 1;
    items[nextIndex]?.focus();
  }, []);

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
          whileHover={{ scale: 1.04 }}
          whileTap={{ scale: 0.96 }}
        >
          <CoinwiseMark size={20} />
        </motion.div>
        <AnimatePresence initial={false}>
          {isOpen && (
            <motion.div
              className="sidebar-brand-copy"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
            >
              <MyCoinwiseWordmark className="brand-name" />
              <span className="sidebar-brand-subtitle">Personal finance</span>
            </motion.div>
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
          {isOpen ? (
            <PanelLeftClose size={15} strokeWidth={1.9} aria-hidden="true" />
          ) : (
            <PanelLeftOpen size={15} strokeWidth={1.9} aria-hidden="true" />
          )}
        </button>
      </div>

      {/* ── User card (Liquid Glass Full-Name Profile Badge) ── */}
      <div className="island-user dropdown-container" ref={profileRef}>
        <button
          type="button"
          ref={profileButtonRef}
          className={`user-trigger${isOpen ? ' is-expanded' : ''}${menuOpen ? ' is-open' : ''}`}
          aria-label={menuOpen ? `Close profile menu for ${userInfo.displayName}` : `Open profile menu for ${userInfo.displayName}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls="sidebar-profile-menu"
          title={userInfo.displayName ? `${userInfo.displayName}${userInfo.role ? ` — ${userInfo.role}` : ''}` : undefined}
          onClick={() => {
            if (!isOpen) {
              onToggle();
              setProfileOpen(true);
            } else {
              setProfileOpen((open) => !open);
            }
          }}
        >
          <div className="user-trigger-main">
            <div className="user-avatar-wrapper">
              <div className="ambient-glow" style={{ background: userInfo.avatarColor }} aria-hidden="true" />
              <SidebarAvatar key={userInfo.avatar} userInfo={userInfo} />
              <span className="u-status-dot" aria-hidden="true" />
            </div>
            <AnimatePresence initial={false}>
              {isOpen && (
                <motion.div
                  className="user-info"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.14 }}
                >
                  <p className="u-name" title={userInfo.displayName}>{userInfo.displayName}</p>
                  {userInfo.role && (
                    <p className="u-role" title={userInfo.role}>
                      <Briefcase size={12} strokeWidth={1.9} aria-hidden="true" />
                      <span>{userInfo.role}</span>
                    </p>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
            {isOpen && (
              <span className={`sidebar-profile-chevron-wrap${menuOpen ? ' is-open' : ''}`} aria-hidden="true">
                <ChevronsUpDown className="sidebar-profile-chevron" size={14} strokeWidth={2} />
              </span>
            )}
          </div>
          {isOpen && (
            <div className="user-workspace-footer" aria-hidden="true">
              <span className="uwf-line" />
              <span className="uwf-label">
                <User size={12} strokeWidth={1.8} />
                <span>Personal workspace</span>
              </span>
            </div>
          )}
        </button>
        <AnimatePresence>
          {menuOpen && (
            <motion.div
              id="sidebar-profile-menu"
              className="sidebar-profile-menu"
              role="menu"
              aria-label="Profile actions"
              onKeyDown={handleMenuKeyDown}
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.98 }}
              transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              <NavLink role="menuitem" to="/settings?tab=profile" onClick={() => setProfileOpen(false)}>
                <User size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>View Profile</span>
              </NavLink>
              <NavLink role="menuitem" to="/settings?tab=profile&edit=1" onClick={() => setProfileOpen(false)}>
                <Pencil size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>Edit Profile</span>
              </NavLink>
              <NavLink role="menuitem" to="/settings?tab=security" onClick={() => setProfileOpen(false)}>
                <Shield size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>Account Settings</span>
              </NavLink>
              <NavLink role="menuitem" to="/settings?tab=preferences" onClick={() => setProfileOpen(false)}>
                <SlidersHorizontal size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>Appearance Preferences</span>
              </NavLink>
              <div className="spm-divider" role="separator" />
              <button
                type="button"
                role="menuitem"
                className="spm-item--danger"
                onClick={() => { setProfileOpen(false); logout(); }}
              >
                <LogOut size={15} strokeWidth={1.9} aria-hidden="true" />
                <span>Log Out</span>
              </button>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* ── Primary navigation (grouped into 4 semantic sections) ── */}
      <nav className="island-nav" aria-label="Primary navigation">
        {SIDEBAR_SECTIONS.map((section, sectionIdx) => {
          const items = NAV_ITEMS.filter((item) => item.section === section.id);
          if (items.length === 0) return null;
          return (
            <div className="inav-section" key={section.id} role="group" aria-label={section.label}>
              {isOpen ? (
                <div className="inav-section-title">{section.label}</div>
              ) : (
                sectionIdx > 0 && <div className="inav-section-divider" aria-hidden="true" />
              )}
              {items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.to === '/'}
                  onMouseEnter={() => preloadRoute(item.to)}
                  onFocus={() => preloadRoute(item.to)}
                  className={({ isActive }) => `inav-item ${isActive ? 'active' : ''}`}
                  title={!isOpen ? (t?.(item.labelKey) || PAGE_TITLE_FALLBACKS[item.labelKey] || item.labelKey) : undefined}
                >
                  {({ isActive }) => (
                    <>
                      <item.icon size={18} strokeWidth={1.9} className={`inav-icon nav-icon-${item.labelKey}`} />
                      <AnimatePresence>
                        {isOpen && (
                          <motion.span
                            className="inav-label"
                            initial={{ opacity: 0 }}
                            animate={{ opacity: 1 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.14 }}
                          >
                            {t?.(item.labelKey) || (item.labelKey === 'reports' ? 'Reports' : (PAGE_TITLE_FALLBACKS[item.labelKey] || item.labelKey))}
                          </motion.span>
                        )}
                      </AnimatePresence>
                      {isActive && (
                        <motion.div
                          className="inav-active-pill"
                          layoutId="islandActive"
                          transition={{
                            type: 'spring',
                            stiffness: 380,
                            damping: 30,
                            layout: { duration: ANIMATION_DURATIONS.fast }
                          }}
                        />
                      )}
                    </>
                  )}
                </NavLink>
              ))}
            </div>
          );
        })}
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
  logout, user, fmt, navigate, refetch, isBackgroundSyncing,
  globalError
}) => {
  // ── Online/offline, sync preference, scroll state ──
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [syncEnabled, setSyncEnabled] = useState(getStoredSyncEnabled);
  const [isScrolled, setIsScrolled] = useState(false);
  const [statusAutoHidden, setStatusAutoHidden] = useState(false);
  const lastRefetchRef = useRef(0);
  const location = useLocation();
  const isCompactNavOverflow = useMediaQuery('(max-width: 1120px)');
  const isOverflowRouteActive = useMemo(
    () =>
      location.pathname === '/wealth' ||
      location.pathname === '/about' ||
      (isCompactNavOverflow && (location.pathname === '/budgets' || location.pathname === '/goals')),
    [location.pathname, isCompactNavOverflow]
  );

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

  // [FIX #11] Priority order: offline > error > saving > disabled > online.
  const syncState = !isOnline
    ? 'offline'
    : globalError
      ? 'error'
      : !syncEnabled
        ? 'disabled'
        : isBackgroundSyncing
          ? 'saving'
          : 'online';

  const syncCopy = {
    online: t?.('connection_online') || 'Online',
    offline: t?.('connection_offline') || 'Offline',
    error: t?.('connection_error') || 'Error',
    saving: t?.('connection_saving') || 'Saving',
    disabled: t?.('connection_disabled') || 'Sync off',
  }[syncState];

  const statusLabel = {
    online: t?.('status_operational') || 'All systems operational',
    offline: t?.('status_offline') || 'Offline · check connection',
    error: t?.('status_error') || 'Connection issue · tap to retry',
    saving: t?.('status_syncing') || 'Syncing your data…',
    disabled: t?.('status_sync_off') || 'Cloud sync paused',
  }[syncState];

  // Auto-collapse healthy status strip after 4.2s to maximize mobile viewport space.
  // Any non-healthy state (offline/error/saving/disabled) stays visible immediately.
  useEffect(() => {
    if (syncState !== 'online') return undefined;
    const showTimer = setTimeout(() => setStatusAutoHidden(false), 0);
    const hideTimer = setTimeout(() => setStatusAutoHidden(true), 4200);
    return () => {
      clearTimeout(showTimer);
      clearTimeout(hideTimer);
    };
  }, [syncState]);

  const showStatusStrip = syncState !== 'online' || (!statusAutoHidden && !isScrolled);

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
      className={`portfolio-header segmented-header ${isScrolled ? 'is-scrolled' : ''}`}
      aria-label={`Coinwise Navigation - ${pageTitle}`}
    >
      <div className={`nav-container segmented-islands ${isScrolled ? 'is-scrolled' : ''}`}>
        {/* ── Island / Module 1: Branding (Full name on desktop, compact mark on mobile) ── */}
        <div className="nav-island nav-island-brand">
          <NavLink
            to="/"
            className="port island-brand-link"
            aria-label="MyCoinwise Home"
            title="MyCoinwise"
            {...getPrefetchHandlers('/')}
          >
            <BrandLogo size={22} className="brand-logo-svg" />
            <MyCoinwiseWordmark className="brand-wordmark" aria-hidden="true" />
          </NavLink>
        </div>

        {/* ── Mobile/Tablet Module 2: Dynamic Page Title + Quick Page Switcher ── */}
        <div className="nav-island nav-island-title dropdown-container">
          <button
            type="button"
            className="mobile-title-trigger"
            onClick={() => onDropdownToggle('mobilePages')}
            aria-expanded={activeDropdown === 'mobilePages'}
            aria-haspopup="menu"
            aria-label={`${pageTitle || 'Dashboard'} — switch page`}
          >
            <span className="mobile-title-copy">
              <AnimatePresence mode="wait" initial={false}>
                <motion.span
                  key={pageTitle || 'Dashboard'}
                  className="mobile-header-title"
                  aria-current="page"
                  initial={{ opacity: 0, y: 3 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -3 }}
                  transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                >
                  {pageTitle || 'Dashboard'}
                </motion.span>
              </AnimatePresence>
            </span>
            <ChevronDown
              size={16}
              strokeWidth={2.2}
              className={`mobile-title-chevron ${activeDropdown === 'mobilePages' ? 'is-open' : ''}`}
              aria-hidden="true"
            />
          </button>

          <AnimatePresence>
            {activeDropdown === 'mobilePages' && (
              <motion.div
                className="mobile-page-switcher"
                role="menu"
                aria-label="Quick page navigation"
                initial={{ opacity: 0, y: -8, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.97 }}
                transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                onClick={(e) => e.stopPropagation()}
              >
                <div className="mobile-page-switcher-grid">
                  {NAV_ITEMS.map((item) => {
                    const translated = t?.(item.labelKey);
                    const label =
                      translated && translated !== item.labelKey
                        ? translated
                        : PAGE_TITLE_FALLBACKS[item.labelKey] || item.labelKey;
                    return (
                      <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.to === '/'}
                        role="menuitem"
                        className={({ isActive }) => `mobile-page-switcher-item ${isActive ? 'active' : ''}`}
                        onClick={onCloseDropdowns}
                      >
                        <item.icon size={16} strokeWidth={2} aria-hidden="true" />
                        <span>{label}</span>
                      </NavLink>
                    );
                  })}
                  <NavLink
                    to="/settings"
                    role="menuitem"
                    className={({ isActive }) => `mobile-page-switcher-item ${isActive ? 'active' : ''}`}
                    onClick={onCloseDropdowns}
                  >
                    <Settings size={16} strokeWidth={2} aria-hidden="true" />
                    <span>{t?.('settings') || 'Settings'}</span>
                  </NavLink>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* ── Island 2: Center Primary Navigation (Desktop) ── */}
        <div className="nav-island nav-island-links">
          <nav className="nav-links" aria-label="Main Navigation">
            {HEADER_NAV_ITEMS.map((item) => {
              const translated = t?.(item.labelKey);
              const label =
                translated && translated !== item.labelKey ? translated : item.fallback;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={Boolean(item.end)}
                  title={item.title || label}
                  aria-label={item.title || label}
                  {...getPrefetchHandlers(item.to)}
                  className={({ isActive }) =>
                    `nav-link nav-link-${item.tier} ${isActive ? 'active' : ''}`
                  }
                >
                  {({ isActive }) => (
                    <>
                      {isActive && (
                        <motion.span
                          className="nav-link-active-pill"
                          layoutId="topNavActivePill"
                          transition={{
                            type: 'spring',
                            stiffness: 420,
                            damping: 32,
                            mass: 0.7,
                          }}
                          aria-hidden="true"
                        />
                      )}
                      <span className="nav-link-label">{label}</span>
                    </>
                  )}
                </NavLink>
              );
            })}
          </nav>

          {/* Progressive overflow menu for narrow desktop viewports (1025px–1260px) */}
          <div className="dropdown-container nav-overflow-wrap">
            <button
              type="button"
              className={`nav-overflow-btn ${isOverflowRouteActive || activeDropdown === 'overflow' ? 'is-active' : ''}`}
              onClick={() => onDropdownToggle('overflow')}
              aria-expanded={activeDropdown === 'overflow'}
              aria-haspopup="menu"
              aria-label={t?.('more_pages') || 'More pages'}
              title={t?.('more_pages') || 'More pages'}
            >
              <MoreHorizontal size={18} strokeWidth={2} />
            </button>
            <AnimatePresence>
              {activeDropdown === 'overflow' && (
                <motion.div
                  className="nav-overflow-menu"
                  role="menu"
                  initial={{ opacity: 0, y: -8, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: -8, scale: 0.96 }}
                  transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <NavLink
                    to="/budgets"
                    className={({ isActive }) => `nav-overflow-item nav-overflow-secondary ${isActive ? 'active' : ''}`}
                    role="menuitem"
                    onClick={onCloseDropdowns}
                  >
                    <PieChart size={16} />
                    <span>{t?.('budgets') || 'Budgets'}</span>
                  </NavLink>
                  <NavLink
                    to="/goals"
                    className={({ isActive }) => `nav-overflow-item nav-overflow-secondary ${isActive ? 'active' : ''}`}
                    role="menuitem"
                    onClick={onCloseDropdowns}
                  >
                    <Target size={16} />
                    <span>{t?.('goals') || 'Savings Goals'}</span>
                  </NavLink>
                  <NavLink
                    to="/wealth"
                    className={({ isActive }) => `nav-overflow-item ${isActive ? 'active' : ''}`}
                    role="menuitem"
                    onClick={onCloseDropdowns}
                  >
                    <Briefcase size={16} />
                    <span>{t?.('wealth') || 'Wealth Management'}</span>
                  </NavLink>
                  <NavLink
                    to="/about"
                    className={({ isActive }) => `nav-overflow-item ${isActive ? 'active' : ''}`}
                    role="menuitem"
                    onClick={onCloseDropdowns}
                  >
                    <Info size={16} />
                    <span>{t?.('about') || 'About Us'}</span>
                  </NavLink>
                  <button
                    type="button"
                    className="nav-overflow-item"
                    role="menuitem"
                    style={{ border: 0, background: 'transparent', width: '100%', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => { onCloseDropdowns(); onShowConverter?.(); }}
                  >
                    <Coins size={16} />
                    <span>{t?.('converter') || 'Currency Converter'}</span>
                  </button>
                  <button
                    type="button"
                    className="nav-overflow-item"
                    role="menuitem"
                    style={{ border: 0, background: 'transparent', width: '100%', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => { onCloseDropdowns(); onShowAI?.(); }}
                  >
                    <Sparkles size={16} />
                    <span>{t?.('ai_assistant') || 'AI Assistant'}</span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>

        {/* ── Island 3: Utility Controls ── */}
        <div className="nav-island nav-island-utilities">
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
              <Cloud size={18} strokeWidth={1.9} />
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
              <Coins size={18} strokeWidth={1.85} />
            </button>

            {/* ── AI assistant ── */}
            <button
              type="button"
              className="theme-toggle nav-btn-ai"
              onClick={onShowAI}
              title="AI Financial Assistant"
              aria-label="AI Assistant"
            >
              <Sparkles size={18} strokeWidth={1.85} />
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
                  transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
                  style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
                >
                  {theme === 'dark' || theme === 'amoled' ? (
                    <Sun size={18} strokeWidth={1.9} />
                  ) : (
                    <Moon size={18} strokeWidth={1.9} />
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
                <Bell size={18} strokeWidth={1.85} />
                {urgentAlertsCount > 0 ? (
                  <span className="nav-unread-dot" aria-hidden="true" />
                ) : totalUnreadCount > 0 ? (
                  <span className="nav-unread-dot is-info" aria-hidden="true" />
                ) : null}
              </button>

              <AnimatePresence>
                {activeDropdown === 'notifications' && (
                  <motion.div
                    className="header-alerts-dropdown"
                    initial={{ opacity: 0, y: -10, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -10, scale: 0.96 }}
                    transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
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
                style={userInfo.isBase64Avatar ? { overflow: 'hidden', padding: 0 } : undefined}
              >
                {userInfo.isBase64Avatar ? (
                  <img
                    src={userInfo.avatar}
                    alt=""
                    className="nav-avatar-img"
                    style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', borderRadius: '50%' }}
                  />
                ) : (
                  <span className="nav-avatar-text">
                    {userInfo.avatar}
                  </span>
                )}
              </button>

              <AnimatePresence>
                {activeDropdown === 'profile' && (
                  <motion.div
                    className="header-profile-dropdown"
                    initial={{ opacity: 0, y: -10, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -10, scale: 0.96 }}
                    transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
                    onClick={e => e.stopPropagation()}
                  >
                    <button type="button" className="hpd-item mobile-utility-action" onClick={toggleSync} disabled={isBackgroundSyncing} aria-pressed={syncEnabled}>
                      <Cloud size={20} /> Cloud sync · {syncCopy}
                    </button>
                    <button type="button" className="hpd-item mobile-utility-action" onClick={() => { onCloseDropdowns(); onShowConverter?.(); }}>
                      <Coins size={20} /> {t?.('converter') || 'Currency Converter'}
                    </button>
                    <button type="button" className="hpd-item mobile-utility-action" onClick={() => { onCloseDropdowns(); onShowAI?.(); }}>
                      <Sparkles size={20} /> {t?.('ai_assistant') || 'AI Assistant'}
                    </button>
                    {/* ── User card ── */}
                    <div className="hpd-user-card">
                      <div className="hpd-avatar" style={{ background: userInfo.isBase64Avatar ? 'transparent' : 'var(--nav-island-lavender)', color: '#101010' }}>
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
                          background: 'var(--nav-island-control-bg)',
                          borderRadius: '12px',
                          fontSize: '0.78rem'
                        }}
                      >
                        <div>
                          <span style={{ color: 'var(--nav-island-eyebrow)' }}>{t?.('net') || 'Net'}: </span>
                          <span style={{ color: financialSummary.net >= 0 ? 'var(--finance-positive)' : 'var(--finance-expense)', fontWeight: 700 }}>
                            {fmt
                              ? fmt(financialSummary.net)
                              : formatBalance(financialSummary.net, currencySymbol, lang)}
                          </span>
                        </div>
                        <div>
                          <span style={{ color: 'var(--nav-island-eyebrow)' }}>{t?.('savings') || 'Savings'}: </span>
                          <span style={{ color: 'var(--finance-retained)', fontWeight: 700 }}>{financialSummary.rate}%</span>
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
      </div>

      {/* ── Intelligent Live System Status Strip (Mobile/Tablet only, auto-collapses when healthy) ── */}
      <AnimatePresence initial={false}>
        {showStatusStrip && (
          <motion.div
            key={`status-${syncState}`}
            className={`mobile-status-strip is-${syncState}`}
            role="status"
            aria-live="polite"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
          >
            {syncState === 'error' || syncState === 'offline' ? (
              <button
                type="button"
                className="mobile-status-btn"
                onClick={() => refetch?.()}
              >
                <span className="mobile-status-dot" aria-hidden="true" />
                <span className="mobile-status-text">{statusLabel}</span>
              </button>
            ) : (
              <button
                type="button"
                className="mobile-status-btn"
                onClick={() => {
                  if (syncState === 'online') setStatusAutoHidden(true);
                }}
              >
                <span className="mobile-status-dot" aria-hidden="true" />
                <span className="mobile-status-text">{statusLabel}</span>
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
});
Header.displayName = 'Header';

// ── Dual-island floating mobile bottom dock + standalone lavender Add island ──
const MobileBottomNav = React.memo(({ t, onOpenDrawer, onOpenAddTx, drawerOpen }) => {
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  // Slide the floating dock out of the way when a virtual keyboard is open
  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) return undefined;
    const vv = window.visualViewport;
    const checkViewport = () => {
      const keyboardHeight = window.innerHeight - vv.height;
      setIsKeyboardOpen(keyboardHeight > 160);
    };
    vv.addEventListener('resize', checkViewport);
    return () => vv.removeEventListener('resize', checkViewport);
  }, []);

  return (
    <div className={`mobile-dock-shell ${isKeyboardOpen ? 'is-keyboard-open' : ''}`}>
      <nav className="mobile-bottom-dock segmented-dock" aria-label="Mobile navigation">
        {MOBILE_NAV_ITEMS.map((item) => {
          const visibleLabel = item.mobileLabel || t?.(item.labelKey) || item.labelKey;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              onMouseEnter={() => preloadRoute(item.to)}
              onTouchStart={() => preloadRoute(item.to)}
              className={({ isActive }) => `dock-item ${isActive && !drawerOpen ? 'active' : ''}`}
              aria-label={visibleLabel}
            >
              {({ isActive }) => (
                <>
                  {isActive && !drawerOpen && (
                    <motion.span
                      className="dock-active-dot"
                      layoutId="dockActive"
                      transition={{
                        type: 'spring',
                        stiffness: 460,
                        damping: 32,
                        mass: 0.7,
                      }}
                      aria-hidden="true"
                    />
                  )}
                  <motion.div className="dock-icon-wrapper" whileTap={{ scale: 0.9 }}>
                    <item.icon
                      size={21}
                      strokeWidth={isActive && !drawerOpen ? 2.2 : 1.85}
                      className={`dock-icon nav-icon-${item.labelKey}`}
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
          className={`dock-item dock-item-menu ${drawerOpen ? 'active' : ''}`}
          onClick={onOpenDrawer}
          aria-expanded={Boolean(drawerOpen)}
          aria-label={t?.('more') || 'More'}
        >
          {drawerOpen && (
            <motion.span
              className="dock-active-dot"
              layoutId="dockActive"
              transition={{
                type: 'spring',
                stiffness: 460,
                damping: 32,
                mass: 0.7,
              }}
              aria-hidden="true"
            />
          )}
          <motion.div className="dock-icon-wrapper" whileTap={{ scale: 0.9 }}>
            <MoreHorizontal size={22} strokeWidth={2} className="dock-icon nav-icon-menu" />
          </motion.div>
          <span className="dock-label">{t?.('more') || 'More'}</span>
        </button>
      </nav>

      {/* Standalone Electric Lavender Quick Add Transaction island */}
      <button
        type="button"
        className="mobile-dock-add-btn"
        onClick={onOpenAddTx}
        aria-label={t?.('add_transaction') || 'Add transaction'}
        title={t?.('add_transaction') || 'Add transaction'}
      >
        <Plus size={24} strokeWidth={2.4} aria-hidden="true" />
        <span>{t?.('add') || 'Add'}</span>
      </button>
    </div>
  );
});
MobileBottomNav.displayName = 'MobileBottomNav';

// ── Bento-style Extended More Bottom Sheet (mobile & tablet) ──
const MORE_SHEET_GROUPS = {
  finance: [
    { to: '/', icon: HomeIcon, labelKey: 'dashboard', fallback: 'Dashboard', tone: 'lavender', end: true },
    { to: '/transactions', icon: ArrowLeftRight, labelKey: 'transactions', fallback: 'Transactions', tone: 'lime' },
    { to: '/accounts', icon: Landmark, labelKey: 'accounts', fallback: 'Accounts', tone: 'teal' },
    { to: '/budgets', icon: PieChart, labelKey: 'budgets', fallback: 'Budgets', tone: 'amber' },
    { to: '/goals', icon: Target, labelKey: 'goals', fallback: 'Savings Goals', tone: 'emerald' },
    { to: '/subscriptions', icon: Repeat, labelKey: 'subscriptions', fallback: 'Subscriptions', tone: 'lavender' },
  ],
  analysis: [
    { to: '/analytics', icon: BarChart3, labelKey: 'analytics', fallback: 'Analytics', tone: 'lavender' },
    { to: '/reports', icon: FileCheck, labelKey: 'reports', fallback: 'Reports', tone: 'teal' },
    { to: '/tax', icon: ReceiptText, labelKey: 'tax', fallback: 'Tax Center', tone: 'amber' },
    { to: '/cashflow', icon: Activity, labelKey: 'cashflow', fallback: 'Forecasting', tone: 'emerald' },
    { to: '/calculator', icon: CalculatorIcon, labelKey: 'calculator', fallback: 'Calculator', tone: 'lavender' },
    { to: '/calendar', icon: CalendarIcon, labelKey: 'calendar', fallback: 'Calendar', tone: 'teal' },
  ],
};

const MobileDrawer = React.memo(({
  userInfo, formattedBalance, theme, onToggleTheme,
  lang, onLanguageChange, onShowConverter, onShowAlerts, onShowAI,
  urgentAlertsCount, logout, onClose, t
}) => {
  const drawerRef = useRef(null);
  useFocusTrap({ isOpen: true, onClose, containerRef: drawerRef });
  const isDark = theme === 'amoled' || theme === 'dark';

  const getLabel = (item) => {
    const translated = t?.(item.labelKey);
    if (item.labelKey === 'reports') return 'Reports';
    if (item.labelKey === 'wealth') return 'Wealth';
    return translated && translated !== item.labelKey ? translated : item.fallback;
  };

  return (
    <motion.aside
      ref={drawerRef}
      tabIndex={-1}
      className="mobile-drawer bento-more-sheet"
      role="dialog"
      aria-label="Workspace menu"
      aria-modal="true"
      initial={{ y: '100%' }}
      animate={{ y: 0 }}
      exit={{ y: '100%' }}
      transition={{ type: 'spring', stiffness: 360, damping: 34, mass: 0.9 }}
      drag="y"
      dragDirectionLock
      dragConstraints={{ top: 0, bottom: 260 }}
      dragElastic={{ top: 0, bottom: 0.25 }}
      onDragEnd={(_e, info) => {
        if (info.offset.y > 70 || info.velocity.y > 320) {
          onClose();
        }
      }}
    >
      <div className="bento-sheet-handle" aria-hidden="true" />

      {/* ── Sheet header ── */}
      <div className="mobile-drawer-header">
        <span className="bento-sheet-heading">{t?.('workspace') || 'Workspace'}</span>
        <button
          type="button"
          className="drawer-close-btn ibtn"
          onClick={onClose}
          aria-label={t?.('close_menu') || 'Close menu'}
        >
          <X size={18} />
        </button>
      </div>

      {/* ── Scrollable sheet content ── */}
      <div className="bento-sheet-scroll">
        {/* ── Electric Lime User & Balance Hero Card ── */}
        <NavLink to="/settings" className="drawer-user-card bento-lime-profile" onClick={onClose}>
          <div className="blp-top">
            <SidebarAvatar key={userInfo.avatar} userInfo={userInfo} />
            <div className="user-info">
              <p className="u-name" title={userInfo.displayName}>{userInfo.displayName}</p>
              <span className="u-role">
                <Briefcase size={12} strokeWidth={1.9} aria-hidden="true" />
                <span>{userInfo.role || (t?.('role_trader') || 'Trader')}</span>
              </span>
            </div>
            <span className="blp-chevron-wrap" aria-hidden="true">
              <ChevronRight size={15} strokeWidth={2.2} className="blp-chevron" />
            </span>
          </div>
          <div className="blp-balance-row">
            <span className="blp-balance-label">{t?.('available_balance') || 'Available balance'}</span>
            <strong className="blp-balance-val">{formattedBalance}</strong>
          </div>
        </NavLink>

        {/* ── Quick Tools ── */}
        <p className="bento-sheet-section-title">{t?.('tools') || 'Quick Tools'}</p>
        <div className="bento-sheet-tools">
          <button type="button" className="bento-tool-tile bento-tool-tile--peach" onClick={onShowConverter}>
            <Coins size={19} strokeWidth={2} />
            <span>{t?.('converter') || 'FX Rates'}</span>
          </button>
          <button type="button" className="bento-tool-tile bento-tool-tile--lavender" onClick={onShowAI}>
            <Sparkles size={19} strokeWidth={2} />
            <span>{t?.('ai_chat') || 'AI Chat'}</span>
          </button>
          <button type="button" className="bento-tool-tile bento-tool-tile--lime" onClick={onShowAlerts}>
            <Bell size={19} strokeWidth={2} />
            <span>{t?.('alerts') || 'Alerts'}</span>
            {urgentAlertsCount > 0 && (
              <span className="bento-tool-badge" aria-label={`${urgentAlertsCount} ${t?.('urgent') || 'urgent'}`}>
                {urgentAlertsCount}
              </span>
            )}
          </button>
          <button
            type="button"
            className="bento-tool-tile bento-tool-tile--neutral"
            onClick={onToggleTheme}
            aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          >
            {isDark ? <Sun size={19} strokeWidth={2} /> : <Moon size={19} strokeWidth={2} />}
            <span>{isDark ? (t?.('light_mode') || 'Light mode') : (t?.('dark_mode') || 'Dark mode')}</span>
          </button>
        </div>

        {/* ── Financial Management ── */}
        <p className="bento-sheet-section-title">{t?.('financial_management') || 'Financial Management'}</p>
        <div className="bento-sheet-nav-grid">
          {MORE_SHEET_GROUPS.finance.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={Boolean(item.end)}
              onMouseEnter={() => preloadRoute(item.to)}
              onTouchStart={() => preloadRoute(item.to)}
              className={({ isActive }) => `bento-sheet-nav-tile ${isActive ? 'active' : ''}`}
              onClick={onClose}
            >
              <item.icon size={18} strokeWidth={2} className={`bento-tile-ic tone-${item.tone}`} aria-hidden="true" />
              <span className="bento-sheet-nav-tile-label">{getLabel(item)}</span>
            </NavLink>
          ))}
        </div>
        <NavLink
          to="/wealth"
          onMouseEnter={() => preloadRoute('/wealth')}
          onTouchStart={() => preloadRoute('/wealth')}
          className={({ isActive }) => `bento-sheet-row bento-sheet-row-wealth ${isActive ? 'active' : ''}`}
          onClick={onClose}
        >
          <Briefcase size={18} strokeWidth={2} className="bento-tile-ic tone-amber" aria-hidden="true" />
          <span>{t?.('wealth_management') || 'Wealth Management'}</span>
          <ChevronRight size={16} className="bsr-chev" aria-hidden="true" />
        </NavLink>

        {/* ── Analysis & Planning ── */}
        <p className="bento-sheet-section-title">{t?.('analysis_planning') || 'Analysis & Planning'}</p>
        <div className="bento-sheet-nav-grid">
          {MORE_SHEET_GROUPS.analysis.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              onMouseEnter={() => preloadRoute(item.to)}
              onTouchStart={() => preloadRoute(item.to)}
              className={({ isActive }) => `bento-sheet-nav-tile ${isActive ? 'active' : ''}`}
              onClick={onClose}
            >
              <item.icon size={18} strokeWidth={2} className={`bento-tile-ic tone-${item.tone}`} aria-hidden="true" />
              <span className="bento-sheet-nav-tile-label">{getLabel(item)}</span>
            </NavLink>
          ))}
        </div>

        {/* ── Preferences ── */}
        <p className="bento-sheet-section-title">{t?.('preferences') || 'Preferences'}</p>
        <div className="bento-sheet-rows">
          <NavLink
            to="/settings"
            onMouseEnter={() => preloadRoute('/settings')}
            onTouchStart={() => preloadRoute('/settings')}
            className={({ isActive }) => `bento-sheet-row ${isActive ? 'active' : ''}`}
            onClick={onClose}
          >
            <Settings size={17} strokeWidth={2} aria-hidden="true" />
            <span>{t?.('settings') || 'Settings'}</span>
            <ChevronRight size={16} className="bsr-chev" aria-hidden="true" />
          </NavLink>
          <NavLink
            to="/about"
            onMouseEnter={() => preloadRoute('/about')}
            onTouchStart={() => preloadRoute('/about')}
            className={({ isActive }) => `bento-sheet-row ${isActive ? 'active' : ''}`}
            onClick={onClose}
          >
            <Info size={17} strokeWidth={2} aria-hidden="true" />
            <span>{t?.('about') || 'About Us'}</span>
            <ChevronRight size={16} className="bsr-chev" aria-hidden="true" />
          </NavLink>
        </div>

        {/* ── Language selector ── */}
        <div className="drawer-preferences-row">
          {Object.entries(LANGUAGES || {}).map(([code, info]) => (
            <button
              key={code}
              type="button"
              className="drawer-pref-btn"
              onClick={() => { onLanguageChange(code); }}
              aria-pressed={lang === code}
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
            <LogOut size={16} />
            {t?.('logout') || 'Log out'}
          </button>
        </div>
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
