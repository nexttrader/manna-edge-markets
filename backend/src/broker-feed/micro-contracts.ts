export interface MicroContractSpec {
  miniSymbol: string;
  microSymbol: string;
  name: string;
  exchange: string;
  pointValue: number;
  tickSize: number;
  tickValue: number;
  miniRatio: number; // e.g., 10 means 10 micros = 1 mini
  projectXSearchText: string;
  supported: boolean;
  notes?: string;
}

export const MICRO_CONTRACT_SPECS: Record<string, MicroContractSpec> = {
  RTY: {
    miniSymbol: 'RTY',
    microSymbol: 'M2K',
    name: 'Micro E-mini Russell 2000',
    exchange: 'CME',
    pointValue: 5.0,
    tickSize: 0.1,
    tickValue: 0.5,
    miniRatio: 10,
    projectXSearchText: 'M2K',
    supported: true,
    notes: 'Ideal for $25K–$50K prop accounts (~$27 median stop risk per micro).'
  },
  CL: {
    miniSymbol: 'CL',
    microSymbol: 'MCL',
    name: 'Micro WTI Crude Oil',
    exchange: 'NYMEX',
    pointValue: 100.0,
    tickSize: 0.01,
    tickValue: 1.0,
    miniRatio: 10,
    projectXSearchText: 'MCL',
    supported: true,
    notes: 'Strong Intraday edge (~$65 median stop risk per micro). Keep Scalp OFF.'
  },
  NQ: {
    miniSymbol: 'NQ',
    microSymbol: 'MNQ',
    name: 'Micro E-mini Nasdaq-100',
    exchange: 'CME',
    pointValue: 2.0,
    tickSize: 0.25,
    tickValue: 0.5,
    miniRatio: 10,
    projectXSearchText: 'MNQ',
    supported: true,
    notes: 'High volatility (~$140–$200 median stop risk per micro). Best on $50K+.'
  },
  ES: {
    miniSymbol: 'ES',
    microSymbol: 'MES',
    name: 'Micro E-mini S&P 500',
    exchange: 'CME',
    pointValue: 5.0,
    tickSize: 0.25,
    tickValue: 1.25,
    miniRatio: 10,
    projectXSearchText: 'MES',
    supported: true,
    notes: 'Liquid index micro ($5/pt).'
  },
  YM: {
    miniSymbol: 'YM',
    microSymbol: 'MYM',
    name: 'Micro E-mini Dow',
    exchange: 'CBOT',
    pointValue: 0.5,
    tickSize: 1.0,
    tickValue: 0.5,
    miniRatio: 10,
    projectXSearchText: 'MYM',
    supported: true,
    notes: 'Granular index micro ($0.50/pt).'
  },
  GC: {
    miniSymbol: 'GC',
    microSymbol: 'MGC',
    name: 'Micro Gold',
    exchange: 'COMEX',
    pointValue: 10.0,
    tickSize: 0.1,
    tickValue: 1.0,
    miniRatio: 10,
    projectXSearchText: 'MGC',
    supported: true,
    notes: 'Gold micro ($10/pt).'
  },
  SI: {
    miniSymbol: 'SI',
    microSymbol: 'SIL',
    name: 'Micro Silver (1,000 oz)',
    exchange: 'COMEX',
    pointValue: 1000.0,
    tickSize: 0.005,
    tickValue: 5.0,
    miniRatio: 5,
    projectXSearchText: 'SIL',
    supported: true,
    notes: '1/5th size (~$350 median stop risk per micro). Recommended for $100K+ accounts only.'
  },
  ZN: {
    miniSymbol: 'ZN',
    microSymbol: 'ZN',
    name: '10-Year T-Note (No Price-Matched Micro)',
    exchange: 'CBOT',
    pointValue: 1000.0,
    tickSize: 0.015625,
    tickValue: 15.625,
    miniRatio: 1,
    projectXSearchText: 'ZN',
    supported: false,
    notes: 'No 1/10th price micro on Tradovate/ProjectX (10Y is yield-quoted). Excluded by default.'
  }
};

export function normalizeInstrumentKey(instrument: string): string {
  return String(instrument || '')
    .toUpperCase()
    .replace(/=F$/i, '')
    .replace(/^\/+/, '')
    .trim();
}

export function getMicroContractSpec(instrument: string): MicroContractSpec | null {
  const key = normalizeInstrumentKey(instrument);
  if (MICRO_CONTRACT_SPECS[key]) {
    return MICRO_CONTRACT_SPECS[key];
  }
  // Allow direct lookup if someone passes micro symbol already
  const byMicro = Object.values(MICRO_CONTRACT_SPECS).find(
    (s) => s.microSymbol === key
  );
  return byMicro || null;
}

export function roundToTick(price: number, tickSize: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(tickSize) || tickSize <= 0) {
    return price;
  }
  const rounded = Math.round(price / tickSize) * tickSize;
  const decimals = Math.max(0, (tickSize.toString().split('.')[1] || '').length);
  return Number(rounded.toFixed(Math.min(6, decimals)));
}

export interface MicroSizingInput {
  instrument: string;
  entryPrice: number;
  stopPrice: number;
  tp1Price: number;
  tp2Price?: number | null;
  riskUsd: number;
  maxOverRiskMultiplier: number;
  maxContractsPerTrade: number;
  forceMicroMapping: boolean;
}

export interface MicroSizingResult {
  allowed: boolean;
  reason?: string;
  spec: MicroContractSpec | null;
  targetSymbol: string;
  contracts: number;
  slPoints: number;
  oneContractRiskUsd: number;
  estimatedRiskUsd: number;
  overRiskWarning: boolean;
  roundedEntry: number;
  roundedStop: number;
  roundedTp1: number;
  roundedTp2: number | null;
}

export function calculateMicroSizing(input: MicroSizingInput): MicroSizingResult {
  const spec = getMicroContractSpec(input.instrument);
  if (!spec) {
    return {
      allowed: false,
      reason: `Unsupported futures instrument "${input.instrument}" (no micro contract spec registered).`,
      spec: null,
      targetSymbol: input.instrument,
      contracts: 0,
      slPoints: 0,
      oneContractRiskUsd: 0,
      estimatedRiskUsd: 0,
      overRiskWarning: false,
      roundedEntry: input.entryPrice,
      roundedStop: input.stopPrice,
      roundedTp1: input.tp1Price,
      roundedTp2: input.tp2Price ?? null
    };
  }

  if (input.forceMicroMapping && !spec.supported) {
    return {
      allowed: false,
      reason: `${spec.miniSymbol} has no price-matched Micro contract (${spec.notes || 'excluded'}).`,
      spec,
      targetSymbol: spec.microSymbol,
      contracts: 0,
      slPoints: 0,
      oneContractRiskUsd: 0,
      estimatedRiskUsd: 0,
      overRiskWarning: false,
      roundedEntry: input.entryPrice,
      roundedStop: input.stopPrice,
      roundedTp1: input.tp1Price,
      roundedTp2: input.tp2Price ?? null
    };
  }

  const roundedEntry = roundToTick(input.entryPrice, spec.tickSize);
  const roundedStop = roundToTick(input.stopPrice, spec.tickSize);
  const roundedTp1 = roundToTick(input.tp1Price, spec.tickSize);
  const roundedTp2 =
    input.tp2Price != null && Number.isFinite(input.tp2Price)
      ? roundToTick(input.tp2Price, spec.tickSize)
      : null;

  const slPoints = Math.abs(roundedEntry - roundedStop);
  if (!Number.isFinite(slPoints) || slPoints <= 0) {
    return {
      allowed: false,
      reason: `Invalid stop distance (entry=${roundedEntry}, stop=${roundedStop}).`,
      spec,
      targetSymbol: spec.microSymbol,
      contracts: 0,
      slPoints: 0,
      oneContractRiskUsd: 0,
      estimatedRiskUsd: 0,
      overRiskWarning: false,
      roundedEntry,
      roundedStop,
      roundedTp1,
      roundedTp2
    };
  }

  const pointValue = input.forceMicroMapping ? spec.pointValue : spec.pointValue * spec.miniRatio;
  const targetSymbol = input.forceMicroMapping ? spec.microSymbol : spec.miniSymbol;
  const oneContractRiskUsd = Number((slPoints * pointValue).toFixed(2));
  const riskUsd = Math.max(1, Number(input.riskUsd) || 0);
  const maxAllowedSingleRisk = Number((riskUsd * Math.max(1, input.maxOverRiskMultiplier || 1.25)).toFixed(2));

  let contracts = Math.floor(riskUsd / oneContractRiskUsd);
  let overRiskWarning = false;

  if (contracts < 1) {
    if (oneContractRiskUsd <= maxAllowedSingleRisk) {
      contracts = 1;
      overRiskWarning = true;
    } else {
      return {
        allowed: false,
        reason: `1 ${targetSymbol} stop risk ($${oneContractRiskUsd.toFixed(2)}) exceeds max cap ($${maxAllowedSingleRisk.toFixed(2)} = ${input.maxOverRiskMultiplier}× $${riskUsd}). Auto-skipped.`,
        spec,
        targetSymbol,
        contracts: 0,
        slPoints: Number(slPoints.toFixed(4)),
        oneContractRiskUsd,
        estimatedRiskUsd: 0,
        overRiskWarning: true,
        roundedEntry,
        roundedStop,
        roundedTp1,
        roundedTp2
      };
    }
  }

  const maxCap = Math.max(1, Math.floor(input.maxContractsPerTrade || 15));
  contracts = Math.min(contracts, maxCap);
  const estimatedRiskUsd = Number((contracts * oneContractRiskUsd).toFixed(2));

  return {
    allowed: true,
    spec,
    targetSymbol,
    contracts,
    slPoints: Number(slPoints.toFixed(4)),
    oneContractRiskUsd,
    estimatedRiskUsd,
    overRiskWarning,
    roundedEntry,
    roundedStop,
    roundedTp1,
    roundedTp2
  };
}
