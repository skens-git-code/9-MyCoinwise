import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppContext } from '../contexts/AppContext';
import { ToastProvider } from '../components/ToastProvider';
import Transactions, { cleanNoteText, formatPaymentMethod } from '../pages/Transactions';
import * as mediaQuery from '../hooks/useMediaQuery';

vi.mock('../services/api', () => ({
  api: {
    getTransactions: vi.fn().mockResolvedValue([]),
    deleteTransaction: vi.fn().mockResolvedValue({ success: true }),
  },
  CURRENCIES: {
    INR: { symbol: '₹', name: 'Indian Rupee' },
  },
  getStoredToken: vi.fn(() => 'mock-token'),
}));

describe('Paytm Transaction Ticket Component & Mobile Polish', () => {
  const mockUser = {
    id: 'u1',
    _id: 'u1',
    username: 'Test User',
    currency: 'INR',
  };

  const sampleTx = {
    id: 'tx-766',
    _id: 'tx-766',
    amount: 766,
    type: 'expense',
    category: 'Tech',
    merchant: 'Electronics Store',
    note: 'etg',
    tags: ['gadgets'],
    transaction_number: 'TXN-987654321',
    date: '2026-09-16T12:00:00.000Z',
    is_deleted: false,
  };

  const mockContext = {
    user: mockUser,
    transactions: [sampleTx],
    currency: 'INR',
    currencySymbol: '₹',
    formatCurrency: (val) => `₹${Number(val).toFixed(2)}`,
    fmt: (val) => `₹${Number(val).toFixed(2)}`,
    t: () => null,
    theme: 'light',
  };

  it.each([
    ['Edit', 'Edit Transaction'],
    ['Duplicate', 'New Transaction'],
  ])('closes the mobile receipt before opening the %s form', async (action, title) => {
    const query = vi.spyOn(mediaQuery, 'useMediaQuery').mockImplementation((value) => value === '(max-width: 768px)');
    try {
      const { container } = render(
        <MemoryRouter>
          <ToastProvider>
            <AppContext.Provider value={mockContext}>
              <Transactions />
            </AppContext.Provider>
          </ToastProvider>
        </MemoryRouter>
      );
      fireEvent.click(container.querySelector('.il-item'));
      const receipt = await screen.findByRole('dialog', { name: 'Transaction Details' });
      fireEvent.click(receipt.querySelector('.sig-dock-btn.more'));
      fireEvent.click(receipt.querySelector(`.tx-ticket-btn.${action.toLowerCase()}`));
      expect(screen.queryByRole('dialog', { name: 'Transaction Details' })).toBeNull();
      expect(await screen.findByRole('dialog', { name: title })).toBeInTheDocument();
    } finally {
      query.mockRestore();
    }
  });

  it('renders ticket receipt with notches, breakdown rows, and 2x2 action buttons when transaction is clicked', async () => {
    const { container } = render(
      <MemoryRouter>
        <ToastProvider>
          <AppContext.Provider value={mockContext}>
            <Transactions />
          </AppContext.Provider>
        </ToastProvider>
      </MemoryRouter>
    );

    const txItem = container.querySelector('.il-item');
    fireEvent.click(txItem);

    // Verify signature receipt card renders
    const ticketCard = container.querySelector('.tx-ticket-card.sig-receipt');
    expect(ticketCard).toBeTruthy();

    // Verify authentic branding, honest personal record classification, and PDF export action
    expect(screen.getByText('MYCOINWISE.')).toBeTruthy();
    expect(ticketCard.querySelector('.tx-ticket-logo-img')).toBeTruthy();
    expect(screen.getByText(/Personal Financial Record/i)).toBeTruthy();
    expect(screen.queryByText(/CERTIFIED/i)).toBeNull();
    expect(ticketCard.querySelector('.tx-ticket-pdf-btn')).toBeTruthy();

    // Verify amount and expense classification
    expect(container.querySelector('.tx-ticket-amount').textContent).toBe('-₹766.00');
    expect(screen.getByText(/Outgoing \/ Expense/i)).toBeTruthy();

    // Verify receipt breakdown items
    expect(screen.getAllByText('Electronics Store').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('etg')).toBeTruthy();
    expect(ticketCard.querySelector('.ttr-tag-chip').textContent).toBe('#gadgets');
    expect(screen.getAllByText('TXN-987654321').length).toBeGreaterThanOrEqual(1);

    // Verify export receipt menu opens with all 4 unified actions
    const exportBtn = ticketCard.querySelector('.tx-ticket-pdf-btn');
    expect(exportBtn).toBeTruthy();
    expect(exportBtn.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(exportBtn);
    expect(exportBtn.getAttribute('aria-expanded')).toBe('true');
    const exportMenu = await screen.findByRole('menu', { name: 'Export receipt' });
    expect(exportMenu.textContent).toContain('Download PNG');
    expect(exportMenu.textContent).toContain('Export PDF');
    expect(exportMenu.textContent).toContain('Copy receipt image');
    expect(exportMenu.textContent).toContain('Print receipt');

    // Open overflow action menu (closes export menu) and verify edit, duplicate, share, delete exist
    const shareBtn = container.querySelector('.tx-ticket-btn.share');
    expect(shareBtn).toBeTruthy();
    fireEvent.click(container.querySelector('.sig-dock-btn.more'));
    await waitFor(() => {
      expect(screen.queryByRole('menu', { name: 'Export receipt' })).toBeNull();
    });
    const editBtn = container.querySelector('.tx-ticket-btn.edit');
    const duplicateBtn = container.querySelector('.tx-ticket-btn.duplicate');
    const deleteBtn = container.querySelector('.tx-ticket-btn.delete');

    expect(editBtn).toBeTruthy();
    expect(duplicateBtn).toBeTruthy();
    expect(deleteBtn).toBeTruthy();

    // Verify close (✕) button dismisses the ticket
    const closeBtn = container.querySelector('.tx-ticket-close-btn');
    expect(closeBtn).toBeTruthy();
    fireEvent.click(closeBtn);

    // Ticket should now be dismissed and empty state shown
    await screen.findByText(/Select a Transaction/i);
    await waitFor(() => {
      expect(container.querySelector('.tx-ticket-card')).toBeNull();
    });
  });

  it('triggers share picture action when share button is clicked', async () => {
    const { container } = render(
      <MemoryRouter>
        <ToastProvider>
          <AppContext.Provider value={mockContext}>
            <Transactions />
          </AppContext.Provider>
        </ToastProvider>
      </MemoryRouter>
    );

    const txItem = container.querySelector('.il-item');
    fireEvent.click(txItem);

    const shareBtn = container.querySelector('.tx-ticket-btn.share');
    expect(shareBtn).toBeTruthy();
    expect(shareBtn.textContent).toContain('Share');

    // Click the share button
    fireEvent.click(shareBtn);

    // Verify it doesn't throw and remains interactive
    expect(shareBtn).toBeInTheDocument();
  });

  it('cleanNoteText correctly sanitizes SMS scraper dumps, UPI IDs, and tags', () => {
    const raw1 = 'Paid to Go Grab | UPI ID: paytm.d12986753104@pty on UPI Ref No: 631579260664 Tag: # Groceries Union Bank Of India - 39 - Rs.20';
    expect(cleanNoteText(raw1)).toBe('Paid to Go Grab');

    const raw2 = 'Paid to Sakeel store2 | UPI ID: q0116424947@ybl on UPI Ref No: 316984876467 Tag: # Food Union Bank Of India - 39 - Rs.150';
    expect(cleanNoteText(raw2)).toBe('Paid to Sakeel store2');

    const raw3 = 'Recharge of Jio Mobile 9356707688 | UPI ID: paybi...';
    expect(cleanNoteText(raw3)).toBe('Recharge of Jio Mobile');

    expect(cleanNoteText('')).toBe('');
    expect(cleanNoteText(null)).toBe('');
    expect(cleanNoteText('Normal lunch note')).toBe('Normal lunch note');
  });

  it('formatPaymentMethod standardizes payment method names to proper casing', () => {
    expect(formatPaymentMethod('upi')).toBe('UPI');
    expect(formatPaymentMethod('card')).toBe('Card');
    expect(formatPaymentMethod('net_banking')).toBe('Net Banking');
    expect(formatPaymentMethod('cash')).toBe('Cash');
    expect(formatPaymentMethod('neft')).toBe('NEFT');
    expect(formatPaymentMethod('')).toBe('UPI');
  });

  it('hides receipt attachment section gracefully if receipt image fails to load', async () => {
    const txWithBrokenReceipt = {
      ...sampleTx,
      id: 'tx-broken-receipt',
      _id: 'tx-broken-receipt',
      receipt_url: '/uploads/receipts/non-existent-proof.jpg',
    };

    const { container } = render(
      <MemoryRouter>
        <ToastProvider>
          <AppContext.Provider value={{ ...mockContext, transactions: [txWithBrokenReceipt] }}>
            <Transactions />
          </AppContext.Provider>
        </ToastProvider>
      </MemoryRouter>
    );

    const txItem = container.querySelector('.il-item');
    fireEvent.click(txItem);

    // Initial receipt attachment image is mounted
    const receiptImg = container.querySelector('.tx-ticket-receipt-attachment img');
    expect(receiptImg).toBeTruthy();

    // Trigger image error (e.g., 404 or missing image file)
    fireEvent.error(receiptImg);

    // After onError, the broken image glyph and its attachment container are cleanly hidden
    await waitFor(() => {
      expect(container.querySelector('.tx-ticket-receipt-attachment')).toBeNull();
    });
  });
});
