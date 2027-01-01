import React, { useId, useMemo, useState } from 'react';

export default function BalanceHistorySparkline({ history, formatValue, usesFx }) {
  const [selected, setSelected] = useState(null);
  const id = `balance-history-${useId().replace(/:/g, '')}`;
  const chart = useMemo(() => {
    if (history.length < 2) return null;
    const values = history.map(item => item.value); const min = Math.min(...values); const range = Math.max(...values) - min;
    const points = history.map((item, index) => ({ ...item, x: 5 + index * 190 / (history.length - 1), y: range ? 34 - (item.value - min) / range * 27 : 20 }));
    let line = `M ${points[0].x} ${points[0].y}`;
    for (let i = 1; i < points.length; i++) { const previous = points[i - 1]; const point = points[i]; const middle = (previous.x + point.x) / 2; line += ` C ${middle} ${previous.y}, ${middle} ${point.y}, ${point.x} ${point.y}`; }
    return { points, line, area: `${line} L ${points.at(-1).x} 40 L ${points[0].x} 40 Z` };
  }, [history]);
  if (!chart) return null;
  const selectedPoint = selected === null ? null : chart.points[selected];
  return <div className="balance-history"><svg viewBox="0 0 200 40" preserveAspectRatio="none" role="group" aria-label="Balance reconstructed from opening balances and recorded transactions" onPointerMove={event => { const bounds = event.currentTarget.getBoundingClientRect(); if (bounds.width) setSelected(Math.max(0, Math.min(chart.points.length - 1, Math.round((event.clientX - bounds.left) / bounds.width * (chart.points.length - 1))))); }} onPointerLeave={() => setSelected(null)}><defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop stopColor="#223c1b" stopOpacity=".22"/><stop offset="1" stopColor="#223c1b" stopOpacity="0"/></linearGradient></defs><path d={chart.area} fill={`url(#${id})`}/><path className="balance-history-line" d={chart.line} pathLength="1" fill="none" stroke="currentColor" strokeWidth="1.5"/>{chart.points.map((point, index) => <circle key={point.date} cx={point.x} cy={point.y} r="2" fill="currentColor" role="button" tabIndex="0" aria-label={`${point.date}: ${formatValue(point.value)}`} onFocus={() => setSelected(index)} onBlur={() => setSelected(null)}><title>{point.date}: {formatValue(point.value)}</title></circle>)}</svg><small>{selectedPoint ? `${selectedPoint.date} · ${formatValue(selectedPoint.value)}` : usesFx ? 'Current exchange rates' : ''}</small></div>;
}
