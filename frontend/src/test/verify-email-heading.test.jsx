import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import VerifyEmail from '../pages/VerifyEmail';
import { ToastProvider } from '../components/ToastProvider';

vi.mock('../services/api', () => ({ api: { verifyEmail: vi.fn() } }));

describe('Verify email page', () => {
  it('exposes the invalid-link state as the page heading', async () => {
    render(<MemoryRouter initialEntries={['/verify-email']}><ToastProvider><VerifyEmail /></ToastProvider></MemoryRouter>);
    expect(await screen.findByRole('heading', { level: 1, name: 'Verification Failed' })).toBeInTheDocument();
  });
});
