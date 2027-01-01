import React, { useEffect, useRef, useState } from 'react';
import NetCashflowCard from './NetCashflowCard';
import SavingsRateCard from './SavingsRateCard';
import BalanceInfo from './BalanceInfo';
import AnimatedNumber from './AnimatedNumber';
import FinancialDistributionRing from './FinancialDistributionRing';
import { ArrowDownRight, ArrowUpRight, Download, Eye, EyeOff, MoreHorizontal, Plus, RefreshCw, Share2, Tag, Wallet, Zap } from 'lucide-react';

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
export default function MobileDashboardOverview({ balance, balanceValue = 0, balanceUsesFx = false, financialSyncLabel = 'Sync time unavailable', balanceDefinition = 'Opening balances + recorded net cash flow', onViewAccounts, income, incomeValue = 0, expenses, expensesValue = 0, cashflow, cashflowValue = 0, cashflowHistory = [], cashflowUsesFx = false, formatCashflow, dailyAverage, topExpense, topExpenseShare, savingsRate, savingsRateValue = null, showBalance, onToggleBalance, onAdd, onRefresh, onShare, onExport, refreshing, exporting }) {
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
  const wideMetrics = showBalance && [cashflow, dailyAverage].some((value) => String(value).length > 13);
  const valueTone = (value) => value > 0 ? 'positive' : value < 0 ? 'expense' : 'neutral';
  const savingsTone = !showBalance || savingsRateValue === null ? 'neutral' : valueTone(savingsRateValue);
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
        <div className="mobile-overview-balance-heading">
          <span className="overview-balance-icon overview-balance-icon--mobile" aria-hidden="true"><Wallet size={16} strokeWidth={2} /></span>
          <h2>Available balance</h2>
          <BalanceInfo definition={balanceDefinition} usesFx={balanceUsesFx} />
          <button type="button" className="mobile-overview-privacy" onClick={onToggleBalance} aria-label={showBalance ? 'Hide overview amounts' : 'Show overview amounts'}>{showBalance ? <Eye size={18} /> : <EyeOff size={18} />}</button>
          <button type="button" className="mobile-overview-wallet" onClick={onViewAccounts} aria-label="View accounts"><Wallet size={20} aria-hidden="true" /></button>
        </div>
        <div className="overview-balance-main overview-balance-main--mobile">
          <div className="overview-balance-left">
            <strong className={`mobile-overview-total mobile-overview-value-${valueTone(balanceValue)}`}>{!showBalance ? '••••' : formatCashflow ? <AnimatedNumber value={balanceValue} format={formatCashflow} duration={450} skipAnimationOnMount /> : balance}</strong>
            <p className="mobile-overview-balance-status">
              <span className={`overview-status-dot ${!showBalance ? 'neutral' : balanceValue > 0 ? 'pos' : balanceValue < 0 ? 'neg' : 'neutral'}`} aria-hidden="true" />
              {!showBalance ? 'Balance hidden' : balanceValue > 0 ? 'Positive balance' : balanceValue < 0 ? 'Negative balance' : 'Zero balance'}
            </p>
            <div className="fdr-legend fdr-legend--mobile" aria-label="Income distribution breakdown">
              <span className="fdr-legend-item">
                <span className="fdr-legend-dot rem" aria-hidden="true" />
                <span>Remaining</span>
                <strong>{!showBalance ? '••%' : incomeValue > 0 ? `${Math.max(0, ((incomeValue - expensesValue) / incomeValue) * 100).toFixed(1)}%` : '—'}</strong>
              </span>
              <span className="fdr-legend-item">
                <span className="fdr-legend-dot exp" aria-hidden="true" />
                <span>Expenses</span>
                <strong>{!showBalance ? '••%' : incomeValue > 0 ? `${Math.max(0, (expensesValue / incomeValue) * 100).toFixed(1)}%` : '—'}</strong>
              </span>
            </div>
          </div>
          <FinancialDistributionRing
            income={incomeValue}
            expenses={expensesValue}
            showBalance={showBalance}
            formatCurrency={formatCashflow || String}
          />
        </div>
        <dl className="mobile-overview-movements">
          <div><dt><ArrowUpRight size={15} strokeWidth={2.4} aria-hidden="true" />All-time Income</dt><dd>{amount(income)}</dd></div>
          <div><dt><ArrowDownRight size={15} strokeWidth={2.4} aria-hidden="true" />All-time Expenses</dt><dd>{amount(expenses)}</dd></div>
        </dl>
        <p className="mobile-overview-period">{financialSyncLabel}</p>
      </article>
      <section className={`mobile-overview-grid${wideMetrics ? ' mobile-overview-grid-wide' : ''}`} aria-label="Financial metrics">
        <NetCashflowCard mobile value={cashflowValue} formattedValue={cashflow} formatValue={formatCashflow} history={cashflowHistory} usesFx={cashflowUsesFx} showBalance={showBalance} />
        <SavingsRateCard mobile income={incomeValue} expenses={expensesValue} net={cashflowValue} formatValue={formatCashflow || String} usesFx={cashflowUsesFx} showBalance={showBalance} />
        <MetricCard icon={Zap} label="Daily average" value={amount(dailyAverage)} detail="Last 30 days" tone="spending" />
        <MetricCard icon={Tag} label="Top expense" value={topExpense || '—'} detail={topExpenseShare == null ? 'No period expenses' : `${topExpenseShare}% of period expenses`} tone={topExpense ? 'category' : 'neutral'} wrapValue />
      </section>
      <article className="mobile-overview-distribution"><h2>Selected-period savings rate</h2><div className={`mobile-overview-savings mobile-overview-tone-${savingsTone}`}><span>Income less expenses · selected period</span><strong>{showBalance ? savingsRate : '—'}</strong></div><p>Not a measure of savings account contributions.</p></article>
    </section>
  );
}
