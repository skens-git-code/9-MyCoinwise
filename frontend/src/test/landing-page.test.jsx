import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Landing from '../pages/Landing/Landing';
import InteractiveSimulator from '../pages/Landing/InteractiveSimulator';
import LandingNavbar from '../pages/Landing/LandingNavbar';
import { AppActionsContext, AppStateContext } from '../contexts/AppContext';

const renderPage = (component = <Landing />) => render(<MemoryRouter initialEntries={['/welcome']}>{component}</MemoryRouter>);

describe('public landing page', () => {
  it('presents the redesigned page and working destinations', () => {
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: /Make sense of your money/i })).toHaveTextContent('Make sense of your money');
    expect(screen.getByRole('link', { name: /skip to main content/i })).toHaveAttribute('href', '#main-content');
    expect(screen.getAllByRole('link', { name: /get started/i })[0]).toHaveAttribute('href', '/register');
    expect(screen.getByRole('heading', { name: /Everything in its\s*right place/i })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: /Frequently Asked Questions/i })).toBeInTheDocument();
  });
  it('switches the illustrative product preview', () => {
    renderPage();
    const tab = screen.getByRole('tab', { name: 'Goals' });
    fireEvent.click(tab);
    expect(tab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('₹ 2,65,000')).toBeInTheDocument();
  });
  it('keeps interactive product demos accessible', async () => {
    renderPage();
    fireEvent.click(screen.getByText(/Explore interactive product demos/i));
    const oldRegime = await screen.findByRole('button', { name: /Old Regime/i });
    fireEvent.click(oldRegime);
    expect(oldRegime).toHaveAttribute('aria-pressed', 'true');
    const cockpit = screen.getByRole('tab', { name: /Cockpit/i });
    fireEvent.click(cockpit);
    expect(screen.getByRole('tabpanel', { name: /Cockpit/i })).toBeInTheDocument();
  });
  it('updates savings projections from slider inputs', () => {
    renderPage(<InteractiveSimulator />);
    const [income, rate] = screen.getAllByRole('slider');
    fireEvent.change(income, { target: { value: '200000' } });
    fireEvent.change(rate, { target: { value: '50' } });
    expect(income).toHaveAttribute('aria-valuetext', '₹2,00,000');
    expect(rate).toHaveAttribute('aria-valuetext', '50 percent');
    expect(screen.getAllByText('₹12,00,000').length).toBeGreaterThan(0);
    expect(screen.getByText('₹60,00,000')).toBeInTheDocument();
  });
  it('copies a shareable plan when clipboard access succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderPage(<InteractiveSimulator />);
    fireEvent.click(screen.getByRole('button', { name: /share or copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('plan=120000-30')));
    expect(await screen.findByText(/Plan Link Copied/i)).toBeInTheDocument();
  });
  it('filters FAQ topics and opens answers', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('radio', { name: 'Security' }));
    const question = screen.getByRole('button', { name: /How is my financial data protected/i });
    fireEvent.click(question);
    expect(question).toHaveAttribute('aria-expanded', 'true');
  });
  it('opens and closes the mobile navigation', () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Open navigation menu/i }));
    const menu = screen.getByRole('dialog', { name: /Navigation menu/i });
    expect(within(menu).getByRole('link', { name: /Sign In/i })).toHaveAttribute('href', '/login');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Navigation menu/i })).not.toBeInTheDocument();
  });
  it('switches directly from dark to light instead of cycling through auto', () => {
    const setThemeDirect = vi.fn();
    renderPage(
      <AppStateContext.Provider value={{ theme: 'amoled' }}>
        <AppActionsContext.Provider value={{ setThemeDirect }}>
          <LandingNavbar />
        </AppActionsContext.Provider>
      </AppStateContext.Provider>
    );
    fireEvent.click(screen.getByRole('button', { name: /Switch to Light theme/i }));
    expect(setThemeDirect).toHaveBeenCalledWith('light');
  });
  it('retains the vault shortcut', () => {
    renderPage();
    ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'].forEach(key => fireEvent.keyDown(window, { key }));
    expect(screen.getByRole('dialog', { name: /Founding Member/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: /Founding Member/i })).not.toBeInTheDocument();
  });
});
