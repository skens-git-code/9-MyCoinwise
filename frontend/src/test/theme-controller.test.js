import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  THEME_STORAGE_KEY,
  AVAILABLE_THEMES,
  THEME_CHROME_COLORS,
  normalizeTheme,
  resolveEffectiveTheme,
  readStoredTheme,
  persistTheme,
  getNextTheme,
  applyThemeToDocument,
  subscribeSystemTheme,
  subscribeCrossTabTheme,
} from '../utils/themeController';

const luminance = (hex) => {
  const [r, g, b] = hex
    .replace('#', '')
    .match(/.{2}/g)
    .map((c) => parseInt(c, 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrastRatio = (fg, bg) => {
  const [l1, l2] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
};

describe('ThemeController centralized architecture', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.removeAttribute('data-theme-preference');
    document.documentElement.style.colorScheme = '';
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', '#ffffff');
    vi.restoreAllMocks();
  });

  it('normalizes valid preferences, legacy aliases, and invalid values', () => {
    expect(AVAILABLE_THEMES).toEqual(['light', 'amoled', 'auto']);
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('amoled')).toBe('amoled');
    expect(normalizeTheme('auto')).toBe('auto');
    expect(normalizeTheme('dark')).toBe('amoled');
    expect(normalizeTheme('system')).toBe('auto');
    expect(normalizeTheme('AMOLED')).toBe('amoled');
    expect(normalizeTheme('neon-pink', 'light')).toBe('light');
    expect(normalizeTheme(null, 'auto')).toBe('auto');
  });

  it('persists and reads theme preferences safely across errors', () => {
    persistTheme('amoled');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('amoled');
    expect(readStoredTheme('light')).toBe('amoled');

    // Intercept reliably across BOTH Node 22 jsdom Storage.prototype AND Node 25 polyfilled localStorage
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    const throwingStorage = {
      getItem: vi.fn(() => {
        throw new Error('Blocked');
      }),
      setItem: vi.fn(() => {
        throw new Error('QuotaExceeded');
      }),
      removeItem: vi.fn(() => {
        throw new Error('Blocked');
      }),
      clear: vi.fn(),
    };
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      writable: true,
      value: throwingStorage,
    });
    try {
      expect(readStoredTheme('light')).toBe('light');
      expect(readStoredTheme('amoled')).toBe('amoled');
      expect(() => persistTheme('amoled')).not.toThrow();
      expect(throwingStorage.getItem).toHaveBeenCalledWith(THEME_STORAGE_KEY);
      expect(throwingStorage.setItem).toHaveBeenCalledWith(THEME_STORAGE_KEY, 'amoled');
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'localStorage', originalDescriptor);
      }
    }
  });

  it('handles missing storage, corrupted values, and repeated theme changes cleanly', () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    try {
      expect(readStoredTheme('light')).toBe('light');
      expect(() => persistTheme('amoled')).not.toThrow();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(window, 'localStorage', originalDescriptor);
      }
    }

    localStorage.setItem(THEME_STORAGE_KEY, '{corrupt json!!!');
    expect(readStoredTheme('light')).toBe('light');
    persistTheme('light');
    persistTheme('amoled');
    persistTheme('auto');
    expect(readStoredTheme('light')).toBe('auto');
  });

  it('cycles light -> amoled -> auto -> light deterministically', () => {
    expect(getNextTheme('light')).toBe('amoled');
    expect(getNextTheme('amoled')).toBe('auto');
    expect(getNextTheme('auto')).toBe('light');
  });

  it('resolves system/auto theme via prefers-color-scheme', () => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    expect(resolveEffectiveTheme('auto')).toBe('amoled');
    expect(resolveEffectiveTheme('light')).toBe('light');

    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    expect(resolveEffectiveTheme('auto')).toBe('light');
    expect(resolveEffectiveTheme('amoled')).toBe('amoled');
  });

  it('applies data-theme, data-theme-preference, color-scheme, and theme-color meta', () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true });
    const res = applyThemeToDocument('auto');
    expect(res).toEqual({ preference: 'auto', effective: 'amoled' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('amoled');
    expect(document.documentElement.getAttribute('data-theme-preference')).toBe('auto');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(document.querySelector('meta[name="theme-color"]').getAttribute('content')).toBe(
      THEME_CHROME_COLORS.amoled
    );

    const lightRes = applyThemeToDocument('light');
    expect(lightRes).toEqual({ preference: 'light', effective: 'light' });
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(document.documentElement.getAttribute('data-theme-preference')).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(document.querySelector('meta[name="theme-color"]').getAttribute('content')).toBe(
      THEME_CHROME_COLORS.light
    );
  });

  it('notifies subscribers on OS color-scheme changes and cross-tab storage events', () => {
    let osListener;
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn((_evt, fn) => { osListener = fn; }),
      removeEventListener: vi.fn(),
    });
    const onOsChange = vi.fn();
    const unsubOs = subscribeSystemTheme(onOsChange);
    osListener({ matches: true });
    expect(onOsChange).toHaveBeenCalledWith('amoled');
    unsubOs();

    const onTabChange = vi.fn();
    const unsubTab = subscribeCrossTabTheme(onTabChange);
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY, newValue: 'dark' }));
    expect(onTabChange).toHaveBeenCalledWith('amoled');
    unsubTab();
  });

  it('verifies WCAG 2.2 AA contrast (>= 4.5:1) across all foundational Light, AMOLED, and accent pairs', () => {
    const pairs = [
      // Light mode
      ['Light primary text / page', '#101010', '#F3F5F2'],
      ['Light primary text / surface', '#101010', '#FFFFFF'],
      ['Light secondary text / surface', '#52525B', '#FFFFFF'],
      ['Light muted text / surface', '#62626B', '#FFFFFF'],
      ['Light income / surface', '#047857', '#FFFFFF'],
      ['Light expense / surface', '#BE123C', '#FFFFFF'],
      ['Light interactive accent / surface', '#5B21B6', '#FFFFFF'],
      // AMOLED dark mode
      ['AMOLED primary text / canvas', '#F8FAFC', '#000000'],
      ['AMOLED primary text / primary surface', '#F8FAFC', '#121212'],
      ['AMOLED secondary text / primary surface', '#D4D4D8', '#121212'],
      ['AMOLED muted text / primary surface', '#A1A1AA', '#121212'],
      ['AMOLED income / primary surface', '#34D399', '#121212'],
      ['AMOLED expense / primary surface', '#FB7185', '#121212'],
      ['AMOLED interactive accent / primary surface', '#B8A8FF', '#121212'],
      // Shared bright accent surfaces
      ['on-lime / Electric lime', '#101010', '#DAFC88'],
      ['on-lavender / Premium lavender', '#101010', '#A99AF5'],
      ['on-amber / Warm amber', '#101010', '#FFD18A'],
      ['on-teal / Vibrant teal', '#101010', '#67DCC3'],
    ];

    for (const [label, fg, bg] of pairs) {
      expect(contrastRatio(fg, bg), `${label} (${fg} on ${bg})`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
