import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { API_BASE } from '../../config';
import { ConsoleIcon } from './ui/ConsoleIcons';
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

interface ToggleSwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

const BrokerSwitch: React.FC<ToggleSwitchProps> = ({ checked, onChange, label, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className="bf-switch"
    onClick={() => onChange(!checked)}
  />
);

export const BrokerAutoExecutionPanel: React.FC = () => {
  const [config, setConfig] = useState<BrokerFeedConfig | null>(null);
  const [savedConfig, setSavedConfig] = useState<BrokerFeedConfig | null>(null);
  const [todayStats, setTodayStats] = useState<TodayStats | null>(null);
  const [microSpecs, setMicroSpecs] = useState<Record<string, MicroSpec>>({});
  const [logs, setLogs] = useState<OrderLog[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [simulating, setSimulating] = useState<string | null>(null);
  const [flattening, setFlattening] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const [pxAccounts, setPxAccounts] = useState<Array<{ id: string; name: string; balance?: number }>>([]);

  const showToast = useCallback((type: 'ok' | 'err' | 'info', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 5000);
  }, []);

  const isDirty = useMemo(() => {
    if (!config || !savedConfig) return false;
    return JSON.stringify(config) !== JSON.stringify(savedConfig);
  }, [config, savedConfig]);

  const fetchStatus = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/status`);
      const json = await res.json();
      if (res.ok && json.success) {
        setConfig(json.config);
        setSavedConfig(json.config);
        setTodayStats(json.todayStats);
        setMicroSpecs(json.microSpecs || {});
        setLogs(json.logs || []);
      } else {
        showToast('err', json.error || 'Failed to load broker auto-execution status.');
      }
    } catch (err: any) {
      showToast('err', err?.message || 'Network error loading broker feed.');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    fetchStatus();
  }, [fetchStatus]);

  const handleSave = async (overrideConfig?: BrokerFeedConfig) => {
    const target = overrideConfig || config;
    if (!target) return;
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(target)
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setConfig(json.config);
        setSavedConfig(json.config);
        if (json.todayStats) setTodayStats(json.todayStats);
        showToast('ok', 'Broker Auto-Execution settings saved.');
      } else {
        showToast('err', json.error || 'Failed to save settings.');
      }
    } catch (err: any) {
      showToast('err', err?.message || 'Save failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleDiscard = () => {
    if (savedConfig) {
      setConfig(savedConfig);
      showToast('info', 'Unsaved configuration changes discarded.');
    }
  };

  const handleApplyPreset = async (mode: 'eval_sprint' | 'funded_growth') => {
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/preset`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, accountSize: config?.accountSize || 50000 })
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setConfig(json.config);
        setSavedConfig(json.config);
        if (json.todayStats) setTodayStats(json.todayStats);
        showToast(
          'ok',
          mode === 'eval_sprint'
            ? 'Applied Eval Sprint Preset ($300/trade, -$750 daily lockout, +$1,400 consistency cap, RTY/CL/NQ Intraday Micros).'
            : 'Applied Funded Growth Preset ($150/trade, -$450 daily lockout, steady compounding).'
        );
      } else {
        showToast('err', json.error || 'Failed to apply preset.');
      }
    } catch (err: any) {
      showToast('err', err?.message || 'Preset failed.');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    if (!config) return;
    setTesting(true);
    try {
      // Save credentials first so the backend tests what is in the form
      const saveRes = await fetch(`${API_BASE}/api/super-admin/broker-feed/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(config)
      });
      if (saveRes.ok) {
        const saveJson = await saveRes.json().catch(() => null);
        if (saveJson?.config) {
          setConfig(saveJson.config);
          setSavedConfig(saveJson.config);
        }
      }
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/test-connection`, {
        method: 'POST'
      });
      const json = await res.json();
      if (json.accounts && Array.isArray(json.accounts)) {
        setPxAccounts(json.accounts);
      }
      showToast(
        json.success ? 'ok' : 'err',
        json.message || (json.success ? 'Connection succeeded.' : 'Connection failed.')
      );
    } catch (err: any) {
      showToast('err', err?.message || 'Connection test error.');
    } finally {
      setTesting(false);
    }
  };

  const handleSimulateSignal = async (instrument: string, tradingStyle: 'INTRADAY' | 'SCALP' = 'INTRADAY') => {
    setSimulating(instrument);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/simulate-signal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ instrument, tradingStyle, bias: 'long' })
      });
      const json = await res.json();
      if (res.ok && json.success) {
        if (json.logs) setLogs(json.logs);
        showToast(
          json.record?.status === 'SKIPPED' ? 'info' : 'ok',
          json.record?.message || `Simulated ${instrument} signal.`
        );
        fetchStatus();
      } else {
        showToast('err', json.error || 'Simulation failed.');
      }
    } catch (err: any) {
      showToast('err', err?.message || 'Simulation error.');
    } finally {
      setSimulating(null);
    }
  };

  const handleFlattenAll = async () => {
    if (!window.confirm('Flatten ALL open broker positions and cancel ALL pending orders now?')) return;
    setFlattening(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/broker-feed/flatten-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'superadmin_emergency_button' })
      });
      const json = await res.json();
      if (json.logs) setLogs(json.logs);
      showToast(json.success ? 'ok' : 'err', json.message || 'Flatten All executed.');
      fetchStatus();
    } catch (err: any) {
      showToast('err', err?.message || 'Flatten All failed.');
    } finally {
      setFlattening(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="broker-feed-shell">
        <div className="bf-card">Loading Super Admin Broker Auto-Execution Console…</div>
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
    <span className="bf-pill paused">
      <span className="bf-pill-dot" />
      Feed Paused
    </span>
  ) : config.dryRun ? (
    <span className="bf-pill dry">
      <span className="bf-pill-dot" />
      Dry-Run Active
    </span>
  ) : (
    <span className="bf-pill live">
      <span className="bf-pill-dot" />
      Live Auto-Execution
    </span>
  );

  const heroTone = !config.enabled ? '' : config.dryRun ? 'is-dry' : 'is-live';
  const orderedAssets = ['RTY', 'CL', 'NQ', 'ES', 'YM', 'GC', 'SI', 'ZN'];

  return (
    <div className="broker-feed-shell">
      {/* FLOATING NON-BLOCKING TOAST */}
      {toast && (
        <div className={`bf-toast ${toast.type}`} role="status">
          <span>{toast.text}</span>
          <button
            type="button"
            className="bf-btn ghost sm"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            <ConsoleIcon name="x" size={14} />
          </button>
        </div>
      )}

      {/* HERO HEADER */}
      <div className={`broker-feed-hero ${heroTone}`}>
        <div className="broker-feed-hero-title">
          <h2>
            <ConsoleIcon name="broker" size={18} />
            <span>Broker Auto-Execution</span>
            {statusPill}
          </h2>
          <p>
            Cloud-native 24/7 futures prop execution — auto-maps Mini signals to Micros (M2K, MCL, MNQ),
            sends Limit Entry, SL, TP, and Break-Even instructions, and enforces daily prop drawdowns.
          </p>
        </div>

        <div className="broker-feed-hero-actions">
          <button
            type="button"
            className={`bf-btn ${config.enabled ? '' : 'live-enable'}`}
            onClick={toggleMasterSwitch}
            disabled={saving}
          >
            {config.enabled ? 'Pause Feed' : 'Enable Feed'}
          </button>

          <button
            type="button"
            className={`bf-btn ${config.dryRun ? 'amber' : 'live-enable'}`}
            onClick={toggleDryRun}
            disabled={saving}
          >
            {config.dryRun ? 'Dry-Run: ON' : 'Dry-Run: OFF (Live)'}
          </button>

          <button
            type="button"
            className="bf-btn danger"
            onClick={handleFlattenAll}
            disabled={flattening}
          >
            {flattening ? 'Flattening…' : 'Emergency Flatten All'}
          </button>
        </div>
      </div>

      {/* UNIFIED DIRTY-STATE SAVE BAR */}
      {isDirty && (
        <div className="bf-dirty-bar" role="region" aria-label="Unsaved changes">
          <div className="bf-dirty-label">
            <span className="bf-dirty-dot" />
            <span>Unsaved changes across broker settings or asset routing matrix</span>
          </div>
          <div className="bf-dirty-actions">
            <button
              type="button"
              className="bf-btn ghost"
              onClick={handleDiscard}
              disabled={saving}
            >
              Discard
            </button>
            <button
              type="button"
              className="bf-btn primary"
              onClick={() => handleSave()}
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save Configuration'}
            </button>
          </div>
        </div>
      )}

      {/* 1-CLICK PROP PRESETS (SELECTABLE CARDS) */}
      <div className="bf-card">
        <div className="bf-card-header">
          <div className="bf-card-heading">
            <h3>
              <ConsoleIcon name="strategies" size={16} />
              Prop Account Presets
            </h3>
            <span className="bf-card-sub">
              Switch cleanly from passing a $50K evaluation in ~7–10 days to conservative funded compounding.
            </span>
          </div>
        </div>

        <div className="bf-presets-grid">
          <button
            type="button"
            className={`bf-preset-card ${config.presetMode === 'eval_sprint' ? 'is-active' : ''}`}
            aria-pressed={config.presetMode === 'eval_sprint'}
            onClick={() => handleApplyPreset('eval_sprint')}
            disabled={saving}
          >
            <div className="bf-preset-head">
              <div>
                <div className="bf-preset-name">Eval Sprint</div>
                <div className="bf-preset-desc">Accelerated evaluation sizing on RTY, CL &amp; NQ Intraday Micros</div>
              </div>
              <span className="bf-preset-tag">
                {config.presetMode === 'eval_sprint' ? 'Active' : 'Apply'}
              </span>
            </div>
            <div className="bf-preset-specs">
              <div className="bf-preset-spec">
                <span className="bf-preset-spec-label">Risk / R</span>
                <span className="bf-preset-spec-val">$300</span>
              </div>
              <div className="bf-preset-spec">
                <span className="bf-preset-spec-label">Daily Lockout</span>
                <span className="bf-preset-spec-val">-$750</span>
              </div>
              <div className="bf-preset-spec">
                <span className="bf-preset-spec-label">Profit Cap</span>
                <span className="bf-preset-spec-val">+$1,400</span>
              </div>
            </div>
          </button>

          <button
            type="button"
            className={`bf-preset-card ${config.presetMode === 'funded_growth' ? 'is-active' : ''}`}
            aria-pressed={config.presetMode === 'funded_growth'}
            onClick={() => handleApplyPreset('funded_growth')}
            disabled={saving}
          >
            <div className="bf-preset-head">
              <div>
                <div className="bf-preset-name">Funded Growth</div>
                <div className="bf-preset-desc">Conservative drawdown protection for steady funded compounding</div>
              </div>
              <span className="bf-preset-tag">
                {config.presetMode === 'funded_growth' ? 'Active' : 'Apply'}
              </span>
            </div>
            <div className="bf-preset-specs">
              <div className="bf-preset-spec">
                <span className="bf-preset-spec-label">Risk / R</span>
                <span className="bf-preset-spec-val">$150</span>
              </div>
              <div className="bf-preset-spec">
                <span className="bf-preset-spec-label">Daily Lockout</span>
                <span className="bf-preset-spec-val">-$450</span>
              </div>
              <div className="bf-preset-spec">
                <span className="bf-preset-spec-label">Profit Cap</span>
                <span className="bf-preset-spec-val">None</span>
              </div>
            </div>
          </button>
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
                ? 'Daily Loss Lockout Active'
                : todayStats.dailyProfitCapped
                ? 'Daily Profit Cap Reached (Paused)'
                : `Lockout: -$${config.dailyLossLockoutUsd} · Cap: ${config.dailyProfitCapUsd > 0 ? `+$${config.dailyProfitCapUsd}` : 'Off'}`}
            </span>
          </div>

          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Active Tracked Positions</span>
            <span className="bf-kpi-value">
              {todayStats.activeTrackedTrades} / {config.maxConcurrentOpen}
            </span>
            <span className="bf-kpi-sub">
              Auto-Flatten: {config.autoFlattenEnabled ? `${config.autoFlattenTimeET} ET` : 'Disabled'}
            </span>
          </div>

          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Orders Sent / Skipped Today</span>
            <span className="bf-kpi-value">
              {todayStats.ordersPlacedToday} / {todayStats.ordersSkippedToday}
            </span>
            <span className="bf-kpi-sub">
              1-Micro Cap: {config.maxOverRiskMultiplier}× (${Math.round(config.riskUsd * config.maxOverRiskMultiplier)})
            </span>
          </div>

          <div className="bf-kpi-card">
            <span className="bf-kpi-label">Break-Even Signals Today</span>
            <span className="bf-kpi-value">{todayStats.breakEvensSentToday}</span>
            <span className="bf-kpi-sub">
              BE Forwarding: {config.sendBreakEvenSignals ? 'Enabled' : 'Disabled'}
            </span>
          </div>
        </div>
      )}

      {/* TWO-COLUMN CONFIG: ADAPTER + RISK GUARDRAILS */}
      <div className="bf-two-col">
        {/* BROKER CONNECTION */}
        <div className="bf-card">
          <div className="bf-card-header">
            <div className="bf-card-heading">
              <h3>
                <ConsoleIcon name="system" size={16} />
                Broker Connection &amp; Adapter
              </h3>
            </div>
            <button type="button" className="bf-btn sm" onClick={handleTestConnection} disabled={testing}>
              {testing ? 'Testing…' : 'Test Connection'}
            </button>
          </div>

          <div className="bf-field">
            <label htmlFor="bf-adapter">Execution Adapter</label>
            <select
              id="bf-adapter"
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
                  <label htmlFor="bf-px-url">ProjectX API Base URL</label>
                  <input
                    id="bf-px-url"
                    type="text"
                    value={config.projectX.baseUrl}
                    onChange={(e) =>
                      setConfig({ ...config, projectX: { ...config.projectX, baseUrl: e.target.value } })
                    }
                    placeholder="https://api.topstepx.com"
                  />
                </div>
                <div className="bf-field">
                  <label htmlFor="bf-px-user">ProjectX Username</label>
                  <input
                    id="bf-px-user"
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
                  <label htmlFor="bf-px-key">API Key</label>
                  <input
                    id="bf-px-key"
                    type="text"
                    value={config.projectX.apiKey}
                    onChange={(e) =>
                      setConfig({ ...config, projectX: { ...config.projectX, apiKey: e.target.value } })
                    }
                    placeholder="Paste ProjectX API Key"
                  />
                </div>
                <div className="bf-field">
                  <label htmlFor="bf-px-acct">Prop Account ID</label>
                  {pxAccounts.length > 0 ? (
                    <select
                      id="bf-px-acct"
                      value={config.projectX.accountId}
                      onChange={(e) =>
                        setConfig({ ...config, projectX: { ...config.projectX, accountId: e.target.value } })
                      }
                    >
                      <option value="">-- Select Active Account --</option>
                      {pxAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name} (#{a.id}{a.balance != null ? ` · $${a.balance}` : ''})
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      id="bf-px-acct"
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
                  <label htmlFor="bf-wh-provider">Webhook Bridge Provider</label>
                  <select
                    id="bf-wh-provider"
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
                  <label htmlFor="bf-wh-acct">Account ID</label>
                  <input
                    id="bf-wh-acct"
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
                <label htmlFor="bf-wh-url">Webhook URL</label>
                <input
                  id="bf-wh-url"
                  type="text"
                  value={config.webhook.webhookUrl}
                  onChange={(e) =>
                    setConfig({ ...config, webhook: { ...config.webhook, webhookUrl: e.target.value } })
                  }
                  placeholder="https://api.pickmytrade.io/v2/add-trade-data"
                />
              </div>

              <div className="bf-field">
                <label htmlFor="bf-wh-token">Webhook Secret / Token</label>
                <input
                  id="bf-wh-token"
                  type="text"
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
            <div className="bf-card-heading">
              <h3>
                <ConsoleIcon name="shield" size={16} />
                Prop Risk Guardrails &amp; Micro Sizing
              </h3>
            </div>
          </div>

          <div className="bf-form-grid">
            <div className="bf-field">
              <label htmlFor="bf-acct-size">Account Size ($)</label>
              <select
                id="bf-acct-size"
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
              <label htmlFor="bf-risk-usd">
                Risk per Trade ($ · <span className="bf-tabular">{config.riskPct}%</span>)
              </label>
              <input
                id="bf-risk-usd"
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
              <label htmlFor="bf-loss-lockout">Daily Loss Lockout ($)</label>
              <input
                id="bf-loss-lockout"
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
              <label htmlFor="bf-profit-cap">Daily Profit Cap ($ · 0 = Off)</label>
              <input
                id="bf-profit-cap"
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
              <label htmlFor="bf-max-micros">Max Micros / Trade</label>
              <input
                id="bf-max-micros"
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
              <label htmlFor="bf-max-open">Max Concurrent Open</label>
              <input
                id="bf-max-open"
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
              <label htmlFor="bf-over-risk">1-Micro Over-Risk Cap (×)</label>
              <input
                id="bf-over-risk"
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
              <label htmlFor="bf-flatten-time">EOD Auto-Flatten (NY ET)</label>
              <input
                id="bf-flatten-time"
                type="time"
                value={config.autoFlattenTimeET}
                onChange={(e) =>
                  setConfig({ ...config, autoFlattenTimeET: e.target.value })
                }
              />
            </div>
          </div>

          <div className="bf-switch-grid">
            <div className="bf-switch-item">
              <span className="bf-switch-text">Force Mini → Micro Mapping</span>
              <BrokerSwitch
                checked={config.forceMicroMapping}
                label="Force Mini to Micro Auto-Mapping"
                onChange={(checked) => setConfig({ ...config, forceMicroMapping: checked })}
              />
            </div>

            <div className="bf-switch-item">
              <span className="bf-switch-text">Send Break-Even (SL → Entry)</span>
              <BrokerSwitch
                checked={config.sendBreakEvenSignals}
                label="Send Break-Even Signals"
                onChange={(checked) => setConfig({ ...config, sendBreakEvenSignals: checked })}
              />
            </div>

            <div className="bf-switch-item">
              <span className="bf-switch-text">Auto-Flatten Before Close</span>
              <BrokerSwitch
                checked={config.autoFlattenEnabled}
                label="Auto-Flatten Before Close"
                onChange={(checked) => setConfig({ ...config, autoFlattenEnabled: checked })}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ASSET & STYLE ROUTING MATRIX */}
      <div className="bf-card">
        <div className="bf-card-header">
          <div className="bf-card-heading">
            <h3>
              <ConsoleIcon name="assets" size={16} />
              Futures Style &amp; Micro Asset Whitelist
            </h3>
          </div>
          <div className="bf-inline-switches">
            <div className="bf-inline-switch">
              <span>Intraday Feed</span>
              <BrokerSwitch
                checked={config.styles.intraday}
                label="Intraday Feed"
                onChange={(checked) =>
                  setConfig({ ...config, styles: { ...config.styles, intraday: checked } })
                }
              />
            </div>
            <div className="bf-inline-switch">
              <span>Scalp Feed</span>
              <BrokerSwitch
                checked={config.styles.scalp}
                label="Scalp Feed"
                onChange={(checked) =>
                  setConfig({ ...config, styles: { ...config.styles, scalp: checked } })
                }
              />
            </div>
          </div>
        </div>

        <div className="bf-table-wrap">
          <table className="bf-table">
            <thead>
              <tr>
                <th>Manna Feed</th>
                <th>Micro Contract</th>
                <th className="is-num">Point Value</th>
                <th className="is-center">Intraday</th>
                <th className="is-center">Scalp</th>
                <th>Sizing &amp; Prop Notes</th>
              </tr>
            </thead>
            <tbody>
              {orderedAssets.map((sym) => {
                const rule = config.assetMatrix[sym] || { intraday: false, scalp: false, microSymbol: sym };
                const spec = microSpecs[sym];
                const unsupported = spec && !spec.supported;
                const toggleDisabled = Boolean(unsupported && config.forceMicroMapping);
                return (
                  <tr key={sym} className={unsupported ? 'is-unsupported' : undefined}>
                    <td className="bf-symbol-cell">{sym}</td>
                    <td>
                      <span className="bf-contract-badge">
                        {spec ? `${sym} → ${spec.microSymbol}` : rule.microSymbol}
                      </span>
                    </td>
                    <td className="is-num">
                      {spec ? `$${spec.pointValue}/pt (tick ${spec.tickSize})` : '—'}
                    </td>
                    <td className="is-center">
                      <BrokerSwitch
                        checked={rule.intraday}
                        disabled={toggleDisabled}
                        label={`Enable Intraday for ${sym}`}
                        onChange={(checked) =>
                          setConfig({
                            ...config,
                            presetMode: 'custom',
                            assetMatrix: {
                              ...config.assetMatrix,
                              [sym]: { ...rule, intraday: checked }
                            }
                          })
                        }
                      />
                    </td>
                    <td className="is-center">
                      <BrokerSwitch
                        checked={rule.scalp}
                        disabled={toggleDisabled}
                        label={`Enable Scalp for ${sym}`}
                        onChange={(checked) =>
                          setConfig({
                            ...config,
                            presetMode: 'custom',
                            assetMatrix: {
                              ...config.assetMatrix,
                              [sym]: { ...rule, scalp: checked }
                            }
                          })
                        }
                      />
                    </td>
                    <td className="bf-notes-cell">{spec?.notes || ''}</td>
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
          <div className="bf-card-heading">
            <h3>
              <ConsoleIcon name="file-text" size={16} />
              Execution Audit Log &amp; Dry-Run Simulator
            </h3>
          </div>
          <div className="bf-sim-actions">
            <button type="button" className="bf-btn sm" onClick={() => handleSimulateSignal('RTY')} disabled={!!simulating}>
              Test RTY → M2K
            </button>
            <button type="button" className="bf-btn sm" onClick={() => handleSimulateSignal('CL')} disabled={!!simulating}>
              Test CL → MCL
            </button>
            <button type="button" className="bf-btn sm" onClick={() => handleSimulateSignal('NQ')} disabled={!!simulating}>
              Test NQ → MNQ
            </button>
            <button type="button" className="bf-btn sm amber" onClick={() => handleSimulateSignal('SI')} disabled={!!simulating}>
              Test SI Cap Guard
            </button>
            <button type="button" className="bf-btn sm ghost" onClick={fetchStatus}>
              <ConsoleIcon name="refresh" size={13} />
              Refresh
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
                <th className="is-num">Qty</th>
                <th className="is-num">Entry / SL / TP1</th>
                <th className="is-num">Est. Risk</th>
                <th>Status</th>
                <th>Details</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={9} className="bf-empty-cell">
                    No broker feed events logged yet. Click any Test button above to verify micro-contract sizing in Dry-Run mode.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id}>
                    <td className="bf-time-cell">{new Date(log.created_at).toLocaleString()}</td>
                    <td><strong>{log.action}</strong></td>
                    <td>
                      <span className="bf-contract-badge">
                        {log.instrument} → {log.micro_symbol} · {log.bias.toUpperCase()}
                      </span>
                    </td>
                    <td>{log.trading_style}</td>
                    <td className="is-num"><strong>{log.contracts}</strong></td>
                    <td className="is-num">
                      {log.entry_price != null ? `${log.entry_price}` : '—'} /{' '}
                      {log.stop_price != null ? `${log.stop_price}` : '—'} /{' '}
                      {log.tp1_price != null ? `${log.tp1_price}` : '—'}
                    </td>
                    <td className="is-num">
                      {log.estimated_risk_usd != null ? `$${Number(log.estimated_risk_usd).toFixed(2)}` : '—'}
                    </td>
                    <td>
                      <span className={`bf-status-badge ${log.status}`}>{log.status}</span>
                    </td>
                    <td className="bf-details-cell">{log.message}</td>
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
