/** Recent recorded expense days in a filtered, validated transaction list. */
export function buildExpenseSpikes(transactions, dateKey, locale, fractionDigits = 2) {
  const daily = new Map();
  const scale = 10 ** fractionDigits;
  for (const transaction of transactions) {
    if (transaction.type !== 'expense') continue;
    const key = dateKey(transaction.parsedDate);
    const amount = Number(transaction.displayAmount);
    if (!key || !Number.isFinite(amount) || amount <= 0) continue;
    const entry = daily.get(key) || { key, date: transaction.parsedDate, minor: 0 };
    entry.minor += Math.round(amount * scale);
    daily.set(key, entry);
  }
  const selected = [...daily.values()].sort((a, b) => a.key.localeCompare(b.key)).slice(-7);
  const spansYears = new Set(selected.map(entry => entry.date.getFullYear())).size > 1;
  return selected.map(entry => ({
    key: entry.key,
    name: entry.date.toLocaleDateString(locale, { month: 'short', day: 'numeric', ...(spansYears ? { year: 'numeric' } : {}) }),
    amount: entry.minor / scale,
  }));
}
