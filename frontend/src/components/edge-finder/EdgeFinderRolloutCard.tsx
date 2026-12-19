import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useConfluenceAnalyticsAccess, useEdgeFinderAccess } from '../../hooks/useEdgeFinder';

interface StatusNotice {
  text: string;
  tone: 'success' | 'error';
}

const IconCompass: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <circle cx="12" cy="12" r="10" />
    <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
  </svg>
);

const IconArrowRight: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <line x1="5" y1="12" x2="19" y2="12" />
    <polyline points="12 5 19 12 12 19" />
  </svg>
);

const IconCheckCircle: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);

const IconAlertCircle: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="8" x2="12" y2="12" />
    <line x1="12" y1="16" x2="12.01" y2="16" />
  </svg>
);

export const EdgeFinderRolloutCard: React.FC = () => {
  const { isSuperAdmin, rollout, updatingRollout, updateRollout } = useEdgeFinderAccess();
  const {
    rollout: confluenceRollout,
    updatingRollout: updatingConfluenceRollout,
    updateRollout: updateConfluenceRollout
  } = useConfluenceAnalyticsAccess();
  const [statusMessage, setStatusMessage] = useState<StatusNotice | null>(null);

  if (!isSuperAdmin) return null;

  const handleToggle = async (target: 'visibleToAdmins' | 'visibleToTraders') => {
    try {
      const next = await updateRollout({ [target]: !rollout[target] });
      const who = target === 'visibleToAdmins' ? 'Admins' : 'All Clients';
      setStatusMessage({
        text: `EdgeFinder Pro ${who} access switched ${next[target] ? 'ON' : 'OFF'}.`,
        tone: 'success'
      });
      window.setTimeout(() => setStatusMessage(null), 3500);
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || 'Failed to update EdgeFinder rollout',
        tone: 'error'
      });
    }
  };

  const handleConfluenceToggle = async (target: 'visibleToAdmins' | 'visibleToTraders') => {
    try {
      const next = await updateConfluenceRollout({ [target]: !confluenceRollout[target] });
      const who = target === 'visibleToAdmins' ? 'Admins' : 'All Clients';
      setStatusMessage({
        text: `Signal Confluence Lab ${who} access switched ${next[target] ? 'ON' : 'OFF'}.`,
        tone: 'success'
      });
      window.setTimeout(() => setStatusMessage(null), 3500);
    } catch (err: any) {
      setStatusMessage({
        text: err?.message || 'Failed to update Confluence Tracker visibility',
        tone: 'error'
      });
    }
  };

  return (
    <section className="console-surface" style={{ marginBottom: '18px' }}>
      <div className="console-surface-header">
        <div>
          <h3 className="console-surface-title" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ color: 'var(--admin-gold)', display: 'inline-flex' }}>
              <IconCompass />
            </span>
            <span>Manna EdgeFinder Pro — Rollout &amp; Access Control</span>
          </h3>
          <p className="console-surface-desc">
            Staged institutional release: enable for Admins first to verify telemetry, then open to All Clients across Manna Edge Markets.
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <span className="console-badge is-gold">
            <span className="console-badge-dot" />
            Super Admin: Always On
          </span>
          <Link to="/edge-finder" className="console-btn console-btn-primary console-btn-sm">
            <span>Launch EdgeFinder</span>
            <IconArrowRight />
          </Link>
        </div>
      </div>

      {statusMessage && (
        <div
          role="status"
          style={{
            marginBottom: '14px',
            padding: '9px 12px',
            borderRadius: '8px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '0.8rem',
            fontWeight: 600,
            background: statusMessage.tone === 'success' ? 'var(--op-green-bg)' : 'var(--op-red-bg)',
            border: `1px solid ${statusMessage.tone === 'success' ? 'var(--op-green-border)' : 'var(--op-red-border)'}`,
            color: statusMessage.tone === 'success' ? 'var(--op-green-bright)' : '#fca5a5'
          }}
        >
          {statusMessage.tone === 'success' ? <IconCheckCircle /> : <IconAlertCircle />}
          <span>{statusMessage.text}</span>
        </div>
      )}

      <div className="console-table-wrap" tabIndex={0} role="region" aria-label="EdgeFinder rollout governance controls">
        <table className="console-table">
          <thead>
            <tr>
              <th>Feature Module</th>
              <th style={{ width: '160px' }}>Admins</th>
              <th style={{ width: '160px' }}>All Clients</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <div style={{ fontWeight: 700, color: 'var(--console-text-primary)', fontSize: '0.88rem' }}>
                  EdgeFinder Pro
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', marginTop: '2px' }}>
                  Institutional macro matrix, COT positioning, retail sentiment, and seasonality terminal.
                </div>
              </td>
              <td>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rollout.visibleToAdmins}
                    aria-label="Toggle EdgeFinder Pro visibility for Admins"
                    className="console-switch is-gold"
                    disabled={updatingRollout}
                    onClick={() => handleToggle('visibleToAdmins')}
                  />
                  <span
                    className="console-tabular"
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: rollout.visibleToAdmins ? 'var(--op-green-bright)' : 'var(--console-text-muted)'
                    }}
                  >
                    {rollout.visibleToAdmins ? 'ON' : 'OFF'}
                  </span>
                </div>
              </td>
              <td>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rollout.visibleToTraders}
                    aria-label="Toggle EdgeFinder Pro visibility for All Clients"
                    className="console-switch is-gold"
                    disabled={updatingRollout}
                    onClick={() => handleToggle('visibleToTraders')}
                  />
                  <span
                    className="console-tabular"
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: rollout.visibleToTraders ? 'var(--op-green-bright)' : 'var(--console-text-muted)'
                    }}
                  >
                    {rollout.visibleToTraders ? 'ON' : 'OFF'}
                  </span>
                </div>
              </td>
            </tr>

            <tr>
              <td>
                <div style={{ fontWeight: 700, color: 'var(--console-text-primary)', fontSize: '0.88rem' }}>
                  Signal Confluence Lab
                </div>
                <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', marginTop: '2px' }}>
                  Independent visibility gate for Agrees vs Counter Macro Bias tracker and November historical mathematical proof lab.
                </div>
              </td>
              <td>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={confluenceRollout.visibleToAdmins}
                    aria-label="Toggle Signal Confluence Lab visibility for Admins"
                    className="console-switch is-vault"
                    disabled={updatingConfluenceRollout}
                    onClick={() => handleConfluenceToggle('visibleToAdmins')}
                  />
                  <span
                    className="console-tabular"
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: confluenceRollout.visibleToAdmins ? 'var(--op-green-bright)' : 'var(--console-text-muted)'
                    }}
                  >
                    {confluenceRollout.visibleToAdmins ? 'ON' : 'OFF'}
                  </span>
                </div>
              </td>
              <td>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={confluenceRollout.visibleToTraders}
                    aria-label="Toggle Signal Confluence Lab visibility for All Clients"
                    className="console-switch is-vault"
                    disabled={updatingConfluenceRollout}
                    onClick={() => handleConfluenceToggle('visibleToTraders')}
                  />
                  <span
                    className="console-tabular"
                    style={{
                      fontSize: '0.74rem',
                      fontWeight: 700,
                      color: confluenceRollout.visibleToTraders ? 'var(--op-green-bright)' : 'var(--console-text-muted)'
                    }}
                  >
                    {confluenceRollout.visibleToTraders ? 'ON' : 'OFF'}
                  </span>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
};
