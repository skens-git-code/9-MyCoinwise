import React, { useCallback, useId, useMemo, useState } from 'react';
import { Activity, TrendingDown, TrendingUp } from 'lucide-react';
import AnimatedNumber from './AnimatedNumber';

export default function NetCashflowCard({ value, formatValue, formattedValue, history = [], showBalance = true, mobile = false, usesFx = false }) {
  const [selected, setSelected] = useState(null);
  const formatSigned = useCallback(amount => `${amount > 0 ? '+' : ''}${formatValue(amount)}`, [formatValue]);
  const gradientId = `cashflow-gradient-${useId().replace(/:/g, '')}`;
  const status = !showBalance ? 'Cash flow hidden' : value > 0 ? 'Positive Cash Flow' : value < 0 ? 'Negative Cash Flow' : history.length ? 'Balanced Cash Flow' : 'No cash flow yet';
  const sign = showBalance ? (value > 0 ? 'positive' : value < 0 ? 'expense' : 'neutral') : 'neutral';
  const Icon = !showBalance ? Activity : value > 0 ? TrendingUp : value < 0 ? TrendingDown : Activity;
  const chart = useMemo(() => {
    if (history.length < 2) return null;
    const min = Math.min(...history.map(point => point.value));
    const range = Math.max(...history.map(point => point.value)) - min;
    const points = history.map((point, index) => ({ ...point, x: 8 + index * 184 / (history.length - 1), y: range ? 52 - (point.value - min) / range * 42 : 31 }));
    let line = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length; i++) {
      const previous = points[i - 1]; const point = points[i]; const mid = (previous.x + point.x) / 2;
      line += ` C ${mid} ${previous.y}, ${mid} ${point.y}, ${point.x} ${point.y}`;
    }
    return { points, line, area: `${line} L ${points.at(-1).x} 60 L ${points[0].x} 60 Z` };
  }, [history]);
  const active = selected !== null ? chart?.points[selected] : null;
  const formatPoint = point => `${point.date}: ${formatValue ? formatValue(point.value) : point.value}`;
  const selectPointer = event => {
    if (!chart) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const x = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    setSelected(Math.round(x * (chart.points.length - 1)));
  };
  return <article className={`cashflow-premium-card ${mobile ? `mobile-overview-metric mobile-overview-tone-${sign}` : 'bento-balance-subcard bento-net-cashflow net-cashflow-card'}`}>
    <div className="cashflow-card-heading"><div className="cashflow-card-title"><span className="cashflow-card-icon"><Icon size={16} aria-hidden="true" /></span><h3>{mobile ? 'Net cashflow' : 'Net Cashflow'}</h3></div><span className="cashflow-card-period">ALL TIME</span></div>
    <div className="cashflow-card-value" aria-label={showBalance ? `Net cash flow: ${formatValue ? `${value > 0 ? '+' : ''}${formatValue(value)}` : formattedValue || value}` : 'Net cash flow hidden'}>
      {showBalance ? (formatValue ? <AnimatedNumber value={value} format={formatSigned} duration={450} skipAnimationOnMount /> : formattedValue) : '••••'}
    </div>
    <div className={`cashflow-card-status ${sign}`}><span aria-hidden="true" />{status}</div>
    {showBalance && chart ? <div className="cashflow-history"><div className="cashflow-history-caption"><span>Cumulative net</span><span>{chart.points.length} transaction days</span></div><svg viewBox="0 0 200 60" preserveAspectRatio="none" className="cashflow-history-chart" role="group" aria-label="Cumulative net cash flow by transaction day" onPointerMove={selectPointer} onPointerDown={selectPointer} onPointerLeave={() => setSelected(null)}><defs><linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1"><stop stopColor="#c8baff" stopOpacity=".35"/><stop offset="1" stopColor="#c8baff" stopOpacity="0"/></linearGradient></defs><path d={chart.area} fill={`url(#${gradientId})`}/><path className="cashflow-history-line" d={chart.line} pathLength="1" fill="none" stroke="currentColor" strokeWidth="2"/>{chart.points.map((point, index) => <circle key={point.date} cx={point.x} cy={point.y} r={selected === index ? 3.5 : 2} fill="currentColor" tabIndex="0" role="button" aria-label={formatPoint(point)} onFocus={() => setSelected(index)} onBlur={() => setSelected(null)}><title>{formatPoint(point)}</title></circle>)}</svg><div className="cashflow-history-detail">{active ? formatPoint(active) : 'Select a point to inspect'}</div></div> : <p className="cashflow-card-context">{showBalance ? 'Income minus expenses · all time' : 'Amounts hidden'}</p>}
    {showBalance && usesFx && <p className="cashflow-card-fx">Converted using current exchange rates</p>}
  </article>;
}
