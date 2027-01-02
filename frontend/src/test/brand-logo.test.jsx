import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import React from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { BRAND_LOGO_REGISTRY } from '../data/brandLogoRegistry';
import { getBrandAssetPath, resolveBrandLogo } from '../utils/brandLogoMatcher';
import BrandLogo from '../components/BrandLogo';

const PUBLIC_DIR = path.resolve(process.cwd(), 'public');

describe('Brand Logo Registry integrity & security', () => {
  it('registers unique IDs and every local SVG exists and is sanitized', () => {
    const ids = new Set();
    for (const entry of BRAND_LOGO_REGISTRY) {
      expect(ids.has(entry.id), `Duplicate brand ID: ${entry.id}`).toBe(false);
      ids.add(entry.id);

      const pathsToCheck = [entry.path, entry.darkPath].filter(Boolean);
      for (const rel of pathsToCheck) {
        expect(rel.startsWith('/logos/'), `Path must be local under /logos/: ${rel}`).toBe(true);
        const full = path.join(PUBLIC_DIR, rel.replace(/^\//, ''));
        expect(fs.existsSync(full), `Missing SVG asset: ${full}`).toBe(true);
        const svg = fs.readFileSync(full, 'utf8');
        expect(svg.toLowerCase()).toContain('<svg');
        expect(svg.toLowerCase()).not.toContain('<script');
        expect(svg.toLowerCase()).not.toContain('<foreignobject');
        expect(/\son[a-z]+\s*=/i.test(svg), `Inline event handler found in ${rel}`).toBe(false);
        expect(/href\s*=\s*["']\s*https?:/i.test(svg), `External href found in ${rel}`).toBe(false);
      }
    }
  });
});

describe('Brand Logo Matcher', () => {
  it.each([
    ['YouTube Premium', 'youtube'],
    ['Netflix Premium', 'netflix'],
    ['Spotify Family', 'spotify'],
    ['ChatGPT Plus', 'chatgpt'],
    ['Claude Pro', 'claude'],
    ['Google One AI Premium', 'google-one'],
    ['Amazon Prime', 'amazon-prime-video'],
    ['Microsoft 365 Personal', 'microsoft-365'],
    ['Instagram Meta Verified', 'instagram'],
    ['Apple iCloud', 'icloud'],
    ['Discord Nitro', 'discord'],
    ['Xbox Game Pass', 'xbox'],
    ['Disney+', 'disney-plus'],
    ['HDFC Bank Salary', 'hdfc-bank'],
    ['UPI/SWIGGY', 'swiggy'],
    ['GPay Recharge', 'google-pay'],
  ])('maps "%s" -> %s', (input, expectedId) => {
    const resolved = resolveBrandLogo(input);
    expect(resolved, `Expected ${input} to match ${expectedId}`).not.toBeNull();
    expect(resolved.id).toBe(expectedId);
  });

  it.each(['Super Grocery', 'Max Store', 'Local Chai Shop', 'Rent', ''])('returns null for unrelated merchant "%s"', (input) => {
    expect(resolveBrandLogo(input)).toBeNull();
  });

  it('selects dark-theme SVG variant when available', () => {
    const chatgpt = resolveBrandLogo('ChatGPT Plus');
    expect(getBrandAssetPath(chatgpt, 'light')).toBe('/logos/ai/chatgpt.svg');
    expect(getBrandAssetPath(chatgpt, 'dark')).toBe('/logos/ai/chatgpt-dark.svg');
    expect(getBrandAssetPath(chatgpt, 'amoled')).toBe('/logos/ai/chatgpt-dark.svg');
  });
});

describe('BrandLogo component', () => {
  it('renders official local SVG with explicit dimensions and lazy loading', () => {
    render(<BrandLogo name="YouTube Premium" size={44} theme="dark" />);
    const img = screen.getByRole('img', { name: /YouTube logo/i });
    expect(img).toHaveAttribute('src', '/logos/entertainment/youtube.svg');
    expect(img).toHaveAttribute('width', '44');
    expect(img).toHaveAttribute('height', '44');
    expect(img).toHaveAttribute('loading', 'lazy');
  });

  it('falls back to initials cleanly on unknown brand', () => {
    const { container } = render(<BrandLogo name="Blue Tokai" size={36} />);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('BT');
  });

  it('falls back without looping when an image fails to load', () => {
    const { container } = render(<BrandLogo name="Netflix" size={36} theme="dark" />);
    const img = screen.getByRole('img', { name: /Netflix logo/i });
    fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe('NE');
  });
});
