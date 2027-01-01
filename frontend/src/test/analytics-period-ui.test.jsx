import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppStateContext, AppActionsContext } from '../contexts/AppContext';
import { ToastProvider } from '../components/ToastProvider';
import Analytics from '../pages/Analytics';
vi.mock('../services/api', () => ({ api: {}, getStoredToken: vi.fn(() => null) }));

describe('analytics period consistency', () => {
  it('uses only selected-period expenses and excludes transfers', () => {
    const today = new Date();
    const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 10, 12);
    const state = { user: { id: 'demo' }, currency: 'INR', currencyInfo: {symbol: '₹'}, accounts: [], theme: 'light', loading: false, transactions: [
      {id:'old', type:'expense', amount:500, category:'Food', date:lastMonth.toISOString()},
      {id:'transfer', type:'expense', entry_kind:'transfer', amount:10000, category:'Transfer', date:today.toISOString()},
      {id:'income', type:'income', amount:2000, category:'Salary', date:today.toISOString()},
    ] };
    render(<MemoryRouter><AppStateContext.Provider value={state}><AppActionsContext.Provider value={{fmt: n => `₹${Number(n).toFixed(0)}`, refetch: vi.fn()}}><ToastProvider><Analytics /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
    expect(screen.getByText('No expenses in the selected period.')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: /compare period/i }), { target: { value: 'all' } });
    expect(screen.getByRole('combobox', { name: /compare period/i })).toHaveValue('all');
    const weekly = screen.getByRole('heading', { name: 'Weekly Spending Patterns' }).closest('.weekly-spending-card');
    expect(within(weekly).getAllByText('₹500').length).toBeGreaterThan(0);
    expect(within(weekly).queryByText('₹10000')).not.toBeInTheDocument();
  });

  it('uses the same local transaction day for summary and charts at a month boundary', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-09-15T12:00:00Z'));
    try {
      const state = { user: { id:'demo' }, currency:'INR', currencyInfo:{symbol:'₹'}, accounts:[], theme:'light', loading:false, transactions:[
        {id:'first', type:'expense', amount:500, category:'Food', date:'2026-09-01'},
        {id:'previous', type:'expense', amount:300, category:'Rent', date:'2026-08-31'},
      ] };
      render(<MemoryRouter><AppStateContext.Provider value={state}><AppActionsContext.Provider value={{fmt: n => `₹${Number(n).toFixed(0)}`, refetch: vi.fn()}}><ToastProvider><Analytics /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
      const outflow = screen.getByText('Period Outflow').closest('.stat-card');
      expect(within(outflow).getByText('-₹500')).toBeInTheDocument();
      const weekly = screen.getByRole('heading', { name: 'Weekly Spending Patterns' }).closest('.weekly-spending-card');
      expect(within(weekly).getAllByText('₹500').length).toBeGreaterThan(0);
    } finally { vi.useRealTimers(); }
  });

  it('uses stored minor units consistently for the summary and spending breakdown', () => {
    const today = new Date().toISOString();
    const state = { user:{id:'demo'}, currency:'INR', currencyInfo:{symbol:'₹',fractionDigits:2}, accounts:[], theme:'light', loading:false, transactions:[
      {id:'income', type:'income', amount:.31, amount_minor:30, currency:'INR', category:'Salary', date:today},
      {id:'expense1', type:'expense', amount:.1, amount_minor:10, currency:'INR', category:'Food', date:today},
      {id:'expense2', type:'expense', amount:.2, amount_minor:20, currency:'INR', category:'Travel', date:today},
    ] };
    render(<MemoryRouter><AppStateContext.Provider value={state}><AppActionsContext.Provider value={{fmt:n => `₹${Number(n).toFixed(2)}`, refetch:vi.fn()}}><ToastProvider><Analytics /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
    expect(screen.getByText('Net Position').closest('.stat-card')).toHaveTextContent('₹0.00');
    expect(document.querySelector('.ea-center-amount')).toHaveTextContent('₹0.30');
  });
});
