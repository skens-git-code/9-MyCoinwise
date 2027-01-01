import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import MobileDashboardOverview from '../components/MobileDashboardOverview';

const overview = {
  balance: '₹2,608.40', income: '₹6,200.00', expenses: '₹3,591.60', cashflow: '+₹2,608.40',
  balanceValue: 2608.4, incomeValue: 6200, expensesValue: 3591.6, cashflowValue: 2608.4, savingsRateValue: 42.1,
  retention: 42.07096774193549, spent: 57.92903225806451, dailyAverage: '₹119.72',
  topExpense: 'Transport', topExpenseShare: 100, savingsRate: '42.1%', showBalance: true,
  onToggleBalance: vi.fn(), onAdd: vi.fn(), onRefresh: vi.fn(), onShare: vi.fn(), onExport: vi.fn(),
};

describe('Mobile dashboard overview', () => {
  it('keeps distribution separate from four consistently structured metrics', () => {
    render(<MobileDashboardOverview {...overview} />);
    const metrics = screen.getByRole('region', { name: 'Financial metrics' });
    expect(within(metrics).getAllByRole('article')).toHaveLength(4);
    expect(within(metrics).getByRole('heading', { name: 'Net cashflow' })).toBeTruthy();
    expect(within(metrics).getByRole('meter')).toHaveAttribute('aria-valuetext', '42.1 percent of income');
    expect(screen.getByText('Selected-period savings rate')).toBeTruthy();
  });
  it('preserves add, refresh, export, share, and keyboard dismissal', () => {
    render(<MobileDashboardOverview {...overview} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add transaction' }));
    expect(overview.onAdd).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh dashboard' }));
    expect(overview.onRefresh).toHaveBeenCalledOnce();
    const more = screen.getByRole('button', { name: 'More dashboard actions' });
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    expect(overview.onExport).toHaveBeenCalledOnce();
    fireEvent.click(more);
    fireEvent.click(screen.getByRole('button', { name: 'Share dashboard' }));
    expect(overview.onShare).toHaveBeenCalledOnce();
    fireEvent.click(more);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(more);
  });
  it('masks monetary amounts and keeps the visibility control available', () => {
    render(<MobileDashboardOverview {...overview} showBalance={false} />);
    expect(screen.queryByText('₹2,608.40')).toBeNull();
    expect(screen.queryByText('+₹2,608.40')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show overview amounts' }));
    expect(overview.onToggleBalance).toHaveBeenCalledOnce();
  });
  it('handles missing income and negative retention without invalid meter values', () => {
    const { rerender } = render(<MobileDashboardOverview {...overview} incomeValue={0} expensesValue={0} cashflowValue={0} />);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByText('No income recorded')).toBeTruthy();
    rerender(<MobileDashboardOverview {...overview} incomeValue={1000} expensesValue={1200} cashflowValue={-200} />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByText('Expenses exceed income')).toBeTruthy();
  });
  it('uses the financial sign for balance, cashflow, retention and selected-period savings', () => {
    const { rerender } = render(<MobileDashboardOverview {...overview} />);
    expect(screen.getByText('₹2,608.40')).toHaveClass('mobile-overview-value-positive');
    expect(screen.getByText('+₹2,608.40').closest('article')).toHaveClass('mobile-overview-tone-positive');
    rerender(<MobileDashboardOverview {...overview} balance="-₹100.00" balanceValue={-100} cashflow="-₹100.00" cashflowValue={-100} retention={-10} savingsRate="-10.0%" savingsRateValue={-10} />);
    expect(document.querySelector('.mobile-overview-total')).toHaveClass('mobile-overview-value-expense');
    expect(screen.getByText('Expenses exceed income')).toBeTruthy();
    expect(document.querySelector('.mobile-overview-savings')).toHaveClass('mobile-overview-tone-expense');
    rerender(<MobileDashboardOverview {...overview} balance="₹0.00" balanceValue={0} cashflow="₹0.00" cashflowValue={0} savingsRate="—" savingsRateValue={null} />);
    expect(document.querySelector('.mobile-overview-total')).toHaveClass('mobile-overview-value-neutral');
    expect(document.querySelector('.mobile-overview-savings')).toHaveClass('mobile-overview-tone-neutral');
  });
  it('keeps balance details in an accessible disclosure and hides unavailable history', () => {
    render(<MobileDashboardOverview {...overview} />);
    const info = screen.getByLabelText('About available balance');
    expect(info.closest('details')).not.toHaveAttribute('open');
    fireEvent.click(info);
    expect(info.closest('details')).toHaveAttribute('open');
    expect(screen.getByText('Opening balances + recorded net cash flow.')).toBeInTheDocument();
    expect(screen.queryByText('Balance history unavailable')).toBeNull();
  });

});
