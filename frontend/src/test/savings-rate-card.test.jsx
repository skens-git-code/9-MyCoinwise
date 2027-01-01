import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import SavingsRateCard from '../components/SavingsRateCard';
import BalanceHistorySparkline from '../components/BalanceHistorySparkline';
const fmt = value => `₹${value.toFixed(2)}`;

describe('financial overview cards', () => {
  it('shows all-time savings rate with actual expense and net amounts', () => {
    render(<SavingsRateCard income={1000} expenses={400} net={600} formatValue={fmt} />);
    expect(screen.getByRole('meter', { name: 'Savings rate' })).toHaveAttribute('aria-valuetext', '60.0 percent of income');
    expect(screen.getByText('₹600.00')).toBeInTheDocument();
    expect(screen.getByText('₹400.00')).toBeInTheDocument();
    expect(screen.getByText(/Not savings account contributions/)).toBeInTheDocument();
  });
  it('handles overspending, zero income and hidden values without misleading progress', () => {
    const { rerender } = render(<SavingsRateCard income={1000} expenses={1200} net={-200} formatValue={fmt} />);
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '0');
    expect(screen.getByRole('meter')).toHaveAttribute('aria-valuetext', '-20.0 percent of income');
    expect(screen.getByText('Expenses exceed income')).toBeInTheDocument();
    rerender(<SavingsRateCard income={0} expenses={200} net={-200} formatValue={fmt} />);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.getByText('No income recorded')).toBeInTheDocument();
    rerender(<SavingsRateCard income={1000} expenses={1200} net={-200} formatValue={fmt} showBalance={false} />);
    expect(screen.queryByRole('meter')).not.toBeInTheDocument();
    expect(screen.queryByText('₹-200.00')).not.toBeInTheDocument();
  });
  it('only draws reconstructed balance history when there are at least two points', () => {
    const { rerender, container } = render(<BalanceHistorySparkline history={[{date:'2026-01-01', value:100}]} formatValue={fmt} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BalanceHistorySparkline history={[{date:'2026-01-01', value:100}, {date:'2026-01-02', value:130}]} formatValue={fmt} />);
    expect(screen.getByRole('group', { name: /reconstructed from opening balances/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '2026-01-02: ₹130.00' })).toBeInTheDocument();
  });
});
