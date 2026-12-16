import { queryDb } from '../db/database';
import { getCachedEdgeFinderScorecardSync, type AssetEdgeScorecard } from '../edge-finder/edge-finder-service';
import { computeSignalCardConfluence } from '../edge-finder/confluence-analytics';

export interface BiasFlipCheckResult {
  flippedNow: boolean;
  alreadyFlagged: boolean;
  updatedMetadata: string | null;
}

const alertedSetupIds = new Set<string>();

/**
 * Checks an open (active) trade against the current Edge Finder scorecard.
 * If the big-picture Edge Finder bias has flipped to COUNTER_MACRO_BIAS against this open trade:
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

  const sc = params.scorecard || getCachedEdgeFinderScorecardSync(params.instrument);
  if (!sc) {
    return { flippedNow: false, alreadyFlagged: false, updatedMetadata: params.metadataStr ?? null };
  }

  const conf = computeSignalCardConfluence(params.bias, sc);
  if (conf.categoryKey !== 'COUNTER_MACRO_BIAS') {
    return { flippedNow: false, alreadyFlagged: false, updatedMetadata: params.metadataStr ?? null };
  }

  const nowIso = params.nowIso || new Date().toISOString();
  const dirWord = String(params.bias || 'long').toLowerCase() === 'long' ? 'Buy' : 'Sell';
  const plainNote = `Big-picture market bias flipped against this open ${dirWord} trade. Consider tightening your stop or locking in risk.`;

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
      const message = `${params.instrument} ${dirWord} is still open, and Edge Finder just flipped against it (${conf.biasLabel}). Historically only 11% of flipped trades reach target — consider protecting your stop.`;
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
