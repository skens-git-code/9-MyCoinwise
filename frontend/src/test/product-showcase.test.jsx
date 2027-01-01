import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import ProductShowcase from '../pages/Landing/ProductShowcase';

describe('product showcase', () => {
  it('changes screens and screenshot variants with accessible controls', () => {
    render(<ProductShowcase />);
    expect(screen.getByRole('img', { name: /dashboard screen in amoled mode on desktop/i })).toHaveAttribute('src', '/landing-showcase/dashboard-amoled-desktop.webp');
    fireEvent.click(screen.getByRole('button', { name: /next product screen/i }));
    expect(screen.getByRole('img', { name: /transactions screen/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    fireEvent.click(screen.getByRole('button', { name: /mobile screenshot/i }));
    expect(screen.getByRole('img', { name: /transactions screen in light mode on mobile/i })).toHaveAttribute('src', '/landing-showcase/transactions-light-mobile.webp');
    fireEvent.keyDown(screen.getByRole('region', { name: /product screenshots/i }), { key: 'ArrowRight' });
    expect(screen.getByRole('img', { name: /analytics screen/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /show goals/i }));
    expect(screen.getByRole('button', { name: /show goals/i })).toHaveAttribute('aria-current', 'true');
  });
});
