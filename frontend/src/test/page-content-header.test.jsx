import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import PageContentHeader from '../components/PageContentHeader';

describe('PageContentHeader', () => {
  it('renders semantic content and preserves its action', () => {
    const onAdd = vi.fn();
    render(<PageContentHeader as="h2" title="Subscriptions" subtitle="Manage recurring expenses." badge="1 Active Service" actions={<button type="button" onClick={onAdd}>Add subscription</button>} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Subscriptions' })).toBeInTheDocument();
    expect(screen.getByText('1 Active Service')).toBeInTheDocument();
    expect(screen.getByText('Manage recurring expenses.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Add subscription' }));
    expect(onAdd).toHaveBeenCalledOnce();
  });
});
