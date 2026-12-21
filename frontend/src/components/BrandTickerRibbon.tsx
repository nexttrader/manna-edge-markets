import React from 'react';

const RIBBON_MARKETS = [
  { s: 'NQ', m: 'FUTURES', cls: '' },
  { s: 'ES', m: 'FUTURES', cls: '' },
  { s: 'GC', m: 'FUTURES', cls: '' },
  { s: 'SI', m: 'FUTURES', cls: '' },
  { s: 'CL', m: 'FUTURES', cls: '' },
  { s: 'EUR/USD', m: 'FOREX', cls: 'is-fx' },
  { s: 'GBP/USD', m: 'FOREX', cls: 'is-fx' },
  { s: 'USD/JPY', m: 'FOREX', cls: 'is-fx' },
  { s: 'BTC/USD', m: 'CRYPTO', cls: 'is-crypto' },
  { s: 'ETH/USD', m: 'CRYPTO', cls: 'is-crypto' },
  { s: 'SOL/USD', m: 'CRYPTO', cls: 'is-crypto' },
];

export const BrandTickerRibbon: React.FC = () => (
  <div className="v2-ticker-ribbon" aria-label="24/7 monitored markets">
    <div className="v2-ticker-track">
      {RIBBON_MARKETS.map((item) => (
        <span key={item.s} className="v2-tick-item">
          <span className="v2-tick-sym">{item.s}</span>
          <span className={`v2-tick-tag ${item.cls}`}>{item.m}</span>
        </span>
      ))}
    </div>
  </div>
);
