import React, { useMemo } from 'react';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Eye,
  EyeOff,
  Info,
  Minus,
  ShieldCheck,
  TrendingDown,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import AnimatedNumber from './AnimatedNumber';
import './FinancialIntelligenceStack.scss';

function NetPositionTooltip({ active, payload, formatCurrency }) {
  if (!active || !payload?.length) return null;
  const pt = payload[0].payload;
  return (
    <div className="fis-tooltip">
      <span>{pt.dateLabel}</span>
      <strong>{formatCurrency(pt.value)}</strong>
    </div>
  );
}

/**
 * Financial Intelligence Stack — Liquid Glass Edition.
 * Replaces ONLY the Net Position, Insights, and Status Badges cards inside
 * Dashboard's right column while preserving all other Dashboard widgets.
 */
export default function FinancialIntelligenceStack({
  rawBalance = 0,
  periodIncome = 0,
  periodExpense = 0,
  history = [],
  momMetrics,
  showBalance = true,
  onToggleBalance,
  loading = false,
  hasLoadedOnce = true,
  formatCurrency,
  formatAnimatedCurrency,
  onBalanceComplete,
}) {
  const isDeficit = rawBalance < 0;
  const isBalanced = rawBalance === 0;
  const statusLabel = !showBalance
    ? 'Hidden'
    : isDeficit
      ? 'Deficit'
      : isBalanced
        ? 'Balanced'
        : 'Surplus';
  const statusTone = !showBalance || isBalanced ? 'neutral' : isDeficit ? 'neg' : 'pos';
  const strokeColor = isDeficit ? '#FB7185' : isBalanced ? '#B6A2FF' : '#20E3A2';

  // Normalize genuine historical points for the interactive AreaChart
  const chartData = useMemo(() => {
    if (!Array.isArray(history) || history.length < 2) return [];
    return history
      .filter((pt) => Number.isFinite(Number(pt?.value)))
      .map((pt) => ({
        dateLabel: pt.label || pt.date || '',
        value: Number(pt.value),
      }));
  }, [history]);

  // Derived flow & ratio calculations (safe against zero & negative baselines)
  const netFlow = periodIncome - periodExpense;
  const hasIncome = periodIncome > 0;
  const hasExpense = periodExpense > 0;
  const expenseRatio = hasIncome ? (periodExpense / periodIncome) * 100 : null;
  const retentionRate = hasIncome ? ((periodIncome - periodExpense) / periodIncome) * 100 : null;
  const coverageRatio = hasExpense ? periodIncome / periodExpense : null;

  const expBarPct = hasIncome
    ? Math.max(0, Math.min(100, (periodExpense / periodIncome) * 100))
    : hasExpense
      ? 100
      : 0;
  const remBarPct = hasIncome ? Math.max(0, 100 - expBarPct) : 0;

  const insightText = useMemo(() => {
    if (!showBalance) return 'Amounts are currently hidden for privacy.';
    if (!hasIncome && !hasExpense) return 'No recorded income or expenses in this period yet.';
    if (!hasIncome && hasExpense) return `Expenses total ${formatCurrency(periodExpense)} with no recorded income in this period.`;
    if (netFlow > 0) {
      return `Recorded income exceeds expenses by ${formatCurrency(netFlow)} (${retentionRate.toFixed(1)}% retained).`;
    }
    if (netFlow < 0) {
      return `Recorded expenses exceed income by ${formatCurrency(Math.abs(netFlow))} (${expenseRatio.toFixed(1)}% of income).`;
    }
    return 'Recorded income and expenses are balanced in this period.';
  }, [showBalance, hasIncome, hasExpense, netFlow, periodExpense, retentionRate, expenseRatio, formatCurrency]);

  const balDelta = momMetrics?.balance;
  const showDelta = Boolean(
    balDelta &&
    balDelta.val &&
    balDelta.val !== 'New' &&
    balDelta.val !== '—' &&
    (hasIncome || hasExpense)
  );

  const mask = (text) => (showBalance ? text : '••••••');

  return (
    <div className="fis-stack">
      {/* ── 01. Net Position Intelligence Card ── */}
      <section
        className="fis-card bento-hero"
        aria-label={showBalance ? `Net Position: ${formatCurrency(rawBalance)}` : 'Net Position: hidden'}
      >
        <div className="fis-head">
          <div className="fis-title-group">
            <span className="fis-icon-box" aria-hidden="true">
              <Wallet size={16} strokeWidth={2} />
            </span>
            <h3 className="fis-title">Net Position</h3>
          </div>
          <div className="fis-head-actions">
            <span className={`fis-status-pill fis-status-pill--${statusTone}`}>
              {statusLabel}
            </span>
            <button
              type="button"
              className="fis-icon-btn"
              onClick={onToggleBalance}
              aria-label={showBalance ? 'Hide balance' : 'Show balance'}
              title={showBalance ? 'Hide balance' : 'Show balance'}
            >
              {showBalance ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
          </div>
        </div>

        <h2
          className={`fis-hero-num is-${statusTone === 'neutral' ? 'zero' : statusTone}`}
          style={{ fontVariantNumeric: 'tabular-nums' }}
        >
          {loading && !hasLoadedOnce ? (
            '—'
          ) : !showBalance ? (
            '••••••••'
          ) : (
            <AnimatedNumber
              value={rawBalance}
              duration={750}
              format={formatAnimatedCurrency}
              onComplete={onBalanceComplete}
              skipAnimationOnMount
            />
          )}
        </h2>

        {showBalance && chartData.length >= 2 ? (
          <div className="fis-chart-wrap">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 6, right: 6, left: 6, bottom: 0 }}>
                <defs>
                  <linearGradient id="fisAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={strokeColor} stopOpacity={0.28} />
                    <stop offset="100%" stopColor={strokeColor} stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="rgba(255,255,255,0.08)" />
                <XAxis dataKey="dateLabel" hide />
                <YAxis hide domain={['auto', 'auto']} />
                <Tooltip content={<NetPositionTooltip formatCurrency={formatCurrency} />} />
                <Area
                  type="monotone"
                  dataKey="value"
                  stroke={strokeColor}
                  strokeWidth={2.2}
                  fill="url(#fisAreaGrad)"
                  dot={false}
                  activeDot={{ r: 4, fill: strokeColor, stroke: '#000000', strokeWidth: 2 }}
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="fis-chart-empty">
            {showBalance ? 'Add more dated transactions to chart net position history' : 'Trend hidden while amounts are masked'}
          </div>
        )}

        <div className="fis-meta-row">
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
            <Info size={12} aria-hidden="true" />
            Opening balances + net transactions
          </span>
          {showDelta && (
            <span className={`fis-delta-chip ${balDelta.dir}`}>
              {balDelta.dir === 'up' && <ArrowUpRight size={12} aria-hidden="true" />}
              {balDelta.dir === 'down' && <ArrowDownRight size={12} aria-hidden="true" />}
              {balDelta.dir === 'neutral' && <Minus size={12} aria-hidden="true" />}
              {balDelta.val} vs last mo
            </span>
          )}
        </div>
      </section>

      {/* ── 02. Financial Flow Distribution Card ── */}
      <section className="fis-card" aria-label="Financial Flow Distribution">
        <div className="fis-head">
          <div className="fis-title-group">
            <span className="fis-icon-box" aria-hidden="true">
              <Activity size={16} strokeWidth={2} />
            </span>
            <h3 className="fis-title">Financial Flow</h3>
          </div>
        </div>

        <div className="fis-flow-grid">
          <div className="fis-flow-panel">
            <span className="fis-flow-label">
              <TrendingUp size={13} color="#20E3A2" aria-hidden="true" />
              Income
            </span>
            <strong className="fis-flow-val is-pos">
              {mask(`${periodIncome > 0 ? '+' : ''}${formatCurrency(periodIncome)}`)}
            </strong>
          </div>
          <div className="fis-flow-panel">
            <span className="fis-flow-label">
              <TrendingDown size={13} color="#FB7185" aria-hidden="true" />
              Expenses
            </span>
            <strong className="fis-flow-val is-neg">
              {mask(`${periodExpense > 0 ? '-' : ''}${formatCurrency(periodExpense)}`)}
            </strong>
          </div>
        </div>

        <div className="fis-dist-section">
          <div
            className="fis-dist-bar"
            role="img"
            aria-label={
              !showBalance
                ? 'Distribution hidden'
                : hasIncome
                  ? `Remaining ${remBarPct.toFixed(1)}%, Expenses ${expBarPct.toFixed(1)}%`
                  : 'No recorded income'
            }
          >
            {showBalance && remBarPct > 0 && (
              <div className="fis-dist-seg fis-dist-seg--rem" style={{ width: `${remBarPct}%` }} />
            )}
            {showBalance && expBarPct > 0 && (
              <div className="fis-dist-seg fis-dist-seg--exp" style={{ width: `${expBarPct}%` }} />
            )}
          </div>
          <div className="fis-dist-legend">
            <span>
              Remaining <strong>{!showBalance ? '••%' : retentionRate === null ? '—' : `${retentionRate.toFixed(1)}%`}</strong>
            </span>
            <span>
              Expense ratio <strong>{!showBalance ? '••%' : expenseRatio === null ? '—' : `${expenseRatio.toFixed(1)}%`}</strong>
            </span>
          </div>
        </div>

        <p className="fis-insight-line">{insightText}</p>
      </section>

      {/* ── 03. Financial Status Overview ── */}
      <section className="fis-card" aria-label="Financial Status Overview">
        <div className="fis-head">
          <div className="fis-title-group">
            <span className="fis-icon-box" aria-hidden="true">
              <ShieldCheck size={16} strokeWidth={2} />
            </span>
            <h3 className="fis-title">Financial Status</h3>
          </div>
          <span className={`fis-status-pill fis-status-pill--${statusTone}`}>
            {statusLabel}
          </span>
        </div>

        <div className="fis-status-list">
          <div className="fis-status-row">
            <div className="fis-status-top">
              <span className="fis-status-label">Income Coverage Ratio</span>
              <span className={`fis-status-value ${coverageRatio !== null && coverageRatio >= 1 ? 'is-pos' : coverageRatio !== null ? 'is-neg' : ''}`}>
                {!showBalance ? '••' : coverageRatio === null ? (hasIncome ? 'No expenses' : '—') : `${coverageRatio.toFixed(2)}×`}
              </span>
            </div>
            <p className="fis-status-note">Recorded income divided by recorded expenses</p>
          </div>

          <div className="fis-status-row">
            <div className="fis-status-top">
              <span className="fis-status-label">Expense-to-Income Ratio</span>
              <span className={`fis-status-value ${expenseRatio !== null && expenseRatio > 100 ? 'is-neg' : ''}`}>
                {!showBalance ? '••%' : expenseRatio === null ? '—' : `${expenseRatio.toFixed(1)}%`}
              </span>
            </div>
            <div className="fis-mini-track" aria-hidden="true">
              <span
                className={expenseRatio !== null && expenseRatio > 100 ? 'is-neg' : 'is-neutral'}
                style={{ width: `${showBalance ? Math.min(100, Math.max(0, expBarPct)) : 0}%` }}
              />
            </div>
          </div>

          <div className="fis-status-row">
            <div className="fis-status-top">
              <span className="fis-status-label">Income Retention Rate</span>
              <span className={`fis-status-value ${retentionRate !== null && retentionRate > 0 ? 'is-pos' : retentionRate !== null && retentionRate < 0 ? 'is-neg' : ''}`}>
                {!showBalance ? '••%' : retentionRate === null ? '—' : `${retentionRate.toFixed(1)}%`}
              </span>
            </div>
            <div className="fis-mini-track" aria-hidden="true">
              <span
                className={retentionRate !== null && retentionRate < 0 ? 'is-neg' : 'is-pos'}
                style={{ width: `${showBalance && retentionRate !== null ? Math.min(100, Math.max(0, retentionRate)) : 0}%` }}
              />
            </div>
            <p className="fis-status-note">Retained cashflow; not savings-account contributions</p>
          </div>
        </div>
      </section>
    </div>
  );
}
