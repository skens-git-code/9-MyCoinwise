import { dedupeTransactions, isTransferTransaction } from './transactionIntegrity';
import { convertCurrency, resolveCurrency } from './currencyRates';

/** Sum already-normalized amounts in the display currency's minor units. */
export function calculateFinancialMetrics(transactions, fractionDigits = 2) {
  const scale = 10 ** fractionDigits;
  let incomeMinor = 0;
  let expenseMinor = 0;
  for (const transaction of Array.isArray(transactions) ? transactions : []) {
    if (isTransferTransaction(transaction)) continue;
    const type = String(transaction?.type || '').trim().toLowerCase();
    const amount = Number(transaction?.displayAmount ?? transaction?.amount);
    if (!Number.isFinite(amount) || amount < 0) continue;
    if (type === 'income') incomeMinor += Math.round(amount * scale);
    else if (type === 'expense') expenseMinor += Math.round(amount * scale);
  }
  const income = incomeMinor / scale;
  const expense = expenseMinor / scale;
  const netSavings = (incomeMinor - expenseMinor) / scale;
  return { income, expense, netSavings, savingsRate: incomeMinor > 0 ? (incomeMinor - expenseMinor) / incomeMinor * 100 : 0, expenseOfIncome: incomeMinor > 0 ? expenseMinor / incomeMinor * 100 : 0 };
}

/** Parse date-only values in local time, matching the Dashboard's reporting day. */
export function parseFinancialDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
  if (typeof value === 'string') {
    const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (match) {
      const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
      return Number.isNaN(date.getTime()) ? null : date;
    }
  }
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Normalize live transactions once using the same currency and date rules as the Dashboard. */
export function normalizeFinancialTransactions(transactions, accounts, currency, fractionDigits, rates, today = new Date()) {
  const accountCurrencies = new Map((Array.isArray(accounts) ? accounts : []).filter(a => a?.id || a?._id).map(a => [String(a.id || a._id), resolveCurrency(a.currency, currency)]));
  const end = parseFinancialDate(today) || new Date();
  end.setHours(23, 59, 59, 999);
  const normalized = [];
  let unavailable = false;
  for (const tx of dedupeTransactions(Array.isArray(transactions) ? transactions : [], { excludeFuture: false })) {
    if (tx.is_deleted === 'true' || isTransferTransaction(tx)) continue;
    const type = String(tx.type || '').trim().toLowerCase();
    const parsedDate = parseFinancialDate(tx.date);
    const amount = typeof tx.amount === 'string' ? parseFloat(tx.amount) : Number(tx.amount);
    if (!['income', 'expense'].includes(type) || !parsedDate || parsedDate > end || !Number.isFinite(amount) || amount < 0) continue;
    const transactionCurrency = resolveCurrency(tx.currency || accountCurrencies.get(String(tx.account_id || '')) || currency, currency);
    const minor = tx.amount_minor == null ? null : Number(tx.amount_minor);
    const displayAmount = transactionCurrency === currency && Number.isSafeInteger(minor) && minor >= 0
      ? minor / (10 ** fractionDigits) : convertCurrency(amount, transactionCurrency, currency, rates);
    if (displayAmount === null) { unavailable = true; continue; }
    normalized.push({ ...tx, type, parsedDate, parsedAmount: amount, displayAmount: Number(displayAmount.toFixed(fractionDigits)), transactionCurrency });
  }
  return { transactions: normalized, unavailable };
}

export function calculateOpeningBalance(accounts, user, currency, fractionDigits, rates) {
  const active = (Array.isArray(accounts) ? accounts : []).filter(account => account && account.is_active !== false && ['', 'bank', 'wallet', 'cash', 'credit_card', 'other'].includes(String(account.type || '').trim().toLowerCase()));
  const scale = 10 ** fractionDigits;
  let unavailable = false;
  const minor = active.reduce((sum, account) => {
    const value = Number(account.initial_balance ?? account.starting_balance ?? 0);
    if (!Number.isFinite(value)) return sum;
    const converted = convertCurrency(value, resolveCurrency(account.currency, currency), currency, rates);
    if (converted === null) { unavailable = true; return sum; }
    return sum + Math.round(converted * scale);
  }, 0);
  const total = minor / scale;
  return { value: total > 0 || (Array.isArray(accounts) && accounts.length > 0) ? total : Number(user?.startingBalance ?? user?.initial_balance ?? 0), unavailable };
}
