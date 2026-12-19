import React, { useEffect, useState, useCallback } from 'react';
import { API_BASE } from '../../config';
import { ConsoleIcon } from './ui/ConsoleIcons';
import './SignalCenterPanel.css';

export type ActiveSignalSource = 'paused' | 'snd' | 'efractal' | 'both';
export type DirectionFilter = 'both' | 'long_only' | 'short_only';
export type TakeProfitMode = 'full_close_2r' | 'scale_80_20' | 'scale_50_50' | 'full_close_3r';
export type OrderFormatMode = 'native' | 'force_market' | 'force_limit';

type SignalCenterTab = 'source_markets' | 'exits_events' | 'assets' | 'schedule_guardrails';

export interface SignalCenterConfig {
  activeSource: ActiveSignalSource;
  sndStrategies: {
    manna_snd: boolean;
    sentinel_v2: boolean;
  };
  markets: {
    forex: boolean;
    futures: boolean;
  };
  groups: {
    signal: boolean;
    manage: boolean;
    status: boolean;
    report: boolean;
  };
  events: {
    newSignal: boolean;
    invalidation: boolean;
    supersededCancel: boolean;
    moveToBreakeven: boolean;
    tp1Hit: boolean;
    tp2Hit: boolean;
    entryTriggered: boolean;
    slHit: boolean;
    beHit: boolean;
    performanceReport: boolean;
    signalAuditReport: boolean;
  };
  takeProfitMode: TakeProfitMode;
  efractalBreakevenAt1R: boolean;
  sndBreakevenAt1R: boolean;
  orderFormatMode: OrderFormatMode;
  sendFillStatusForMarket: boolean;
  preserveInFlightLifecycle: boolean;
  directionByMarket: {
    forex: DirectionFilter;
    futures: DirectionFilter;
  };
  blockedAssets: string[];
  minConvictionScore: number;
  allowedSessions: {
    asia: boolean;
    london: boolean;
    ny_am: boolean;
    ny_pm: boolean;
  };
  schedule: {
    blockSpreadHours: boolean;
    spreadStartET: string;
    spreadEndET: string;
    dailyCutoffEnabled: boolean;
    dailyCutoffTimeET: string;
    fridayCutoffEnabled: boolean;
    fridayCutoffTimeET: string;
    blockFridayFutures: boolean;
    blockSundayOpen: boolean;
  };
  guardrails: {
    blockRunnerOverlap: boolean;
    respectAssetControlHub: boolean;
    dailyCapEnabled: boolean;
    dailyCapMaxPerAsset: number;
    consecutiveLossHaltEnabled: boolean;
    consecutiveLossHaltMax: number;
    dollarCorrelationGuard: boolean;
    preLondonFilterEnabled: boolean;
  };
  branding: {
    sndPrefix: string;
    efractalPrefix: string;
    includeMarketInHeader: boolean;
  };
  updatedAt: string;
}

interface PreviewBundle {
  signal: string;
  tp1Manage: string;
  tp2Manage: string;
  beManage: string;
  slStatus: string;
  beStatus: string;
}

interface AuditEntry {
  id: string;
  created_at: string;
  trade_id: string | null;
  source: string;
  event_type: string;
  event_key: string;
  instrument: string | null;
  market: string | null;
  bias: string | null;
  decision: 'SENT' | 'SUPPRESSED' | 'FAILED';
  reason: string;
}

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

const PillSwitch: React.FC<SwitchProps> = ({ checked, onChange, label, disabled }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    aria-label={label}
    disabled={disabled}
    className="sc-toggle"
    onClick={() => onChange(!checked)}
  >
    <span className="sc-toggle-knob" />
  </button>
);

const DEFAULT_FOREX = ['EUR/USD', 'GBP/USD', 'USD/JPY', 'AUD/USD', 'EUR/GBP', 'GBP/JPY', 'USD/CAD', 'EUR/JPY'];
const DEFAULT_FUTURES = ['ES', 'NQ', 'YM', 'GC', 'CL', 'SI', 'RTY', 'ZN'];

/** Renders Telegram HTML tags (`<b>`, `<code>`, `<i>`) safely without dangerouslySetInnerHTML */
function renderTelegramFormatted(raw: string): React.ReactNode {
  if (!raw) return null;
  const decoded = raw.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  const lines = decoded.split('\n');
  return lines.map((line, li) => {
    const tokens = line.split(/(<b>.*?<\/b>|<code>.*?<\/code>|<i>.*?<\/i>)/g);
    return (
      <div key={li}>
        {tokens.map((tok, ti) => {
          if (tok.startsWith('<b>') && tok.endsWith('</b>')) {
            return <strong key={ti}>{tok.slice(3, -4)}</strong>;
          }
          if (tok.startsWith('<code>') && tok.endsWith('</code>')) {
            return <code key={ti}>{tok.slice(6, -7)}</code>;
          }
          if (tok.startsWith('<i>') && tok.endsWith('</i>')) {
            return <em key={ti} className="sc-telegram-em">{tok.slice(3, -4)}</em>;
          }
          return <React.Fragment key={ti}>{tok}</React.Fragment>;
        })}
      </div>
    );
  });
}

export const SignalCenterPanel: React.FC = () => {
  const [config, setConfig] = useState<SignalCenterConfig | null>(null);
  const [inFlight, setInFlight] = useState<{ total: number; snd: number; efractal: number }>({ total: 0, snd: 0, efractal: 0 });
  const [instruments, setInstruments] = useState<{ forex: string[]; futures: string[] }>({
    forex: DEFAULT_FOREX,
    futures: DEFAULT_FUTURES
  });
  const [telegramBot, setTelegramBot] = useState<{ configured: boolean; enabled: boolean }>({ configured: false, enabled: false });
  const [previews, setPreviews] = useState<Record<string, PreviewBundle>>({});
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([]);
  const [auditFilter, setAuditFilter] = useState<'ALL' | 'SENT' | 'SUPPRESSED'>('ALL');
  const [previewSource, setPreviewSource] = useState<'efractal' | 'snd'>('efractal');
  const [previewMarket, setPreviewMarket] = useState<'forex' | 'futures'>('forex');
  const [previewType, setPreviewType] = useState<keyof PreviewBundle>('signal');
  const [activeTab, setActiveTab] = useState<SignalCenterTab>('source_markets');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'warn'; text: string } | null>(null);

  const showToast = (type: 'ok' | 'warn', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => setToast(prev => (prev?.text === text ? null : prev)), 4000);
  };

  const fetchAll = useCallback(async () => {
    try {
      const [cfgRes, audRes] = await Promise.all([
        fetch(`${API_BASE}/api/super-admin/signal-center/config`),
        fetch(`${API_BASE}/api/super-admin/signal-center/audit?limit=50`)
      ]);
      if (cfgRes.ok) {
        const json = await cfgRes.json();
        if (json.config) setConfig(json.config);
        if (json.inFlight) setInFlight(json.inFlight);
        if (json.instruments) setInstruments(json.instruments);
        if (json.telegramBot) setTelegramBot(json.telegramBot);
        if (json.previews) setPreviews(json.previews);
      }
      if (audRes.ok) {
        const aJson = await audRes.json();
        if (Array.isArray(aJson.entries)) setAuditEntries(aJson.entries);
      }
    } catch (err: any) {
      showToast('warn', err?.message || 'Failed to load Signal Center');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const savePatch = async (patch: Record<string, any>, message?: string) => {
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/signal-center/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch)
      });
      const json = await res.json();
      if (res.ok && json.success && json.config) {
        setConfig(json.config);
        if (json.inFlight) setInFlight(json.inFlight);
        if (json.previews) setPreviews(json.previews);
        showToast('ok', message || 'Signal Center saved');
      } else {
        showToast('warn', json.error || 'Could not save setting');
      }
    } catch (err: any) {
      showToast('warn', err?.message || 'Network error while saving');
    } finally {
      setSaving(false);
    }
  };

  const handleSelectTpMode = (mode: TakeProfitMode) => {
    if (!config) return;
    // Automatically align TP2 event toggle: OFF for 100% @ 2R, ON for runner/3R plans
    const nextTp2Enabled = mode !== 'full_close_2r';
    const nextTp1Enabled = mode !== 'full_close_3r';
    savePatch(
      {
        takeProfitMode: mode,
        events: {
          ...config.events,
          tp1Hit: nextTp1Enabled,
          tp2Hit: nextTp2Enabled
        }
      },
      `Exit rule switched to ${
        mode === 'full_close_2r'
          ? '100% Close at TP1 (+2R)'
          : mode === 'scale_80_20'
            ? '80% @ +2R / 20% Runner @ +3R'
            : mode === 'scale_50_50'
              ? '50% @ +2R / 50% Runner @ +3R'
              : '100% Close at TP2 (+3R)'
      }`
    );
  };

  const toggleAssetRestriction = (symbol: string) => {
    if (!config) return;
    const upper = symbol.toUpperCase();
    const isBlocked = config.blockedAssets.includes(upper);
    const nextBlocked = isBlocked
      ? config.blockedAssets.filter(a => a !== upper)
      : [...config.blockedAssets, upper];
    savePatch(
      { blockedAssets: nextBlocked },
      isBlocked ? `${symbol} allowed on Telegram` : `${symbol} restricted from Telegram`
    );
  };

  const handleSendTest = async () => {
    setTestSending(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/signal-center/test-send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: previewSource,
          market: previewMarket,
          messageType: previewType
        })
      });
      const json = await res.json();
      if (json.sent) {
        showToast('ok', 'Test preview message sent to Telegram.');
      } else {
        showToast('warn', json.message || 'Telegram bot not configured on this server.');
      }
    } catch (err: any) {
      showToast('warn', err?.message || 'Test send failed');
    } finally {
      setTestSending(false);
    }
  };

  if (loading || !config) {
    return (
      <div className="sc-shell">
        <div className="sc-loading">Loading Signal Center control room…</div>
      </div>
    );
  }

  const previewKey = `${previewSource}${previewMarket === 'forex' ? 'Forex' : 'Futures'}`;
  const currentPreviewText = previews[previewKey]?.[previewType] || '';
  const filteredAudit = auditEntries.filter(e => auditFilter === 'ALL' || e.decision === auditFilter);

  const sourceBannerCopy: Record<ActiveSignalSource, { pill: string; title: string; sub: string; tone: string }> = {
    paused: {
      pill: 'Paused — Broadcast Off',
      title: 'No signals are being sent to Telegram',
      sub: 'Broadcast is safely muted. Choose SND, EFractal, or Both below whenever you are ready to go live.',
      tone: 'paused'
    },
    snd: {
      pill: 'Live: SND Signals',
      title: 'Broadcasting SND Signals to Telegram',
      sub: 'Sending SND LIMIT setups in the SND FOREX / SND FUTURES format. EFractal is muted.',
      tone: 'snd'
    },
    efractal: {
      pill: 'Live: EFractal Signals',
      title: 'Broadcasting EFractal Signals to Telegram',
      sub: 'Sending 4-Timeframe EFractal MARKET setups using identical SIGNAL / MANAGE / STATUS designations.',
      tone: 'efractal'
    },
    both: {
      pill: 'Live: SND + EFractal',
      title: 'Broadcasting Both SND & EFractal Streams',
      sub: 'Both engines are active simultaneously — clearly labeled SND vs EFractal with zero Manna branding.',
      tone: 'both'
    }
  };

  const banner = sourceBannerCopy[config.activeSource];

  const tpLabel =
    config.takeProfitMode === 'full_close_2r'
      ? '100% @ +2R'
      : config.takeProfitMode === 'scale_80_20'
        ? '80/20 Runner'
        : config.takeProfitMode === 'scale_50_50'
          ? '50/50 Split'
          : '100% @ +3R';

  const sentinelEnabled = config.sndStrategies.sentinel_v2;
  const totalAssetsCount = instruments.forex.length + instruments.futures.length;
  const allowedAssetsCount = Math.max(0, totalAssetsCount - config.blockedAssets.length);

  return (
    <div className="sc-shell">
      {toast && (
        <div className={`sc-toast ${toast.type === 'ok' ? 'sc-toast--ok' : 'sc-toast--warn'}`} role="status">
          <span>{toast.text}</span>
          <button
            type="button"
            className="sc-btn sc-btn--ghost sc-btn--sm"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            <ConsoleIcon name="x" size={14} />
          </button>
        </div>
      )}

      {/* ── TOP LIVE STATUS HERO ───────────────────────────────────────────── */}
      <div className={`sc-hero sc-hero--${banner.tone}`}>
        <div className="sc-hero-left">
          <div className="sc-hero-eyebrow">
            <span className={`sc-status-pill ${config.activeSource === 'paused' ? 'sc-status-pill--paused' : 'sc-status-pill--live'}`}>
              <span className="sc-status-dot" />
              {banner.pill}
            </span>
            <span className="sc-meta-chip">
              Exit Rule <strong>{tpLabel}</strong>
            </span>
            <span className="sc-meta-chip">
              +1R BE <strong>{config.efractalBreakevenAt1R || config.sndBreakevenAt1R ? 'ON' : 'OFF'}</strong>
            </span>
            <span className="sc-meta-chip">
              In-Flight <strong>{inFlight.total}</strong>
            </span>
            {!telegramBot.enabled && (
              <span className="sc-pill-tag sc-pill-tag--amber">Bot Token Not Set Locally</span>
            )}
          </div>
          <h2 className="sc-hero-title">{banner.title}</h2>
          <p className="sc-hero-subtitle">{banner.sub}</p>
        </div>

        <div className="sc-hero-right">
          {config.activeSource !== 'paused' && (
            <button
              type="button"
              className="sc-btn sc-btn--danger"
              disabled={saving}
              onClick={() => savePatch({ activeSource: 'paused' }, 'Telegram broadcast PAUSED')}
            >
              Pause All Sending
            </button>
          )}
          <button type="button" className="sc-btn sc-btn--ghost" onClick={fetchAll} disabled={saving}>
            <ConsoleIcon name="refresh" size={14} />
            Refresh
          </button>
        </div>
      </div>

      {/* ── MAIN 2-COLUMN WORKSPACE ────────────────────────────────────────── */}
      <div className="sc-layout">
        <div className="sc-main">
          {/* 4-TAB SEGMENTED CONTROL */}
          <div className="sc-tab-bar">
            <div className="console-segmented" role="tablist" aria-label="Signal Center Configuration">
              {([
                { id: 'source_markets' as const, label: 'Source & Markets' },
                { id: 'exits_events' as const, label: 'Exits & Events' },
                { id: 'assets' as const, label: 'Assets', badge: `${allowedAssetsCount}/${totalAssetsCount}` },
                { id: 'schedule_guardrails' as const, label: 'Schedule & Guardrails' }
              ]).map(tab => {
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    className={`console-segmented-btn ${isActive ? 'is-active is-vault' : ''}`}
                    onClick={() => setActiveTab(tab.id)}
                  >
                    <span>{tab.label}</span>
                    {tab.badge && <span className="sc-tab-count">{tab.badge}</span>}
                  </button>
                );
              })}
            </div>
          </div>

          {/* TAB 1: SOURCE & MARKETS */}
          {activeTab === 'source_markets' && (
            <>
              <section className="sc-card">
                <div className="sc-card-head">
                  <div>
                    <h3 className="sc-card-title">
                      <ConsoleIcon name="signals" size={16} />
                      Broadcast Source Switcher
                    </h3>
                    <p className="sc-card-desc">
                      Choose which signal engine broadcasts to Telegram. Zero mention of &ldquo;Manna&rdquo; appears in any Telegram message.
                    </p>
                  </div>
                  <span className={`sc-pill-tag ${sentinelEnabled ? 'sc-pill-tag--violet' : 'sc-pill-tag--green'}`}>
                    {sentinelEnabled ? 'Sentinel V2 Active' : 'Sentinel V2 Disabled'}
                  </span>
                </div>

                <div className="sc-source-grid">
                  {([
                    {
                      id: 'paused' as ActiveSignalSource,
                      name: 'Paused',
                      sub: 'Send zero new signals until you enable a source.'
                    },
                    {
                      id: 'efractal' as ActiveSignalSource,
                      name: 'EFractal Signals',
                      sub: '4-TF Fractal alignment · BUY/SELL MARKET · EFractal header.'
                    },
                    {
                      id: 'snd' as ActiveSignalSource,
                      name: 'SND Signals',
                      sub: 'Classic SND Limit setups · SND FOREX / SND FUTURES header.'
                    },
                    {
                      id: 'both' as ActiveSignalSource,
                      name: 'Both Active',
                      sub: 'Broadcast SND & EFractal streams simultaneously.'
                    }
                  ]).map(opt => {
                    const selected = config.activeSource === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={saving}
                        aria-pressed={selected}
                        onClick={() => savePatch({ activeSource: opt.id }, `Active Telegram source set to ${opt.name}`)}
                        className={`sc-source-card ${selected ? `sc-source-card--selected-${opt.id}` : ''}`}
                      >
                        <div className="sc-source-top">
                          <span className="sc-source-dot" />
                          <span
                            className={`sc-source-state ${
                              selected
                                ? opt.id === 'paused'
                                  ? 'sc-source-state--paused'
                                  : 'sc-source-state--active'
                                : ''
                            }`}
                          >
                            {selected ? (opt.id === 'paused' ? 'Paused' : 'Live') : 'Off'}
                          </span>
                        </div>
                        <div className="sc-source-name">{opt.name}</div>
                        <div className="sc-source-sub">{opt.sub}</div>
                      </button>
                    );
                  })}
                </div>

                <div className="sc-grid-2 sc-grid-2--spaced">
                  <div className="sc-switch-row">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">
                        In-Flight Handoff Protection
                        <span className="sc-pill-tag sc-pill-tag--violet">Recommended</span>
                      </div>
                      <div className="sc-switch-desc">
                        Keep sending TP, SL, and BE updates for trades already open in Telegram (
                        <span className="sc-inline-metric">{inFlight.total}</span> open) after switching sources.
                      </div>
                    </div>
                    <PillSwitch
                      checked={config.preserveInFlightLifecycle}
                      disabled={saving}
                      label="In-Flight Handoff Protection"
                      onChange={v => savePatch({ preserveInFlightLifecycle: v })}
                    />
                  </div>

                  <div className="sc-switch-row sc-switch-row--stack">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">SND Sub-Strategies</div>
                      <div className="sc-switch-desc">
                        Toggle individual SND sub-engines included when SND broadcast is active.
                      </div>
                    </div>
                    <div className="sc-sub-switch-list">
                      <div className="sc-mini-switch-row">
                        <div>
                          <div className="sc-mini-switch-name">SND Engine</div>
                          <div className="sc-mini-switch-hint">Core institutional supply &amp; demand zones</div>
                        </div>
                        <PillSwitch
                          checked={config.sndStrategies.manna_snd}
                          disabled={saving}
                          label="SND Engine"
                          onChange={v =>
                            savePatch({
                              sndStrategies: { ...config.sndStrategies, manna_snd: v }
                            })
                          }
                        />
                      </div>
                      <div className="sc-mini-switch-row">
                        <div>
                          <div className="sc-mini-switch-name">Sentinel V2</div>
                          <div className="sc-mini-switch-hint">
                            {sentinelEnabled ? 'Secondary strategy currently enabled' : 'Secondary strategy disabled by default'}
                          </div>
                        </div>
                        <PillSwitch
                          checked={config.sndStrategies.sentinel_v2}
                          disabled={saving}
                          label="Sentinel V2"
                          onChange={v =>
                            savePatch({
                              sndStrategies: { ...config.sndStrategies, sentinel_v2: v }
                            })
                          }
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </section>

              <section className="sc-card">
                <div className="sc-card-head">
                  <div>
                    <h3 className="sc-card-title">
                      <ConsoleIcon name="compass" size={16} />
                      Markets &amp; Direction Controls
                    </h3>
                    <p className="sc-card-desc">
                      Enable Forex and Futures independently and optionally restrict allowed trade direction per market.
                    </p>
                    <div className="sc-caption-note">
                      2-month reference: Futures Shorts <span className="sc-inline-metric">+51.0R</span> vs Futures Longs{' '}
                      <span className="sc-inline-metric">-33.0R</span>.
                    </div>
                  </div>
                </div>

                <div className="sc-grid-2">
                  {(['forex', 'futures'] as const).map(mkt => {
                    const isOn = config.markets[mkt];
                    const dir = config.directionByMarket[mkt];
                    return (
                      <div key={mkt} className={`sc-market-box ${isOn ? 'sc-market-box--on' : 'sc-market-box--off'}`}>
                        <div className="sc-market-head">
                          <div>
                            <div className="sc-market-title-row">
                              <span>{mkt === 'forex' ? 'Forex Market' : 'Futures Market'}</span>
                              <span className={`sc-market-tag sc-market-tag--${mkt}`}>
                                {mkt === 'forex' ? 'FX' : 'CME'}
                              </span>
                            </div>
                            <div className="sc-switch-desc">
                              {mkt === 'forex' ? '8 Major & JPY Currency Pairs' : 'CME Indices, Metals & Energy'}
                            </div>
                          </div>
                          <PillSwitch
                            checked={isOn}
                            disabled={saving}
                            label={`Toggle ${mkt}`}
                            onChange={v =>
                              savePatch(
                                { markets: { ...config.markets, [mkt]: v } },
                                `${mkt.toUpperCase()} turned ${v ? 'ON' : 'OFF'}`
                              )
                            }
                          />
                        </div>

                        <div>
                          <div className="sc-field-label">Direction Filter</div>
                          <div className="sc-segmented sc-segmented--full">
                            {([
                              { v: 'both' as DirectionFilter, l: 'Both' },
                              { v: 'short_only' as DirectionFilter, l: 'Short Only' },
                              { v: 'long_only' as DirectionFilter, l: 'Long Only' }
                            ]).map(d => (
                              <button
                                key={d.v}
                                type="button"
                                disabled={saving}
                                className={`sc-seg-btn ${dir === d.v ? 'sc-seg-btn--active' : ''}`}
                                onClick={() =>
                                  savePatch({
                                    directionByMarket: { ...config.directionByMarket, [mkt]: d.v }
                                  })
                                }
                              >
                                {d.l}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            </>
          )}

          {/* TAB 2: EXITS & EVENTS */}
          {activeTab === 'exits_events' && (
            <>
              <section className="sc-card">
                <div className="sc-card-head">
                  <div>
                    <h3 className="sc-card-title">
                      <ConsoleIcon name="strategies" size={16} />
                      Take-Profit Exit Plan &amp; Breakeven Rules
                    </h3>
                    <p className="sc-card-desc">
                      Default is 100% Full Close at TP1 (+2.0R) with +1.0R Breakeven off. Selecting a plan automatically aligns TP1 and TP2 event toggles.
                    </p>
                  </div>
                </div>

                <div className="sc-tp-grid">
                  {([
                    {
                      id: 'full_close_2r' as TakeProfitMode,
                      title: '100% Close at TP1 (+2.0R)',
                      tag: 'Default',
                      desc: 'Single TP1 target at +2.0R. Closes 100% of the trade when TP1 hits — no runner alerts sent.'
                    },
                    {
                      id: 'scale_80_20' as TakeProfitMode,
                      title: '80% @ +2R · 20% Runner @ +3R',
                      tag: 'Legacy',
                      desc: 'Closes 80% at TP1 (+2R), moves SL to BE, and trails remaining 20% runner to TP2 (+3R).'
                    },
                    {
                      id: 'scale_50_50' as TakeProfitMode,
                      title: '50% @ +2R · 50% Runner @ +3R',
                      tag: 'Split',
                      desc: 'Closes 50% at TP1 (+2R), locks SL at BE, and holds 50% runner to TP2 (+3R).'
                    },
                    {
                      id: 'full_close_3r' as TakeProfitMode,
                      title: '100% Close at TP2 (+3.0R)',
                      tag: 'Swing',
                      desc: 'Single full target at +3.0R. Suppresses intermediate +2R TP1 partial alerts.'
                    }
                  ]).map(plan => {
                    const active = config.takeProfitMode === plan.id;
                    return (
                      <button
                        key={plan.id}
                        type="button"
                        disabled={saving}
                        aria-pressed={active}
                        onClick={() => handleSelectTpMode(plan.id)}
                        className={`sc-tp-card ${active ? 'sc-tp-card--active' : ''}`}
                      >
                        <div className="sc-tp-card-head">
                          <span className="sc-tp-title">{plan.title}</span>
                          <span className={`sc-pill-tag ${active ? 'sc-pill-tag--violet' : ''}`}>
                            {active ? 'Selected' : plan.tag}
                          </span>
                        </div>
                        <div className="sc-tp-desc">{plan.desc}</div>
                      </button>
                    );
                  })}
                </div>

                <div className="sc-grid-2 sc-grid-2--spaced">
                  <div className="sc-switch-row">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">EFractal Move to BE at +1.0R</div>
                      <div className="sc-switch-desc">
                        Off by default to preserve native EFractal exits without premature +1R BE stops.
                      </div>
                    </div>
                    <PillSwitch
                      checked={config.efractalBreakevenAt1R}
                      disabled={saving}
                      label="EFractal +1.0R Breakeven"
                      onChange={v =>
                        savePatch({
                          efractalBreakevenAt1R: v,
                          events: { ...config.events, moveToBreakeven: v || config.sndBreakevenAt1R }
                        })
                      }
                    />
                  </div>

                  <div className="sc-switch-row">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">SND Move to BE at +1.0R</div>
                      <div className="sc-switch-desc">
                        Off by default. Enable to emit +1.0R Move Stop to BE alerts on SND setups.
                      </div>
                    </div>
                    <PillSwitch
                      checked={config.sndBreakevenAt1R}
                      disabled={saving}
                      label="SND +1.0R Breakeven"
                      onChange={v =>
                        savePatch({
                          sndBreakevenAt1R: v,
                          events: { ...config.events, moveToBreakeven: v || config.efractalBreakevenAt1R }
                        })
                      }
                    />
                  </div>
                </div>

                <div className="sc-grid-2 sc-grid-2--spaced">
                  <div className="sc-switch-row sc-switch-row--stack">
                    <div className="sc-switch-title">Order Execution Label (Copier Format)</div>
                    <div className="sc-segmented sc-segmented--full">
                      {([
                        { v: 'native' as OrderFormatMode, l: 'Native (EF=MKT, SND=LMT)' },
                        { v: 'force_market' as OrderFormatMode, l: 'Force MARKET' },
                        { v: 'force_limit' as OrderFormatMode, l: 'Force LIMIT' }
                      ]).map(m => (
                        <button
                          key={m.v}
                          type="button"
                          disabled={saving}
                          className={`sc-seg-btn ${config.orderFormatMode === m.v ? 'sc-seg-btn--active' : ''}`}
                          onClick={() => savePatch({ orderFormatMode: m.v })}
                        >
                          {m.l}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="sc-switch-row">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">Header Market Label</div>
                      <div className="sc-switch-desc">
                        {config.branding.includeMarketInHeader
                          ? 'Shows "EFractal FOREX SIGNAL" / "SND FOREX SIGNAL"'
                          : 'Shows "EFractal SIGNAL" / "SND SIGNAL"'}
                      </div>
                    </div>
                    <PillSwitch
                      checked={config.branding.includeMarketInHeader}
                      disabled={saving}
                      label="Include market in header"
                      onChange={v => savePatch({ branding: { ...config.branding, includeMarketInHeader: v } })}
                    />
                  </div>
                </div>
              </section>

              <section className="sc-card">
                <div className="sc-card-head">
                  <div>
                    <h3 className="sc-card-title">
                      <ConsoleIcon name="activity" size={16} />
                      Message Groups &amp; Individual Status Toggles
                    </h3>
                    <p className="sc-card-desc">
                      Mute an entire message group (SIGNAL, MANAGE, STATUS, REPORTS) with one switch, or fine-tune individual lifecycle events.
                    </p>
                  </div>
                </div>

                <div className="sc-groups-grid">
                  {/* SIGNAL GROUP */}
                  <div className={`sc-group-panel ${!config.groups.signal ? 'sc-group-panel--off' : ''}`}>
                    <div className="sc-group-header">
                      <div className="sc-group-title">
                        <span className="sc-group-dot sc-group-dot--signal" />
                        <span>SIGNAL Group</span>
                      </div>
                      <PillSwitch
                        checked={config.groups.signal}
                        disabled={saving}
                        label="Toggle SIGNAL group"
                        onChange={v => savePatch({ groups: { ...config.groups, signal: v } })}
                      />
                    </div>
                    <div className="sc-group-items">
                      <div className={`sc-sub-item ${!config.groups.signal ? 'sc-sub-item--dim' : ''}`}>
                        <div className="sc-switch-label-wrap">
                          <div className="sc-switch-title">New Trade Entry Signal</div>
                          <div className="sc-switch-desc">Primary BUY/SELL alert with Entry, SL &amp; TP</div>
                        </div>
                        <PillSwitch
                          checked={config.events.newSignal}
                          disabled={saving}
                          label="New Trade Signal"
                          onChange={v => savePatch({ events: { ...config.events, newSignal: v } })}
                        />
                      </div>
                    </div>
                  </div>

                  {/* MANAGE GROUP */}
                  <div className={`sc-group-panel ${!config.groups.manage ? 'sc-group-panel--off' : ''}`}>
                    <div className="sc-group-header">
                      <div className="sc-group-title">
                        <span className="sc-group-dot sc-group-dot--manage" />
                        <span>MANAGE Group</span>
                      </div>
                      <PillSwitch
                        checked={config.groups.manage}
                        disabled={saving}
                        label="Toggle MANAGE group"
                        onChange={v => savePatch({ groups: { ...config.groups, manage: v } })}
                      />
                    </div>
                    <div className="sc-group-items">
                      {([
                        { k: 'tp1Hit' as const, title: 'TP1 Hit (+2.0R)', desc: config.takeProfitMode === 'full_close_2r' ? '100% Full Close alert' : 'Partial scale-out alert' },
                        { k: 'tp2Hit' as const, title: 'TP2 Hit (+3.0R)', desc: 'Runner close alert (off in 100% @ 2R mode)' },
                        { k: 'moveToBreakeven' as const, title: 'Move Stop to BE (+1.0R)', desc: 'Modify SL to breakeven instruction' },
                        { k: 'invalidation' as const, title: 'Pre-Entry Invalidation', desc: 'Cancel pending LIMIT order before fill' },
                        { k: 'supersededCancel' as const, title: 'Superseded / Replaced Cancel', desc: 'Delete older pending order when replaced' }
                      ]).map(item => (
                        <div key={item.k} className={`sc-sub-item ${!config.groups.manage ? 'sc-sub-item--dim' : ''}`}>
                          <div className="sc-switch-label-wrap">
                            <div className="sc-switch-title">{item.title}</div>
                            <div className="sc-switch-desc">{item.desc}</div>
                          </div>
                          <PillSwitch
                            checked={config.events[item.k]}
                            disabled={saving}
                            label={item.title}
                            onChange={v => savePatch({ events: { ...config.events, [item.k]: v } })}
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* STATUS GROUP */}
                  <div className={`sc-group-panel ${!config.groups.status ? 'sc-group-panel--off' : ''}`}>
                    <div className="sc-group-header">
                      <div className="sc-group-title">
                        <span className="sc-group-dot sc-group-dot--status" />
                        <span>STATUS Group</span>
                      </div>
                      <PillSwitch
                        checked={config.groups.status}
                        disabled={saving}
                        label="Toggle STATUS group"
                        onChange={v => savePatch({ groups: { ...config.groups, status: v } })}
                      />
                    </div>
                    <div className="sc-group-items">
                      {([
                        { k: 'entryTriggered' as const, title: 'Order Filled (Live)', desc: 'Sent when a LIMIT order fills (skipped for instant MARKET)' },
                        { k: 'slHit' as const, title: 'Stop Loss Hit (-1.0R)', desc: 'Sent when trade stops out at SL' },
                        { k: 'beHit' as const, title: 'Breakeven Exit (0.0R)', desc: 'Sent when trade or runner closes at BE' }
                      ]).map(item => (
                        <div key={item.k} className={`sc-sub-item ${!config.groups.status ? 'sc-sub-item--dim' : ''}`}>
                          <div className="sc-switch-label-wrap">
                            <div className="sc-switch-title">{item.title}</div>
                            <div className="sc-switch-desc">{item.desc}</div>
                          </div>
                          <PillSwitch
                            checked={config.events[item.k]}
                            disabled={saving}
                            label={item.title}
                            onChange={v => savePatch({ events: { ...config.events, [item.k]: v } })}
                          />
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* REPORTS GROUP */}
                  <div className={`sc-group-panel ${!config.groups.report ? 'sc-group-panel--off' : ''}`}>
                    <div className="sc-group-header">
                      <div className="sc-group-title">
                        <span className="sc-group-dot sc-group-dot--report" />
                        <span>REPORTS Group</span>
                      </div>
                      <PillSwitch
                        checked={config.groups.report}
                        disabled={saving}
                        label="Toggle REPORTS group"
                        onChange={v => savePatch({ groups: { ...config.groups, report: v } })}
                      />
                    </div>
                    <div className="sc-group-items">
                      <div className={`sc-sub-item ${!config.groups.report ? 'sc-sub-item--dim' : ''}`}>
                        <div className="sc-switch-label-wrap">
                          <div className="sc-switch-title">Signal Audit PDF Report</div>
                          <div className="sc-switch-desc">Pre-session audit PDF &amp; summary</div>
                        </div>
                        <PillSwitch
                          checked={config.events.signalAuditReport}
                          disabled={saving}
                          label="Signal Audit PDF Report"
                          onChange={v => savePatch({ events: { ...config.events, signalAuditReport: v } })}
                        />
                      </div>
                      <div className={`sc-sub-item ${!config.groups.report ? 'sc-sub-item--dim' : ''}`}>
                        <div className="sc-switch-label-wrap">
                          <div className="sc-switch-title">Performance Summary Reports</div>
                          <div className="sc-switch-desc">Periodic performance recap broadcasts</div>
                        </div>
                        <PillSwitch
                          checked={config.events.performanceReport}
                          disabled={saving}
                          label="Performance Summary Reports"
                          onChange={v => savePatch({ events: { ...config.events, performanceReport: v } })}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {/* TAB 3: ASSETS */}
          {activeTab === 'assets' && (
            <section className="sc-card">
              <div className="sc-card-head">
                <div>
                  <h3 className="sc-card-title">
                    <ConsoleIcon name="assets" size={16} />
                    Asset Restrictions
                  </h3>
                  <p className="sc-card-desc">
                    Click any instrument to block or allow Telegram broadcasts (<span className="sc-inline-metric">{config.blockedAssets.length}</span> currently restricted).
                  </p>
                </div>
                <div className="sc-card-actions">
                  <button
                    type="button"
                    className="sc-btn sc-btn--sm"
                    disabled={saving}
                    onClick={() =>
                      savePatch(
                        { blockedAssets: ['AUD/USD', 'EUR/GBP', 'ES', 'NQ', 'YM'] },
                        'Restricted historically negative 2-month assets (AUD/USD, EUR/GBP, ES, NQ, YM)'
                      )
                    }
                  >
                    Apply 2-Mo Weak Asset Filter
                  </button>
                  <button
                    type="button"
                    className="sc-btn sc-btn--ghost sc-btn--sm"
                    disabled={saving}
                    onClick={() => savePatch({ blockedAssets: [] }, 'All assets allowed on Telegram')}
                  >
                    Allow All Assets
                  </button>
                </div>
              </div>

              <div className="sc-asset-section">
                <div>
                  <div className="sc-asset-group-label">Forex Pairs</div>
                  <div className="sc-asset-chips">
                    {instruments.forex.map(sym => {
                      const blocked = config.blockedAssets.includes(sym.toUpperCase());
                      return (
                        <button
                          key={sym}
                          type="button"
                          disabled={saving}
                          aria-pressed={!blocked}
                          className={`sc-asset-chip ${blocked ? 'sc-asset-chip--blocked' : ''}`}
                          onClick={() => toggleAssetRestriction(sym)}
                        >
                          <span className="sc-chip-dot" />
                          <span>{sym}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <div className="sc-asset-group-label">Futures Contracts</div>
                  <div className="sc-asset-chips">
                    {instruments.futures.map(sym => {
                      const blocked = config.blockedAssets.includes(sym.toUpperCase());
                      return (
                        <button
                          key={sym}
                          type="button"
                          disabled={saving}
                          aria-pressed={!blocked}
                          className={`sc-asset-chip ${blocked ? 'sc-asset-chip--blocked' : ''}`}
                          onClick={() => toggleAssetRestriction(sym)}
                        >
                          <span className="sc-chip-dot" />
                          <span>{sym}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </section>
          )}

          {/* TAB 4: SCHEDULE & GUARDRAILS */}
          {activeTab === 'schedule_guardrails' && (
            <section className="sc-card">
              <div className="sc-card-head">
                <div>
                  <h3 className="sc-card-title">
                    <ConsoleIcon name="shield" size={16} />
                    Spread Hours, Cutoffs, Sessions &amp; Guardrails
                  </h3>
                  <p className="sc-card-desc">
                    All schedule rules evaluate in New York (ET). Spread blackout, Friday 12:00 PM ET cutoff, and runner-overlap protection are enabled by default.
                  </p>
                  <div className="sc-caption-note">
                    2-month baseline lift with default schedule guardrails: <span className="sc-inline-metric">+21.80R</span>.
                  </div>
                </div>
              </div>

              <div className="sc-grid-2">
                {/* Spread Hours */}
                <div className="sc-switch-row sc-switch-row--stack">
                  <div className="sc-switch-row-head">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">Block Spread / Rollover Hours</div>
                      <div className="sc-switch-desc">
                        Blocks new entries during daily rollover spreads · <span className="sc-inline-metric">2mo: +11.8R</span>
                      </div>
                    </div>
                    <PillSwitch
                      checked={config.schedule.blockSpreadHours}
                      disabled={saving}
                      label="Block Spread Hours"
                      onChange={v => savePatch({ schedule: { ...config.schedule, blockSpreadHours: v } })}
                    />
                  </div>
                  <div className="sc-inline-controls">
                    <label className="sc-inline-label" htmlFor="sc-spread-start">From ET</label>
                    <input
                      id="sc-spread-start"
                      type="time"
                      className="sc-time-input"
                      value={config.schedule.spreadStartET}
                      onChange={e => savePatch({ schedule: { ...config.schedule, spreadStartET: e.target.value } })}
                    />
                    <label className="sc-inline-label" htmlFor="sc-spread-end">To ET</label>
                    <input
                      id="sc-spread-end"
                      type="time"
                      className="sc-time-input"
                      value={config.schedule.spreadEndET}
                      onChange={e => savePatch({ schedule: { ...config.schedule, spreadEndET: e.target.value } })}
                    />
                  </div>
                </div>

                {/* Friday Cutoff */}
                <div className="sc-switch-row sc-switch-row--stack">
                  <div className="sc-switch-row-head">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">Friday Order Cutoff</div>
                      <div className="sc-switch-desc">
                        Stops new Friday entries to avoid weekend gaps · <span className="sc-inline-metric">2mo: +5.0R</span>
                      </div>
                    </div>
                    <PillSwitch
                      checked={config.schedule.fridayCutoffEnabled}
                      disabled={saving}
                      label="Friday Cutoff"
                      onChange={v => savePatch({ schedule: { ...config.schedule, fridayCutoffEnabled: v } })}
                    />
                  </div>
                  <div className="sc-inline-controls">
                    <label className="sc-inline-label" htmlFor="sc-friday-cutoff">Cutoff Time (ET)</label>
                    <input
                      id="sc-friday-cutoff"
                      type="time"
                      className="sc-time-input"
                      value={config.schedule.fridayCutoffTimeET}
                      onChange={e => savePatch({ schedule: { ...config.schedule, fridayCutoffTimeET: e.target.value } })}
                    />
                  </div>
                </div>

                {/* Daily Cutoff */}
                <div className="sc-switch-row sc-switch-row--stack">
                  <div className="sc-switch-row-head">
                    <div className="sc-switch-label-wrap">
                      <div className="sc-switch-title">Daily Order Cutoff (until 20:00 ET)</div>
                      <div className="sc-switch-desc">Optional daily stop time for new orders before Asia open.</div>
                    </div>
                    <PillSwitch
                      checked={config.schedule.dailyCutoffEnabled}
                      disabled={saving}
                      label="Daily Cutoff"
                      onChange={v => savePatch({ schedule: { ...config.schedule, dailyCutoffEnabled: v } })}
                    />
                  </div>
                  <div className="sc-inline-controls">
                    <label className="sc-inline-label" htmlFor="sc-daily-cutoff">Stop After (ET)</label>
                    <input
                      id="sc-daily-cutoff"
                      type="time"
                      className="sc-time-input"
                      value={config.schedule.dailyCutoffTimeET}
                      onChange={e => savePatch({ schedule: { ...config.schedule, dailyCutoffTimeET: e.target.value } })}
                    />
                  </div>
                </div>

                {/* Block Runner Overlap */}
                <div className="sc-switch-row">
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">Block Runner Overlap</div>
                    <div className="sc-switch-desc">
                      Never send a second signal on the same symbol while an open trade is live · <span className="sc-inline-metric">2mo: +5.0R</span>
                    </div>
                  </div>
                  <PillSwitch
                    checked={config.guardrails.blockRunnerOverlap}
                    disabled={saving}
                    label="Block Runner Overlap"
                    onChange={v => savePatch({ guardrails: { ...config.guardrails, blockRunnerOverlap: v } })}
                  />
                </div>

                {/* Friday Futures All-Day Block */}
                <div className="sc-switch-row">
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">Block Friday Futures (All Day)</div>
                    <div className="sc-switch-desc">
                      Mutes Friday Futures entries · <span className="sc-inline-metric">2mo: 5W/17L (-9.0R)</span>
                    </div>
                  </div>
                  <PillSwitch
                    checked={config.schedule.blockFridayFutures}
                    disabled={saving}
                    label="Block Friday Futures"
                    onChange={v => savePatch({ schedule: { ...config.schedule, blockFridayFutures: v } })}
                  />
                </div>

                {/* Sunday Open Block */}
                <div className="sc-switch-row">
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">Block Sunday Evening Open</div>
                    <div className="sc-switch-desc">
                      Skips Sunday 20:00–23:59 ET thin open liquidity · <span className="sc-inline-metric">2mo: -3.0R</span>
                    </div>
                  </div>
                  <PillSwitch
                    checked={config.schedule.blockSundayOpen}
                    disabled={saving}
                    label="Block Sunday Open"
                    onChange={v => savePatch({ schedule: { ...config.schedule, blockSundayOpen: v } })}
                  />
                </div>
              </div>

              {/* Session Chips & Min Conviction */}
              <div className="sc-grid-2 sc-grid-2--spaced">
                <div className="sc-switch-row sc-switch-row--stack">
                  <div className="sc-switch-title">Allowed Killzone Sessions</div>
                  <div className="sc-asset-chips">
                    {([
                      { k: 'asia' as const, label: 'Asia (20–02 ET)' },
                      { k: 'london' as const, label: 'London (02–08 ET)' },
                      { k: 'ny_am' as const, label: 'NY AM (08–14 ET)' },
                      { k: 'ny_pm' as const, label: 'NY PM (14–20 ET)' }
                    ]).map(s => {
                      const on = config.allowedSessions[s.k];
                      return (
                        <button
                          key={s.k}
                          type="button"
                          disabled={saving}
                          aria-pressed={on}
                          className={`sc-asset-chip ${!on ? 'sc-asset-chip--blocked' : ''}`}
                          onClick={() =>
                            savePatch({
                              allowedSessions: { ...config.allowedSessions, [s.k]: !on }
                            })
                          }
                        >
                          <span className="sc-chip-dot" />
                          <span>{s.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="sc-switch-row sc-switch-row--stack">
                  <div className="sc-switch-row-head">
                    <label className="sc-switch-title" htmlFor="sc-min-conviction">
                      Minimum Conviction Score
                    </label>
                    <span className="sc-conviction-val">
                      {config.minConvictionScore === 0 ? 'Any (0%)' : `≥ ${config.minConvictionScore}%`}
                    </span>
                  </div>
                  <input
                    id="sc-min-conviction"
                    type="range"
                    min={0}
                    max={98}
                    step={5}
                    value={config.minConvictionScore}
                    onChange={e => savePatch({ minConvictionScore: Number(e.target.value) })}
                    className="sc-range"
                  />
                </div>
              </div>

              {/* Optional Secondary Guardrails */}
              <div className="sc-grid-2 sc-grid-2--spaced">
                <div className="sc-switch-row">
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">Daily Cap Per Asset</div>
                    <div className="sc-switch-desc">
                      Optional cap (max <span className="sc-inline-metric">{config.guardrails.dailyCapMaxPerAsset}</span> signals/asset/day).
                    </div>
                  </div>
                  <div className="sc-inline-controls">
                    <input
                      type="number"
                      aria-label="Max daily signals per asset"
                      min={1}
                      max={20}
                      className="sc-num-input sc-num-input--compact"
                      value={config.guardrails.dailyCapMaxPerAsset}
                      onChange={e =>
                        savePatch({
                          guardrails: { ...config.guardrails, dailyCapMaxPerAsset: Number(e.target.value) || 2 }
                        })
                      }
                    />
                    <PillSwitch
                      checked={config.guardrails.dailyCapEnabled}
                      disabled={saving}
                      label="Daily Cap Per Asset"
                      onChange={v => savePatch({ guardrails: { ...config.guardrails, dailyCapEnabled: v } })}
                    />
                  </div>
                </div>

                <div className="sc-switch-row sc-switch-row--stack">
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">Optional Risk Halts</div>
                    <div className="sc-switch-desc">Off by default — both lowered net R in 2-month Forex data.</div>
                  </div>
                  <div className="sc-sub-switch-list">
                    <div className="sc-mini-switch-row">
                      <div>
                        <div className="sc-mini-switch-name">2-Loss Daily Halt</div>
                        <div className="sc-mini-switch-hint">Pause new sends after consecutive stop-outs</div>
                      </div>
                      <PillSwitch
                        checked={config.guardrails.consecutiveLossHaltEnabled}
                        disabled={saving}
                        label="2-Loss Daily Halt"
                        onChange={v =>
                          savePatch({
                            guardrails: { ...config.guardrails, consecutiveLossHaltEnabled: v }
                          })
                        }
                      />
                    </div>
                    <div className="sc-mini-switch-row">
                      <div>
                        <div className="sc-mini-switch-name">USD Correlation Guard</div>
                        <div className="sc-mini-switch-hint">Block overlapping same-direction USD exposure</div>
                      </div>
                      <PillSwitch
                        checked={config.guardrails.dollarCorrelationGuard}
                        disabled={saving}
                        label="USD Correlation Guard"
                        onChange={v =>
                          savePatch({
                            guardrails: { ...config.guardrails, dollarCorrelationGuard: v }
                          })
                        }
                      />
                    </div>
                  </div>
                </div>
              </div>
            </section>
          )}
        </div>

        {/* ── RIGHT RAIL: LIVE TELEGRAM PREVIEW + DISPATCH LOG ──────────────── */}
        <aside className="sc-rail">
          <div className="sc-telegram-preview">
            <div className="sc-preview-head">
              <div>
                <div className="sc-preview-title">
                  <ConsoleIcon name="signals" size={15} />
                  Live Telegram Preview
                </div>
                <div className="sc-preview-sub">Exact wording sent to your receiving signal service</div>
              </div>
              <button
                type="button"
                className="sc-btn sc-btn--primary sc-btn--sm"
                disabled={testSending}
                onClick={handleSendTest}
              >
                {testSending ? 'Sending…' : 'Send Test'}
              </button>
            </div>

            <div className="sc-preview-selectors">
              <div className="sc-segmented">
                <button
                  type="button"
                  className={`sc-seg-btn ${previewSource === 'efractal' ? 'sc-seg-btn--active' : ''}`}
                  onClick={() => setPreviewSource('efractal')}
                >
                  EFractal
                </button>
                <button
                  type="button"
                  className={`sc-seg-btn ${previewSource === 'snd' ? 'sc-seg-btn--active' : ''}`}
                  onClick={() => setPreviewSource('snd')}
                >
                  SND
                </button>
              </div>
              <div className="sc-segmented">
                <button
                  type="button"
                  className={`sc-seg-btn ${previewMarket === 'forex' ? 'sc-seg-btn--active' : ''}`}
                  onClick={() => setPreviewMarket('forex')}
                >
                  Forex
                </button>
                <button
                  type="button"
                  className={`sc-seg-btn ${previewMarket === 'futures' ? 'sc-seg-btn--active' : ''}`}
                  onClick={() => setPreviewMarket('futures')}
                >
                  Futures
                </button>
              </div>
            </div>

            <div className="sc-segmented sc-segmented--wrap">
              {([
                { k: 'signal' as const, l: 'SIGNAL' },
                { k: 'tp1Manage' as const, l: 'TP1' },
                { k: 'tp2Manage' as const, l: 'TP2' },
                { k: 'beManage' as const, l: '+1R BE' },
                { k: 'slStatus' as const, l: 'SL' },
                { k: 'beStatus' as const, l: 'BE Exit' }
              ]).map(tab => (
                <button
                  key={tab.k}
                  type="button"
                  className={`sc-seg-btn sc-seg-btn--compact ${previewType === tab.k ? 'sc-seg-btn--active' : ''}`}
                  onClick={() => setPreviewType(tab.k)}
                >
                  {tab.l}
                </button>
              ))}
            </div>

            <div className="sc-telegram-bubble">
              {renderTelegramFormatted(currentPreviewText)}
            </div>
          </div>

          {/* LIVE AUDIT LOG */}
          <div className="sc-card sc-card--compact">
            <div className="sc-audit-head">
              <div className="sc-audit-title">
                <ConsoleIcon name="file-text" size={15} />
                Dispatch &amp; Filter Log
              </div>
              <div className="sc-segmented">
                {(['ALL', 'SENT', 'SUPPRESSED'] as const).map(f => (
                  <button
                    key={f}
                    type="button"
                    className={`sc-seg-btn sc-seg-btn--compact ${auditFilter === f ? 'sc-seg-btn--active' : ''}`}
                    onClick={() => setAuditFilter(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="sc-audit-list">
              {filteredAudit.length === 0 ? (
                <div className="sc-audit-empty">
                  No Telegram dispatch events recorded yet. Every sent or filtered signal will appear here with its exact rule verdict.
                </div>
              ) : (
                filteredAudit.map(entry => (
                  <div key={entry.id} className="sc-audit-item">
                    <div className="sc-audit-top">
                      <span>
                        <span className="sc-mono">{entry.instrument || 'SYSTEM'}</span> · {entry.event_type} (
                        {entry.source === 'elite_fractal' ? 'EFractal' : 'SND'})
                      </span>
                      <span
                        className={`sc-pill-tag ${
                          entry.decision === 'SENT'
                            ? 'sc-pill-tag--green'
                            : entry.decision === 'SUPPRESSED'
                              ? 'sc-pill-tag--amber'
                              : 'sc-pill-tag--rose'
                        }`}
                      >
                        {entry.decision}
                      </span>
                    </div>
                    <div className="sc-audit-reason">{entry.reason}</div>
                    <div className="sc-audit-meta">
                      {entry.trade_id ? `${entry.trade_id} · ` : ''}
                      {new Date(entry.created_at).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
};
