import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import FinancialIntelligenceStack from '../components/FinancialIntelligenceStack';

const fmt = (v) => `₹${Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

describe('FinancialIntelligenceStack', () => {
  it('computes Surplus, Coverage Ratio, Expense Ratio, and Retention Rate accurately', () => {
    render(
      <FinancialIntelligenceStack
        rawBalance={2608.4}
        periodIncome={6200}
        periodExpense={3591.6}
        history={[
          { date: '2026-12-01', label: 'Dec 1', value: 1000 },
          { date: '2026-12-02', label: 'Dec 2', value: 2608.4 },
        ]}
        momMetrics={{ balance: { val: '+12.5%', dir: 'up' } }}
        showBalance
        onToggleBalance={vi.fn()}
        formatCurrency={fmt}
        formatAnimatedCurrency={fmt}
      />
    );
    expect(screen.getAllByText('Surplus')).toHaveLength(2);
    expect(screen.getByText('1.73×')).toBeInTheDocument();
    expect(screen.getAllByText('57.9%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('42.1%').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/Recorded income exceeds expenses/)).toBeInTheDocument();
    expect(screen.queryByText('Good')).not.toBeInTheDocument();
    expect(screen.queryByText('Normal')).not.toBeInTheDocument();
  });

  it('handles zero income/expenses safely without NaN or misleading deltas', () => {
    render(
      <FinancialIntelligenceStack
        rawBalance={0}
        periodIncome={0}
        periodExpense={0}
        history={[]}
        momMetrics={{ balance: { val: '+100%', dir: 'up' } }}
        showBalance
        onToggleBalance={vi.fn()}
        formatCurrency={fmt}
        formatAnimatedCurrency={fmt}
      />
    );
    expect(screen.getAllByText('Balanced')).toHaveLength(2);
    expect(screen.queryByText('+100% vs last mo')).not.toBeInTheDocument();
    expect(screen.getByText(/No recorded income or expenses/)).toBeInTheDocument();
  });

  it('masks amounts when showBalance is false', () => {
    const { container } = render(
      <FinancialIntelligenceStack
        rawBalance={5000}
        periodIncome={6200}
        periodExpense={1200}
        history={[]}
        showBalance={false}
        onToggleBalance={vi.fn()}
        formatCurrency={fmt}
        formatAnimatedCurrency={fmt}
      />
    );
    expect(container.textContent).toContain('••••••••');
    expect(container.textContent).not.toContain('6,200');
    expect(screen.getAllByText('Hidden')).toHaveLength(2);
  });
});
