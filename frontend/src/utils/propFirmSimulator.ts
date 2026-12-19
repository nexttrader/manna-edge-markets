import {
  getForexUsdPerPriceUnitPerStdLot,
  getInstrumentSpec,
  type DrawdownType,
  type DailyLossType,
  type FxCrossRates,
  type NewsRuleType,
  type PropMarket,
} from './propFirmPresets';
import { getETTradingDayAndSession, isWeekendTrade } from './rAccounting';

export type UnaffordableMode = 'skip' | 'allow_1_25x' | 'force_1_micro';
export type DataSourceMode = 'verified' | 'raw_pre_audit';
export type DateWindowMode = 'all' | 'last_30d' | 'last_60d' | 'visible_nov_dec' | 'custom';
export type StageMode = 'eval' | 'funded';

export interface PropSimConfig {
  market: PropMarket;
  accountSize: number;
  riskUsd: number;
  stage: StageMode;
  profitTargetPct: number;
  maxDrawdownPct: number;
  profitTargetUsdOverride?: number;
  maxDrawdownUsdOverride?: number;
  dailyLossUsdOverride?: number;
  drawdownType: DrawdownType;
  lockTrailingAtInitialBufferUsd: number;
  dailyLossPct: number;
  dailyLossType: DailyLossType;
  consistencyMaxPct: number;
  maxContractsMicro: number;
  requiresDailyFlatten410: boolean;
  newsRule: NewsRuleType;
  unaffordableMode: UnaffordableMode;
  includeFeesAndSlippage: boolean;
  includeNewsSlippage: boolean;
  checkIntradayFloatingDip?: boolean;
  dataSourceMode: DataSourceMode;
  dateWindowMode: DateWindowMode;
  customStartDate?: string;
  customEndDate?: string;
  minTradingDays: number;
}

export interface SimTradeInput {
  id?: string;
  setup_id?: string;
  instrument?: string;
  market?: string;
  setup_market?: string;
  bias?: string;
  outcome_type?: string;
  invalidation_reason?: string;
  realized_r?: number;
  realized_pl?: number;
  entry_price?: number;
  entry_price_recorded?: number;
  entry_price_executed?: number;
  entry_zone_mid?: number;
  initial_stop?: number;
  stop?: number;
  r_multiple_1?: number;
  r_multiple_2?: number;
  mae?: number | null;
  mfe?: number | null;
  execution_time?: string;
  time_signaled?: string;
  time_entered?: string;
  time_exited?: string;
  created_at?: string;
  is_news_window?: boolean;
  news_event_name?: string | null;
  audit_status?: string | null;
  metadata?: any;
}

export interface SimTradeRow {
  id: string;
  dateStr: string;
  timeStr: string;
  instrument: string;
  displayUnit: string;
  bias: string;
  status: 'taken' | 'skipped';
  skipReason?: string;
  outcomeLabel: string;
  grossR: number;
  used410Flatten: boolean;
  isNewsTrade: boolean;
  newsEventName?: string | null;
  newsCapApplied: boolean;
  auditChanged: boolean;
  auditStatus?: string | null;
  intradayDipBreach?: boolean;
  contractsOrLots: number;
  actualRiskUsd: number;
  targetRiskUsd: number;
  overRisked: boolean;
  grossPnlUsd: number;
  feesUsd: number;
  slippageUsd: number;
  netPnlUsd: number;
  balanceAfter: number;
  floorAfter: number;
  dailyPnlAfter: number;
  note?: string;
}

export interface EquityPoint {
  idx: number;
  dateStr: string;
  balance: number;
  floor: number;
  target: number;
  eventLabel?: string;
}

export type SimVerdictCode = 'PASSED' | 'SURVIVED' | 'BLOWN_MAX_DD' | 'BLOWN_DAILY_LOSS' | 'CONSISTENCY_HOLD';

export interface BlockedAssetSummary {
  instrument: string;
  unitLabel: string;
  totalTrades: number;
  blockedCount: number;
  blockedPct: number;
  minUnitRiskUsd: number;
  medianUnitRiskUsd: number;
  maxUnitRiskUsd: number;
  unlock90RiskUsd: number;
  unlock100RiskUsd: number;
}

export interface RiskCandidateRow {
  riskUsd: number;
  riskPctOfAccount: number;
  verdict: SimVerdictCode;
  endingBalance: number;
  netPnlUsd: number;
  tradesTaken: number;
  blockedTooExpensive: number;
  blockedPct: number;
  worstDayPnl: number;
  maxDrawdownBufferLeftUsd: number;
}

export interface RiskRecommendationReport {
  recommendedRiskUsd: number | null;
  recommendedVerdict: SimVerdictCode | null;
  recommendedReason: string;
  candidates: RiskCandidateRow[];
}

export interface PropSimResult {
  verdict: SimVerdictCode;
  verdictTitle: string;
  verdictSummary: string;
  verdictEventDate?: string;
  verdictEventInstrument?: string;
  intradayEquityBreach: boolean;
  startingBalance: number;
  endingBalance: number;
  netPnlUsd: number;
  peakBalance: number;
  finalFloor: number;
  profitTargetUsd: number;
  maxDrawdownLimitUsd: number;
  dailyLossLimitUsd: number;
  tradesConsidered: number;
  tradesTaken: number;
  tradesSkipped: number;
  skippedTooExpensive: number;
  skippedNewsRule: number;
  skippedDailyLock: number;
  skippedMaxContracts: number;
  cappedMaxContracts: number;
  hasNewsMetadata: boolean;
  wins: number;
  losses: number;
  winRatePct: number;
  overRiskedCount: number;
  flattened410Count: number;
  newsTradesTaken: number;
  auditCorrectedCount: number;
  totalFeesUsd: number;
  totalSlippageUsd: number;
  totalDragUsd: number;
  worstDayDate: string;
  worstDayPnl: number;
  bestDayDate: string;
  bestDayPnl: number;
  bestDayPctOfProfit: number;
  tradingDaysCount: number;
  maxMin1MicroCostSample?: number;
  blockedByAsset: BlockedAssetSummary[];
  equityCurve: EquityPoint[];
  ledger: SimTradeRow[];
}

function parseMeta(raw: any): Record<string, any> {
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function runPropFirmSimulation(rawOutcomes: SimTradeInput[], config: PropSimConfig): PropSimResult {
  const {
    market,
    accountSize,
    riskUsd,
    profitTargetPct,
    maxDrawdownPct,
    drawdownType,
    lockTrailingAtInitialBufferUsd,
    dailyLossPct,
    dailyLossType,
    consistencyMaxPct,
    maxContractsMicro,
    requiresDailyFlatten410,
    newsRule,
    unaffordableMode,
    includeFeesAndSlippage,
    includeNewsSlippage,
    checkIntradayFloatingDip = true,
    dataSourceMode,
    dateWindowMode,
    customStartDate,
    customEndDate,
    minTradingDays,
  } = config;

  const maxDrawdownUsd =
    config.maxDrawdownUsdOverride !== undefined && config.maxDrawdownUsdOverride > 0
      ? config.maxDrawdownUsdOverride
      : (accountSize * maxDrawdownPct) / 100;
  const dailyLossUsd =
    config.dailyLossUsdOverride !== undefined
      ? Math.max(0, config.dailyLossUsdOverride)
      : dailyLossPct > 0
      ? (accountSize * dailyLossPct) / 100
      : 0;
  const profitTargetUsd =
    config.profitTargetUsdOverride !== undefined
      ? Math.max(0, config.profitTargetUsdOverride)
      : profitTargetPct > 0
      ? (accountSize * profitTargetPct) / 100
      : 0;
  const targetBalance = accountSize + profitTargetUsd;

  // Date window cutoff
  const nowMs = Date.now();
  let minDateStr = '';
  let maxDateStr = '';
  if (dateWindowMode === 'last_30d') {
    minDateStr = new Date(nowMs - 30 * 86_400_000).toISOString().slice(0, 10);
  } else if (dateWindowMode === 'last_60d') {
    minDateStr = new Date(nowMs - 60 * 86_400_000).toISOString().slice(0, 10);
  } else if (dateWindowMode === 'visible_nov_dec') {
    minDateStr = '2026-11-01';
  } else if (dateWindowMode === 'custom') {
    minDateStr = customStartDate || '';
    maxDateStr = customEndDate || '';
  }

  // Filter strictly to selected market & non-weekend trades, sorted oldest -> newest
  const filtered = rawOutcomes
    .filter((o) => {
      const m = (o.market || o.setup_market || '').toLowerCase();
      const isFx = m === 'forex' || (m !== 'futures' && String(o.instrument || '').includes('/'));
      if (market === 'forex' ? !isFx : isFx) return false;
      if (isWeekendTrade(o)) return false;

      const exitIso = o.time_exited || o.execution_time || o.created_at;
      if (!exitIso) return false;
      const { tradingDay } = getETTradingDayAndSession(exitIso);
      if (minDateStr && tradingDay < minDateStr) return false;
      if (maxDateStr && tradingDay > maxDateStr) return false;
      return true;
    })
    .sort((a, b) => {
      const ta = new Date(a.time_exited || a.execution_time || a.created_at || 0).getTime();
      const tb = new Date(b.time_exited || b.execution_time || b.created_at || 0).getTime();
      return ta - tb;
    });

  let balance = accountSize;
  let peakBalance = accountSize;
  let floor = accountSize - maxDrawdownUsd;
  const lockCapFloor =
    drawdownType !== 'static' && lockTrailingAtInitialBufferUsd !== undefined
      ? accountSize + lockTrailingAtInitialBufferUsd
      : Infinity;

  let currentDayStr = '';
  let dayPnl = 0;
  let dayLocked = false;
  let blown = false;
  let verdict: SimVerdictCode = 'SURVIVED';
  let verdictTitle = 'Survived (Still Active)';
  let verdictSummary = '';
  let verdictEventDate = '';
  let verdictEventInstrument = '';
  let intradayEquityBreach = false;
  let passedDate = '';
  let passedInstrument = '';
  let hasPassedTarget = false;

  const dailyTotals = new Map<string, number>();
  const equityCurve: EquityPoint[] = [
    { idx: 0, dateStr: 'Start', balance: accountSize, floor, target: targetBalance },
  ];
  const ledger: SimTradeRow[] = [];

  let tradesTaken = 0;
  let tradesSkipped = 0;
  let skippedTooExpensive = 0;
  let skippedNewsRule = 0;
  let skippedDailyLock = 0;
  let skippedMaxContracts = 0;
  let cappedMaxContracts = 0;
  let hasNewsMetadata = false;
  let wins = 0;
  let losses = 0;
  let overRiskedCount = 0;
  let flattened410Count = 0;
  let newsTradesTaken = 0;
  let auditCorrectedCount = 0;
  let totalFeesUsd = 0;
  let totalSlippageUsd = 0;
  let maxMin1MicroCostSample = 0;

  // Per-asset tracking of minimum 1-unit (1 Micro / 0.01 lot) risk & blocked trades
  const assetRiskTracker = new Map<
    string,
    { unitLabel: string; totalTrades: number; blockedCount: number; unitRisks: number[] }
  >();
  const trackAssetAttempt = (inst: string, unitLabel: string, minUnitRiskUsd: number, wasBlocked: boolean) => {
    let rec = assetRiskTracker.get(inst);
    if (!rec) {
      rec = { unitLabel, totalTrades: 0, blockedCount: 0, unitRisks: [] };
      assetRiskTracker.set(inst, rec);
    }
    rec.totalTrades++;
    if (wasBlocked) rec.blockedCount++;
    if (Number.isFinite(minUnitRiskUsd) && minUnitRiskUsd > 0) rec.unitRisks.push(minUnitRiskUsd);
  };

  const rollDayIfNeeded = (newDay: string) => {
    if (currentDayStr && newDay !== currentDayStr) {
      // At end of day, update EOD trailing floor using end-of-day balance
      if (drawdownType === 'eod_trailing' && !blown) {
        const candidateFloor = Math.min(lockCapFloor, balance - maxDrawdownUsd);
        if (candidateFloor > floor) floor = candidateFloor;
      }
      dayPnl = 0;
      dayLocked = false;
    }
    currentDayStr = newDay;
  };

  // Derive dynamic Forex cross conversion rates straight from dataset trades (falls back to market anchors)
  const computeAvgRate = (pair: string): number | undefined => {
    const vals = rawOutcomes
      .filter((o) => String(o.instrument || '').toUpperCase() === pair)
      .map((o) => Number(o.entry_price_recorded || o.entry_price || o.entry_price_executed || o.entry_zone_mid || 0))
      .filter((v) => v > 0);
    if (vals.length === 0) return undefined;
    return vals.reduce((s, v) => s + v, 0) / vals.length;
  };
  const crossRates: FxCrossRates = {
    usdJpy: computeAvgRate('USD/JPY'),
    gbpUsd: computeAvgRate('GBP/USD'),
    usdCad: computeAvgRate('USD/CAD'),
    usdChf: computeAvgRate('USD/CHF'),
  };

  for (const trade of filtered) {
    if (blown) break;

    const meta = parseMeta(trade.metadata);
    const rawPre = meta.raw_pre_audit;
    const isUsingRaw = dataSourceMode === 'raw_pre_audit' && rawPre;

    const exitIso = (isUsingRaw && rawPre.resolved_at) || trade.time_exited || trade.execution_time || trade.created_at || '';
    const { tradingDay } = getETTradingDayAndSession(exitIso);
    const dateStr = tradingDay || exitIso.slice(0, 10);
    const timeStr = exitIso
      ? new Date(exitIso).toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          hour12: true,
          timeZone: 'America/New_York',
        }) + ' ET'
      : '';

    rollDayIfNeeded(dateStr);

    const inst = String(trade.instrument || 'UNKNOWN').toUpperCase().replace('=F', '');
    const spec = getInstrumentSpec(inst, market);
    const bias = String(trade.bias || 'short').toLowerCase();
    const entryPrice = Number(trade.entry_price_recorded || trade.entry_price || trade.entry_price_executed || trade.entry_zone_mid || 0);
    const initialStop = Number(trade.initial_stop || trade.stop || 0);
    const priceRisk = entryPrice > 0 && initialStop > 0 ? Math.abs(entryPrice - initialStop) : 0;

    const auditChanged = Boolean(meta.audit_changed);
    if (auditChanged) auditCorrectedCount++;

    const isNewsTrade = Boolean(trade.is_news_window || meta.is_news_window);
    if (isNewsTrade) hasNewsMetadata = true;
    const newsEventName = trade.news_event_name || meta.news_event_name || null;

    // Raw outcome R (verified vs pre-audit raw)
    const outcomeStr = String(
      (isUsingRaw ? rawPre.invalidation_reason : trade.invalidation_reason || trade.outcome_type) || 'sl_hit'
    ).toLowerCase();
    let baseR = Number(
      isUsingRaw
        ? (rawPre.realized_r ?? (outcomeStr.includes('tp2') ? 2.2 : outcomeStr.includes('tp1') ? 1.6 : outcomeStr.includes('be') ? 0 : -1))
        : (trade.realized_r ?? trade.realized_pl ?? 0)
    );

    // 1. Soft Daily Lock check
    if (dayLocked && dailyLossType === 'soft_pause') {
      tradesSkipped++;
      skippedDailyLock++;
      ledger.push({
        id: String(trade.id || trade.setup_id || `${dateStr}_${ledger.length}`),
        dateStr,
        timeStr,
        instrument: inst,
        displayUnit: market === 'futures' ? (spec.microSymbol || inst) : inst,
        bias,
        status: 'skipped',
        skipReason: `Daily loss limit hit (-$${dailyLossUsd.toFixed(0)})`,
        outcomeLabel: outcomeStr.toUpperCase(),
        grossR: baseR,
        used410Flatten: false,
        isNewsTrade,
        newsEventName,
        newsCapApplied: false,
        auditChanged,
        auditStatus: trade.audit_status || meta.audit_status || null,
        contractsOrLots: 0,
        actualRiskUsd: 0,
        targetRiskUsd: riskUsd,
        overRisked: false,
        grossPnlUsd: 0,
        feesUsd: 0,
        slippageUsd: 0,
        netPnlUsd: 0,
        balanceAfter: balance,
        floorAfter: floor,
        dailyPnlAfter: dayPnl,
      });
      continue;
    }

    // 2. News Rule skip check (±2m / ±5m blackout)
    if (isNewsTrade && (newsRule === 'skip_5m' || newsRule === 'skip_2m')) {
      tradesSkipped++;
      skippedNewsRule++;
      ledger.push({
        id: String(trade.id || trade.setup_id || `${dateStr}_${ledger.length}`),
        dateStr,
        timeStr,
        instrument: inst,
        displayUnit: market === 'futures' ? (spec.microSymbol || inst) : inst,
        bias,
        status: 'skipped',
        skipReason: `News rule (${newsEventName || 'Tier-1 News'})`,
        outcomeLabel: outcomeStr.toUpperCase(),
        grossR: baseR,
        used410Flatten: false,
        isNewsTrade,
        newsEventName,
        newsCapApplied: false,
        auditChanged,
        auditStatus: trade.audit_status || meta.audit_status || null,
        contractsOrLots: 0,
        actualRiskUsd: 0,
        targetRiskUsd: riskUsd,
        overRisked: false,
        grossPnlUsd: 0,
        feesUsd: 0,
        slippageUsd: 0,
        netPnlUsd: 0,
        balanceAfter: balance,
        floorAfter: floor,
        dailyPnlAfter: dayPnl,
      });
      continue;
    }

    // 3. Apply Futures 4:10 PM ET Daily Flatten if firm requires it and we captured exact 4:10 PM ET R
    let used410Flatten = false;
    let outcomeLabel = outcomeStr.includes('tp2')
      ? 'TP2'
      : outcomeStr.includes('tp1')
      ? 'TP1'
      : outcomeStr.includes('be')
      ? 'BE'
      : outcomeStr.includes('flatten')
      ? '4:10 FLAT'
      : 'SL';

    if (
      market === 'futures' &&
      requiresDailyFlatten410 &&
      meta.futures_410pm_et_r !== undefined &&
      meta.futures_410pm_et_r !== null &&
      Number.isFinite(Number(meta.futures_410pm_et_r))
    ) {
      baseR = Number(meta.futures_410pm_et_r);
      used410Flatten = true;
      outcomeLabel = '4:10 FLAT';
    }

    // 4. Whole-Contract (Futures Micro/Mini) or 0.01 Micro-Lot (Forex) Sizing
    let units = 0;
    let displayUnit = inst;
    let actualRiskUsd = 0;
    let feesUsd = 0;
    let slippageUsd = 0;
    let overRisked = false;

    if (market === 'futures') {
      const microPt = spec.microPointValue || 2;
      const miniPt = spec.miniPointValue || 20;
      const riskPerMicro = priceRisk > 0 ? priceRisk * microPt : 100;
      if (riskPerMicro > maxMin1MicroCostSample) maxMin1MicroCostSample = riskPerMicro;

      const rawMicros = riskUsd / riskPerMicro;
      if (rawMicros < 1) {
        const within125 = riskPerMicro <= riskUsd * 1.25;
        if (unaffordableMode === 'skip' || (unaffordableMode === 'allow_1_25x' && !within125)) {
          trackAssetAttempt(inst, spec.microSymbol || inst, riskPerMicro, true);
          tradesSkipped++;
          skippedTooExpensive++;
          ledger.push({
            id: String(trade.id || trade.setup_id || `${dateStr}_${ledger.length}`),
            dateStr,
            timeStr,
            instrument: inst,
            displayUnit: spec.microSymbol || inst,
            bias,
            status: 'skipped',
            skipReason: `1 ${spec.microSymbol || 'micro'} costs $${riskPerMicro.toFixed(0)} (> $${riskUsd.toFixed(0)} risk)`,
            outcomeLabel,
            grossR: baseR,
            used410Flatten,
            isNewsTrade,
            newsEventName,
            newsCapApplied: false,
            auditChanged,
            auditStatus: trade.audit_status || meta.audit_status || null,
            contractsOrLots: 0,
            actualRiskUsd: 0,
            targetRiskUsd: riskUsd,
            overRisked: false,
            grossPnlUsd: 0,
            feesUsd: 0,
            slippageUsd: 0,
            netPnlUsd: 0,
            balanceAfter: balance,
            floorAfter: floor,
            dailyPnlAfter: dayPnl,
          });
          continue;
        }
        units = 1;
        displayUnit = `1 ${spec.microSymbol || inst}`;
        actualRiskUsd = riskPerMicro;
        overRisked = riskPerMicro > riskUsd * 1.01;
        trackAssetAttempt(inst, spec.microSymbol || inst, riskPerMicro, false);
        if (includeFeesAndSlippage) {
          feesUsd = spec.microFeeRT || 1.24;
          const slipPerUnit =
            (baseR < 0 ? spec.normalStopSlippagePrice || 0 : 0) +
            (includeNewsSlippage && isNewsTrade ? spec.newsSlippagePrice || 0 : 0);
          slippageUsd = slipPerUnit * microPt * units;
        }
      } else {
        let microCount = Math.floor(rawMicros);
        trackAssetAttempt(inst, spec.microSymbol || inst, riskPerMicro, false);
        if (maxContractsMicro > 0 && microCount > maxContractsMicro) {
          microCount = maxContractsMicro;
          cappedMaxContracts++;
        }
        // Automatically use Minis only when exact multiple of 10 micros saves fees and fits prop rules
        const ratio = inst === 'SI' ? 5 : 10;
        const canUseMinis = microCount >= ratio && microCount % ratio === 0;
        if (canUseMinis) {
          const miniCount = microCount / ratio;
          units = miniCount;
          displayUnit = `${miniCount} ${inst}`;
          actualRiskUsd = miniCount * priceRisk * miniPt;
          if (includeFeesAndSlippage) {
            feesUsd = miniCount * (spec.miniFeeRT || 4.50);
            const slipPerUnit =
              (baseR < 0 ? spec.normalStopSlippagePrice || 0 : 0) +
              (includeNewsSlippage && isNewsTrade ? spec.newsSlippagePrice || 0 : 0);
            slippageUsd = slipPerUnit * miniPt * miniCount;
          }
        } else {
          units = microCount;
          displayUnit = `${microCount} ${spec.microSymbol || inst}`;
          actualRiskUsd = microCount * riskPerMicro;
          if (includeFeesAndSlippage) {
            feesUsd = microCount * (spec.microFeeRT || 1.24);
            const slipPerUnit =
              (baseR < 0 ? spec.normalStopSlippagePrice || 0 : 0) +
              (includeNewsSlippage && isNewsTrade ? spec.newsSlippagePrice || 0 : 0);
            slippageUsd = slipPerUnit * microPt * microCount;
          }
        }
      }
    } else {
      // FOREX — exact 0.01 micro-lot floor with true per-pair USD value
      const usdPerUnitPerLot = getForexUsdPerPriceUnitPerStdLot(inst, entryPrice, crossRates);
      const riskPerStdLot = priceRisk > 0 ? priceRisk * usdPerUnitPerLot : 1000;
      const rawLots = riskUsd / riskPerStdLot;
      const flooredLots = Math.floor(rawLots * 100) / 100;

      if (flooredLots < 0.01) {
        const minLotRisk = 0.01 * riskPerStdLot;
        if (unaffordableMode === 'skip' || (unaffordableMode === 'allow_1_25x' && minLotRisk > riskUsd * 1.25)) {
          trackAssetAttempt(inst, '0.01 lot', minLotRisk, true);
          tradesSkipped++;
          skippedTooExpensive++;
          ledger.push({
            id: String(trade.id || trade.setup_id || `${dateStr}_${ledger.length}`),
            dateStr,
            timeStr,
            instrument: inst,
            displayUnit: '0.01 lot',
            bias,
            status: 'skipped',
            skipReason: `0.01 lot costs $${minLotRisk.toFixed(2)} (> $${riskUsd.toFixed(0)} risk)`,
            outcomeLabel,
            grossR: baseR,
            used410Flatten: false,
            isNewsTrade,
            newsEventName,
            newsCapApplied: false,
            auditChanged,
            auditStatus: trade.audit_status || meta.audit_status || null,
            contractsOrLots: 0,
            actualRiskUsd: 0,
            targetRiskUsd: riskUsd,
            overRisked: false,
            grossPnlUsd: 0,
            feesUsd: 0,
            slippageUsd: 0,
            netPnlUsd: 0,
            balanceAfter: balance,
            floorAfter: floor,
            dailyPnlAfter: dayPnl,
          });
          continue;
        }
        units = 0.01;
        overRisked = minLotRisk > riskUsd * 1.01;
        trackAssetAttempt(inst, '0.01 lot', minLotRisk, false);
      } else {
        units = Number(flooredLots.toFixed(2));
        trackAssetAttempt(inst, '0.01 lot', 0.01 * riskPerStdLot, false);
      }
      displayUnit = `${units.toFixed(2)} lots`;
      actualRiskUsd = units * riskPerStdLot;

      if (includeFeesAndSlippage) {
        feesUsd = units * (spec.forexFeePerLotRT || 7.0);
        // Charge full typical spread unless this trade was already replayed with Ask/Bid spread during audit/live grading
        const wasSpreadReplayed =
          !isUsingRaw &&
          (trade.audit_status === 'verified_1m' ||
            trade.audit_status === 'verified_5m' ||
            trade.audit_status === 'live_chronological');
        const spreadCostPrice = wasSpreadReplayed
          ? (spec.typicalSpread || 0) * 0.25
          : spec.typicalSpread || 0;
        const stopSlip = baseR < 0 ? spec.normalStopSlippagePrice || 0 : 0;
        const newsSlip = includeNewsSlippage && isNewsTrade ? spec.newsSlippagePrice || 0 : 0;
        slippageUsd = (spreadCostPrice + stopSlip + newsSlip) * usdPerUnitPerLot * units;
      }
    }

    if (overRisked) overRiskedCount++;
    if (used410Flatten) flattened410Count++;
    if (isNewsTrade) newsTradesTaken++;

    let grossPnlUsd = baseR * actualRiskUsd;
    let newsCapApplied = false;

    // FundedNext 40% News Profit Cap rule (100% losses, 40% profits on CPI/NFP/FOMC window trades)
    if (isNewsTrade && newsRule === 'profit_cap_40' && grossPnlUsd > 0) {
      grossPnlUsd = grossPnlUsd * 0.4;
      newsCapApplied = true;
    }

    const netPnlUsd = grossPnlUsd - feesUsd - slippageUsd;
    let eventLabel: string | undefined;
    let intradayDipBreach = false;

    // Real-time intra-trade floating equity (MAE) breach check:
    // Catches trades that dipped into floating loss and breached Max DD or Hard Daily Loss
    // BEFORE later recovering to finish at profit or breakeven. Clamped to <= 1.0R so stale/post-stop wicks never fake a breach.
    const rawMaeR = Number(trade.mae ?? meta.mae_r ?? 0);
    const clampedMaeR =
      !used410Flatten && Number.isFinite(rawMaeR) && rawMaeR > 0 ? Math.min(rawMaeR, 1.0) : 0;

    if (checkIntradayFloatingDip && clampedMaeR > 0 && baseR >= 0) {
      const floatingDipUsd = clampedMaeR * actualRiskUsd + feesUsd;
      const floatingEquityLow = balance - floatingDipUsd;
      const floatingDayPnlLow = dayPnl - floatingDipUsd;

      if (floatingEquityLow <= floor) {
        blown = true;
        intradayEquityBreach = true;
        intradayDipBreach = true;
        balance = floatingEquityLow;
        dayPnl = floatingDayPnlLow;
        dailyTotals.set(dateStr, (dailyTotals.get(dateStr) || 0) - floatingDipUsd);
        verdict = 'BLOWN_MAX_DD';
        verdictTitle = 'Account Blown — Intra-Trade Drawdown';
        verdictEventDate = dateStr;
        verdictEventInstrument = inst;
        verdictSummary = `Floating equity dipped to $${floatingEquityLow.toFixed(2)} (-${clampedMaeR.toFixed(2)}R mid-trade) during ${inst} on ${dateStr}, breaching the $${floor.toFixed(2)} floor before the trade recovered to ${outcomeLabel}.`;
        eventLabel = `FLOATING DD (${inst})`;
      } else if (dailyLossUsd > 0 && floatingDayPnlLow <= -dailyLossUsd) {
        if (dailyLossType === 'hard_breach') {
          blown = true;
          intradayEquityBreach = true;
          intradayDipBreach = true;
          balance = floatingEquityLow;
          dayPnl = floatingDayPnlLow;
          dailyTotals.set(dateStr, (dailyTotals.get(dateStr) || 0) - floatingDipUsd);
          verdict = 'BLOWN_DAILY_LOSS';
          verdictTitle = 'Account Blown — Intra-Trade Daily Limit';
          verdictEventDate = dateStr;
          verdictEventInstrument = inst;
          verdictSummary = `Floating daily loss dipped to -$${Math.abs(floatingDayPnlLow).toFixed(2)} (-${clampedMaeR.toFixed(2)}R mid-trade) during ${inst} on ${dateStr}, breaching the hard $${dailyLossUsd.toFixed(0)} daily limit before the trade recovered to ${outcomeLabel}.`;
          eventLabel = `FLOATING DLL (${inst})`;
        } else if (dailyLossType === 'soft_pause' && !dayLocked) {
          dayLocked = true;
          eventLabel = `Daily Pause (${dateStr})`;
        }
      }
    }

    if (intradayDipBreach) {
      tradesTaken++;
      losses++;
      totalFeesUsd += feesUsd;
      ledger.push({
        id: String(trade.id || trade.setup_id || `${dateStr}_${ledger.length}`),
        dateStr,
        timeStr,
        instrument: inst,
        displayUnit,
        bias,
        status: 'taken',
        outcomeLabel: `${outcomeLabel} (DIP)`,
        grossR: -clampedMaeR,
        used410Flatten,
        isNewsTrade,
        newsEventName,
        newsCapApplied: false,
        auditChanged,
        auditStatus: trade.audit_status || meta.audit_status || null,
        intradayDipBreach: true,
        contractsOrLots: units,
        actualRiskUsd: Number(actualRiskUsd.toFixed(2)),
        targetRiskUsd: riskUsd,
        overRisked,
        grossPnlUsd: Number((-clampedMaeR * actualRiskUsd).toFixed(2)),
        feesUsd: Number(feesUsd.toFixed(2)),
        slippageUsd: 0,
        netPnlUsd: Number((-(clampedMaeR * actualRiskUsd + feesUsd)).toFixed(2)),
        balanceAfter: Number(balance.toFixed(2)),
        floorAfter: Number(floor.toFixed(2)),
        dailyPnlAfter: Number(dayPnl.toFixed(2)),
      });
      equityCurve.push({
        idx: equityCurve.length,
        dateStr,
        balance: Number(balance.toFixed(2)),
        floor: Number(floor.toFixed(2)),
        target: targetBalance,
        eventLabel,
      });
      continue;
    }

    tradesTaken++;
    totalFeesUsd += feesUsd;
    totalSlippageUsd += slippageUsd;
    if (netPnlUsd > 0) wins++;
    else if (netPnlUsd < 0) losses++;

    // Real intraday trailing drawdown (e.g. Apex): trail unrealized open profit (MFE peak) before exit
    if (drawdownType === 'intraday_trailing' && !used410Flatten) {
      const mfeR = Number(trade.mfe ?? meta.mfe_r ?? 0);
      const peakOpenR = Number.isFinite(mfeR) && mfeR > baseR ? Math.min(mfeR, 6.0) : Math.max(0, baseR);
      if (peakOpenR > 0) {
        const unrealizedHigh = balance + peakOpenR * actualRiskUsd - feesUsd;
        if (unrealizedHigh > peakBalance) {
          peakBalance = unrealizedHigh;
          const candidateFloor = Math.min(lockCapFloor, peakBalance - maxDrawdownUsd);
          if (candidateFloor > floor) floor = candidateFloor;
        }
      }
    }

    balance += netPnlUsd;
    dayPnl += netPnlUsd;
    dailyTotals.set(dateStr, (dailyTotals.get(dateStr) || 0) + netPnlUsd);

    if (balance > peakBalance) {
      peakBalance = balance;
      if (drawdownType === 'intraday_trailing') {
        const candidateFloor = Math.min(lockCapFloor, peakBalance - maxDrawdownUsd);
        if (candidateFloor > floor) floor = candidateFloor;
      }
    }

    // Check Max Drawdown breach
    if (balance <= floor) {
      blown = true;
      verdict = 'BLOWN_MAX_DD';
      verdictTitle = 'Account Blown — Max Drawdown';
      verdictEventDate = dateStr;
      verdictEventInstrument = inst;
      verdictSummary = `Account dropped to $${balance.toFixed(2)}, breaching the ${drawdownType.replace('_', ' ')} floor of $${floor.toFixed(2)} on ${dateStr} (${inst} ${outcomeLabel}).`;
      eventLabel = `BLOWN (${inst})`;
    } else if (dailyLossUsd > 0 && dayPnl <= -dailyLossUsd) {
      if (dailyLossType === 'hard_breach') {
        blown = true;
        verdict = 'BLOWN_DAILY_LOSS';
        verdictTitle = 'Account Blown — Daily Loss Limit';
        verdictEventDate = dateStr;
        verdictEventInstrument = inst;
        verdictSummary = `Daily loss hit -$${Math.abs(dayPnl).toFixed(2)} on ${dateStr} (${inst}), breaching the hard $${dailyLossUsd.toFixed(0)} daily limit.`;
        eventLabel = `DAILY BREACH (${inst})`;
      } else if (dailyLossType === 'soft_pause' && !dayLocked) {
        dayLocked = true;
        eventLabel = `Daily Pause (${dateStr})`;
      }
    } else if (!hasPassedTarget && profitTargetUsd > 0 && balance >= targetBalance) {
      hasPassedTarget = true;
      passedDate = dateStr;
      passedInstrument = inst;
      eventLabel = `TARGET HIT (${dateStr})`;
    }

    ledger.push({
      id: String(trade.id || trade.setup_id || `${dateStr}_${ledger.length}`),
      dateStr,
      timeStr,
      instrument: inst,
      displayUnit,
      bias,
      status: 'taken',
      outcomeLabel,
      grossR: baseR,
      used410Flatten,
      isNewsTrade,
      newsEventName,
      newsCapApplied,
      auditChanged,
      auditStatus: trade.audit_status || meta.audit_status || null,
      contractsOrLots: units,
      actualRiskUsd: Number(actualRiskUsd.toFixed(2)),
      targetRiskUsd: riskUsd,
      overRisked,
      grossPnlUsd: Number(grossPnlUsd.toFixed(2)),
      feesUsd: Number(feesUsd.toFixed(2)),
      slippageUsd: Number(slippageUsd.toFixed(2)),
      netPnlUsd: Number(netPnlUsd.toFixed(2)),
      balanceAfter: Number(balance.toFixed(2)),
      floorAfter: Number(floor.toFixed(2)),
      dailyPnlAfter: Number(dayPnl.toFixed(2)),
    });

    equityCurve.push({
      idx: equityCurve.length,
      dateStr,
      balance: Number(balance.toFixed(2)),
      floor: Number(floor.toFixed(2)),
      target: targetBalance,
      eventLabel,
    });
  }

  // Final EOD floor check for the last day
  if (!blown && drawdownType === 'eod_trailing') {
    const candidateFloor = Math.min(lockCapFloor, balance - maxDrawdownUsd);
    if (candidateFloor > floor) floor = candidateFloor;
  }

  // Daily stats & Consistency check
  let worstDayDate = '—';
  let worstDayPnl = 0;
  let bestDayDate = '—';
  let bestDayPnl = 0;
  for (const [d, p] of dailyTotals.entries()) {
    if (p < worstDayPnl) {
      worstDayPnl = p;
      worstDayDate = d;
    }
    if (p > bestDayPnl) {
      bestDayPnl = p;
      bestDayDate = d;
    }
  }
  const netPnlUsd = balance - accountSize;
  const bestDayPctOfProfit =
    netPnlUsd > 0 && bestDayPnl > 0 ? Number(((bestDayPnl / netPnlUsd) * 100).toFixed(1)) : 0;

  const tradingDaysCount = dailyTotals.size;

  if (!blown) {
    if (hasPassedTarget && tradingDaysCount >= minTradingDays) {
      if (consistencyMaxPct > 0 && bestDayPctOfProfit > consistencyMaxPct) {
        verdict = 'CONSISTENCY_HOLD';
        verdictTitle = 'Target Hit — Consistency Rule Held';
        verdictEventDate = passedDate;
        verdictEventInstrument = passedInstrument;
        verdictSummary = `Reached $${balance.toFixed(2)} on ${passedDate}, but best day (${bestDayDate}: +$${bestDayPnl.toFixed(0)}) is ${bestDayPctOfProfit}% of total profit (max allowed: ${consistencyMaxPct}%). Need more steady profit days.`;
      } else {
        verdict = 'PASSED';
        verdictTitle = 'Passed Challenge';
        verdictEventDate = passedDate;
        verdictEventInstrument = passedInstrument;
        verdictSummary = `Hit the ${profitTargetPct}% profit target ($${targetBalance.toLocaleString()}) on ${passedDate} (${passedInstrument}) while staying above the $${floor.toFixed(0)} drawdown floor.`;
      }
    } else {
      verdict = 'SURVIVED';
      verdictTitle = 'Survived (Still Active)';
      verdictSummary =
        netPnlUsd >= 0
          ? `Account stayed safe above the $${floor.toFixed(0)} floor and ended at +$${netPnlUsd.toFixed(2)} (needs $${Math.max(0, targetBalance - balance).toFixed(0)} more to hit target).`
          : `Account stayed safe above the $${floor.toFixed(0)} floor and ended at -$${Math.abs(netPnlUsd).toFixed(2)}.`;
    }
  }

  const blockedByAsset: BlockedAssetSummary[] = Array.from(assetRiskTracker.entries())
    .map(([instrument, rec]) => {
      const sorted = [...rec.unitRisks].sort((a, b) => a - b);
      const minUnitRiskUsd = sorted.length > 0 ? sorted[0] : 0;
      const medianUnitRiskUsd = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)] : 0;
      const maxUnitRiskUsd = sorted.length > 0 ? sorted[sorted.length - 1] : 0;
      const idx90 = sorted.length > 0 ? Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9)) : 0;
      const unlock90RiskUsd = sorted.length > 0 ? sorted[idx90] : 0;
      return {
        instrument,
        unitLabel: rec.unitLabel,
        totalTrades: rec.totalTrades,
        blockedCount: rec.blockedCount,
        blockedPct: rec.totalTrades > 0 ? Number(((rec.blockedCount / rec.totalTrades) * 100).toFixed(1)) : 0,
        minUnitRiskUsd: Number(minUnitRiskUsd.toFixed(2)),
        medianUnitRiskUsd: Number(medianUnitRiskUsd.toFixed(2)),
        maxUnitRiskUsd: Number(maxUnitRiskUsd.toFixed(2)),
        unlock90RiskUsd: Math.ceil(unlock90RiskUsd),
        unlock100RiskUsd: Math.ceil(maxUnitRiskUsd),
      };
    })
    .filter((a) => a.blockedCount > 0)
    .sort((a, b) => b.blockedCount - a.blockedCount || b.blockedPct - a.blockedPct);

  const evalCount = wins + losses;
  return {
    verdict,
    verdictTitle,
    verdictSummary,
    verdictEventDate,
    verdictEventInstrument,
    intradayEquityBreach,
    startingBalance: accountSize,
    endingBalance: Number(balance.toFixed(2)),
    netPnlUsd: Number(netPnlUsd.toFixed(2)),
    peakBalance: Number(peakBalance.toFixed(2)),
    finalFloor: Number(floor.toFixed(2)),
    profitTargetUsd,
    maxDrawdownLimitUsd: maxDrawdownUsd,
    dailyLossLimitUsd: dailyLossUsd,
    tradesConsidered: filtered.length,
    tradesTaken,
    tradesSkipped,
    skippedTooExpensive,
    skippedNewsRule,
    skippedDailyLock,
    skippedMaxContracts,
    cappedMaxContracts,
    hasNewsMetadata,
    wins,
    losses,
    winRatePct: evalCount > 0 ? Number(((wins / evalCount) * 100).toFixed(1)) : 0,
    overRiskedCount,
    flattened410Count,
    newsTradesTaken,
    auditCorrectedCount,
    totalFeesUsd: Number(totalFeesUsd.toFixed(2)),
    totalSlippageUsd: Number(totalSlippageUsd.toFixed(2)),
    totalDragUsd: Number((totalFeesUsd + totalSlippageUsd).toFixed(2)),
    worstDayDate,
    worstDayPnl: Number(worstDayPnl.toFixed(2)),
    bestDayDate,
    bestDayPnl: Number(bestDayPnl.toFixed(2)),
    bestDayPctOfProfit,
    tradingDaysCount,
    maxMin1MicroCostSample: Number(maxMin1MicroCostSample.toFixed(2)),
    blockedByAsset,
    equityCurve,
    ledger,
  };
}

/**
 * Tests multiple realistic risk-per-trade amounts against the exact selected prop firm
 * account & rules to find the strongest safe risk level (or honestly report if none survives).
 */
export function analyzeRiskLevels(
  rawOutcomes: SimTradeInput[],
  baseConfig: PropSimConfig
): RiskRecommendationReport {
  const { accountSize, maxDrawdownPct, dailyLossPct } = baseConfig;
  const maxDdUsd =
    baseConfig.maxDrawdownUsdOverride !== undefined && baseConfig.maxDrawdownUsdOverride > 0
      ? baseConfig.maxDrawdownUsdOverride
      : (accountSize * maxDrawdownPct) / 100;
  const dllUsd =
    baseConfig.dailyLossUsdOverride !== undefined && baseConfig.dailyLossUsdOverride > 0
      ? baseConfig.dailyLossUsdOverride
      : dailyLossPct > 0
      ? (accountSize * dailyLossPct) / 100
      : maxDdUsd;
  const hardCeiling = Math.max(50, Math.min(maxDdUsd * 0.6, dllUsd * 0.8));

  const pctSteps = [0.001, 0.0015, 0.002, 0.0025, 0.0035, 0.005, 0.0075, 0.01, 0.0125, 0.015, 0.02];
  const fixedSeeds = baseConfig.market === 'futures'
    ? [50, 75, 100, 125, 150, 200, 250, 300, 400, 500]
    : [25, 50, 75, 100, 150, 200, 250, 350, 500];

  const pool = new Set<number>();
  for (const v of fixedSeeds) {
    if (v <= hardCeiling) pool.add(v);
  }
  for (const p of pctSteps) {
    const rounded = Math.round((accountSize * p) / 25) * 25;
    if (rounded >= 25 && rounded <= hardCeiling) pool.add(rounded);
  }
  const testRisks = Array.from(pool).sort((a, b) => a - b).slice(0, 10);
  if (testRisks.length === 0) testRisks.push(Math.max(25, Math.round(hardCeiling / 2)));

  const candidates: RiskCandidateRow[] = testRisks.map((r) => {
    const sim = runPropFirmSimulation(rawOutcomes, { ...baseConfig, riskUsd: r });
    const blockedPct =
      sim.tradesConsidered > 0 ? Number(((sim.skippedTooExpensive / sim.tradesConsidered) * 100).toFixed(1)) : 0;
    return {
      riskUsd: r,
      riskPctOfAccount: Number(((r / accountSize) * 100).toFixed(2)),
      verdict: sim.verdict,
      endingBalance: sim.endingBalance,
      netPnlUsd: sim.netPnlUsd,
      tradesTaken: sim.tradesTaken,
      blockedTooExpensive: sim.skippedTooExpensive,
      blockedPct,
      worstDayPnl: sim.worstDayPnl,
      maxDrawdownBufferLeftUsd: Number(Math.max(0, sim.endingBalance - sim.finalFloor).toFixed(0)),
    };
  });

  const passed = candidates
    .filter((c) => c.verdict === 'PASSED' || c.verdict === 'CONSISTENCY_HOLD')
    .sort((a, b) => (a.verdict === 'PASSED' ? -1 : 1) - (b.verdict === 'PASSED' ? -1 : 1) || b.netPnlUsd - a.netPnlUsd);

  const survivedPositive = candidates
    .filter((c) => c.verdict === 'SURVIVED' && c.netPnlUsd > 0)
    .sort((a, b) => b.netPnlUsd - a.netPnlUsd);

  const survivedAny = candidates
    .filter((c) => c.verdict === 'SURVIVED')
    .sort((a, b) => b.netPnlUsd - a.netPnlUsd);

  if (passed.length > 0) {
    const best = passed[0];
    return {
      recommendedRiskUsd: best.riskUsd,
      recommendedVerdict: best.verdict,
      recommendedReason:
        best.verdict === 'PASSED'
          ? `$${best.riskUsd}/trade (${best.riskPctOfAccount}%) passed the challenge on historical data with +$${best.netPnlUsd.toFixed(0)} net (${best.tradesTaken} trades taken, ${best.blockedTooExpensive} blocked).`
          : `$${best.riskUsd}/trade (${best.riskPctOfAccount}%) hit the profit target but tripped the consistency rule — steady smaller sizing keeps more profit days.`,
      candidates,
    };
  }

  if (survivedPositive.length > 0) {
    const best = survivedPositive[0];
    return {
      recommendedRiskUsd: best.riskUsd,
      recommendedVerdict: best.verdict,
      recommendedReason: `No tested risk hit the full profit target without blowing, so the safest profitable choice is $${best.riskUsd}/trade (${best.riskPctOfAccount}%): survived with +$${best.netPnlUsd.toFixed(0)} net and $${best.maxDrawdownBufferLeftUsd} buffer above the floor.`,
      candidates,
    };
  }

  if (survivedAny.length > 0) {
    const best = survivedAny[0];
    return {
      recommendedRiskUsd: best.riskUsd,
      recommendedVerdict: best.verdict,
      recommendedReason: `Under these rules and fees, no tested risk finished positive — $${best.riskUsd}/trade (${best.riskPctOfAccount}%) survived with the smallest drawdown ($${best.netPnlUsd.toFixed(0)} net). Consider reducing fees, tightening trade selection, or skipping high-volatility news.`,
      candidates,
    };
  }

  return {
    recommendedRiskUsd: null,
    recommendedVerdict: null,
    recommendedReason:
      'Every tested risk level blew this account under the selected rules & historical sequence. Try switching date window, turning on a news blackout, or lowering risk below the smallest tested tier.',
    candidates,
  };
}
