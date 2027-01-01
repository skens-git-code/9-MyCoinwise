import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import NetCashflowCard from '../components/NetCashflowCard';
import { buildCashflowHistory } from '../utils/cashflowHistory';

const fmt = value => `₹${value.toLocaleString('en-IN')}`;
const dateKey = date => date.toISOString().slice(0, 10);
const tx = (day, type, amount) => ({ parsedDate: new Date(`${day}T12:00:00Z`), type, displayAmount: amount });

describe('net cash flow card', () => {
  it('groups genuine transaction days and carries earlier net into the last 14 points', () => {
    const transactions = Array.from({ length: 16 }, (_, i) => tx(`2026-09-${String(i + 1).padStart(2, '0')}`, 'income', 100));
    transactions.push(tx('2026-09-16', 'expense', 30));
    const history = buildCashflowHistory(transactions, dateKey);
    expect(history).toHaveLength(14);
    expect(history[0]).toEqual({ date: '2026-09-03', value: 300 });
    expect(history.at(-1)).toEqual({ date: '2026-09-16', value: 1570 });
  });
  it('shows real history and exposes the selected date and cumulative amount', () => {
    const history = buildCashflowHistory([tx('2026-09-01', 'income', 1000), tx('2026-09-02', 'expense', 250)], dateKey);
    render(<NetCashflowCard value={750} formatValue={fmt} history={history} />);
    expect(screen.getByText('Positive Cash Flow')).toBeInTheDocument();
    const point = screen.getByRole('button', { name: '2026-09-02: ₹750' });
    fireEvent.focus(point);
    expect(document.querySelector('.cashflow-history-detail')).toHaveTextContent('2026-09-02: ₹750');
    expect(screen.getByRole('group', { name: /cumulative net cash flow/i })).toBeInTheDocument();
  });
  it('handles negative, balanced, empty and hidden states without inventing a chart', () => {
    const { rerender } = render(<NetCashflowCard value={-100} formatValue={fmt} history={[]} />);
    expect(screen.getByText('Negative Cash Flow')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /cumulative net/i })).not.toBeInTheDocument();
    rerender(<NetCashflowCard value={0} formatValue={fmt} history={[]} />);
    expect(screen.getByText('No cash flow yet')).toBeInTheDocument();
    rerender(<NetCashflowCard value={0} formatValue={fmt} history={[{ date: '2026-09-01', value: 0 }]} />);
    expect(screen.getByText('Balanced Cash Flow')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /cumulative net/i })).not.toBeInTheDocument();
    rerender(<NetCashflowCard value={-100} formatValue={fmt} history={[{ date: '2026-09-01', value: 0 }, { date: '2026-09-02', value: -100 }]} showBalance={false} />);
    expect(screen.getByText('Cash flow hidden')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: /cumulative net/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Negative Cash Flow')).not.toBeInTheDocument();
    rerender(<NetCashflowCard value={100} formatValue={fmt} usesFx />);
    expect(screen.getByText('Converted using current exchange rates')).toBeInTheDocument();
  });
});
