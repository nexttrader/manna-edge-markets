import React, { useState, useEffect, useCallback } from 'react';
import { API_BASE } from '../../config';
import { ConsoleIcon } from './ui/ConsoleIcons';
import './AssetControlHub.css';

export interface AssetStat {
  symbol: string;
  market: string;
  name: string;
  display_enabled: boolean;
  allowed_sessions?: string[];
  is_active_current_session?: boolean;
  current_session?: string;
  tracking_enabled: boolean;
  created_at: string;
  updated_at: string;
  stats?: {
    totalSetups: number;
    activeSetups: number;
    resolvedSetups: number;
    invalidatedSetups: number;
    totalTrades: number;
    wins: number;
    losses: number;
    breakevens: number;
    totalRealizedR: number;
    winRate: number;
    lastSignalAt: string | null;
  };
}

interface AssetControlResponse {
  success: boolean;
  assets: AssetStat[];
  summary: {
    totalAssets: number;
    displayedCount: number;
    hiddenCount: number;
    activeCurrentSessionCount?: number;
    currentSession?: string;
    currentSessionName?: string;
    allTrackingActive: boolean;
  };
}

export const AssetControlHub: React.FC = () => {
  const [assets, setAssets] = useState<AssetStat[]>([]);
  const [summary, setSummary] = useState<AssetControlResponse['summary'] | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [savingSymbol, setSavingSymbol] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [selectedMarketTab, setSelectedMarketTab] = useState<'all' | 'futures' | 'forex'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'displayed' | 'hidden'>('all');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Custom Asset Modal State
  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [newSymbol, setNewSymbol] = useState<string>('');
  const [newMarket, setNewMarket] = useState<'futures' | 'forex'>('futures');
  const [newName, setNewName] = useState<string>('');
  const [addLoading, setAddLoading] = useState<boolean>(false);

  const showToast = useCallback((type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast(prev => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const fetchAssets = async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/assets`);
      if (res.ok) {
        const json: AssetControlResponse = await res.json();
        if (json.success) {
          setAssets(json.assets || []);
          setSummary(json.summary || null);
        }
      }
    } catch (err) {
      console.error('Failed to fetch asset settings', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchAssets();
  }, []);

  const handleToggleDisplay = async (symbol: string, currentDisplay: boolean) => {
    const nextDisplay = !currentDisplay;
    setSavingSymbol(symbol);

    // Optimistic UI update
    setAssets(prev => prev.map(a => a.symbol === symbol ? { ...a, display_enabled: nextDisplay } : a));
    setSummary(prev => prev ? {
      ...prev,
      displayedCount: prev.displayedCount + (nextDisplay ? 1 : -1),
      hiddenCount: prev.hiddenCount + (nextDisplay ? -1 : 1)
    } : null);

    try {
      const res = await fetch(`${API_BASE}/api/super-admin/assets/toggle-display`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, display_enabled: nextDisplay })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.assets) {
          setAssets(json.assets);
        } else {
          await fetchAssets();
        }
      } else {
        // Revert on failure
        setAssets(prev => prev.map(a => a.symbol === symbol ? { ...a, display_enabled: currentDisplay } : a));
        const err = await res.json().catch(() => ({}));
        showToast('err', err.error || 'Failed to update asset visibility');
      }
    } catch (err: any) {
      // Revert on network failure
      setAssets(prev => prev.map(a => a.symbol === symbol ? { ...a, display_enabled: currentDisplay } : a));
      showToast('err', `Error updating asset: ${err.message}`);
    } finally {
      setSavingSymbol(null);
    }
  };

  const handleBulkToggle = async (market: string | undefined, display_enabled: boolean) => {
    setSavingSymbol('bulk');

    // Optimistic update
    setAssets(prev => prev.map(a => {
      if (!market || a.market.toLowerCase() === market.toLowerCase()) {
        return { ...a, display_enabled };
      }
      return a;
    }));

    try {
      const res = await fetch(`${API_BASE}/api/super-admin/assets/bulk-toggle`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ market, display_enabled })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.assets) {
          setAssets(json.assets);
        } else {
          await fetchAssets();
        }
        showToast(
          'ok',
          `${display_enabled ? 'Displayed' : 'Hidden'} all ${market ? market.toUpperCase() : 'tracked'} assets.`
        );
      } else {
        await fetchAssets();
        const err = await res.json().catch(() => ({}));
        showToast('err', err.error || 'Failed to execute bulk update');
      }
    } catch (err: any) {
      await fetchAssets();
      showToast('err', `Error in bulk update: ${err.message}`);
    } finally {
      setSavingSymbol(null);
    }
  };

  const handleToggleSession = async (symbol: string, targetSession: string) => {
    const asset = assets.find(a => a.symbol === symbol);
    if (!asset) return;

    const currentSessions = asset.allowed_sessions || ['all'];
    let nextSessions: string[] = [];

    if (targetSession === 'all') {
      nextSessions = currentSessions.includes('all') ? ['asia', 'london', 'ny_am', 'ny_pm'] : ['all'];
    } else {
      if (currentSessions.includes('all')) {
        const allFour = ['asia', 'london', 'ny_am', 'ny_pm'];
        nextSessions = allFour.filter(s => s !== targetSession);
      } else {
        if (currentSessions.includes(targetSession)) {
          nextSessions = currentSessions.filter(s => s !== targetSession);
        } else {
          nextSessions = [...currentSessions, targetSession];
          if (['asia', 'london', 'ny_am', 'ny_pm'].every(s => nextSessions.includes(s))) {
            nextSessions = ['all'];
          }
        }
      }
    }

    if (nextSessions.length === 0) {
      nextSessions = ['all'];
    }

    setSavingSymbol(symbol);
    setAssets(prev => prev.map(a => a.symbol === symbol ? { ...a, allowed_sessions: nextSessions } : a));

    try {
      const res = await fetch(`${API_BASE}/api/super-admin/assets/sessions`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ symbol, allowed_sessions: nextSessions })
      });
      if (res.ok) {
        const json = await res.json();
        if (json.assets) setAssets(json.assets);
        else await fetchAssets();
      } else {
        await fetchAssets();
      }
    } catch {
      await fetchAssets();
    } finally {
      setSavingSymbol(null);
    }
  };

  const handleApplyAgreedMatrix = async () => {
    if (!confirm('Apply the agreed session matrix? (Forex session-aware: JPY crosses -> Asia & London, USD/CAD -> NY AM/PM, EUR/GBP -> London/NY AM, Majors -> All Sessions. Futures -> Kept as is across all sessions)')) {
      return;
    }
    setSavingSymbol('matrix');
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/assets/apply-agreed-matrix`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      if (res.ok) {
        const json = await res.json();
        if (json.assets) setAssets(json.assets);
        showToast('ok', json.message || 'Agreed session matrix applied successfully.');
      } else {
        showToast('err', 'Failed to apply session matrix');
      }
    } catch (err: any) {
      showToast('err', `Error: ${err.message}`);
    } finally {
      setSavingSymbol(null);
      await fetchAssets();
    }
  };

  const handleAddCustomAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSymbol.trim()) return;
    setAddLoading(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/assets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          symbol: newSymbol.trim().toUpperCase(),
          market: newMarket,
          name: newName.trim() || newSymbol.trim().toUpperCase()
        })
      });
      if (res.ok) {
        const addedSym = newSymbol.trim().toUpperCase();
        setNewSymbol('');
        setNewName('');
        setShowAddModal(false);
        await fetchAssets();
        showToast('ok', `Registered ${addedSym} for 24/7 discovery tracking.`);
      } else {
        const err = await res.json().catch(() => ({}));
        showToast('err', err.error || 'Failed to register asset');
      }
    } catch (err: any) {
      showToast('err', `Error adding asset: ${err.message}`);
    } finally {
      setAddLoading(false);
    }
  };

  // Filtered asset list
  const filteredAssets = assets.filter(a => {
    const matchesMarket = selectedMarketTab === 'all' || a.market.toLowerCase() === selectedMarketTab;
    const matchesSearch =
      a.symbol.toLowerCase().includes(searchTerm.toLowerCase()) ||
      a.name.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesStatus =
      statusFilter === 'all' ||
      (statusFilter === 'displayed' && a.display_enabled) ||
      (statusFilter === 'hidden' && !a.display_enabled);
    return matchesMarket && matchesSearch && matchesStatus;
  });

  const futuresAssets = filteredAssets.filter(a => a.market.toLowerCase() === 'futures');
  const forexAssets = filteredAssets.filter(a => a.market.toLowerCase() === 'forex');
  const totalFuturesCount = assets.filter(a => a.market.toLowerCase() === 'futures').length;
  const totalForexCount = assets.filter(a => a.market.toLowerCase() === 'forex').length;

  return (
    <div className="asset-hub-container">
      {/* Non-blocking Floating Toast */}
      {toast && (
        <div className={`ach-toast ${toast.type === 'ok' ? 'is-ok' : 'is-err'}`} role="status">
          <span>{toast.text}</span>
          <button
            type="button"
            className="ach-toast-close"
            aria-label="Dismiss notification"
            onClick={() => setToast(null)}
          >
            <ConsoleIcon name="x" size={14} />
          </button>
        </div>
      )}

      {/* ── Top Metric Highlights ── */}
      <div className="asset-hub-metrics-grid">
        <div className="asset-hub-metric-card">
          <div className="metric-header">
            <span className="metric-title">Total Tracked Assets</span>
            <span className="metric-dot is-vault" />
          </div>
          <div className="metric-value">{summary?.totalAssets || assets.length}</div>
          <div className="metric-sub">100% background signal &amp; outcome tracking</div>
        </div>

        <div className="asset-hub-metric-card">
          <div className="metric-header">
            <span className="metric-title">Publicly Displayed</span>
            <span className="metric-dot is-emerald" />
          </div>
          <div className="metric-value text-emerald">
            {summary?.displayedCount !== undefined ? summary.displayedCount : assets.filter(a => a.display_enabled).length}
          </div>
          <div className="metric-sub">Visible to clients, admins &amp; Telegram feed</div>
        </div>

        <div className="asset-hub-metric-card">
          <div className="metric-header">
            <span className="metric-title">Stealth / Turned Off</span>
            <span className="metric-dot is-amber" />
          </div>
          <div className="metric-value text-amber">
            {summary?.hiddenCount !== undefined ? summary.hiddenCount : assets.filter(a => !a.display_enabled).length}
          </div>
          <div className="metric-sub">Hidden from clients · Tracked for Super Admin</div>
        </div>

        <div className="asset-hub-metric-card">
          <div className="metric-header">
            <span className="metric-title">Current Killzone</span>
            <span className="metric-dot is-gold" />
          </div>
          <div className="metric-value text-gold">
            {summary?.currentSessionName || (summary?.currentSession ? summary.currentSession.toUpperCase().replace('_', ' ') : 'ACTIVE')}
          </div>
          <div className="metric-sub">
            {summary?.activeCurrentSessionCount !== undefined
              ? `${summary.activeCurrentSessionCount} of ${assets.length} assets active this session`
              : 'Session-aware governance active'}
          </div>
        </div>
      </div>

      {/* ── Streamlined Filter & Action Toolbar ── */}
      <div className="asset-hub-toolbar">
        <div className="toolbar-left">
          <div className="search-box">
            <span className="search-icon">
              <ConsoleIcon name="search" size={14} />
            </span>
            <input
              type="text"
              aria-label="Search assets by symbol or name"
              placeholder="Search symbol or asset name…"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="search-input"
            />
            {searchTerm && (
              <button
                type="button"
                className="clear-btn"
                aria-label="Clear search"
                onClick={() => setSearchTerm('')}
              >
                <ConsoleIcon name="x" size={13} />
              </button>
            )}
          </div>

          <div className="console-segmented" role="group" aria-label="Filter by market">
            <button
              type="button"
              className={`console-segmented-btn ${selectedMarketTab === 'all' ? 'is-active is-vault' : ''}`}
              onClick={() => setSelectedMarketTab('all')}
            >
              All <span className="ach-seg-count">{assets.length}</span>
            </button>
            <button
              type="button"
              className={`console-segmented-btn ${selectedMarketTab === 'futures' ? 'is-active is-gold' : ''}`}
              onClick={() => setSelectedMarketTab('futures')}
            >
              Futures <span className="ach-seg-count">{totalFuturesCount}</span>
            </button>
            <button
              type="button"
              className={`console-segmented-btn ${selectedMarketTab === 'forex' ? 'is-active is-vault' : ''}`}
              onClick={() => setSelectedMarketTab('forex')}
            >
              Forex <span className="ach-seg-count">{totalForexCount}</span>
            </button>
          </div>

          <div className="console-segmented" role="group" aria-label="Filter by visibility status">
            <button
              type="button"
              className={`console-segmented-btn ${statusFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setStatusFilter('all')}
            >
              All Statuses
            </button>
            <button
              type="button"
              className={`console-segmented-btn ${statusFilter === 'displayed' ? 'is-active' : ''}`}
              onClick={() => setStatusFilter('displayed')}
            >
              Displayed
            </button>
            <button
              type="button"
              className={`console-segmented-btn ${statusFilter === 'hidden' ? 'is-active' : ''}`}
              onClick={() => setStatusFilter('hidden')}
            >
              Stealth
            </button>
          </div>
        </div>

        <div className="toolbar-right">
          <div className="toolbar-bulk-group">
            <button
              type="button"
              className="action-btn vault-subtle"
              onClick={handleApplyAgreedMatrix}
              disabled={savingSymbol === 'matrix'}
              title="Reset all assets to agreed session schedules"
            >
              Reset Sessions
            </button>
            <button
              type="button"
              className="action-btn secondary"
              onClick={() => handleBulkToggle(undefined, true)}
              disabled={savingSymbol === 'bulk'}
              title="Display all assets across all markets"
            >
              Display All
            </button>
            <button
              type="button"
              className="action-btn secondary"
              onClick={() => handleBulkToggle(undefined, false)}
              disabled={savingSymbol === 'bulk'}
              title="Turn off display for all assets"
            >
              Hide All
            </button>
          </div>
          <button
            type="button"
            className="action-btn primary"
            onClick={() => setShowAddModal(true)}
          >
            + Add Asset
          </button>
        </div>
      </div>

      {/* ── Asset Content Sections ── */}
      {loading ? (
        <div className="asset-hub-loading">
          <p>Loading asset governance &amp; tracking telemetry…</p>
        </div>
      ) : (
        <div className="asset-tables-wrapper">
          {/* Futures Section */}
          {(selectedMarketTab === 'all' || selectedMarketTab === 'futures') && (
            <div className="market-asset-section">
              <div className="section-header">
                <div className="section-title">
                  <span className="market-tag futures">Futures Assets</span>
                  <span className="section-count">{futuresAssets.length} Instruments</span>
                </div>
                <div className="section-actions">
                  <button
                    type="button"
                    className="bulk-micro-btn"
                    onClick={() => handleBulkToggle('futures', true)}
                    disabled={savingSymbol === 'bulk'}
                  >
                    Display All Futures
                  </button>
                  <button
                    type="button"
                    className="bulk-micro-btn"
                    onClick={() => handleBulkToggle('futures', false)}
                    disabled={savingSymbol === 'bulk'}
                  >
                    Hide All Futures
                  </button>
                </div>
              </div>

              <div className="asset-cards-grid">
                {futuresAssets.map(asset => (
                  <AssetControlCard
                    key={asset.symbol}
                    asset={asset}
                    isSaving={savingSymbol === asset.symbol}
                    currentSession={summary?.currentSession}
                    onToggle={() => handleToggleDisplay(asset.symbol, asset.display_enabled)}
                    onToggleSession={(session) => handleToggleSession(asset.symbol, session)}
                  />
                ))}
                {futuresAssets.length === 0 && (
                  <div className="empty-assets">No futures instruments matched your filter.</div>
                )}
              </div>
            </div>
          )}

          {/* Forex Section */}
          {(selectedMarketTab === 'all' || selectedMarketTab === 'forex') && (
            <div className="market-asset-section">
              <div className="section-header">
                <div className="section-title">
                  <span className="market-tag forex">Forex Assets</span>
                  <span className="section-count">{forexAssets.length} Pairs</span>
                </div>
                <div className="section-actions">
                  <button
                    type="button"
                    className="bulk-micro-btn"
                    onClick={() => handleBulkToggle('forex', true)}
                    disabled={savingSymbol === 'bulk'}
                  >
                    Display All Forex
                  </button>
                  <button
                    type="button"
                    className="bulk-micro-btn"
                    onClick={() => handleBulkToggle('forex', false)}
                    disabled={savingSymbol === 'bulk'}
                  >
                    Hide All Forex
                  </button>
                </div>
              </div>

              <div className="asset-cards-grid">
                {forexAssets.map(asset => (
                  <AssetControlCard
                    key={asset.symbol}
                    asset={asset}
                    isSaving={savingSymbol === asset.symbol}
                    currentSession={summary?.currentSession}
                    onToggle={() => handleToggleDisplay(asset.symbol, asset.display_enabled)}
                    onToggleSession={(session) => handleToggleSession(asset.symbol, session)}
                  />
                ))}
                {forexAssets.length === 0 && (
                  <div className="empty-assets">No forex currency pairs matched your filter.</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── Add Custom Asset Modal ── */}
      {showAddModal && (
        <div className="asset-modal-backdrop" onClick={() => setShowAddModal(false)}>
          <div className="asset-modal-content" role="dialog" aria-modal="true" aria-labelledby="ach-modal-title" onClick={e => e.stopPropagation()}>
            <div className="asset-modal-header">
              <div className="modal-title-group">
                <ConsoleIcon name="assets" size={16} />
                <h3 id="ach-modal-title">Register Custom Asset</h3>
              </div>
              <button
                type="button"
                className="modal-close"
                aria-label="Close modal"
                onClick={() => setShowAddModal(false)}
              >
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>
            <form onSubmit={handleAddCustomAsset} className="asset-modal-form">
              <div className="form-group">
                <label htmlFor="ach-new-symbol">Symbol / Ticker</label>
                <input
                  id="ach-new-symbol"
                  type="text"
                  placeholder="e.g. BTC, ETH, USD/CHF, DAX"
                  value={newSymbol}
                  onChange={e => setNewSymbol(e.target.value)}
                  required
                  className="form-input"
                />
              </div>

              <div className="form-group">
                <label htmlFor="ach-new-market">Market Category</label>
                <select
                  id="ach-new-market"
                  value={newMarket}
                  onChange={e => setNewMarket(e.target.value as 'futures' | 'forex')}
                  className="form-select"
                >
                  <option value="futures">Futures / Indices / Commodities</option>
                  <option value="forex">Forex (FX Currency Pairs)</option>
                </select>
              </div>

              <div className="form-group">
                <label htmlFor="ach-new-name">Display Name / Description</label>
                <input
                  id="ach-new-name"
                  type="text"
                  placeholder="e.g. Bitcoin Futures, Swiss Franc"
                  value={newName}
                  onChange={e => setNewName(e.target.value)}
                  className="form-input"
                />
              </div>

              <div className="modal-info-callout">
                <p>
                  Newly registered assets are automatically tracked 24/7 by the discovery engine. Public visibility can be toggled on or off anytime.
                </p>
              </div>

              <div className="asset-modal-actions">
                <button
                  type="button"
                  className="modal-btn cancel"
                  onClick={() => setShowAddModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="modal-btn submit"
                  disabled={addLoading || !newSymbol.trim()}
                >
                  {addLoading ? 'Registering…' : 'Register Asset'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

interface AssetControlCardProps {
  asset: AssetStat;
  isSaving: boolean;
  currentSession?: string;
  onToggle: () => void;
  onToggleSession: (session: string) => void;
}

const AssetControlCard: React.FC<AssetControlCardProps> = ({ asset, isSaving, currentSession, onToggle, onToggleSession }) => {
  const isDisplayed = asset.display_enabled;
  const allowedSessions = asset.allowed_sessions || ['all'];
  const isAll = allowedSessions.includes('all');
  const activeKz = currentSession || asset.current_session || 'ny_am';
  const activeKzLabel = activeKz.toUpperCase().replace('_', ' ');

  const stats = asset.stats || {
    totalSetups: 0,
    activeSetups: 0,
    totalTrades: 0,
    wins: 0,
    losses: 0,
    winRate: 0,
    totalRealizedR: 0
  };

  const isProfitable = (stats.totalRealizedR || 0) >= 0;

  const sessionsList = [
    { key: 'asia', label: 'Asia (20:00–02:00 ET)' },
    { key: 'london', label: 'London (02:00–08:00 ET)' },
    { key: 'ny_am', label: 'NY AM (08:00–14:00 ET)' },
    { key: 'ny_pm', label: 'NY PM (14:00–20:00 ET)' },
  ];

  const statusPillClass = !isDisplayed
    ? 'stealth'
    : asset.is_active_current_session
      ? 'live'
      : 'scheduled';

  const statusPillLabel = !isDisplayed
    ? 'Stealth'
    : asset.is_active_current_session
      ? `Live · ${activeKzLabel}`
      : 'Scheduled';

  return (
    <div className={`asset-card ${isDisplayed ? 'displayed' : 'hidden-mode'}`}>
      <div className="asset-card-top">
        <div className="asset-symbol-info">
          <div className="symbol-row">
            <span className="symbol-ticker">{asset.symbol}</span>
            <span className={`visibility-pill ${statusPillClass}`}>
              <span className="visibility-dot" />
              {statusPillLabel}
            </span>
            {stats.activeSetups > 0 && (
              <span className="active-setup-pill">
                {stats.activeSetups} Active
              </span>
            )}
          </div>
          <div className="symbol-name">{asset.name}</div>
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={isDisplayed}
          aria-label={`Toggle public display for ${asset.symbol}`}
          className="ach-switch"
          disabled={isSaving}
          title={isDisplayed ? 'Hide from clients and admins' : 'Display to clients and admins'}
          onClick={onToggle}
        />
      </div>

      {/* Session Scheduling Controls */}
      <div className="asset-sessions-wrapper">
        <div className="asset-sessions-header">
          <span>Session Schedule</span>
        </div>
        <div className="session-pills-row">
          <button
            type="button"
            className={`session-pill-btn ${isAll ? 'active' : ''}`}
            aria-pressed={isAll}
            onClick={() => onToggleSession('all')}
            disabled={isSaving}
            title="Active across all killzone trading sessions"
          >
            All
          </button>
          {sessionsList.map(s => {
            const isMatch = isAll || allowedSessions.map(x => x.toLowerCase()).includes(s.key);
            const isCurrentMatch = activeKz.toLowerCase() === s.key;
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={isMatch}
                className={`session-pill-btn ${isMatch ? 'active' : ''} ${isMatch && isCurrentMatch ? 'current-match' : ''}`}
                onClick={() => onToggleSession(s.key)}
                disabled={isSaving}
                title={`Toggle active status during ${s.label}`}
              >
                {s.key.toUpperCase().replace('_', ' ')}
              </button>
            );
          })}
        </div>
      </div>

      {/* Crisp 4-Stat Strip */}
      <div className="asset-stats-grid">
        <div className="stat-item">
          <span className="stat-label">Win Rate</span>
          <span className={`stat-val ${stats.winRate >= 50 ? 'text-emerald' : stats.winRate > 0 ? 'text-amber' : 'text-muted'}`}>
            {stats.winRate}%
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">Total R</span>
          <span className={`stat-val ${isProfitable ? 'text-emerald' : 'text-rose'}`}>
            {stats.totalRealizedR > 0 ? `+${stats.totalRealizedR}R` : `${stats.totalRealizedR}R`}
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">Resolved</span>
          <span className="stat-val text-vault">
            {stats.wins}W / {stats.losses}L
          </span>
        </div>

        <div className="stat-item">
          <span className="stat-label">Setups</span>
          <span className="stat-val text-secondary">
            {stats.totalSetups}
          </span>
        </div>
      </div>
    </div>
  );
};
