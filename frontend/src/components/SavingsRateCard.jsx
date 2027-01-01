import React, { useCallback } from 'react';
import { Activity } from 'lucide-react';
import AnimatedNumber from './AnimatedNumber';

/** All-time income minus expenses; this is not a measure of account contributions. */
export default function SavingsRateCard({ income, expenses, net, formatValue, showBalance = true, mobile = false, usesFx = false }) {
  const rate = income > 0 ? (net / income) * 100 : null;
  const spentRate = income > 0 ? (expenses / income) * 100 : null;
  const progress = rate === null ? 0 : Math.max(0, Math.min(100, rate));
  const formatRate = useCallback(value => `${value.toFixed(1)}%`, []);
  const status = rate === null ? 'No income recorded' : rate < 0 ? 'Expenses exceed income' : rate === 0 ? 'Income equals expenses' : 'Income exceeds expenses';
  return <article className={`savings-overview-card ${mobile ? 'mobile-overview-metric' : 'bento-balance-subcard bento-retention-meter'}`}>
    <div className="savings-card-heading"><div className="savings-card-title"><span className="savings-card-icon"><Activity size={16} aria-hidden="true"/></span><h3>Savings Rate</h3></div><span>ALL TIME</span></div>
    <div className="savings-card-main"><div className="savings-card-value">{!showBalance || rate === null ? '—' : <AnimatedNumber value={rate} format={formatRate} duration={450} skipAnimationOnMount/>}<small>{showBalance ? 'of income' : 'Hidden'}</small></div><div className="savings-ring" {...(showBalance && rate !== null ? { role: 'meter', 'aria-label': 'Savings rate', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': progress, 'aria-valuetext': `${rate.toFixed(1)} percent of income` } : { 'aria-hidden': true })}><svg viewBox="0 0 48 48" aria-hidden="true"><circle className="savings-ring-track" cx="24" cy="24" r="19"/><circle className="savings-ring-progress" cx="24" cy="24" r="19" pathLength="100" strokeDasharray="100" strokeDashoffset={showBalance ? 100 - progress : 100}/></svg></div></div>
    <div className="savings-card-status">{showBalance ? status : 'Financial amounts hidden'}</div>
    {showBalance && rate !== null && <div className="savings-card-allocation" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, spentRate))}%` }} /><i style={{ width: `${progress}%` }} /></div>}
    {showBalance && <div className="savings-card-breakdown"><div><span>Income less expenses</span><strong>{formatValue(net)}</strong></div><div><span>Expenses {spentRate === null ? '' : `· ${spentRate.toFixed(1)}%`}</span><strong>{formatValue(expenses)}</strong></div></div>}
    <p className="savings-card-note">Recorded income less expenses; refunds follow their recorded direction. Not savings account contributions.{showBalance && usesFx ? ' Current exchange rates applied.' : ''}</p>
  </article>;
}
