import React, { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { DashboardHeader } from '../components/DashboardHeader';
import {
  buildMannaTradingViewPineScript,
  copyTextWithFallback,
} from '../utils/tradeTicketFormatter';
import './TradingViewSetupPage.css';

const SAMPLE_PAYLOAD = 'EUR/USD|LONG|1.08420|1.08500|1.08150|1.09100|1.09450|2.0|3.0|INTRADAY|#MN-1042';

export const TradingViewSetupPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const queryCode = searchParams.get('code')?.trim() || '';
  const hasLiveCode = Boolean(queryCode);
  const sampleCode = queryCode || SAMPLE_PAYLOAD;
  const pineScriptSource = buildMannaTradingViewPineScript(sampleCode);

  const [copiedKey, setCopiedKey] = useState<'script' | 'sample' | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const lastMsgRef = useRef('');
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async (key: 'script' | 'sample', text: string, label: string) => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    const ok = await copyTextWithFallback(text);
    if (ok) {
      setCopiedKey(key);
    }
    let msg = ok ? `Copied ${label}` : 'Copy failed — please select and copy manually';
    if (msg === lastMsgRef.current) msg += '\u00A0';
    lastMsgRef.current = msg;
    setStatusMessage(msg);
    timerRef.current = window.setTimeout(() => {
      setCopiedKey(null);
      setStatusMessage('');
    }, 2400);
  };

  return (
    <div className="tvg-page">
      <DashboardHeader />
      <main className="tvg-container">
        {/* Top Hero */}
        <header className="tvg-hero">
          <div className="tvg-hero-copy">
            <span className="tvg-badge font-mono">TRADINGVIEW AUTO-PLOT · PINE SCRIPT v5</span>
            <h1 className="tvg-title">Auto-Plot Manna Entry, Stop Loss, TP1 &amp; TP2 on TradingView</h1>
            <p className="tvg-subtitle">
              Install this lightweight indicator once in your private TradingView account (takes 60 seconds).
              After that, paste any 1-line <strong>TV Plot</strong> code from a Manna Signal Card or EdgeFinder Pro
              floating card and your exact Entry Zone, Stop Loss, TP1, and TP2 appear on your chart instantly.
            </p>
          </div>
          <div className="tvg-hero-actions">
            <Link to="/dashboard" className="tvg-btn">
              ← Back to Signal Cards
            </Link>
            <Link to="/edge-finder" className="tvg-btn tvg-btn-gold">
              Open EdgeFinder Pro →
            </Link>
          </div>
        </header>

        {/* Live Region for Copy Confirmations */}
        <div className={`tvg-status-banner ${statusMessage ? 'is-visible' : ''}`} role="status" aria-live="polite">
          {statusMessage}
        </div>

        {/* 4-Step Visual Setup Walkthrough */}
        <section className="tvg-steps-grid" aria-label="4-Step TradingView Installation Guide">
          <article className="tvg-step-card">
            <div className="tvg-step-num font-mono">STEP 01</div>
            <h2>Open Pine Editor in TradingView</h2>
            <p>
              Open any chart on{' '}
              <a href="https://www.tradingview.com/chart/" target="_blank" rel="noopener noreferrer">
                TradingView.com ↗
              </a>
              , then click the <strong>Pine Editor</strong> tab at the bottom of your screen.
            </p>
          </article>

          <article className="tvg-step-card">
            <div className="tvg-step-num font-mono">STEP 02</div>
            <h2>Paste &amp; Save the Manna Script Once</h2>
            <p>
              Select all placeholder code in the Pine Editor, delete it, paste the <strong>Manna Pine Script v5</strong>{' '}
              code below, click <strong>Save</strong> (name it <code>Manna Edge Levels</code>), and click{' '}
              <strong>Add to chart</strong>.
            </p>
          </article>

          <article className="tvg-step-card">
            <div className="tvg-step-num font-mono">STEP 03</div>
            <h2>Copy Any Signal&apos;s TV Plot Code</h2>
            <p>
              In Manna, click the <strong>TV Plot</strong> button on any Signal Card or EdgeFinder Pro Floating Card.
              That copies a single line containing the exact Entry Zone, Stop Loss, TP1, and TP2.
            </p>
          </article>

          <article className="tvg-step-card">
            <div className="tvg-step-num font-mono">STEP 04</div>
            <h2>Paste Into the Indicator Input</h2>
            <p>
              Open the matching symbol chart on TradingView, click the gear icon (⚙) next to <strong>Manna Levels</strong>,
              paste into <strong>Manna Signal Code</strong>, and click <strong>OK</strong>. Lines auto-scale into view and
              a top-right <strong>Manna Status Badge</strong> confirms your levels (or warns if you&apos;re on the wrong chart).
            </p>
          </article>
        </section>

        {/* Example 1-Line Payload Preview */}
        <section className="tvg-card">
          <div className="tvg-card-header">
            <div>
              <h2 className="tvg-card-title">
                {hasLiveCode ? 'Your Active Signal — TV Plot Code' : 'What a Manna TV Plot Code Looks Like'}
              </h2>
              <p className="tvg-card-sub">
                One clean line — paste this into the indicator&apos;s <strong>Manna Signal Code</strong> input box on TradingView:
              </p>
            </div>
            <button
              type="button"
              className="tvg-btn tvg-btn-gold"
              onClick={() =>
                void handleCopy('sample', sampleCode, hasLiveCode ? 'TV Plot code' : 'example TV Plot code')
              }
            >
              {copiedKey === 'sample'
                ? '✓ Copied Code'
                : hasLiveCode
                  ? 'Copy TV Plot Code'
                  : 'Copy Example Code'}
            </button>
          </div>
          <pre className="tvg-inline-code font-mono">
            <code>{sampleCode}</code>
          </pre>
          <div className="tvg-legend-row font-mono">
            <span className="tvg-legend-pill is-gold">■ Gold Box &amp; Dashed Line = Entry Zone &amp; Mid</span>
            <span className="tvg-legend-pill is-red">■ Red Line &amp; Box = Stop Loss (-1R)</span>
            <span className="tvg-legend-pill is-green">■ Green Line &amp; Box = Target 1 (TP1)</span>
            <span className="tvg-legend-pill is-blue">■ Blue Dotted Line = Target 2 (TP2)</span>
          </div>
        </section>

        {/* Full Copyable Pine Script v5 Code Block */}
        <section className="tvg-card">
          <div className="tvg-card-header">
            <div>
              <h2 className="tvg-card-title">Manna Auto-Plot Levels — Pine Script v5 Code</h2>
              <p className="tvg-card-sub">
                One-time install · Works on free &amp; paid TradingView plans · Supports Forex, Futures, Metals &amp; Crypto
              </p>
            </div>
            <button
              type="button"
              className="tvg-btn tvg-btn-gold"
              onClick={() =>
                void handleCopy('script', pineScriptSource, 'Manna Pine Script v5 code')
              }
            >
              {copiedKey === 'script' ? '✓ Pine Script Copied!' : 'Copy Full Pine Script v5'}
            </button>
          </div>
          <pre className="tvg-code-block font-mono" tabIndex={0} aria-label="Manna TradingView Pine Script v5 source code">
            <code>{pineScriptSource}</code>
          </pre>
        </section>
      </main>
    </div>
  );
};

export default TradingViewSetupPage;
