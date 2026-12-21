import { queryDb } from '../db/database';
import { getCachedEdgeFinderScorecardSync, type AssetEdgeScorecard } from '../edge-finder/edge-finder-service';
import { computeSignalCardConfluence } from '../edge-finder/confluence-analytics';

export interface BiasFlipCheckResult {
  flippedNow: boolean;
  alreadyFlagged: boolean;
  updatedMetadata: string | null;
}

export const TRUE_OPPOSITE_INTRADAY_THRESHOLD = 2.0;

const alertedSetupIds = new Set<string>();

/**
 * Pure check deciding whether an open trade qualifies for the red Bias-Flip warning.
 * Only triggers when:
 *  - Trade is NOT already protected at breakeven or in runner state (TP1 locked in)
 *  - Intraday Edge Finder bias has flipped to a TRUE opposite directional bias (|score| >= 2.0),
 *    never on a Neutral drift (0.5..1.99).
 */
export function shouldTriggerBiasFlipWarning(params: {
  bias: string;
  intradayScore: number | null | undefined;
  biasLabel: string | null | undefined;
  categoryKey: string;
  isBreakeven?: boolean | number | null;
  signalState?: string | null;
}): boolean {
  if (params.isBreakeven === true || Number(params.isBreakeven) === 1) {
    return false;
  }
  if (String(params.signalState || '').toLowerCase() === 'runner') {
    return false;
  }
  if (params.categoryKey !== 'COUNTER_MACRO_BIAS') {
    return false;
  }
  if (String(params.biasLabel || '').toLowerCase().includes('neutral')) {
    return false;
  }
  const score = Number(params.intradayScore);
  if (!Number.isFinite(score)) {
    return false;
  }
  const isLong = String(params.bias || 'long').toLowerCase() === 'long';
  return isLong
    ? score <= -TRUE_OPPOSITE_INTRADAY_THRESHOLD
    : score >= TRUE_OPPOSITE_INTRADAY_THRESHOLD;
}

/**
 * Checks an open (active) trade against the current Edge Finder scorecard.
 * If the big-picture Edge Finder bias has flipped to a TRUE opposite bias (|intradayScore| >= 2.0)
 * against an unprotected open trade:
 *  - Stamps plain-English warning fields onto metadata (once per trade)
 *  - Sends a one-time IN-APP notification ONLY (never touches Telegram)
 */
export async function checkAndFlagInAppBiasFlip(params: {
  setupId: string;
  instrument: string;
  bias: string;
  tradingStyle: 'SCALP' | 'INTRADAY' | 'SWING';
  metadataStr: string | null | undefined;
  scorecard?: AssetEdgeScorecard | null;
  isBreakeven?: boolean | number | null;
  signalState?: string | null;
  nowIso?: string;
}): Promise<BiasFlipCheckResult> {
  if (process.env.NODE_ENV === 'test') {
    return { flippedNow: false, alreadyFlagged: false, updatedMetadata: params.metadataStr ?? null };
  }

  let meta: Record<string, any> = {};
  if (typeof params.metadataStr === 'string' && params.metadataStr.trim()) {
    try {
      meta = JSON.parse(params.metadataStr);
    } catch {
      meta = {};
    }
  }

  if (meta.macro_bias_flipped === true) {
    return { flippedNow: false, alreadyFlagged: true, updatedMetadata: params.metadataStr ?? null };
  }

  // Skip already-protected trades (breakeven or TP1 runner locked in)
  if (
    params.isBreakeven === true ||
    Number(params.isBreakeven) === 1 ||
    String(params.signalState || '').toLowerCase() === 'runner'
  ) {
    return { flippedNow: false, alreadyFlagged: false, updatedMetadata: params.metadataStr ?? null };
  }

  const sc = params.scorecard || getCachedEdgeFinderScorecardSync(params.instrument);
  if (!sc) {
    return { flippedNow: false, alreadyFlagged: false, updatedMetadata: params.metadataStr ?? null };
  }

  const conf = computeSignalCardConfluence(params.bias, sc);
  const shouldWarn = shouldTriggerBiasFlipWarning({
    bias: params.bias,
    intradayScore: conf.intradayScore,
    biasLabel: conf.biasLabel,
    categoryKey: conf.categoryKey,
    isBreakeven: params.isBreakeven,
    signalState: params.signalState
  });
  if (!shouldWarn) {
    return { flippedNow: false, alreadyFlagged: false, updatedMetadata: params.metadataStr ?? null };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const dirWord = String(params.bias || 'long').toLowerCase() === 'long' ? 'Buy' : 'Sell';
  const plainNote = `Big-picture market bias flipped to ${conf.biasLabel} against this open ${dirWord} trade. Consider tightening your stop or locking in risk.`;

  meta.macro_bias_flipped = true;
  meta.macro_bias_flipped_at = nowIso;
  meta.macro_bias_flip_note = plainNote;
  meta.macro_bias_flip_label = conf.biasLabel;

  const updatedMetadata = JSON.stringify(meta);

  // One-time IN-APP notification (never Telegram!)
  if (!alertedSetupIds.has(params.setupId)) {
    alertedSetupIds.add(params.setupId);
    try {
      const activeUsers = await queryDb<{ id: string }>(
        `SELECT id FROM user_profiles WHERE status = 'active' AND deleted_at IS NULL LIMIT 200`
      );
      const title = `Heads Up: ${params.instrument} (${params.tradingStyle}) Bias Flipped`;
      const message = `${params.instrument} ${dirWord} is still open, and Edge Finder just flipped opposite (${conf.biasLabel}). Historically ~20% of true opposite-bias Intraday trades win (vs ~31% aligned) — consider protecting your stop.`;
      for (const u of activeUsers) {
        const nid = `notif_bflip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        await queryDb(
          `INSERT INTO notifications (id, user_id, type, title, message, is_read, created_at)
           VALUES (?, ?, 'bias_flip_warning', ?, ?, 0, ?)`,
          [nid, u.id, title, message, nowIso]
        ).catch(() => {});
      }
    } catch {
      // Never block lifecycle evaluation if in-app notification write fails
    }
  }

  return { flippedNow: true, alreadyFlagged: false, updatedMetadata };
}
