import React, { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Briefcase, ChevronRight, Cloud, Coins, Eye, EyeOff, HelpCircle, Keyboard, Languages, LogOut, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Search, Settings, Sparkles, Sun, Users } from 'lucide-react';
import { LANGUAGES } from '../services/i18n';

/** Non-modal profile popover. Financial values and actions are supplied by the app shell. */
export default function ProfileDropdown({ userInfo, formattedBalance, financialSummary, balanceAmount, financialUnavailable, balanceVisible, onToggleBalance, fmt, currencySymbol, lang, t, onLanguageChange, themePreference, onSetTheme, onToggleTheme, onClose, navigate, logout, sidebarOpen, onToggleSidebar, onOpenShortcuts, onOpenCmdPalette, onOpenHelp, onOpenTour, toggleSync, syncEnabled, syncCopy, isBackgroundSyncing, onShowConverter, onShowAI }) {
  const identityRef = useRef(null);
  const [failedAvatarSrc, setFailedAvatarSrc] = useState(null);
  const avatarFailed = Boolean(userInfo.avatar) && failedAvatarSrc === userInfo.avatar;
  const reducedMotion = useReducedMotion();
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || '');
  const modifier = isMac ? '⌘' : 'Ctrl';
  const tr = (key, fallback) => { const value = t?.(key); return value && value !== key ? value : fallback; };
  const run = action => { onClose(); action?.(); };
  const money = amount => typeof fmt === 'function' ? fmt(amount) : `${currencySymbol}${Number(amount || 0).toLocaleString(lang || 'en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  useEffect(() => { identityRef.current?.focus({ preventScroll: true }); }, []);
  return (
    <motion.div id="profile-identity-hub" className="profile-hub" role="dialog" aria-label="Profile and preferences"
      initial={reducedMotion ? false : { opacity: 0, y: -8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: reducedMotion ? 0 : 0.18 }} onClick={event => event.stopPropagation()}>
      <button ref={identityRef} type="button" className="profile-hub__identity" onClick={() => run(() => navigate('/settings?tab=profile'))}>
        <span className="profile-hub__avatar" aria-hidden="true">{userInfo.isBase64Avatar && !avatarFailed ? <img src={userInfo.avatar} alt="" onError={() => setFailedAvatarSrc(userInfo.avatar)} /> : userInfo.isBase64Avatar ? (userInfo.displayName?.charAt(0) || 'U').toUpperCase() : userInfo.avatar}</span>
        <span className="profile-hub__identity-copy"><strong>{userInfo.displayName}</strong><small><Briefcase size={13} aria-hidden="true" /> {userInfo.role || tr('personal_account', 'Personal account')}</small></span>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
      <section className="profile-hub__finance" aria-label="Financial overview">
        <div className="profile-hub__finance-heading"><span>{tr('total_balance', 'Total balance')}</span><button type="button" className="profile-hub__visibility" onClick={onToggleBalance} aria-label={balanceVisible ? 'Hide financial amounts' : 'Show financial amounts'} aria-pressed={!balanceVisible}>{balanceVisible ? <Eye size={18} /> : <EyeOff size={18} />}</button></div>
        <strong className={`profile-hub__balance ${balanceVisible && !financialUnavailable && balanceAmount < 0 ? 'is-negative' : ''}`}>{!balanceVisible ? '••••••' : financialUnavailable ? '—' : formattedBalance}</strong>
        <div className="profile-hub__metrics">
          <div><span>Net cash flow</span><strong className={financialSummary?.net < 0 ? 'is-negative' : 'is-positive'}>{!balanceVisible ? '••••••' : financialUnavailable ? '—' : money(financialSummary?.net)}</strong></div>
          <div><span>{tr('savings_rate', 'Savings rate')}</span><strong className="is-savings">{!balanceVisible ? '••%' : financialUnavailable || financialSummary?.rate == null ? '—' : `${financialSummary.rate}%`}</strong></div>
        </div>
        {financialUnavailable && balanceVisible && <small className="profile-hub__unavailable">Some financial data is unavailable.</small>}
        <small className="profile-hub__context">Income less expenses · all time</small>
      </section>
      <div className="profile-hub__group"><p className="profile-hub__group-label">Account &amp; preferences</p>
        <button type="button" className="profile-hub__item" onClick={() => run(() => navigate('/settings'))}><Settings size={18} /><span>{tr('settings', 'Settings')}</span></button>
        <button type="button" className="profile-hub__item" onClick={() => run(() => navigate('/settings?tab=users'))}><Users size={18} /><span>{tr('manage_users', 'Manage Users')}</span></button>
        <label className="profile-hub__item profile-hub__language"><Languages size={18} /><span>{tr('language', 'Language')}</span><select aria-label={tr('language', 'Language')} value={lang || 'en'} onChange={event => onLanguageChange?.(event.target.value)}>{Object.entries(LANGUAGES).map(([code, info]) => <option key={code} value={code}>{info.name}</option>)}</select></label>
      </div>
      <div className="profile-hub__group"><p className="profile-hub__group-label">Productivity</p>
        <button type="button" className="profile-hub__item" onClick={() => run(onOpenCmdPalette)}><Search size={18} /><span>{tr('global_search', 'Global Search')}</span><kbd>{modifier} K</kbd></button>
        <button type="button" className="profile-hub__item" onClick={() => run(onOpenShortcuts)}><Keyboard size={18} /><span>{tr('shortcuts', 'Keyboard Shortcuts')}</span><kbd>?</kbd></button>
        <button type="button" className="profile-hub__item profile-hub__desktop" onClick={() => run(onToggleSidebar)}>{sidebarOpen ? <PanelLeftClose size={18} /> : <PanelLeftOpen size={18} />}<span>{sidebarOpen ? tr('collapse_sidebar', 'Collapse Sidebar') : tr('expand_sidebar', 'Expand Sidebar')}</span><kbd>{modifier} B</kbd></button>
      </div>
      <div className="profile-hub__group"><p className="profile-hub__group-label">Support &amp; guidance</p>
        <button type="button" className="profile-hub__item" onClick={() => run(onOpenHelp)}><HelpCircle size={18} /><span>{tr('help_center', 'Help & Knowledge Base')}</span></button>
        <button type="button" className="profile-hub__item" onClick={() => run(onOpenTour)}><Sparkles size={18} /><span>{tr('onboarding_tour', 'Platform Onboarding Tour')}</span></button>
      </div>
      <div className="profile-hub__group profile-hub__mobile"><p className="profile-hub__group-label">Tools</p>
        <button type="button" className="profile-hub__item" onClick={toggleSync} disabled={isBackgroundSyncing} aria-pressed={syncEnabled}><Cloud size={18} /><span>Cloud sync · {syncCopy}</span></button>
        <button type="button" className="profile-hub__item" onClick={() => run(onShowConverter)}><Coins size={18} /><span>{tr('converter', 'Currency Converter')}</span></button>
        <button type="button" className="profile-hub__item" onClick={() => run(onShowAI)}><Sparkles size={18} /><span>{tr('ai_assistant', 'AI Assistant')}</span></button>
      </div>
      <div className="profile-hub__appearance"><span>{tr('theme', 'Appearance')}</span><div role="group" aria-label="Appearance" className="profile-hub__themes">{[{ id: 'light', label: 'Light', Icon: Sun }, { id: 'amoled', label: 'OLED dark', Icon: Moon }, { id: 'auto', label: 'System', Icon: Monitor }].map(({ id, label, Icon }) => <button type="button" key={id} aria-label={label} aria-pressed={(themePreference || 'auto') === id} onClick={() => onSetTheme ? onSetTheme(id) : onToggleTheme?.()}><Icon size={17} /></button>)}</div></div>
      <div className="profile-hub__footer"><button type="button" className="profile-hub__item profile-hub__logout" onClick={() => run(logout)}><LogOut size={18} /><span>{tr('logout', 'Log Out')}</span><ChevronRight size={16} /></button></div>
    </motion.div>
  );
}
