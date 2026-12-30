import React from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, ChartNoAxesCombined, Target, Wallet } from 'lucide-react';
import { CoinwiseMark } from './CoinwiseBrand';
import './auth-workspace.scss';

const features = [
  { Icon: Wallet, title: 'Accounts & transactions', description: 'See where your money comes from and where it goes.' },
  { Icon: ChartNoAxesCombined, title: 'Budgets & cashflow', description: 'Track spending and plan for upcoming bills.' },
  { Icon: Target, title: 'Savings goals', description: 'Set a target and see how close you are.' },
];

export default function AuthWorkspace() {
  return (
    <aside className="auth-workspace" aria-labelledby="auth-workspace-title">
      <div className="auth-workspace-art" aria-hidden="true">
        <div className="auth-workspace-orbit auth-workspace-orbit--outer" />
        <div className="auth-workspace-orbit auth-workspace-orbit--inner" />
        <div className="auth-workspace-mark"><CoinwiseMark size={52} /></div>
      </div>

      <div className="auth-workspace-content">
        <h2 id="auth-workspace-title">See your money<br /> <em>in one place.</em></h2>
        <ul className="auth-workspace-features">
          {features.map(({ Icon, title, description }) => (
            <li key={title}>
              <span className="auth-workspace-icon"><Icon size={18} aria-hidden="true" /></span>
              <div><strong>{title}</strong><p>{description}</p></div>
            </li>
          ))}
        </ul>
        <Link to="/welcome" className="auth-workspace-link">
          Explore MyCoinwise <ArrowUpRight size={16} aria-hidden="true" />
        </Link>
      </div>
    </aside>
  );
}
