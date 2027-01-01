import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../contexts/AppContext';
import { ToastProvider } from '../components/ToastProvider';
import Dashboard from '../pages/Dashboard';

vi.mock('../services/api', () => ({
  api: {
    getTransactions: vi.fn().mockResolvedValue([]),
    getAccounts: vi.fn().mockResolvedValue([]),
  },
  CURRENCIES: {
    INR: { symbol: '₹', name: 'Indian Rupee' },
    USD: { symbol: '$', name: 'US Dollar' },
  },
  getStoredToken: vi.fn(() => 'mock-token'),
}));

describe('Dashboard Hierarchy & Correctness (Acceptance Criteria SC-1 to SC-6)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-15T12:00:00.000Z'));
    window.__TEST_DATE__ = '2026-09-15T12:00:00.000Z';
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.__TEST_DATE__ = '2026-09-30T12:00:00.000Z';
  });

  const sampleTransactions = [
    { id: '1', amount: 50000, type: 'income', category: 'Salary', date: '2026-09-01T10:00:00.000Z', is_deleted: false },
    { id: '2', amount: 15000, type: 'expense', category: 'Rent', date: '2026-09-02T10:00:00.000Z', is_deleted: false },
    { id: '3', amount: 4000, type: 'expense', category: 'Groceries', date: '2026-09-03T10:00:00.000Z', is_deleted: false },
    { id: '4', amount: 2000, type: 'expense', category: 'Dining', date: '2026-09-04T10:00:00.000Z', is_deleted: false },
    { id: '5', amount: 1200, type: 'expense', category: 'Utilities', date: '2026-09-05T10:00:00.000Z', is_deleted: false },
    { id: '6', amount: 800, type: 'expense', category: 'Transport', date: '2026-09-06T10:00:00.000Z', is_deleted: false },
  ];

  const mockContextValue = {
    transactions: sampleTransactions,
    accounts: [{ id: 'acc-1', name: 'Checking', initial_balance: 10000, is_active: true }],
    user: { monthly_goal: 20000, preferred_currency: 'INR' },
    loading: false,
    formatCurrency: (val) => `₹${Number(val || 0).toLocaleString('en-IN')}`,
    currencySymbol: '₹',
    theme: 'dark',
    deleteTransaction: vi.fn(),
    createTransaction: vi.fn(),
    updateTransaction: vi.fn(),
    fetchTransactions: vi.fn(),
  };

  const renderDashboard = (customContext = {}) => {
    const value = { ...mockContextValue, ...customContext };
    return render(
      <MemoryRouter>
        <ToastProvider>
          <AppContext.Provider value={value}>
            <Dashboard />
          </AppContext.Provider>
        </ToastProvider>
      </MemoryRouter>
    );
  };

  it('SC-1: renders Total Balance with dominant hero typography and tabular numerals', () => {
    renderDashboard();
    const heroCard = document.querySelector('.bento-hero');
    expect(heroCard).toBeTruthy();

    const balanceHeader = heroCard.querySelector('h2');
    expect(balanceHeader).toBeTruthy();
    expect(balanceHeader.style.fontVariantNumeric).toBe('tabular-nums');

    const trendWrap = heroCard.querySelector('.fis-chart-wrap, .fis-chart-empty');
    expect(trendWrap).toBeTruthy();
  });

  it('SC-2: caps Recent Transactions teaser to exactly 6 items and renders "View all transactions →"', () => {
    const sevenTxns = [
      ...sampleTransactions,
      { id: '7', amount: 500, type: 'expense', category: 'Coffee', date: '2026-09-07T10:00:00.000Z', is_deleted: false },
    ];
    renderDashboard({ transactions: sevenTxns });
    const recentCard = document.querySelector('.bento-recent');
    expect(recentCard).toBeTruthy();

    const txItems = recentCard.querySelectorAll('.bt-item');
    expect(txItems.length).toBe(6);

    const viewAllLink = recentCard.querySelector('.bt-view-all-btn');
    expect(viewAllLink).toBeTruthy();
    expect(viewAllLink.textContent).toContain('View all 7 transactions →');
    expect(viewAllLink.getAttribute('href')).toBe('/transactions');
  });

  it('SC-3: displays EmptyTransactionState and hides "View all" when transaction count is 0', () => {
    renderDashboard({ transactions: [] });
    const recentCard = document.querySelector('.bento-recent');
    expect(recentCard).toBeTruthy();

    expect(recentCard.querySelector('.bt-view-all-btn')).toBeNull();
    expect(screen.getByText(/Start your journey/i)).toBeTruthy();
  });

  it('SC-4: eliminates bento-insight-pill from header and renders calm KPI strip with delta badges', () => {
    renderDashboard();
    // SC-4a: bento-insight-pill is deleted
    expect(document.querySelector('.bento-insight-pill')).toBeNull();

    // SC-4b: Calm KPI strip exists with delta badges
    const strip = document.querySelector('.dashboard-quick-stats-strip');
    expect(strip).toBeTruthy();
    const pills = strip.querySelectorAll('.dqs-pill');
    expect(pills.length).toBe(3);
    expect(strip.textContent).toContain('Savings Rate:');
    expect(strip.textContent).toContain('Top Expense:');
    expect(strip.textContent).toContain('Daily Avg Spend:');
  });

  it('SC-5: renders steady notice only when there are fewer than 2 Net Worth points; otherwise always charts', () => {
    // 0 transactions -> no points -> steady notice, no chart.
    renderDashboard({ transactions: [] });
    let netWorthCard = document.querySelector('.bento-networth');
    expect(netWorthCard).toBeTruthy();
    expect(netWorthCard.querySelector('.recharts-responsive-container')).toBeNull();
    expect(netWorthCard.textContent).toContain('No balance history to display yet.');

    // 1 transaction -> window expands to a 7-day span, so the chart renders
    // a visible trajectory instead of collapsing to one un-drawable point.
    cleanup();
    renderDashboard({
      transactions: [{ id: '1', amount: 1000, type: 'income', category: 'Salary', date: '2026-09-01T10:00:00.000Z' }],
      accounts: [{ id: 'acc-1', initial_balance: 5000, is_active: true }],
    });
    netWorthCard = document.querySelector('.bento-networth');
    expect(netWorthCard).toBeTruthy();
    expect(netWorthCard.querySelector('.recharts-responsive-container')).toBeTruthy();
  });

  it('SC-6: accurately computes Savings Goal surplus and displays 100%+ and surplus amount', () => {
    // Income = 50,000, Expense = 23,000 => Net = 27,000. Goal = 20,000 => Surplus = 7,000
    renderDashboard({
      user: { monthly_goal: 20000, preferred_currency: 'INR' },
    });

    const goalCard = document.querySelector('.bento-goal');
    expect(goalCard).toBeTruthy();

    // Percentage displays raw percentage or 100%+
    const pct = goalCard.querySelector('.bg-pct');
    expect(pct.textContent).toMatch(/(135%|100%\+)/);

    // Nudge displays exact surplus
    const nudge = goalCard.querySelector('.bg-nudge');
    expect(nudge.textContent).toMatch(/Goal met · \+.*7,000.*surplus/);
  });

  it('SC-7: displays distinct Total Credits and Total Debits subtitles and a dedicated Net Cashflow card', () => {
    renderDashboard();
    const incomeCard = document.querySelector('.bento-income');
    const expenseCard = document.querySelector('.bento-expense');
    expect(incomeCard).toBeTruthy();
    expect(expenseCard).toBeTruthy();

    // Verify Income and Expense cards no longer falsely duplicate "Net Cashflow"
    expect(incomeCard.textContent).toContain('Total Credits');
    expect(incomeCard.textContent).not.toContain('Net Cashflow');
    expect(expenseCard.textContent).toContain('Total Debits');
    expect(expenseCard.textContent).not.toContain('Net Cashflow');

    // Verify dedicated Net Cashflow card exists with correct derived balance
    const netCashflowCard = document.querySelector('.net-cashflow-card');
    expect(netCashflowCard).toBeTruthy();
    expect(netCashflowCard.textContent).toContain('Net Cashflow');
    // Income (50,000) - Expense (23,000) = +27,000
    expect(netCashflowCard.textContent).toContain('+₹27,000');
  });

  it('shows an older expense spike even when recent days only contain income', () => {
    renderDashboard({ transactions: [
      { id:'old-expense', type:'expense', amount:500, category:'Food', date:'2026-08-01' },
      { id:'recent-income', type:'income', amount:1000, category:'Salary', date:'2026-09-14' },
    ] });
    const spikes = document.querySelector('.bento-expense-spikes');
    expect(spikes).toBeTruthy();
    expect(within(spikes).queryByText('No expenses in the selected filters.')).toBeNull();
    expect(within(spikes).getByRole('img', { name: /1 Aug:.*500/i })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Last 7 Days/i }));
    expect(within(spikes).getByText('No expenses in the selected filters.')).toBeTruthy();
  });

  it('uses the stored minor-unit amount for same-currency ledger entries', () => {
    renderDashboard({ transactions: [
      { id:'minor-income', type:'income', amount:0.31, amount_minor:30, currency:'INR', category:'Salary', date:'2026-09-01' },
      { id:'minor-expense', type:'expense', amount:0.3, amount_minor:30, currency:'INR', category:'Food', date:'2026-09-02' },
    ] });
    expect(document.querySelector('.net-cashflow-card')).toHaveTextContent('Balanced Cash Flow');
  });

  it('uses currency minor units so decimal totals produce a balanced status', () => {
    renderDashboard({ transactions: [
      { id: 'i', type: 'income', amount: 0.3, category: 'Salary', date: '2026-09-01' },
      { id: 'e1', type: 'expense', amount: 0.1, category: 'Food', date: '2026-09-02' },
      { id: 'e2', type: 'expense', amount: 0.2, category: 'Travel', date: '2026-09-03' },
    ] });
    expect(document.querySelector('.net-cashflow-card')).toHaveTextContent('Balanced Cash Flow');
    expect(document.querySelector('.savings-overview-card')).toHaveTextContent('Income equals expenses');
  });

  it('uses validated all-time cash flow for the card history without opening balances or transfers', () => {
    renderDashboard({ transactions: [
      { id: 'a', type: 'income', amount: 1000, category: 'Salary', date: '2026-09-01' },
      { id: 'b', type: 'expense', amount: 300, category: 'Food', date: '2026-09-02' },
      { id: 'c', type: 'expense', amount: 500, entry_kind: 'transfer', category: 'Transfer', date: '2026-09-03' },
      { id: 'd', type: 'income', amount: 200, category: 'Other', date: '2026-09-20' },
    ] });
    const card = document.querySelector('.net-cashflow-card');
    expect(card).toHaveTextContent('+₹700');
    expect(card).toHaveTextContent('Positive Cash Flow');
    const points = within(card).getAllByRole('button');
    expect(points).toHaveLength(2);
    expect(points[1]).toHaveAttribute('aria-label', expect.stringContaining('700'));
  });

  it('renders the Financial Distribution Ring inside the Available Balance card and preserves sync metadata', () => {
    const rows = [
      { id:'linked-1', account_id:'acc-1', type:'income', amount:100, category:'Salary', date:'2026-09-01' },
      { id:'linked-2', account_id:'acc-1', type:'expense', amount:25, category:'Food', date:'2026-09-02' },
    ];
    const { rerender } = renderDashboard({ transactions: rows, financialDataFetchedAt: new Date('2026-09-15T10:00:00Z').getTime() });
    const card = document.querySelector('.bento-balance-primary');
    expect(card.querySelector('.fdr-wrap')).toBeTruthy();
    expect(card.querySelector('.fdr-value')?.textContent).toBe('75.0%');
    expect(card.textContent).toContain('Last synced');
    rerender(<MemoryRouter><ToastProvider><AppContext.Provider value={{ ...mockContextValue, transactions: [...rows, { id:'transfer', type:'expense', entry_kind:'transfer', amount:1, date:'2026-09-03' }] }}><Dashboard /></AppContext.Provider></ToastProvider></MemoryRouter>);
    expect(document.querySelector('.bento-balance-primary .fdr-wrap')).toBeTruthy();
    expect(document.querySelector('.bento-balance-primary').textContent).not.toContain('Balance history unavailable');
  });

  it('does not draw a balance history using present-day exchange rates', () => {
    renderDashboard({ transactions: [
      { id:'foreign-1', account_id:'acc-1', type:'income', amount:100, currency:'USD', category:'Salary', date:'2026-09-01' },
      { id:'foreign-2', account_id:'acc-1', type:'expense', amount:25, currency:'USD', category:'Food', date:'2026-09-02' },
    ] });
    expect(document.querySelector('.bento-balance-primary .balance-history')).toBeNull();
  });

  it('SC-8: renders prominent Available Balance hero card right below header', () => {
    renderDashboard();
    const balanceHero = document.querySelector('.dashboard-balance-hero');
    expect(balanceHero).toBeTruthy();
    expect(balanceHero.textContent).toContain('Available Balance');
    expect(balanceHero.textContent).toContain('Positive balance');
  });
  it('updates period totals without changing the all-time balance', () => {
    renderDashboard({ transactions: [
      { id: 'income-old', amount: 1000, type: 'income', category: 'Salary', date: '2026-08-01' },
      { id: 'income-current', amount: 500, type: 'income', category: 'Salary', date: '2026-09-10' },
      { id: 'expense-current', amount: 120, type: 'expense', category: 'Food', date: '2026-09-11' },
    ] });
    fireEvent.click(screen.getByRole('button', { name: /This Month/i }));
    expect(screen.getByRole('region', { name: /Total Income:.*500/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /Total Expenses:.*120/i })).toBeTruthy();
    expect(screen.getByRole('button', { name: /This Month/i })).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.dashboard-balance-hero').textContent).toContain('All-time Income');
    expect(document.querySelector('.dashboard-balance-hero').textContent).toContain('1,500');
  });

  it('excludes tomorrow and calculates the 30-day average using exactly 30 calendar days', () => {
    renderDashboard({ transactions: [
      { id: 'old', amount: 300, type: 'expense', category: 'Food', date: '2026-08-16' },
      { id: 'included', amount: 600, type: 'expense', category: 'Food', date: '2026-08-17' },
      { id: 'future', amount: 900, type: 'income', category: 'Salary', date: '2026-09-16' },
    ] });
    fireEvent.click(screen.getByRole('button', { name: /All Time/i }));
    const strip = document.querySelector('.dashboard-quick-stats-strip');
    expect(strip.textContent).toContain('₹20');
    expect(screen.getByRole('region', { name: /Total Income:.*₹0/i })).toBeTruthy();
    expect(screen.getByRole('region', { name: /Total Expenses:.*900/i })).toBeTruthy();
    expect(strip.textContent).toContain('No income');
  });

});
