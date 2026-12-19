import fs from 'fs';
import path from 'path';
import { queryDb } from './database';
import { dbCache } from './cache';
import { EdgeSetup, InvalidationAudit, PublishRun, Outcome } from '../discovery/types';
import { saveSignalsSnapshot } from './signal-snapshot-restore';
import { getCurrentKillzone } from '../scheduler/killzone-mapper';

// ── Active Setup Queries ──

export async function getActiveSetups(market: string): Promise<EdgeSetup[]> {
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    return await dbCache.cached('setups', `active:${market}`, 10_000, () =>
        queryDb<EdgeSetup>(
            `SELECT * FROM ${table} WHERE superseded = 0 AND signal_state IN ('awaiting_entry', 'active') AND NOT EXISTS (SELECT 1 FROM outcomes o WHERE o.setup_id = ${table}.id)`
        )
    );
}

export async function getAllActiveSetups(): Promise<EdgeSetup[]> {
    const [futures, forex] = await Promise.all([
        getActiveSetups('futures'),
        getActiveSetups('forex')
    ]);
    return [...futures, ...forex];
}

export async function getSetupById(id: string, market: string): Promise<EdgeSetup | undefined> {
    const primaryTable = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    const fallbackTable = market === 'forex' ? 'edge_setups' : 'forex_edge_setups';
    let rows = await queryDb<EdgeSetup>(`SELECT * FROM ${primaryTable} WHERE id = ?`, [id]);
    if (!rows.length) {
        rows = await queryDb<EdgeSetup>(`SELECT * FROM ${fallbackTable} WHERE id = ?`, [id]);
    }
    return rows.length > 0 ? rows[0] : undefined;
}

export async function getSetupsByInstrument(instrument: string, market: string): Promise<EdgeSetup[]> {
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    return await queryDb<EdgeSetup>(`SELECT * FROM ${table} WHERE instrument = ? AND superseded = 0 AND signal_state IN ('awaiting_entry', 'active')`, [instrument]);
}

export async function getSetupsByState(state: string): Promise<EdgeSetup[]> {
    return await dbCache.cached('setups', `state:${state}`, 10_000, async () => {
        // Use COALESCE so the stored market column takes priority; only fall back to the literal if the column is NULL.
        const [futures, forex] = await Promise.all([
            queryDb<EdgeSetup>(`SELECT *, COALESCE(market, 'futures') AS market FROM edge_setups WHERE signal_state = ?`, [state]),
            queryDb<EdgeSetup>(`SELECT *, COALESCE(market, 'forex') AS market FROM forex_edge_setups WHERE signal_state = ?`, [state])
        ]);
        return [...futures, ...forex];
    });
}

export async function countActiveSetupsForInstrument(instrument: string, market: string, strategyId?: string): Promise<number> {
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    if (strategyId) {
        const rows = await queryDb<{ count: string | number }>(`SELECT COUNT(*) as count FROM ${table} WHERE instrument = ? AND (strategy_id = ? OR (strategy_id IS NULL AND ? = 'sentinel_v2')) AND superseded = 0 AND signal_state IN ('awaiting_entry', 'active')`, [instrument, strategyId, strategyId]);
        return rows.length > 0 ? Number(rows[0].count) : 0;
    }
    const rows = await queryDb<{ count: string | number }>(`SELECT COUNT(*) as count FROM ${table} WHERE instrument = ? AND superseded = 0 AND signal_state IN ('awaiting_entry', 'active')`, [instrument]);
    return rows.length > 0 ? Number(rows[0].count) : 0;
}

export async function getPastSetups(market: string, limit: number = 50): Promise<EdgeSetup[]> {
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    return await dbCache.cached('setups', `past:${market}:${limit}`, 15_000, () =>
        queryDb<EdgeSetup>(`SELECT * FROM ${table} WHERE signal_state IN ('invalidated', 'superseded', 'resolved') ORDER BY created_at DESC LIMIT ?`, [limit])
    );
}

export async function getAllPastSetups(limit: number = 50): Promise<EdgeSetup[]> {
    const futures = await getPastSetups('futures', limit);
    const forex = await getPastSetups('forex', limit);
    return [...futures, ...forex]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
}

// ── Setup Mutations ──

export async function insertSetup(setup: EdgeSetup, market: string): Promise<void> {
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    const keys = Object.keys(setup).filter(k => setup[k as keyof EdgeSetup] !== undefined);
    const values = keys.map(k => setup[k as keyof EdgeSetup]);
    const placeholders = keys.map(() => '?').join(', ');
    // Use standard UPSERT syntax compatible with both PostgreSQL and SQLite ≥ 3.24
    const nonIdKeys = keys.filter(k => k !== 'id');
    const setClause = nonIdKeys.map(k => `${k} = excluded.${k}`).join(', ');
    const query = `INSERT INTO ${table} (${keys.join(', ')}) VALUES (${placeholders}) ON CONFLICT (id) DO UPDATE SET ${setClause}`;
    await queryDb(query, values);
    
    // Auto update snapshot
    try {
        const active = await getAllActiveSetups();
        await saveSignalsSnapshot(active);
    } catch {}

    // Persist live EdgeFinder Signal Card Confluence classification at signal creation
    if (process.env.NODE_ENV !== 'test') {
        import('../edge-finder/confluence-analytics')
            .then(({ captureLiveSignalConfluence }) =>
                captureLiveSignalConfluence({
                    setupId: setup.id,
                    sourceTable: table as 'edge_setups' | 'forex_edge_setups',
                    instrument: setup.instrument,
                    market: market || setup.market || 'futures',
                    tradingStyle: 'INTRADAY',
                    strategyId: setup.strategy_id || 'sentinel_v2',
                    bias: setup.bias || 'long',
                    createdAt: setup.created_at || new Date().toISOString()
                })
            )
            .catch(() => {});

        import('../edge-finder/research-engine')
            .then(({ enqueueSignalCreationVector }) =>
                enqueueSignalCreationVector({
                    setupId: setup.id,
                    sourceTable: table as 'edge_setups' | 'forex_edge_setups',
                    instrument: setup.instrument,
                    market: market || setup.market || 'futures',
                    tradingStyle: 'INTRADAY',
                    strategyId: setup.strategy_id || 'sentinel_v2',
                    bias: setup.bias || 'long',
                    killzoneOrigin: setup.killzone_origin || null,
                    createdAt: setup.created_at || new Date().toISOString(),
                    deliveredAt: new Date().toISOString(),
                    convictionScore: setup.conviction_score ?? null,
                    liquidityScore: setup.liquidity_score ?? null,
                    rMultiple1: setup.r_multiple_1 ?? null,
                    rMultiple2: setup.r_multiple_2 ?? null,
                    metadata: setup.metadata ?? null
                })
            )
            .catch(() => {});
    }
}


export const createSetup = async (setup: EdgeSetup, market?: string): Promise<void> => {
    const m = market || setup.market || 'futures';
    await insertSetup(setup, m);
};

export async function updateSetupState(id: string, market: string, state: string, fields?: Partial<EdgeSetup>): Promise<void> {
    const primaryTable = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    const fallbackTable = market === 'forex' ? 'edge_setups' : 'forex_edge_setups';
    const updates: Record<string, any> = { signal_state: state, ...fields };
    const keys = Object.keys(updates);
    const values = Object.values(updates);
    const setClause = keys.map(k => `${k} = ?`).join(', ');
    await queryDb(`UPDATE ${primaryTable} SET ${setClause} WHERE id = ?`, [...values, id]);
    await queryDb(`UPDATE ${fallbackTable} SET ${setClause} WHERE id = ?`, [...values, id]);

    if (
        process.env.NODE_ENV !== 'test' &&
        (state === 'invalidated' || state === 'superseded' || state === 'expired' || state === 'resolved' || state === 'runner')
    ) {
        import('../edge-finder/research-engine')
            .then(({ enqueueSignalExitVector }) =>
                enqueueSignalExitVector({
                    setupId: id,
                    instrument: fields?.instrument || null,
                    bias: fields?.bias || null,
                    exitState: state as 'resolved' | 'runner' | 'invalidated' | 'superseded' | 'expired',
                    exitReason: fields?.invalidation_reason || state,
                    exitAt: fields?.resolved_at || new Date().toISOString(),
                    entryTriggeredAt: fields?.entry_triggered_at || null
                })
            )
            .catch(() => {});
    }

    // Auto update snapshot
    try {
        const active = await getAllActiveSetups();
        await saveSignalsSnapshot(active);
    } catch {}
}

export async function updateSetup(setup: EdgeSetup): Promise<void> {
    const market = setup.market || 'futures';
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    await queryDb(`UPDATE ${table} SET 
        signal_state = ?, entry_triggered_at = ?, entry_price_recorded = ?,
        entry_price_executed = ?, superseded = ?, superseded_by = ?,
        invalidation_reason = ?, invalidation_detail = ?, tradable = ?,
        metadata = ?
        WHERE id = ?`, [
        setup.signal_state, setup.entry_triggered_at || null, setup.entry_price_recorded || null,
        setup.entry_price_executed || null, setup.superseded, setup.superseded_by || null,
        setup.invalidation_reason || null, setup.invalidation_detail || null, setup.tradable,
        setup.metadata || null, setup.id
    ]);

    // Auto update snapshot
    try {
        const active = await getAllActiveSetups();
        await saveSignalsSnapshot(active);
    } catch {}
}

// ── Invalidation Audit ──

export async function insertInvalidationAudit(audit: InvalidationAudit): Promise<void> {
    await queryDb(`INSERT INTO invalidation_audit (id, setup_id, instrument, setup_market, run_id, timestamp, reason_code, detail, previous_state, new_state, created_by) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        audit.id, audit.setup_id, audit.instrument || null, audit.setup_market, audit.run_id || null,
        audit.timestamp, audit.reason_code, audit.detail || null,
        audit.previous_state || null, audit.new_state || null, audit.created_by || null
    ]);
}

export const createInvalidationAudit = insertInvalidationAudit;

export async function getRecentInvalidations(limit: number = 50): Promise<any[]> {
    return await dbCache.cached('invalidations', `recent:${limit}`, 15_000, async () => {
        const records = await queryDb<any>(
            `SELECT ia.*, e.instrument AS e_instrument, f.instrument AS f_instrument, e.bias AS e_bias, f.bias AS f_bias
             FROM invalidation_audit ia
             LEFT JOIN edge_setups e ON ia.setup_id = e.id
             LEFT JOIN forex_edge_setups f ON ia.setup_id = f.id
             ORDER BY ia.timestamp DESC LIMIT ?`,
            [limit]
        );
        return records.map((r: any) => {
            const { e_instrument, f_instrument, e_bias, f_bias, ...auditRow } = r;
            const symbol = auditRow.instrument || e_instrument || f_instrument;
            return {
                ...auditRow,
                instrument: symbol || (auditRow.setup_market === 'forex' ? 'EUR/USD' : 'NQ'),
                bias: e_bias ?? f_bias ?? undefined
            };
        });
    });
}

export async function getSetupHistory(setupId: string, market: string): Promise<InvalidationAudit[]> {
    return await queryDb<InvalidationAudit>(`SELECT * FROM invalidation_audit WHERE setup_id = ? AND setup_market = ? ORDER BY timestamp ASC`, [setupId, market]);
}

export async function getInvalidationsByRun(runId: string): Promise<InvalidationAudit[]> {
    return await queryDb<InvalidationAudit>(`SELECT * FROM invalidation_audit WHERE run_id = ? ORDER BY timestamp ASC`, [runId]);
}

export async function getInvalidationStats(): Promise<{ total: number, byReason: Record<string, number>, last24h: number }> {
    return await dbCache.cached('invalidations', 'stats', 30_000, async () => {
        const totalRows = await queryDb<{ c: string | number }>(`SELECT COUNT(*) as c FROM invalidation_audit`);
        const total = totalRows.length > 0 ? Number(totalRows[0].c) : 0;
        const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
        const last24hRows = await queryDb<{ c: string | number }>(`SELECT COUNT(*) as c FROM invalidation_audit WHERE timestamp > ?`, [cutoff]);
        const last24h = last24hRows.length > 0 ? Number(last24hRows[0].c) : 0;
        const reasons = await queryDb<{ reason_code: string, c: string | number }>(`SELECT reason_code, COUNT(*) as c FROM invalidation_audit GROUP BY reason_code`);
        const byReason: Record<string, number> = {};
        for (const r of reasons) { byReason[r.reason_code] = Number(r.c); }
        return { total, byReason, last24h };
    }, { clone: false });
}

// ── Publish Runs ──

export async function insertPublishRun(run: any): Promise<void> {
    await queryDb(`INSERT INTO publish_runs (id, run_timestamp, killzone, market, run_mode, run_state, setups_created, setups_invalidated, setups_preserved, summary_json, error_detail, trigger_type, created_at) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        run.id, run.run_timestamp, run.killzone, run.market || null,
        run.run_mode, run.run_state, run.setups_created || 0, run.setups_invalidated || 0,
        run.setups_preserved || 0, run.summary_json || null, run.error_detail || null,
        run.trigger_type || 'scheduled', run.created_at
    ]);
}

export const createPublishRun = async (run: any): Promise<void> => {
    const pr: any = {
        id: run.id,
        run_timestamp: run.run_timestamp || run.created_at || new Date().toISOString(),
        killzone: run.killzone || run.killzone_id || 'unknown',
        market: run.market,
        run_mode: run.run_mode || run.mode || 'live',
        run_state: run.run_state || run.state || 'running',
        setups_created: run.setups_created || 0,
        setups_invalidated: run.setups_invalidated || 0,
        setups_preserved: run.setups_preserved || 0,
        summary_json: run.summary_json,
        error_detail: run.error_detail,
        trigger_type: run.trigger_type || 'scheduled',
        created_at: run.created_at || new Date().toISOString()
    };
    await insertPublishRun(pr);
};

export async function updatePublishRun(idOrRun: string | any, updates?: Partial<PublishRun>): Promise<void> {
    if (typeof idOrRun === 'string' && updates) {
        const keys = Object.keys(updates);
        const values = Object.values(updates);
        const setClause = keys.map(k => `${k} = ?`).join(', ');
        await queryDb(`UPDATE publish_runs SET ${setClause} WHERE id = ?`, [...values, idOrRun]);
    } else if (typeof idOrRun === 'object') {
        const run = idOrRun;
        await queryDb(`UPDATE publish_runs SET run_state = ?, setups_created = ?, setups_invalidated = ?, setups_preserved = ?, summary_json = ?, error_detail = ? WHERE id = ?`, [
            run.run_state || run.state || 'completed',
            run.setups_created || run.stats?.created || 0,
            run.setups_invalidated || run.stats?.invalidated || 0,
            run.setups_preserved || run.stats?.preserved || 0,
            run.summary_json || (run.stats ? JSON.stringify(run.stats) : null),
            run.error_detail || null,
            run.id
        ]);
    }
}

export async function getPublishRun(id: string): Promise<PublishRun | undefined> {
    const rows = await queryDb<PublishRun>(`SELECT * FROM publish_runs WHERE id = ?`, [id]);
    return rows.length > 0 ? rows[0] : undefined;
}

export async function getRecentPublishRuns(limit: number = 20): Promise<PublishRun[]> {
    return await dbCache.cached('publish_runs', `recent:${limit}`, 15_000, () =>
        queryDb<PublishRun>(`SELECT * FROM publish_runs ORDER BY created_at DESC LIMIT ?`, [limit])
    );
}

export async function getSetupsByRun(runId: string): Promise<EdgeSetup[]> {
    const futures = await queryDb<EdgeSetup>(`SELECT * FROM edge_setups WHERE created_by_run = ?`, [runId]);
    const forex = await queryDb<EdgeSetup>(`SELECT * FROM forex_edge_setups WHERE created_by_run = ?`, [runId]);
    return [...futures, ...forex];
}

// ── Outcomes ──

export async function insertOutcome(outcome: Outcome): Promise<void> {
    await queryDb(`INSERT INTO outcomes (id, setup_id, setup_market, run_id, outcome_type, execution_price, execution_time, realized_pl, mae, mfe, highest_price, lowest_price, bars_held, duration_min, exit_reason, strategy_id, was_runner, runner_realized_r, is_breakeven, notes, created_at) 
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
        outcome.id, outcome.setup_id, outcome.setup_market, outcome.run_id || null,
        outcome.outcome_type, outcome.execution_price || null, outcome.execution_time || null,
        outcome.realized_pl || null, outcome.mae || null, outcome.mfe || null,
        outcome.highest_price || null, outcome.lowest_price || null,
        outcome.bars_held || null, outcome.duration_min || null, outcome.exit_reason || null,
        outcome.strategy_id || 'sentinel_v2',
        (outcome as any).was_runner || 0,
        (outcome as any).runner_realized_r || 0.0,
        (outcome as any).is_breakeven || 0,
        outcome.notes || null, outcome.created_at
    ]);
}

export const createOutcome = async (outcome: any): Promise<void> => {
    const rawStratId = outcome.strategy_id || 'sentinel_v2';
    const analyticsStratId = rawStratId;
    const o: Outcome = {
        id: outcome.id,
        setup_id: outcome.setup_id,
        setup_market: outcome.setup_market || 'futures',
        strategy_id: analyticsStratId,
        outcome_type: outcome.outcome_type,
        execution_price: outcome.execution_price,
        execution_time: outcome.execution_time || outcome.resolved_at || new Date().toISOString(),
        realized_pl: outcome.realized_pl,
        mae: outcome.mae,
        mfe: outcome.mfe,
        highest_price: outcome.highest_price,
        lowest_price: outcome.lowest_price,
        bars_held: outcome.bars_held,
        duration_min: outcome.duration_min,
        exit_reason: outcome.exit_reason,
        notes: outcome.notes,
        created_at: outcome.created_at || new Date().toISOString()
    };
    (o as any).was_runner = outcome.was_runner || 0;
    (o as any).runner_realized_r = outcome.runner_realized_r || 0.0;
    (o as any).is_breakeven = outcome.is_breakeven || 0;
    await insertOutcome(o);

    if (process.env.NODE_ENV !== 'test') {
        import('../edge-finder/research-engine')
            .then(({ enqueueSignalExitVector }) =>
                enqueueSignalExitVector({
                    setupId: o.setup_id,
                    exitState: (o as any).was_runner ? 'runner' : 'resolved',
                    exitReason: o.outcome_type,
                    exitAt: o.execution_time || o.created_at,
                    realizedR: o.realized_pl ?? null,
                    wasRunner: (o as any).was_runner || 0,
                    mae: o.mae ?? null,
                    mfe: o.mfe ?? null,
                    barsHeld: o.bars_held ?? null,
                    durationMin: o.duration_min ?? null
                })
            )
            .catch(() => {});
    }

    // ── Backfill client tag outcomes ──────────────────────────────────────────
    // When a tagged signal resolves, mark its outcome so Super Admin can compute accuracy.
    try {
      const typeStr = String(outcome.outcome_type || '').toLowerCase();
      const isWin = typeStr.includes('tp1') || typeStr.includes('tp2');
      const outcomeR = outcome.realized_pl ?? (isWin ? (outcome.r_multiple_1 || 2.0) : typeStr.includes('sl') || typeStr.includes('stop') ? -1.0 : 0.0);
      await queryDb(
        `UPDATE client_signal_tags SET outcome_type = ?, outcome_r = ?, outcome_resolved_at = ?, was_correct = ? WHERE setup_id = ? AND outcome_type IS NULL`,
        [outcome.outcome_type, outcomeR, new Date().toISOString(), isWin ? 1 : 0, outcome.setup_id]
      );
    } catch { /* non-critical, never block outcome writes */ }
};

export async function updateOutcomeBySetupId(setupId: string, updates: Partial<Outcome>): Promise<void> {
    const keys = Object.keys(updates);
    const values = Object.values(updates);
    const setClause = keys.map(k => `${k} = ?`).join(', ');
    await queryDb(`UPDATE outcomes SET ${setClause} WHERE setup_id = ?`, [...values, setupId]);
}

export async function getOutcomesBySetup(setupId: string): Promise<Outcome[]> {
    return await queryDb<Outcome>(`SELECT * FROM outcomes WHERE setup_id = ?`, [setupId]);
}

export async function getOutcomesByRun(runId: string): Promise<Outcome[]> {
    return await queryDb<Outcome>(`SELECT * FROM outcomes WHERE run_id = ?`, [runId]);
}

// ── Strategy Settings ──

const STRATEGY_SNAPSHOT_PATH = path.resolve(process.cwd(), 'strategy_settings_snapshot.json');

function saveStrategySnapshotToDisk(snapshot: Record<string, { 
  enabled?: boolean; 
  visibleToAdmins?: boolean; 
  visibleToTraders?: boolean; 
  halvedFloorTp1Be?: boolean;
  dailySignalCapEnabled?: boolean;
  dailySignalCapMax?: number;
  preLondonFilterEnabled?: boolean;
  signalCapMarketScope?: 'forex_only' | 'all' | 'futures_only';
  consecutiveLossHaltEnabled?: boolean;
}>): void {
  try {
    fs.writeFileSync(STRATEGY_SNAPSHOT_PATH, JSON.stringify(snapshot, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save strategy settings snapshot to disk:', err);
  }
}

function loadStrategySnapshotFromDisk(): Record<string, { 
  enabled?: boolean; 
  visibleToAdmins?: boolean; 
  visibleToTraders?: boolean; 
  halvedFloorTp1Be?: boolean; 
  dailySignalCapEnabled?: boolean; 
  dailySignalCapMax?: number;
  preLondonFilterEnabled?: boolean;
  signalCapMarketScope?: 'forex_only' | 'all' | 'futures_only';
  consecutiveLossHaltEnabled?: boolean;
}> {
  try {
    if (fs.existsSync(STRATEGY_SNAPSHOT_PATH)) {
      const data = fs.readFileSync(STRATEGY_SNAPSHOT_PATH, 'utf8');
      return JSON.parse(data);
    }
  } catch (err) {
    console.error('Failed to load strategy settings snapshot from disk:', err);
  }
  return {};
}

let isStrategySettingsSeeded = false;

export async function ensureStrategySettingsSeeded(): Promise<void> {
  if (isStrategySettingsSeeded) return;
  try {
    await queryDb(`CREATE TABLE IF NOT EXISTS strategy_settings (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      visible_to_admins INTEGER DEFAULT 1,
      visible_to_traders INTEGER DEFAULT 1,
      super_admin_max_signals INTEGER DEFAULT 6,
      super_admin_min_conviction DOUBLE PRECISION DEFAULT 70.0,
      public_max_signals INTEGER DEFAULT 6,
      public_min_conviction DOUBLE PRECISION DEFAULT 70.0,
      halved_floor_tp1_be INTEGER DEFAULT 0,
      daily_signal_cap_enabled INTEGER DEFAULT 0,
      daily_signal_cap_max INTEGER DEFAULT 2,
      pre_london_filter_enabled INTEGER DEFAULT 1,
      signal_cap_market_scope TEXT DEFAULT 'forex_only',
      consecutive_loss_halt_enabled INTEGER DEFAULT 1,
      updated_at TEXT NOT NULL
    )`);

    try {
      await queryDb(`ALTER TABLE strategy_settings ADD COLUMN halved_floor_tp1_be INTEGER DEFAULT 0`);
    } catch {}
    try {
      await queryDb(`ALTER TABLE strategy_settings ADD COLUMN daily_signal_cap_enabled INTEGER DEFAULT 0`);
    } catch {}
    try {
      await queryDb(`ALTER TABLE strategy_settings ADD COLUMN daily_signal_cap_max INTEGER DEFAULT 2`);
    } catch {}
    try {
      await queryDb(`ALTER TABLE strategy_settings ADD COLUMN pre_london_filter_enabled INTEGER DEFAULT 1`);
    } catch {}
    try {
      await queryDb(`ALTER TABLE strategy_settings ADD COLUMN signal_cap_market_scope TEXT DEFAULT 'forex_only'`);
    } catch {}
    try {
      await queryDb(`ALTER TABLE strategy_settings ADD COLUMN consecutive_loss_halt_enabled INTEGER DEFAULT 1`);
    } catch {}

    const snapshot = loadStrategySnapshotFromDisk();

    const defaults = [
      { id: 'manna_snd', name: 'Manna SnD' },
      { id: 'sentinel_v2', name: 'Manna Elite v1.2' }
    ];

    for (const d of defaults) {
      const snap = snapshot[d.id] || {};
      const defaultEnabled = d.id === 'sentinel_v2' ? 0 : 1;
      const defaultVisible = d.id === 'sentinel_v2' ? 0 : 1;
      const enabledVal = snap.enabled !== undefined ? (snap.enabled ? 1 : 0) : defaultEnabled;
      const adminVal = snap.visibleToAdmins !== undefined ? (snap.visibleToAdmins ? 1 : 0) : defaultVisible;
      const traderVal = snap.visibleToTraders !== undefined ? (snap.visibleToTraders ? 1 : 0) : defaultVisible;
      const halvedVal = snap.halvedFloorTp1Be !== undefined 
        ? (snap.halvedFloorTp1Be ? 1 : 0) 
        : 0;
      const capEnabledVal = snap.dailySignalCapEnabled !== undefined ? (snap.dailySignalCapEnabled ? 1 : 0) : 0;
      const capMaxVal = snap.dailySignalCapMax !== undefined ? snap.dailySignalCapMax : 2;
      const preLondonVal = snap.preLondonFilterEnabled !== undefined ? (snap.preLondonFilterEnabled ? 1 : 0) : 1;
      const capScopeVal = snap.signalCapMarketScope !== undefined ? snap.signalCapMarketScope : 'forex_only';
      const lossHaltVal = snap.consecutiveLossHaltEnabled !== undefined ? (snap.consecutiveLossHaltEnabled ? 1 : 0) : 1;

      await queryDb(
        `INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, halved_floor_tp1_be, daily_signal_cap_enabled, daily_signal_cap_max, pre_london_filter_enabled, signal_cap_market_scope, consecutive_loss_halt_enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
        [d.id, d.name, enabledVal, adminVal, traderVal, halvedVal, capEnabledVal, capMaxVal, preLondonVal, capScopeVal, lossHaltVal]
      );

      if (snap.halvedFloorTp1Be !== undefined) {
        await queryDb(`UPDATE strategy_settings SET halved_floor_tp1_be = ? WHERE id = ?`, [snap.halvedFloorTp1Be ? 1 : 0, d.id]);
      } else {
        await queryDb(`UPDATE strategy_settings SET halved_floor_tp1_be = 0 WHERE id = ? AND halved_floor_tp1_be IS NULL`, [d.id]);
      }

      if (snap.dailySignalCapEnabled !== undefined) {
        await queryDb(`UPDATE strategy_settings SET daily_signal_cap_enabled = ?, daily_signal_cap_max = ? WHERE id = ?`, [snap.dailySignalCapEnabled ? 1 : 0, snap.dailySignalCapMax || 2, d.id]);
      }
      if (snap.preLondonFilterEnabled !== undefined) {
        await queryDb(`UPDATE strategy_settings SET pre_london_filter_enabled = ? WHERE id = ?`, [snap.preLondonFilterEnabled ? 1 : 0, d.id]);
      }
      if (snap.signalCapMarketScope !== undefined) {
        await queryDb(`UPDATE strategy_settings SET signal_cap_market_scope = ? WHERE id = ?`, [snap.signalCapMarketScope, d.id]);
      }
      if (snap.consecutiveLossHaltEnabled !== undefined) {
        await queryDb(`UPDATE strategy_settings SET consecutive_loss_halt_enabled = ? WHERE id = ?`, [snap.consecutiveLossHaltEnabled ? 1 : 0, d.id]);
      }
    }

    isStrategySettingsSeeded = true;
  } catch (err) {
    console.error('Error seeding strategy_settings:', err);
  }
}

export async function getStrategySettings(role?: string, userEmail?: string): Promise<{ 
  id: string; 
  name: string; 
  enabled: boolean; 
  visibleToAdmins: boolean; 
  visibleToTraders: boolean; 
  halvedFloorTp1Be?: boolean; 
  dailySignalCapEnabled?: boolean; 
  dailySignalCapMax?: number;
  preLondonFilterEnabled?: boolean;
  signalCapMarketScope?: 'forex_only' | 'all' | 'futures_only';
  consecutiveLossHaltEnabled?: boolean;
}[]> {
    await ensureStrategySettingsSeeded();
    const cacheKey = `list:${role || ''}:${(userEmail || '').trim().toLowerCase()}`;
    return await dbCache.cached('strategy_settings', cacheKey, 30_000, async () => {
    try {
        let rows = await queryDb<{ 
          id: string; 
          name: string; 
          enabled: any; 
          visible_to_admins?: any; 
          visible_to_traders?: any; 
          halved_floor_tp1_be?: any; 
          daily_signal_cap_enabled?: any; 
          daily_signal_cap_max?: any;
          pre_london_filter_enabled?: any;
          signal_cap_market_scope?: any;
          consecutive_loss_halt_enabled?: any;
        }>(`SELECT * FROM strategy_settings WHERE id != 'manna_basic' ORDER BY id ASC`);
        
        const mapped = rows.map(r => ({
            id: r.id,
            name: r.id === 'sentinel_v2' ? 'Manna Elite v1.2' : r.name,
            enabled: r.enabled === 1 || r.enabled === true || r.enabled === '1' || r.enabled === 't',
            visibleToAdmins: r.visible_to_admins === undefined || r.visible_to_admins === null ? true : (r.visible_to_admins === 1 || r.visible_to_admins === true || r.visible_to_admins === '1' || r.visible_to_admins === 't'),
            visibleToTraders: r.visible_to_traders === undefined || r.visible_to_traders === null ? true : (r.visible_to_traders === 1 || r.visible_to_traders === true || r.visible_to_traders === '1' || r.visible_to_traders === 't'),
            halvedFloorTp1Be: r.halved_floor_tp1_be === undefined || r.halved_floor_tp1_be === null ? false : (r.halved_floor_tp1_be === 1 || r.halved_floor_tp1_be === true || r.halved_floor_tp1_be === '1' || r.halved_floor_tp1_be === 't'),
            dailySignalCapEnabled: r.daily_signal_cap_enabled === undefined || r.daily_signal_cap_enabled === null ? false : (r.daily_signal_cap_enabled === 1 || r.daily_signal_cap_enabled === true || r.daily_signal_cap_enabled === '1' || r.daily_signal_cap_enabled === 't'),
            dailySignalCapMax: typeof r.daily_signal_cap_max === 'number' ? r.daily_signal_cap_max : 2,
            preLondonFilterEnabled: r.pre_london_filter_enabled === undefined || r.pre_london_filter_enabled === null ? true : (r.pre_london_filter_enabled === 1 || r.pre_london_filter_enabled === true || r.pre_london_filter_enabled === '1' || r.pre_london_filter_enabled === 't'),
            signalCapMarketScope: (r.signal_cap_market_scope as 'forex_only' | 'all' | 'futures_only') || 'forex_only',
            consecutiveLossHaltEnabled: r.consecutive_loss_halt_enabled === undefined || r.consecutive_loss_halt_enabled === null ? true : (r.consecutive_loss_halt_enabled === 1 || r.consecutive_loss_halt_enabled === true || r.consecutive_loss_halt_enabled === '1' || r.consecutive_loss_halt_enabled === 't')
        }));

        if (role === 'super_admin') {
            return mapped;
        }

        const hiddenIds = await getHiddenStrategyIdsForRole(role || 'trader', userEmail);
        return mapped.filter(s => !hiddenIds.includes(s.id));
    } catch {
        return [
            { id: 'manna_snd', name: 'Manna SnD', enabled: true, visibleToAdmins: true, visibleToTraders: true, halvedFloorTp1Be: false, dailySignalCapEnabled: false, dailySignalCapMax: 2, preLondonFilterEnabled: true, signalCapMarketScope: 'forex_only', consecutiveLossHaltEnabled: true },
            { id: 'sentinel_v2', name: 'Manna Elite v1.2', enabled: false, visibleToAdmins: false, visibleToTraders: false, halvedFloorTp1Be: false, dailySignalCapEnabled: false, dailySignalCapMax: 2, preLondonFilterEnabled: true, signalCapMarketScope: 'forex_only', consecutiveLossHaltEnabled: true }
        ];
    }
    });
}

function syncStrategySnapshot(): void {
  getStrategySettings('super_admin').then(strats => {
    const snap: Record<string, { 
      enabled?: boolean; 
      visibleToAdmins?: boolean; 
      visibleToTraders?: boolean; 
      halvedFloorTp1Be?: boolean; 
      dailySignalCapEnabled?: boolean; 
      dailySignalCapMax?: number;
      preLondonFilterEnabled?: boolean;
      signalCapMarketScope?: 'forex_only' | 'all' | 'futures_only';
      consecutiveLossHaltEnabled?: boolean;
    }> = {};
    for (const s of strats) {
      snap[s.id] = { 
        enabled: s.enabled, 
        visibleToAdmins: s.visibleToAdmins, 
        visibleToTraders: s.visibleToTraders, 
        halvedFloorTp1Be: s.halvedFloorTp1Be,
        dailySignalCapEnabled: s.dailySignalCapEnabled,
        dailySignalCapMax: s.dailySignalCapMax,
        preLondonFilterEnabled: s.preLondonFilterEnabled,
        signalCapMarketScope: s.signalCapMarketScope,
        consecutiveLossHaltEnabled: s.consecutiveLossHaltEnabled
      };
    }
    saveStrategySnapshotToDisk(snap);
  }).catch(() => {});
}

export async function updateStrategyEnabled(id: string, enabled: boolean): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = enabled ? 1 : 0;
    const now = new Date().toISOString();
    await queryDb(
      `INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, updated_at)
       VALUES (?, ?, ?, 1, 1, ?)
       ON CONFLICT (id) DO UPDATE SET enabled = ?, name = ?, updated_at = ?`,
      [id, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', val, now, val, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', now]
    );
    syncStrategySnapshot();
}

export async function updateStrategyVisibility(id: string, visibleToAdmins: boolean): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = visibleToAdmins ? 1 : 0;
    const now = new Date().toISOString();
    await queryDb(
      `INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, updated_at)
       VALUES (?, ?, 1, ?, 1, ?)
       ON CONFLICT (id) DO UPDATE SET visible_to_admins = ?, name = ?, updated_at = ?`,
      [id, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', val, now, val, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', now]
    );
    syncStrategySnapshot();
}

export async function updateStrategyHalvedFloorTp1Be(id: string, enabled: boolean): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = enabled ? 1 : 0;
    const now = new Date().toISOString();
    await queryDb(
      `INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, halved_floor_tp1_be, updated_at)
       VALUES (?, ?, 1, 1, 1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET halved_floor_tp1_be = ?, name = ?, updated_at = ?`,
      [id, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', val, now, val, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', now]
    );
    syncStrategySnapshot();
}

export async function isHalvedFloorTp1BeEnabled(strategyId: string = 'manna_snd'): Promise<boolean> {
    return await dbCache.cached('strategy_settings', `halved_floor:${strategyId}`, 30_000, async () => {
    try {
        const rows = await queryDb<{ halved_floor_tp1_be: any }>(
            `SELECT halved_floor_tp1_be FROM strategy_settings WHERE id = ?`,
            [strategyId]
        );
        if (rows && rows.length > 0 && rows[0].halved_floor_tp1_be !== undefined && rows[0].halved_floor_tp1_be !== null) {
            const v = rows[0].halved_floor_tp1_be;
            return v === 1 || v === true || v === '1' || v === 't';
        }
        const snap = loadStrategySnapshotFromDisk();
        if (snap[strategyId]?.halvedFloorTp1Be !== undefined) {
            return Boolean(snap[strategyId].halvedFloorTp1Be);
        }
        return strategyId === 'manna_snd';
    } catch {
        return strategyId === 'manna_snd';
    }
    }, { clone: false });
}

export async function updateStrategyDailySignalCap(id: string, enabled: boolean, maxSignals: number = 2): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = enabled ? 1 : 0;
    const maxVal = Math.max(1, maxSignals || 2);
    const now = new Date().toISOString();
    await queryDb(
      `INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, daily_signal_cap_enabled, daily_signal_cap_max, updated_at)
       VALUES (?, ?, 1, 1, 1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET daily_signal_cap_enabled = ?, daily_signal_cap_max = ?, name = ?, updated_at = ?`,
      [id, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', val, maxVal, now, val, maxVal, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', now]
    );
    syncStrategySnapshot();
}

export async function isDailySignalCapEnabled(strategyId: string = 'manna_snd'): Promise<{ enabled: boolean; maxSignals: number }> {
    return await dbCache.cached('strategy_settings', `daily_cap:${strategyId}`, 30_000, async () => {
    try {
        const rows = await queryDb<{ daily_signal_cap_enabled: any; daily_signal_cap_max: any }>(
            `SELECT daily_signal_cap_enabled, daily_signal_cap_max FROM strategy_settings WHERE id = ?`,
            [strategyId]
        );
        if (rows && rows.length > 0 && rows[0].daily_signal_cap_enabled !== undefined && rows[0].daily_signal_cap_enabled !== null) {
            const v = rows[0].daily_signal_cap_enabled;
            const isEn = v === 1 || v === true || v === '1' || v === 't';
            const m = typeof rows[0].daily_signal_cap_max === 'number' ? rows[0].daily_signal_cap_max : 2;
            return { enabled: isEn, maxSignals: m };
        }
        const snap = loadStrategySnapshotFromDisk();
        if (snap[strategyId]?.dailySignalCapEnabled !== undefined) {
            return {
                enabled: Boolean(snap[strategyId].dailySignalCapEnabled),
                maxSignals: snap[strategyId].dailySignalCapMax || 2
            };
        }
        return { enabled: false, maxSignals: 2 };
    } catch {
        return { enabled: false, maxSignals: 2 };
    }
    });
}

export async function updateStrategyPreLondonFilter(id: string, enabled: boolean): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = enabled ? 1 : 0;
    const now = new Date().toISOString();
    await queryDb(
      `UPDATE strategy_settings SET pre_london_filter_enabled = ?, updated_at = ? WHERE id = ?`,
      [val, now, id]
    );
    syncStrategySnapshot();
}

export async function isPreLondonFilterEnabled(strategyId: string = 'manna_snd'): Promise<boolean> {
    try {
        const rows = await queryDb<{ pre_london_filter_enabled: any }>(
            `SELECT pre_london_filter_enabled FROM strategy_settings WHERE id = ?`,
            [strategyId]
        );
        if (rows && rows.length > 0 && rows[0].pre_london_filter_enabled !== undefined && rows[0].pre_london_filter_enabled !== null) {
            const v = rows[0].pre_london_filter_enabled;
            return v === 1 || v === true || v === '1' || v === 't';
        }
        const snap = loadStrategySnapshotFromDisk();
        if (snap[strategyId]?.preLondonFilterEnabled !== undefined) {
            return Boolean(snap[strategyId].preLondonFilterEnabled);
        }
        return true; // Default ON to protect Forex
    } catch {
        return true;
    }
}

export async function updateStrategyConsecutiveLossHalt(id: string, enabled: boolean): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = enabled ? 1 : 0;
    const now = new Date().toISOString();
    await queryDb(
      `UPDATE strategy_settings SET consecutive_loss_halt_enabled = ?, updated_at = ? WHERE id = ?`,
      [val, now, id]
    );
    syncStrategySnapshot();
}

export async function isConsecutiveLossHaltEnabled(strategyId: string = 'manna_snd'): Promise<boolean> {
    try {
        const rows = await queryDb<{ consecutive_loss_halt_enabled: any }>(
            `SELECT consecutive_loss_halt_enabled FROM strategy_settings WHERE id = ?`,
            [strategyId]
        );
        if (rows && rows.length > 0 && rows[0].consecutive_loss_halt_enabled !== undefined && rows[0].consecutive_loss_halt_enabled !== null) {
            const v = rows[0].consecutive_loss_halt_enabled;
            return v === 1 || v === true || v === '1' || v === 't';
        }
        const snap = loadStrategySnapshotFromDisk();
        if (snap[strategyId]?.consecutiveLossHaltEnabled !== undefined) {
            return Boolean(snap[strategyId].consecutiveLossHaltEnabled);
        }
        return true; // Default ON
    } catch {
        return true;
    }
}

export async function updateStrategySignalCapScope(id: string, scope: 'forex_only' | 'all' | 'futures_only'): Promise<void> {
    await ensureStrategySettingsSeeded();
    const now = new Date().toISOString();
    await queryDb(
      `UPDATE strategy_settings SET signal_cap_market_scope = ?, updated_at = ? WHERE id = ?`,
      [scope, now, id]
    );
    syncStrategySnapshot();
}

export async function getSignalCapMarketScope(strategyId: string = 'manna_snd'): Promise<'forex_only' | 'all' | 'futures_only'> {
    try {
        const rows = await queryDb<{ signal_cap_market_scope: string }>(
            `SELECT signal_cap_market_scope FROM strategy_settings WHERE id = ?`,
            [strategyId]
        );
        if (rows && rows.length > 0 && rows[0].signal_cap_market_scope) {
            return rows[0].signal_cap_market_scope as any;
        }
        const snap = loadStrategySnapshotFromDisk();
        if (snap[strategyId]?.signalCapMarketScope) {
            return snap[strategyId].signalCapMarketScope as any;
        }
        return 'forex_only'; // Default Forex only
    } catch {
        return 'forex_only';
    }
}

export async function getConsecutiveDailyLossesForInstrument(
  instrument: string,
  market: string = 'forex',
  strategyId: string = 'manna_snd',
  targetDateET?: string
): Promise<number> {
  const dayET = targetDateET || getETCalendarDay();
  const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
  try {
    const rows = await queryDb<any>(`
      SELECT s.id, s.instrument, s.created_at, s.strategy_id, o.outcome_type, o.realized_pl
      FROM ${table} s
      LEFT JOIN outcomes o ON o.setup_id = s.id
      WHERE s.instrument = ?
      ORDER BY s.created_at ASC
    `, [instrument]);

    let consecutiveLosses = 0;
    for (const r of rows) {
      const sid = r.strategy_id || 'sentinel_v2';
      if (sid !== strategyId) continue;
      const rDay = getETCalendarDay(new Date(r.created_at));
      if (rDay !== dayET) continue;

      if (r.outcome_type === 'sl_hit') {
        consecutiveLosses++;
      } else if (r.outcome_type === 'tp1_hit' || r.outcome_type === 'tp2_hit') {
        consecutiveLosses = 0;
      }
    }
    return consecutiveLosses;
  } catch {
    return 0;
  }
}

export function getETCalendarDay(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  const parts = formatter.formatToParts(date);
  const getP = (type: string) => parts.find(p => p.type === type)?.value;
  return `${getP('year')}-${getP('month')}-${getP('day')}`;
}

export async function getDailySignalCountForInstrument(
  instrument: string,
  market: string = 'forex',
  strategyId: string = 'manna_snd',
  targetDateET?: string
): Promise<number> {
    const dayET = targetDateET || getETCalendarDay();
    const table = market === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    try {
        const rows = await queryDb<any>(`SELECT id, instrument, created_at, strategy_id FROM ${table} WHERE instrument = ?`, [instrument]);
        let count = 0;
        for (const r of rows) {
            const sid = r.strategy_id || 'sentinel_v2';
            if (sid !== strategyId) continue;
            const rDay = getETCalendarDay(new Date(r.created_at));
            if (rDay === dayET) count++;
        }
        return count;
    } catch {
        return 0;
    }
}

export async function getCappedAssetsReport(targetDateET?: string): Promise<{
  isCapEnabled: boolean;
  maxSignals: number;
  currentDayET: string;
  previousDayET: string;
  selectedDayET: string;
  availableDays: string[];
  cappedAssetsForDay: any[];
  allAssetsForDay: any[];
  activeOverrides?: AssetSignalCapOverride[];
}> {
  await ensureStrategySettingsSeeded();
  const capStatus = await isDailySignalCapEnabled('manna_snd');
  const nowET = getETCalendarDay();

  const prevDate = new Date();
  prevDate.setDate(prevDate.getDate() - 1);
  const prevET = getETCalendarDay(prevDate);

  const selectedDay = targetDateET || nowET;

  // 1. Gather setups from DB
  let allSetups: any[] = [];
  try {
    const setupsForex = await queryDb<any>(`SELECT id, instrument, market, bias, killzone_origin, signal_state, created_at, strategy_id FROM forex_edge_setups ORDER BY created_at DESC`);
    const setupsFutures = await queryDb<any>(`SELECT id, instrument, market, bias, killzone_origin, signal_state, created_at, strategy_id FROM edge_setups ORDER BY created_at DESC`);
    allSetups = [...setupsForex, ...setupsFutures];
  } catch {}

  // Map of date -> Map of instrument -> signals
  const dayMap = new Map<string, Map<string, any>>();

  function addSignal(day: string, inst: string, signal: any) {
    if (!dayMap.has(day)) dayMap.set(day, new Map());
    const instMap = dayMap.get(day)!;
    if (!instMap.has(inst)) {
      instMap.set(inst, {
        instrument: inst,
        market: signal.market || (inst.includes('/') ? 'forex' : 'futures'),
        strategyId: signal.strategyId || 'manna_snd',
        signalsCount: 0,
        maxSignals: capStatus.maxSignals || 2,
        isCapped: false,
        excessSignals: 0,
        signals: []
      });
    }
    const item = instMap.get(inst)!;
    item.signals.push(signal);
    item.signalsCount = item.signals.length;
    item.isCapped = item.signalsCount >= (capStatus.maxSignals || 2);
    item.excessSignals = Math.max(0, item.signalsCount - (capStatus.maxSignals || 2));
  }

  for (const s of allSetups) {
    if (!s.created_at) continue;
    const d = new Date(s.created_at);
    const day = getETCalendarDay(d);
    const timeET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
    addSignal(day, s.instrument, {
      setupId: s.id,
      market: s.market,
      strategyId: s.strategy_id || 'manna_snd',
      timeET,
      bias: s.bias,
      killzone: s.killzone_origin,
      state: s.signal_state,
      outcome: null,
      realizedR: null
    });
  }

  // 2. Also check .scratch/trade_logs.csv or trade_logs.csv for historical sessions
  const csvPaths = ['.scratch/trade_logs.csv', 'trade_logs.csv', 'data/trade_logs.csv'];
  for (const csvPath of csvPaths) {
    if (fs.existsSync(csvPath)) {
      try {
        const lines = fs.readFileSync(csvPath, 'utf8').split('\n').filter(l => l.trim().length > 0);
        for (let i = 1; i < lines.length; i++) {
          const r = lines[i].split(',').map(v => v.replace(/^"|"$/g, '').trim());
          const inst = r[4];
          const market = (r[5] || 'Forex').toLowerCase();
          const strat = r[3] || 'Manna SnD';
          const exitIso = r[16];
          if (!inst || !exitIso) continue;
          const d = new Date(exitIso);
          const day = getETCalendarDay(d);
          const timeET = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
          
          addSignal(day, inst, {
            setupId: r[1] || r[0],
            market,
            strategyId: strat.includes('SnD') ? 'manna_snd' : 'sentinel_v2',
            timeET,
            bias: r[6],
            killzone: r[7],
            state: 'resolved',
            outcome: r[14],
            realizedR: parseFloat(r[15]) || 0
          });
        }
        break;
      } catch {}
    }
  }

  const availableDays = Array.from(dayMap.keys()).sort().reverse();
  const effectiveDay = (selectedDay && dayMap.has(selectedDay)) || selectedDay === nowET 
    ? selectedDay 
    : (availableDays.length > 0 ? availableDays[0] : nowET);
  const targetDayMap = dayMap.get(effectiveDay) || new Map();

  const activeOverrides = await getAssetSignalCapOverrides();
  const overrideMap = new Map<string, AssetSignalCapOverride>();
  for (const ov of activeOverrides) {
    overrideMap.set(ov.instrument, ov);
  }

  // If viewing current day, ensure assets with active overrides are present in targetDayMap even if 0 signals
  if (effectiveDay === nowET) {
    for (const ov of activeOverrides) {
      if (!targetDayMap.has(ov.instrument)) {
        targetDayMap.set(ov.instrument, {
          instrument: ov.instrument,
          market: ov.market,
          strategyId: ov.strategy_id,
          signalsCount: 0,
          maxSignals: ov.max_signals,
          isCapped: false,
          excessSignals: 0,
          signals: []
        });
      }
    }
  }

  const allAssetsForDay = Array.from(targetDayMap.values()).sort((a, b) => b.signalsCount - a.signalsCount);

  for (const asset of allAssetsForDay) {
    const ov = overrideMap.get(asset.instrument);
    if (ov) {
      asset.activeOverride = ov;
      asset.maxSignals = ov.max_signals;
      asset.isCapped = asset.signalsCount >= ov.max_signals;
      asset.excessSignals = Math.max(0, asset.signalsCount - ov.max_signals);
    }
  }

  const cappedAssetsForDay = allAssetsForDay.filter(a => a.isCapped);

  return {
    isCapEnabled: capStatus.enabled,
    maxSignals: capStatus.maxSignals,
    currentDayET: nowET,
    previousDayET: availableDays.find(d => d < nowET) || prevET,
    selectedDayET: effectiveDay,
    availableDays,
    cappedAssetsForDay,
    allAssetsForDay,
    activeOverrides
  };
}

export interface AssetSignalCapOverride {
  instrument: string;
  market: string;
  strategy_id: string;
  extra_signals: number;
  max_signals: number;
  scope_type: 'session' | '24hr';
  session_name?: string | null;
  expires_at: string;
  created_at: string;
  created_by?: string;
}

export async function ensureAssetSignalCapTable(): Promise<void> {
  try {
    await queryDb(`CREATE TABLE IF NOT EXISTS asset_signal_cap_overrides (
      instrument TEXT PRIMARY KEY,
      market TEXT NOT NULL,
      strategy_id TEXT DEFAULT 'manna_snd',
      extra_signals INTEGER NOT NULL DEFAULT 1,
      max_signals INTEGER NOT NULL DEFAULT 3,
      scope_type TEXT NOT NULL,
      session_name TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      created_by TEXT DEFAULT 'super_admin'
    )`);
  } catch {}
}

export async function setAssetSignalCapOverride(data: {
  instrument: string;
  market: string;
  strategyId?: string;
  extraSignals: number;
  maxSignals?: number;
  scopeType: 'session' | '24hr';
  sessionName?: string;
  expiresAt: string;
  createdBy?: string;
}): Promise<AssetSignalCapOverride> {
  await ensureAssetSignalCapTable();
  const stratId = data.strategyId || 'manna_snd';
  const cap = await isDailySignalCapEnabled(stratId);
  const baseMax = cap.maxSignals || 2;
  const maxSignals = data.maxSignals !== undefined ? data.maxSignals : (baseMax + data.extraSignals);
  const now = new Date().toISOString();

  await queryDb(
    `INSERT INTO asset_signal_cap_overrides (instrument, market, strategy_id, extra_signals, max_signals, scope_type, session_name, expires_at, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (instrument) DO UPDATE SET
       market = excluded.market,
       strategy_id = excluded.strategy_id,
       extra_signals = excluded.extra_signals,
       max_signals = excluded.max_signals,
       scope_type = excluded.scope_type,
       session_name = excluded.session_name,
       expires_at = excluded.expires_at,
       created_at = excluded.created_at,
       created_by = excluded.created_by`,
    [
      data.instrument,
      data.market,
      stratId,
      data.extraSignals,
      maxSignals,
      data.scopeType,
      data.sessionName || null,
      data.expiresAt,
      now,
      data.createdBy || 'super_admin'
    ]
  );

  return {
    instrument: data.instrument,
    market: data.market,
    strategy_id: stratId,
    extra_signals: data.extraSignals,
    max_signals: maxSignals,
    scope_type: data.scopeType,
    session_name: data.sessionName || null,
    expires_at: data.expiresAt,
    created_at: now,
    created_by: data.createdBy || 'super_admin'
  };
}

export async function getActiveSignalCapOverride(instrument: string, strategyId: string = 'manna_snd'): Promise<AssetSignalCapOverride | null> {
  try {
    await ensureAssetSignalCapTable();
    const now = new Date().toISOString();
    const rows = await queryDb<AssetSignalCapOverride>(
      `SELECT * FROM asset_signal_cap_overrides WHERE instrument = ? AND strategy_id = ? AND expires_at > ?`,
      [instrument, strategyId, now]
    );
    if (rows && rows.length > 0) {
      return rows[0];
    }
    // Clean up expired override for this instrument if any
    await queryDb(`DELETE FROM asset_signal_cap_overrides WHERE instrument = ? AND expires_at <= ?`, [instrument, now]);
    return null;
  } catch {
    return null;
  }
}

export async function getAssetSignalCapOverrides(): Promise<AssetSignalCapOverride[]> {
  try {
    await ensureAssetSignalCapTable();
    const now = new Date().toISOString();
    // Clean up expired overrides
    await queryDb(`DELETE FROM asset_signal_cap_overrides WHERE expires_at <= ?`, [now]);
    const rows = await queryDb<AssetSignalCapOverride>(
      `SELECT * FROM asset_signal_cap_overrides WHERE expires_at > ? ORDER BY created_at DESC`,
      [now]
    );
    return rows || [];
  } catch {
    return [];
  }
}

export async function deleteAssetSignalCapOverride(instrument: string): Promise<void> {
  try {
    await queryDb(`DELETE FROM asset_signal_cap_overrides WHERE instrument = ?`, [instrument]);
  } catch {}
}

export async function updateSetupId(oldId: string, newId: string, market: string): Promise<boolean> {
  try {
    const table = market.toLowerCase() === 'forex' ? 'forex_edge_setups' : 'edge_setups';
    await queryDb(`UPDATE ${table} SET id = ? WHERE id = ?`, [newId, oldId]);
    try { await queryDb(`UPDATE client_signal_tags SET setup_id = ? WHERE setup_id = ?`, [newId, oldId]); } catch {}
    try { await queryDb(`UPDATE vps_trade_sync SET setup_id = ? WHERE setup_id = ?`, [newId, oldId]); } catch {}
    try { await queryDb(`UPDATE invalidation_audit SET setup_id = ? WHERE setup_id = ?`, [newId, oldId]); } catch {}
    return true;
  } catch (err) {
    console.error('Failed to update setup id:', err);
    return false;
  }
}

export async function deleteStrategy(id: string): Promise<void> {
    await queryDb(`DELETE FROM strategy_settings WHERE id = ?`, [id]);
    syncStrategySnapshot();
}

export async function getAdminStrategyAccess(strategyId: string): Promise<string[]> {
    try {
        const rows = await queryDb<{ user_email: string }>(`SELECT user_email FROM admin_strategy_access WHERE strategy_id = ?`, [strategyId]);
        return rows.map(r => r.user_email.toLowerCase());
    } catch {
        return [];
    }
}

export async function setAdminStrategyAccess(strategyId: string, allowedEmails: string[]): Promise<void> {
    try {
        await queryDb(`DELETE FROM admin_strategy_access WHERE strategy_id = ?`, [strategyId]);
        for (const email of allowedEmails) {
            if (email && email.trim()) {
                await queryDb(`INSERT INTO admin_strategy_access (user_email, strategy_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, [email.trim().toLowerCase(), strategyId]);
            }
        }
    } catch {}
}

export async function grantAdminStrategyAccess(userEmail: string, strategyId: string): Promise<void> {
    try {
        await queryDb(`INSERT INTO admin_strategy_access (user_email, strategy_id) VALUES (?, ?) ON CONFLICT DO NOTHING`, [userEmail.trim().toLowerCase(), strategyId]);
    } catch {}
}

export async function revokeAdminStrategyAccess(userEmail: string, strategyId: string): Promise<void> {
    try {
        await queryDb(`DELETE FROM admin_strategy_access WHERE user_email = ? AND strategy_id = ?`, [userEmail.trim().toLowerCase(), strategyId]);
    } catch {}
}

export async function getHiddenStrategyIdsForRole(role: string, userEmail?: string): Promise<string[]> {
    const emailLower = userEmail ? userEmail.trim().toLowerCase() : '';
    return await dbCache.cached('strategy_settings', `hidden:${role || ''}:${emailLower}`, 30_000, async () => {
    try {
        await ensureStrategySettingsSeeded();
        let rows = await queryDb<{ id: string, enabled?: any, visible_to_admins?: any, visible_to_traders?: any }>(`SELECT * FROM strategy_settings WHERE id != 'manna_basic'`);
        if (!rows || rows.length === 0) {
            await getStrategySettings('super_admin');
            rows = await queryDb<{ id: string, enabled?: any, visible_to_admins?: any, visible_to_traders?: any }>(`SELECT * FROM strategy_settings WHERE id != 'manna_basic'`);
        }
        
        let grantedAccessMap: Record<string, string[]> = {};
        if (role === 'admin' && emailLower) {
            const accessRows = await queryDb<{ strategy_id: string, user_email: string }>(`SELECT strategy_id, user_email FROM admin_strategy_access`);
            for (const r of accessRows) {
                if (!grantedAccessMap[r.strategy_id]) grantedAccessMap[r.strategy_id] = [];
                grantedAccessMap[r.strategy_id].push(r.user_email.toLowerCase());
            }
        }

        const hiddenRows = rows.filter(r => {
            const isEnabled = r.enabled === 1 || r.enabled === true || r.enabled === '1' || r.enabled === 't';
            // Disabled strategies are hidden for all non-super-admin users
            if (!isEnabled) return true;
            if (role === 'super_admin') return false; // super admin sees all enabled strategies
            
            if (role === 'admin') {
                const isGloballyVisibleToAdmins = r.visible_to_admins === 1 || r.visible_to_admins === true || r.visible_to_admins === '1' || r.visible_to_admins === 't';
                if (isGloballyVisibleToAdmins) return false;
                // If not globally visible to all admins, check if this specific admin was granted explicit access
                const allowedAdmins = grantedAccessMap[r.id] || [];
                return !allowedAdmins.includes(emailLower);
            }
            
            // trader or default client
            const isVisibleToTraders = r.visible_to_traders === 1 || r.visible_to_traders === true || r.visible_to_traders === '1' || r.visible_to_traders === 't';
            return !isVisibleToTraders;
        });

        return hiddenRows.map(r => r.id);
    } catch {
        return [];
    }
    });
}

export async function getStrategyTuning(strategyId: string = 'sentinel_v2') {
    try {
        const rows = await queryDb<{
            super_admin_max_signals?: number,
            super_admin_min_conviction?: number,
            public_max_signals?: number,
            public_min_conviction?: number
        }>(`SELECT super_admin_max_signals, super_admin_min_conviction, public_max_signals, public_min_conviction FROM strategy_settings WHERE id = ?`, [strategyId]);
        
        const row = rows[0] || {};
        return {
            superAdminMaxSignals: row.super_admin_max_signals ?? 6,
            superAdminMinConviction: row.super_admin_min_conviction ?? 70.0,
            publicMaxSignals: row.public_max_signals ?? 6,
            publicMinConviction: row.public_min_conviction ?? 70.0
        };
    } catch {
        return { superAdminMaxSignals: 6, superAdminMinConviction: 70.0, publicMaxSignals: 6, publicMinConviction: 70.0 };
    }
}

export async function updateStrategyTuning(
    strategyId: string = 'sentinel_v2',
    superAdminMaxSignals: number,
    superAdminMinConviction: number,
    publicMaxSignals: number,
    publicMinConviction: number
) {
    const rows = await queryDb<{ id: string }>(`SELECT id FROM strategy_settings WHERE id = ?`, [strategyId]);
    if (!rows || rows.length === 0) {
        await queryDb(`INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, super_admin_max_signals, super_admin_min_conviction, public_max_signals, public_min_conviction, updated_at) VALUES (?, ?, 1, 1, 1, ?, ?, ?, ?, CURRENT_TIMESTAMP)`, [
            strategyId,
            strategyId === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD',
            superAdminMaxSignals,
            superAdminMinConviction,
            publicMaxSignals,
            publicMinConviction
        ]);
    } else {
        await queryDb(`UPDATE strategy_settings SET 
            super_admin_max_signals = ?,
            super_admin_min_conviction = ?,
            public_max_signals = ?,
            public_min_conviction = ?,
            updated_at = CURRENT_TIMESTAMP
            WHERE id = ?`, [superAdminMaxSignals, superAdminMinConviction, publicMaxSignals, publicMinConviction, strategyId]);
    }
}

export async function updateStrategyTraderVisibility(id: string, visibleToTraders: boolean): Promise<void> {
    await ensureStrategySettingsSeeded();
    const val = visibleToTraders ? 1 : 0;
    const now = new Date().toISOString();
    try {
        await queryDb(`INSERT INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, updated_at) VALUES (?, ?, 1, 1, ?, ?) ON CONFLICT(id) DO UPDATE SET visible_to_traders = EXCLUDED.visible_to_traders, name = EXCLUDED.name, updated_at = EXCLUDED.updated_at`, [id, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', val, now]);
    } catch {
        await queryDb(`UPDATE strategy_settings SET visible_to_traders = ?, name = ?, updated_at = ? WHERE id = ?`, [val, id === 'sentinel_v2' ? 'Manna Elite v1.2' : 'Manna SnD', now, id]);
    }
    syncStrategySnapshot();
}

export interface MaintenanceState {
  enabled: boolean;
  message: string;
  estimatedReturnTime: string;
  updatedAt: string;
  updatedBy?: string;
}

const MAINTENANCE_FILE_PATH = path.resolve(process.cwd(), 'src/db/system_maintenance_state.json');
const MAINTENANCE_FILE_TMP = '/tmp/system_maintenance_state.json';

export async function getMaintenanceState(): Promise<MaintenanceState> {
  return await dbCache.cached('maintenance', 'current', 15_000, async () => {
  try {
    const rows = await queryDb<any>(`SELECT * FROM system_maintenance WHERE id = 'current'`);
    if (rows && rows.length > 0) {
      const r = rows[0];
      const state = {
        enabled: Boolean(r.enabled === 1 || r.enabled === true),
        message: r.message || 'Manna is currently undergoing scheduled system maintenance.',
        estimatedReturnTime: r.estimated_return_time || 'Asia Session Today',
        updatedAt: r.updated_at || new Date().toISOString(),
        updatedBy: r.updated_by || 'admin'
      };
      try {
        fs.writeFileSync(MAINTENANCE_FILE_PATH, JSON.stringify(state, null, 2), 'utf8');
        fs.writeFileSync(MAINTENANCE_FILE_TMP, JSON.stringify(state, null, 2), 'utf8');
      } catch {}
      return state;
    }
  } catch {}

  for (const fpath of [MAINTENANCE_FILE_PATH, MAINTENANCE_FILE_TMP]) {
    try {
      if (fs.existsSync(fpath)) {
        const parsed = JSON.parse(fs.readFileSync(fpath, 'utf8'));
        if (parsed && typeof parsed.enabled === 'boolean') {
          return parsed;
        }
      }
    } catch {}
  }

  return {
    enabled: false,
    message: 'Manna is currently undergoing scheduled system maintenance.',
    estimatedReturnTime: 'Asia Session Today',
    updatedAt: new Date().toISOString(),
    updatedBy: 'admin'
  };
  });
}

export async function setMaintenanceState(enabled: boolean, message: string, estimatedReturnTime: string, updatedBy: string = 'admin'): Promise<MaintenanceState> {
  const val = enabled ? 1 : 0;
  const now = new Date().toISOString();
  const msg = message || 'Manna is currently undergoing scheduled system maintenance.';
  const est = estimatedReturnTime || 'Asia Session Today';
  const state = { enabled, message: msg, estimatedReturnTime: est, updatedAt: now, updatedBy };

  try {
    const rows = await queryDb<any>(`SELECT id FROM system_maintenance WHERE id = 'current'`);
    if (!rows || rows.length === 0) {
      await queryDb(
        `INSERT INTO system_maintenance (id, enabled, message, estimated_return_time, updated_at, updated_by) VALUES ('current', ?, ?, ?, ?, ?)`,
        [val, msg, est, now, updatedBy]
      );
    } else {
      await queryDb(
        `UPDATE system_maintenance SET enabled = ?, message = ?, estimated_return_time = ?, updated_at = ?, updated_by = ? WHERE id = 'current'`,
        [val, msg, est, now, updatedBy]
      );
    }
  } catch (err) {
    console.error('Error updating system maintenance:', err);
  }

  try {
    fs.writeFileSync(MAINTENANCE_FILE_PATH, JSON.stringify(state, null, 2), 'utf8');
    fs.writeFileSync(MAINTENANCE_FILE_TMP, JSON.stringify(state, null, 2), 'utf8');
  } catch {}

  return state;
}

// ── Notification Feature Toggles & Multi-Market Governance ───────────────────

export interface NotificationSetting {
  key: string;
  label: string;
  description: string;
  category: 'master' | 'signal' | 'manage' | 'status' | 'report' | 'action';
  market: string; // 'all' | 'futures' | 'forex' | custom market name
  enabled: boolean;
  updated_at: string;
}

export interface RegisteredMarket {
  market: string;
  label: string;
  created_at: string;
}

const NOTIF_SNAPSHOT_PATH = path.resolve(__dirname, '../../../notification_settings_snapshot.json');

const BASE_NOTIF_DEFAULTS: Array<{ key: string; label: string; description: string; category: NotificationSetting['category']; market: string }> = [
  // ── Global Master Category Toggles ──
  { key: 'notify_all_signal',         label: 'All Signals (Global Master)',          description: 'Master switch to toggle ON/OFF all SIGNAL notifications across all markets', category: 'master', market: 'all' },
  { key: 'notify_all_manage',         label: 'All Trade Management (Global Master)',  description: 'Master switch to toggle ON/OFF all MANAGE instructions (Invalidations, BE, TP1, TP2, Cancels)', category: 'master', market: 'all' },
  { key: 'notify_all_status',         label: 'All Status Updates (Global Master)',    description: 'Master switch to toggle ON/OFF all STATUS updates (Order Filled, SL Hit, BE Exit)', category: 'master', market: 'all' },

  // ── Futures Market Category Toggles ──
  { key: 'market_futures_all',        label: 'Futures Alerts Master',                 description: 'Master switch to toggle ON/OFF all notifications for Futures trades', category: 'master', market: 'futures' },
  { key: 'futures_signals',           label: 'Futures Signals (SIGNAL)',              description: 'Send SIGNAL alerts for new Futures setups (NQ, ES, YM, GC, CL)', category: 'signal', market: 'futures' },
  { key: 'futures_manage',            label: 'Futures Management (MANAGE)',           description: 'Send all MANAGE updates for Futures trades (Invalidations, BE, TP1, TP2, Superseded)', category: 'manage', market: 'futures' },
  { key: 'futures_status',            label: 'Futures Status Updates (STATUS)',       description: 'Send STATUS lifecycle updates for Futures trades (Entry Filled, Stop Loss, BE Exit)', category: 'status', market: 'futures' },

  // ── Forex Market Category Toggles ──
  { key: 'market_forex_all',          label: 'Forex Alerts Master',                   description: 'Master switch to toggle ON/OFF all notifications for Forex trades', category: 'master', market: 'forex' },
  { key: 'forex_signals',             label: 'Forex Signals (SIGNAL)',                description: 'Send SIGNAL alerts for new Forex setups (EURUSD, GBPUSD, USDJPY, AUDUSD)', category: 'signal', market: 'forex' },
  { key: 'forex_manage',              label: 'Forex Management (MANAGE)',             description: 'Send all MANAGE updates for Forex trades (Invalidations, BE, TP1, TP2, Superseded)', category: 'manage', market: 'forex' },
  { key: 'forex_status',              label: 'Forex Status Updates (STATUS)',         description: 'Send STATUS lifecycle updates for Forex trades (Entry Filled, Stop Loss, BE Exit)', category: 'status', market: 'forex' },

  // ── Granular Event Action Toggles ──
  { key: 'notify_new_signal',         label: 'New Signal Alert',                      description: 'Send SIGNAL alert when a new high-conviction setup is published', category: 'signal', market: 'all' },
  { key: 'notify_invalidation',       label: 'Pre-Entry Invalidation (MANAGE)',       description: 'Send MANAGE instruction when zone is invalidated before order fill (price blows through)', category: 'manage', market: 'all' },
  { key: 'notify_superseded_cancel',  label: 'Signal Cancelled (MANAGE)',             description: 'Send MANAGE cancel instruction when a pending order is superseded by a fresher scan', category: 'manage', market: 'all' },
  { key: 'notify_move_to_breakeven',  label: 'Move to Breakeven (MANAGE)',            description: 'Send MANAGE instruction when trade hits +1.0R to move SL to BE', category: 'manage', market: 'all' },
  { key: 'notify_tp1_hit',            label: 'TP1 Hit (MANAGE)',                      description: 'Send MANAGE when TP1 (+2.0R) is achieved — partial close instruction', category: 'manage', market: 'all' },
  { key: 'notify_tp2_hit',            label: 'TP2 Hit (MANAGE)',                      description: 'Send MANAGE when TP2 (+3.0R) runner is achieved — full close instruction', category: 'manage', market: 'all' },
  { key: 'notify_entry_triggered',    label: 'Entry Triggered (STATUS)',              description: 'Send STATUS when price enters zone and order is filled/live', category: 'status', market: 'all' },
  { key: 'notify_sl_hit',             label: 'Stop Loss Hit (STATUS)',                description: 'Send STATUS when Stop Loss (-1.0R) is triggered', category: 'status', market: 'all' },
  { key: 'notify_be_hit',             label: 'Breakeven Exit (STATUS)',               description: 'Send STATUS when trade exits at Breakeven (0.0R)', category: 'status', market: 'all' },
  { key: 'notify_performance_report', label: 'Performance Reports',                   description: 'Broadcast weekly/monthly performance recap summaries to Telegram', category: 'report', market: 'all' },
  { key: 'notify_signal_audit_report', label: 'Signal Audit Report (Pre-Scan PDF)',   description: 'Broadcast signal-by-signal audit report PDF & summary to Telegram 30 mins before every session scan', category: 'report', market: 'all' },
];

function saveSnapshotToDisk(settingsMap: Record<string, boolean>): void {
  try {
    fs.writeFileSync(NOTIF_SNAPSHOT_PATH, JSON.stringify(settingsMap, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save notification settings snapshot to disk:', err);
  }
}

function loadSnapshotFromDisk(): Record<string, boolean> {
  try {
    if (fs.existsSync(NOTIF_SNAPSHOT_PATH)) {
      const data = fs.readFileSync(NOTIF_SNAPSHOT_PATH, 'utf8');
      return JSON.parse(data);
    }
  } catch (err) {
    console.error('Failed to load notification settings snapshot from disk:', err);
  }
  return {};
}

async function ensureNotifSettingsSeeded(): Promise<void> {
  try {
    await queryDb(`CREATE TABLE IF NOT EXISTS registered_markets (
      market TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    await queryDb(`CREATE TABLE IF NOT EXISTS notification_settings (
      key TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT DEFAULT 'action',
      market TEXT DEFAULT 'all',
      enabled INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    try { await queryDb(`ALTER TABLE notification_settings ADD COLUMN category TEXT DEFAULT 'action'`); } catch {}
    try { await queryDb(`ALTER TABLE notification_settings ADD COLUMN market TEXT DEFAULT 'all'`); } catch {}

    // Seed default registered markets
    await queryDb(`INSERT INTO registered_markets (market, label, created_at) VALUES ('futures', 'Futures', CURRENT_TIMESTAMP) ON CONFLICT (market) DO NOTHING`);
    await queryDb(`INSERT INTO registered_markets (market, label, created_at) VALUES ('forex', 'Forex', CURRENT_TIMESTAMP) ON CONFLICT (market) DO NOTHING`);

    // Fetch all registered markets to generate dynamic toggles for any custom markets
    const markets = await queryDb<{ market: string; label: string }>(`SELECT market, label FROM registered_markets`);
    const allDefaults = [...BASE_NOTIF_DEFAULTS];

    for (const m of markets) {
      const mKey = m.market.toLowerCase().trim();
      if (mKey !== 'futures' && mKey !== 'forex') {
        const mLabel = m.label || mKey.toUpperCase();
        allDefaults.push(
          { key: `market_${mKey}_all`, label: `${mLabel} Alerts Master`, description: `Master switch to toggle ON/OFF all notifications for ${mLabel} trades`, category: 'master', market: mKey },
          { key: `${mKey}_signals`,    label: `${mLabel} Signals (SIGNAL)`, description: `Send SIGNAL alerts for new ${mLabel} setups`, category: 'signal', market: mKey },
          { key: `${mKey}_manage`,     label: `${mLabel} Management (MANAGE)`, description: `Send all MANAGE updates for ${mLabel} trades`, category: 'manage', market: mKey },
          { key: `${mKey}_status`,     label: `${mLabel} Status Updates (STATUS)`, description: `Send STATUS lifecycle updates for ${mLabel} trades`, category: 'status', market: mKey }
        );
      }
    }

    const snapshot = loadSnapshotFromDisk();

    for (const d of allDefaults) {
      const defaultVal = (d.key in snapshot) ? (snapshot[d.key] ? 1 : 0) : 1;
      await queryDb(
        `INSERT INTO notification_settings (key, label, description, category, market, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description, category = EXCLUDED.category, market = EXCLUDED.market`,
        [d.key, d.label, d.description, d.category, d.market, defaultVal, new Date().toISOString()]
      );
    }

    // Sync current db values to disk snapshot
    const currentRows = await queryDb<{ key: string; enabled: number }>(`SELECT key, enabled FROM notification_settings`);
    if (currentRows && currentRows.length > 0) {
      const map: Record<string, boolean> = {};
      for (const r of currentRows) map[r.key] = Boolean(r.enabled);
      saveSnapshotToDisk(map);
    }
  } catch (err) {
    console.error('Error seeding notification_settings table:', err);
  }
}

/**
 * Returns all registered markets.
 */
export async function getRegisteredMarkets(): Promise<RegisteredMarket[]> {
  try {
    await ensureNotifSettingsSeeded();
    const rows = await queryDb<RegisteredMarket>(`SELECT market, label, created_at FROM registered_markets ORDER BY created_at ASC`);
    if (rows && rows.length > 0) return rows;
  } catch (err) {
    console.error('Error fetching registered markets:', err);
  }
  return [
    { market: 'futures', label: 'Futures', created_at: new Date().toISOString() },
    { market: 'forex', label: 'Forex', created_at: new Date().toISOString() }
  ];
}

/**
 * Registers a new market dynamically and creates its stream toggles.
 */
export async function registerMarket(marketName: string, customLabel?: string): Promise<{ markets: RegisteredMarket[]; settings: NotificationSetting[] }> {
  await ensureNotifSettingsSeeded();
  const cleanMarket = marketName.toLowerCase().replace(/[^a-z0-9_-]/g, '').trim();
  if (!cleanMarket) throw new Error('Invalid market name');
  const label = customLabel?.trim() || (cleanMarket.charAt(0).toUpperCase() + cleanMarket.slice(1));
  const now = new Date().toISOString();

  await queryDb(
    `INSERT INTO registered_markets (market, label, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT (market) DO UPDATE SET label = ?`,
    [cleanMarket, label, now, label]
  );

  const marketDefaults: Array<{ key: string; label: string; description: string; category: NotificationSetting['category']; market: string }> = [
    { key: `market_${cleanMarket}_all`, label: `${label} Alerts Master`, description: `Master switch to toggle ON/OFF all notifications for ${label} trades`, category: 'master', market: cleanMarket },
    { key: `${cleanMarket}_signals`,    label: `${label} Signals (SIGNAL)`, description: `Send SIGNAL alerts for new ${label} setups`, category: 'signal', market: cleanMarket },
    { key: `${cleanMarket}_manage`,     label: `${label} Management (MANAGE)`, description: `Send all MANAGE updates for ${label} trades`, category: 'manage', market: cleanMarket },
    { key: `${cleanMarket}_status`,     label: `${label} Status Updates (STATUS)`, description: `Send STATUS lifecycle updates for ${label} trades`, category: 'status', market: cleanMarket }
  ];

  for (const d of marketDefaults) {
    await queryDb(
      `INSERT INTO notification_settings (key, label, description, category, market, enabled, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)
       ON CONFLICT (key) DO UPDATE SET label = EXCLUDED.label, description = EXCLUDED.description, category = EXCLUDED.category, market = EXCLUDED.market`,
      [d.key, d.label, d.description, d.category, d.market, now]
    );
  }

  const [markets, settings] = await Promise.all([getRegisteredMarkets(), getNotificationSettings()]);
  return { markets, settings };
}

/**
 * Removes a custom registered market.
 */
export async function deleteRegisteredMarket(marketName: string): Promise<{ markets: RegisteredMarket[]; settings: NotificationSetting[] }> {
  const cleanMarket = marketName.toLowerCase().trim();
  if (cleanMarket === 'futures' || cleanMarket === 'forex') {
    throw new Error('Base markets (Futures and Forex) cannot be deleted');
  }

  await queryDb(`DELETE FROM registered_markets WHERE market = ?`, [cleanMarket]);
  await queryDb(`DELETE FROM notification_settings WHERE market = ? OR key LIKE ?`, [cleanMarket, `${cleanMarket}_%`]);

  const [markets, settings] = await Promise.all([getRegisteredMarkets(), getNotificationSettings()]);
  const map: Record<string, boolean> = {};
  for (const s of settings) map[s.key] = s.enabled;
  saveSnapshotToDisk(map);

  return { markets, settings };
}

/**
 * Returns all notification toggle settings.
 */
export async function getNotificationSettings(): Promise<NotificationSetting[]> {
  try {
    await ensureNotifSettingsSeeded();
    const rows = await queryDb<{ key: string; label: string; description: string; category: any; market: string; enabled: number; updated_at: string }>(
      `SELECT key, label, description, category, market, enabled, updated_at FROM notification_settings ORDER BY market ASC, category ASC, key ASC`
    );
    if (rows && rows.length > 0) {
      return rows.map(r => ({
        ...r,
        category: (r.category || 'action') as any,
        market: r.market || 'all',
        enabled: Boolean(r.enabled)
      }));
    }
  } catch (err) {
    console.error('Error fetching notification_settings:', err);
  }

  // Guaranteed fallback
  return BASE_NOTIF_DEFAULTS.map(d => ({
    key: d.key,
    label: d.label,
    description: d.description,
    category: d.category,
    market: d.market,
    enabled: true,
    updated_at: new Date().toISOString()
  }));
}

/**
 * Returns a map of key → enabled for fast lookup inside the notification service.
 */
export async function getNotificationSettingsMap(): Promise<Record<string, boolean>> {
  const rows = await getNotificationSettings();
  const map: Record<string, boolean> = {};
  for (const r of rows) map[r.key] = r.enabled;
  return map;
}

/**
 * Update a single notification toggle and persist to snapshot disk.
 */
export async function setNotificationSetting(key: string, enabled: boolean): Promise<void> {
  await ensureNotifSettingsSeeded();
  const val = enabled ? 1 : 0;
  const now = new Date().toISOString();

  await queryDb(
    `UPDATE notification_settings SET enabled = ?, updated_at = ? WHERE key = ?`,
    [val, now, key]
  );

  const map = await getNotificationSettingsMap();
  map[key] = enabled;
  saveSnapshotToDisk(map);
}

/**
 * Bulk updates notification toggles by market, category, or key list.
 */
export async function bulkSetNotificationSettings(
  filter: { market?: string; category?: string; keys?: string[] },
  enabled: boolean
): Promise<NotificationSetting[]> {
  await ensureNotifSettingsSeeded();
  const val = enabled ? 1 : 0;
  const now = new Date().toISOString();

  if (filter.keys && filter.keys.length > 0) {
    const placeholders = filter.keys.map(() => '?').join(',');
    await queryDb(
      `UPDATE notification_settings SET enabled = ?, updated_at = ? WHERE key IN (${placeholders})`,
      [val, now, ...filter.keys]
    );
  } else if (filter.market && filter.category) {
    await queryDb(
      `UPDATE notification_settings SET enabled = ?, updated_at = ? WHERE market = ? AND category = ?`,
      [val, now, filter.market, filter.category]
    );
  } else if (filter.market) {
    await queryDb(
      `UPDATE notification_settings SET enabled = ?, updated_at = ? WHERE market = ?`,
      [val, now, filter.market]
    );
  } else if (filter.category) {
    await queryDb(
      `UPDATE notification_settings SET enabled = ?, updated_at = ? WHERE category = ?`,
      [val, now, filter.category]
    );
  }

  const settings = await getNotificationSettings();
  const map: Record<string, boolean> = {};
  for (const s of settings) map[s.key] = s.enabled;
  saveSnapshotToDisk(map);
  return settings;
}

// ── Asset Display & Tracking Controls (Super Admin Only) ─────────────────────

export interface AssetSetting {
  symbol: string;
  market: string;
  name: string;
  display_enabled: boolean;
  allowed_sessions: string[];
  is_active_current_session?: boolean;
  current_session?: string;
  tracking_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface AssetSnapshotEntry {
  display_enabled: boolean;
  allowed_sessions: string[];
}

const ASSET_SNAPSHOT_PATH = path.resolve(process.cwd(), 'asset_settings_snapshot.json');

export const DEFAULT_ASSET_SESSIONS: Record<string, string[]> = {
  // Forex (Unrestricted display across sessions; individual asset filters still respected)
  'EUR/USD': ['all'],
  'GBP/USD': ['all'],
  'USD/JPY': ['all'],
  'AUD/USD': ['all'],
  'EUR/GBP': ['all'],
  'GBP/JPY': ['all'],
  'EUR/JPY': ['all'],
  'USD/CAD': ['all'],

  // Futures (Kept As Is: Unrestricted across all sessions)
  'CL': ['all'],
  'NQ': ['all'],
  'RTY': ['all'],
  'SI': ['all'],
  'ZN': ['all'],
  'ES': ['all'],
  'YM': ['all'],
  'GC': ['all'],
};

export const DEFAULT_ASSETS: Array<{ symbol: string; market: string; name: string }> = [
  { symbol: 'ES', market: 'futures', name: 'E-mini S&P 500' },
  { symbol: 'NQ', market: 'futures', name: 'E-mini Nasdaq 100' },
  { symbol: 'YM', market: 'futures', name: 'E-mini Dow Jones' },
  { symbol: 'GC', market: 'futures', name: 'Gold Futures' },
  { symbol: 'CL', market: 'futures', name: 'Crude Oil Futures' },
  { symbol: 'SI', market: 'futures', name: 'Silver Futures' },
  { symbol: 'RTY', market: 'futures', name: 'E-mini Russell 2000' },
  { symbol: 'ZN', market: 'futures', name: '10-Year T-Note Futures' },
  { symbol: 'EUR/USD', market: 'forex', name: 'Euro / US Dollar' },
  { symbol: 'GBP/USD', market: 'forex', name: 'British Pound / US Dollar' },
  { symbol: 'USD/JPY', market: 'forex', name: 'US Dollar / Japanese Yen' },
  { symbol: 'AUD/USD', market: 'forex', name: 'Australian Dollar / US Dollar' },
  { symbol: 'EUR/GBP', market: 'forex', name: 'Euro / British Pound' },
  { symbol: 'GBP/JPY', market: 'forex', name: 'British Pound / Japanese Yen' },
  { symbol: 'USD/CAD', market: 'forex', name: 'US Dollar / Canadian Dollar' },
  { symbol: 'EUR/JPY', market: 'forex', name: 'Euro / Japanese Yen' },
];

export function isSessionMatch(allowedSessions: string[] | undefined, targetSession: string): boolean {
  if (!allowedSessions || !Array.isArray(allowedSessions) || allowedSessions.length === 0) return false;
  const normalized = allowedSessions.map(s => String(s).toLowerCase().trim());
  if (normalized.includes('all')) return true;
  return normalized.includes((targetSession || '').toLowerCase().trim());
}

function saveAssetSnapshotToDisk(assetMap: Record<string, AssetSnapshotEntry | boolean>): void {
  try {
    fs.writeFileSync(ASSET_SNAPSHOT_PATH, JSON.stringify(assetMap, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save asset settings snapshot to disk:', err);
  }
}

function loadAssetSnapshotFromDisk(): Record<string, AssetSnapshotEntry> {
  try {
    if (fs.existsSync(ASSET_SNAPSHOT_PATH)) {
      const data = fs.readFileSync(ASSET_SNAPSHOT_PATH, 'utf8');
      const raw = JSON.parse(data);
      const res: Record<string, AssetSnapshotEntry> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (typeof v === 'boolean') {
          res[k] = {
            display_enabled: v,
            allowed_sessions: DEFAULT_ASSET_SESSIONS[k] || ['all']
          };
        } else if (v && typeof v === 'object') {
          res[k] = {
            display_enabled: (v as any).display_enabled ?? true,
            allowed_sessions: Array.isArray((v as any).allowed_sessions)
              ? (v as any).allowed_sessions
              : (DEFAULT_ASSET_SESSIONS[k] || ['all'])
          };
        }
      }
      return res;
    }
  } catch (err) {
    console.error('Failed to load asset settings snapshot from disk:', err);
  }
  return {};
}

let isAssetSettingsTableSeeded = false;

export async function ensureAssetSettingsSeeded(): Promise<void> {
  if (isAssetSettingsTableSeeded) return;
  try {
    await queryDb(`CREATE TABLE IF NOT EXISTS asset_settings (
      symbol TEXT PRIMARY KEY,
      market TEXT NOT NULL,
      name TEXT NOT NULL,
      display_enabled INTEGER NOT NULL DEFAULT 1,
      allowed_sessions TEXT DEFAULT '["all"]',
      tracking_enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`);

    // Migration guard: ensure allowed_sessions column exists in existing tables
    try {
      await queryDb(`ALTER TABLE asset_settings ADD COLUMN allowed_sessions TEXT DEFAULT '["all"]'`);
    } catch { /* Column already exists */ }

    const snapshot = loadAssetSnapshotFromDisk();

    // Check if table has existing records
    const existing = await queryDb<{ symbol: string; allowed_sessions?: string }>(`SELECT symbol, allowed_sessions FROM asset_settings`);
    const existingSymbols = new Set((existing || []).map(r => r.symbol));

    for (const a of DEFAULT_ASSETS) {
      const snapEntry = snapshot[a.symbol];
      const defaultSessions = snapEntry?.allowed_sessions || DEFAULT_ASSET_SESSIONS[a.symbol] || ['all'];
      if (!existingSymbols.has(a.symbol)) {
        const isDisplay = snapEntry !== undefined ? (snapEntry.display_enabled ? 1 : 0) : 1;
        await queryDb(
          `INSERT INTO asset_settings (symbol, market, name, display_enabled, allowed_sessions, tracking_enabled, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
           ON CONFLICT (symbol) DO NOTHING`,
          [a.symbol, a.market, a.name, isDisplay, JSON.stringify(defaultSessions)]
        );
      } else {
        // If existing record has empty or unseeded allowed_sessions, backfill with agreed default
        const existingRecord = existing.find(e => e.symbol === a.symbol);
        if (!existingRecord?.allowed_sessions || existingRecord.allowed_sessions === '["all"]') {
          if (DEFAULT_ASSET_SESSIONS[a.symbol]) {
            await queryDb(
              `UPDATE asset_settings SET allowed_sessions = ? WHERE symbol = ?`,
              [JSON.stringify(DEFAULT_ASSET_SESSIONS[a.symbol]), a.symbol]
            );
          }
        }
      }
    }

    // Sync snapshot to DB
    const currentRows = await queryDb<{ symbol: string; display_enabled: any; allowed_sessions?: string }>(
      `SELECT symbol, display_enabled, allowed_sessions FROM asset_settings`
    );
    if (currentRows && currentRows.length > 0) {
      const map: Record<string, AssetSnapshotEntry> = {};
      for (const r of currentRows) {
        let sessions: string[] = ['all'];
        if (r.allowed_sessions) {
          try {
            sessions = typeof r.allowed_sessions === 'string' ? JSON.parse(r.allowed_sessions) : r.allowed_sessions;
          } catch {
            sessions = DEFAULT_ASSET_SESSIONS[r.symbol] || ['all'];
          }
        } else {
          sessions = DEFAULT_ASSET_SESSIONS[r.symbol] || ['all'];
        }
        map[r.symbol] = {
          display_enabled: r.display_enabled === 1 || r.display_enabled === true || r.display_enabled === '1' || r.display_enabled === 't',
          allowed_sessions: sessions,
        };
      }
      saveAssetSnapshotToDisk(map);
    }

    isAssetSettingsTableSeeded = true;
  } catch (err) {
    console.error('Error seeding asset_settings table:', err);
  }
}

export async function getAssetSettings(): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const currentKz = getCurrentKillzone().killzone;
  return await dbCache.cached('asset_settings', `all:${currentKz}`, 30_000, async () => {
  try {
    const rows = await queryDb<{
      symbol: string;
      market: string;
      name: string;
      display_enabled: number | boolean | string;
      allowed_sessions?: string;
      tracking_enabled: number | boolean | string;
      created_at: string;
      updated_at: string;
    }>(
      `SELECT symbol, market, name, display_enabled, allowed_sessions, tracking_enabled, created_at, updated_at
       FROM asset_settings ORDER BY market ASC, symbol ASC`
    );
    return rows.map(r => {
      let sessions: string[] = ['all'];
      if (r.allowed_sessions) {
        try {
          sessions = typeof r.allowed_sessions === 'string' ? JSON.parse(r.allowed_sessions) : r.allowed_sessions;
        } catch {
          sessions = DEFAULT_ASSET_SESSIONS[r.symbol] || ['all'];
        }
      } else {
        sessions = DEFAULT_ASSET_SESSIONS[r.symbol] || ['all'];
      }
      const isMasterEnabled = r.display_enabled === 1 || r.display_enabled === true || r.display_enabled === '1' || r.display_enabled === 't';
      const isForex = r.symbol.includes('/');
      const isSessionActive = isMasterEnabled && (!isForex || isSessionMatch(sessions, currentKz));

      return {
        symbol: r.symbol,
        market: r.market,
        name: r.name,
        display_enabled: isMasterEnabled,
        allowed_sessions: sessions,
        is_active_current_session: isSessionActive,
        current_session: currentKz,
        tracking_enabled: r.tracking_enabled === 1 || r.tracking_enabled === true || r.tracking_enabled === '1' || r.tracking_enabled === 't',
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    });
  } catch (err) {
    console.error('Error fetching asset_settings:', err);
    const currentKz = getCurrentKillzone().killzone;
    return DEFAULT_ASSETS.map(a => {
      const sessions = DEFAULT_ASSET_SESSIONS[a.symbol] || ['all'];
      const isFx = a.symbol.includes('/');
      return {
        symbol: a.symbol,
        market: a.market,
        name: a.name,
        display_enabled: true,
        allowed_sessions: sessions,
        is_active_current_session: !isFx || isSessionMatch(sessions, currentKz),
        current_session: currentKz,
        tracking_enabled: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
    });
  }
  });
}

export async function getDisabledDisplayAssets(currentSession?: string): Promise<string[]> {
  const session = currentSession || getCurrentKillzone().killzone;
  return await dbCache.cached('asset_settings', `disabled:${session}`, 30_000, async () => {
  try {
    await ensureAssetSettingsSeeded();
    const rows = await queryDb<{ symbol: string; display_enabled: any; allowed_sessions?: string }>(
      `SELECT symbol, display_enabled, allowed_sessions FROM asset_settings`
    );
    return rows
      .filter(r => {
        const isMaster = r.display_enabled === 1 || r.display_enabled === true || r.display_enabled === '1' || r.display_enabled === 't';
        if (!isMaster) return true;

        // Session-aware gating applies strictly to Forex; Futures are kept as is across all trading sessions
        const isForex = r.symbol.includes('/');
        if (!isForex) return false;

        let sessions: string[] = ['all'];
        if (r.allowed_sessions) {
          try {
            sessions = typeof r.allowed_sessions === 'string' ? JSON.parse(r.allowed_sessions) : r.allowed_sessions;
          } catch {
            sessions = DEFAULT_ASSET_SESSIONS[r.symbol] || ['all'];
          }
        } else {
          sessions = DEFAULT_ASSET_SESSIONS[r.symbol] || ['all'];
        }

        return !isSessionMatch(sessions, session);
      })
      .map(r => r.symbol);
  } catch {
    return [];
  }
  });
}

export async function setAssetDisplay(symbol: string, displayEnabled: boolean): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const val = displayEnabled ? 1 : 0;
  const now = new Date().toISOString();
  await queryDb(
    `UPDATE asset_settings SET display_enabled = ?, updated_at = ? WHERE symbol = ?`,
    [val, now, symbol.trim()]
  );
  const all = await getAssetSettings();
  const map: Record<string, AssetSnapshotEntry> = {};
  for (const a of all) {
    map[a.symbol] = { display_enabled: a.display_enabled, allowed_sessions: a.allowed_sessions };
  }
  saveAssetSnapshotToDisk(map);
  return all;
}

export async function setAssetSessions(symbol: string, allowedSessions: string[]): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const cleanSym = symbol.trim();
  const validSessions = Array.isArray(allowedSessions) ? allowedSessions.map(s => s.toLowerCase().trim()).filter(Boolean) : ['all'];
  const now = new Date().toISOString();
  await queryDb(
    `UPDATE asset_settings SET allowed_sessions = ?, updated_at = ? WHERE symbol = ?`,
    [JSON.stringify(validSessions), now, cleanSym]
  );
  const all = await getAssetSettings();
  const map: Record<string, AssetSnapshotEntry> = {};
  for (const a of all) {
    map[a.symbol] = { display_enabled: a.display_enabled, allowed_sessions: a.allowed_sessions };
  }
  saveAssetSnapshotToDisk(map);
  return all;
}

export async function bulkSetAssetDisplay(
  filter: { market?: string; symbols?: string[] },
  displayEnabled: boolean
): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const val = displayEnabled ? 1 : 0;
  const now = new Date().toISOString();

  if (filter.symbols && filter.symbols.length > 0) {
    const placeholders = filter.symbols.map(() => '?').join(',');
    await queryDb(
      `UPDATE asset_settings SET display_enabled = ?, updated_at = ? WHERE symbol IN (${placeholders})`,
      [val, now, ...filter.symbols]
    );
  } else if (filter.market) {
    await queryDb(
      `UPDATE asset_settings SET display_enabled = ?, updated_at = ? WHERE LOWER(market) = LOWER(?)`,
      [val, now, filter.market.trim()]
    );
  } else {
    await queryDb(
      `UPDATE asset_settings SET display_enabled = ?, updated_at = ?`,
      [val, now]
    );
  }

  const all = await getAssetSettings();
  const map: Record<string, AssetSnapshotEntry> = {};
  for (const a of all) {
    map[a.symbol] = { display_enabled: a.display_enabled, allowed_sessions: a.allowed_sessions };
  }
  saveAssetSnapshotToDisk(map);
  return all;
}

export async function bulkSetAssetSessions(
  filter: { market?: string; symbols?: string[] },
  allowedSessions: string[]
): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const validSessions = Array.isArray(allowedSessions) ? allowedSessions.map(s => s.toLowerCase().trim()).filter(Boolean) : ['all'];
  const jsonSessions = JSON.stringify(validSessions);
  const now = new Date().toISOString();

  if (filter.symbols && filter.symbols.length > 0) {
    const placeholders = filter.symbols.map(() => '?').join(',');
    await queryDb(
      `UPDATE asset_settings SET allowed_sessions = ?, updated_at = ? WHERE symbol IN (${placeholders})`,
      [jsonSessions, now, ...filter.symbols]
    );
  } else if (filter.market) {
    await queryDb(
      `UPDATE asset_settings SET allowed_sessions = ?, updated_at = ? WHERE LOWER(market) = LOWER(?)`,
      [jsonSessions, now, filter.market.trim()]
    );
  } else {
    await queryDb(
      `UPDATE asset_settings SET allowed_sessions = ?, updated_at = ?`,
      [jsonSessions, now]
    );
  }

  const all = await getAssetSettings();
  const map: Record<string, AssetSnapshotEntry> = {};
  for (const a of all) {
    map[a.symbol] = { display_enabled: a.display_enabled, allowed_sessions: a.allowed_sessions };
  }
  saveAssetSnapshotToDisk(map);
  return all;
}

export async function applyDefaultSessionMatrix(): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const now = new Date().toISOString();
  for (const [symbol, sessions] of Object.entries(DEFAULT_ASSET_SESSIONS)) {
    await queryDb(
      `UPDATE asset_settings SET allowed_sessions = ?, updated_at = ? WHERE symbol = ?`,
      [JSON.stringify(sessions), now, symbol]
    );
  }
  const all = await getAssetSettings();
  const map: Record<string, AssetSnapshotEntry> = {};
  for (const a of all) {
    map[a.symbol] = { display_enabled: a.display_enabled, allowed_sessions: a.allowed_sessions };
  }
  saveAssetSnapshotToDisk(map);
  return all;
}

export async function registerCustomAsset(symbol: string, market: string, name: string, allowedSessions: string[] = ['all']): Promise<AssetSetting[]> {
  await ensureAssetSettingsSeeded();
  const cleanSym = symbol.trim().toUpperCase();
  const cleanMarket = market.trim().toLowerCase();
  const cleanName = (name || cleanSym).trim();
  const now = new Date().toISOString();
  const sessions = JSON.stringify(allowedSessions && allowedSessions.length > 0 ? allowedSessions : ['all']);

  await queryDb(
    `INSERT INTO asset_settings (symbol, market, name, display_enabled, allowed_sessions, tracking_enabled, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, 1, ?, ?)
     ON CONFLICT (symbol) DO UPDATE SET name = ?, market = ?, updated_at = ?`,
    [cleanSym, cleanMarket, cleanName, sessions, now, now, cleanName, cleanMarket, now]
  );

  const all = await getAssetSettings();
  const map: Record<string, AssetSnapshotEntry> = {};
  for (const a of all) {
    map[a.symbol] = { display_enabled: a.display_enabled, allowed_sessions: a.allowed_sessions };
  }
  saveAssetSnapshotToDisk(map);
  return all;
}

// ── SND Signal-by-Signal Processing Audit Reports ────────────────────────────

export interface SignalAuditReportRecord {
  id: string;
  report_number: number;
  title: string;
  session_name?: string;
  period_start: string;
  period_end: string;
  signals_count: number;
  active_count: number;
  closed_count: number;
  pdf_path?: string;
  summary_json?: string;
  telegram_sent: number;
  created_at: string;
}

export interface VpsTradeSyncRecord {
  id: string;
  setup_id: string;
  ticket_number?: string;
  lots?: number;
  executed_action?: string;
  outcome_status?: string;
  root_cause_notes?: string;
  vps_timestamp?: string;
  created_at: string;
}

export async function getNextAuditReportNumber(): Promise<number> {
  const rows = await queryDb<{ max_num: number | string | null }>(
    `SELECT MAX(report_number) as max_num FROM signal_audit_reports`
  );
  const currentMax = rows.length > 0 && rows[0].max_num ? Number(rows[0].max_num) : 0;
  return currentMax + 1;
}

export async function saveSignalAuditReport(report: SignalAuditReportRecord): Promise<void> {
  await queryDb(
    `INSERT INTO signal_audit_reports (
      id, report_number, title, session_name, period_start, period_end,
      signals_count, active_count, closed_count, pdf_path, summary_json,
      telegram_sent, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      report_number = ?, title = ?, session_name = ?, period_start = ?,
      period_end = ?, signals_count = ?, active_count = ?, closed_count = ?,
      pdf_path = ?, summary_json = ?, telegram_sent = ?`,
    [
      report.id, report.report_number, report.title, report.session_name || null,
      report.period_start, report.period_end, report.signals_count || 0,
      report.active_count || 0, report.closed_count || 0, report.pdf_path || null,
      report.summary_json || null, report.telegram_sent || 0, report.created_at,
      report.report_number, report.title, report.session_name || null,
      report.period_start, report.period_end, report.signals_count || 0,
      report.active_count || 0, report.closed_count || 0, report.pdf_path || null,
      report.summary_json || null, report.telegram_sent || 0
    ]
  );
}

export async function getLatestSignalAuditReport(): Promise<SignalAuditReportRecord | null> {
  const rows = await queryDb<SignalAuditReportRecord>(
    `SELECT * FROM signal_audit_reports ORDER BY report_number DESC, created_at DESC LIMIT 1`
  );
  return rows.length > 0 ? rows[0] : null;
}

export async function getSignalAuditReportById(id: string): Promise<SignalAuditReportRecord | null> {
  if (!id || id === 'latest') {
    return getLatestSignalAuditReport();
  }
  const num = Number(id);
  const rows = await queryDb<SignalAuditReportRecord>(
    `SELECT * FROM signal_audit_reports WHERE id = ? OR (report_number = ? AND ? > 0) ORDER BY created_at DESC LIMIT 1`,
    [id, isNaN(num) ? -1 : num, isNaN(num) ? -1 : num]
  );
  return rows.length > 0 ? rows[0] : null;
}

export async function listSignalAuditReports(limit = 30): Promise<SignalAuditReportRecord[]> {
  return await queryDb<SignalAuditReportRecord>(
    `SELECT * FROM signal_audit_reports ORDER BY report_number DESC, created_at DESC LIMIT ?`, [limit]
  );
}

export async function getSignalsForTradingDay(startUtcIso: string, endUtcIso: string): Promise<EdgeSetup[]> {
  // Query all setups created within the trading day window across forex and futures
  const forex = await queryDb<EdgeSetup>(
    `SELECT *, COALESCE(market, 'forex') AS market FROM forex_edge_setups 
     WHERE created_at >= ? AND created_at <= ? 
     ORDER BY created_at ASC`,
    [startUtcIso, endUtcIso]
  );

  const futures = await queryDb<EdgeSetup>(
    `SELECT *, COALESCE(market, 'futures') AS market FROM edge_setups 
     WHERE created_at >= ? AND created_at <= ? 
     ORDER BY created_at ASC`,
    [startUtcIso, endUtcIso]
  );

  // Combine and sort chronologically
  const all = [...forex, ...futures];
  all.sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime());
  return all;
}

export async function getVpsTradeSync(setupId: string): Promise<VpsTradeSyncRecord | null> {
  const rows = await queryDb<VpsTradeSyncRecord>(
    `SELECT * FROM vps_trade_sync WHERE setup_id = ? ORDER BY created_at DESC LIMIT 1`, [setupId]
  );
  return rows.length > 0 ? rows[0] : null;
}

export async function upsertVpsTradeSync(data: Partial<VpsTradeSyncRecord> & { setup_id: string }): Promise<void> {
  const id = data.id || `vps_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
  const now = new Date().toISOString();
  await queryDb(
    `INSERT INTO vps_trade_sync (
      id, setup_id, ticket_number, lots, executed_action,
      outcome_status, root_cause_notes, vps_timestamp, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (id) DO UPDATE SET
      ticket_number = COALESCE(?, ticket_number),
      lots = COALESCE(?, lots),
      executed_action = COALESCE(?, executed_action),
      outcome_status = COALESCE(?, outcome_status),
      root_cause_notes = COALESCE(?, root_cause_notes),
      vps_timestamp = COALESCE(?, vps_timestamp)`,
    [
      id, data.setup_id, data.ticket_number || null, data.lots || null,
      data.executed_action || null, data.outcome_status || null,
      data.root_cause_notes || null, data.vps_timestamp || null, now,
      data.ticket_number || null, data.lots || null,
      data.executed_action || null, data.outcome_status || null,
      data.root_cause_notes || null, data.vps_timestamp || null
    ]
  );
}

