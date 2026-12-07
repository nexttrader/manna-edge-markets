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

const isoDateOffset = (daysAgo: number): string => {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  return d.toISOString().slice(0, 10);
};

export const ResearchEngineExportCard: React.FC = () => {
  const [fromDate, setFromDate] = useState<string>(() => isoDateOffset(30));
  const [untilDate, setUntilDate] = useState<string>(() => isoDateOffset(0));
  const [format, setFormat] = useState<'csv' | 'ndjson'>('csv');
  const [includeLegacy, setIncludeLegacy] = useState<boolean>(false);
  const [allHistory, setAllHistory] = useState<boolean>(true);
  const [overview, setOverview] = useState<ResearchOverview | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [snapshotting, setSnapshotting] = useState<boolean>(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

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
        setStatusMsg(
          `Captured ${sr.assetsCaptured ?? 0} new immutable snapshots (${sr.assetsAlreadyImmutable ?? 0} already locked, ${sr.assetsClosedSkipped ?? 0} closed, ${sr.forwardBackfilled ?? 0} trading-day forward returns verified). DQ validation ready: ${data.dataQualityReport?.validationReady ? 'YES' : 'FLAGGED'}.`
        );
        await loadOverview();
      } else {
        setStatusMsg(`Snapshot failed: ${data.error || 'Unknown error'}`);
      }
    } catch (err: any) {
      setStatusMsg(`Snapshot error: ${err?.message || 'Network failure'}`);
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

  return (
    <div
      className="super-card font-mono"
      style={{
        marginTop: '24px',
        borderColor: '#00e5ff',
        background: 'rgba(0, 229, 255, 0.04)'
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
        <div>
          <h3 style={{ margin: 0, color: '#00e5ff', fontSize: '1rem' }}>
            🧪 RESEARCH ENGINE · AI &amp; SELF-HEALING DATA EXPORTS
          </h3>
          <p style={{ margin: '4px 0 0 0', fontSize: '0.78rem', color: '#aaa' }}>
            Lightweight streaming exports (max 90d) of creation, outcome &amp; expiration EdgeFinder state vectors + 56-asset daily matrix. Zero impact on live Manna scanning.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="font-mono"
            onClick={loadOverview}
            disabled={loading}
            style={{
              background: 'rgba(0, 229, 255, 0.12)',
              border: '1px solid #00e5ff',
              color: '#00e5ff',
              padding: '6px 12px',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '0.76rem',
              fontWeight: 700
            }}
          >
            {loading ? '⏳ Loading...' : '🔄 Refresh Stats'}
          </button>
          <button
            type="button"
            className="font-mono"
            onClick={handleSnapshotNow}
            disabled={snapshotting}
            style={{
              background: 'rgba(0, 230, 118, 0.14)',
              border: '1px solid #00e676',
              color: '#00e676',
              padding: '6px 12px',
              borderRadius: '6px',
              cursor: 'pointer',
              fontSize: '0.76rem',
              fontWeight: 700
            }}
          >
            {snapshotting ? '⏳ Capturing...' : '📸 Capture Matrix & Rollups Now'}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div style={{ marginBottom: '12px', padding: '8px 12px', borderRadius: '6px', background: 'rgba(0, 230, 118, 0.1)', border: '1px solid rgba(0, 230, 118, 0.4)', fontSize: '0.78rem', color: '#b9f6ca' }}>
          {statusMsg}
        </div>
      )}

      {/* Counts Bar */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', marginBottom: '16px' }}>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: '0.7rem', color: '#888' }}>SIGNAL VECTORS LOGGED</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#00e5ff' }}>{overview?.counts.signalVectors ?? 0}</div>
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: '0.7rem', color: '#888' }}>V2 MATRIX ROWS (IMMUTABLE)</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#69f0ae' }}>
            {overview?.counts.v2MatrixRows ?? 0}{' '}
            <span style={{ fontSize: '0.72rem', color: '#888' }}>
              ({overview?.counts.distinctV2Days ?? 0}d · {overview?.counts.legacyMatrixRows ?? 0} legacy)
            </span>
          </div>
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: '0.7rem', color: '#888' }}>DATA QUALITY GATE</div>
          <div style={{ fontSize: '0.95rem', fontWeight: 800, color: dq ? (dq.validationReady ? '#69f0ae' : '#ffab00') : '#888' }}>
            {dq ? (dq.validationReady ? `READY (${dq.reportDate})` : `FLAGGED (${dq.reportDate})`) : 'PENDING'}
          </div>
          {dq && (
            <div style={{ fontSize: '0.68rem', color: '#aaa', marginTop: '2px' }}>
              {dq.totalRecorded}/{dq.expectedOpenCount} open · {dq.stalePricesCount} stale · {dq.missingForwardCount} missing fwd
            </div>
          )}
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: '0.7rem', color: '#888' }}>30D ROLLUP EXPECTANCY</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 800, color: '#ffab00' }}>
            {overview?.latestRollups.monthly
              ? `${overview.latestRollups.monthly.expectancyR >= 0 ? '+' : ''}${overview.latestRollups.monthly.expectancyR}R`
              : '—'}
          </div>
        </div>
        <div style={{ padding: '10px', borderRadius: '6px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.08)' }}>
          <div style={{ fontSize: '0.7rem', color: '#888' }}>SELF-HEALING ALERTS</div>
          <div style={{ fontSize: '1.15rem', fontWeight: 800, color: activeAlerts.length > 0 ? '#ff8a80' : '#69f0ae' }}>
            {activeAlerts.length}
          </div>
        </div>
      </div>

      {/* Date Range & Streaming Download Controls */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end', marginBottom: activeAlerts.length > 0 ? '16px' : '0' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.72rem', color: '#aaa' }}>
          FROM (UTC)
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            style={{ background: '#11161d', color: '#eee', border: '1px solid #2b3544', borderRadius: '5px', padding: '6px 8px', fontSize: '0.78rem' }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.72rem', color: '#aaa' }}>
          UNTIL (UTC)
          <input
            type="date"
            value={untilDate}
            onChange={(e) => setUntilDate(e.target.value)}
            style={{ background: '#11161d', color: '#eee', border: '1px solid #2b3544', borderRadius: '5px', padding: '6px 8px', fontSize: '0.78rem' }}
          />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.72rem', color: '#aaa' }}>
          FORMAT
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value as 'csv' | 'ndjson')}
            style={{ background: '#11161d', color: '#eee', border: '1px solid #2b3544', borderRadius: '5px', padding: '6px 8px', fontSize: '0.78rem' }}
          >
            <option value="csv">CSV (Compact)</option>
            <option value="ndjson">NDJSON (AI Ingestion)</option>
          </select>
        </label>

        <a
          href={signalsExportUrl}
          target="_blank"
          rel="noreferrer"
          style={{
            background: 'rgba(255, 171, 0, 0.16)',
            border: '1px solid #ffab00',
            color: '#ffab00',
            padding: '7px 14px',
            borderRadius: '6px',
            textDecoration: 'none',
            fontWeight: 800,
            fontSize: '0.78rem'
          }}
        >
          📥 Download Signal Vectors
        </a>
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.72rem', color: '#ccc', paddingBottom: '6px' }}>
          <input type="checkbox" checked={allHistory} onChange={(e) => setAllHistory(e.target.checked)} />
          Full Matrix History
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.72rem', color: '#aaa', paddingBottom: '6px' }}>
          <input type="checkbox" checked={includeLegacy} onChange={(e) => setIncludeLegacy(e.target.checked)} />
          Include v1_legacy (Dec 4–7)
        </label>

        <a
          href={matrixExportUrl}
          target="_blank"
          rel="noreferrer"
          style={{
            background: 'rgba(0, 229, 255, 0.14)',
            border: '1px solid #00e5ff',
            color: '#00e5ff',
            padding: '7px 14px',
            borderRadius: '6px',
            textDecoration: 'none',
            fontWeight: 800,
            fontSize: '0.78rem'
          }}
        >
          📥 Download 56-Asset Matrix
        </a>
      </div>

      {/* Deterministic Self-Healing Alerts */}
      {activeAlerts.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '0.74rem', color: '#ffab00', fontWeight: 700 }}>
            DETERMINISTIC SELF-HEALING RECOMMENDATIONS (SHADOW MODE)
          </div>
          {activeAlerts.map((a) => (
            <div
              key={a.id}
              style={{
                padding: '8px 12px',
                borderRadius: '6px',
                background: a.severity === 'HIGH' ? 'rgba(255, 82, 82, 0.1)' : 'rgba(255, 171, 0, 0.08)',
                border: `1px solid ${a.severity === 'HIGH' ? 'rgba(255, 82, 82, 0.45)' : 'rgba(255, 171, 0, 0.35)'}`,
                fontSize: '0.76rem'
              }}
            >
              <div style={{ fontWeight: 700, color: a.severity === 'HIGH' ? '#ff8a80' : '#ffd54f' }}>
                [{a.severity}] {a.scope} — {a.metric} (n={a.sampleSize})
              </div>
              <div style={{ color: '#ccc', marginTop: '2px' }}>{a.message}</div>
              <div style={{ color: '#80d8ff', marginTop: '2px' }}>Lever: {a.suggestedLever}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
