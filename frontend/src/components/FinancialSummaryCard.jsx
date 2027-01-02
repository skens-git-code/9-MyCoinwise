import React from 'react';

/** A consistent label, value and supporting detail for financial summaries. */
export default function FinancialSummaryCard({ label, value, detail, icon, tone }) {
  return (
    <div className={`financial-summary-card financial-summary-card--${tone}`}>
      <div className="financial-summary-card__heading">
        <span className="financial-summary-card__icon" aria-hidden="true">{icon}</span>
        <span className="financial-summary-card__label">{label}</span>
      </div>
      <p className="financial-summary-card__value">{value}</p>
      <p className="financial-summary-card__detail">{detail}</p>
    </div>
  );
}
