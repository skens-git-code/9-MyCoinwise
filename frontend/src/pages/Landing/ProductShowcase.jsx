import React, { useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Monitor, Smartphone } from 'lucide-react';

const screens = [
  { id: 'dashboard', title: 'Your whole picture.', label: 'Dashboard', description: 'Bring your financial life into focus with an overview of balances, income, and spending.' },
  { id: 'transactions', title: 'Every move, in view.', label: 'Transactions', description: 'Find the details behind your everyday spending and income.' },
  { id: 'analytics', title: 'Patterns with purpose.', label: 'Analytics', description: 'Explore the trends that help you understand your money.' },
  { id: 'calendar', title: 'A little more prepared.', label: 'Calendar', description: 'Keep an eye on the dates and events that shape your plans.' },
  { id: 'budgets', title: 'Plans that make room.', label: 'Budgets', description: 'Organize your spending around the things that matter.' },
  { id: 'goals', title: 'Make someday visible.', label: 'Goals', description: 'Give your plans a place to grow, one step at a time.' },
  { id: 'wealth', title: 'See the bigger picture.', label: 'Wealth', description: 'Bring your assets and long-term progress together.' },
  { id: 'cashflow', title: 'Know where it flows.', label: 'Cash flow', description: 'Get perspective on the money coming in and going out.' },
];

export default function ProductShowcase() {
  const [index, setIndex] = useState(0);
  const [theme, setTheme] = useState('amoled');
  const [device, setDevice] = useState('desktop');
  const touchStart = useRef(null);
  const screen = screens[index];
  const move = delta => setIndex(current => (current + delta + screens.length) % screens.length);
  const onKeyDown = event => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'ArrowRight') { event.preventDefault(); move(1); }
    if (event.key === 'ArrowLeft') { event.preventDefault(); move(-1); }
  };
  return <section className="product-showcase" id="product" aria-labelledby="showcase-title"><div className="liquid-container">
    <div className="showcase-heading"><div><span className="liquid-label">04 / THE REAL THING</span><h2 id="showcase-title">A closer look at <em>your money.</em></h2></div><p>Explore the actual MyCoinwise workspace, shown with an isolated demo account and example data.</p></div>
    <div className="showcase-shell" role="region" aria-roledescription="carousel" aria-label="Product screenshots" tabIndex="0" onKeyDown={onKeyDown} onTouchStart={event => { touchStart.current = event.touches[0].clientX; }} onTouchEnd={event => { if (touchStart.current === null) return; const delta = event.changedTouches[0].clientX - touchStart.current; touchStart.current = null; if (Math.abs(delta) > 55) move(delta < 0 ? 1 : -1); }}>
      <div className="showcase-toolbar"><div className="showcase-controls" aria-label="Screenshot display"><div className="showcase-toggle" role="group" aria-label="Screenshot theme"><button type="button" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>Light</button><button type="button" aria-pressed={theme === 'amoled'} onClick={() => setTheme('amoled')}>AMOLED</button></div><div className="showcase-toggle" role="group" aria-label="Screenshot device"><button type="button" aria-label="Desktop screenshot" aria-pressed={device === 'desktop'} onClick={() => setDevice('desktop')}><Monitor size={15}/></button><button type="button" aria-label="Mobile screenshot" aria-pressed={device === 'mobile'} onClick={() => setDevice('mobile')}><Smartphone size={15}/></button></div></div><span className="showcase-count">{String(index + 1).padStart(2, '0')} / {String(screens.length).padStart(2, '0')}</span></div>
      <div className={`showcase-frame ${device}`}><img key={`${screen.id}-${theme}-${device}`} src={`/landing-showcase/${screen.id}-${theme}-${device}.webp`} alt={`${screen.label} screen in ${theme === 'light' ? 'Light' : 'AMOLED'} mode on ${device}, showing demo data`} width={device === 'desktop' ? 1440 : 390} height={device === 'desktop' ? 900 : 844} loading="lazy" decoding="async"/></div>
      <div className="showcase-bottom"><div className="showcase-description" aria-live="polite"><span>{screen.label}</span><h3>{screen.title}</h3><p>{screen.description}</p></div><div className="showcase-navigation"><button type="button" onClick={() => move(-1)} aria-label="Previous product screen"><ArrowLeft size={18}/></button><button type="button" onClick={() => move(1)} aria-label="Next product screen"><ArrowRight size={18}/></button></div></div>
      <div className="showcase-dots" aria-label="Choose a product screen">{screens.map((item, i) => <button key={item.id} type="button" aria-label={`Show ${item.label}`} aria-current={index === i ? 'true' : undefined} onClick={() => setIndex(i)}/>)}</div>
    </div>
  </div></section>;
}
