import { describe, expect, it } from 'vitest';
import { buildExpenseSpikes } from '../utils/expenseSpikes';
const dateKey = date => date.toISOString().slice(0, 10);
const tx = (day, amount, type = 'expense') => ({ parsedDate: new Date(`${day}T12:00:00Z`), type, displayAmount: amount });
describe('expense spike history', () => {
  it('uses only actual expense days and combines amounts in minor units', () => {
    const data = buildExpenseSpikes([tx('2026-09-03', .1), tx('2026-09-03', .2), tx('2026-09-09', 300, 'income'), tx('2026-09-01', 5)], dateKey, 'en-US', 2);
    expect(data.map(({ key, amount }) => ({ key, amount }))).toEqual([{ key:'2026-09-01', amount:5 }, { key:'2026-09-03', amount:.3 }]);
  });
  it('limits long histories to the seven most recent recorded expense days', () => {
    const rows = Array.from({ length: 10 }, (_, index) => tx(`2026-09-${String(index + 1).padStart(2, '0')}`, index + 1));
    const data = buildExpenseSpikes(rows, dateKey, 'en-US', 2);
    expect(data).toHaveLength(7);
    expect(data[0].key).toBe('2026-09-04');
    expect(data.at(-1).key).toBe('2026-09-10');
  });
});
