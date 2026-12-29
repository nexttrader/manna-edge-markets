import path from 'path';
import fs from 'fs';
import Database from 'better-sqlite3';
import { Pool } from 'pg';
import { ensureActiveSignalsRestored } from './signal-snapshot-restore';
import { purgePreCutoffMtfTradesFromDb, purgeTwelveDataFallbackForexLossesFromDb, purgeWeekendTradesFromDb } from './weekend-cleanup';
import { dbCache } from './cache';

let sqliteDb: Database.Database | null = null;
let pgPool: Pool | null = null;
let isPgAvailable = false;

export function isPg(): boolean {
    return !!process.env.DATABASE_URL && isPgAvailable;
}

export function getSqliteDb(): Database.Database {
    if (!sqliteDb) {
        const defaultPath = path.resolve(__dirname, '../../../killzone.db');
        const dbPath = process.env.SQLITE_DB_PATH || defaultPath;
        sqliteDb = new Database(dbPath);
        sqliteDb.pragma('journal_mode = WAL');
        sqliteDb.pragma('foreign_keys = ON');
    }
    return sqliteDb;
}

export function getPgPool(): Pool {
    if (!pgPool) {
        let connectionString = process.env.DATABASE_URL || '';
        pgPool = new Pool({
            connectionString,
            ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: false },
            max: 15,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 10000
        });
        pgPool.on('error', (err) => {
            console.error('PG pool idle client error:', err.message);
        });
    }
    return pgPool;
}

// Unified query runner supporting both PostgreSQL and SQLite seamlessly
export async function queryDb<T = any>(
    sql: string,
    params: any[] = [],
    options?: { skipCacheInvalidation?: boolean }
): Promise<T[]> {
    if (isPg()) {
        const pool = getPgPool();
        let index = 1;
        const pgSql = sql.replace(/\?/g, () => `$${index++}`);
        const res = await pool.query(pgSql, params);
        if (!options?.skipCacheInvalidation) {
            dbCache.invalidateBySql(sql);
        }
        return res.rows as T[];
    } else {
        const db = getSqliteDb();
        const stmt = db.prepare(sql);
        const trimmed = sql.trim().toUpperCase();
        if (trimmed.startsWith('SELECT') || trimmed.startsWith('WITH')) {
            return stmt.all(...params) as T[];
        } else {
            const info = stmt.run(...params);
            if (!options?.skipCacheInvalidation) {
                dbCache.invalidateBySql(sql);
            }
            return [info as any] as T[];
        }
    }
}

export function getDb(): Database.Database {
    return getSqliteDb();
}

export async function initializeDatabase(): Promise<void> {
    if (process.env.DATABASE_URL) {
        console.log('Initializing PostgreSQL (Supabase) database...');
        try {
            const pool = getPgPool();
            const client = await pool.connect();
            try {
                // ── Safe column migrations (idempotent, run before CREATE TABLE block) ──
                // These ADD COLUMN IF NOT EXISTS calls handle tables that existed BEFORE
                // a column was introduced. Each runs independently so one failure doesn't
                // abort the rest.
                const safeAlters = [
                    `ALTER TABLE edge_setups ADD COLUMN IF NOT EXISTS strategy_id TEXT DEFAULT 'manna_basic'`,
                    `ALTER TABLE edge_setups ADD COLUMN IF NOT EXISTS strategy_tier TEXT DEFAULT 'basic'`,
                    `ALTER TABLE edge_setups ADD COLUMN IF NOT EXISTS resolved_at TEXT`,
                    `ALTER TABLE edge_setups ADD COLUMN IF NOT EXISTS is_breakeven INTEGER DEFAULT 0`,
                    `ALTER TABLE edge_setups ADD COLUMN IF NOT EXISTS initial_stop DOUBLE PRECISION`,
                    `ALTER TABLE edge_setups ADD COLUMN IF NOT EXISTS entry_triggered_at TEXT`,
                    `ALTER TABLE forex_edge_setups ADD COLUMN IF NOT EXISTS strategy_id TEXT DEFAULT 'manna_basic'`,
                    `ALTER TABLE forex_edge_setups ADD COLUMN IF NOT EXISTS strategy_tier TEXT DEFAULT 'basic'`,
                    `ALTER TABLE forex_edge_setups ADD COLUMN IF NOT EXISTS resolved_at TEXT`,
                    `ALTER TABLE forex_edge_setups ADD COLUMN IF NOT EXISTS is_breakeven INTEGER DEFAULT 0`,
                    `ALTER TABLE forex_edge_setups ADD COLUMN IF NOT EXISTS initial_stop DOUBLE PRECISION`,
                    `ALTER TABLE forex_edge_setups ADD COLUMN IF NOT EXISTS entry_triggered_at TEXT`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS strategy_id TEXT DEFAULT 'manna_basic'`,
                    `ALTER TABLE publish_runs ADD COLUMN IF NOT EXISTS trigger_type TEXT DEFAULT 'scheduled'`,
                    `ALTER TABLE invalidation_audit ADD COLUMN IF NOT EXISTS instrument TEXT`,
                    `ALTER TABLE performance_reports ADD COLUMN IF NOT EXISTS published_by_email TEXT`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS visible_to_admins INTEGER DEFAULT 1`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS visible_to_traders INTEGER DEFAULT 1`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS super_admin_max_signals INTEGER DEFAULT 6`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS super_admin_min_conviction DOUBLE PRECISION DEFAULT 70.0`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS public_max_signals INTEGER DEFAULT 6`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS public_min_conviction DOUBLE PRECISION DEFAULT 70.0`,
                    `ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS halved_floor_tp1_be INTEGER DEFAULT 0`,
                    `UPDATE strategy_settings SET halved_floor_tp1_be = 1 WHERE id = 'manna_snd'`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS was_runner INTEGER DEFAULT 0`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS runner_realized_r DOUBLE PRECISION DEFAULT 0.0`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS is_breakeven INTEGER DEFAULT 0`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS mfe DOUBLE PRECISION`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS highest_price DOUBLE PRECISION`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS lowest_price DOUBLE PRECISION`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS bars_held INTEGER`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS duration_min DOUBLE PRECISION`,
                    `ALTER TABLE outcomes ADD COLUMN IF NOT EXISTS exit_reason TEXT`,
                    `CREATE INDEX IF NOT EXISTS idx_edge_setups_strategy ON edge_setups(strategy_id)`,
                    `CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_strategy ON forex_edge_setups(strategy_id)`,
                    `CREATE INDEX IF NOT EXISTS idx_outcomes_setup_id ON outcomes(setup_id)`,
                    `CREATE INDEX IF NOT EXISTS idx_outcomes_created_at ON outcomes(created_at DESC)`,
                    `CREATE INDEX IF NOT EXISTS idx_invalidation_audit_timestamp_desc ON invalidation_audit(timestamp DESC)`,
                    `CREATE INDEX IF NOT EXISTS idx_invalidation_audit_setup_id ON invalidation_audit(setup_id)`,
                    `CREATE INDEX IF NOT EXISTS idx_publish_runs_created_at_desc ON publish_runs(created_at DESC)`,
                    `CREATE INDEX IF NOT EXISTS idx_edge_setups_state_created_desc ON edge_setups(signal_state, created_at DESC)`,
                    `CREATE INDEX IF NOT EXISTS idx_edge_setups_superseded_state ON edge_setups(superseded, signal_state)`,
                    `CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_state_created_desc ON forex_edge_setups(signal_state, created_at DESC)`,
                    `CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_superseded_state ON forex_edge_setups(superseded, signal_state)`,
                    `CREATE INDEX IF NOT EXISTS idx_user_profiles_lower_email ON user_profiles(LOWER(email))`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS membership_tier TEXT`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS access_expires_at TEXT`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS membership_source TEXT`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS billing_renewal_at TEXT`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS grace_expires_at TEXT`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS revoked_reason TEXT`,
                    `ALTER TABLE user_profiles ADD COLUMN IF NOT EXISTS session_version INTEGER DEFAULT 1`,
                    // Hard-cap PnL values in outcomes table to exact R multiples
                    `UPDATE outcomes SET realized_pl = -1.0 WHERE outcome_type = 'sl_hit' AND (realized_pl IS NULL OR realized_pl < -1.0 OR realized_pl > 0)`,
                    `UPDATE outcomes SET realized_pl = 0.0 WHERE (outcome_type = 'be_hit' OR outcome_type = 'breakeven') AND realized_pl != 0.0`,
                    `UPDATE outcomes SET realized_pl = 2.0 WHERE outcome_type = 'tp1_hit' AND (realized_pl IS NULL OR realized_pl <= 0)`,
                    `UPDATE outcomes SET realized_pl = 3.0 WHERE outcome_type = 'tp2_hit' AND (realized_pl IS NULL OR realized_pl <= 0)`,
                    // Clean up any duplicate outcome logs (keep only the earliest created for each setup)
                    `DELETE FROM outcomes WHERE id NOT IN (SELECT MIN(id) FROM outcomes GROUP BY setup_id)`,
                    // Retroactive restoration of premature outcomes & setups where trade was never filled
                    `DELETE FROM outcomes WHERE setup_id IN (SELECT id FROM edge_setups WHERE entry_triggered_at IS NULL UNION SELECT id FROM forex_edge_setups WHERE entry_triggered_at IS NULL)`,
                    `UPDATE edge_setups SET signal_state = 'awaiting_entry', tradable = 1, resolved_at = NULL, invalidation_reason = NULL, is_breakeven = 0, stop = COALESCE(initial_stop, stop) WHERE entry_triggered_at IS NULL AND superseded = 0 AND signal_state IN ('resolved', 'runner')`,
                    `UPDATE forex_edge_setups SET signal_state = 'awaiting_entry', tradable = 1, resolved_at = NULL, invalidation_reason = NULL, is_breakeven = 0, stop = COALESCE(initial_stop, stop) WHERE entry_triggered_at IS NULL AND superseded = 0 AND signal_state IN ('resolved', 'runner')`,
                    // Fix: clear stale entry_price_recorded on awaiting_entry signals.
                    // These were incorrectly written by the snapshot restore fallback (entry_zone_mid was used
                    // as a placeholder), causing the signal card to show a fake "Exact Fill" price.
                    `UPDATE edge_setups SET entry_price_recorded = NULL WHERE signal_state = 'awaiting_entry' AND entry_triggered_at IS NULL AND entry_price_recorded IS NOT NULL`,
                    `UPDATE forex_edge_setups SET entry_price_recorded = NULL WHERE signal_state = 'awaiting_entry' AND entry_triggered_at IS NULL AND entry_price_recorded IS NOT NULL`,
                    `CREATE TABLE IF NOT EXISTS superadmin_edge_setups (id TEXT PRIMARY KEY, instrument TEXT NOT NULL, market TEXT DEFAULT 'forex', created_at TEXT NOT NULL, created_by_run TEXT, killzone_origin TEXT NOT NULL, killzone_origin_at TEXT, bias TEXT NOT NULL, entry_zone_low DOUBLE PRECISION NOT NULL, entry_zone_high DOUBLE PRECISION NOT NULL, entry_zone_mid DOUBLE PRECISION NOT NULL, stop DOUBLE PRECISION NOT NULL, tp1 DOUBLE PRECISION NOT NULL, tp2 DOUBLE PRECISION, r_multiple_1 DOUBLE PRECISION, r_multiple_2 DOUBLE PRECISION, signal_state TEXT NOT NULL DEFAULT 'awaiting_entry', superseded INTEGER DEFAULT 0, invalidation_reason TEXT, invalidation_detail TEXT, entry_triggered_at TEXT, tradable INTEGER DEFAULT 1, conviction_score DOUBLE PRECISION, liquidity_score DOUBLE PRECISION, strategy_id TEXT DEFAULT 'elite_fractal', strategy_tier TEXT DEFAULT 'elite', metadata TEXT, resolved_at TEXT, state_machine_state TEXT DEFAULT 'IDLE', state_machine_phase TEXT DEFAULT 'SCANNING', state_changed_at TEXT)`,
                    `CREATE INDEX IF NOT EXISTS idx_superadmin_edge_setups_instrument ON superadmin_edge_setups(instrument, signal_state)`,
                    `CREATE INDEX IF NOT EXISTS idx_superadmin_edge_setups_state_created_desc ON superadmin_edge_setups(signal_state, created_at DESC)`,
                    `CREATE INDEX IF NOT EXISTS idx_mtf_style_setups_state_created_desc ON mtf_style_setups(signal_state, created_at DESC)`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS entry_price_recorded DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS is_breakeven INTEGER DEFAULT 0`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS initial_stop DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS mae DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS mfe DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS duration_min DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS exit_price DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS realized_r DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS exit_reason TEXT`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS spread_at_entry DOUBLE PRECISION`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS is_news_window INTEGER DEFAULT 0`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS news_event_name TEXT`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS audit_status TEXT`,
                    `ALTER TABLE superadmin_edge_setups ADD COLUMN IF NOT EXISTS audit_verified_at TEXT`,
                    `CREATE TABLE IF NOT EXISTS superadmin_strategy_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`,
                    `UPDATE superadmin_edge_setups SET signal_state = 'active', entry_triggered_at = COALESCE(entry_triggered_at, created_at), entry_price_recorded = COALESCE(entry_price_recorded, entry_zone_mid), initial_stop = COALESCE(initial_stop, stop) WHERE signal_state = 'awaiting_entry'`,
                    `CREATE TABLE IF NOT EXISTS signal_center_config (id TEXT PRIMARY KEY DEFAULT 'current', config_json TEXT NOT NULL, updated_at TEXT NOT NULL)`,
                    `CREATE TABLE IF NOT EXISTS telegram_dispatched_signals (setup_id TEXT PRIMARY KEY, source TEXT NOT NULL, brand_prefix TEXT NOT NULL, trade_id TEXT NOT NULL, instrument TEXT NOT NULL, market TEXT NOT NULL, bias TEXT NOT NULL, order_type TEXT NOT NULL, tp_mode TEXT NOT NULL, dispatched_at TEXT NOT NULL, be_sent INTEGER DEFAULT 0, tp1_sent INTEGER DEFAULT 0, tp2_sent INTEGER DEFAULT 0, closed_at TEXT, close_reason TEXT)`,
                    `CREATE INDEX IF NOT EXISTS idx_tg_dispatched_source_open ON telegram_dispatched_signals(source, closed_at)`,
                    `CREATE INDEX IF NOT EXISTS idx_tg_dispatched_instrument ON telegram_dispatched_signals(instrument, dispatched_at)`,
                    `CREATE TABLE IF NOT EXISTS telegram_dispatch_audit (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, setup_id TEXT, trade_id TEXT, source TEXT NOT NULL, event_type TEXT NOT NULL, event_key TEXT NOT NULL, instrument TEXT, market TEXT, bias TEXT, decision TEXT NOT NULL, reason TEXT NOT NULL, message_preview TEXT)`,
                    `CREATE INDEX IF NOT EXISTS idx_tg_audit_created ON telegram_dispatch_audit(created_at)`
                ];
                for (const sql of safeAlters) {
                    try { await client.query(sql); } catch (_) { /* column/index/query safe execution */ }
                }

                await client.query(`
                    CREATE TABLE IF NOT EXISTS edge_setups (
                        id TEXT PRIMARY KEY,
                        instrument TEXT NOT NULL,
                        market TEXT DEFAULT 'futures',
                        created_at TEXT NOT NULL,
                        created_by_run TEXT,
                        killzone_origin TEXT NOT NULL,
                        killzone_origin_at TEXT,
                        bias TEXT NOT NULL,
                        entry_zone_low DOUBLE PRECISION NOT NULL,
                        entry_zone_high DOUBLE PRECISION NOT NULL,
                        entry_zone_mid DOUBLE PRECISION NOT NULL,
                        entry_price_recorded DOUBLE PRECISION,
                        entry_price_executed DOUBLE PRECISION,
                        stop DOUBLE PRECISION NOT NULL,
                        tp1 DOUBLE PRECISION NOT NULL,
                        tp2 DOUBLE PRECISION,
                        r_multiple_1 DOUBLE PRECISION,
                        r_multiple_2 DOUBLE PRECISION,
                        signal_state TEXT NOT NULL DEFAULT 'awaiting_entry',
                        superseded INTEGER DEFAULT 0,
                        superseded_by TEXT,
                        invalidation_reason TEXT,
                        invalidation_detail TEXT,
                        entry_triggered_at TEXT,
                        tradable INTEGER DEFAULT 1,
                        conviction_score DOUBLE PRECISION,
                        liquidity_score DOUBLE PRECISION,
                        strategy_id TEXT DEFAULT 'manna_basic',
                        strategy_tier TEXT DEFAULT 'basic',
                        metadata TEXT,
                        resolved_at TEXT,
                        is_breakeven INTEGER DEFAULT 0,
                        initial_stop DOUBLE PRECISION
                    );
                    CREATE INDEX IF NOT EXISTS idx_edge_setups_instrument_state ON edge_setups(instrument, signal_state, superseded);
                    CREATE INDEX IF NOT EXISTS idx_edge_setups_killzone_origin ON edge_setups(killzone_origin);
                    CREATE INDEX IF NOT EXISTS idx_edge_setups_strategy ON edge_setups(strategy_id);

                    CREATE TABLE IF NOT EXISTS forex_edge_setups (
                        id TEXT PRIMARY KEY,
                        instrument TEXT NOT NULL,
                        market TEXT DEFAULT 'forex',
                        created_at TEXT NOT NULL,
                        created_by_run TEXT,
                        killzone_origin TEXT NOT NULL,
                        killzone_origin_at TEXT,
                        bias TEXT NOT NULL,
                        entry_zone_low DOUBLE PRECISION NOT NULL,
                        entry_zone_high DOUBLE PRECISION NOT NULL,
                        entry_zone_mid DOUBLE PRECISION NOT NULL,
                        entry_price_recorded DOUBLE PRECISION,
                        entry_price_executed DOUBLE PRECISION,
                        stop DOUBLE PRECISION NOT NULL,
                        tp1 DOUBLE PRECISION NOT NULL,
                        tp2 DOUBLE PRECISION,
                        r_multiple_1 DOUBLE PRECISION,
                        r_multiple_2 DOUBLE PRECISION,
                        signal_state TEXT NOT NULL DEFAULT 'awaiting_entry',
                        superseded INTEGER DEFAULT 0,
                        superseded_by TEXT,
                        invalidation_reason TEXT,
                        invalidation_detail TEXT,
                        entry_triggered_at TEXT,
                        tradable INTEGER DEFAULT 1,
                        conviction_score DOUBLE PRECISION,
                        liquidity_score DOUBLE PRECISION,
                        strategy_id TEXT DEFAULT 'manna_basic',
                        strategy_tier TEXT DEFAULT 'basic',
                        metadata TEXT,
                        resolved_at TEXT,
                        is_breakeven INTEGER DEFAULT 0,
                        initial_stop DOUBLE PRECISION
                    );
                    CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_instrument_state ON forex_edge_setups(instrument, signal_state, superseded);
                    CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_killzone_origin ON forex_edge_setups(killzone_origin);
                    CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_strategy ON forex_edge_setups(strategy_id);

                    CREATE TABLE IF NOT EXISTS invalidation_audit (
                        id TEXT PRIMARY KEY,
                        setup_id TEXT NOT NULL,
                        instrument TEXT,
                        setup_market TEXT NOT NULL,
                        run_id TEXT,
                        timestamp TEXT NOT NULL,
                        reason_code TEXT NOT NULL,
                        detail TEXT,
                        previous_state TEXT,
                        new_state TEXT,
                        created_by TEXT
                    );

                    CREATE TABLE IF NOT EXISTS publish_runs (
                        id TEXT PRIMARY KEY,
                        run_timestamp TEXT NOT NULL,
                        killzone TEXT NOT NULL,
                        market TEXT,
                        run_mode TEXT NOT NULL,
                        run_state TEXT NOT NULL,
                        setups_created INTEGER DEFAULT 0,
                        setups_invalidated INTEGER DEFAULT 0,
                        setups_preserved INTEGER DEFAULT 0,
                        summary_json TEXT,
                        error_detail TEXT,
                        trigger_type TEXT DEFAULT 'scheduled',
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS outcomes (
                        id TEXT PRIMARY KEY,
                        setup_id TEXT NOT NULL,
                        setup_market TEXT NOT NULL,
                        run_id TEXT,
                        outcome_type TEXT NOT NULL,
                        execution_price DOUBLE PRECISION,
                        execution_time TEXT,
                        realized_pl DOUBLE PRECISION,
                        mae DOUBLE PRECISION,
                        mfe DOUBLE PRECISION,
                        highest_price DOUBLE PRECISION,
                        lowest_price DOUBLE PRECISION,
                        bars_held INTEGER,
                        duration_min DOUBLE PRECISION,
                        exit_reason TEXT,
                        strategy_id TEXT DEFAULT 'manna_basic',
                        was_runner INTEGER DEFAULT 0,
                        runner_realized_r DOUBLE PRECISION DEFAULT 0.0,
                        is_breakeven INTEGER DEFAULT 0,
                        notes TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS analytics_archives (
                        id TEXT PRIMARY KEY,
                        archive_name TEXT NOT NULL,
                        captured_from TEXT NOT NULL,
                        captured_until TEXT NOT NULL,
                        total_setups INTEGER NOT NULL,
                        total_resolved INTEGER NOT NULL,
                        win_rate DOUBLE PRECISION NOT NULL,
                        total_realized_r DOUBLE PRECISION NOT NULL,
                        avg_fill_time_min DOUBLE PRECISION NOT NULL,
                        avg_hold_duration_min DOUBLE PRECISION NOT NULL,
                        csv_content TEXT NOT NULL,
                        summary_json TEXT NOT NULL,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS performance_reports (
                        id TEXT PRIMARY KEY,
                        period_type TEXT NOT NULL,
                        period_start TEXT NOT NULL,
                        period_end TEXT NOT NULL,
                        summary_json TEXT NOT NULL,
                        admin_notes TEXT,
                        status TEXT NOT NULL DEFAULT 'draft_pending_approval',
                        created_at TEXT NOT NULL,
                        published_at TEXT,
                        published_by TEXT
                    );

                    CREATE TABLE IF NOT EXISTS strategy_settings (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        enabled INTEGER DEFAULT 1,
                        visible_to_admins INTEGER DEFAULT 1,
                        visible_to_traders INTEGER DEFAULT 1,
                        super_admin_max_signals INTEGER DEFAULT 6,
                        super_admin_min_conviction DOUBLE PRECISION DEFAULT 70.0,
                        public_max_signals INTEGER DEFAULT 6,
                        public_min_conviction DOUBLE PRECISION DEFAULT 70.0,
                        updated_at TEXT NOT NULL
                    );

                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS visible_to_admins INTEGER DEFAULT 1;
                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS visible_to_traders INTEGER DEFAULT 1;
                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS super_admin_max_signals INTEGER DEFAULT 6;
                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS super_admin_min_conviction DOUBLE PRECISION DEFAULT 70.0;
                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS public_max_signals INTEGER DEFAULT 6;
                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS public_min_conviction DOUBLE PRECISION DEFAULT 70.0;
                    ALTER TABLE strategy_settings ADD COLUMN IF NOT EXISTS halved_floor_tp1_be INTEGER DEFAULT 0;

                    CREATE TABLE IF NOT EXISTS admin_strategy_access (
                        user_email TEXT NOT NULL,
                        strategy_id TEXT NOT NULL,
                        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                        PRIMARY KEY (user_email, strategy_id)
                    );

                    CREATE TABLE IF NOT EXISTS system_maintenance (
                        id TEXT PRIMARY KEY DEFAULT 'current',
                        enabled INTEGER DEFAULT 0,
                        message TEXT DEFAULT 'Manna is currently undergoing scheduled system maintenance.',
                        estimated_return_time TEXT DEFAULT 'Asia Session Today',
                        updated_at TEXT,
                        updated_by TEXT
                    );
                    INSERT INTO system_maintenance (id, enabled, message, estimated_return_time, updated_at)
                    VALUES ('current', 0, 'Manna is currently undergoing scheduled system maintenance.', 'Asia Session Today', CURRENT_TIMESTAMP)
                    ON CONFLICT (id) DO NOTHING;

                    CREATE TABLE IF NOT EXISTS system_signal_snapshots (
                        id TEXT PRIMARY KEY DEFAULT 'current',
                        snapshot_json TEXT NOT NULL,
                        count INTEGER DEFAULT 0,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS instrument_prices (
                        instrument TEXT PRIMARY KEY,
                        price DOUBLE PRECISION NOT NULL,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_profiles (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        email TEXT NOT NULL UNIQUE,
                        password TEXT,
                        must_change_password INTEGER DEFAULT 0,
                        role TEXT DEFAULT 'trader',
                        tier TEXT DEFAULT 'free',
                        market_access TEXT,
                        status TEXT DEFAULT 'active',
                        subscription_status TEXT DEFAULT 'active',
                        subscription_start TEXT,
                        subscription_end TEXT,
                        billing_cycle TEXT,
                        auto_renew INTEGER DEFAULT 0,
                        pause_start_date TEXT,
                        pause_resume_date TEXT,
                        paused_remaining_days INTEGER,
                        created_at TEXT NOT NULL,
                        last_active TEXT,
                        preferred_market TEXT,
                        risk_limit TEXT,
                        signals_viewed INTEGER DEFAULT 0,
                        watchlist_count INTEGER DEFAULT 0,
                        deleted_at TEXT,
                        purge_at TEXT,
                        days_remaining INTEGER,
                        is_trial INTEGER DEFAULT 0,
                        trial_started_at TEXT,
                        trial_expires_at TEXT,
                        trial_days_remaining INTEGER,
                        trial_expired INTEGER DEFAULT 0,
                        trial_extended_count INTEGER DEFAULT 0,
                        custom_features TEXT,
                        membership_tier TEXT,
                        access_expires_at TEXT,
                        membership_source TEXT,
                        billing_renewal_at TEXT,
                        grace_expires_at TEXT,
                        revoked_reason TEXT,
                        session_version INTEGER DEFAULT 1
                    );

                    CREATE TABLE IF NOT EXISTS custom_trial_templates (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        days INTEGER,
                        expiry_date TEXT,
                        tier TEXT,
                        strategy_access TEXT,
                        max_signals INTEGER,
                        allow_calculators INTEGER DEFAULT 1,
                        created_at TEXT NOT NULL,
                        created_by TEXT
                    );

                    CREATE TABLE IF NOT EXISTS coupons (
                        id TEXT PRIMARY KEY,
                        code TEXT NOT NULL UNIQUE,
                        discount_type TEXT NOT NULL,
                        discount_value DOUBLE PRECISION NOT NULL,
                        valid_from TEXT NOT NULL,
                        valid_until TEXT,
                        max_redemptions INTEGER NOT NULL,
                        current_redemptions INTEGER DEFAULT 0,
                        per_user_limit INTEGER DEFAULT 1,
                        applicable_tiers TEXT,
                        status TEXT DEFAULT 'active',
                        created_by TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS coupon_redemptions (
                        id TEXT PRIMARY KEY,
                        coupon_id TEXT NOT NULL,
                        coupon_code TEXT NOT NULL,
                        user_id TEXT NOT NULL,
                        user_email TEXT NOT NULL,
                        discount_applied TEXT NOT NULL,
                        redeemed_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_tags (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        color TEXT NOT NULL,
                        description TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_tag_mappings (
                        user_id TEXT NOT NULL,
                        tag_id TEXT NOT NULL,
                        PRIMARY KEY (user_id, tag_id)
                    );

                    CREATE TABLE IF NOT EXISTS user_groups (
                        id TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        description TEXT,
                        tier_assignment TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS user_group_mappings (
                        user_id TEXT NOT NULL,
                        group_id TEXT NOT NULL,
                        PRIMARY KEY (user_id, group_id)
                    );

                    CREATE TABLE IF NOT EXISTS notifications (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL,
                        type TEXT NOT NULL,
                        title TEXT NOT NULL,
                        message TEXT NOT NULL,
                        is_read INTEGER DEFAULT 0,
                        created_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS notification_triggers (
                        id TEXT PRIMARY KEY,
                        event_type TEXT NOT NULL,
                        threshold_days INTEGER NOT NULL,
                        template_title TEXT NOT NULL,
                        template_body TEXT NOT NULL,
                        enabled INTEGER DEFAULT 1,
                        updated_at TEXT NOT NULL
                    );

                    CREATE TABLE IF NOT EXISTS admin_audit_logs (
                        id TEXT PRIMARY KEY,
                        admin_email TEXT NOT NULL,
                        admin_role TEXT NOT NULL,
                        action TEXT NOT NULL,
                        target_user_id TEXT,
                        details_json TEXT,
                        created_at TEXT NOT NULL
                    );

                    CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_desc ON admin_audit_logs(created_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_notifications_created_desc ON notifications(created_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_user_group_mappings_group_id ON user_group_mappings(group_id);
                    CREATE INDEX IF NOT EXISTS idx_user_tag_mappings_tag_id ON user_tag_mappings(tag_id);
                    CREATE INDEX IF NOT EXISTS idx_user_profiles_status ON user_profiles(status);
                    CREATE INDEX IF NOT EXISTS idx_coupons_created_desc ON coupons(created_at DESC);

                    CREATE TABLE IF NOT EXISTS password_reset_tokens (
                        id TEXT PRIMARY KEY,
                        user_id TEXT NOT NULL,
                        email TEXT NOT NULL,
                        token_hash TEXT NOT NULL UNIQUE,
                        expires_at TEXT NOT NULL,
                        used_at TEXT,
                        requested_ip TEXT,
                        created_at TEXT NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_created ON password_reset_tokens(user_id, created_at DESC);
                    CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_email ON password_reset_tokens(email);

                    CREATE TABLE IF NOT EXISTS system_uptime_daily (
                        day_utc TEXT PRIMARY KEY,
                        scheduled_runs INTEGER DEFAULT 0,
                        manual_runs INTEGER DEFAULT 0,
                        committed_runs INTEGER DEFAULT 0,
                        failed_runs INTEGER DEFAULT 0,
                        dry_run_runs INTEGER DEFAULT 0,
                        setups_created INTEGER DEFAULT 0,
                        setups_invalidated INTEGER DEFAULT 0,
                        setups_preserved INTEGER DEFAULT 0,
                        health_checks_total INTEGER DEFAULT 0,
                        health_checks_healthy INTEGER DEFAULT 0,
                        health_checks_warning INTEGER DEFAULT 0,
                        health_checks_critical INTEGER DEFAULT 0,
                        cb_trips INTEGER DEFAULT 0,
                        avg_db_latency_ms REAL DEFAULT 0,
                        avg_feed_latency_ms REAL DEFAULT 0,
                        last_error_detail TEXT,
                        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS support_tickets (
                        id TEXT PRIMARY KEY,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL,
                        user_id TEXT NOT NULL,
                        user_name TEXT NOT NULL,
                        user_email TEXT NOT NULL,
                        requested_tier TEXT,
                        current_tier TEXT,
                        type TEXT NOT NULL,
                        subject TEXT NOT NULL,
                        priority TEXT NOT NULL,
                        status TEXT NOT NULL,
                        claimed_by TEXT,
                        claimed_by_name TEXT,
                        claimed_at TEXT,
                        transfer_to_email TEXT,
                        transfer_to_name TEXT,
                        transfer_requested_at TEXT,
                        transfer_note TEXT,
                        invoice_sent INTEGER DEFAULT 0,
                        invoice_sent_at TEXT,
                        invoice_details TEXT,
                        resolved_by TEXT,
                        resolved_by_name TEXT,
                        resolved_at TEXT,
                        resolution_note TEXT
                    );

                    CREATE TABLE IF NOT EXISTS ticket_messages (
                        id TEXT PRIMARY KEY,
                        ticket_id TEXT NOT NULL,
                        at TEXT NOT NULL,
                        from_email TEXT NOT NULL,
                        from_name TEXT NOT NULL,
                        from_role TEXT NOT NULL,
                        body TEXT NOT NULL,
                        type TEXT NOT NULL,
                        invoice_details TEXT,
                        read_by_user INTEGER DEFAULT 0,
                        read_by_admin INTEGER DEFAULT 0
                    );

                    CREATE TABLE IF NOT EXISTS ticket_timeline (
                        ticket_id TEXT NOT NULL,
                        at TEXT NOT NULL,
                        actor TEXT NOT NULL,
                        actor_name TEXT NOT NULL,
                        event TEXT NOT NULL,
                        note TEXT
                    );

                    CREATE TABLE IF NOT EXISTS registered_markets (
                        market TEXT PRIMARY KEY,
                        label TEXT NOT NULL,
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );

                    CREATE TABLE IF NOT EXISTS notification_settings (
                        key TEXT PRIMARY KEY,
                        label TEXT NOT NULL,
                        description TEXT NOT NULL,
                        category TEXT DEFAULT 'action',
                        market TEXT DEFAULT 'all',
                        enabled INTEGER NOT NULL DEFAULT 1,
                        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );

                    ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS category TEXT DEFAULT 'action';
                    ALTER TABLE notification_settings ADD COLUMN IF NOT EXISTS market TEXT DEFAULT 'all';

                    CREATE TABLE IF NOT EXISTS asset_settings (
                        symbol TEXT PRIMARY KEY,
                        market TEXT NOT NULL,
                        name TEXT NOT NULL,
                        display_enabled INTEGER NOT NULL DEFAULT 1,
                        allowed_sessions TEXT DEFAULT '["all"]',
                        tracking_enabled INTEGER NOT NULL DEFAULT 1,
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );
                    ALTER TABLE asset_settings ADD COLUMN IF NOT EXISTS allowed_sessions TEXT DEFAULT '["all"]';

                    CREATE TABLE IF NOT EXISTS signal_audit_reports (
                        id TEXT PRIMARY KEY,
                        report_number INTEGER NOT NULL,
                        title TEXT NOT NULL,
                        session_name TEXT,
                        period_start TEXT NOT NULL,
                        period_end TEXT NOT NULL,
                        signals_count INTEGER DEFAULT 0,
                        active_count INTEGER DEFAULT 0,
                        closed_count INTEGER DEFAULT 0,
                        pdf_path TEXT,
                        summary_json TEXT,
                        telegram_sent INTEGER DEFAULT 0,
                        created_at TEXT NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_signal_audit_reports_num ON signal_audit_reports(report_number);
                    CREATE INDEX IF NOT EXISTS idx_signal_audit_reports_created ON signal_audit_reports(created_at);

                    CREATE TABLE IF NOT EXISTS vps_trade_sync (
                        id TEXT PRIMARY KEY,
                        setup_id TEXT NOT NULL,
                        ticket_number TEXT,
                        lots DOUBLE PRECISION,
                        executed_action TEXT,
                        outcome_status TEXT,
                        root_cause_notes TEXT,
                        vps_timestamp TEXT,
                        created_at TEXT NOT NULL
                    );
                    CREATE INDEX IF NOT EXISTS idx_vps_trade_sync_setup ON vps_trade_sync(setup_id);

                    CREATE TABLE IF NOT EXISTS coach_picks (
                        id TEXT PRIMARY KEY,
                        setup_id TEXT NOT NULL,
                        setup_market TEXT NOT NULL DEFAULT 'futures',
                        instrument TEXT NOT NULL,
                        bias TEXT NOT NULL,
                        source TEXT NOT NULL DEFAULT 'selected_card',
                        coach_note TEXT,
                        picked_by_email TEXT NOT NULL,
                        picked_by_name TEXT,
                        pick_day TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        UNIQUE(setup_id, pick_day)
                    );
                    CREATE INDEX IF NOT EXISTS idx_coach_picks_day ON coach_picks(pick_day, created_at DESC);

                    INSERT INTO strategy_settings (id, name, enabled, updated_at) VALUES
                    ('manna_snd', 'Manna SnD', 1, CURRENT_TIMESTAMP)
                    ON CONFLICT (id) DO UPDATE SET name = 'Manna SnD';

                    INSERT INTO strategy_settings (id, name, enabled, updated_at) VALUES
                    ('sentinel_v2', 'Manna Elite v1.2', 1, CURRENT_TIMESTAMP)
                    ON CONFLICT (id) DO UPDATE SET name = 'Manna Elite v1.2';

                    UPDATE outcomes SET strategy_id = 'sentinel_v2' WHERE strategy_id = 'manna_basic' OR strategy_id IS NULL;

                    -- Restore sentinel_v2 strategy_id for Sentinel V2 setups based on metadata signature
                    UPDATE edge_setups SET strategy_id = 'sentinel_v2' WHERE metadata LIKE '%sentinel%' OR metadata LIKE '%context_tf%' OR metadata LIKE '%poi_type%';
                    UPDATE forex_edge_setups SET strategy_id = 'sentinel_v2' WHERE metadata LIKE '%sentinel%' OR metadata LIKE '%context_tf%' OR metadata LIKE '%poi_type%';
                    UPDATE outcomes SET strategy_id = 'sentinel_v2' WHERE setup_id IN (
                        SELECT id FROM edge_setups WHERE strategy_id = 'sentinel_v2' 
                        UNION 
                        SELECT id FROM forex_edge_setups WHERE strategy_id = 'sentinel_v2'
                    );
                `);
                isPgAvailable = true;
                console.log('PostgreSQL (Supabase) tables initialized successfully.');
                await ensureActiveSignalsRestored();
                if (process.env.NODE_ENV !== 'test') {
                    await purgeWeekendTradesFromDb();
                    await purgePreCutoffMtfTradesFromDb();
                    await purgeTwelveDataFallbackForexLossesFromDb();
                }
                return;
            } finally {
                client.release();
            }
        } catch (pgError: any) {
            console.error('⚠️ PostgreSQL connection failed:', pgError.message);
            console.error('💡 Tip: On Render, use Supabase Pooler URI on port 6543 (IPv4) instead of direct connection on port 5432 (IPv6). Falling back to local SQLite...');
            isPgAvailable = false;
        }
    }

    // SQLite setup (Fallback)
    const db = getSqliteDb();
    let schemaPath = path.join(__dirname, 'schema.sql');
    if (!fs.existsSync(schemaPath)) {
        schemaPath = path.join(__dirname, '../../src/db/schema.sql');
    }
    const schema = fs.readFileSync(schemaPath, 'utf8');
    const statements = schema.split(';').map(s => s.trim()).filter(Boolean);

    for (const stmt of statements) {
        try { db.exec(stmt + ';'); } catch (e) {}
    }

    try { db.exec(`ALTER TABLE publish_runs ADD COLUMN trigger_type TEXT DEFAULT 'scheduled'`); } catch {}
    try { db.exec(`ALTER TABLE edge_setups ADD COLUMN resolved_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE forex_edge_setups ADD COLUMN resolved_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE edge_setups ADD COLUMN is_breakeven INTEGER DEFAULT 0`); } catch {}
    try { db.exec(`ALTER TABLE forex_edge_setups ADD COLUMN is_breakeven INTEGER DEFAULT 0`); } catch {}
    try { db.exec(`ALTER TABLE edge_setups ADD COLUMN initial_stop REAL`); } catch {}
    try { db.exec(`ALTER TABLE forex_edge_setups ADD COLUMN initial_stop REAL`); } catch {}
    try { db.exec(`ALTER TABLE edge_setups ADD COLUMN entry_triggered_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE forex_edge_setups ADD COLUMN entry_triggered_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE invalidation_audit ADD COLUMN instrument TEXT`); } catch {}
    try { db.exec(`ALTER TABLE performance_reports ADD COLUMN published_by_email TEXT`); } catch {}
    try { db.exec(`ALTER TABLE edge_setups ADD COLUMN strategy_id TEXT DEFAULT 'sentinel_v2'`); } catch {}
    try { db.exec(`ALTER TABLE edge_setups ADD COLUMN strategy_tier TEXT DEFAULT 'basic'`); } catch {}
    try { db.exec(`ALTER TABLE forex_edge_setups ADD COLUMN strategy_id TEXT DEFAULT 'sentinel_v2'`); } catch {}
    try { db.exec(`ALTER TABLE forex_edge_setups ADD COLUMN strategy_tier TEXT DEFAULT 'basic'`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN strategy_id TEXT DEFAULT 'sentinel_v2'`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN was_runner INTEGER DEFAULT 0`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN runner_realized_r REAL DEFAULT 0.0`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN is_breakeven INTEGER DEFAULT 0`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN mfe REAL`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN highest_price REAL`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN lowest_price REAL`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN bars_held INTEGER`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN duration_min REAL`); } catch {}
    try { db.exec(`ALTER TABLE outcomes ADD COLUMN exit_reason TEXT`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN visible_to_admins INTEGER DEFAULT 1`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN visible_to_traders INTEGER DEFAULT 1`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN super_admin_max_signals INTEGER DEFAULT 6`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN super_admin_min_conviction REAL DEFAULT 70.0`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN public_max_signals INTEGER DEFAULT 6`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN public_min_conviction REAL DEFAULT 70.0`); } catch {}
    try { db.exec(`ALTER TABLE strategy_settings ADD COLUMN halved_floor_tp1_be INTEGER DEFAULT 0`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN membership_tier TEXT`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN access_expires_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN membership_source TEXT`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN billing_renewal_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN grace_expires_at TEXT`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN revoked_reason TEXT`); } catch {}
    try { db.exec(`ALTER TABLE user_profiles ADD COLUMN session_version INTEGER DEFAULT 1`); } catch {}
    try { db.exec(`UPDATE strategy_settings SET halved_floor_tp1_be = 1 WHERE id = 'manna_snd' AND (halved_floor_tp1_be IS NULL OR halved_floor_tp1_be = 0)`); } catch {}
    try { db.exec(`CREATE TABLE IF NOT EXISTS admin_strategy_access (user_email TEXT NOT NULL, strategy_id TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (user_email, strategy_id))`); } catch {}
    try { db.exec(`CREATE TABLE IF NOT EXISTS system_maintenance (id TEXT PRIMARY KEY DEFAULT 'current', enabled INTEGER DEFAULT 0, message TEXT DEFAULT 'Manna is currently undergoing scheduled system maintenance.', estimated_return_time TEXT DEFAULT 'Asia Session Today', updated_at TEXT, updated_by TEXT)`); } catch {}
    try { db.exec(`INSERT OR IGNORE INTO system_maintenance (id, enabled, message, estimated_return_time, updated_at) VALUES ('current', 0, 'Manna is currently undergoing scheduled system maintenance.', 'Asia Session Today', CURRENT_TIMESTAMP)`); } catch {}
    try { db.exec(`CREATE TABLE IF NOT EXISTS system_signal_snapshots (id TEXT PRIMARY KEY DEFAULT 'current', snapshot_json TEXT NOT NULL, count INTEGER DEFAULT 0, updated_at TEXT NOT NULL)`); } catch {}
    try { db.exec(`CREATE TABLE IF NOT EXISTS instrument_prices (instrument TEXT PRIMARY KEY, price REAL NOT NULL, updated_at TEXT NOT NULL)`); } catch {}
    try { db.exec(`UPDATE outcomes SET strategy_id = 'sentinel_v2' WHERE strategy_id = 'manna_basic' OR strategy_id IS NULL`); } catch {}
    try { db.exec(`UPDATE edge_setups SET strategy_id = 'manna_snd', strategy_tier = 'pro' WHERE (strategy_id IS NULL OR strategy_id = 'manna_basic') AND metadata LIKE '%MANNA SND%'`); } catch {}
    try { db.exec(`UPDATE forex_edge_setups SET strategy_id = 'manna_snd', strategy_tier = 'pro' WHERE (strategy_id IS NULL OR strategy_id = 'manna_basic') AND metadata LIKE '%MANNA SND%'`); } catch {}
    try { db.exec(`UPDATE edge_setups SET conviction_score = ROUND(83.0 + (COALESCE(r_multiple_1, 2.0) * 3.5), 1) WHERE conviction_score >= 90.5 AND conviction_score <= 91.5`); } catch {}
    try { db.exec(`DELETE FROM outcomes WHERE id NOT IN (SELECT MIN(id) FROM outcomes GROUP BY setup_id)`); } catch {}
    try { db.exec(`DELETE FROM outcomes WHERE setup_id IN (SELECT id FROM edge_setups WHERE entry_triggered_at IS NULL UNION SELECT id FROM forex_edge_setups WHERE entry_triggered_at IS NULL)`); } catch {}
    try { db.exec(`UPDATE edge_setups SET signal_state = 'awaiting_entry', tradable = 1, resolved_at = NULL, invalidation_reason = NULL, is_breakeven = 0, stop = COALESCE(initial_stop, stop) WHERE entry_triggered_at IS NULL AND superseded = 0 AND signal_state IN ('resolved', 'runner')`); } catch {}
    try { db.exec(`UPDATE forex_edge_setups SET signal_state = 'awaiting_entry', tradable = 1, resolved_at = NULL, invalidation_reason = NULL, is_breakeven = 0, stop = COALESCE(initial_stop, stop) WHERE entry_triggered_at IS NULL AND superseded = 0 AND signal_state IN ('resolved', 'runner')`); } catch {}
    try { db.exec(`INSERT OR IGNORE INTO strategy_settings (id, name, enabled, visible_to_admins, visible_to_traders, updated_at) VALUES ('manna_snd', 'Manna SnD', 1, 1, 1, CURRENT_TIMESTAMP), ('sentinel_v2', 'Manna Elite v1.2', 1, 1, 1, CURRENT_TIMESTAMP)`); } catch {}
    try { db.exec(`UPDATE strategy_settings SET name = 'Manna Elite v1.2' WHERE id = 'sentinel_v2'`); } catch {}
    try { db.exec(`UPDATE edge_setups SET strategy_id = 'sentinel_v2' WHERE metadata LIKE '%sentinel%' OR metadata LIKE '%context_tf%' OR metadata LIKE '%poi_type%'`); } catch {}
    try { db.exec(`UPDATE forex_edge_setups SET strategy_id = 'sentinel_v2' WHERE metadata LIKE '%sentinel%' OR metadata LIKE '%context_tf%' OR metadata LIKE '%poi_type%'`); } catch {}
    try {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_outcomes_setup_id ON outcomes(setup_id);
        CREATE INDEX IF NOT EXISTS idx_invalidation_audit_timestamp_desc ON invalidation_audit(timestamp DESC);
        CREATE INDEX IF NOT EXISTS idx_invalidation_audit_setup_id ON invalidation_audit(setup_id);
        CREATE INDEX IF NOT EXISTS idx_publish_runs_created_at_desc ON publish_runs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_edge_setups_state_created_desc ON edge_setups(signal_state, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_edge_setups_superseded_state ON edge_setups(superseded, signal_state);
        CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_state_created_desc ON forex_edge_setups(signal_state, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_forex_edge_setups_superseded_state ON forex_edge_setups(superseded, signal_state);
        CREATE INDEX IF NOT EXISTS idx_admin_audit_logs_created_desc ON admin_audit_logs(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_notifications_created_desc ON notifications(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_user_group_mappings_group_id ON user_group_mappings(group_id);
        CREATE INDEX IF NOT EXISTS idx_user_tag_mappings_tag_id ON user_tag_mappings(tag_id);
        CREATE INDEX IF NOT EXISTS idx_user_profiles_status ON user_profiles(status);
        CREATE INDEX IF NOT EXISTS idx_coupons_created_desc ON coupons(created_at DESC);
        CREATE TABLE IF NOT EXISTS password_reset_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          email TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          used_at TEXT,
          requested_ip TEXT,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_created ON password_reset_tokens(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_email ON password_reset_tokens(email);
      `);
    } catch {}

    try {
      db.exec(`
        CREATE TABLE IF NOT EXISTS system_uptime_daily (
          day_utc TEXT PRIMARY KEY,
          scheduled_runs INTEGER DEFAULT 0,
          manual_runs INTEGER DEFAULT 0,
          committed_runs INTEGER DEFAULT 0,
          failed_runs INTEGER DEFAULT 0,
          dry_run_runs INTEGER DEFAULT 0,
          setups_created INTEGER DEFAULT 0,
          setups_invalidated INTEGER DEFAULT 0,
          setups_preserved INTEGER DEFAULT 0,
          health_checks_total INTEGER DEFAULT 0,
          health_checks_healthy INTEGER DEFAULT 0,
          health_checks_warning INTEGER DEFAULT 0,
          health_checks_critical INTEGER DEFAULT 0,
          cb_trips INTEGER DEFAULT 0,
          avg_db_latency_ms REAL DEFAULT 0,
          avg_feed_latency_ms REAL DEFAULT 0,
          last_error_detail TEXT,
          updated_at TEXT DEFAULT CURRENT_TIMESTAMP
        )
      `);
    } catch {}

    // ── Client Signal Tagging ─────────────────────────────────────────────────
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS client_signal_tags (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        user_email TEXT NOT NULL,
        setup_id TEXT NOT NULL,
        setup_market TEXT NOT NULL DEFAULT 'futures',
        instrument TEXT NOT NULL,
        strategy_id TEXT,
        bias TEXT,
        conviction_score REAL,
        tagged_at TEXT NOT NULL,
        outcome_type TEXT,
        outcome_r REAL,
        outcome_resolved_at TEXT,
        was_correct INTEGER DEFAULT 0
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_client_signal_tags_user ON client_signal_tags(user_id)`);
      db.exec(`CREATE TABLE IF NOT EXISTS signal_audit_reports (
        id TEXT PRIMARY KEY,
        report_number INTEGER NOT NULL,
        title TEXT NOT NULL,
        session_name TEXT,
        period_start TEXT NOT NULL,
        period_end TEXT NOT NULL,
        signals_count INTEGER DEFAULT 0,
        active_count INTEGER DEFAULT 0,
        closed_count INTEGER DEFAULT 0,
        pdf_path TEXT,
        summary_json TEXT,
        telegram_sent INTEGER DEFAULT 0,
        created_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_signal_audit_reports_num ON signal_audit_reports(report_number)`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_signal_audit_reports_created ON signal_audit_reports(created_at)`);

      db.exec(`CREATE TABLE IF NOT EXISTS vps_trade_sync (
        id TEXT PRIMARY KEY,
        setup_id TEXT NOT NULL,
        ticket_number TEXT,
        lots REAL,
        executed_action TEXT,
        outcome_status TEXT,
        root_cause_notes TEXT,
        vps_timestamp TEXT,
        created_at TEXT NOT NULL
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_vps_trade_sync_setup ON vps_trade_sync(setup_id)`);

      db.exec(`CREATE TABLE IF NOT EXISTS coach_picks (
        id TEXT PRIMARY KEY,
        setup_id TEXT NOT NULL,
        setup_market TEXT NOT NULL DEFAULT 'futures',
        instrument TEXT NOT NULL,
        bias TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'selected_card',
        coach_note TEXT,
        picked_by_email TEXT NOT NULL,
        picked_by_name TEXT,
        pick_day TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(setup_id, pick_day)
      )`);
      db.exec(`CREATE INDEX IF NOT EXISTS idx_coach_picks_day ON coach_picks(pick_day, created_at DESC)`);
    } catch {}

    try {
      db.exec(`CREATE TABLE IF NOT EXISTS superadmin_edge_setups (
        id TEXT PRIMARY KEY,
        instrument TEXT NOT NULL,
        market TEXT DEFAULT 'forex',
        created_at TEXT NOT NULL,
        created_by_run TEXT,
        killzone_origin TEXT NOT NULL,
        killzone_origin_at TEXT,
        bias TEXT NOT NULL,
        entry_zone_low REAL NOT NULL,
        entry_zone_high REAL NOT NULL,
        entry_zone_mid REAL NOT NULL,
        stop REAL NOT NULL,
        tp1 REAL NOT NULL,
        tp2 REAL,
        r_multiple_1 REAL,
        r_multiple_2 REAL,
        signal_state TEXT NOT NULL DEFAULT 'awaiting_entry',
        superseded INTEGER DEFAULT 0,
        invalidation_reason TEXT,
        invalidation_detail TEXT,
        entry_triggered_at TEXT,
        tradable INTEGER DEFAULT 1,
        conviction_score REAL,
        liquidity_score REAL,
        strategy_id TEXT DEFAULT 'elite_fractal',
        strategy_tier TEXT DEFAULT 'elite',
        metadata TEXT,
        resolved_at TEXT,
        state_machine_state TEXT DEFAULT 'IDLE',
        state_machine_phase TEXT DEFAULT 'SCANNING',
        state_changed_at TEXT
      )`);
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN entry_price_recorded REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN is_breakeven INTEGER DEFAULT 0`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN initial_stop REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN mae REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN mfe REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN duration_min REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN exit_price REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN realized_r REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN exit_reason TEXT`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN spread_at_entry REAL`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN is_news_window INTEGER DEFAULT 0`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN news_event_name TEXT`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN audit_status TEXT`); } catch {}
      try { db.exec(`ALTER TABLE superadmin_edge_setups ADD COLUMN audit_verified_at TEXT`); } catch {}
      try { db.exec(`CREATE INDEX IF NOT EXISTS idx_superadmin_edge_setups_state_created_desc ON superadmin_edge_setups(signal_state, created_at DESC)`); } catch {}
      try { db.exec(`CREATE TABLE IF NOT EXISTS superadmin_strategy_settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)`); } catch {}
      try { db.exec(`UPDATE superadmin_edge_setups SET signal_state = 'active', entry_triggered_at = COALESCE(entry_triggered_at, created_at), entry_price_recorded = COALESCE(entry_price_recorded, entry_zone_mid), initial_stop = COALESCE(initial_stop, stop) WHERE signal_state = 'awaiting_entry'`); } catch {}
      try { db.exec(`CREATE TABLE IF NOT EXISTS signal_center_config (id TEXT PRIMARY KEY DEFAULT 'current', config_json TEXT NOT NULL, updated_at TEXT NOT NULL)`); } catch {}
      try { db.exec(`CREATE TABLE IF NOT EXISTS telegram_dispatched_signals (setup_id TEXT PRIMARY KEY, source TEXT NOT NULL, brand_prefix TEXT NOT NULL, trade_id TEXT NOT NULL, instrument TEXT NOT NULL, market TEXT NOT NULL, bias TEXT NOT NULL, order_type TEXT NOT NULL, tp_mode TEXT NOT NULL, dispatched_at TEXT NOT NULL, be_sent INTEGER DEFAULT 0, tp1_sent INTEGER DEFAULT 0, tp2_sent INTEGER DEFAULT 0, closed_at TEXT, close_reason TEXT)`); } catch {}
      try { db.exec(`CREATE INDEX IF NOT EXISTS idx_tg_dispatched_source_open ON telegram_dispatched_signals(source, closed_at)`); } catch {}
      try { db.exec(`CREATE INDEX IF NOT EXISTS idx_tg_dispatched_instrument ON telegram_dispatched_signals(instrument, dispatched_at)`); } catch {}
      try { db.exec(`CREATE TABLE IF NOT EXISTS telegram_dispatch_audit (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, setup_id TEXT, trade_id TEXT, source TEXT NOT NULL, event_type TEXT NOT NULL, event_key TEXT NOT NULL, instrument TEXT, market TEXT, bias TEXT, decision TEXT NOT NULL, reason TEXT NOT NULL, message_preview TEXT)`); } catch {}
      try { db.exec(`CREATE INDEX IF NOT EXISTS idx_tg_audit_created ON telegram_dispatch_audit(created_at)`); } catch {}
    } catch {}

    // ── Notification Feature Toggles ─────────────────────────────────────────
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS registered_markets (
        market TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);

      db.exec(`CREATE TABLE IF NOT EXISTS notification_settings (
        key TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT DEFAULT 'action',
        market TEXT DEFAULT 'all',
        enabled INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);

      try { db.exec(`ALTER TABLE notification_settings ADD COLUMN category TEXT DEFAULT 'action'`); } catch {}
      try { db.exec(`ALTER TABLE notification_settings ADD COLUMN market TEXT DEFAULT 'all'`); } catch {}

      // Seed defaults — INSERT OR IGNORE so existing user overrides are preserved
      const defaults: Array<{ key: string; label: string; description: string; category: string; market: string }> = [
        { key: 'notify_all_signal',         label: 'All Signals (Global Master)',          description: 'Master switch to toggle ON/OFF all SIGNAL notifications across all markets', category: 'master', market: 'all' },
        { key: 'notify_all_manage',         label: 'All Trade Management (Global Master)',  description: 'Master switch to toggle ON/OFF all MANAGE instructions (Invalidations, BE, TP1, TP2, Cancels)', category: 'master', market: 'all' },
        { key: 'notify_all_status',         label: 'All Status Updates (Global Master)',    description: 'Master switch to toggle ON/OFF all STATUS updates (Order Filled, SL Hit, BE Exit)', category: 'master', market: 'all' },
        { key: 'market_futures_all',        label: 'Futures Alerts Master',                 description: 'Master switch to toggle ON/OFF all notifications for Futures trades', category: 'master', market: 'futures' },
        { key: 'futures_signals',           label: 'Futures Signals (SIGNAL)',              description: 'Send SIGNAL alerts for new Futures setups (NQ, ES, YM, GC, CL)', category: 'signal', market: 'futures' },
        { key: 'futures_manage',            label: 'Futures Management (MANAGE)',           description: 'Send all MANAGE updates for Futures trades (Invalidations, BE, TP1, TP2, Superseded)', category: 'manage', market: 'futures' },
        { key: 'futures_status',            label: 'Futures Status Updates (STATUS)',       description: 'Send STATUS lifecycle updates for Futures trades (Entry Filled, Stop Loss, BE Exit)', category: 'status', market: 'futures' },
        { key: 'market_forex_all',          label: 'Forex Alerts Master',                   description: 'Master switch to toggle ON/OFF all notifications for Forex trades', category: 'master', market: 'forex' },
        { key: 'forex_signals',             label: 'Forex Signals (SIGNAL)',                description: 'Send SIGNAL alerts for new Forex setups (EURUSD, GBPUSD, USDJPY, AUDUSD)', category: 'signal', market: 'forex' },
        { key: 'forex_manage',              label: 'Forex Management (MANAGE)',             description: 'Send all MANAGE updates for Forex trades (Invalidations, BE, TP1, TP2, Superseded)', category: 'manage', market: 'forex' },
        { key: 'forex_status',              label: 'Forex Status Updates (STATUS)',         description: 'Send STATUS lifecycle updates for Forex trades (Entry Filled, Stop Loss, BE Exit)', category: 'status', market: 'forex' },
        { key: 'notify_new_signal',         label: 'New Signal Alert',                      description: 'Send SIGNAL alert when a new high-conviction setup is published', category: 'signal', market: 'all' },
        { key: 'notify_entry_triggered',    label: 'Entry Triggered (STATUS)',              description: 'Send STATUS when price enters zone and order is filled/live', category: 'status', market: 'all' },
        { key: 'notify_move_to_breakeven',  label: 'Move to Breakeven (MANAGE)',            description: 'Send MANAGE instruction when trade hits +1.0R to move SL to BE', category: 'manage', market: 'all' },
        { key: 'notify_tp1_hit',            label: 'TP1 Hit (MANAGE)',                      description: 'Send MANAGE when TP1 (+2.0R) is achieved — partial close instruction', category: 'manage', market: 'all' },
        { key: 'notify_tp2_hit',            label: 'TP2 Hit (MANAGE)',                      description: 'Send MANAGE when TP2 (+3.0R) runner is achieved — full close instruction', category: 'manage', market: 'all' },
        { key: 'notify_sl_hit',             label: 'Stop Loss Hit (STATUS)',                description: 'Send STATUS when Stop Loss (-1.0R) is triggered', category: 'status', market: 'all' },
        { key: 'notify_be_hit',             label: 'Breakeven Exit (STATUS)',               description: 'Send STATUS when trade exits at Breakeven (0.0R)', category: 'status', market: 'all' },
        { key: 'notify_superseded_cancel',  label: 'Signal Cancelled (MANAGE)',             description: 'Send MANAGE cancel instruction when a pending order is superseded by a fresher scan', category: 'manage', market: 'all' },
        { key: 'notify_invalidation',       label: 'Pre-Entry Invalidation (MANAGE)',       description: 'Send MANAGE instruction when zone is invalidated before order fill (price blows through)', category: 'manage', market: 'all' },
        { key: 'notify_performance_report', label: 'Performance Reports',                   description: 'Broadcast weekly/monthly performance recap summaries to Telegram', category: 'report', market: 'all' },
        { key: 'notify_signal_audit_report', label: 'Signal Audit Report (Pre-Scan PDF)',   description: 'Broadcast signal-by-signal audit report PDF & summary to Telegram 30 mins before every session scan', category: 'report', market: 'all' },
      ];

      for (const d of defaults) {
        db.exec(`INSERT INTO notification_settings (key, label, description, category, market, enabled, updated_at)
          VALUES ('${d.key}', '${d.label.replace(/'/g, "''")}', '${d.description.replace(/'/g, "''")}', '${d.category}', '${d.market}', 1, CURRENT_TIMESTAMP)
          ON CONFLICT (key) DO UPDATE SET label = '${d.label.replace(/'/g, "''")}', description = '${d.description.replace(/'/g, "''")}', category = '${d.category}', market = '${d.market}'`);
      }
    } catch {}

    // ── Asset Display & Tracking Settings ───────────────────────────────────────
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS asset_settings (
        symbol TEXT PRIMARY KEY,
        market TEXT NOT NULL,
        name TEXT NOT NULL,
        display_enabled INTEGER NOT NULL DEFAULT 1,
        allowed_sessions TEXT DEFAULT '["all"]',
        tracking_enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
      try { db.exec(`ALTER TABLE asset_settings ADD COLUMN allowed_sessions TEXT DEFAULT '["all"]'`); } catch {}

      const defaultAssets = [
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

      for (const a of defaultAssets) {
        db.exec(`INSERT INTO asset_settings (symbol, market, name, display_enabled, tracking_enabled, created_at, updated_at)
          VALUES ('${a.symbol}', '${a.market}', '${a.name.replace(/'/g, "''")}', 1, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
          ON CONFLICT (symbol) DO NOTHING`);
      }
    } catch {}

    // ── Individual Asset Signal Cap Overrides ──────────────────────────────────
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS asset_signal_cap_overrides (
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

    console.log('Database initialized successfully.');
    await ensureActiveSignalsRestored();
    if (process.env.NODE_ENV !== 'test') {
        await purgeWeekendTradesFromDb();
        await purgePreCutoffMtfTradesFromDb();
        await purgeTwelveDataFallbackForexLossesFromDb();
    }
}

