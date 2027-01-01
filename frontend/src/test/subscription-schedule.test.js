import { describe, expect, it } from 'vitest';
import { projectBillingDates } from '../utils/subscriptionSchedule';
const key = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
describe('subscription billing projections', () => {
  it('preserves the original month-end anchor across leap years', () => {
    expect(projectBillingDates('2024-01-31', 'monthly', new Date(2024, 1, 1), 3).map(key)).toEqual(['2024-02-29', '2024-03-31', '2024-04-30']);
  });
  it('projects every daily occurrence across a 30 day window', () => {
    const dates = projectBillingDates('2020-01-01', 'daily', new Date(2027, 0, 1), 32);
    expect(dates).toHaveLength(32);
    expect(key(dates[0])).toBe('2027-01-01');
    expect(key(dates[30])).toBe('2027-01-31');
  });
  it('does not invent a renewal for missing or invalid dates', () => {
    expect(projectBillingDates(null, 'monthly', new Date(), 4)).toEqual([]);
    expect(projectBillingDates('2027-02-31', 'monthly', new Date(), 4)).toEqual([]);
    expect(projectBillingDates('2027-01-01', 'custom', new Date(), 4)).toEqual([]);
  });
});
