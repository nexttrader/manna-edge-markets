import React, { useState } from 'react';
import './ResearchBanner.css';

const IconFlask = () => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path
      d="M6 2h4M6.75 2v3.6L3.2 12.1A1.4 1.4 0 0 0 4.43 14h7.14a1.4 1.4 0 0 0 1.23-1.9L9.25 5.6V2"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path d="M4.75 10.25h6.5" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
  </svg>
);

const IconClose = () => (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const ResearchBanner: React.FC = () => {
  // Dismiss per session (sessionStorage so it reappears on next login/tab)
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('manna_research_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });

  if (dismissed) return null;

  const handleDismiss = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      sessionStorage.setItem('manna_research_banner_dismissed', '1');
    } catch {}
    setDismissed(true);
  };

  return (
    <details className="research-banner font-mono">
      <summary className="research-banner-summary">
        <span className="research-banner-lead">
          <span className="research-banner-icon" aria-hidden="true">
            <IconFlask />
          </span>
          <span className="research-banner-title">Research Project — Need Your Help</span>
          <span className="research-banner-hint">Tap to read how signal tagging works</span>
        </span>
        <button
          type="button"
          className="research-banner-close"
          onClick={handleDismiss}
          title="Dismiss notice"
          aria-label="Dismiss Research Project notice"
        >
          <IconClose />
        </button>
      </summary>
      <div className="research-banner-body">
        <p className="research-banner-text">
          We&apos;re working on improving signal accuracy and results. If you plan to paper trade or demo a signal,
          tap the <strong>Tag</strong> button at the bottom of its card. Your picks help us measure real-world
          client accuracy against our decision matrix.
        </p>
      </div>
    </details>
  );
};
