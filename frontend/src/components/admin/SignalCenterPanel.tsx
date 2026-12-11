import React, { useEffect, useState, useCallback } from 'react';
import { API_BASE } from '../../config';
import './SignalCenterPanel.css';

export type ActiveSignalSource = 'paused' | 'snd' | 'efractal' | 'both';
export type DirectionFilter = 'both' | 'long_only' | 'short_only';
export type TakeProfitMode = 'full_close_2r' | 'scale_80_20' | 'scale_50_50' | 'full_close_3r';
export type OrderFormatMode = 'native' | 'force_market' | 'force_limit';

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
            return <em key={ti} style={{ color: '#94a3b8' }}>{tok.slice(3, -4)}</em>;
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
        <div style={{ padding: '48px 20px', textAlign: 'center', color: '#94a3b8' }}>
          Loading Signal Center control room…
        </div>
      </div>
    );
  }

  const previewKey = `${previewSource}${previewMarket === 'forex' ? 'Forex' : 'Futures'}`;
  const currentPreviewText = previews[previewKey]?.[previewType] || '';

  const filteredAudit = auditEntries.filter(e => auditFilter === 'ALL' || e.decision === auditFilter);

  const sourceBannerCopy: Record<ActiveSignalSource, { pill: string; title: string; sub: string; tone: string }> = {
    paused: {
      pill: 'PAUSED — BROADCAST OFF',
      title: 'No signals are being sent to Telegram',
      sub: 'Everything is safely muted. Choose SND, EFractal, or Both below whenever you are ready to go live.',
      tone: 'paused'
    },
    snd: {
      pill: 'LIVE: SND SIGNALS',
      title: 'Broadcasting SND Signals to Telegram',
      sub: 'Sending SND LIMIT setups in the classic SND FOREX / SND FUTURES format. EFractal is muted.',
      tone: 'snd'
    },
    efractal: {
      pill: 'LIVE: EFractal SIGNALS',
      title: 'Broadcasting EFractal Signals to Telegram',
      sub: 'Sending 4-Timeframe EFractal MARKET setups using identical SIGNAL / MANAGE / STATUS designations.',
      tone: 'efractal'
    },
    both: {
      pill: 'LIVE: SND + EFractal',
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

  return (
    <div className="sc-shell">
      {toast && (
        <div className={`sc-toast ${toast.type === 'ok' ? 'sc-toast--ok' : 'sc-toast--warn'}`} role="status">
          <span>{toast.type === 'ok' ? '✓ ' : '⚠ '} {toast.text}</span>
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
              Exit Rule: <strong>{tpLabel}</strong>
            </span>
            <span className="sc-meta-chip">
              +1R BE: <strong>{config.efractalBreakevenAt1R || config.sndBreakevenAt1R ? 'ON' : 'OFF'}</strong>
            </span>
            <span className="sc-meta-chip">
              In-Flight Trades: <strong>{inFlight.total}</strong>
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
              className="sc-btn"
              style={{ borderColor: 'rgba(244,63,94,0.5)', color: '#fda4af' }}
              disabled={saving}
              onClick={() => savePatch({ activeSource: 'paused' }, 'Telegram broadcast PAUSED')}
            >
              ⏸ Pause All Sending
            </button>
          )}
          <button type="button" className="sc-btn sc-btn--ghost" onClick={fetchAll} disabled={saving}>
            ↻ Refresh
          </button>
        </div>
      </div>

      {/* ── MAIN 2-COLUMN WORKSPACE ────────────────────────────────────────── */}
      <div className="sc-layout">
        <div className="sc-main">

          {/* STEP 1: MASTER SOURCE SWITCHER */}
          <section className="sc-card">
            <div className="sc-card-head">
              <div>
                <h3 className="sc-card-title">
                  <span className="sc-step-badge">1</span>
                  Broadcast Source Switcher
                </h3>
                <p className="sc-card-desc">
                  Choose which signal engine sends to Telegram. Zero mention of &ldquo;Manna&rdquo; appears in any Telegram message.
                </p>
              </div>
              <span className="sc-pill-tag sc-pill-tag--green">Sentinel V2 Disabled Sitewide</span>
            </div>

            <div className="sc-source-grid">
              {([
                {
                  id: 'paused' as ActiveSignalSource,
                  icon: '⏸️',
                  name: 'Paused (OFF)',
                  sub: 'Send zero new signals until you switch a source ON.'
                },
                {
                  id: 'efractal' as ActiveSignalSource,
                  icon: '🔮',
                  name: 'EFractal Signals',
                  sub: '4-TF Fractal Alignment · BUY/SELL MARKET · EFractal header.'
                },
                {
                  id: 'snd' as ActiveSignalSource,
                  icon: '⚡',
                  name: 'SND Signals',
                  sub: 'Classic SND Limit setups · SND FOREX / SND FUTURES header.'
                },
                {
                  id: 'both' as ActiveSignalSource,
                  icon: '🔀',
                  name: 'Both Active',
                  sub: 'Send both SND & EFractal streams simultaneously.'
                }
              ]).map(opt => {
                const selected = config.activeSource === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={saving}
                    onClick={() => savePatch({ activeSource: opt.id }, `Active Telegram source set to ${opt.name}`)}
                    className={`sc-source-card ${selected ? `sc-source-card--selected-${opt.id}` : ''}`}
                  >
                    <div className="sc-source-top">
                      <span className="sc-source-icon">{opt.icon}</span>
                      <span
                        className={`sc-source-state ${
                          selected
                            ? opt.id === 'paused'
                              ? 'sc-source-state--paused'
                              : 'sc-source-state--active'
                            : ''
                        }`}
                      >
                        {selected ? (opt.id === 'paused' ? 'PAUSED' : 'LIVE') : 'OFF'}
                      </span>
                    </div>
                    <div className="sc-source-name">{opt.name}</div>
                    <div className="sc-source-sub">{opt.sub}</div>
                  </button>
                );
              })}
            </div>

            <div className="sc-grid-2" style={{ marginTop: '14px' }}>
              <div className="sc-switch-row">
                <div className="sc-switch-label-wrap">
                  <div className="sc-switch-title">
                    In-Flight Handoff Protection
                    <span className="sc-pill-tag sc-pill-tag--blue">Recommended</span>
                  </div>
                  <div className="sc-switch-desc">
                    When you switch sources, keep sending TP / SL / BE updates for trades already open in Telegram ({inFlight.total} open).
                  </div>
                </div>
                <PillSwitch
                  checked={config.preserveInFlightLifecycle}
                  disabled={saving}
                  label="In-Flight Handoff Protection"
                  onChange={v => savePatch({ preserveInFlightLifecycle: v })}
                />
              </div>

              <div className="sc-switch-row">
                <div className="sc-switch-label-wrap">
                  <div className="sc-switch-title">SND Sub-Strategies</div>
                  <div className="sc-switch-desc">
                    SND Engine ({config.sndStrategies.manna_snd ? 'ON' : 'OFF'}) · Sentinel V2 ({config.sndStrategies.sentinel_v2 ? 'ON' : 'OFF — disabled sitewide'})
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="sc-btn"
                    style={{
                      padding: '5px 10px',
                      fontSize: '0.72rem',
                      borderColor: config.sndStrategies.manna_snd ? '#10b981' : undefined,
                      color: config.sndStrategies.manna_snd ? '#34d399' : '#94a3b8'
                    }}
                    disabled={saving}
                    onClick={() =>
                      savePatch({
                        sndStrategies: { ...config.sndStrategies, manna_snd: !config.sndStrategies.manna_snd }
                      })
                    }
                  >
                    SND: {config.sndStrategies.manna_snd ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    className="sc-btn"
                    style={{
                      padding: '5px 10px',
                      fontSize: '0.72rem',
                      borderColor: config.sndStrategies.sentinel_v2 ? '#10b981' : undefined,
                      color: config.sndStrategies.sentinel_v2 ? '#34d399' : '#94a3b8'
                    }}
                    disabled={saving}
                    onClick={() =>
                      savePatch({
                        sndStrategies: { ...config.sndStrategies, sentinel_v2: !config.sndStrategies.sentinel_v2 }
                      })
                    }
                  >
                    Sentinel V2: {config.sndStrategies.sentinel_v2 ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </div>
          </section>

          {/* STEP 2: SEPARATE MARKETS & DIRECTION */}
          <section className="sc-card">
            <div className="sc-card-head">
              <div>
                <h3 className="sc-card-title">
                  <span className="sc-step-badge">2</span>
                  Markets &amp; Direction Controls
                </h3>
                <p className="sc-card-desc">
                  Turn Forex and Futures ON/OFF independently and optionally restrict direction per market (in 2-month data, Futures Shorts made +51.0R while Futures Longs lost -33.0R).
                </p>
              </div>
            </div>

            <div className="sc-grid-2">
              {(['forex', 'futures'] as const).map(mkt => {
                const isOn = config.markets[mkt];
                const dir = config.directionByMarket[mkt];
                return (
                  <div key={mkt} className={`sc-market-box ${isOn ? 'sc-market-box--on' : 'sc-market-box--off'}`}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: '0.96rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span>{mkt === 'forex' ? '💱' : '📈'}</span>
                          <span>{mkt === 'forex' ? 'Forex Market' : 'Futures Market'}</span>
                          <span className={`sc-pill-tag ${isOn ? 'sc-pill-tag--green' : 'sc-pill-tag--rose'}`}>
                            {isOn ? 'ACTIVE' : 'MUTED'}
                          </span>
                        </div>
                        <div className="sc-switch-desc" style={{ marginTop: '3px' }}>
                          {mkt === 'forex' ? '8 Major & JPY FX Pairs' : 'CME Indices, Metals & Energy'}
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
                      <div style={{ fontSize: '0.72rem', color: '#94a3b8', fontWeight: 700, marginBottom: '6px' }}>
                        Direction Filter
                      </div>
                      <div className="sc-segmented" style={{ width: '100%' }}>
                        {([
                          { v: 'both' as DirectionFilter, l: 'Both (Buy + Sell)' },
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

          {/* STEP 3: EXIT / TAKE-PROFIT PLAN & BREAKEVEN */}
          <section className="sc-card">
            <div className="sc-card-head">
              <div>
                <h3 className="sc-card-title">
                  <span className="sc-step-badge">3</span>
                  Take-Profit Exit Plan &amp; Breakeven Rules
                </h3>
                <p className="sc-card-desc">
                  Default is <strong>100% Full Close at TP1 (+2.0R)</strong> with <strong>+1.0R Breakeven OFF</strong>. Other take-profit modes are available below and stay OFF unless selected.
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
                    onClick={() => handleSelectTpMode(plan.id)}
                    className={`sc-tp-card ${active ? 'sc-tp-card--active' : ''}`}
                  >
                    <div className="sc-tp-card-head">
                      <span className="sc-tp-title">{plan.title}</span>
                      <span className={`sc-pill-tag ${active ? 'sc-pill-tag--green' : ''}`} style={!active ? { background: 'rgba(148,163,184,0.12)', color: '#94a3b8' } : undefined}>
                        {active ? 'ACTIVE' : 'OFF'}
                      </span>
                    </div>
                    <div className="sc-tp-desc">{plan.desc}</div>
                  </button>
                );
              })}
            </div>

            <div className="sc-grid-2" style={{ marginTop: '14px' }}>
              <div className="sc-switch-row">
                <div className="sc-switch-label-wrap">
                  <div className="sc-switch-title">
                    EFractal Move to BE at +1.0R
                    <span className={`sc-pill-tag ${config.efractalBreakevenAt1R ? 'sc-pill-tag--green' : 'sc-pill-tag--amber'}`}>
                      {config.efractalBreakevenAt1R ? 'ON' : 'OFF (Native)'}
                    </span>
                  </div>
                  <div className="sc-switch-desc">
                    Off by default (keeps native EFractal behavior without premature +1R BE stops).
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
                  <div className="sc-switch-title">
                    SND Move to BE at +1.0R
                    <span className={`sc-pill-tag ${config.sndBreakevenAt1R ? 'sc-pill-tag--green' : 'sc-pill-tag--amber'}`}>
                      {config.sndBreakevenAt1R ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className="sc-switch-desc">
                    Off by default. Turn ON if you want SND trades to send +1.0R Move Stop to BE alerts.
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

            <div className="sc-grid-2" style={{ marginTop: '12px' }}>
              <div className="sc-switch-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}>
                <div className="sc-switch-title">Order Execution Label (Copier Format)</div>
                <div className="sc-segmented">
                  {([
                    { v: 'native' as OrderFormatMode, l: 'Native (EF=MARKET, SND=LIMIT)' },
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

          {/* STEP 4: MESSAGE GROUPS & INDIVIDUAL STATUS TOGGLES */}
          <section className="sc-card">
            <div className="sc-card-head">
              <div>
                <h3 className="sc-card-title">
                  <span className="sc-step-badge">4</span>
                  Message Groups &amp; Individual Status Toggles
                </h3>
                <p className="sc-card-desc">
                  Turn off an entire message group (like all <strong>SIGNAL</strong> or all <strong>MANAGE</strong> messages) with one switch, or fine-tune individual statuses inside each group.
                </p>
              </div>
            </div>

            <div className="sc-groups-grid">
              {/* SIGNAL GROUP */}
              <div className={`sc-group-panel ${!config.groups.signal ? 'sc-group-panel--off' : ''}`}>
                <div className="sc-group-header">
                  <div className="sc-group-title">
                    <span>🟡</span>
                    <span>SIGNAL Group</span>
                    <span className={`sc-pill-tag ${config.groups.signal ? 'sc-pill-tag--green' : 'sc-pill-tag--rose'}`}>
                      {config.groups.signal ? 'ON' : 'GROUP OFF'}
                    </span>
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
                    <span>🛡️</span>
                    <span>MANAGE Group</span>
                    <span className={`sc-pill-tag ${config.groups.manage ? 'sc-pill-tag--green' : 'sc-pill-tag--rose'}`}>
                      {config.groups.manage ? 'ON' : 'GROUP OFF'}
                    </span>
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
                    { k: 'tp2Hit' as const, title: 'TP2 Hit (+3.0R)', desc: 'Runner close alert (OFF in 100% @ 2R mode)' },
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
                    <span>⚡</span>
                    <span>STATUS Group</span>
                    <span className={`sc-pill-tag ${config.groups.status ? 'sc-pill-tag--green' : 'sc-pill-tag--rose'}`}>
                      {config.groups.status ? 'ON' : 'GROUP OFF'}
                    </span>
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
                    <span>📋</span>
                    <span>REPORTS Group</span>
                    <span className={`sc-pill-tag ${config.groups.report ? 'sc-pill-tag--green' : 'sc-pill-tag--rose'}`}>
                      {config.groups.report ? 'ON' : 'GROUP OFF'}
                    </span>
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

          {/* STEP 5: ASSET RESTRICTIONS */}
          <section className="sc-card">
            <div className="sc-card-head">
              <div>
                <h3 className="sc-card-title">
                  <span className="sc-step-badge">5</span>
                  Asset Restrictions (Click Any Asset to Block or Allow)
                </h3>
                <p className="sc-card-desc">
                  Green assets send to Telegram. Red crossed-out assets are restricted ({config.blockedAssets.length} currently blocked).
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="sc-btn"
                  style={{ fontSize: '0.73rem', padding: '6px 10px' }}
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
                  className="sc-btn sc-btn--ghost"
                  style={{ fontSize: '0.73rem', padding: '6px 10px' }}
                  disabled={saving}
                  onClick={() => savePatch({ blockedAssets: [] }, 'All assets allowed on Telegram')}
                >
                  Allow All Assets
                </button>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#94a3b8', marginBottom: '8px' }}>
                  FOREX PAIRS
                </div>
                <div className="sc-asset-chips">
                  {instruments.forex.map(sym => {
                    const blocked = config.blockedAssets.includes(sym.toUpperCase());
                    return (
                      <button
                        key={sym}
                        type="button"
                        disabled={saving}
                        className={`sc-asset-chip ${blocked ? 'sc-asset-chip--blocked' : ''}`}
                        onClick={() => toggleAssetRestriction(sym)}
                      >
                        <span>{blocked ? '⛔' : '✓'}</span>
                        <span>{sym}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.74rem', fontWeight: 700, color: '#94a3b8', marginBottom: '8px' }}>
                  FUTURES CONTRACTS
                </div>
                <div className="sc-asset-chips">
                  {instruments.futures.map(sym => {
                    const blocked = config.blockedAssets.includes(sym.toUpperCase());
                    return (
                      <button
                        key={sym}
                        type="button"
                        disabled={saving}
                        className={`sc-asset-chip ${blocked ? 'sc-asset-chip--blocked' : ''}`}
                        onClick={() => toggleAssetRestriction(sym)}
                      >
                        <span>{blocked ? '⛔' : '✓'}</span>
                        <span>{sym}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {/* STEP 6: SCHEDULE CUTOFFS, SESSIONS & GUARDRAILS */}
          <section className="sc-card">
            <div className="sc-card-head">
              <div>
                <h3 className="sc-card-title">
                  <span className="sc-step-badge">6</span>
                  Spread Hours, Cutoffs, Sessions &amp; Guardrails
                </h3>
                <p className="sc-card-desc">
                  All times in <strong>New York (ET)</strong>. Spread-hour blackout, Friday 12:00 PM ET cutoff, and runner-overlap blocking are enabled by default based on your proven 2-month data (+21.80R lift).
                </p>
              </div>
            </div>

            <div className="sc-grid-2">
              {/* Spread Hours */}
              <div className="sc-switch-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">
                      Block Spread / Rollover Hours
                      <span className="sc-pill-tag sc-pill-tag--green">+11.8R in 2mo</span>
                    </div>
                    <div className="sc-switch-desc">Blocks new entries during daily bank rollover / wide spreads.</div>
                  </div>
                  <PillSwitch
                    checked={config.schedule.blockSpreadHours}
                    disabled={saving}
                    label="Block Spread Hours"
                    onChange={v => savePatch({ schedule: { ...config.schedule, blockSpreadHours: v } })}
                  />
                </div>
                <div className="sc-inline-controls">
                  <label style={{ fontSize: '0.73rem', color: '#94a3b8' }}>From ET:</label>
                  <input
                    type="time"
                    className="sc-time-input"
                    value={config.schedule.spreadStartET}
                    onChange={e => savePatch({ schedule: { ...config.schedule, spreadStartET: e.target.value } })}
                  />
                  <label style={{ fontSize: '0.73rem', color: '#94a3b8' }}>To ET:</label>
                  <input
                    type="time"
                    className="sc-time-input"
                    value={config.schedule.spreadEndET}
                    onChange={e => savePatch({ schedule: { ...config.schedule, spreadEndET: e.target.value } })}
                  />
                </div>
              </div>

              {/* Friday Cutoff */}
              <div className="sc-switch-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <div className="sc-switch-label-wrap">
                    <div className="sc-switch-title">
                      Friday Order Cutoff
                      <span className="sc-pill-tag sc-pill-tag--green">+5.0R in 2mo</span>
                    </div>
                    <div className="sc-switch-desc">Stops new Friday trades after cutoff time (avoids weekend risk).</div>
                  </div>
                  <PillSwitch
                    checked={config.schedule.fridayCutoffEnabled}
                    disabled={saving}
                    label="Friday Cutoff"
                    onChange={v => savePatch({ schedule: { ...config.schedule, fridayCutoffEnabled: v } })}
                  />
                </div>
                <div className="sc-inline-controls">
                  <label style={{ fontSize: '0.73rem', color: '#94a3b8' }}>Cutoff Time (ET):</label>
                  <input
                    type="time"
                    className="sc-time-input"
                    value={config.schedule.fridayCutoffTimeET}
                    onChange={e => savePatch({ schedule: { ...config.schedule, fridayCutoffTimeET: e.target.value } })}
                  />
                </div>
              </div>

              {/* Daily Cutoff */}
              <div className="sc-switch-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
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
                  <label style={{ fontSize: '0.73rem', color: '#94a3b8' }}>Stop After (ET):</label>
                  <input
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
                  <div className="sc-switch-title">
                    Block Runner Overlap
                    <span className="sc-pill-tag sc-pill-tag--green">+5.0R in 2mo</span>
                  </div>
                  <div className="sc-switch-desc">Never send a 2nd signal on the same symbol while an open Telegram trade is still live.</div>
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
                  <div className="sc-switch-title">
                    Block Friday Futures (All Day)
                    <span className="sc-pill-tag sc-pill-tag--violet">+9.0R in 2mo</span>
                  </div>
                  <div className="sc-switch-desc">Futures went 5W / 17L (-9.0R) on Fridays across the last 2 months.</div>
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
                  <div className="sc-switch-desc">Skips Sunday 20:00–23:59 ET thin open liquidity (-3.0R combined in 2mo).</div>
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
            <div className="sc-grid-2" style={{ marginTop: '14px' }}>
              <div className="sc-switch-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}>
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
                        className={`sc-asset-chip ${!on ? 'sc-asset-chip--blocked' : ''}`}
                        onClick={() =>
                          savePatch({
                            allowedSessions: { ...config.allowedSessions, [s.k]: !on }
                          })
                        }
                      >
                        <span>{on ? '✓' : '⛔'}</span>
                        <span>{s.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="sc-switch-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span className="sc-switch-title">Minimum Conviction Score</span>
                  <strong style={{ color: '#38bdf8', fontSize: '0.88rem' }}>
                    {config.minConvictionScore === 0 ? 'Any (0%)' : `≥ ${config.minConvictionScore}%`}
                  </strong>
                </div>
                <input
                  type="range"
                  min={0}
                  max={98}
                  step={5}
                  value={config.minConvictionScore}
                  onChange={e => savePatch({ minConvictionScore: Number(e.target.value) })}
                  style={{ width: '100%', accentColor: '#38bdf8' }}
                />
              </div>
            </div>

            {/* Optional Secondary Guardrails */}
            <div className="sc-grid-2" style={{ marginTop: '12px' }}>
              <div className="sc-switch-row">
                <div className="sc-switch-label-wrap">
                  <div className="sc-switch-title">Daily Cap Per Asset</div>
                  <div className="sc-switch-desc">Optional cap (max {config.guardrails.dailyCapMaxPerAsset} signals/asset/day).</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    className="sc-num-input"
                    style={{ width: '54px' }}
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

              <div className="sc-switch-row">
                <div className="sc-switch-label-wrap">
                  <div className="sc-switch-title">2-Loss Daily Halt &amp; USD Guard</div>
                  <div className="sc-switch-desc">Off by default (both lowered net R on 2-mo Forex data).</div>
                </div>
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    type="button"
                    className="sc-btn"
                    style={{ padding: '5px 9px', fontSize: '0.7rem', color: config.guardrails.consecutiveLossHaltEnabled ? '#34d399' : '#94a3b8' }}
                    onClick={() =>
                      savePatch({
                        guardrails: { ...config.guardrails, consecutiveLossHaltEnabled: !config.guardrails.consecutiveLossHaltEnabled }
                      })
                    }
                  >
                    2-Loss: {config.guardrails.consecutiveLossHaltEnabled ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    className="sc-btn"
                    style={{ padding: '5px 9px', fontSize: '0.7rem', color: config.guardrails.dollarCorrelationGuard ? '#34d399' : '#94a3b8' }}
                    onClick={() =>
                      savePatch({
                        guardrails: { ...config.guardrails, dollarCorrelationGuard: !config.guardrails.dollarCorrelationGuard }
                      })
                    }
                  >
                    USD Guard: {config.guardrails.dollarCorrelationGuard ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>

        {/* ── RIGHT RAIL: LIVE TELEGRAM PREVIEW + DISPATCH LOG ──────────────── */}
        <aside className="sc-rail">
          <div className="sc-telegram-preview">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <div>
                <div style={{ fontWeight: 800, fontSize: '0.95rem', color: '#f8fafc' }}>
                  📱 Live Telegram Preview
                </div>
                <div style={{ fontSize: '0.73rem', color: '#94a3b8' }}>
                  Exact wording sent to your receiving signal service
                </div>
              </div>
              <button
                type="button"
                className="sc-btn sc-btn--primary"
                style={{ padding: '6px 11px', fontSize: '0.74rem' }}
                disabled={testSending}
                onClick={handleSendTest}
              >
                {testSending ? 'Sending…' : 'Send Test'}
              </button>
            </div>

            <div style={{ display: 'flex', gap: '8px' }}>
              <div className="sc-segmented" style={{ flex: 1 }}>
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
              <div className="sc-segmented" style={{ flex: 1 }}>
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

            <div className="sc-segmented" style={{ width: '100%', flexWrap: 'wrap' }}>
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
                  className={`sc-seg-btn ${previewType === tab.k ? 'sc-seg-btn--active' : ''}`}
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
          <div className="sc-card" style={{ padding: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', gap: '8px' }}>
              <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>🧾 Dispatch &amp; Filter Log</div>
              <div className="sc-segmented">
                {(['ALL', 'SENT', 'SUPPRESSED'] as const).map(f => (
                  <button
                    key={f}
                    type="button"
                    className={`sc-seg-btn ${auditFilter === f ? 'sc-seg-btn--active' : ''}`}
                    style={{ padding: '4px 8px', fontSize: '0.68rem' }}
                    onClick={() => setAuditFilter(f)}
                  >
                    {f}
                  </button>
                ))}
              </div>
            </div>

            <div className="sc-audit-list">
              {filteredAudit.length === 0 ? (
                <div style={{ fontSize: '0.76rem', color: '#64748b', padding: '18px 8px', textAlign: 'center' }}>
                  No Telegram dispatch events recorded yet. Every sent or filtered signal will appear here with its exact rule verdict.
                </div>
              ) : (
                filteredAudit.map(entry => (
                  <div key={entry.id} className="sc-audit-item">
                    <div className="sc-audit-top">
                      <span>
                        {entry.instrument || 'SYSTEM'} · {entry.event_type} ({entry.source === 'elite_fractal' ? 'EFractal' : 'SND'})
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
                    <div style={{ fontSize: '0.66rem', color: '#64748b' }}>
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
