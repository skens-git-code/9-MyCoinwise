/* —————————————————————————————————————
 * Financial Distribution Ring
 * Lightweight, interactive SVG ring showing recorded income distribution
 * between remaining income and expenses, with full privacy masking and
 * edge-case handling (zero income, overspend/deficit, hidden balance).
 * ————————————————————————————————————— */

import React, { useMemo, useState } from 'react';

const SIZE = 128;
const STROKE = 10;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
const GAP_PX = 4.5; // ~4 degrees visual separation between segments

export default function FinancialDistributionRing({
  income = 0,
  expenses = 0,
  showBalance = true,
  formatCurrency,
}) {
  const [activeSegment, setActiveSegment] = useState(null); // null | 'remaining' | 'expense'

  const model = useMemo(() => {
    const safeIncome = Number.isFinite(Number(income)) ? Math.max(0, Number(income)) : 0;
    const safeExpense = Number.isFinite(Number(expenses)) ? Math.max(0, Number(expenses)) : 0;

    if (!showBalance) {
      return { state: 'hidden', remPct: 0, expPct: 0, remAmt: 0, expAmt: 0, remLen: 0, expLen: 0 };
    }
    if (safeIncome <= 0) {
      return { state: 'no_income', remPct: 0, expPct: 0, remAmt: 0, expAmt: safeExpense, remLen: 0, expLen: 0 };
    }
    const rawRem = safeIncome - safeExpense;
    if (rawRem < 0) {
      const overPct = ((safeExpense - safeIncome) / safeIncome) * 100;
      return {
        state: 'deficit',
        remPct: 0,
        expPct: (safeExpense / safeIncome) * 100,
        overPct,
        remAmt: rawRem,
        expAmt: safeExpense,
        remLen: 0,
        expLen: CIRCUMFERENCE,
      };
    }

    const remPct = Math.max(0, Math.min(100, (rawRem / safeIncome) * 100));
    const expPct = Math.max(0, Math.min(100, (safeExpense / safeIncome) * 100));
    const hasBoth = remPct > 0.5 && expPct > 0.5;
    const gapTotal = hasBoth ? GAP_PX * 2 : 0;
    const usable = Math.max(0, CIRCUMFERENCE - gapTotal);
    const remLen = hasBoth ? Math.max(0, (remPct / 100) * usable) : (remPct > 0 ? CIRCUMFERENCE : 0);
    const expLen = hasBoth ? Math.max(0, (expPct / 100) * usable) : (expPct > 0 ? CIRCUMFERENCE : 0);

    return {
      state: 'normal',
      remPct,
      expPct,
      remAmt: rawRem,
      expAmt: safeExpense,
      remLen,
      expLen,
      expOffset: hasBoth ? -(remLen + GAP_PX) : 0,
    };
  }, [income, expenses, showBalance]);

  const fmtAmt = (val) => (typeof formatCurrency === 'function' ? formatCurrency(val) : String(val));

  let centerValue = '—';
  let centerLabel = 'No income';
  let centerTone = 'neutral';
  let tooltipText = null;

  if (model.state === 'hidden') {
    centerValue = '••%';
    centerLabel = 'Hidden';
    centerTone = 'neutral';
  } else if (model.state === 'deficit') {
    centerValue = `+${model.overPct.toFixed(0)}%`;
    centerLabel = 'Over income';
    centerTone = 'expense';
    tooltipText = activeSegment === 'expense'
      ? `Expenses: ${fmtAmt(model.expAmt)}`
      : null;
  } else if (model.state === 'normal') {
    if (activeSegment === 'expense') {
      centerValue = `${model.expPct.toFixed(1)}%`;
      centerLabel = 'Expenses';
      centerTone = 'expense';
      tooltipText = fmtAmt(model.expAmt);
    } else {
      centerValue = `${model.remPct.toFixed(1)}%`;
      centerLabel = 'Remaining';
      centerTone = 'remaining';
      tooltipText = activeSegment === 'remaining' ? fmtAmt(model.remAmt) : null;
    }
  }

  const clearActive = () => setActiveSegment(null);

  return (
    <div
      className="fdr-wrap"
      onMouseLeave={clearActive}
      aria-label={
        !showBalance
          ? 'Income distribution hidden'
          : model.state === 'no_income'
            ? 'No recorded income to distribute'
            : model.state === 'deficit'
              ? `Expenses exceed recorded income by ${model.overPct.toFixed(0)} percent`
              : `${model.remPct.toFixed(1)} percent remaining, ${model.expPct.toFixed(1)} percent expenses`
      }
    >
      <svg
        className="fdr-svg"
        viewBox={`0 0 ${SIZE} ${SIZE}`}
        role="img"
        aria-hidden="true"
      >
        {/* Background track */}
        <circle
          className="fdr-track"
          cx={SIZE / 2}
          cy={SIZE / 2}
          r={RADIUS}
          fill="none"
          strokeWidth={STROKE}
        />

        {/* Remaining income segment */}
        {model.state === 'normal' && model.remLen > 0 && (
          <circle
            className={`fdr-seg fdr-seg--remaining ${activeSegment === 'remaining' ? 'is-active' : ''} ${activeSegment === 'expense' ? 'is-dim' : ''}`}
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={activeSegment === 'remaining' ? STROKE + 2 : STROKE}
            strokeLinecap="round"
            strokeDasharray={`${model.remLen} ${CIRCUMFERENCE}`}
            strokeDashoffset={0}
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            tabIndex={showBalance ? 0 : -1}
            onMouseEnter={() => setActiveSegment('remaining')}
            onFocus={() => setActiveSegment('remaining')}
            onBlur={clearActive}
            onClick={() => setActiveSegment((prev) => (prev === 'remaining' ? null : 'remaining'))}
          />
        )}

        {/* Expense segment */}
        {(model.state === 'normal' || model.state === 'deficit') && model.expLen > 0 && (
          <circle
            className={`fdr-seg fdr-seg--expense ${activeSegment === 'expense' ? 'is-active' : ''} ${activeSegment === 'remaining' ? 'is-dim' : ''}`}
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={RADIUS}
            fill="none"
            strokeWidth={activeSegment === 'expense' ? STROKE + 2 : STROKE}
            strokeLinecap="round"
            strokeDasharray={`${model.expLen} ${CIRCUMFERENCE}`}
            strokeDashoffset={model.expOffset || 0}
            transform={`rotate(-90 ${SIZE / 2} ${SIZE / 2})`}
            tabIndex={showBalance ? 0 : -1}
            onMouseEnter={() => setActiveSegment('expense')}
            onFocus={() => setActiveSegment('expense')}
            onBlur={clearActive}
            onClick={() => setActiveSegment((prev) => (prev === 'expense' ? null : 'expense'))}
          />
        )}
      </svg>

      <div className="fdr-center" aria-live="polite">
        <span className={`fdr-value tone-${centerTone}`}>{centerValue}</span>
        <span className="fdr-label">{centerLabel}</span>
        {tooltipText && <span className="fdr-sub">{tooltipText}</span>}
      </div>
    </div>
  );
}
