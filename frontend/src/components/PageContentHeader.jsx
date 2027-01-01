import React from 'react';

/**
 * Unified Secondary Page Content Header
 * Renders a consistent, accessible page-level heading inside the main content area
 * below the primary navigation header. Consumes centralized `--page-heading-*` tokens.
 */
export default function PageContentHeader({
  title,
  subtitle,
  badge,
  icon,
  actions,
  as: HeadingTag = 'h1',
  className = '',
  id,
}) {
  return (
    <header className={`mcw-page-heading ${className}`.trim()}>
      <div className="mcw-page-heading__main">
        <div className="mcw-page-heading__title-row">
          {icon ? (
            <span className="mcw-page-heading__icon" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <HeadingTag id={id} className="mcw-page-heading__title">
            {title}
          </HeadingTag>
          {badge ? <span className="mcw-page-heading__badge">{badge}</span> : null}
        </div>
        {subtitle ? <p className="mcw-page-heading__subtitle">{subtitle}</p> : null}
      </div>
      {actions ? <div className="mcw-page-heading__actions">{actions}</div> : null}
    </header>
  );
}
