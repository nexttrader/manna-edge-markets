import React, { useEffect, useState, useCallback } from 'react';
import { API_BASE } from '../../config';
import './BrokerAutoExecutionPanel.css';

interface AssetFeedRule {
  intraday: boolean;
  scalp: boolean;
  microSymbol: string;
}

interface BrokerFeedConfig {
  enabled: boolean;
  dryRun: boolean;
  adapter: 'projectx' | 'webhook';
  presetMode: 'eval_sprint' | 'funded_growth' | 'custom';
  accountSize: number;
  riskUsd: number;
  riskPct: number;
  maxOverRiskMultiplier: number;
  maxContractsPerTrade: number;
  maxConcurrentOpen: number;
  dailyLossLockoutUsd: number;
  dailyProfitCapUsd: number;
  autoFlattenEnabled: boolean;
  autoFlattenTimeET: string;
  sendBreakEvenSignals: boolean;
  scaleOutAtTp1Pct: number;
  forceMicroMapping: boolean;
  styles: {
    intraday: boolean;
    scalp: boolean;
    swing: boolean;
  };
  assetMatrix: Record<string, AssetFeedRule>;
  projectX: {
    baseUrl: string;
    username: string;
    apiKey: string;
    accountId: string;
    accountName?: string;
  };
  webhook: {
    provider: 'pickmytrade' | 'traderspost' | 'custom';
    webhookUrl: string;
    token: string;
    accountId: string;
  };
  hasProjectXApiKey?: boolean;
  hasWebhookToken?: boolean;
}

interface TodayStats {
  tradingDayET: string;
  realizedPnlUsd: number;
  ordersPlacedToday: number;
  ordersSkippedToday: number;
  breakEvensSentToday: number;
  activeTrackedTrades: number;
  dailyLossLocked: boolean;
  dailyProfitCapped: boolean;
}

interface MicroSpec {
  miniSymbol: string;
  microSymbol: string;
  name: string;
  pointValue: number;
  tickSize: number;
  supported: boolean;
  notes?: string;
}

interface OrderLog {
  id: string;
  setup_id: string;
  instrument: string;
  micro_symbol: string;
  trading_style: string;
  bias: string;
  action: string;
  adapter: string;
  dry_run: number;
  contracts: number;
  entry_price: number | null;
  stop_price: number | null;
  tp1_price: number | null;
  estimated_risk_usd: number | null;
  realized_pnl_usd: number | null;
  status: string;
  message: string;
  created_at: string;
}

export const BrokerAutoExecutionPanel: React.FC = () => {
  const [config, setConfig] = useState<BrokerFeedConfig | null>(null);
  const [todayStats, setTodayStats] = useState<TodayStats | null>(null);
  const [microSpecs, setMicroSpecs] = useState<Record<string, MicroSpec>>({});
  const [logs, setLogs] = useState<OrderLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [simulating, setSimulating] = useState<string | null>(null);
  const [flattening, setFlattening] = useState(false);
  const [banner, setBanner] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [pxAccounts, setPxAccounts] = useState<Array<{ id: string; name: string; balance?: number }>>([]);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/status`);
      const json = await res.json();
      if (res.ok && json.success) {
        setConfig(json.config);
        setTodayStats(json.todayStats);
        setMicroSpecs(json.microSpecs || {});
        setLogs(json.logs || []);
      } else {
        setBanner({ type: 'err', text: json.error || 'Failed to load broker auto-execution status.' });
      }
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Network error loading broker feed.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleSave = async (overrideConfig?: BrokerFeedConfig) => {
    const target = overrideConfig || config;
    if (!target) return;
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target)
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setConfig(json.config);
        if (json.todayStats) setTodayStats(json.todayStats);
        setBanner({ type: 'ok', text: 'Broker Auto-Execution settings saved.' });
      } else {
        setBanner({ type: 'err', text: json.error || 'Failed to save settings.' });
      }
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Save failed.' });
    } finally {
      setSaving(false);
    }
  };

  const handleApplyPreset = async (mode: 'eval_sprint' | 'funded_growth') => {
    setSaving(true);
    setBanner(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/preset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, accountSize: config?.accountSize || 50000 })
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setConfig(json.config);
        if (json.todayStats) setTodayStats(json.todayStats);
        setBanner({
          type: 'ok',
          text:
            mode === 'eval_sprint'
              ? 'Applied Eval Sprint Preset ($300/trade, -$750 daily lockout, +$1,400 consistency cap, RTY/CL/NQ Intraday Micros).'
              : 'Applied Funded Growth Preset ($150/trade, -$450 daily lockout, steady compounding).'
        });
      } else {
        setBanner({ type: 'err', text: json.error || 'Failed to apply preset.' });
      }
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Preset failed.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    if (!config) return;
    setTesting(true);
    setBanner(null);
    try {
      // Save credentials first so the backend tests what is in the form
      await fetch(`${API_BASE}/api/super-admin/broker-feed/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/test-connection`, {
        method: 'POST'
      });
      const json = await res.json();
      if (json.accounts && Array.isArray(json.accounts)) {
        setPxAccounts(json.accounts);
      }
      setBanner({
        type: json.success ? 'ok' : 'err',
        text: json.message || (json.success ? 'Connection succeeded.' : 'Connection failed.')
      });
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Connection test error.' });
    } finally {
      setTesting(false);
    }
  };

  const handleSimulateSignal = async (instrument: string, tradingStyle: 'INTRADAY' | 'SCALP' = 'INTRADAY') => {
    setSimulating(instrument);
    setBanner(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/simulate-signal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instrument, tradingStyle, bias: 'long' })
      });
      const json = await res.json();
      if (res.ok && json.success) {
        if (json.logs) setLogs(json.logs);
        setBanner({
          type: json.record?.status === 'SKIPPED' ? 'info' : 'ok',
          text: json.record?.message || `Simulated ${instrument} signal.`
        });
        fetchStatus();
      } else {
        setBanner({ type: 'err', text: json.error || 'Simulation failed.' });
      }
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Simulation error.' });
    } finally {
      setSimulating(null);
    }
  };

  const handleFlattenAll = async () => {
    if (!window.confirm('Flatten ALL open broker positions and cancel ALL pending orders now?')) return;
    setFlattening(true);
    setBanner(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/flatten-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'superadmin_emergency_button' })
      });
      const json = await res.json();
      if (json.logs) setLogs(json.logs);
      setBanner({ type: json.success ? 'ok' : 'err', text: json.message || 'Flatten All executed.' });
      fetchStatus();
    } catch (err: any) {
      setBanner({ type: 'err', text: err?.message || 'Flatten All failed.' });
    } finally {
      setFlattening(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="broker-feed-shell">
        <div className="bf-card">Loading Super Admin Broker Auto-Execution Console...</div>
      </div>
    );
  }

  const toggleMasterSwitch = () => {
    const next = { ...config, enabled: !config.enabled };
    setConfig(next);
    void handleSave(next);
  };

  const toggleDryRun = () => {
    if (config.dryRun) {
      const ok = window.confirm(
        'Disable Dry-Run Mode and allow LIVE broker order execution when Master Feed is ON?'
      );
      if (!ok) return;
    }
    const next = { ...config, dryRun: !config.dryRun };
    setConfig(next);
    void handleSave(next);
  };

  const statusPill = !config.enabled ? (
    <span className="bf-pill paused">⏸ Feed Paused</span>
  ) : config.dryRun ? (
    <span className="bf-pill dry">🧪 Dry-Run Active</span>
  ) : (
    <span className="bf-pill live">⚡ Live Auto-Execution</span>
  );

  const orderedAssets = ['RTY', 'CL', 'NQ', 'ES', 'YM', 'GC', 'SI', 'ZN'];

  return (
    <div className="broker-feed-shell">
      {/* HERO HEADER */}
      <div className="broker-feed-hero">
        <div className="broker-feed-hero-title">
          <h2>
            ⚡ Broker Auto-Execution (Super Admin Only) {statusPill}
          </h2>
          <p>
            Cloud-native 24/7 futures prop execution — auto-maps Mini signals to Micros (M2K, MCL, MNQ),
            sends Limit Entry + SL + TP + Break-Even signals, and enforces daily prop drawdowns.
          </p>
        </div>

        <div className="broker-feed-hero-actions">
          <button
            className={`bf-btn ${config.enabled ? 'danger' : 'primary'}`}
            onClick={toggleMasterSwitch}
            disabled={saving}
          >
            {config.enabled ? '⏹ Pause Feed' : '▶ Enable Feed'}
          </button>

          <button
            className={`bf-btn ${config.dryRun ? 'amber' : ''}`}
            onClick={toggleDryRun}
            disabled={saving}
          >
            {config.dryRun ? '🧪 Dry-Run: ON' : '🔴 Dry-Run: OFF (LIVE)'}
          </button>

          <button
            className="bf-btn danger"
            onClick={handleFlattenAll}
            disabled={flattening}
          >
            🛑 {flattening ? 'Flattening...' : 'Emergency Flatten All'}
          </button>
        </div>
      </div>

      {banner && (
        <div className={`bf-banner ${banner.type}`}>
          <span>{banner.text}</span>
          <button className="bf-btn" onClick={() => setBanner(null)} style={{ padding: '3px 8px' }}>
            ✕
          </button>
        </div>
      )}

      {/* 1-CLICK PROP PRESETS */}
      <div className="bf-card" style={{ padding: '14px 20px' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <strong style={{ color: '#f8fafc', fontSize: '0.92rem' }}>1-Click Prop Account Presets</strong>
            <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>
              Switch cleanly from passing a $50K evaluation in ~7–10 days to conservative funded compounding.
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
            <button
              className={`bf-btn ${config.presetMode === 'eval_sprint' ? 'active-preset' : ''}`}
              onClick={() => handleApplyPreset('eval_sprint')}
              disabled={saving}
            >
              🚀 Eval Sprint ($300/R • -$750 DL • +$1,400 Cap)
            </button>
            <button
              className={`bf-btn ${config.presetMode === 'funded_growth' ? 'active-preset' : ''}`}
              onClick={() => handleApplyPreset('funded_growth')}
              disabled={saving}
            >
              🛡️ Funded Growth ($150/R • -$450 DL • No Cap)
            </button>
          </div>
        </div>
      </div>

      {/* LIVE TODAY TELEMETRY */}
      {todayStats && (
        <div className="bf-kpi-grid">
          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Today Realized P&amp;L ({todayStats.tradingDayET} ET)</span>
            <span className={`bf-kpi-value ${todayStats.realizedPnlUsd >= 0 ? 'pos' : 'neg'}`}>
              {todayStats.realizedPnlUsd >= 0 ? '+' : ''}${todayStats.realizedPnlUsd.toFixed(2)}
            </span>
            <span className="bf-kpi-sub">
              {todayStats.dailyLossLocked
                ? '🔒 Daily Loss Lockout ACTIVE'
                : todayStats.dailyProfitCapped
                ? '🏆 Daily Profit Cap Reached (Paused)'
                : `Lockout: -$${config.dailyLossLockoutUsd} | Cap: ${config.dailyProfitCapUsd > 0 ? `+$${config.dailyProfitCapUsd}` : 'Off'}`}
            </span>
          </div>

          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Active Tracked Positions</span>
            <span className="bf-kpi-value">
              {todayStats.activeTrackedTrades} / {config.maxConcurrentOpen}
            </span>
            <span className="bf-kpi-sub">Auto-Flatten: {config.autoFlattenEnabled ? `${config.autoFlattenTimeET} ET` : 'Disabled'}</span>
          </div>

          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Orders Sent / Skipped Today</span>
            <span className="bf-kpi-value">
              {todayStats.ordersPlacedToday} / {todayStats.ordersSkippedToday}
            </span>
            <span className="bf-kpi-sub">1-Micro Cap: {config.maxOverRiskMultiplier}× (${Math.round(config.riskUsd * config.maxOverRiskMultiplier)})</span>
          </div>

          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Break-Even Signals Today</span>
            <span className="bf-kpi-value">{todayStats.breakEvensSentToday}</span>
            <span className="bf-kpi-sub">BE Forwarding: {config.sendBreakEvenSignals ? 'Enabled' : 'Disabled'}</span>
          </div>
        </div>
      )}

      {/* TWO-COLUMN CONFIG: ADAPTER + RISK GUARDRAILS */}
      <div className="bf-two-col">
        {/* BROKER CONNECTION */}
        <div className="bf-card">
          <div className="bf-card-header">
            <h3>🔌 Broker Connection &amp; Adapter</h3>
            <button className="bf-btn" onClick={handleTestConnection} disabled={testing}>
              {testing ? 'Testing...' : '🔍 Test Connection'}
            </button>
          </div>

          <div className="bf-field">
            <label>Execution Adapter</label>
            <select
              value={config.adapter}
              onChange={(e) => setConfig({ ...config, adapter: e.target.value as 'projectx' | 'webhook' })}
            >
              <option value="projectx">Direct ProjectX Gateway API (MFFU / TopstepX — $0/mo, Native BE &amp; Cancel)</option>
              <option value="webhook">Webhook Bridge (PickMyTrade / TradersPost — Tradovate Multi-Account)</option>
            </select>
          </div>

          {config.adapter === 'projectx' ? (
            <>
              <div className="bf-form-grid">
                <div className="bf-field">
                  <label>ProjectX API Base URL</label>
                  <input
                    type="text"
                    value={config.projectX.baseUrl}
                    onChange={(e) =>
                      setConfig({ ...config, projectX: { ...config.projectX, baseUrl: e.target.value } })
                    }
                    placeholder="https://api.topstepx.com"
                  />
                </div>
                <div className="bf-field">
                  <label>ProjectX Username</label>
                  <input
                    type="text"
                    value={config.projectX.username}
                    onChange={(e) =>
                      setConfig({ ...config, projectX: { ...config.projectX, username: e.target.value } })
                    }
                    placeholder="your_projectx_username"
                  />
                </div>
              </div>

              <div className="bf-form-grid">
                <div className="bf-field">
                  <label>API Key {config.hasProjectXApiKey ? '(Saved — leave masked to keep)' : ''}</label>
                  <input
                    type="password"
                    value={config.projectX.apiKey}
                    onChange={(e) =>
                      setConfig({ ...config, projectX: { ...config.projectX, apiKey: e.target.value } })
                    }
                    placeholder="Paste ProjectX API Key"
                  />
                </div>
                <div className="bf-field">
                  <label>Prop Account ID</label>
                  {pxAccounts.length > 0 ? (
                    <select
                      value={config.projectX.accountId}
                      onChange={(e) =>
                        setConfig({ ...config, projectX: { ...config.projectX, accountId: e.target.value } })
                      }
                    >
                      <option value="">-- Select Active Account --</option>
                      {pxAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} (#{a.id}{a.balance != null ? ` • $${a.balance}` : ''})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      type="text"
                      value={config.projectX.accountId}
                      onChange={(e) =>
                        setConfig({ ...config, projectX: { ...config.projectX, accountId: e.target.value } })
                      }
                      placeholder="Click Test Connection to fetch"
                    />
                  )}
                </div>
              </div>
            </>
          ) : (
            <>
              <div className="bf-form-grid">
                <div className="bf-field">
                  <label>Webhook Bridge Provider</label>
                  <select
                    value={config.webhook.provider}
                    onChange={(e) =>
                      setConfig({
                        ...config,
                        webhook: { ...config.webhook, provider: e.target.value as any }
                      })
                    }
                  >
                    <option value="pickmytrade">PickMyTrade (Tradovate / Rithmic)</option>
                    <option value="traderspost">TradersPost</option>
                    <option value="custom">Custom JSON Webhook</option>
                  </select>
                </div>
                <div className="bf-field">
                  <label>Account ID</label>
                  <input
                    type="text"
                    value={config.webhook.accountId}
                    onChange={(e) =>
                      setConfig({ ...config, webhook: { ...config.webhook, accountId: e.target.value } })
                    }
                    placeholder="e.g. MFFU-50K-01"
                  />
                </div>
              </div>

              <div className="bf-field">
                <label>Webhook URL</label>
                <input
                  type="text"
                  value={config.webhook.webhookUrl}
                  onChange={(e) =>
                    setConfig({ ...config, webhook: { ...config.webhook, webhookUrl: e.target.value } })
                  }
                  placeholder="https://api.pickmytrade.io/v2/add-trade-data"
                />
              </div>

              <div className="bf-field">
                <label>Webhook Secret / Token {config.hasWebhookToken ? '(Saved)' : ''}</label>
                <input
                  type="password"
                  value={config.webhook.token}
                  onChange={(e) =>
                    setConfig({ ...config, webhook: { ...config.webhook, token: e.target.value } })
                  }
                  placeholder="Paste bridge token"
                />
              </div>
            </>
          )}
        </div>

        {/* PROP RISK GUARDRAILS */}
        <div className="bf-card">
          <div className="bf-card-header">
            <h3>🛡️ Prop Risk Guardrails &amp; Micro Sizing</h3>
            <button className="bf-btn primary" onClick={() => handleSave()} disabled={saving}>
              {saving ? 'Saving...' : '💾 Save Settings'}
            </button>
          </div>

          <div className="bf-form-grid">
            <div className="bf-field">
              <label>Account Size ($)</label>
              <select
                value={config.accountSize}
                onChange={(e) => {
                  const accountSize = Number(e.target.value);
                  setConfig({
                    ...config,
                    presetMode: 'custom',
                    accountSize,
                    riskPct: Number(((config.riskUsd / accountSize) * 100).toFixed(2))
                  });
                }}
              >
                <option value={25000}>$25,000</option>
                <option value={50000}>$50,000 (Recommended)</option>
                <option value={100000}>$100,000</option>
                <option value={150000}>$150,000</option>
              </select>
            </div>

            <div className="bf-field">
              <label>Risk per Trade ($ • {config.riskPct}%)</label>
              <input
                type="number"
                min={25}
                max={2000}
                step={25}
                value={config.riskUsd}
                onChange={(e) => {
                  const riskUsd = Number(e.target.value);
                  setConfig({
                    ...config,
                    presetMode: 'custom',
                    riskUsd,
                    riskPct: config.accountSize > 0 ? Number(((riskUsd / config.accountSize) * 100).toFixed(2)) : 0
                  });
                }}
              />
            </div>

            <div className="bf-field">
              <label>Daily Loss Lockout ($)</label>
              <input
                type="number"
                min={0}
                step={50}
                value={config.dailyLossLockoutUsd}
                onChange={(e) =>
                  setConfig({ ...config, presetMode: 'custom', dailyLossLockoutUsd: Number(e.target.value) })
                }
              />
            </div>

            <div className="bf-field">
              <label>Daily Profit Cap ($ • 0=Off)</label>
              <input
                type="number"
                min={0}
                step={100}
                value={config.dailyProfitCapUsd}
                onChange={(e) =>
                  setConfig({ ...config, presetMode: 'custom', dailyProfitCapUsd: Number(e.target.value) })
                }
              />
            </div>

            <div className="bf-field">
              <label>Max Micros / Trade</label>
              <input
                type="number"
                min={1}
                max={100}
                value={config.maxContractsPerTrade}
                onChange={(e) =>
                  setConfig({ ...config, maxContractsPerTrade: Number(e.target.value) })
                }
              />
            </div>

            <div className="bf-field">
              <label>Max Concurrent Open</label>
              <input
                type="number"
                min={1}
                max={10}
                value={config.maxConcurrentOpen}
                onChange={(e) =>
                  setConfig({ ...config, maxConcurrentOpen: Number(e.target.value) })
                }
              />
            </div>

            <div className="bf-field">
              <label>1-Micro Over-Risk Cap (×)</label>
              <input
                type="number"
                min={1}
                max={2}
                step={0.05}
                value={config.maxOverRiskMultiplier}
                onChange={(e) =>
                  setConfig({ ...config, maxOverRiskMultiplier: Number(e.target.value) })
                }
              />
            </div>

            <div className="bf-field">
              <label>EOD Auto-Flatten (NY ET)</label>
              <input
                type="time"
                value={config.autoFlattenTimeET}
                onChange={(e) =>
                  setConfig({ ...config, autoFlattenTimeET: e.target.value })
                }
              />
            </div>
          </div>

          <div className="bf-toggle-row">
            <label className="bf-checkbox-label">
              <input
                type="checkbox"
                checked={config.forceMicroMapping}
                onChange={(e) => setConfig({ ...config, forceMicroMapping: e.target.checked })}
              />
              Force Mini → Micro Auto-Mapping
            </label>
            <label className="bf-checkbox-label">
              <input
                type="checkbox"
                checked={config.sendBreakEvenSignals}
                onChange={(e) => setConfig({ ...config, sendBreakEvenSignals: e.target.checked })}
              />
              Send Break-Even (SL→Entry) Signals
            </label>
            <label className="bf-checkbox-label">
              <input
                type="checkbox"
                checked={config.autoFlattenEnabled}
                onChange={(e) => setConfig({ ...config, autoFlattenEnabled: e.target.checked })}
              />
              Auto-Flatten Before Close
            </label>
          </div>
        </div>
      </div>

      {/* ASSET & STYLE ROUTING MATRIX */}
      <div className="bf-card">
        <div className="bf-card-header">
          <h3>🎯 Futures Style &amp; Micro Asset Whitelist</h3>
          <div className="bf-toggle-row">
            <label className="bf-checkbox-label">
              <input
                type="checkbox"
                checked={config.styles.intraday}
                onChange={(e) =>
                  setConfig({ ...config, styles: { ...config.styles, intraday: e.target.checked } })
                }
              />
              <strong>Intraday Feed</strong>
            </label>
            <label className="bf-checkbox-label">
              <input
                type="checkbox"
                checked={config.styles.scalp}
                onChange={(e) =>
                  setConfig({ ...config, styles: { ...config.styles, scalp: e.target.checked } })
                }
              />
              <strong>Scalp Feed</strong>
            </label>
            <button className="bf-btn primary" onClick={() => handleSave()} disabled={saving}>
              💾 Save Matrix
            </button>
          </div>
        </div>

        <div className="bf-table-wrap">
          <table className="bf-table">
            <thead>
              <tr>
                <th>Manna Feed</th>
                <th>Micro Contract</th>
                <th>Point Value</th>
                <th>Intraday</th>
                <th>Scalp</th>
                <th>Sizing &amp; Prop Notes</th>
              </tr>
            </thead>
            <tbody>
              {orderedAssets.map((sym) => {
                const rule = config.assetMatrix[sym] || { intraday: false, scalp: false, microSymbol: sym };
                const spec = microSpecs[sym];
                const unsupported = spec && !spec.supported;
                return (
                  <tr key={sym} style={{ opacity: unsupported ? 0.55 : 1 }}>
                    <td><strong>{sym}</strong></td>
                    <td>
                      <span className="bf-status-badge SUCCESS">
                        {spec ? `${sym} → ${spec.microSymbol}` : rule.microSymbol}
                      </span>
                    </td>
                    <td>{spec ? `$${spec.pointValue}/pt (tick ${spec.tickSize})` : '—'}</td>
                    <td>
                      <input
                        type="checkbox"
                        disabled={Boolean(unsupported && config.forceMicroMapping)}
                        checked={rule.intraday}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            presetMode: 'custom',
                            assetMatrix: {
                              ...config.assetMatrix,
                              [sym]: { ...rule, intraday: e.target.checked }
                            }
                          })
                        }
                      />
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        disabled={Boolean(unsupported && config.forceMicroMapping)}
                        checked={rule.scalp}
                        onChange={(e) =>
                          setConfig({
                            ...config,
                            presetMode: 'custom',
                            assetMatrix: {
                              ...config.assetMatrix,
                              [sym]: { ...rule, scalp: e.target.checked }
                            }
                          })
                        }
                      />
                    </td>
                    <td style={{ color: '#94a3b8', fontSize: '0.78rem' }}>{spec?.notes || ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* DRY-RUN SIMULATOR & LIVE ORDER LOG */}
      <div className="bf-card">
        <div className="bf-card-header">
          <h3>📜 Execution Audit Log &amp; Dry-Run Simulator</h3>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            <button className="bf-btn" onClick={() => handleSimulateSignal('RTY')} disabled={!!simulating}>
              🧪 Test RTY → M2K
            </button>
            <button className="bf-btn" onClick={() => handleSimulateSignal('CL')} disabled={!!simulating}>
              🧪 Test CL → MCL
            </button>
            <button className="bf-btn" onClick={() => handleSimulateSignal('NQ')} disabled={!!simulating}>
              🧪 Test NQ → MNQ
            </button>
            <button className="bf-btn amber" onClick={() => handleSimulateSignal('SI')} disabled={!!simulating}>
              🧪 Test SI Cap Guard
            </button>
            <button className="bf-btn" onClick={fetchStatus}>
              🔄 Refresh
            </button>
          </div>
        </div>

        <div className="bf-table-wrap">
          <table className="bf-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Action</th>
                <th>Contract</th>
                <th>Style</th>
                <th>Qty</th>
                <th>Entry / SL / TP1</th>
                <th>Est. Risk</th>
                <th>Status</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={9} style={{ textAlign: 'center', color: '#94a3b8', padding: '24px' }}>
                    No broker feed events logged yet. Click any <strong>🧪 Test</strong> button above to verify micro-contract sizing in Dry-Run mode.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id}>
                    <td style={{ whiteSpace: 'nowrap', color: '#94a3b8' }}>
                      {new Date(log.created_at).toLocaleString()}
                    </td>
                    <td><strong>{log.action}</strong></td>
                    <td>
                      {log.instrument} → <strong>{log.micro_symbol}</strong> ({log.bias.toUpperCase()})
                    </td>
                    <td>{log.trading_style}</td>
                    <td><strong>{log.contracts}</strong></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {log.entry_price != null ? `${log.entry_price}` : '—'} /{' '}
                      {log.stop_price != null ? `${log.stop_price}` : '—'} /{' '}
                      {log.tp1_price != null ? `${log.tp1_price}` : '—'}
                    </td>
                    <td>{log.estimated_risk_usd != null ? `$${Number(log.estimated_risk_usd).toFixed(2)}` : '—'}</td>
                    <td>
                      <span className={`bf-status-badge ${log.status}`}>{log.status}</span>
                    </td>
                    <td style={{ maxWidth: '340px', color: '#cbd5e1' }}>{log.message}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
