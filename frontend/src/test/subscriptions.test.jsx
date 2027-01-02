import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppStateContext, AppActionsContext } from '../contexts/AppContext';
import { ToastProvider } from '../components/ToastProvider';
import Subscriptions from '../pages/Subscriptions';
import { api } from '../services/api';

vi.mock('../services/api', () => ({
  api: {
    getSubscriptions: vi.fn().mockResolvedValue([]),
    createSubscription: vi.fn().mockResolvedValue({ id: 's1' }),
    updateSubscription: vi.fn().mockResolvedValue({ id: 's1' }),
    deleteSubscription: vi.fn().mockResolvedValue({ success: true }),
  },
}));

describe('Subscriptions Page (Stage 1/2 Integrity)', () => {
  const mockSubscriptions = [
    {
      id: 'sub-1',
      _id: 'sub-1',
      name: 'Netflix Premium',
      amount: 19.99,
      cycle: 'monthly',
      color: '#ef4444',
      icon: 'Tv',
      next_billing_date: '2026-10-15',
      is_paused: false,
    },
    {
      id: 'sub-2',
      _id: 'sub-2',
      name: 'Gym Membership',
      amount: 60,
      cycle: 'monthly',
      color: '#3b82f6',
      icon: 'Sparkles',
      next_billing_date: '2026-10-01',
      is_paused: true,
    },
  ];

  const stateVal = {
    user: { id: 'u1', username: 'Test User', currency: 'USD' },
    currency: 'USD',
    subscriptions: mockSubscriptions,
    transactions: [],
    USER_ID: 'u1',
    lang: 'en',
    loading: false,
  };

  const actionsVal = {
    fmt: (val) => `$${Number(val || 0).toFixed(2)}`,
    refetch: vi.fn(),
    t: (k, fb) => fb || k,
  };

  it('renders Subscriptions page with split AppStateContext and AppActionsContext without crashing', () => {
    render(
      <MemoryRouter>
        <AppStateContext.Provider value={stateVal}>
          <AppActionsContext.Provider value={actionsVal}>
            <ToastProvider>
              <Subscriptions />
            </ToastProvider>
          </AppActionsContext.Provider>
        </AppStateContext.Provider>
      </MemoryRouter>
    );

    // Verify active subscription cards render
    const netflixElements = screen.getAllByText('Netflix Premium');
    expect(netflixElements.length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Gym Membership')).toBeInTheDocument();

    // Verify summary metric tiles render formatted currency
    const amounts = screen.getAllByText('$19.99');
    expect(amounts.length).toBeGreaterThanOrEqual(1);
  });

  it('identifies an existing service and explains tracked cancellation', () => {
    render(<MemoryRouter><AppStateContext.Provider value={stateVal}><AppActionsContext.Provider value={actionsVal}><ToastProvider><Subscriptions /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
    expect(screen.getByRole('button', { name: /Netflix.*already[_ ]added/i })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Cancel Netflix Premium/i }));
    expect(screen.getByText(/Cancel directly with the provider/i)).toBeInTheDocument();
  });

  it('reactivates a cancelled tracked subscription with the active flag', async () => {
    const cancelled = { ...mockSubscriptions[0], is_active: false, cancelled_at: '2026-01-01T00:00:00.000Z' };
    render(<MemoryRouter><AppStateContext.Provider value={{ ...stateVal, subscriptions: [cancelled] }}><AppActionsContext.Provider value={actionsVal}><ToastProvider><Subscriptions /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /reactivate Netflix Premium/i }));
    await waitFor(() => expect(api.updateSubscription).toHaveBeenCalledWith('sub-1', { cancelled_at: null, is_paused: false, is_active: true }));
  });

  it('does not submit a second creation while the first request is pending', async () => {
    let resolveCreate;
    api.createSubscription.mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve; }));
    render(<MemoryRouter><AppStateContext.Provider value={stateVal}><AppActionsContext.Provider value={actionsVal}><ToastProvider><Subscriptions /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /add spotify subscription/i }));
    fireEvent.change(document.querySelector('#sub_amount'), { target: { value: '15' } });
    const save = screen.getByRole('button', { name: /save_subscription/i });
    fireEvent.click(save);
    fireEvent.click(save);
    expect(api.createSubscription).toHaveBeenCalledTimes(1);
    resolveCreate({ id: 'created' });
    await waitFor(() => expect(actionsVal.refetch).toHaveBeenCalled());
  });

  it('sorts by projected renewal and refreshes date-sensitive totals on focus', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 8, 15, 12));
    try {
      const subs = [
        { id:'a', name:'Alpha', amount:10, cycle:'monthly', next_billing_date:'2026-08-31' },
        { id:'b', name:'Beta', amount:20, cycle:'monthly', next_billing_date:'2026-09-20' },
      ];
      render(<MemoryRouter><AppStateContext.Provider value={{ ...stateVal, subscriptions: subs }}><AppActionsContext.Provider value={actionsVal}><ToastProvider><Subscriptions /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
      fireEvent.change(screen.getByRole('combobox', {name:'Sort subscriptions'}), { target:{ value:'renewal' } });
      expect([...document.querySelectorAll('.masonry-grid .mc-title')].map(node => node.textContent)).toEqual(['Beta', 'Alpha']);
      expect(screen.getByText('5 days')).toBeInTheDocument();
      vi.setSystemTime(new Date(2026, 8, 20, 12));
      fireEvent.focus(window);
      expect(screen.getByText('Today')).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it('shows normalized costs and places each upcoming charge in a full-width list', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 0, 2, 12));
    try {
      const annual = { id: 'annual', name: 'Annual service', amount: 120, currency: 'USD', cycle: 'yearly', next_billing_date: '2027-01-11' };
      render(<MemoryRouter><AppStateContext.Provider value={{ ...stateVal, subscriptions: [annual] }}><AppActionsContext.Provider value={actionsVal}><ToastProvider><Subscriptions /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
      const cards = [...document.querySelectorAll('.financial-summary-card')];
      expect(cards[0]).toHaveTextContent('$10.00');
      expect(cards[1]).toHaveTextContent('$120.00');
      const charges = document.querySelector('.subscription-charges__list');
      expect(charges.children).toHaveLength(1);
      expect(charges.firstElementChild).toHaveTextContent('Annual service');
      expect(charges.firstElementChild).toHaveTextContent('$120.00');
    } finally { vi.useRealTimers(); }
  });

  it('quick add requires the user to enter the actual price', () => {
    render(<MemoryRouter><AppStateContext.Provider value={stateVal}><AppActionsContext.Provider value={actionsVal}><ToastProvider><Subscriptions /></ToastProvider></AppActionsContext.Provider></AppStateContext.Provider></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: /add spotify subscription/i }));
    expect(document.querySelector('#sub_amount')).toHaveValue('');
    expect(document.querySelector('#sub_name')).toHaveValue('Spotify');
  });

  it('renders gracefully even if actionsContext.fmt is missing via fallback formatter', () => {
    const actionsWithoutFmt = {
      refetch: vi.fn(),
      t: (k, fb) => fb || k,
    };

    render(
      <MemoryRouter>
        <AppStateContext.Provider value={stateVal}>
          <AppActionsContext.Provider value={actionsWithoutFmt}>
            <ToastProvider>
              <Subscriptions />
            </ToastProvider>
          </AppActionsContext.Provider>
        </AppStateContext.Provider>
      </MemoryRouter>
    );

    const netflixElements = screen.getAllByText('Netflix Premium');
    expect(netflixElements.length).toBeGreaterThanOrEqual(1);
  });
});
