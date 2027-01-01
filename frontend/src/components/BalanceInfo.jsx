import React from 'react';
import { Info } from 'lucide-react';

/** Native disclosure works with pointer, keyboard and assistive technology. */
export default function BalanceInfo({ definition, usesFx = false }) {
  return <details className="balance-info">
    <summary className="overview-balance-action" aria-label="About available balance"><Info size={16} aria-hidden="true" /></summary>
    <div className="balance-info-popover">{definition}. {usesFx && 'Amounts in other currencies use current exchange rates.'}</div>
  </details>;
}
