import { beforeEach, describe, expect, it, vi } from 'vitest';

const transport = vi.hoisted(() => ({ handler: null }));
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, default: { ...actual.default, create: (config) => {
    const client = actual.default.create(config);
    client.defaults.adapter = (request) => transport.handler(request);
    return client;
  } } };
});

import { api } from '../services/api';

const response = (config, data = {}) => Promise.resolve({ config, data, status: 200, statusText: 'OK', headers: {} });

describe('authentication transport', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    transport.handler = vi.fn((config) => response(config));
  });

  it('captures the session token before logout clears storage', async () => {
    localStorage.setItem('mcw-token', 'old-session');
    const request = api.logout();
    localStorage.removeItem('mcw-token');
    localStorage.setItem('mcw-token', 'new-session');
    await request;
    expect(transport.handler).toHaveBeenCalledOnce();
    expect(transport.handler.mock.calls[0][0].headers.Authorization).toBe('Bearer old-session');
  });

  it('shares concurrent health probes', async () => {
    let finish;
    transport.handler = vi.fn((config) => new Promise((resolve) => { finish = () => resolve({ config, data: { status: 'OK' }, status: 200, statusText: 'OK', headers: {} }); }));
    const first = api.healthCheck();
    const second = api.healthCheck();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    finish();
    expect(await first).toEqual({ status: 'OK' });
    expect(await second).toEqual({ status: 'OK' });
    expect(transport.handler).toHaveBeenCalledOnce();
  });

  it('does not replay a failed login request', async () => {
    transport.handler = vi.fn(() => Promise.reject(Object.assign(new Error('Network error'), { code: 'ERR_NETWORK' })));
    await expect(api.login({ email: 'test@example.com', password: 'password' })).rejects.toThrow('Network error');
    expect(transport.handler).toHaveBeenCalledOnce();
  });

  it('does not expire a newer session when an older request returns 401', async () => {
    localStorage.setItem('mcw-token', 'old-session');
    let rejectRequest;
    transport.handler = vi.fn((config) => new Promise((_, reject) => {
      rejectRequest = () => reject(Object.assign(new Error('Unauthorized'), { config, response: { status: 401, data: {} } }));
    }));
    const expired = vi.fn();
    window.addEventListener('mcw:auth-expired', expired);
    const request = api.getAccounts('u1');
    await vi.waitFor(() => expect(rejectRequest).toBeTypeOf('function'));
    localStorage.setItem('mcw-token', 'new-session');
    rejectRequest();
    await expect(request).rejects.toThrow('Unauthorized');
    expect(expired).not.toHaveBeenCalled();
    window.removeEventListener('mcw:auth-expired', expired);
  });

  it('expires the current session when an authenticated request returns 401', async () => {
    localStorage.setItem('mcw-token', 'current-session');
    transport.handler = vi.fn((config) => Promise.reject(Object.assign(new Error('Unauthorized'), { config, response: { status: 401, data: {} } })));
    const expired = vi.fn();
    window.addEventListener('mcw:auth-expired', expired);
    try {
      await expect(api.getAccounts('u1')).rejects.toThrow('Unauthorized');
      expect(expired).toHaveBeenCalledOnce();
    } finally {
      window.removeEventListener('mcw:auth-expired', expired);
    }
  });

  it('does not retry a cancelled GET', async () => {
    transport.handler = vi.fn((config) => Promise.reject(Object.assign(new Error('Cancelled'), { config, code: 'ERR_CANCELED' })));
    await expect(api.getAccounts('u1')).rejects.toThrow('Cancelled');
    expect(transport.handler).toHaveBeenCalledOnce();
  });

  it('does not replay a timed-out transaction request with a different query', async () => {
    transport.handler = vi.fn((config) => Promise.reject(Object.assign(new Error('Timed out'), { config, code: 'ECONNABORTED' })));
    await expect(api.getTransactions('u1')).rejects.toThrow('Timed out');
    expect(transport.handler).toHaveBeenCalledOnce();
  });

  it('loads all available transaction pages when a backup exceeds 2,000 records', async () => {
    transport.handler = vi.fn((config) => {
      const page = config.params.page || 1;
      return response(config, page === 1 ? { items: [{ id: '1' }], total: 4001 } : [{ id: String(page) }]);
    });
    const items = await api.getTransactions('u1');
    expect(items.map((item) => item.id)).toEqual(['1', '2', '3']);
    expect(items.totalCount).toBe(4001);
    expect(transport.handler).toHaveBeenCalledTimes(3);
  });

  it('does not present a partial transaction list when a later page fails', async () => {
    transport.handler = vi.fn((config) => config.params.page
      ? Promise.reject(Object.assign(new Error('Page failed'), { config, response: { status: 400, data: {} } }))
      : response(config, { items: [{ id: '1' }], total: 2001 }));
    await expect(api.getTransactions('u1')).rejects.toThrow('Page failed');
    expect(transport.handler).toHaveBeenCalledTimes(2);
  });
});
