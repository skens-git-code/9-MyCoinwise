import React, { useEffect, useMemo, useState } from 'react';
import {
  getBrandAssetPath,
  getBrandContainerBg,
  resolveBrandLogo,
} from '../utils/brandLogoMatcher';
import './BrandLogo.scss';

const SIZE_MAP = {
  xs: 22,
  sm: 26,
  md: 36,
  lg: 44,
  xl: 52,
};

function getInitials(label) {
  const clean = String(label || '').trim();
  if (!clean) return '•';
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function readDocumentTheme() {
  if (typeof document === 'undefined') return 'dark';
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

function useDocumentTheme(enabled) {
  const [docTheme, setDocTheme] = useState(readDocumentTheme);
  useEffect(() => {
    if (!enabled || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return undefined;
    const observer = new MutationObserver(() => {
      setDocTheme(readDocumentTheme());
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, [enabled]);
  return docTheme;
}

/**
 * Reusable third-party BrandLogo component powered by the centralized
 * local SVG registry. Zero external runtime API calls, theme-aware
 * dark/light asset variants, and loop-safe fallbacks.
 */
export default function BrandLogo({
  name,
  brandId = null,
  size = 'md',
  variant = 'glass',
  fallbackIcon = null,
  fallbackColor = null,
  className = '',
  alt,
  theme: themeProp,
}) {
  const docTheme = useDocumentTheme(!themeProp);
  const theme = themeProp || docTheme;
  const px = typeof size === 'number' ? size : (SIZE_MAP[size] || SIZE_MAP.md);

  const entry = useMemo(() => resolveBrandLogo(name, brandId), [name, brandId]);
  const src = useMemo(() => getBrandAssetPath(entry, theme), [entry, theme]);
  const [failedSrc, setFailedSrc] = useState(null);

  const showImage = Boolean(src && failedSrc !== src);
  const bg = showImage ? getBrandContainerBg(entry, theme) : null;

  const style = {
    '--bl-size': `${px}px`,
    ...(showImage && variant === 'glass' && bg ? { '--bl-bg': bg } : {}),
    ...(!showImage && fallbackColor
      ? { '--bl-fallback-bg': `${fallbackColor}20`, '--bl-fallback-ink': fallbackColor }
      : {}),
  };

  if (showImage) {
    return (
      <span
        className={`mcw-brand-logo mcw-brand-logo--${variant} ${className}`.trim()}
        style={style}
        aria-hidden={alt === '' ? true : undefined}
      >
        <img
          src={src}
          alt={alt ?? `${entry.name} logo`}
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          className="mcw-brand-logo__img"
          onError={() => setFailedSrc(src)}
        />
      </span>
    );
  }

  return (
    <span
      className={`mcw-brand-logo mcw-brand-logo--fallback ${className}`.trim()}
      style={style}
      aria-hidden="true"
    >
      {fallbackIcon || (
        <span className="mcw-brand-logo__initials">{getInitials(name)}</span>
      )}
    </span>
  );
}
