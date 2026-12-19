import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  getPresetsByMarket,
  type DailyLossType,
  type DrawdownType,
  type NewsRuleType,
  type PropAccountPlan,
  type PropFirmRuleSet,
  type PropMarket,
} from '../utils/propFirmPresets';
import {
  analyzeRiskLevels,
  runPropFirmSimulation,
  type DataSourceMode,
  type DateWindowMode,
  type PropSimConfig,
  type PropSimResult,
  type SimTradeInput,
  type StageMode,
  type UnaffordableMode,
} from '../utils/propFirmSimulator';
import './PropFirmSimulatorModal.css';

interface PropFirmSimulatorModalProps {
  outcomes: SimTradeInput[];
  initialMarket?: PropMarket;
  strategyLabel?: string;
  onClose: () => void;
}

function fmtUsd(v: number, showSign = false): string {
  const abs = Math.abs(v);
  const str = abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  if (showSign) return v > 0 ? `+$${str}` : v < 0 ? `-$${str}` : `$0`;
  return v < 0 ? `-$${str}` : `$${str}`;
}

export const PropFirmSimulatorModal: React.FC<PropFirmSimulatorModalProps> = ({
  outcomes,
  initialMarket = 'futures',
  strategyLabel = 'Elite Fractal',
  onClose,
}) => {
  const [market, setMarket] = useState<PropMarket>(initialMarket);
  const presets = useMemo(() => getPresetsByMarket(market), [market]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>(presets[0].id);

  const activePreset: PropFirmRuleSet =
    presets.find((p) => p.id === selectedPresetId) || presets[0];

  const getDefaultPlan = (p: PropFirmRuleSet): PropAccountPlan =>
    p.accounts.find((a) => a.accountSize === p.defaultAccountSize) || p.accounts[0];

  const [selectedPlanId, setSelectedPlanId] = useState<string>(getDefaultPlan(activePreset).id);
  const activePlan: PropAccountPlan =
    activePreset.accounts.find((a) => a.id === selectedPlanId) || getDefaultPlan(activePreset);
  const isCustomFirm = activePreset.id === 'futures_custom' || activePreset.id === 'forex_custom';

  const [stage, setStage] = useState<StageMode>('eval');
  const [accountSize, setAccountSize] = useState<number>(activePlan.accountSize);
  const [riskMode, setRiskMode] = useState<'usd' | 'pct'>('usd');
  const [riskInput, setRiskInput] = useState<number>(250);

  // Exact official dollar rule overrides (auto-filled when selecting a firm OR account size)
  const [profitTargetPct, setProfitTargetPct] = useState<number>(activePlan.profitTargetPct);
  const [profitTargetUsdOverride, setProfitTargetUsdOverride] = useState<number | undefined>(activePlan.profitTargetUsd);
  const [maxDrawdownPct, setMaxDrawdownPct] = useState<number>(activePlan.maxDrawdownPct);
  const [maxDrawdownUsdOverride, setMaxDrawdownUsdOverride] = useState<number | undefined>(activePlan.maxDrawdownUsd);
  const [drawdownType, setDrawdownType] = useState<DrawdownType>(activePlan.drawdownType);
  const [lockBufferUsd, setLockBufferUsd] = useState<number>(activePlan.lockTrailingAtInitialBufferUsd ?? 0);
  const [dailyLossPct, setDailyLossPct] = useState<number>(activePlan.dailyLossPct);
  const [dailyLossUsdOverride, setDailyLossUsdOverride] = useState<number | undefined>(activePlan.dailyLossUsd);
  const [dailyLossType, setDailyLossType] = useState<DailyLossType>(activePlan.dailyLossType);
  const getStageConsistency = (plan: PropAccountPlan, s: StageMode) =>
    s === 'funded' ? plan.consistencyMaxPctFunded : plan.consistencyMaxPctEval;

  const [consistencyMaxPct, setConsistencyMaxPct] = useState<number>(getStageConsistency(activePlan, 'eval'));
  const [maxContractsMicro, setMaxContractsMicro] = useState<number>(activePlan.maxContractsMicro ?? 50);
  const [requiresFlatten410, setRequiresFlatten410] = useState<boolean>(Boolean(activePlan.requiresDailyFlatten410));
  const [newsRule, setNewsRule] = useState<NewsRuleType>(activePlan.newsRuleEval);
  const [minTradingDays, setMinTradingDays] = useState<number>(activePlan.minTradingDays);

  // Reality controls
  const [unaffordableMode, setUnaffordableMode] = useState<UnaffordableMode>('skip');
  const [includeFeesAndSlippage, setIncludeFeesAndSlippage] = useState<boolean>(true);
  const [includeNewsSlippage, setIncludeNewsSlippage] = useState<boolean>(true);
  const [checkIntradayFloatingDip, setCheckIntradayFloatingDip] = useState<boolean>(true);
  const [dataSourceMode, setDataSourceMode] = useState<DataSourceMode>('verified');
  const [dateWindowMode, setDateWindowMode] = useState<DateWindowMode>('last_30d');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');

  const [ledgerFilter, setLedgerFilter] = useState<'all' | 'taken' | 'skipped' | 'news' | 'flat410' | 'audit'>('all');
  const [showDeepDive, setShowDeepDive] = useState<boolean>(false);
  const [runNonce, setRunNonce] = useState<number>(0);

  const hasRawAuditData = useMemo(
    () =>
      outcomes.some((o) => {
        if (!o.metadata) return false;
        if (typeof o.metadata === 'object') return Boolean((o.metadata as Record<string, any>).raw_pre_audit);
        return typeof o.metadata === 'string' && o.metadata.includes('raw_pre_audit');
      }),
    [outcomes]
  );
  const effectiveDataSource: DataSourceMode = hasRawAuditData ? dataSourceMode : 'verified';

  const applyPlan = (plan: PropAccountPlan, nextStage: StageMode = stage) => {
    setSelectedPlanId(plan.id);
    setAccountSize(plan.accountSize);
    setProfitTargetPct(nextStage === 'funded' ? 0 : plan.profitTargetPct);
    setProfitTargetUsdOverride(nextStage === 'funded' ? 0 : plan.profitTargetUsd);
    setMaxDrawdownPct(plan.maxDrawdownPct);
    setMaxDrawdownUsdOverride(plan.maxDrawdownUsd);
    setDrawdownType(plan.drawdownType);
    setLockBufferUsd(plan.lockTrailingAtInitialBufferUsd ?? 0);
    setDailyLossPct(plan.dailyLossPct);
    setDailyLossUsdOverride(plan.dailyLossUsd);
    setDailyLossType(plan.dailyLossType);
    setConsistencyMaxPct(getStageConsistency(plan, nextStage));
    setMaxContractsMicro(plan.maxContractsMicro ?? 50);
    setRequiresFlatten410(Boolean(plan.requiresDailyFlatten410));
    setNewsRule(nextStage === 'funded' ? plan.newsRuleFunded : plan.newsRuleEval);
    setMinTradingDays(plan.minTradingDays);
  };

  const applyPreset = (p: PropFirmRuleSet, nextStage: StageMode = stage) => {
    setSelectedPresetId(p.id);
    applyPlan(getDefaultPlan(p), nextStage);
  };

  const handleSwitchMarket = (nextMarket: PropMarket) => {
    if (nextMarket === market) return;
    setMarket(nextMarket);
    const list = getPresetsByMarket(nextMarket);
    applyPreset(list[0], stage);
  };

  const handleSwitchStage = (nextStage: StageMode) => {
    setStage(nextStage);
    setProfitTargetPct(nextStage === 'funded' ? 0 : activePlan.profitTargetPct);
    setProfitTargetUsdOverride(nextStage === 'funded' ? 0 : activePlan.profitTargetUsd);
    setConsistencyMaxPct(getStageConsistency(activePlan, nextStage));
    setNewsRule(nextStage === 'funded' ? activePlan.newsRuleFunded : activePlan.newsRuleEval);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const effectiveRiskUsd = riskMode === 'pct' ? (accountSize * riskInput) / 100 : riskInput;

  const baseSimConfig: PropSimConfig = useMemo(
    () => ({
      market,
      accountSize: Math.max(1000, accountSize || 50000),
      riskUsd: Math.max(1, effectiveRiskUsd || 100),
      stage,
      profitTargetPct: Math.max(0, profitTargetPct),
      maxDrawdownPct: Math.max(0.5, maxDrawdownPct),
      profitTargetUsdOverride,
      maxDrawdownUsdOverride,
      dailyLossUsdOverride,
      drawdownType,
      lockTrailingAtInitialBufferUsd: lockBufferUsd,
      dailyLossPct: Math.max(0, dailyLossPct),
      dailyLossType,
      consistencyMaxPct: Math.max(0, consistencyMaxPct),
      maxContractsMicro: Math.max(0, maxContractsMicro),
      requiresDailyFlatten410: market === 'futures' && requiresFlatten410,
      newsRule,
      unaffordableMode,
      includeFeesAndSlippage,
      includeNewsSlippage,
      checkIntradayFloatingDip,
      dataSourceMode: effectiveDataSource,
      dateWindowMode,
      customStartDate,
      customEndDate,
      minTradingDays,
    }),
    [
      market,
      accountSize,
      effectiveRiskUsd,
      stage,
      profitTargetPct,
      maxDrawdownPct,
      profitTargetUsdOverride,
      maxDrawdownUsdOverride,
      dailyLossUsdOverride,
      drawdownType,
      lockBufferUsd,
      dailyLossPct,
      dailyLossType,
      consistencyMaxPct,
      maxContractsMicro,
      requiresFlatten410,
      newsRule,
      unaffordableMode,
      includeFeesAndSlippage,
      includeNewsSlippage,
      checkIntradayFloatingDip,
      effectiveDataSource,
      dateWindowMode,
      customStartDate,
      customEndDate,
      minTradingDays,
    ]
  );

  const result: PropSimResult = useMemo(() => {
    return runPropFirmSimulation(outcomes, baseSimConfig);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outcomes, baseSimConfig, runNonce]);

  const deepDiveReport = useMemo(() => {
    if (!showDeepDive) return null;
    return analyzeRiskLevels(outcomes, baseSimConfig);
  }, [showDeepDive, outcomes, baseSimConfig]);

  const filteredLedger = useMemo(() => {
    if (ledgerFilter === 'all') return result.ledger;
    if (ledgerFilter === 'taken') return result.ledger.filter((r) => r.status === 'taken');
    if (ledgerFilter === 'skipped') return result.ledger.filter((r) => r.status === 'skipped');
    if (ledgerFilter === 'news') return result.ledger.filter((r) => r.isNewsTrade);
    if (ledgerFilter === 'flat410') return result.ledger.filter((r) => r.used410Flatten);
    if (ledgerFilter === 'audit') return result.ledger.filter((r) => r.auditChanged);
    return result.ledger;
  }, [result.ledger, ledgerFilter]);

  const verdictClass =
    result.verdict === 'PASSED'
      ? 'is-passed'
      : result.verdict === 'BLOWN_MAX_DD' || result.verdict === 'BLOWN_DAILY_LOSS'
      ? 'is-blown'
      : result.verdict === 'CONSISTENCY_HOLD'
      ? 'is-hold'
      : 'is-survived';

  // Pure SVG Equity Curve vs Drawdown Floor vs Profit Target
  const chartSvg = useMemo(() => {
    const pts = result.equityCurve;
    if (pts.length < 2) return null;
    const W = 860;
    const H = 200;
    const padL = 62;
    const padR = 16;
    const padT = 16;
    const padB = 26;
    const vals = pts.flatMap((p) =>
      result.profitTargetUsd > 0 ? [p.balance, p.floor, p.target] : [p.balance, p.floor]
    );
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = Math.max(100, maxV - minV);
    const padV = span * 0.08;
    const yMin = minV - padV;
    const yMax = maxV + padV;

    const toX = (i: number) => padL + (i / (pts.length - 1)) * (W - padL - padR);
    const toY = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * (H - padT - padB);

    const balPath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.balance).toFixed(1)}`).join(' ');
    const floorPath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(p.floor).toFixed(1)}`).join(' ');
    const targetY = toY(result.startingBalance + result.profitTargetUsd);
    const startY = toY(result.startingBalance);

    const yTicks = [yMax, (yMax + yMin) / 2, yMin];

    return (
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Account equity curve vs prop firm drawdown floor">
        {yTicks.map((t, i) => (
          <g key={i}>
            <line x1={padL} y1={toY(t)} x2={W - padR} y2={toY(t)} stroke="rgba(255,255,255,0.06)" strokeDasharray="3 4" />
            <text x={padL - 8} y={toY(t) + 4} textAnchor="end" fontSize="10" fill="#8f84ab" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {fmtUsd(t)}
            </text>
          </g>
        ))}

        {/* Starting balance reference */}
        <line x1={padL} y1={startY} x2={W - padR} y2={startY} stroke="rgba(255,255,255,0.16)" strokeDasharray="2 3" />

        {/* Profit target line */}
        {result.profitTargetUsd > 0 && (
          <line x1={padL} y1={targetY} x2={W - padR} y2={targetY} stroke="rgba(52, 211, 153, 0.55)" strokeDasharray="5 4" strokeWidth="1.4" />
        )}

        {/* Drawdown floor line */}
        <path d={floorPath} fill="none" stroke="#f87171" strokeWidth="1.6" strokeDasharray="4 3" />

        {/* Equity balance curve */}
        <path d={balPath} fill="none" stroke="#d4af37" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round" />

        {/* Key event dots */}
        {pts.filter((p) => p.eventLabel).map((p) => (
          <circle
            key={p.idx}
            cx={toX(p.idx)}
            cy={toY(p.balance)}
            r="4.2"
            fill={p.eventLabel?.includes('BLOWN') || p.eventLabel?.includes('BREACH') ? '#ef4444' : p.eventLabel?.includes('TARGET') ? '#10b981' : '#f59e0b'}
            stroke="#0d0818"
            strokeWidth="1.5"
          >
            <title>{p.eventLabel}: {fmtUsd(p.balance)}</title>
          </circle>
        ))}

        <text x={padL} y={H - 6} fontSize="10" fill="#8f84ab">{pts[0].dateStr}</text>
        <text x={W - padR} y={H - 6} textAnchor="end" fontSize="10" fill="#8f84ab">{pts[pts.length - 1].dateStr}</text>
      </svg>
    );
  }, [result]);

  return createPortal(
    <div className="pfs-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-label="Prop Firm Simulator">
      <div className="pfs-modal" onClick={(e) => e.stopPropagation()}>
        <div className="pfs-header">
          <div className="pfs-header-left">
            <span className="pfs-header-icon" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                <path d="m9 12 2 2 4-4" />
              </svg>
            </span>
            <div>
              <h2 className="pfs-title">{strategyLabel} — Prop Firm Simulator</h2>
              <p className="pfs-subtitle">
                Runs your trade history through real Futures whole-contracts &amp; Forex 0.01 micro-lots without changing your main calendar.
              </p>
            </div>
          </div>
          <button type="button" className="pfs-close-btn" onClick={onClose} aria-label="Close simulator">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>

        <div className="pfs-body">
          {/* Market Split + Stage + Data Source */}
          <div className="pfs-market-row">
            <div className="pfs-seg" role="group" aria-label="Prop firm market type">
              <button
                type="button"
                className={`pfs-seg-btn ${market === 'futures' ? 'is-active-gold' : ''}`}
                onClick={() => handleSwitchMarket('futures')}
              >
                Futures Prop Firms (Micro / Mini)
              </button>
              <button
                type="button"
                className={`pfs-seg-btn ${market === 'forex' ? 'is-active-gold' : ''}`}
                onClick={() => handleSwitchMarket('forex')}
              >
                Forex Prop Firms (0.01+ Lots)
              </button>
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              <div className="pfs-seg" role="group" aria-label="Account stage">
                <button
                  type="button"
                  className={`pfs-seg-btn ${stage === 'eval' ? 'is-active' : ''}`}
                  onClick={() => handleSwitchStage('eval')}
                >
                  Challenge / Eval
                </button>
                <button
                  type="button"
                  className={`pfs-seg-btn ${stage === 'funded' ? 'is-active' : ''}`}
                  onClick={() => handleSwitchStage('funded')}
                >
                  Funded Account
                </button>
              </div>

              {hasRawAuditData && (
                <div className="pfs-seg" role="group" aria-label="Dataset version">
                  <button
                    type="button"
                    className={`pfs-seg-btn ${dataSourceMode === 'verified' ? 'is-active' : ''}`}
                    onClick={() => setDataSourceMode('verified')}
                    title="Uses chronologically re-audited candle data with spread and SL-first tie-breaking"
                  >
                    Verified Data
                  </button>
                  <button
                    type="button"
                    className={`pfs-seg-btn ${dataSourceMode === 'raw_pre_audit' ? 'is-active' : ''}`}
                    onClick={() => setDataSourceMode('raw_pre_audit')}
                    title="Compare against the original pre-audit outcomes before fixes"
                  >
                    Original Raw
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* Prop Firm Preset Cards */}
          <div className="pfs-preset-grid" role="group" aria-label="Select prop firm preset">
            {presets.map((p) => {
              const selected = p.id === selectedPresetId;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`pfs-preset-card ${selected ? 'is-selected' : ''}`}
                  onClick={() => applyPreset(p, stage)}
                >
                  <span className="pfs-preset-name">{p.firmName}</span>
                  <span className="pfs-preset-sub">{p.programName}</span>
                  <span className="pfs-preset-rules">
                    DD {p.maxDrawdownPct}% ({p.drawdownType === 'static' ? 'Static' : p.drawdownType === 'eod_trailing' ? 'EOD' : 'Intraday'})
                    {p.dailyLossPct > 0 ? ` · DLL ${p.dailyLossPct}%` : ' · No DLL'}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Editable Account & Reality Controls */}
          <div className="pfs-controls-panel">
            <div className="pfs-inputs-grid">
              <div className="pfs-field">
                <label className="pfs-label" htmlFor="pfs-acct">
                  {isCustomFirm ? 'Custom Account Size ($)' : `${activePreset.firmName} Account / Plan`}
                </label>
                {isCustomFirm ? (
                  <input
                    id="pfs-acct"
                    type="number"
                    className="pfs-input"
                    value={accountSize}
                    min={1000}
                    step={5000}
                    onChange={(e) => {
                      const sz = Math.max(1000, Number(e.target.value) || 0);
                      setAccountSize(sz);
                      setProfitTargetUsdOverride(undefined);
                      setMaxDrawdownUsdOverride(undefined);
                      setDailyLossUsdOverride(undefined);
                    }}
                  />
                ) : (
                  <select
                    id="pfs-acct"
                    className="pfs-select"
                    value={activePlan.id}
                    onChange={(e) => {
                      const found = activePreset.accounts.find((a) => a.id === e.target.value);
                      if (found) applyPlan(found, stage);
                    }}
                  >
                    {activePreset.accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div className="pfs-field">
                <label className="pfs-label" htmlFor="pfs-risk">
                  Risk / Trade ({riskMode === 'pct' ? `% = $${effectiveRiskUsd.toFixed(0)}` : '$'})
                </label>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <input
                    id="pfs-risk"
                    type="number"
                    className="pfs-input"
                    style={{ flex: 1, minWidth: 0 }}
                    value={riskInput}
                    min={1}
                    step={riskMode === 'pct' ? 0.25 : 25}
                    onChange={(e) => setRiskInput(Math.max(0.1, Number(e.target.value) || 0))}
                  />
                  <select
                    aria-label="Risk unit"
                    className="pfs-select"
                    style={{ width: '58px' }}
                    value={riskMode}
                    onChange={(e) => {
                      const next = e.target.value as 'usd' | 'pct';
                      setRiskMode(next);
                      setRiskInput(next === 'pct' ? 0.5 : Math.round((accountSize * 0.5) / 100));
                    }}
                  >
                    <option value="usd">$</option>
                    <option value="pct">%</option>
                  </select>
                </div>
              </div>

              <div className="pfs-field">
                <label className="pfs-label" htmlFor="pfs-window">Date Window</label>
                <select
                  id="pfs-window"
                  className="pfs-select"
                  value={dateWindowMode}
                  onChange={(e) => setDateWindowMode(e.target.value as DateWindowMode)}
                >
                  <option value="all">{hasRawAuditData ? 'All Verified History' : 'All Trade History'}</option>
                  <option value="visible_nov_dec">Nov – Dec 2026</option>
                  <option value="last_60d">Last 60 Days</option>
                  <option value="last_30d">Last 30 Days</option>
                  <option value="custom">Custom Dates</option>
                </select>
              </div>

              <div className="pfs-field">
                <label className="pfs-label" htmlFor="pfs-min">
                  If 1 {market === 'futures' ? 'Micro' : '0.01 Lot'} &gt; Risk
                </label>
                <select
                  id="pfs-min"
                  className="pfs-select"
                  value={unaffordableMode}
                  onChange={(e) => setUnaffordableMode(e.target.value as UnaffordableMode)}
                >
                  <option value="skip">Skip Trade (Strict)</option>
                  <option value="allow_1_25x">Allow up to 1.25× Risk</option>
                  <option value="force_1_micro">Take 1 Min Unit Anyway</option>
                </select>
              </div>

              <div className="pfs-field">
                <label className="pfs-label" htmlFor="pfs-news">News Rule (CPI/NFP/FOMC)</label>
                <select
                  id="pfs-news"
                  className="pfs-select"
                  value={newsRule}
                  onChange={(e) => setNewsRule(e.target.value as NewsRuleType)}
                >
                  <option value="allow">Allow News Trades</option>
                  <option value="skip_5m">Skip ±5m Window</option>
                  <option value="skip_2m">Skip ±2m Window</option>
                  <option value="profit_cap_40">40% Profit Cap (FundedNext)</option>
                </select>
              </div>

              <div className="pfs-field">
                <label className="pfs-label" htmlFor="pfs-target">Profit Target % / Max DD %</label>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <input
                    id="pfs-target"
                    type="number"
                    className="pfs-input"
                    style={{ flex: 1, minWidth: 0 }}
                    value={profitTargetPct}
                    min={0}
                    step={0.5}
                    onChange={(e) => {
                      setProfitTargetPct(Math.max(0, Number(e.target.value) || 0));
                      setProfitTargetUsdOverride(undefined);
                    }}
                    title="Profit Target %"
                  />
                  <input
                    aria-label="Max Drawdown %"
                    type="number"
                    className="pfs-input"
                    style={{ flex: 1, minWidth: 0 }}
                    value={maxDrawdownPct}
                    min={0.5}
                    step={0.5}
                    onChange={(e) => {
                      setMaxDrawdownPct(Math.max(0.5, Number(e.target.value) || 0));
                      setMaxDrawdownUsdOverride(undefined);
                    }}
                    title="Max Drawdown %"
                  />
                </div>
              </div>
            </div>

            {dateWindowMode === 'custom' && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
                <div className="pfs-field">
                  <label className="pfs-label" htmlFor="pfs-sd">Start Date</label>
                  <input id="pfs-sd" type="date" className="pfs-input" value={customStartDate} onChange={(e) => setCustomStartDate(e.target.value)} />
                </div>
                <div className="pfs-field">
                  <label className="pfs-label" htmlFor="pfs-ed">End Date</label>
                  <input id="pfs-ed" type="date" className="pfs-input" value={customEndDate} onChange={(e) => setCustomEndDate(e.target.value)} />
                </div>
              </div>
            )}

            <div className="pfs-checks-row">
              <label className="pfs-check">
                <input
                  type="checkbox"
                  checked={includeFeesAndSlippage}
                  onChange={(e) => setIncludeFeesAndSlippage(e.target.checked)}
                />
                <span>Real Micro/Mini Fees &amp; Normal Slippage</span>
              </label>
              <label className="pfs-check">
                <input
                  type="checkbox"
                  checked={includeNewsSlippage}
                  onChange={(e) => setIncludeNewsSlippage(e.target.checked)}
                />
                <span>Extra CPI/NFP/FOMC Spike Slippage</span>
              </label>
              <label className="pfs-check" title="Checks each trade's real mid-trade adverse dip (MAE, clamped to 1.0R) against Hard Daily Loss and Max Drawdown before the trade recovered">
                <input
                  type="checkbox"
                  checked={checkIntradayFloatingDip}
                  onChange={(e) => setCheckIntradayFloatingDip(e.target.checked)}
                />
                <span>Check Intra-Trade Floating Dip (MAE)</span>
              </label>
              {market === 'futures' && (
                <label className="pfs-check">
                  <input
                    type="checkbox"
                    checked={requiresFlatten410}
                    onChange={(e) => setRequiresFlatten410(e.target.checked)}
                  />
                  <span>Force 4:10 PM ET Futures Close</span>
                </label>
              )}
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', fontSize: '0.76rem', color: '#a99ec4' }}>
                <span>DD Type:</span>
                <select
                  aria-label="Drawdown type"
                  className="pfs-select"
                  style={{ height: '30px', fontSize: '0.76rem' }}
                  value={drawdownType}
                  onChange={(e) => setDrawdownType(e.target.value as DrawdownType)}
                >
                  <option value="eod_trailing">EOD Trailing</option>
                  <option value="intraday_trailing">Intraday Trailing</option>
                  <option value="static">Static Floor</option>
                </select>
                <span>DLL %:</span>
                <input
                  aria-label="Daily loss limit percent"
                  type="number"
                  className="pfs-input"
                  style={{ height: '30px', width: '58px', fontSize: '0.76rem' }}
                  value={dailyLossPct}
                  min={0}
                  step={0.5}
                  onChange={(e) => {
                    setDailyLossPct(Math.max(0, Number(e.target.value) || 0));
                    setDailyLossUsdOverride(undefined);
                  }}
                />
              </div>
            </div>

            {/* Active Official Account Rules Summary Strip */}
            <div className="pfs-official-strip">
              <span className="pfs-official-tag">
                Account: <strong>{fmtUsd(accountSize)}</strong>
              </span>
              <span className="pfs-official-tag">
                Target: <strong>{result.profitTargetUsd > 0 ? fmtUsd(result.profitTargetUsd) : 'Funded (No Target)'}</strong>
              </span>
              <span className="pfs-official-tag">
                Max DD: <strong>{fmtUsd(result.maxDrawdownLimitUsd)}</strong> ({drawdownType === 'static' ? 'Static' : drawdownType === 'eod_trailing' ? 'EOD Trail' : 'Intraday MFE Trail'})
              </span>
              <span className="pfs-official-tag">
                DLL: <strong>{result.dailyLossLimitUsd > 0 ? `${fmtUsd(result.dailyLossLimitUsd)} ${dailyLossType === 'hard_breach' ? 'Hard' : 'Soft'}` : 'None'}</strong>
              </span>
              {market === 'futures' && (
                <span className="pfs-official-tag">
                  Max Size: <strong>{activePlan.maxContractsMini ? `${activePlan.maxContractsMini} Mini / ` : ''}{maxContractsMicro} Micros</strong>
                </span>
              )}
              {consistencyMaxPct > 0 && (
                <span className="pfs-official-tag">
                  Consistency: <strong>{consistencyMaxPct}%</strong>
                </span>
              )}
              <span className="pfs-official-tag">
                Min Days: <strong>{minTradingDays}</strong>
              </span>
              {activePreset.officialUrl && (
                <a
                  href={activePreset.officialUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="pfs-official-link"
                >
                  Verify Official Rules ↗
                </a>
              )}
            </div>

            <div className="pfs-run-row">
              <div className="pfs-firm-note">
                <strong style={{ color: '#e9e1f8' }}>{activePreset.firmName}:</strong> {activePlan.notes || activePreset.notes}
              </div>
              <button type="button" className="pfs-run-btn" onClick={() => setRunNonce((n) => n + 1)}>
                Run Prop Firm Simulation
              </button>
            </div>
          </div>

          {/* Verdict Banner */}
          <div className={`pfs-verdict ${verdictClass}`}>
            <div>
              <div className="pfs-verdict-title">{result.verdictTitle}</div>
              <div className="pfs-verdict-desc">{result.verdictSummary}</div>
            </div>
            <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              <div style={{ fontSize: '0.72rem', color: '#a89ec2', textTransform: 'uppercase' }}>
                {activePreset.firmName} {fmtUsd(accountSize)}
              </div>
              <div style={{ fontSize: '1.3rem', fontWeight: 800, color: result.netPnlUsd >= 0 ? '#6ee7b7' : '#fca5a5' }}>
                {fmtUsd(result.netPnlUsd, true)}
              </div>
            </div>
          </div>

          {/* 6 KPI Summary Cards */}
          <div className="pfs-kpi-grid">
            <div className="pfs-kpi-card">
              <div className="pfs-kpi-label">Ending Balance</div>
              <div className="pfs-kpi-value">{fmtUsd(result.endingBalance)}</div>
              <div className="pfs-kpi-sub">Floor: {fmtUsd(result.finalFloor)}</div>
            </div>

            <div className="pfs-kpi-card">
              <div className="pfs-kpi-label">Trades Taken</div>
              <div className="pfs-kpi-value is-gold">{result.tradesTaken}</div>
              <div className="pfs-kpi-sub">{result.tradesSkipped} skipped of {result.tradesConsidered}</div>
            </div>

            <div className="pfs-kpi-card">
              <div className="pfs-kpi-label">Real Win Rate</div>
              <div className="pfs-kpi-value">{result.winRatePct}%</div>
              <div className="pfs-kpi-sub">{result.wins}W / {result.losses}L (net of fees)</div>
            </div>

            <div className="pfs-kpi-card">
              <div className="pfs-kpi-label">Fees + Slippage</div>
              <div className="pfs-kpi-value is-neg">-{fmtUsd(result.totalDragUsd)}</div>
              <div className="pfs-kpi-sub">Fees {fmtUsd(result.totalFeesUsd)} · Slip {fmtUsd(result.totalSlippageUsd)}</div>
            </div>

            <div className="pfs-kpi-card">
              <div className="pfs-kpi-label">Worst Day</div>
              <div className="pfs-kpi-value is-neg">{fmtUsd(result.worstDayPnl, true)}</div>
              <div className="pfs-kpi-sub">{result.worstDayDate}</div>
            </div>

            <div className="pfs-kpi-card">
              <div className="pfs-kpi-label">Best Day % (Consistency)</div>
              <div className={`pfs-kpi-value ${consistencyMaxPct > 0 && result.bestDayPctOfProfit > consistencyMaxPct ? 'is-warn' : 'is-pos'}`}>
                {result.netPnlUsd > 0
                  ? result.bestDayPctOfProfit > 999
                    ? '>999%'
                    : `${result.bestDayPctOfProfit}%`
                  : '—'}
              </div>
              <div className="pfs-kpi-sub">
                {result.bestDayDate}: {fmtUsd(result.bestDayPnl, true)}
                {consistencyMaxPct > 0 ? ` (max ${consistencyMaxPct}%)` : ''}
              </div>
            </div>
          </div>

          {/* Transparent Filter/Adjustment Pills */}
          <div className="pfs-pills-strip">
            <span className={`pfs-stat-pill ${result.skippedTooExpensive > 0 ? 'is-warn' : ''}`}>
              Too Expensive for ${effectiveRiskUsd.toFixed(0)} Risk: <strong>{result.skippedTooExpensive}</strong>
            </span>
            <span className="pfs-stat-pill">
              News Rule Skipped: <strong>{result.skippedNewsRule}</strong>
            </span>
            {newsRule !== 'allow' && !result.hasNewsMetadata && (
              <span className="pfs-stat-pill is-warn" title="This strategy's history does not have CPI/NFP/FOMC window tags saved yet">
                No news tags on dataset
              </span>
            )}
            {result.cappedMaxContracts > 0 && (
              <span className="pfs-stat-pill is-info">
                Capped at Max Contracts: <strong>{result.cappedMaxContracts}</strong>
              </span>
            )}
            <span className="pfs-stat-pill">
              Daily Lock Skipped: <strong>{result.skippedDailyLock}</strong>
            </span>
            {result.overRiskedCount > 0 && (
              <span className="pfs-stat-pill is-warn">
                Over-Risked (1 Min Unit): <strong>{result.overRiskedCount}</strong>
              </span>
            )}
            {result.intradayEquityBreach && (
              <span className="pfs-stat-pill is-warn">
                Breached Mid-Trade (Floating Dip)
              </span>
            )}
            {market === 'futures' && (
              <span className="pfs-stat-pill is-info">
                4:10 PM ET Flattened: <strong>{result.flattened410Count}</strong>
              </span>
            )}
            {hasRawAuditData && (
              <span className="pfs-stat-pill is-vault">
                Audit-Corrected Trades: <strong>{result.auditCorrectedCount}</strong>
              </span>
            )}
            <span className="pfs-stat-pill">
              Trading Days: <strong>{result.tradingDaysCount}</strong>
            </span>
          </div>

          {/* Expandable Risk Optimizer & Blocked Assets Deep Dive */}
          <button
            type="button"
            className="pfs-deepdive-toggle"
            aria-expanded={showDeepDive}
            onClick={() => setShowDeepDive((prev) => !prev)}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 3v18h18" />
                <path d="m19 9-5 5-4-4-3 3" />
              </svg>
              <span>Risk Optimizer &amp; Blocked Assets Deep Dive</span>
            </span>
            <span className="pfs-deepdive-meta">
              <span>{result.skippedTooExpensive} blocked at {fmtUsd(effectiveRiskUsd)} risk ({result.blockedByAsset.length} assets)</span>
              <span>{showDeepDive ? 'Hide ▲' : 'Expand ▼'}</span>
            </span>
          </button>

          {showDeepDive && deepDiveReport && (
            <div className="pfs-deepdive-panel">
              <div
                className={`pfs-rec-banner ${
                  deepDiveReport.recommendedVerdict === 'PASSED'
                    ? ''
                    : deepDiveReport.recommendedRiskUsd !== null
                    ? 'is-warn'
                    : 'is-danger'
                }`}
              >
                <div style={{ flex: 1, minWidth: '220px' }}>
                  <div style={{ fontSize: '0.86rem', fontWeight: 700, color: '#f3effb', marginBottom: '3px' }}>
                    {deepDiveReport.recommendedRiskUsd !== null
                      ? `Recommended Risk for ${activePreset.firmName} ${fmtUsd(accountSize)}: ${fmtUsd(deepDiveReport.recommendedRiskUsd)}/trade`
                      : `No Safe Risk Found for ${activePreset.firmName} ${fmtUsd(accountSize)}`}
                  </div>
                  <div style={{ fontSize: '0.77rem', color: '#cdc5e2' }}>
                    {deepDiveReport.recommendedReason}
                  </div>
                </div>
                {deepDiveReport.recommendedRiskUsd !== null && (
                  <button
                    type="button"
                    className="pfs-apply-btn"
                    onClick={() => {
                      setRiskMode('usd');
                      setRiskInput(deepDiveReport.recommendedRiskUsd!);
                    }}
                  >
                    Use {fmtUsd(deepDiveReport.recommendedRiskUsd)} Risk
                  </button>
                )}
              </div>

              <div className="pfs-deepdive-grid">
                {/* Risk Level Sweep Comparison */}
                <div className="pfs-subcard">
                  <div className="pfs-subcard-head">
                    <span>Tested Risk Levels ({activePreset.firmName} {fmtUsd(accountSize)})</span>
                    <span style={{ fontSize: '0.7rem', color: '#9c92b6' }}>Same exact rules</span>
                  </div>
                  <div className="pfs-table-wrap">
                    <table className="pfs-table">
                      <thead>
                        <tr>
                          <th>Risk / Trade</th>
                          <th>Verdict</th>
                          <th className="is-num">Net P&amp;L</th>
                          <th className="is-num">Taken</th>
                          <th className="is-num">Blocked</th>
                          <th className="is-num">Worst Day</th>
                        </tr>
                      </thead>
                      <tbody>
                        {deepDiveReport.candidates.map((c) => {
                          const isCurrent = Math.abs(c.riskUsd - effectiveRiskUsd) < 1;
                          return (
                            <tr key={c.riskUsd} className={isCurrent ? 'pfs-row-active' : ''}>
                              <td style={{ fontWeight: 700, color: '#f4dc85' }}>
                                {fmtUsd(c.riskUsd)} <span style={{ color: '#9c92b6', fontWeight: 500, fontSize: '0.7rem' }}>({c.riskPctOfAccount}%)</span>
                              </td>
                              <td>
                                <span
                                  className={`pfs-badge ${
                                    c.verdict === 'PASSED'
                                      ? 'is-win'
                                      : c.verdict === 'SURVIVED' || c.verdict === 'CONSISTENCY_HOLD'
                                      ? 'is-flat'
                                      : 'is-loss'
                                  }`}
                                >
                                  {c.verdict.replace('BLOWN_', '').replace('_', ' ')}
                                </span>
                              </td>
                              <td className="is-num" style={{ fontWeight: 700, color: c.netPnlUsd >= 0 ? '#6ee7b7' : '#fca5a5' }}>
                                {fmtUsd(c.netPnlUsd, true)}
                              </td>
                              <td className="is-num">{c.tradesTaken}</td>
                              <td className="is-num" style={{ color: c.blockedTooExpensive > 0 ? '#fcd34d' : '#9c92b6' }}>
                                {c.blockedTooExpensive} ({c.blockedPct}%)
                              </td>
                              <td className="is-num" style={{ color: '#fca5a5' }}>{fmtUsd(c.worstDayPnl, true)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Blocked-Out Trades by Asset */}
                <div className="pfs-subcard">
                  <div className="pfs-subcard-head">
                    <span>Blocked Assets (1 {market === 'futures' ? 'Micro' : '0.01 Lot'} &gt; {fmtUsd(effectiveRiskUsd)})</span>
                    <span style={{ fontSize: '0.7rem', color: '#fcd34d' }}>{result.skippedTooExpensive} total blocked</span>
                  </div>
                  {result.blockedByAsset.length === 0 ? (
                    <div className="pfs-empty-note">
                      Zero trades were blocked at {fmtUsd(effectiveRiskUsd)} risk — every asset fit within your risk amount.
                    </div>
                  ) : (
                    <div className="pfs-table-wrap">
                      <table className="pfs-table">
                        <thead>
                          <tr>
                            <th>Asset</th>
                            <th className="is-num">Blocked / Total</th>
                            <th className="is-num">Min Unit Cost</th>
                            <th className="is-num">Unlock 90%</th>
                            <th className="is-num">Unlock 100%</th>
                          </tr>
                        </thead>
                        <tbody>
                          {result.blockedByAsset.map((a) => (
                            <tr key={a.instrument}>
                              <td style={{ fontWeight: 700, color: '#f4dc85' }}>
                                {a.instrument}{' '}
                                <span style={{ color: '#9c92b6', fontWeight: 500, fontSize: '0.68rem' }}>
                                  ({a.unitLabel})
                                </span>
                              </td>
                              <td className="is-num" style={{ color: '#fcd34d', fontWeight: 600 }}>
                                {a.blockedCount}/{a.totalTrades} ({a.blockedPct}%)
                              </td>
                              <td className="is-num">
                                {fmtUsd(a.minUnitRiskUsd)}–{fmtUsd(a.maxUnitRiskUsd)}{' '}
                                <span style={{ color: '#9c92b6', fontSize: '0.68rem' }}>(med {fmtUsd(a.medianUnitRiskUsd)})</span>
                              </td>
                              <td className="is-num" style={{ color: '#6ee7b7' }}>{fmtUsd(a.unlock90RiskUsd)}</td>
                              <td className="is-num" style={{ color: '#c4b5fd' }}>{fmtUsd(a.unlock100RiskUsd)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Equity Curve vs Floor Chart */}
          <div className="pfs-chart-card">
            <div className="pfs-chart-header">
              <span className="pfs-chart-title">
                Equity Curve vs. Prop Firm Drawdown Floor ({hasRawAuditData ? (effectiveDataSource === 'verified' ? 'Verified Audit Data' : 'Original Raw Pre-Audit') : 'Historical Trade Data'})
              </span>
              <div className="pfs-legend">
                <span className="pfs-legend-item"><span className="pfs-legend-dot" style={{ background: '#d4af37' }} /> Balance</span>
                <span className="pfs-legend-item"><span className="pfs-legend-dot" style={{ background: '#f87171' }} /> Drawdown Floor</span>
                {result.profitTargetUsd > 0 && (
                  <span className="pfs-legend-item"><span className="pfs-legend-dot" style={{ background: '#34d399' }} /> Target</span>
                )}
              </div>
            </div>
            {chartSvg || (
              <div className="pfs-empty-note">Not enough {market} trades in this window to draw a curve.</div>
            )}
          </div>

          {/* Per-Trade Replay Ledger */}
          <div className="pfs-ledger-card">
            <div className="pfs-ledger-head">
              <strong style={{ fontSize: '0.84rem', color: '#f3effb' }}>
                Trade-by-Trade Prop Replay ({filteredLedger.length})
              </strong>
              <div className="pfs-seg">
                {[
                  { id: 'all', label: 'All' },
                  { id: 'taken', label: `Taken (${result.tradesTaken})` },
                  { id: 'skipped', label: `Skipped (${result.tradesSkipped})` },
                  { id: 'news', label: 'News' },
                  ...(market === 'futures' ? [{ id: 'flat410', label: '4:10 Flat' }] : []),
                  ...(hasRawAuditData ? [{ id: 'audit', label: `Corrected (${result.auditCorrectedCount})` }] : []),
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    className={`pfs-seg-btn ${ledgerFilter === f.id ? 'is-active' : ''}`}
                    style={{ padding: '4px 10px', fontSize: '0.72rem' }}
                    onClick={() => setLedgerFilter(f.id as any)}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredLedger.length === 0 ? (
              <div className="pfs-empty-note">No trades match this filter.</div>
            ) : (
              <div className="pfs-table-wrap">
                <table className="pfs-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Pair / Asset</th>
                      <th>Size</th>
                      <th>Outcome / Flags</th>
                      <th className="is-num">Risk ($)</th>
                      <th className="is-num">Gross</th>
                      <th className="is-num">Fees+Slip</th>
                      <th className="is-num">Net P&amp;L</th>
                      <th className="is-num">Balance</th>
                      <th className="is-num">Floor</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLedger.map((r) => (
                      <tr key={r.id} className={r.status === 'skipped' ? 'is-skipped' : ''}>
                        <td>
                          {r.dateStr} <span style={{ color: '#847a9e', fontSize: '0.7rem' }}>{r.timeStr}</span>
                        </td>
                        <td style={{ fontWeight: 700, color: r.status === 'skipped' ? '#958ab0' : '#f4dc85' }}>
                          {r.instrument} <span style={{ fontWeight: 500, fontSize: '0.68rem', color: '#9c92b6' }}>{r.bias.toUpperCase()}</span>
                        </td>
                        <td>{r.displayUnit}</td>
                        <td>
                          {r.status === 'skipped' ? (
                            <span className="pfs-badge is-skip">{r.skipReason}</span>
                          ) : (
                            <span style={{ display: 'inline-flex', gap: '4px', alignItems: 'center' }}>
                              <span className={`pfs-badge ${r.netPnlUsd >= 0 ? 'is-win' : 'is-loss'}`}>
                                {r.outcomeLabel} ({r.grossR >= 0 ? '+' : ''}{r.grossR.toFixed(2)}R)
                              </span>
                              {r.isNewsTrade && (
                                <span className="pfs-badge is-news" title={r.newsEventName || 'Tier-1 News'}>
                                  {r.newsCapApplied ? 'NEWS 40%' : (r.newsEventName?.split(' ')[0] || 'NEWS')}
                                </span>
                              )}
                              {r.used410Flatten && <span className="pfs-badge is-flat">4:10 ET</span>}
                              {r.intradayDipBreach && <span className="pfs-badge is-loss">FLOATING DIP</span>}
                              {r.overRisked && <span className="pfs-badge is-news">OVER-RISK</span>}
                              {r.auditChanged && <span className="pfs-badge is-audit">FIXED</span>}
                            </span>
                          )}
                        </td>
                        <td className="is-num">{r.status === 'skipped' ? '—' : fmtUsd(r.actualRiskUsd)}</td>
                        <td className="is-num" style={{ color: r.grossPnlUsd > 0 ? '#6ee7b7' : r.grossPnlUsd < 0 ? '#fca5a5' : undefined }}>
                          {r.status === 'skipped' ? '—' : fmtUsd(r.grossPnlUsd, true)}
                        </td>
                        <td className="is-num" style={{ color: '#c4b5fd' }}>
                          {r.status === 'skipped' ? '—' : `-${fmtUsd(r.feesUsd + r.slippageUsd)}`}
                        </td>
                        <td className="is-num" style={{ fontWeight: 700, color: r.netPnlUsd > 0 ? '#6ee7b7' : r.netPnlUsd < 0 ? '#fca5a5' : undefined }}>
                          {r.status === 'skipped' ? '—' : fmtUsd(r.netPnlUsd, true)}
                        </td>
                        <td className="is-num">{fmtUsd(r.balanceAfter)}</td>
                        <td className="is-num" style={{ color: '#f8a5a5' }}>{fmtUsd(r.floorAfter)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
