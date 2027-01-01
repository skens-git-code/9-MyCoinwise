/* ================================================================
 * MyCoinwise — Centralized Theme Controller
 * Single source of truth for:
 *   - Theme preference: 'light' | 'amoled' | 'auto'
 *   - Effective rendered theme: 'light' | 'amoled'
 *   - Safe localStorage persistence (graceful when storage is blocked)
 *   - OS color-scheme detection & live change subscription
 *   - Cross-tab synchronization via window 'storage' events
 *   - Document attribute (data-theme / data-theme-preference),
 *     color-scheme, and <meta name="theme-color"> updates
 * ================================================================ */

export const THEME_STORAGE_KEY = 'mcw-theme';
export const AVAILABLE_THEMES = ['light', 'amoled', 'auto'];

export const THEME_CHROME_COLORS = {
  light: '#F3F5F2',
  amoled: '#000000',
};

const LEGACY_ALIASES = {
  dark: 'amoled',
  system: 'auto',
};

/**
 * Normalize any raw/stored value to a valid preference: 'light' | 'amoled' | 'auto'.
 * Falls back to 'auto' when unset or invalid so first-time visitors respect OS preference.
 */
export function normalizeTheme(value, fallback = 'auto') {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.trim().toLowerCase();
  if (AVAILABLE_THEMES.includes(cleaned)) return cleaned;
  if (LEGACY_ALIASES[cleaned]) return LEGACY_ALIASES[cleaned];
  return fallback;
}

/**
 * Read OS preferred color scheme safely.
 */
export function getSystemTheme() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return 'light';
  }
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'amoled' : 'light';
  } catch {
    return 'light';
  }
}

/**
 * Resolve a preference ('light' | 'amoled' | 'auto') to the effective rendered theme ('light' | 'amoled').
 */
export function resolveEffectiveTheme(preference) {
  const normalized = normalizeTheme(preference, 'light');
  if (normalized === 'auto') {
    return getSystemTheme();
  }
  return normalized === 'amoled' ? 'amoled' : 'light';
}

/**
 * Safely read the persisted preference from localStorage.
 */
export function readStoredTheme(fallback = 'auto') {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return normalizeTheme(raw, fallback);
  } catch {
    return fallback;
  }
}

/**
 * Safely persist the preference to localStorage.
 */
export function persistTheme(preference) {
  const normalized = normalizeTheme(preference, 'light');
  if (typeof window === 'undefined') return normalized;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // Private browsing or blocked storage — fail silently while keeping runtime state working.
  }
  return normalized;
}

/**
 * Cycle to the next theme preference: light -> amoled -> auto -> light.
 */
export function getNextTheme(currentPreference) {
  const current = normalizeTheme(currentPreference, 'light');
  const idx = AVAILABLE_THEMES.indexOf(current);
  return AVAILABLE_THEMES[(idx + 1) % AVAILABLE_THEMES.length];
}

/**
 * Apply the resolved theme and preference metadata to the document root
 * and synchronize native browser chrome (<meta name="theme-color"> and color-scheme).
 */
export function applyThemeToDocument(preference, targetDocument = typeof document !== 'undefined' ? document : null) {
  const normalized = normalizeTheme(preference, 'light');
  const effective = resolveEffectiveTheme(normalized);
  if (!targetDocument?.documentElement) {
    return { preference: normalized, effective };
  }

  const root = targetDocument.documentElement;
  root.setAttribute('data-theme', effective);
  root.setAttribute('data-theme-preference', normalized);
  root.style.colorScheme = effective === 'amoled' ? 'dark' : 'light';

  const chromeColor = THEME_CHROME_COLORS[effective];
  const meta = targetDocument.querySelector?.('meta[name="theme-color"]');
  if (meta && typeof meta.setAttribute === 'function') {
    meta.setAttribute('content', chromeColor);
  }

  return { preference: normalized, effective };
}

/**
 * Subscribe to OS color-scheme changes with legacy MediaQueryList fallback.
 */
export function subscribeSystemTheme(onChange) {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return () => {};
  }
  try {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (event) => {
      onChange?.(event.matches ? 'amoled' : 'light');
    };
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', handler);
      return () => mq.removeEventListener('change', handler);
    }
    if (typeof mq.addListener === 'function') {
      mq.addListener(handler);
      return () => mq.removeListener(handler);
    }
  } catch {
    // Ignore unsupported matchMedia implementations.
  }
  return () => {};
}

/**
 * Subscribe to theme changes performed in other browser tabs.
 */
export function subscribeCrossTabTheme(onChange) {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {};
  }
  const handler = (event) => {
    if (event.key === THEME_STORAGE_KEY && event.newValue !== null) {
      onChange?.(normalizeTheme(event.newValue, 'auto'));
    }
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}

/**
 * Run a DOM theme transition cleanly using View Transitions when supported
 * and the user has not requested reduced motion.
 */
export function runThemeTransition(callback) {
  if (
    typeof document !== 'undefined' &&
    typeof document.startViewTransition === 'function' &&
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    document.startViewTransition(callback);
  } else {
    callback();
  }
}
