/** Cumulative income minus expenses on days with actual transactions. */
export function buildCashflowHistory(transactions, dateKey, fractionDigits = 2) {
  const daily = new Map();
  const scale = 10 ** fractionDigits;
  for (const transaction of transactions) {
    const key = dateKey(transaction.parsedDate);
    const amount = Number(transaction.displayAmount);
    if (!key || !Number.isFinite(amount) || !['income', 'expense'].includes(transaction.type)) continue;
    daily.set(key, (daily.get(key) || 0) + (transaction.type === 'income' ? 1 : -1) * Math.round(amount * scale));
  }
  let cumulative = 0;
  return [...daily.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, delta]) => {
    cumulative += delta;
    return { date, value: cumulative / scale };
  }).slice(-14);
}

