import { useCallback, useEffect, useState } from 'react';

const EVENT = 'mcw-balance-visibility-change';
const keyFor = userId => `budgeta_dash_show_balance_${userId || 'guest'}`;
const read = key => {
  try { return localStorage.getItem(key) !== 'false'; } catch { return false; }
};

/** Shares the existing per-user Dashboard preference across the app and tabs. */
export function useBalanceVisibility(userId) {
  const key = keyFor(userId);
  const [state, setState] = useState(() => ({ key, visible: read(key) }));
  const visible = state.key === key ? state.visible : read(key);
  useEffect(() => {
    const sync = event => {
      if (event.type === 'storage' && event.key !== key) return;
      if (event.type === EVENT && event.detail?.key !== key) return;
      setState({ key, visible: event.type === EVENT && typeof event.detail?.visible === 'boolean' ? event.detail.visible : read(key) });
    };
    window.addEventListener(EVENT, sync);
    window.addEventListener('storage', sync);
    return () => { window.removeEventListener(EVENT, sync); window.removeEventListener('storage', sync); };
  }, [key]);
  const toggle = useCallback(() => {
    const next = !visible;
    try { localStorage.setItem(key, String(next)); } catch { /* Keep the in-memory preference. */ }
    setState({ key, visible: next });
    window.dispatchEvent(new CustomEvent(EVENT, { detail: { key, visible: next } }));
  }, [key, visible]);
  return [visible, toggle];
}
