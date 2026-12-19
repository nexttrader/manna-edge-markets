import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE } from '../../config';
import { useAuth } from '../../context/AuthContext';
import { ConsoleIcon } from './ui/ConsoleIcons';
import type {
  DailyLedgerSummary,
  DailyLedgerTrade,
  RecordWallPublication,
} from '../../hooks/useRecordWall';
import './DailyTradeLedgerPanel.css';

interface DayIndexItem {
  tradingDay: string;
  totalPublished: number;
  resolvedTrades: number;
  wins: number;
  losses: number;
  breakevens: number;
  supersededCount: number;
  invalidatedCount: number;
  liveCount: number;
  pendingCount: number;
  winRate: number;
  totalRealizedR: number;
  publicationStatus: 'published' | 'unpublished' | 'not_published';
  publishedAt: string | null;
  title: string | null;
}

type SortColumn =
  | 'tradeId'
  | 'instrument'
  | 'bias'
  | 'entry'
  | 'statusCategory'
  | 'outcomeLabel'
  | 'realizedR'
  | 'convictionScore'
  | 'createdAt';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export const DailyTradeLedgerPanel: React.FC = () => {
  const { user } = useAuth();
  const adminEmail = user?.email || 'super_admin';

  const [days, setDays] = useState<DayIndexItem[]>([]);
  const [selectedDay, setSelectedDay] = useState<string>('');
  const [marketFilter, setMarketFilter] = useState<'all' | 'futures' | 'forex'>('all');
  const [styleFilter, setStyleFilter] = useState<'all' | 'intraday' | 'scalp' | 'swing'>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  const [summary, setSummary] = useState<DailyLedgerSummary | null>(null);
  const [trades, setTrades] = useState<DailyLedgerTrade[]>([]);
  const [publication, setPublication] = useState<RecordWallPublication | null>(null);
  const [wallEnabled, setWallEnabled] = useState<boolean>(true);

  const [publishTitle, setPublishTitle] = useState<string>('');
  const [publishNotes, setPublishNotes] = useState<string>('');

  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const [sortCol, setSortCol] = useState<SortColumn>('createdAt');
  const [sortDir, setSortDir] = useState<'ascending' | 'descending'>('descending');
  const [sortAnnouncement, setSortAnnouncement] = useState<string>('');

  const authHeaders = useMemo(
    () => ({
      'Content-Type': 'application/json',
      'x-user-role': 'super_admin',
      'x-user-email': adminEmail,
    }),
    [adminEmail]
  );

  const fetchDaysIndex = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/daily-ledger/days?limit=90&role=super_admin`, {
        headers: authHeaders,
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setDays(json.days || []);
        if (json.wallConfig) {
          setWallEnabled(Boolean(json.wallConfig.enabled));
        }
        if (!selectedDay && json.days?.length > 0) {
          setSelectedDay(json.days[0].tradingDay);
        }
      }
    } catch {
      // ignore transient error
    }
  }, [authHeaders, selectedDay]);

  const fetchDailyLedger = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (selectedDay) qs.set('day', selectedDay);
      if (marketFilter !== 'all') qs.set('market', marketFilter);
      if (styleFilter !== 'all') qs.set('style', styleFilter);
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (searchQuery.trim()) qs.set('search', searchQuery.trim());
      qs.set('role', 'super_admin');

      const res = await fetch(`${API_BASE}/api/super-admin/daily-ledger?${qs.toString()}`, {
        headers: authHeaders,
      });
      const json = await res.json();
      if (res.ok && json.success) {
        if (!selectedDay && json.tradingDay) {
          setSelectedDay(json.tradingDay);
        }
        setSummary(json.summary || null);
        setTrades(json.trades || []);
        setPublication(json.publication || null);
        if (json.wallConfig) {
          setWallEnabled(Boolean(json.wallConfig.enabled));
        }
        setPublishTitle(json.publication?.title || `Verified Daily Record — ${json.tradingDay}`);
        setPublishNotes(json.publication?.adminNotes || '');
      }
    } catch {
      // ignore transient error
    } finally {
      setLoading(false);
    }
  }, [authHeaders, selectedDay, marketFilter, styleFilter, statusFilter, searchQuery]);

  useEffect(() => {
    fetchDaysIndex();
  }, [fetchDaysIndex]);

  useEffect(() => {
    fetchDailyLedger();
  }, [fetchDailyLedger]);

  const handleSort = (col: SortColumn, label: string, isNumericOrDate: boolean = false) => {
    let nextDir: 'ascending' | 'descending' = 'ascending';
    if (sortCol === col) {
      nextDir = sortDir === 'ascending' ? 'descending' : 'ascending';
    } else {
      nextDir = isNumericOrDate ? 'descending' : 'ascending';
    }
    setSortCol(col);
    setSortDir(nextDir);
    setSortAnnouncement(`Sorted by ${label}, ${nextDir}`);
  };

  const sortedTrades = useMemo(() => {
    const dir = sortDir === 'ascending' ? 1 : -1;
    return [...trades].sort((a, b) => {
      switch (sortCol) {
        case 'tradeId':
          return collator.compare(a.tradeId, b.tradeId) * dir;
        case 'instrument':
          return collator.compare(`${a.instrument} ${a.tradingStyle}`, `${b.instrument} ${b.tradingStyle}`) * dir;
        case 'bias':
          return collator.compare(`${a.bias} ${a.zoneTimeframe || ''}`, `${b.bias} ${b.zoneTimeframe || ''}`) * dir;
        case 'entry':
          return ((a.entryZoneMid || 0) - (b.entryZoneMid || 0)) * dir;
        case 'statusCategory':
          return collator.compare(a.statusCategory, b.statusCategory) * dir;
        case 'outcomeLabel':
          return collator.compare(a.outcomeLabel, b.outcomeLabel) * dir;
        case 'realizedR': {
          const rA = a.realizedR ?? -999;
          const rB = b.realizedR ?? -999;
          return (rA - rB) * dir;
        }
        case 'convictionScore': {
          const cA = a.convictionScore ?? -1;
          const cB = b.convictionScore ?? -1;
          return (cA - cB) * dir;
        }
        case 'createdAt':
        default: {
          const tA = Date.parse(a.createdAt) || 0;
          const tB = Date.parse(b.createdAt) || 0;
          return (tA - tB) * dir;
        }
      }
    });
  }, [trades, sortCol, sortDir]);

  const handleToggleGlobalWall = async () => {
    setBusyAction('wall-toggle');
    setFeedbackMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/daily-ledger/wall-config`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ enabled: !wallEnabled }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to toggle Record Wall');
      }
      setWallEnabled(Boolean(json.config?.enabled));
      setFeedbackMsg(
        json.config?.enabled
          ? 'Public & Client Verified Record Wall is now LIVE.'
          : 'Verified Record Wall has been hidden from public/client view.'
      );
    } catch (err: any) {
      setFeedbackMsg(`Error: ${err.message}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePublishDay = async () => {
    const dayToPublish = selectedDay || summary?.tradingDay;
    if (!dayToPublish) return;
    setBusyAction('publish');
    setFeedbackMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/daily-ledger/publish`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          day: dayToPublish,
          title: publishTitle,
          adminNotes: publishNotes,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to publish day to Record Wall');
      }
      setPublication(json.publication);
      await fetchDaysIndex();
      setFeedbackMsg(`Published ${dayToPublish} to the Verified Record Wall.`);
    } catch (err: any) {
      setFeedbackMsg(`Error: ${err.message}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleUnpublishDay = async () => {
    const dayToUnpublish = selectedDay || summary?.tradingDay;
    if (!dayToUnpublish) return;
    setBusyAction('unpublish');
    setFeedbackMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/daily-ledger/unpublish`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ day: dayToUnpublish }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to unpublish day');
      }
      setPublication(json.publication);
      await fetchDaysIndex();
      setFeedbackMsg(`Removed ${dayToUnpublish} from the public Verified Record Wall.`);
    } catch (err: any) {
      setFeedbackMsg(`Error: ${err.message}`);
    } finally {
      setBusyAction(null);
    }
  };

  const buildExportUrl = (format: 'csv' | 'json') => {
    const qs = new URLSearchParams();
    if (selectedDay) qs.set('day', selectedDay);
    if (marketFilter !== 'all') qs.set('market', marketFilter);
    if (styleFilter !== 'all') qs.set('style', styleFilter);
    if (statusFilter !== 'all') qs.set('status', statusFilter);
    if (searchQuery.trim()) qs.set('search', searchQuery.trim());
    qs.set('format', format);
    qs.set('role', 'super_admin');
    return `${API_BASE}/api/super-admin/daily-ledger/export?${qs.toString()}`;
  };

  const activeDay = selectedDay || summary?.tradingDay || '';
  const isDayPublished = publication?.status === 'published';

  return (
    <div className="daily-ledger-panel">
      {/* Live region for screen-reader sort announcements */}
      <div role="status" aria-live="polite" className="sr-only">
        {sortAnnouncement}
      </div>

      {/* Hero Header & Global Record Wall Switch */}
      <div className="daily-ledger-hero">
        <div>
          <h2 className="daily-ledger-hero-title">
            <span className="daily-ledger-hero-title-icon">
              <ConsoleIcon name="ledger" size={18} />
            </span>
            <span>Daily Trade Ledger &amp; Verified Record Wall</span>
          </h2>
          <p className="daily-ledger-hero-sub">
            Daily audit of every published setup, realized outcome (TP1, TP2, Runner @ BE, SL), and superseded zone.
            Export CSV or JSON ledgers, or publish verified days to the public &amp; client Record Wall.
          </p>
        </div>

        <div className="daily-ledger-wall-gate">
          <div className="daily-ledger-wall-toggle-wrap">
            <div className="daily-ledger-wall-status">
              <span className="daily-ledger-wall-status-label">Public Record Wall</span>
              <span className={`daily-ledger-wall-status-val ${wallEnabled ? 'is-on' : 'is-off'}`}>
                <span className="dtl-status-dot" />
                {busyAction === 'wall-toggle'
                  ? 'Updating…'
                  : wallEnabled
                    ? 'Live for users'
                    : 'Hidden'}
              </span>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={wallEnabled}
              aria-label="Toggle public Record Wall visibility"
              className="dtl-switch"
              onClick={handleToggleGlobalWall}
              disabled={busyAction === 'wall-toggle'}
            />
          </div>

          <span className="dtl-wall-divider" aria-hidden="true" />

          <Link to={`/record-wall${activeDay ? `?day=${activeDay}` : ''}`} className="daily-ledger-btn btn-gold-subtle">
            <span>View Record Wall</span>
            <ConsoleIcon name="arrow-right" size={14} />
          </Link>
        </div>
      </div>

      {/* Unified Day Selector Bar (Scrollable Chips + Compact Older Dates Select) */}
      {days.length > 0 && (
        <div className="daily-ledger-day-bar">
          <div className="daily-ledger-day-strip" role="navigation" aria-label="Recent Trading Days">
            {days.slice(0, 21).map((d) => {
              const isSel = d.tradingDay === activeDay;
              return (
                <button
                  key={d.tradingDay}
                  type="button"
                  aria-pressed={isSel}
                  className={`daily-ledger-day-chip ${isSel ? 'is-selected' : ''}`}
                  onClick={() => setSelectedDay(d.tradingDay)}
                >
                  <div className="daily-ledger-day-chip-top">
                    <span>{d.tradingDay}</span>
                    {d.publicationStatus === 'published' && (
                      <span title="Published on Record Wall" className="dtl-chip-live">
                        LIVE
                      </span>
                    )}
                  </div>
                  <div className="daily-ledger-day-chip-meta">
                    {d.totalPublished} pub · {d.supersededCount} sup ·{' '}
                    <span className={d.totalRealizedR >= 0 ? 'dtl-chip-r-pos' : 'dtl-chip-r-neg'}>
                      {d.totalRealizedR >= 0 ? '+' : ''}
                      {d.totalRealizedR.toFixed(2)}R
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          <div className="daily-ledger-older-wrap">
            <label htmlFor="ledger-day-select" className="daily-ledger-older-label">
              Older dates
            </label>
            <select
              id="ledger-day-select"
              className="daily-ledger-select"
              value={activeDay}
              onChange={(e) => setSelectedDay(e.target.value)}
            >
              {days.map((d) => (
                <option key={d.tradingDay} value={d.tradingDay}>
                  {d.tradingDay} ({d.totalPublished} · {d.totalRealizedR >= 0 ? '+' : ''}
                  {d.totalRealizedR.toFixed(2)}R)
                  {d.publicationStatus === 'published' ? ' [LIVE]' : ''}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {/* Crisp 2-Row Filter & Export Toolbar */}
      <div className="daily-ledger-controls-bar">
        {/* Row 1: Search, Market & Style segmented controls, Exports & Refresh */}
        <div className="daily-ledger-toolbar-row">
          <div className="daily-ledger-toolbar-left">
            <div className="daily-ledger-search-wrap">
              <span className="daily-ledger-search-icon">
                <ConsoleIcon name="search" size={14} />
              </span>
              <input
                id="ledger-search-input"
                type="search"
                aria-label="Search instrument or trade ID"
                className="daily-ledger-input daily-ledger-input--search"
                placeholder="Search instrument or trade ID…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="console-segmented" role="group" aria-label="Filter by market">
              {(['all', 'forex', 'futures'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`console-segmented-btn ${marketFilter === m ? 'is-active is-gold' : ''}`}
                  onClick={() => setMarketFilter(m)}
                >
                  {m === 'all' ? 'All Markets' : m === 'forex' ? 'Forex' : 'Futures'}
                </button>
              ))}
            </div>

            <div className="console-segmented" role="group" aria-label="Filter by trading style">
              {(['all', 'intraday', 'scalp', 'swing'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className={`console-segmented-btn ${styleFilter === s ? 'is-active is-vault' : ''}`}
                  onClick={() => setStyleFilter(s)}
                >
                  {s === 'all' ? 'All Styles' : s.charAt(0).toUpperCase() + s.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div className="daily-ledger-toolbar-right">
            <button
              type="button"
              className="daily-ledger-btn btn-ghost"
              onClick={() => {
                fetchDaysIndex();
                fetchDailyLedger();
              }}
            >
              <ConsoleIcon name="refresh" size={13} />
              Refresh
            </button>
            <a href={buildExportUrl('csv')} download className="daily-ledger-btn btn-gold-subtle">
              CSV
            </a>
            <a href={buildExportUrl('json')} download className="daily-ledger-btn btn-vault">
              JSON
            </a>
          </div>
        </div>

        {/* Row 2: Outcome / Status Pills */}
        <div className="daily-ledger-status-row">
          <span className="daily-ledger-row-label">Outcome</span>
          <div className="daily-ledger-pill-row" role="group" aria-label="Filter by outcome or status">
            {(
              [
                ['all', 'All'],
                ['won', 'Won'],
                ['lost', 'Lost'],
                ['breakeven', 'BE'],
                ['superseded', 'Superseded'],
                ['invalidated', 'Invalidated'],
                ['live', 'Live'],
                ['pending', 'Pending'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={statusFilter === val}
                className={`daily-ledger-pill ${statusFilter === val ? 'is-active' : ''}`}
                onClick={() => setStatusFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 4-Card Primary KPI Row + Inline Status Ledger Strip */}
      {summary && (
        <div className="daily-ledger-kpi-section">
          <div className="daily-ledger-kpi-grid">
            <div className="daily-ledger-kpi-card">
              <span className="daily-ledger-kpi-label">Total Published</span>
              <span className="daily-ledger-kpi-val">{summary.totalPublished}</span>
              <span className="daily-ledger-kpi-sub">
                Intraday {summary.byStyle.INTRADAY.total} · Scalp {summary.byStyle.SCALP.total} · Swing{' '}
                {summary.byStyle.SWING.total}
              </span>
            </div>

            <div className="daily-ledger-kpi-card">
              <span className="daily-ledger-kpi-label">Resolved Outcomes</span>
              <span className="daily-ledger-kpi-val is-vault">{summary.resolvedTrades}</span>
              <span className="daily-ledger-kpi-sub">
                {summary.wins}W · {summary.losses}L · {summary.breakevens}BE
              </span>
            </div>

            <div className="daily-ledger-kpi-card">
              <span className="daily-ledger-kpi-label">Win Rate (Excl. BE)</span>
              <span
                className={`daily-ledger-kpi-val ${summary.winRate >= 55 ? 'is-emerald' : 'is-amber'}`}
              >
                {summary.winRate.toFixed(1)}%
              </span>
              <span className="daily-ledger-kpi-sub">
                PF: {summary.profitFactor === null ? '∞' : summary.profitFactor.toFixed(2)}
              </span>
            </div>

            <div className="daily-ledger-kpi-card">
              <span className="daily-ledger-kpi-label">Net Realized R (80/20)</span>
              <span
                className={`daily-ledger-kpi-val ${summary.totalRealizedR >= 0 ? 'is-emerald' : 'is-rose'}`}
              >
                {summary.totalRealizedR >= 0 ? '+' : ''}
                {summary.totalRealizedR.toFixed(2)}R
              </span>
              <span className="daily-ledger-kpi-sub">
                Avg {summary.avgRealizedR >= 0 ? '+' : ''}
                {summary.avgRealizedR.toFixed(2)}R / resolved
              </span>
            </div>
          </div>

          <div className="daily-ledger-status-strip" aria-label="Secondary Trade Status Counts">
            <div className="dtl-strip-item">
              <div className="dtl-strip-left">
                <span className="dtl-strip-dot is-superseded" />
                <span className="dtl-strip-label">Superseded</span>
              </div>
              <span className="dtl-strip-count">{summary.supersededCount}</span>
            </div>

            <div className="dtl-strip-item">
              <div className="dtl-strip-left">
                <span className="dtl-strip-dot is-invalidated" />
                <span className="dtl-strip-label">Invalidated</span>
              </div>
              <span className="dtl-strip-count">{summary.invalidatedCount}</span>
            </div>

            <div className="dtl-strip-item">
              <div className="dtl-strip-left">
                <span className="dtl-strip-dot is-live" />
                <span className="dtl-strip-label">Live</span>
              </div>
              <span className="dtl-strip-count">{summary.liveCount}</span>
            </div>

            <div className="dtl-strip-item">
              <div className="dtl-strip-left">
                <span className="dtl-strip-dot is-pending" />
                <span className="dtl-strip-label">Pending</span>
              </div>
              <span className="dtl-strip-count">{summary.pendingCount}</span>
            </div>
          </div>
        </div>
      )}

      {/* Sleek & Compact Record Wall Publication Card */}
      <div className="daily-ledger-publish-card">
        <div className="daily-ledger-publish-top">
          <div>
            <div className="daily-ledger-publish-head">
              <h3 className="daily-ledger-publish-title">
                <ConsoleIcon name="audit" size={15} />
                <span>Record Wall Publication</span>
                {activeDay && <span className="dtl-tabular">— {activeDay}</span>}
              </h3>
              <span
                className={`ledger-status-badge ${
                  isDayPublished ? 'status-won' : 'status-invalidated'
                }`}
              >
                {isDayPublished ? 'Published' : 'Not Published'}
              </span>
            </div>
            {publication?.publishedAt && (
              <div className="daily-ledger-publish-meta">
                Last published {new Date(publication.publishedAt).toUTCString()} by{' '}
                {publication.publishedBy || 'super_admin'}
              </div>
            )}
          </div>

          <div className="daily-ledger-publish-actions">
            <button
              type="button"
              className="daily-ledger-btn btn-gold"
              onClick={handlePublishDay}
              disabled={busyAction === 'publish' || !activeDay}
            >
              {busyAction === 'publish'
                ? 'Publishing…'
                : isDayPublished
                  ? 'Update Snapshot'
                  : 'Publish Day'}
            </button>
            {isDayPublished && (
              <button
                type="button"
                className="daily-ledger-btn btn-red"
                onClick={handleUnpublishDay}
                disabled={busyAction === 'unpublish'}
              >
                {busyAction === 'unpublish' ? 'Removing…' : 'Unpublish'}
              </button>
            )}
          </div>
        </div>

        <div className="daily-ledger-publish-inputs">
          <div className="daily-ledger-control-group">
            <label htmlFor="wall-pub-title" className="daily-ledger-control-label">
              Record Wall Headline
            </label>
            <input
              id="wall-pub-title"
              type="text"
              className="daily-ledger-input"
              value={publishTitle}
              onChange={(e) => setPublishTitle(e.target.value)}
              placeholder={`Verified Daily Record — ${activeDay}`}
            />
          </div>

          <div className="daily-ledger-control-group">
            <label htmlFor="wall-pub-notes" className="daily-ledger-control-label">
              Desk Commentary / Notes
            </label>
            <input
              id="wall-pub-notes"
              type="text"
              className="daily-ledger-input"
              value={publishNotes}
              onChange={(e) => setPublishNotes(e.target.value)}
              placeholder="Optional session summary or execution notes for traders…"
            />
          </div>
        </div>

        {feedbackMsg && (
          <div
            role="status"
            className={`daily-ledger-feedback ${feedbackMsg.startsWith('Error') ? 'is-err' : 'is-ok'}`}
          >
            {feedbackMsg}
          </div>
        )}
      </div>

      {/* Responsive & Sortable Daily Ledger Table */}
      <div
        className="daily-ledger-table-wrapper"
        role="region"
        aria-labelledby="daily-ledger-caption"
        tabIndex={0}
      >
        <table className="daily-ledger-table">
          <caption id="daily-ledger-caption">
            Published Trades, Outcomes &amp; Superseded Signals for{' '}
            <span className="dtl-tabular">{activeDay}</span> (
            <span className="dtl-tabular">{sortedTrades.length}</span>{' '}
            {sortedTrades.length === 1 ? 'record' : 'records'})
          </caption>
          <thead>
            <tr>
              <th
                scope="col"
                {...(sortCol === 'tradeId' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('tradeId', 'Trade ID')}
                >
                  Trade ID <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                {...(sortCol === 'instrument' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('instrument', 'Instrument and Style')}
                >
                  Instrument &amp; Style <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                {...(sortCol === 'bias' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('bias', 'Direction and Timeframe')}
                >
                  Direction &amp; TF <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                className="num"
                {...(sortCol === 'entry' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('entry', 'Entry, Stop and Targets', true)}
                >
                  Entry / SL / TP1 / TP2 <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                {...(sortCol === 'statusCategory' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('statusCategory', 'Status')}
                >
                  Status <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                {...(sortCol === 'outcomeLabel' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('outcomeLabel', 'Outcome or Superseded Detail')}
                >
                  Outcome / Superseded Detail <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                className="num"
                {...(sortCol === 'realizedR' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('realizedR', 'Realized R', true)}
                >
                  Realized R <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                className="num"
                {...(sortCol === 'convictionScore' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('convictionScore', 'Conviction', true)}
                >
                  Conviction <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
              <th
                scope="col"
                {...(sortCol === 'createdAt' ? { 'aria-sort': sortDir } : {})}
              >
                <button
                  type="button"
                  className="sort-btn"
                  onClick={() => handleSort('createdAt', 'Timestamps', true)}
                >
                  Timestamps (UTC) <span className="sort-icon" aria-hidden="true" />
                </button>
              </th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr>
                <td colSpan={9} className="dtl-empty-cell">
                  Loading daily trade ledger…
                </td>
              </tr>
            ) : sortedTrades.length === 0 ? (
              <tr>
                <td colSpan={9} className="dtl-empty-cell">
                  No published trades match the selected filters for {activeDay}.
                </td>
              </tr>
            ) : (
              sortedTrades.map((t) => {
                const rTone =
                  t.realizedR === null
                    ? 'is-null'
                    : t.realizedR > 0
                      ? 'is-pos'
                      : t.realizedR < 0
                        ? 'is-neg'
                        : 'is-be';
                return (
                  <tr key={`${t.sourceTable}-${t.id}`} className={t.superseded ? 'row-superseded' : ''}>
                    <th scope="row">
                      <div>{t.tradeId}</div>
                      <div className="dtl-id-sub">
                        {t.killzoneOrigin || t.market.toUpperCase()}
                      </div>
                    </th>
                    <td>
                      <div className="dtl-instrument">{t.instrument}</div>
                      <div className="dtl-sub">
                        {t.tradingStyle} · {t.strategyName}
                      </div>
                    </td>
                    <td>
                      <span className={t.bias === 'long' ? 'dtl-bias-long' : 'dtl-bias-short'}>
                        {t.bias === 'long' ? '▲ LONG' : '▼ SHORT'}
                      </span>
                      {t.zoneTimeframe && (
                        <span className="dtl-tf-label">{t.zoneTimeframe}</span>
                      )}
                      {t.nested5mUpgrade && <span className="ledger-upgrade-pill">5M WICK</span>}
                    </td>
                    <td className="num" data-value={t.entryZoneMid}>
                      <div className="dtl-price-main">
                        E: {t.entryPrice ?? t.entryZoneMid}
                      </div>
                      <div className="dtl-price-sub">
                        SL: <span className="dtl-price-sl">{t.stop}</span> · TP1:{' '}
                        <span className="dtl-price-tp">{t.tp1}</span>
                        {t.tp2 !== null ? ` · TP2: ${t.tp2}` : ''}
                      </div>
                    </td>
                    <td>
                      <span className={`ledger-status-badge status-${t.statusCategory}`}>
                        {t.statusCategory.toUpperCase()}
                      </span>
                    </td>
                    <td>
                      <div className="dtl-outcome-main">{t.outcomeLabel}</div>
                      {t.superseded && (
                        <div className="dtl-outcome-superseded">
                          {t.supersededByTradeId
                            ? `Replaced by ${t.supersededByTradeId}`
                            : t.invalidationDetail || 'Replaced by newer institutional zone'}
                        </div>
                      )}
                      {!t.superseded && t.invalidationReason && (
                        <div className="dtl-sub">
                          Reason: {t.invalidationReason.replace(/_/g, ' ')}
                        </div>
                      )}
                    </td>
                    <td className={`num dtl-r-cell ${rTone}`} data-value={t.realizedR ?? -999}>
                      {t.realizedR !== null
                        ? `${t.realizedR >= 0 ? '+' : ''}${t.realizedR.toFixed(2)}R`
                        : '—'}
                    </td>
                    <td className="num" data-value={t.convictionScore ?? -1}>
                      {t.convictionScore !== null ? `${Math.round(t.convictionScore)}%` : '—'}
                    </td>
                    <td data-value={Date.parse(t.createdAt) || 0}>
                      <div className="dtl-time-pub">
                        Pub: {t.createdAt.slice(11, 16)} UTC
                      </div>
                      {t.filledAt && (
                        <div className="dtl-time-fill">
                          Fill: {t.filledAt.slice(11, 16)} UTC
                        </div>
                      )}
                      {t.resolvedAt && (
                        <div className="dtl-time-exit">
                          Exit: {t.resolvedAt.slice(11, 16)} UTC
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
