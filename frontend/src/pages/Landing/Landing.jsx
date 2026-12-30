import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, CalendarDays, Check, CircleDollarSign, Compass, CreditCard, Layers3, PieChart, Sparkles, Target, Wallet } from 'lucide-react';
import LandingNavbar from './LandingNavbar';
import HeroSection from './HeroSection';
import FeaturesBento from './FeaturesBento';
import ComparisonSection from './ComparisonSection';
import InteractiveSimulator from './InteractiveSimulator';
import FaqSection from './FaqSection';
import LandingFooter from './LandingFooter';
import VaultModal from './VaultModal';
import './landing.scss';

const sequence = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight', 'b', 'a'];
const features = [
  { icon: Wallet, number: '01', title: 'Every account, in view.', text: 'Bring your accounts and transactions together for a clearer picture of where your money goes.', tag: 'ACCOUNTS & TRANSACTIONS' },
  { icon: PieChart, number: '02', title: 'Budgets that keep up.', text: 'Set category budgets, track spending, and make room for the things that matter to you.', tag: 'BUDGETS' },
  { icon: Target, number: '03', title: 'Make progress visible.', text: 'Give your goals a place to live and see how each contribution moves you forward.', tag: 'SAVINGS GOALS' },
  { icon: CalendarDays, number: '04', title: 'Know what’s coming.', text: 'Keep subscriptions, recurring expenses, and your cashflow on your radar.', tag: 'CASHFLOW & SUBSCRIPTIONS' },
  { icon: BarChart3, number: '05', title: 'See the bigger picture.', text: 'Explore trends, track your net worth, and turn your financial history into useful perspective.', tag: 'ANALYTICS & WEALTH' },
  { icon: Layers3, number: '06', title: 'More of your money, organized.', text: 'Explore tax estimates, reports, and exports alongside your everyday finances.', tag: 'TAX & REPORTS' },
];
const previewTabs = ['Overview', 'Budgets', 'Goals', 'Cashflow'];

function DashboardPreview() {
  const [tab, setTab] = useState('Overview');
  return <div className="new-preview" aria-label="Illustrative product preview">
    <div className="preview-top"><div className="preview-dots"><i /><i /><i /></div><span>YOUR MONEY, IN FOCUS</span><span className="preview-demo">EXAMPLE DATA</span></div>
    <div className="preview-body">
      <div className="preview-side"><div className="preview-side-mark"><Compass size={18} /></div><div className="preview-side-line active" /><div className="preview-side-line" /><div className="preview-side-line" /><div className="preview-side-line" /></div>
      <div className="preview-main">
        <div className="preview-heading"><div><span className="preview-kicker">YOUR FINANCIAL OVERVIEW</span><h3>A little more clarity, every day.</h3></div><span className="preview-date">THIS MONTH <span>⌄</span></span></div>
        <div className="preview-tabs" role="tablist" aria-label="Product preview">{previewTabs.map(item => <button key={item} type="button" role="tab" aria-selected={tab === item} onClick={() => setTab(item)}>{item}</button>)}</div>
        <div className="preview-content" role="tabpanel">
          <div className="preview-chart-card"><div className="preview-card-top"><span>{tab === 'Overview' ? 'TOTAL BALANCE' : tab === 'Budgets' ? 'MONTHLY BUDGET' : tab === 'Goals' ? 'GOAL PROGRESS' : 'MONTHLY CASHFLOW'}</span><span className="preview-more">•••</span></div><div className="preview-amount">{tab === 'Overview' ? '₹ 8,42,560' : tab === 'Budgets' ? '₹ 42,800' : tab === 'Goals' ? '₹ 2,65,000' : '₹ 56,200'} <span><ArrowUpRight size={13} /> {tab === 'Goals' ? '68%' : '12.4%'}</span></div><p> A clearer view of your financial life</p><div className="chart-wrap"><div className="chart-labels"><span>8L</span><span>6L</span><span>4L</span><span>2L</span></div><svg viewBox="0 0 500 150" preserveAspectRatio="none" aria-hidden="true"><defs><linearGradient id="preview-fill" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#38bdf8" stopOpacity=".28"/><stop offset="1" stopColor="#38bdf8" stopOpacity="0"/></linearGradient></defs><path d="M0 133 C45 128 55 110 96 116 S153 87 194 94 S247 72 282 79 S334 48 369 57 S430 22 500 16 L500 150 L0 150Z" fill="url(#preview-fill)"/><path d="M0 133 C45 128 55 110 96 116 S153 87 194 94 S247 72 282 79 S334 48 369 57 S430 22 500 16" fill="none" stroke="#38bdf8" strokeWidth="3" vectorEffect="non-scaling-stroke"/></svg></div><div className="chart-months"><span>JAN</span><span>FEB</span><span>MAR</span><span>APR</span><span>MAY</span><span>JUN</span></div></div>
          <div className="preview-bottom"><div><span>INCOME</span><strong><ArrowDownRight size={15} /> ₹ 1,20,000</strong><small>Money coming in</small></div><div><span>SPENDING</span><strong><ArrowUpRight size={15} /> ₹ 63,800</strong><small>Money going out</small></div><div><span>SAVINGS</span><strong><Sparkles size={15} /> ₹ 56,200</strong><small>For what’s next</small></div></div>
        </div>
      </div>
    </div>
    <div className="preview-float"><span className="float-icon"><Check size={17}/></span><div><strong>Progress, made visible</strong><small>Your finances at a glance</small></div></div>
  </div>;
}

export default function Landing() {
  const [vaultOpen, setVaultOpen] = useState(false);
  useEffect(() => {
    let index = 0;
    const handler = e => { if (['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return; const key = e.key.length === 1 ? e.key.toLowerCase() : e.key; index = key === sequence[index] ? index + 1 : 0; if (index === sequence.length) { setVaultOpen(true); index = 0; } };
    window.addEventListener('keydown', handler);
    document.documentElement.classList.add('landing-viewport-scrollable'); document.body.classList.add('landing-viewport-scrollable');
    const title = document.title; document.title = 'MyCoinwise — Make sense of your money';
    return () => { window.removeEventListener('keydown', handler); document.documentElement.classList.remove('landing-viewport-scrollable'); document.body.classList.remove('landing-viewport-scrollable'); document.title = title; };
  }, []);
  return <div className="landing-page redesigned-landing" data-testid="landing-page-root">
    <a href="#main-content" className="skip-link">Skip to main content</a>
    <LandingNavbar /><VaultModal isOpen={vaultOpen} onClose={() => setVaultOpen(false)} />
    <main id="main-content">
      <section className="new-hero"><div className="new-container hero-grid"><div className="new-hero-copy"><div className="new-eyebrow"><span className="eyebrow-dot" /> A LITTLE MORE FINANCIAL CLARITY</div><h1>Make sense of <em>your money.</em><br/>Make room for <em>your life.</em></h1><p>All your accounts, budgets, and goals in one place. Get the big picture, take the next step, and feel good about where you’re headed.</p><div className="new-actions"><Link to="/register" className="new-button primary">Get started <ArrowRight size={18}/></Link><a href="#features" className="new-button secondary">See how it works <ArrowDownRight size={18}/></a></div><div className="hero-note"><span className="note-icon"><Sparkles size={15}/></span><span>Built for real life, and everything you’re planning for.</span></div></div><DashboardPreview /></div><div className="hero-bottom-line new-container"><span>YOUR MONEY HAS A STORY. LET’S MAKE IT A GOOD ONE.</span><a href="#features">EXPLORE MYCOINWISE <ArrowDownRight size={14}/></a></div></section>
      <section className="new-intro"><div className="new-container intro-grid"><div><span className="new-label">01 / A CLEARER PICTURE</span><h2>Less money noise.<br/><em>More life.</em></h2></div><div><p>Money is connected to everything you want to do. MyCoinwise brings the details together, so you can spend less time figuring things out and more time moving forward.</p><a href="#features" className="text-link">Meet your money toolkit <ArrowRight size={17}/></a></div></div></section>
      <section id="features" className="new-features"><div className="new-container"><div className="new-section-heading"><div><span className="new-label">02 / YOUR MONEY TOOLKIT</span><h2>Everything in its<br/><em>right place.</em></h2></div><p>From the everyday to the someday, get the tools to see where you are and plan where you’re going.</p></div><div className="new-feature-grid">{features.map(({icon: Icon, number, title, text, tag}) => <article className="new-feature-card" key={number}><div className="feature-top"><span className="feature-icon"><Icon size={21}/></span><span>{number} / 06</span></div><div><span className="feature-tag">{tag}</span><h3>{title}</h3><p>{text}</p></div><ArrowUpRight className="feature-arrow" size={19}/></article>)}</div></div></section>
      <section id="comparison" className="new-story"><div className="new-container story-grid"><div className="story-visual"><div className="orbit orbit-one"/><div className="orbit orbit-two"/><div className="orbit orbit-three"/><div className="orbit-center"><CircleDollarSign size={42}/><span>YOUR MONEY</span></div><span className="orbit-chip chip-one"><Wallet size={16}/> Accounts</span><span className="orbit-chip chip-two"><Target size={16}/> Goals</span><span className="orbit-chip chip-three"><CreditCard size={16}/> Spending</span></div><div className="story-copy"><span className="new-label">03 / THE BIGGER PICTURE</span><h2>Good decisions start with <em>seeing it all.</em></h2><p>When your financial life is scattered, it’s hard to know what comes next. Bring your day-to-day and long-term plans together in one thoughtful workspace.</p><ul><li><Check size={16}/> Understand your spending patterns</li><li><Check size={16}/> Plan for upcoming expenses</li><li><Check size={16}/> Track the goals you care about</li></ul><Link to="/register" className="text-link">Start building your picture <ArrowRight size={17}/></Link></div></div></section>
      <details className="legacy-demos"><summary>Explore interactive product demos <ArrowDownRight size={17}/></summary><p className="demo-note">Illustrative examples only; figures shown are not your account data.</p><HeroSection /><FeaturesBento /><ComparisonSection /></details>
      <InteractiveSimulator /><FaqSection />
      <section className="new-final"><div className="new-container"><div className="final-card"><span className="new-label">YOUR NEXT CHAPTER STARTS HERE</span><h2>A little clarity goes <em>a long way.</em></h2><p>Take the first step towards a more confident relationship with your money.</p><Link to="/register" className="new-button primary">Get started <ArrowRight size={18}/></Link><span className="final-decoration" aria-hidden="true">✳</span></div></div></section>
    </main><LandingFooter />
  </div>;
}
