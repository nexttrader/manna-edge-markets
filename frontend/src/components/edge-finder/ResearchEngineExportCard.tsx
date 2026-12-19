import React, { useCallback, useEffect, useState } from 'react';
import { API_BASE } from '../../config';

interface SelfHealingAlert {
  id: string;
  severity: 'HIGH' | 'MEDIUM' | 'INFO';
  scope: string;
  metric: string;
  sampleSize: number;
  pValue: number | null;
  message: string;
  suggestedLever: string;
}

interface RollupSummary {
  id: string;
  periodType: 'daily' | 'weekly' | 'monthly';
  periodStart: string;
  periodEnd: string;
  generatedAt: string;
  totalSignals: number;
  resolvedSignals: number;
  expiredOrInvalidatedSignals: number;
  winRatePct: number;
  expectancyR: number;
  totalRealizedR: number;
  biasFlippedLossRatePct: number | null;
  biasFlippedWinRatePct: number | null;
  alerts: SelfHealingAlert[];
}

interface DataQualityReportSummary {
  reportDate: string;
  generatedAt: string;
  totalMonitored: number;
  expectedOpenCount: number;
  expectedClosedCount: number;
  totalRecorded: number;
  validCount: number;
  missingInstrumentsCount: number;
  missingFieldsCount: number;
  duplicateRecordsCount: number;
  stalePricesCount: number;
  missingForwardCount: number;
  failedCalculationsCount: number;
  validationReady: boolean;
  lastSuccessfulUpdate: string | null;
  discrepancies: string[];
}

interface ResearchOverview {
  counts: {
    signalVectors: number;
    dailyMatrixRows: number;
    v2MatrixRows?: number;
    legacyMatrixRows?: number;
    distinctMatrixDays: number;
    distinctV2Days?: number;
    rollups: number;
  };
  latestRollups: Record<'daily' | 'weekly' | 'monthly', RollupSummary | null>;
  latestDataQualityReport?: DataQualityReportSummary | null;
}

interface StatusNotice {
  text: string;
  tone: 'success' | 'error';
}

const isoDateOffset = (daysAgo: number): string => {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return d.toISOString().slice(0, 10);
};

const IconDatabase: React.FC = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <ellipse cx="12" cy="5" rx="9" ry="3" />
    <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
    <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
  </svg>
);

const IconRefresh: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <polyline points="23 4 23 10 17 10" />
    <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
  </svg>
);

const IconCapture: React.FC = () => (
  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <circle cx="12" cy="12" r="3" />
    <path d="M3 7V5a2 2 0 0 1 2-2h2" />
    <path d="M17 3h2a2 2 0 0 1 2 2v2" />
    <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
    <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
  </svg>
);

const IconDownload: React.FC = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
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

export const ResearchEngineExportCard: React.FC = () => {
  const [fromDate, setFromDate] = useState<string>(() => isoDateOffset(30));
  const [untilDate, setUntilDate] = useState<string>(() => isoDateOffset(0));
  const [format, setFormat] = useState<'csv' | 'ndjson'>('csv');
  const [includeLegacy, setIncludeLegacy] = useState<boolean>(false);
  const [allHistory, setAllHistory] = useState<boolean>(true);
  const [overview, setOverview] = useState<ResearchOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [snapshotting, setSnapshotting] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<StatusNotice | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/edge-finder/research/summary`, {
        headers: { 'x-user-role': 'super_admin' }
      });
      const data = await res.json();
      if (data.success) {
        setOverview({
          counts: data.counts,
          latestRollups: data.latestRollups,
          latestDataQualityReport: data.latestDataQualityReport ?? null
        });
      }
    } catch {
      // ignore network error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSnapshotNow = async () => {
    setSnapshotting(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/edge-finder/research/snapshot-now`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-user-role': 'super_admin' }
      });
      const data = await res.json();
      if (data.success) {
        const sr = data.snapshotResult || {};
        setStatusMsg({
          text: `Captured ${sr.assetsCaptured ?? 0} new immutable snapshots (${sr.assetsAlreadyImmutable ?? 0} already locked, ${sr.assetsClosedSkipped ?? 0} closed, ${sr.forwardBackfilled ?? 0} trading-day forward returns verified). DQ validation ready: ${data.dataQualityReport?.validationReady ? 'YES' : 'FLAGGED'}.`,
          tone: 'success'
        });
        await loadOverview();
      } else {
        setStatusMsg({
          text: `Snapshot failed: ${data.error || 'Unknown error'}`,
          tone: 'error'
        });
      }
    } catch (err: any) {
      setStatusMsg({
        text: `Snapshot error: ${err?.message || 'Network failure'}`,
        tone: 'error'
      });
    } finally {
      setSnapshotting(false);
    }
  };

  const signalsExportUrl = `${API_BASE}/api/edge-finder/research/export-signals?role=super_admin&from=${encodeURIComponent(fromDate)}&until=${encodeURIComponent(untilDate)}&format=${format}`;
  const matrixExportUrl = `${API_BASE}/api/edge-finder/research/export-matrix?role=super_admin&from=${encodeURIComponent(fromDate)}&until=${encodeURIComponent(untilDate)}&format=${format}&all_history=${allHistory ? '1' : '0'}&include_legacy=${includeLegacy ? '1' : '0'}`;
  const dq = overview?.latestDataQualityReport ?? null;

  const activeAlerts: SelfHealingAlert[] =
    overview?.latestRollups?.monthly?.alerts?.length
      ? overview.latestRollups.monthly.alerts
      : overview?.latestRollups?.weekly?.alerts || [];

  const monthlyExpectancy = overview?.latestRollups.monthly?.expectancyR;

  const getAlertTone = (severity: SelfHealingAlert['severity']) => {
    if (severity === 'HIGH') {
      return {
        bg: 'var(--op-red-bg)',
        border: 'var(--op-red-border)',
        title: '#fca5a5',
        badge: 'is-danger'
      };
    }
    if (severity === 'MEDIUM') {
      return {
        bg: 'var(--op-amber-bg)',
        border: 'var(--op-amber-border)',
        title: 'var(--op-amber-soft)',
        badge: 'is-warning'
      };
    }
    return {
      bg: 'var(--op-cyan-bg)',
      border: 'var(--op-cyan-border)',
      title: '#7dd3fc',
      badge: 'is-info'
    };
  };

  return (
    <section className="console-surface" style={{ marginTop: '24px' }}>
      <div className="console-surface-header">
        <div>
          <h3 className="console-surface-title" style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ color: 'var(--vault-purple)', display: 'inline-flex' }}>
              <IconDatabase />
            </span>
            <span>Research Engine — AI &amp; Self-Healing Data Exports</span>
          </h3>
          <p className="console-surface-desc">
            Lightweight streaming exports (max 90d) of creation, outcome &amp; expiration EdgeFinder state vectors plus the 56-asset daily matrix. Zero impact on live Manna scanning.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="console-btn console-btn-sm"
            onClick={loadOverview}
            disabled={loading}
          >
            <IconRefresh />
            <span>{loading ? 'Loading...' : 'Refresh Stats'}</span>
          </button>
          <button
            type="button"
            className="console-btn console-btn-success console-btn-sm"
            onClick={handleSnapshotNow}
            disabled={snapshotting}
          >
            <IconCapture />
            <span>{snapshotting ? 'Capturing...' : 'Capture Matrix & Rollups Now'}</span>
          </button>
        </div>
      </div>

      {statusMsg && (
        <div
          role="status"
          style={{
            marginBottom: '16px',
            padding: '10px 14px',
            borderRadius: '8px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            fontSize: '0.8rem',
            fontWeight: 600,
            lineHeight: 1.45,
            background: statusMsg.tone === 'success' ? 'var(--op-green-bg)' : 'var(--op-red-bg)',
            border: `1px solid ${statusMsg.tone === 'success' ? 'var(--op-green-border)' : 'var(--op-red-border)'}`,
            color: statusMsg.tone === 'success' ? 'var(--op-green-bright)' : '#fca5a5'
          }}
        >
          {statusMsg.tone === 'success' ? <IconCheckCircle /> : <IconAlertCircle />}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {/* 5-Stat Tabular KPI Strip */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(175px, 1fr))',
          gap: '10px',
          marginBottom: '16px'
        }}
      >
        <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--console-text-muted)' }}>
            Signal Vectors Logged
          </span>
          <span className="console-tabular" style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--vault-purple)' }}>
            {overview?.counts.signalVectors ?? 0}
          </span>
          <span style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
            Creation &amp; outcome snapshots
          </span>
        </div>

        <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--console-text-muted)' }}>
            V2 Matrix Rows (Immutable)
          </span>
          <span className="console-tabular" style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--op-green-bright)' }}>
            {overview?.counts.v2MatrixRows ?? 0}
          </span>
          <span className="console-tabular" style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
            {overview?.counts.distinctV2Days ?? 0}d · {overview?.counts.legacyMatrixRows ?? 0} legacy
          </span>
        </div>

        <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--console-text-muted)' }}>
            Data Quality Gate
          </span>
          <span
            className="console-tabular"
            style={{
              fontSize: '1.05rem',
              fontWeight: 800,
              color: dq ? (dq.validationReady ? 'var(--op-green-bright)' : 'var(--op-amber-soft)') : 'var(--console-text-muted)'
            }}
          >
            {dq ? (dq.validationReady ? `READY (${dq.reportDate})` : `FLAGGED (${dq.reportDate})`) : 'PENDING'}
          </span>
          <span className="console-tabular" style={{ fontSize: '0.71rem', color: 'var(--console-text-muted)' }}>
            {dq
              ? `${dq.totalRecorded}/${dq.expectedOpenCount} open · ${dq.stalePricesCount} stale · ${dq.missingForwardCount} missing fwd`
              : 'Awaiting next quality check'}
          </span>
        </div>

        <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--console-text-muted)' }}>
            30d Rollup Expectancy
          </span>
          <span
            className="console-tabular"
            style={{
              fontSize: '1.3rem',
              fontWeight: 800,
              color:
                monthlyExpectancy == null
                  ? 'var(--console-text-muted)'
                  : monthlyExpectancy >= 0
                    ? 'var(--admin-gold)'
                    : 'var(--op-red-soft)'
            }}
          >
            {monthlyExpectancy != null
              ? `${monthlyExpectancy >= 0 ? '+' : ''}${monthlyExpectancy}R`
              : '—'}
          </span>
          <span style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
            Monthly rolling average
          </span>
        </div>

        <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          <span style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--console-text-muted)' }}>
            Self-Healing Alerts
          </span>
          <span
            className="console-tabular"
            style={{
              fontSize: '1.3rem',
              fontWeight: 800,
              color: activeAlerts.length > 0 ? 'var(--op-red-soft)' : 'var(--op-green-bright)'
            }}
          >
            {activeAlerts.length}
          </span>
          <span style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
            {activeAlerts.length > 0 ? 'Shadow recommendations active' : 'All guardrails nominal'}
          </span>
        </div>
      </div>

      {/* Two Clearly Labeled Export Lanes */}
      <div
        className="console-grid-2"
        style={{ marginBottom: activeAlerts.length > 0 ? '18px' : '0' }}
      >
        {/* Lane 1: Signal Vectors Export */}
        <div
          className="console-surface-inset"
          style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '14px' }}
        >
          <div>
            <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
              1. Signal Vectors Export
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--console-text-muted)', marginTop: '2px' }}>
              Select the UTC window and serialization format for signal state vector streams.
            </div>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
              gap: '10px'
            }}
          >
            <label className="console-field">
              <span className="console-label">From (UTC)</span>
              <input
                type="date"
                className="console-input console-tabular"
                value={fromDate}
                onChange={(e) => setFromDate(e.target.value)}
              />
            </label>

            <label className="console-field">
              <span className="console-label">Until (UTC)</span>
              <input
                type="date"
                className="console-input console-tabular"
                value={untilDate}
                onChange={(e) => setUntilDate(e.target.value)}
              />
            </label>

            <label className="console-field">
              <span className="console-label">Format</span>
              <select
                className="console-select"
                value={format}
                onChange={(e) => setFormat(e.target.value as 'csv' | 'ndjson')}
              >
                <option value="csv">CSV (Compact)</option>
                <option value="ndjson">NDJSON (AI Ingestion)</option>
              </select>
            </label>
          </div>

          <div>
            <a
              href={signalsExportUrl}
              target="_blank"
              rel="noreferrer"
              className="console-btn console-btn-primary console-btn-sm"
            >
              <IconDownload />
              <span>Download Signal Vectors</span>
            </a>
          </div>
        </div>

        {/* Lane 2: 56-Asset Daily Matrix Export */}
        <div
          className="console-surface-inset"
          style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '14px' }}
        >
          <div>
            <div style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
              2. 56-Asset Daily Matrix Export
            </div>
            <div style={{ fontSize: '0.75rem', color: 'var(--console-text-muted)', marginTop: '2px' }}>
              Exports immutable daily snapshots using the selected format ({format.toUpperCase()}) and matrix history options below.
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--console-text-primary)' }}>
                  Full Matrix History
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
                  Stream all recorded trading days instead of only the selected UTC window.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={allHistory}
                aria-label="Toggle Full Matrix History"
                className="console-switch is-vault"
                onClick={() => setAllHistory((prev) => !prev)}
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px' }}>
              <div>
                <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--console-text-primary)' }}>
                  Include v1_legacy (Dec 4–7)
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
                  Append pre-V2 migration rows alongside immutable V2 matrix records.
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={includeLegacy}
                aria-label="Toggle Include v1_legacy rows"
                className="console-switch is-vault"
                onClick={() => setIncludeLegacy((prev) => !prev)}
              />
            </div>
          </div>

          <div>
            <a
              href={matrixExportUrl}
              target="_blank"
              rel="noreferrer"
              className="console-btn console-btn-vault console-btn-sm"
            >
              <IconDownload />
              <span>Download 56-Asset Matrix</span>
            </a>
          </div>
        </div>
      </div>

      {/* Deterministic Self-Healing Alerts */}
      {activeAlerts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--console-text-secondary)' }}>
            Deterministic Self-Healing Recommendations (Shadow Mode)
          </div>
          {activeAlerts.map((a) => {
            const tone = getAlertTone(a.severity);
            return (
              <div
                key={a.id}
                style={{
                  padding: '11px 14px',
                  borderRadius: '9px',
                  background: tone.bg,
                  border: `1px solid ${tone.border}`,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '4px'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span className={`console-badge ${tone.badge}`}>{a.severity}</span>
                  <span style={{ fontWeight: 700, fontSize: '0.82rem', color: tone.title }}>
                    {a.scope} — {a.metric}
                  </span>
                  <span className="console-tabular" style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)' }}>
                    (n={a.sampleSize})
                  </span>
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)', lineHeight: 1.45 }}>
                  {a.message}
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--console-text-primary)' }}>
                  <span style={{ color: 'var(--console-text-muted)', fontWeight: 600 }}>Lever: </span>
                  {a.suggestedLever}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
