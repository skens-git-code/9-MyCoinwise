/** Project known renewal dates without inventing a missing billing anchor. */
export function projectBillingDates(value, cycle, now, count = 32) {
  if (!value) return [];
  const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return [];
  const year = Number(match[1]); const month = Number(match[2]) - 1; const anchorDay = Number(match[3]);
  const anchor = new Date(year, month, anchorDay);
  if (anchor.getFullYear() !== year || anchor.getMonth() !== month || anchor.getDate() !== anchorDay) return [];
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const stepDays = cycle === 'daily' ? 1 : cycle === 'weekly' ? 7 : 0;
  const stepMonths = cycle === 'monthly' ? 1 : cycle === 'quarterly' ? 3 : cycle === 'yearly' ? 12 : 0;
  if (!stepDays && !stepMonths) return [];
  let index = 0;
  if (start > anchor) {
    if (stepDays) {
      const utcDay = d => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
      index = Math.max(0, Math.floor((utcDay(start) - utcDay(anchor)) / stepDays));
    } else index = Math.max(0, Math.floor(((start.getFullYear() - year) * 12 + start.getMonth() - month) / stepMonths));
  }
  const occurrence = i => {
    if (stepDays) return new Date(year, month, anchorDay + i * stepDays);
    const first = new Date(year, month + i * stepMonths, 1);
    return new Date(first.getFullYear(), first.getMonth(), Math.min(anchorDay, new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()));
  };
  let current = occurrence(index);
  if (current < start) current = occurrence(++index);
  return Array.from({ length: Math.max(0, count) }, () => { const result = current; current = occurrence(++index); return result; });
}
