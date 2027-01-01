import { beforeEach, describe, expect, it } from 'vitest';
import { clearFinancialCache, readFinancialCache, writeFinancialCache } from '../utils/financialCache';

describe('financial cache account isolation', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('does not hydrate legacy or another user’s records', () => {
    localStorage.setItem('mcw-transactions', JSON.stringify([{ id: 'old' }]));
    expect(readFinancialCache('mcw-transactions', 'a')).toEqual([]);
    writeFinancialCache('mcw-transactions', 'a', [{ id: 'a-tx' }]);
    writeFinancialCache('mcw-goals', 'a', [{ id: 'a-goal' }]);
    expect(readFinancialCache('mcw-transactions', 'a')).toEqual([{ id: 'a-tx' }]);
    expect(readFinancialCache('mcw-transactions', 'b')).toEqual([]);
    writeFinancialCache('mcw-transactions', 'b', [{ id: 'b-tx' }]);
    expect(readFinancialCache('mcw-goals', 'b')).toEqual([]);
    expect(readFinancialCache('mcw-transactions', 'a')).toEqual([]);
    clearFinancialCache();
    expect(readFinancialCache('mcw-transactions', 'b')).toEqual([]);
  });
});
