import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useBalanceVisibility } from '../hooks/useBalanceVisibility';
import { calculateFinancialMetrics, calculateOpeningBalance, normalizeFinancialTransactions } from '../utils/financialMetrics';
import ProfileDropdown from '../components/ProfileDropdown';

const rates = { INR: 1, USD: 80 };
function PrivacyControl({ id, name }) {
  const [visible, toggle] = useBalanceVisibility(id);
  return <button type="button" onClick={toggle}>{name}: {visible ? 'visible' : 'hidden'}</button>;
}

describe('Profile financial identity', () => {
  beforeEach(() => localStorage.clear());
  it('normalizes currencies and excludes duplicates, transfers, deleted and future transactions', () => {
    const txs = [
      { id: 'a', type: 'income', amount: 10, currency: 'USD', date: '2027-01-02' },
      { id: 'a', type: 'income', amount: 10, currency: 'USD', date: '2027-01-02' },
      { id: 'b', type: 'expense', amount: 100, currency: 'INR', date: '2027-01-02' },
      { id: 'c', type: 'income', amount: 10, currency: 'INR', date: '2027-02-01' },
      { id: 'd', type: 'income', amount: 10, currency: 'INR', date: '2027-01-01', entry_kind: 'transfer' },
      { id: 'e', type: 'income', amount: 10, currency: 'INR', date: '2027-01-01', is_deleted: 'true' },
    ];
    const result = normalizeFinancialTransactions(txs, [], 'INR', 2, rates, '2027-01-02');
    expect(calculateFinancialMetrics(result.transactions)).toMatchObject({ income: 800, expense: 100, netSavings: 700 });
    expect(calculateOpeningBalance([{ type: 'bank', initial_balance: 2, currency: 'USD' }], {}, 'INR', 2, rates).value).toBe(160);
    expect(normalizeFinancialTransactions([{ ...txs[0], currency: 'XYZ' }], [], 'INR', 2, rates, '2027-01-02').unavailable).toBe(true);
  });
  it('keeps both controls and the user-scoped preference synchronized', () => {
    localStorage.setItem('budgeta_dash_show_balance_a', 'false');
    const view = render(<><PrivacyControl id="a" name="dashboard" /><PrivacyControl id="a" name="profile" /></>);
    expect(screen.getByRole('button', { name: 'dashboard: hidden' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'profile: hidden' }));
    expect(screen.getByRole('button', { name: 'dashboard: visible' })).toBeInTheDocument();
    expect(localStorage.getItem('budgeta_dash_show_balance_a')).toBe('true');
    localStorage.setItem('budgeta_dash_show_balance_b', 'false');
    view.rerender(<><PrivacyControl id="b" name="dashboard" /><PrivacyControl id="b" name="profile" /></>);
    expect(screen.getByRole('button', { name: 'dashboard: hidden' })).toBeInTheDocument();
  });
  it('masks every financial value and exposes theme controls', () => {
    render(<ProfileDropdown userInfo={{ displayName: 'Alex Rivera', avatar: 'A', role: 'Trader' }} formattedBalance="₹900" financialSummary={{ net: 700, rate: '70.0' }} balanceVisible={false} onToggleBalance={vi.fn()} lang="en" themePreference="amoled" onSetTheme={vi.fn()} onClose={vi.fn()} navigate={vi.fn()} />);
    expect(screen.queryByText('₹900')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show financial amounts' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'OLED dark' })).toHaveAttribute('aria-pressed', 'true');
  });
  it('does not present unavailable conversions as a valid balance', () => {
    render(<ProfileDropdown userInfo={{ displayName: 'Alex', avatar: 'A', role: 'Trader' }} formattedBalance="₹900" financialSummary={{ net: 700, rate: null }} financialUnavailable balanceVisible lang="en" onClose={vi.fn()} navigate={vi.fn()} />);
    expect(screen.queryByText('₹900')).not.toBeInTheDocument();
    expect(screen.getByText('Some financial data is unavailable.')).toBeInTheDocument();
    expect(screen.getAllByText('—')).toHaveLength(3);
  });
  it('renders the supplied full name and profile image without replacing them', () => {
    const { container } = render(<ProfileDropdown userInfo={{ displayName: 'Alexandra Rivera', avatar: '/portrait.png', isBase64Avatar: true, role: 'Trader' }} formattedBalance="₹900" financialSummary={{ net: 700, rate: '70.0' }} balanceVisible lang="en" onClose={vi.fn()} navigate={vi.fn()} />);
    expect(screen.getByRole('button', { name: /Alexandra Rivera/ })).toBeInTheDocument();
    expect(container.querySelector('.profile-hub__avatar img')).toHaveAttribute('src', '/portrait.png');
  });
  it('routes account actions and applies the selected appearance and language', () => {
    const navigate = vi.fn(); const close = vi.fn(); const setTheme = vi.fn(); const setLanguage = vi.fn(); const logout = vi.fn();
    render(<ProfileDropdown userInfo={{ displayName: 'Alex Rivera', avatar: 'A', role: 'Trader' }} formattedBalance="₹900" financialSummary={{ net: 700, rate: '70.0' }} balanceVisible onToggleBalance={vi.fn()} lang="en" themePreference="light" onSetTheme={setTheme} onLanguageChange={setLanguage} onClose={close} navigate={navigate} logout={logout} />);
    fireEvent.click(screen.getByRole('button', { name: 'System' }));
    expect(setTheme).toHaveBeenCalledWith('auto');
    fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'hi' } });
    expect(setLanguage).toHaveBeenCalledWith('hi');
    fireEvent.click(screen.getByRole('button', { name: /Manage Users/i }));
    expect(navigate).toHaveBeenCalledWith('/settings?tab=users');
    fireEvent.click(screen.getByRole('button', { name: /Log Out/i }));
    expect(logout).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledTimes(2);
  });

});
