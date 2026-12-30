import React, { useEffect, useRef, useState } from 'react';
import { Activity, ArrowDownRight, ArrowUpRight, Download, Eye, EyeOff, MoreHorizontal, Plus, RefreshCw, Share2, Tag, TrendingDown, TrendingUp, Wallet, Zap } from 'lucide-react';

function MetricCard({ icon: Icon, label, value, detail, tone, wrapValue = false }) {
  return (
    <article className={`mobile-overview-metric mobile-overview-tone-${tone}`}>
      <div className="mobile-overview-metric-heading"><span className="mobile-overview-metric-icon"><Icon size={18} strokeWidth={1.8} aria-hidden="true" /></span><h3>{label}</h3></div>
      <strong className={wrapValue ? 'mobile-overview-text-value' : undefined}>{value}</strong>
      <p>{detail}</p>
    </article>
  );
}

/** Mobile presentation consumes the dashboard's canonical calculated values. */
export default function MobileDashboardOverview({ balance, balanceValue = 0, income, expenses, cashflow, cashflowValue = 0, retention, spent, dailyAverage, topExpense, topExpenseShare, savingsRate, savingsRateValue = null, showBalance, onToggleBalance, onAdd, onRefresh, onShare, onExport, refreshing, exporting }) {
  const [actionsOpen, setActionsOpen] = useState(false);
  const actionsRef = useRef(null);
  const triggerRef = useRef(null);
  useEffect(() => {
    if (!actionsOpen) return;
    const closeOutside = (event) => {
      if (!actionsRef.current?.contains(event.target)) setActionsOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setActionsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [actionsOpen]);
  const amount = (value) => showBalance ? value : '••••';
  const retentionText = retention === null ? '—' : `${retention.toFixed(1)}%`;
  const wideMetrics = showBalance && [cashflow, dailyAverage].some((value) => String(value).length > 13);
  const valueTone = (value) => value > 0 ? 'positive' : value < 0 ? 'expense' : 'neutral';
  const retentionTone = retention !== null && retention < 0 ? 'expense' : 'retained';
  const savingsTone = savingsRateValue === null ? 'neutral' : valueTone(savingsRateValue);
  return (
    <section className="mobile-overview" aria-label="Financial overview">
      <div className="mobile-overview-toolbar" aria-label="Transaction actions">
        <button type="button" className="mobile-overview-add" onClick={onAdd}><Plus size={20} />Add transaction</button>
        <button type="button" className="mobile-overview-icon" onClick={onRefresh} disabled={refreshing} aria-label="Refresh dashboard" aria-busy={refreshing}><RefreshCw size={20} className={refreshing ? 'spinning' : ''} /></button>
        <div ref={actionsRef} className="mobile-overview-actions">
          <button type="button" ref={triggerRef} className="mobile-overview-icon" onClick={() => setActionsOpen(!actionsOpen)} aria-expanded={actionsOpen} aria-controls="mobile-dashboard-actions" aria-label="More dashboard actions"><MoreHorizontal size={22} /></button>
          {actionsOpen && <div id="mobile-dashboard-actions" className="mobile-overview-action-list" role="group" aria-label="More dashboard actions">
            <button type="button" onClick={() => { setActionsOpen(false); onShare(); }}><Share2 size={18} />Share dashboard</button>
            <button type="button" disabled={exporting} onClick={() => { setActionsOpen(false); onExport(); }}><Download size={18} />Download CSV</button>
          </div>}
        </div>
      </div>
      <article className="mobile-overview-balance">
        <div className="mobile-overview-balance-heading"><h2>Available balance</h2><button type="button" className="mobile-overview-privacy" onClick={onToggleBalance} aria-label={showBalance ? 'Hide financial amounts' : 'Show financial amounts'}>{showBalance ? <Eye size={18} /> : <EyeOff size={18} />}</button><span className="mobile-overview-wallet"><Wallet size={20} aria-hidden="true" /></span></div>
        <strong className={`mobile-overview-total mobile-overview-value-${valueTone(balanceValue)}`}>{amount(balance)}</strong>
        <dl className="mobile-overview-movements">
          <div><dt><ArrowDownRight size={16} aria-hidden="true" />Income</dt><dd>{amount(income)}</dd></div>
          <div><dt><ArrowUpRight size={16} aria-hidden="true" />Expenses</dt><dd>{amount(expenses)}</dd></div>
        </dl>
        <p className="mobile-overview-period">All-time overview</p>
      </article>
      <section className={`mobile-overview-grid${wideMetrics ? ' mobile-overview-grid-wide' : ''}`} aria-label="Financial metrics">
        <MetricCard icon={cashflowValue < 0 ? TrendingDown : TrendingUp} label="Net cashflow" value={amount(cashflow)} detail="All time" tone={valueTone(cashflowValue)} />
        <MetricCard icon={Activity} label="Income retained" value={retentionText} detail="Of total income" tone={retentionTone} />
        <MetricCard icon={Zap} label="Daily average" value={amount(dailyAverage)} detail="Last 30 days" tone="spending" />
        <MetricCard icon={Tag} label="Top expense" value={topExpense || '—'} detail={topExpenseShare == null ? 'No period expenses' : `${topExpenseShare}% of period expenses`} tone={topExpense ? 'category' : 'neutral'} wrapValue />
      </section>
      <article className="mobile-overview-distribution">
        <h2>Income distribution</h2>
        {retention === null ? <p>Add income to see its distribution.</p> : <>
          <div className="mobile-overview-track" role="meter" aria-label="Income retained" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.max(0, Math.min(100, retention))} aria-valuetext={`${retention.toFixed(1)}% retained, ${spent.toFixed(1)}% spent`}><span style={{ width: `${Math.max(0, Math.min(100, retention))}%` }} /></div>
          <div className="mobile-overview-distribution-labels"><span>{retention < 0 ? 'Deficit' : 'Retained'} {Math.abs(retention).toFixed(1)}%</span><span>Spent {spent.toFixed(1)}%</span></div>
          {retention < 0 && <p>Expenses exceeded income in this period.</p>}
        </>}
        <div className={`mobile-overview-savings mobile-overview-tone-${savingsTone}`}><span>Savings rate · selected period</span><strong>{savingsRate}</strong></div>
      </article>
    </section>
  );
}
