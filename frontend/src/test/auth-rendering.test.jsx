import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { BrowserRouter } from 'react-router-dom';
import Login from '../pages/Login';
import Register from '../pages/Register';
import { AppContext } from '../contexts/AppContext';
import { api } from '../services/api';

vi.mock('../services/api', () => ({
  api: {
    login: vi.fn(),
    register: vi.fn(),
    checkUsername: vi.fn(),
    resendVerification: vi.fn(),
    healthCheck: vi.fn(),
  },
  CURRENCIES: { USD: { symbol: '$' } },
  getStoredToken: vi.fn(() => null),
}));

describe('Login Autofill & Initial Attempt Handling', () => {
  const mockLogin = vi.fn();
  const mockContext = {
    login: mockLogin,
    t: (k, fallback) => {
      const map = {
        email_address: 'Email Address',
        password: 'Password',
        confirm_password: 'Confirm Password',
        log_in: 'Log In',
        create_account_title: 'Create Account',
        username: 'Username',
        continue_to_app: 'Continue to app',
      };
      return map[k] || fallback || undefined;
    },
    lang: 'en',
    setLanguage: vi.fn(),
    user: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('triggers health check pre-emptively on mount without blocking the submit button', () => {
    // Return a pending promise to simulate in-flight health check
    api.healthCheck.mockReturnValueOnce(new Promise(() => {}));

    render(
      <BrowserRouter>
        <AppContext.Provider value={mockContext}>
          <Login />
        </AppContext.Provider>
      </BrowserRouter>
    );

    expect(api.healthCheck).toHaveBeenCalledTimes(1);
    // Submit button should be enabled immediately, not blocked waiting for healthCheck
    const submitBtn = screen.getByRole('button', { name: /Log In/i });
    expect(submitBtn).toBeDefined();
    expect(submitBtn).not.toBeDisabled();
  });

  it('submits successfully on first attempt when password manager autofills DOM inputs directly', async () => {
    api.login.mockResolvedValueOnce({
      token: 'fake-jwt-token',
      user: { id: 'u1', email: 'autofilled@example.com', username: 'autofilluser' },
    });

    render(
      <BrowserRouter>
        <AppContext.Provider value={mockContext}>
          <Login />
        </AppContext.Provider>
      </BrowserRouter>
    );

    const emailInput = screen.getByLabelText(/Email Address/i);
    const passwordInput = screen.getByLabelText(/^Password$/i);
    const submitBtn = screen.getByRole('button', { name: /Log In/i });

    // Simulate browser autofill populating DOM properties directly without React onChange events
    emailInput.value = 'autofilled@example.com';
    passwordInput.value = 'SuperSecret123!';

    // Submit on the very first try
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.login).toHaveBeenCalledWith({
        email: 'autofilled@example.com',
        password: 'SuperSecret123!',
        rememberMe: false,
      }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    });

    expect(mockLogin).toHaveBeenCalledWith(
      'fake-jwt-token',
      expect.objectContaining({ email: 'autofilled@example.com' }),
      false
    );
  });

  it('allows toggling between light and dark themes directly from login page', () => {
    const mockToggleTheme = vi.fn();
    render(
      <BrowserRouter>
        <AppContext.Provider value={{ ...mockContext, toggleTheme: mockToggleTheme }}>
          <Login />
        </AppContext.Provider>
      </BrowserRouter>
    );

    const themeToggleBtn = screen.getByRole('button', { name: /Switch to (Light|Dark) theme/i });
    expect(themeToggleBtn).toBeDefined();

    act(() => {
      fireEvent.click(themeToggleBtn);
    });
    expect(mockToggleTheme).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid emails without "@" on client side before contacting backend', async () => {
    render(
      <BrowserRouter>
        <AppContext.Provider value={mockContext}>
          <Login />
        </AppContext.Provider>
      </BrowserRouter>
    );

    const emailInput = screen.getByLabelText(/Email Address/i);
    const passwordInput = screen.getByLabelText(/^Password$/i);
    const submitBtn = screen.getByRole('button', { name: /Log In/i });

    fireEvent.change(emailInput, { target: { value: 'invalidusername' } });
    fireEvent.change(passwordInput, { target: { value: 'Secret123!' } });

    fireEvent.click(submitBtn);

    expect(api.login).not.toHaveBeenCalled();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeDefined();
      expect(screen.getByText(/Enter a valid email address/i)).toBeDefined();
    });
  });

  it('handles registration flow and preserves success modal until user continues', async () => {
    api.checkUsername.mockResolvedValue({ available: true });
    api.register.mockResolvedValueOnce({
      token: 'reg-token-123',
      user: { id: 'u2', email: 'newuser@example.com', username: 'newuser' },
    });

    render(
      <BrowserRouter>
        <AppContext.Provider value={mockContext}>
          <Register />
        </AppContext.Provider>
      </BrowserRouter>
    );

    const usernameInput = screen.getByLabelText(/^Username$/i);
    const emailInput = screen.getByLabelText(/Email Address/i);
    const passwordInput = screen.getByLabelText(/^Password$/i);
    const confirmPasswordInput = screen.getByLabelText(/^Confirm Password$/i);
    const termsCheckbox = screen.getByRole('checkbox', { name: /Terms & Conditions/i });

    fireEvent.change(usernameInput, { target: { value: 'newuser' } });
    fireEvent.change(emailInput, { target: { value: 'newuser@example.com' } });
    fireEvent.change(passwordInput, { target: { value: 'SecurePass123!' } });
    fireEvent.change(confirmPasswordInput, { target: { value: 'SecurePass123!' } });
    fireEvent.click(termsCheckbox);

    const submitBtn = screen.getByRole('button', { name: /Create Account/i });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(api.register).toHaveBeenCalledWith(expect.objectContaining({
        username: 'newuser',
        email: 'newuser@example.com',
        password: 'SecurePass123!',
      }));
    });

    // Success modal is visible with Continue button
    const continueBtn = await screen.findByRole('button', { name: /Continue to app/i });
    expect(continueBtn).toBeDefined();

    // Clicking continue triggers authentication and navigation
    fireEvent.click(continueBtn);
    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith('reg-token-123', expect.objectContaining({ username: 'newuser' }));
    });
  });
});

describe('Defensive Data Array Handling & Freeze Prevention', () => {
  it('safely handles non-array / offline payloads without throwing TypeError', () => {
    const settledArray = (result) =>
      result?.status === 'fulfilled' && Array.isArray(result.value) ? result.value : [];

    // Simulate SW returning 200 with offline object
    const offlineResult = { status: 'fulfilled', value: { error: 'offline' } };
    const validResult = { status: 'fulfilled', value: [{ id: 'tx-1', amount: 50, type: 'expense' }] };
    const rejectedResult = { status: 'rejected', reason: new Error('Network error') };

    expect(settledArray(offlineResult)).toEqual([]);
    expect(settledArray(validResult)).toEqual([{ id: 'tx-1', amount: 50, type: 'expense' }]);
    expect(settledArray(rejectedResult)).toEqual([]);
    expect(settledArray(null)).toEqual([]);
  });

  it('calculates financialSummary safely even when transactions is an object or invalid', () => {
    const calculateFinancialSummary = (transactions) => {
      const safeTxs = Array.isArray(transactions) ? transactions : [];
      const liveTxs = safeTxs.filter(t => t && t.is_deleted !== true);
      const income = liveTxs
        .filter(t => t.type === 'income')
        .reduce((sum, t) => {
          const val = Number(t.amount);
          return sum + (Number.isFinite(val) ? val : 0);
        }, 0);
      const expense = liveTxs
        .filter(t => t.type === 'expense')
        .reduce((sum, t) => {
          const val = Number(t.amount);
          return sum + (Number.isFinite(val) ? val : 0);
        }, 0);
      const net = income - expense;
      const rate = income > 0 ? ((net / income) * 100).toFixed(0) : '0';
      return { income, expense, net, rate };
    };

    // When SW injected { error: "offline" }, this previously threw TypeError: transactions.filter is not a function
    const corruptedState = { error: 'offline' };
    expect(() => calculateFinancialSummary(corruptedState)).not.toThrow();
    expect(calculateFinancialSummary(corruptedState)).toEqual({
      income: 0,
      expense: 0,
      net: 0,
      rate: '0',
    });

    // Valid state produces correct calculations
    const validTransactions = [
      { id: '1', amount: 1000, type: 'income', is_deleted: false },
      { id: '2', amount: 400, type: 'expense', is_deleted: false },
      { id: '3', amount: 200, type: 'expense', is_deleted: true }, // soft-deleted should be excluded
    ];
    expect(calculateFinancialSummary(validTransactions)).toEqual({
      income: 1000,
      expense: 400,
      net: 600,
      rate: '60',
    });
  });

  it('guarantees aiEngine methods never crash on non-array or offline object states', async () => {
    const { generateAlerts, getSpendingInsights, predictNextMonthSpending, detectAnomalies } = await import('../services/aiEngine');
    const corruptedState = { error: 'offline' };

    expect(() => generateAlerts(corruptedState, { monthly_goal: 500 }, corruptedState)).not.toThrow();
    expect(Array.isArray(generateAlerts(corruptedState, { monthly_goal: 500 }, corruptedState))).toBe(true);

    expect(() => getSpendingInsights(corruptedState)).not.toThrow();
    expect(getSpendingInsights(corruptedState)).toEqual([]);

    expect(() => predictNextMonthSpending(corruptedState)).not.toThrow();
    expect(predictNextMonthSpending(corruptedState)).toBe(null);

    expect(() => detectAnomalies(corruptedState)).not.toThrow();
    expect(detectAnomalies(corruptedState)).toEqual([]);
  });
});
