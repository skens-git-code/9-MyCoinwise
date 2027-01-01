import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Wallet, Sparkles, Target, ArrowDownLeft, Plus, MoveRight } from 'lucide-react';
import LandingNavbar from './LandingNavbar';
const HeroSection = lazy(() => import('./HeroSection'));
const FeaturesBento = lazy(() => import('./FeaturesBento'));
const ComparisonSection = lazy(() => import('./ComparisonSection'));
import InteractiveSimulator from './InteractiveSimulator';
import FaqSection from './FaqSection';
import LandingFooter from './LandingFooter';
import VaultModal from './VaultModal';
import ProductShowcase from './ProductShowcase';
import './landing.scss';
import './liquid.scss';
import useLandingMotion from './useLandingMotion';

const sequence = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
const views = {
  Overview: { label: 'TOTAL BALANCE', amount: '₹ 8,42,560', change: '+12.4%', line: 'M0 105 C60 102 70 76 120 85 S190 70 230 73 S285 42 330 49 S400 20 460 26 S510 9 560 12' },
  Budgets: { label: 'MONTHLY BUDGET', amount: '₹ 42,800', change: '71% used', line: 'M0 110 C55 104 70 92 120 95 S180 72 230 79 S290 57 330 62 S410 38 460 43 S515 22 560 28' },
  Goals: { label: 'GOAL PROGRESS', amount: '₹ 2,65,000', change: '68% saved', line: 'M0 115 C60 115 70 98 120 100 S185 88 230 86 S285 65 330 64 S400 44 460 41 S515 21 560 17' },
  Cashflow: { label: 'MONTHLY CASHFLOW', amount: '₹ 56,200', change: '+8.2%', line: 'M0 100 C55 65 75 105 120 84 S175 42 230 68 S280 35 330 50 S405 15 460 37 S510 15 560 20' },
};

function DashboardPreview() {
  const [tab, setTab] = useState('Overview');
  const view = views[tab];
  return <div className="liquid-dashboard" aria-label="Illustrative product preview">
    <div className="dash-top"><span className="dash-logo"><span>✳</span> mycoinwise</span><span className="dash-top-right">YOUR FINANCIAL SPACE <span className="dash-avatar">M</span></span></div>
    <div className="dash-body"><div className="dash-title"><div><small>YOUR MONEY, IN FOCUS</small><h3>Good morning, you <span>✳</span></h3></div><span className="dash-period">This month ⌄</span></div>
      <div className="dash-tabs" role="tablist" aria-label="Product preview">{Object.keys(views).map(item => <button key={item} type="button" role="tab" aria-selected={tab === item} onClick={() => setTab(item)}>{item}</button>)}</div>
      <div className="dash-content" role="tabpanel"><div className="dash-chart"><div className="dash-chart-head"><span>{view.label}</span><span>•••</span></div><div className="dash-amount">{view.amount}</div><div className="dash-change"><ArrowUpRight size={13}/>{view.change} <span>this month</span></div><svg viewBox="0 0 560 130" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="liquid-chart-fill" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#b5ef83" stopOpacity=".32"/><stop offset="1" stopColor="#b5ef83" stopOpacity="0"/></linearGradient></defs><path d={`${view.line} L560 130 L0 130Z`} fill="url(#liquid-chart-fill)"/><path key={tab} className="chart-draw" pathLength="1" d={view.line} fill="none" stroke="#b8ef91" strokeWidth="3" vectorEffect="non-scaling-stroke"/></svg><div className="dash-months"><span>JAN</span><span>FEB</span><span>MAR</span><span>APR</span><span>MAY</span><span>JUN</span></div></div>
      <div className="dash-side"><div className="dash-mini"><span>YOUR SAVINGS</span><strong>₹ 2,64,800</strong><div className="mini-progress"><i /></div><small>68% of your goal</small></div><div className="dash-mini dash-activity"><span>RECENT ACTIVITY</span><div><b>↗</b><p>Everyday spending<small>Today</small></p><strong>− ₹ 2,450</strong></div><div><b>↙</b><p>Income<small>Yesterday</small></p><strong>+ ₹ 85,000</strong></div></div></div></div>
    </div><div className="dash-floating"><span><Sparkles size={17}/></span><div><strong>Looking good!</strong><small>Your money is moving forward.</small></div></div>
  </div>;
}

function MoneyBento() {
  const [selected, setSelected] = useState('Spending');
  return <section id="features" className="liquid-section liquid-features"><div className="liquid-container"><div className="liquid-heading"><div><span className="liquid-label">02 / THE BIG PICTURE</span><h2>Everything in its <br/><em>right place.</em></h2></div><p>Your money does a lot. Now it has a place that keeps up with all of it.</p></div>
    <div className="liquid-bento"><article className="bento-tile bento-transactions"><div className="tile-top"><span>01 / TRANSACTIONS</span><ArrowUpRight size={20}/></div><h3>The little things<br/>add up.</h3><p>See where your money goes, without losing sight of where you’re going.</p><div className="transaction-list"><div><span className="transaction-icon lavender">↗</span><span>Everyday spending<small>Today · Lifestyle</small></span><strong>− ₹2,450</strong></div><div><span className="transaction-icon green">↙</span><span>Monthly income<small>Yesterday · Income</small></span><strong>+ ₹85,000</strong></div><div><span className="transaction-icon peach">✳</span><span>For future you<small>Jun 18 · Savings</small></span><strong>− ₹12,000</strong></div></div></article>
      <article className="bento-tile bento-analytics"><div className="tile-top"><span>02 / ANALYTICS</span><ArrowUpRight size={20}/></div><h3>Perspective is<br/>power.</h3><p>Turn the numbers into a story you can actually use.</p><div className="analytics-visual"><div><span>YOUR MONEY TREND</span><strong>₹8,42,560</strong><small>↗ 12.4% this month</small></div><svg viewBox="0 0 300 100" preserveAspectRatio="none" aria-hidden="true"><path className="analytics-draw" pathLength="1" d="M0 88 C30 80 40 90 70 65 S110 80 140 49 S175 60 205 34 S250 38 300 8" fill="none" stroke="currentColor" strokeWidth="3"/></svg></div></article>
      <article className="bento-tile bento-budget"><div className="tile-top"><span>03 / BUDGETS</span><ArrowUpRight size={20}/></div><h3>Make space for<br/>what matters.</h3><p>A little intention goes a long way.</p><div className="budget-switch" aria-label="Example budget category">{['Spending', 'Lifestyle'].map(item => <button key={item} type="button" aria-pressed={selected === item} onClick={() => setSelected(item)}>{item}</button>)}</div><div className="budget-value"><span>{selected} budget</span><strong>{selected === 'Spending' ? '₹28,400' : '₹12,600'} <small>/ ₹40,000</small></strong><div><i style={{width: selected === 'Spending' ? '71%' : '32%'}} /></div></div></article>
      <article className="bento-tile bento-goals"><div className="tile-top"><span>04 / SAVINGS & WEALTH</span><Target size={20}/></div><div className="goal-ring"><span>✳</span></div><h3>For the life<br/>you’re dreaming of.</h3><p>Give your goals a home and watch your progress grow.</p><div className="goal-bottom"><span>YOUR NEXT CHAPTER</span><strong>68% <ArrowUpRight size={17}/></strong></div></article>
      <article className="bento-tile bento-flow"><div><div className="tile-top"><span>05 / CASH FLOW</span></div><h3>See how it all flows.</h3><p>Income, spending, and savings. Connected at last.</p></div><div className="flow-diagram" aria-label="Illustrative flow from income to spending and savings"><span><ArrowDownLeft size={17}/> Income</span><i/><span className="flow-center">✳</span><i/><div><span>Spending <ArrowUpRight size={15}/></span><span>Savings <ArrowUpRight size={15}/></span></div></div></article></div><p className="example-caption">✳ &nbsp; All figures shown are illustrative examples.</p></div></section>;
}

export default function Landing() {
  const [vaultOpen, setVaultOpen] = useState(false);
  const [demosOpen, setDemosOpen] = useState(false);
  const motionRef = useLandingMotion();
  useEffect(() => {
    let index = 0;
    const handler = e => { if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return; const key = e.key.length === 1 ? e.key.toLowerCase() : e.key; index = key === sequence[index] ? index + 1 : 0; if (index === sequence.length) { setVaultOpen(true); index = 0; } };
    window.addEventListener('keydown', handler);
    document.documentElement.classList.add('landing-viewport-scrollable'); document.body.classList.add('landing-viewport-scrollable');
    const title = document.title; document.title = 'MyCoinwise — Make sense of your money';
    return () => { window.removeEventListener('keydown', handler); document.documentElement.classList.remove('landing-viewport-scrollable'); document.body.classList.remove('landing-viewport-scrollable'); document.title = title; };
  }, []);
  return <div ref={motionRef} className="landing-page redesigned-landing liquid-landing" data-testid="landing-page-root"><a href="#main-content" className="skip-link">Skip to main content</a><LandingNavbar/><VaultModal isOpen={vaultOpen} onClose={() => setVaultOpen(false)}/><main id="main-content">
    <section className="liquid-hero"><div className="hero-orb hero-orb-one"/><div className="hero-orb hero-orb-two"/><div className="liquid-container hero-inner"><div className="hero-copy"><div className="liquid-eyebrow"><span/> A BETTER RELATIONSHIP WITH MONEY</div><h1>Make sense of <br/><em>your money.</em></h1><p>Life moves. Your money should move with it. Find clarity in the everyday and confidence in what comes next.</p><div className="liquid-actions"><Link to="/register" className="liquid-button">Get started <ArrowRight size={18}/></Link><a href="#features" className="liquid-link">Explore the experience <ArrowDownRight size={18}/></a></div><div className="hero-footnote"><span className="footnote-stars">✳</span><span>More clarity today.<br/><strong>More possibility tomorrow.</strong></span></div></div><div className="hero-visual"><div className="hero-halo"/><svg className="liquid-shape" viewBox="0 0 400 400" aria-hidden="true"><path d="M200 28 C290 28 361 100 361 190 C361 280 295 367 205 367 C115 367 39 298 39 208 C39 118 110 28 200 28 Z" /></svg><div className="floating-label label-one"><span>↗</span> YOUR MONEY, MOVING</div><DashboardPreview/><div className="floating-label label-two"><span>✳</span> MADE FOR REAL LIFE</div></div></div><div className="liquid-container hero-bottom"><span>PERSONAL FINANCE, IN FLOW</span><span>SCROLL TO DISCOVER <ArrowDownRight size={14}/></span><span>01 — 05</span></div></section>
    <section className="liquid-manifesto"><div className="liquid-container manifesto-inner"><span className="liquid-label">01 / MONEY, REIMAGINED</span><p>Not just numbers on a screen.<br/><em>A clearer view of your life.</em></p><span className="manifesto-mark">✳</span></div></section>
    <MoneyBento/>
    <section id="comparison" className="liquid-story"><div className="liquid-container story-inner"><div className="story-copy-liquid"><span className="liquid-label">03 / A LITTLE MORE CLARITY</span><h2>Good decisions start with <em>seeing it all.</em></h2><p>From your morning coffee to your biggest goals, every piece of your financial life is connected. Finally, there’s a place to see the whole picture.</p><Link to="/register" className="liquid-text-link">Find your flow <ArrowRight size={18}/></Link></div><div className="story-art"><div className="story-orbit orbit-a"/><div className="story-orbit orbit-b"/><div className="story-center"><span>✳</span><small>YOUR MONEY</small></div><div className="story-chip story-chip-a"><Wallet size={16}/> Everyday</div><div className="story-chip story-chip-b"><Target size={16}/> Your goals</div><div className="story-chip story-chip-c"><Plus size={16}/> What’s next</div></div></div></section>
    <ProductShowcase/>
    <details className="legacy-demos"><summary onClick={() => setDemosOpen(open => !open)}>Explore interactive product demos <ArrowDownRight size={17}/></summary>{demosOpen && <Suspense fallback={<p className="demo-note" role="status">Loading demos…</p>}><p className="demo-note">Illustrative examples only; figures shown are not your account data.</p><HeroSection/><FeaturesBento/><ComparisonSection/></Suspense>}</details>
    <InteractiveSimulator/><FaqSection/>
    <section className="liquid-final"><div className="liquid-container"><div className="liquid-final-card"><span className="liquid-label">A LITTLE CLARITY GOES A LONG WAY</span><h2>Make room for<br/><em>what’s next.</em></h2><p>Your money has a story. Let’s make it a good one.</p><Link to="/register" className="liquid-button dark">Get started <MoveRight size={18}/></Link><span className="final-flower" aria-hidden="true">✳</span></div></div></section>
  </main><LandingFooter/></div>;
}
