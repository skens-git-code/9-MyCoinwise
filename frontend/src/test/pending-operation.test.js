import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  savePendingOperation,
  getPendingOperation,
  clearPendingOperation,
  reconcilePendingOperation,
} from '../utils/pendingOperation';

describe('pendingOperation refresh recovery', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('stores only opaque key metadata and scopes strictly to userId', () => {
    savePendingOperation({ key: 'op-123', userId: 'user-a', scope: 'POST:/api/transactions' });
    const raw = sessionStorage.getItem('mcw-pending-op');
    expect(raw).not.toMatch(/amount|note|merchant/i);
    expect(getPendingOperation('user-a')?.key).toBe('op-123');
    expect(getPendingOperation('user-b')).toBeNull();
  });

  it('clears pending key on completed server status and returns result', async () => {
    savePendingOperation({ key: 'op-done', userId: 'user-a' });
    const apiMock = {
      getTransactionOperationStatus: vi.fn().mockResolvedValue({
        status: 'completed',
        result: { balance: 420 },
      }),
    };
    const outcome = await reconcilePendingOperation(apiMock, 'user-a');
    expect(outcome.state).toBe('completed');
    expect(outcome.result).toEqual({ balance: 420 });
    expect(getPendingOperation('user-a')).toBeNull();
  });

  it('treats 404 as unknown (NOT rolled back) and preserves the same key for retry', async () => {
    savePendingOperation({ key: 'op-uncertain', userId: 'user-a' });
    const apiMock = {
      getTransactionOperationStatus: vi.fn().mockRejectedValue({ response: { status: 404 } }),
    };
    const outcome = await reconcilePendingOperation(apiMock, 'user-a');
    expect(outcome.state).toBe('unknown');
    expect(getPendingOperation('user-a')?.key).toBe('op-uncertain');
  });

  it('clears only matching key when clearPendingOperation(expectedKey) is called', () => {
    savePendingOperation({ key: 'op-2', userId: 'user-a' });
    clearPendingOperation('op-1');
    expect(getPendingOperation('user-a')?.key).toBe('op-2');
    clearPendingOperation('op-2');
    expect(getPendingOperation('user-a')).toBeNull();
  });
});
