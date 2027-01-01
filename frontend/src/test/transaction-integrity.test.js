import { describe, expect, it } from 'vitest';
import { dedupeTransactions } from '../utils/transactionIntegrity';

describe('saved transaction identity', () => {
  it('keeps distinct saved entries with the same visible fields', () => {
    const first = { id: 'a', type: 'expense', amount: 12.5, transaction_number: 'REF' };
    const second = { ...first, id: 'b' };
    expect(dedupeTransactions([first, second])).toHaveLength(2);
    expect(dedupeTransactions([first, first])).toHaveLength(1);
  });
});
