import { isTransferTransaction } from './transactionIntegrity';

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
