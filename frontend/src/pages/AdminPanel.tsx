import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import './AdminPanel.css';
import '../components/admin/ui/AdminDesignSystem.css';
import { AdminHeader } from '../components/admin/ui/AdminHeader';
import type { AdminTabConfig } from '../components/admin/ui/AdminHeader';
import { AdminLandingTiles } from '../components/admin/ui/AdminLandingTiles';
import { AdminCommandCenter } from '../components/admin/ui/AdminCommandCenter';
import { ConsoleSubNav } from '../components/admin/ui/ConsoleSubNav';
import { ConsoleIcon } from '../components/admin/ui/ConsoleIcons';
import { useAdmin, usePublishRuns, useSystemStatus, useStrategies } from '../hooks/useAdmin';
import { useAnalytics } from '../hooks/useAnalytics';
import { useSetups } from '../hooks/useSetups';
import { useAuth } from '../context/AuthContext';
import { useMaintenance } from '../context/MaintenanceContext';
import { formatETTime } from '../utils/time';
import { API_BASE } from '../config';
import { SignalReplaceModal } from '../components/SignalReplaceModal';
import { AdminSupportInbox } from '../components/AdminSupportInbox';
import { UserManagementSystem } from '../components/admin/UserManagementSystem';
import { MaintenanceControlCard } from '../components/admin/MaintenanceControlCard';
import { ExpandableCalendar } from '../components/ExpandableCalendar';
import { SetupChartModal } from '../components/SetupChartModal';
import { TelegramResendModal } from '../components/TelegramResendModal';
import { formatTelegramTradeId } from '../utils/tradeId';
import { getEffectiveRealizedR, estimateTradeFeeR, isWeekendTrade, useFeesToggle } from '../utils/rAccounting';
import type { EdgeSetup } from '../types';
import { useConfluenceAnalyticsAccess } from '../hooks/useEdgeFinder';
import { ConfluencePerformanceTracker } from '../components/edge-finder/ConfluencePerformanceTracker';

function convertOutcomeToReviewSetup(trade: any): EdgeSetup {
  const entryPrice = trade.entry_price || trade.entry_price_executed || trade.entry_price_recorded || trade.entry_zone_mid || trade.execution_price || 0;
  const initialStop = trade.initial_stop || trade.stop || 0;
  const currentStop = trade.stop || initialStop;
  const exitPrice = trade.execution_price || (
    trade.outcome_type?.includes('tp1') ? trade.tp1 :
    trade.outcome_type?.includes('tp2') ? (trade.tp2 || trade.tp1) :
    trade.outcome_type?.includes('sl') ? initialStop :
    trade.outcome_type?.includes('be') ? entryPrice : undefined
  );

  return {
    id: trade.setup_id || trade.id,
    instrument: trade.instrument || 'UNKNOWN',
    market: trade.market || trade.setup_market || 'futures',
    bias: trade.bias || 'long',
    conviction_score: trade.conviction_score || 85,
    conviction: trade.conviction_score || 85,
    strategy_id: trade.strategy_id || 'manna_snd',
    signal_state: 'resolved',
    entry_zone_low: trade.entry_zone_low || (entryPrice ? entryPrice * 0.999 : 0),
    entry_zone_high: trade.entry_zone_high || (entryPrice ? entryPrice * 1.001 : 0),
    entry_zone_mid: trade.entry_zone_mid || entryPrice,
    entry_price_recorded: trade.entry_price_recorded || entryPrice,
    entry_price_executed: trade.entry_price_executed || entryPrice,
    initial_stop: initialStop,
    stop: currentStop,
    tp1: trade.tp1,
    tp2: trade.tp2,
    r_multiple_1: trade.r_multiple_1 || 2.0,
    r_multiple_2: trade.r_multiple_2 || 3.0,
    created_at: trade.time_signaled || trade.created_at,
    entry_triggered_at: trade.time_entered || trade.time_signaled,
    resolved_at: trade.time_exited || trade.execution_time || trade.created_at,
    invalidation_reason: trade.outcome_type || trade.invalidation_reason || 'resolved',
    invalidation_detail: trade.invalidation_detail,
    killzone_origin: trade.killzone_origin,
    execution_price: exitPrice,
    realized_r: trade.realized_r,
    realized_pl: trade.realized_pl,
    time_to_fill_min: trade.time_to_fill_min,
    holding_duration_min: trade.holding_duration_min || trade.duration_min,
    duration_min: trade.duration_min || trade.holding_duration_min,
    trade_id: trade.setup_id,
    metadata: typeof trade.metadata === 'object' ? JSON.stringify(trade.metadata) : trade.metadata,
  };
}

export const AdminPanel: React.FC = () => {
  const { user, logout, effectiveRole, isImpersonating } = useAuth();
  const { maintenance } = useMaintenance();
  const navigate = useNavigate();
  const { triggerRun, triggerMannaSndScan, disableSignal, cancelUnwantedBatch, cancelRebootSignals } = useAdmin();
  const [isCancellingAll, setIsCancellingAll] = useState(false);
  const [isCancellingReboot, setIsCancellingReboot] = useState(false);
  const [showDangerZone, setShowDangerZone] = useState(false);

  const { runs, refetch: refetchRuns } = usePublishRuns(15);
  const { resetCircuitBreaker, status } = useSystemStatus();
  const { strategies: dbStrategies, toggleStrategy } = useStrategies();
  const { setups: activeSetupsList, refetch: refetchActiveSetups } = useSetups();

  const [usersList, setUsersList] = useState<any[]>([]);
  const [chartReviewSetup, setChartReviewSetup] = useState<EdgeSetup | null>(null);
  const [copiedOutcomeTradeId, setCopiedOutcomeTradeId] = useState<string | null>(null);
  const [telegramResendSetup, setTelegramResendSetup] = useState<any | null>(null);

  const fetchUsers = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/users`);
      const data = await res.json();
      if (data.users) setUsersList(data.users);
    } catch {}
  };

  useEffect(() => {
    fetchUsers();
  }, []);

  const [rescanCandidate, setRescanCandidate] = useState<any | null>(null);
  const [rescanCurrentSetup, setRescanCurrentSetup] = useState<any | null>(null);
  const [rescanningId, setRescanningId] = useState<string | null>(null);

  const [confirmDeleteSignals, setConfirmDeleteSignals] = useState(false);
  const [deleteSignalsScope, setDeleteSignalsScope] = useState<'all' | 'pending_only'>('all');
  const [isDeletingSignals, setIsDeletingSignals] = useState(false);

  const handleDeleteAllSignals = async () => {
    if (!confirmDeleteSignals) {
      alert('⚠️ Please check the confirmation checkbox first.');
      return;
    }

    const scopeText = deleteSignalsScope === 'all' 
      ? 'PERMANENTLY DELETE ALL SIGNALS & HISTORICAL RECORDS' 
      : 'DELETE ALL ACTIVE & PENDING SIGNALS';

    if (!window.confirm(`⚠️ CONFIRM DELETION:\n\nAre you sure you want to ${scopeText}?\n\nThis action cannot be undone.`)) {
      return;
    }

    try {
      setIsDeletingSignals(true);
      const res = await fetch(`${API_BASE}/api/admin/signals/delete-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmAll: true,
          scope: deleteSignalsScope
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete signals');

      alert(`✅ ${data.message}`);
      setConfirmDeleteSignals(false);
      refetchActiveSetups();
      if (typeof refetchAnalytics === 'function') refetchAnalytics();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Deletion failed'}`);
    } finally {
      setIsDeletingSignals(false);
    }
  };

  const handleAdminSingleRescan = async (setup: any) => {
    try {
      setRescanningId(setup.id);
      const res = await fetch(`${API_BASE}/api/admin/single-asset-rescan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          setupId: setup.id,
          instrument: setup.instrument,
          market: setup.market,
          strategy_id: setup.strategy_id || (setup as any).strategyId || 'manna_basic'
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Rescan failed');

      if (data.found && data.candidate) {
        setRescanCurrentSetup(setup);
        setRescanCandidate(data.candidate);
      } else {
        alert(data.message || `No new candidate setup discovered for ${setup.instrument}.`);
      }
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Rescan failed'}`);
    } finally {
      setRescanningId(null);
    }
  };

  const [searchParams, setSearchParams] = useSearchParams();
  const initialAdminTab = (searchParams.get('tab') as any) || 'overview';
  const rawInitialSub = searchParams.get('sub');
  const initialAnalyticsSub: 'performance' | 'outcomes' | 'reports' =
    rawInitialSub === 'outcomes' || rawInitialSub === 'reports' ? rawInitialSub : 'performance';
  const [adminTab, setAdminTab] = useState<'overview' | 'users' | 'engine' | 'analytics' | 'history' | 'support'>(initialAdminTab);
  const [analyticsSubTab, setAnalyticsSubTab] = useState<'performance' | 'outcomes' | 'reports'>(initialAnalyticsSub);
  const [isCommandCenterOpen, setIsCommandCenterOpen] = useState(false);

  useEffect(() => {
    const paramTab = searchParams.get('tab');
    const paramSub = searchParams.get('sub');
    if (
      paramTab &&
      ['overview', 'users', 'engine', 'analytics', 'history', 'support'].includes(paramTab) &&
      paramTab !== adminTab
    ) {
      setAdminTab(paramTab as any);
    }
    if (
      paramSub &&
      ['performance', 'outcomes', 'reports'].includes(paramSub) &&
      paramSub !== analyticsSubTab
    ) {
      setAnalyticsSubTab(paramSub as any);
    }
  }, [searchParams]);

  const handleSelectTab = (tab: string) => {
    setAdminTab(tab as any);
    if (tab === 'analytics') {
      setSearchParams({ tab, sub: analyticsSubTab }, { replace: true });
    } else {
      setSearchParams({ tab }, { replace: true });
    }
  };

  const handleSelectAnalyticsSubTab = (sub: 'performance' | 'outcomes' | 'reports') => {
    setAnalyticsSubTab(sub);
    setSearchParams({ tab: 'analytics', sub }, { replace: true });
  };

  const handleOpenPerformanceCalendar = () => {
    setAdminTab('analytics');
    setAnalyticsSubTab('performance');
    setSearchParams({ tab: 'analytics', sub: 'performance' }, { replace: true });
  };

  const handleCommandAction = (actionId: string) => {
    if (actionId === 'manna_scan') {
      triggerMannaSndScan();
      alert('⚡ Manna SnD Scan initiated!');
    } else if (actionId === 'scan_asia' || actionId === 'scan_london' || actionId === 'scan_ny_am' || actionId === 'scan_ny_pm') {
      triggerRun('live', 'ALL');
      alert('⚡ Live Session Scan initiated!');
    } else if (actionId === 'health_check') {
      handleSelectTab('history');
      setIsHealthPanelExpanded(true);
      handleRunManualHealthCheck();
    }
  };

  const [supportUnreadCount, _setSupportUnreadCount] = useState(0);
  const [strategyFilter, setStrategyFilter] = useState<'all' | 'sentinel_v2' | 'manna_snd'>('manna_snd');
  const [includeFees, toggleFees] = useFeesToggle();
  const { analytics, refetch: refetchAnalytics } = useAnalytics(strategyFilter);
  const { canAccessConfluenceAnalytics } = useConfluenceAnalyticsAccess();
  const [calendarVisibility, setCalendarVisibility] = useState<{ super_admin: boolean; admins: boolean; clients: boolean }>({
    super_admin: true,
    admins: false,
    clients: false
  });
  const [savingCalendarVis, setSavingCalendarVis] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/api/edge-finder/calendar-visibility`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.visibility) {
          setCalendarVisibility(data.visibility);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const updateCalendarVisibility = async (patch: Partial<{ admins: boolean; clients: boolean }>) => {
    const next = {
      super_admin: true,
      admins: patch.admins !== undefined ? patch.admins : calendarVisibility.admins,
      clients: patch.clients !== undefined ? patch.clients : calendarVisibility.clients
    };
    setCalendarVisibility(next);
    setSavingCalendarVis(true);
    try {
      await fetch(`${API_BASE}/api/super-admin/calendar-visibility`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'x-user-role': 'super_admin',
          'x-user-email': user?.email || 'chadwinsolomon@gmail.com'
        },
        body: JSON.stringify(next)
      });
    } catch {
      // ignore
    } finally {
      setSavingCalendarVis(false);
    }
  };

  const handleDeleteArchive = async (archiveId: string, archiveName: string) => {
    if (!window.confirm(`⚠️ Are you sure you want to PERMANENTLY DELETE archive dataset '${archiveName}' (${archiveId})?\n\nThis action cannot be undone.`)) {
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/admin/analytics/archives/${archiveId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete archive');
      alert(`✅ ${data.message}`);
      refetchAnalytics();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Deletion failed'}`);
    }
  };

  // Performance Reports Approval Pipeline State
  const [perfReports, setPerfReports] = useState<any[]>([]);
  const [reportTab, setReportTab] = useState<'drafts' | 'published' | 'recalled'>('drafts');
  const [selectedReportIds, setSelectedReportIds] = useState<string[]>([]);
  const [editingNotes, setEditingNotes] = useState<Record<string, string>>({});
  const [isReportActionLoading, setIsReportActionLoading] = useState(false);
  const [selectedReportSession, setSelectedReportSession] = useState<'asia' | 'london' | 'ny_am' | 'ny_pm' | 'all'>('asia');

  const fetchPerfReports = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/performance-reports`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.reports) setPerfReports(data.reports);
    } catch {}
  }, []);

  useEffect(() => {
    fetchPerfReports();
  }, [fetchPerfReports]);

  const handleToggleSelectReport = (reportId: string) => {
    setSelectedReportIds(prev =>
      prev.includes(reportId) ? prev.filter(id => id !== reportId) : [...prev, reportId]
    );
  };

  const handleSelectAllInTab = (tabReports: any[]) => {
    const tabReportIds = tabReports.map(r => r.id);
    const allSelected = tabReportIds.length > 0 && tabReportIds.every(id => selectedReportIds.includes(id));
    if (allSelected) {
      setSelectedReportIds(prev => prev.filter(id => !tabReportIds.includes(id)));
    } else {
      setSelectedReportIds(prev => Array.from(new Set([...prev, ...tabReportIds])));
    }
  };

  const handleGenerateReport = async (periodType: 'daily' | 'weekly' | 'monthly' | 'session', sessionName?: string) => {
    try {
      setIsReportActionLoading(true);
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ periodType, sessionName: periodType === 'session' ? (sessionName || selectedReportSession) : undefined })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to generate report');
      alert(`✅ ${data.message}`);
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Report generation failed'}`);
    } finally {
      setIsReportActionLoading(false);
    }
  };

  const [systemHealth, setSystemHealth] = useState<any | null>(null);
  const [isHealthChecking, setIsHealthChecking] = useState(false);
  const [isHealthPanelExpanded, setIsHealthPanelExpanded] = useState(false);

  // Long-Term System Uptime & 30-Day Run Retention State
  const [systemUptime, setSystemUptime] = useState<any | null>(null);
  const [loadingUptime, setLoadingUptime] = useState(false);
  const [isPruningRuns, setIsPruningRuns] = useState(false);

  const fetchSystemUptime = useCallback(async () => {
    setLoadingUptime(true);
    try {
      const res = await fetch(`${API_BASE}/api/admin/system-uptime`);
      if (!res.ok) return;
      const data = await res.json();
      setSystemUptime(data);
    } catch {
      // Ignore network error gracefully
    } finally {
      setLoadingUptime(false);
    }
  }, []);

  useEffect(() => {
    if (adminTab === 'history') {
      fetchSystemUptime();
    }
  }, [adminTab, fetchSystemUptime]);

  const handlePruneOldRuns = async () => {
    if (!window.confirm('Archive and prune publish run logs older than 30 days? Summary uptime metrics will be preserved.')) {
      return;
    }
    setIsPruningRuns(true);
    try {
      const res = await fetch(`${API_BASE}/api/admin/publish-runs/prune`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to archive & prune runs');
      alert(data.message || `Archived & pruned ${data.prunedCount ?? data.deletedCount ?? 0} run record(s) older than 30 days.`);
      refetchRuns();
      fetchSystemUptime();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Prune failed'}`);
    } finally {
      setIsPruningRuns(false);
    }
  };

  const fetchSystemHealth = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/system-health`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.health) setSystemHealth(data.health);
    } catch {}
  }, []);

  const handleRunManualHealthCheck = async () => {
    try {
      setIsHealthChecking(true);
      const res = await fetch(`${API_BASE}/api/admin/system-health/run-check`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Health check failed');
      if (data.health) setSystemHealth(data.health);
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Health check failed'}`);
    } finally {
      setIsHealthChecking(false);
    }
  };

  useEffect(() => {
    fetchSystemHealth();
    const interval = setInterval(fetchSystemHealth, 60000);
    return () => clearInterval(interval);
  }, [fetchSystemHealth]);

  const handleApproveReport = async (reportId: string, notes: string) => {
    try {
      setIsReportActionLoading(true);
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/${reportId}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminNotes: notes, publishedBy: user?.name || 'Admin', publishedByEmail: user?.email || '' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to approve report');
      alert(`🚀 ${data.message}`);
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Report approval failed'}`);
    } finally {
      setIsReportActionLoading(false);
    }
  };

  const handleRecallReport = async (reportId: string) => {
    if (!window.confirm('⚠️ RECALL REPORT:\n\nAre you sure you want to RECALL this published report? It will be hidden from traders\' mailboxes until resent.')) {
      return;
    }
    try {
      setIsReportActionLoading(true);
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/${reportId}/recall`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to recall report');
      alert(`🛡️ ${data.message}`);
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Recall failed'}`);
    } finally {
      setIsReportActionLoading(false);
    }
  };

  const handleSaveReportNotes = async (reportId: string, notes: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/${reportId}/update-notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adminNotes: notes })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to save notes');
      alert('💾 Admin notes saved!');
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Failed to save notes'}`);
    }
  };

  const handleDeleteReport = async (reportId: string) => {
    if (!window.confirm('⚠️ Are you sure you want to delete this performance report?')) return;
    try {
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/${reportId}`, { method: 'DELETE' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete report');
      alert('🗑️ Report deleted.');
      setSelectedReportIds(prev => prev.filter(id => id !== reportId));
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Failed to delete report'}`);
    }
  };

  const handleDeleteSelectedReports = async () => {
    if (selectedReportIds.length === 0) return;
    if (!window.confirm(`⚠️ Are you sure you want to permanently delete the ${selectedReportIds.length} selected performance report(s)?`)) return;
    try {
      setIsReportActionLoading(true);
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/delete-bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: selectedReportIds })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete selected reports');
      alert(`🗑️ ${data.message || 'Selected reports deleted.'}`);
      setSelectedReportIds(prev => prev.filter(id => !selectedReportIds.includes(id)));
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Failed to delete selected reports'}`);
    } finally {
      setIsReportActionLoading(false);
    }
  };

  const handleDeleteAllReports = async (currentTabOnly: boolean = false) => {
    const targetLabel = currentTabOnly 
      ? (reportTab === 'drafts' ? 'Draft Pending Approval' : reportTab === 'published' ? 'Published' : 'Recalled')
      : 'ALL';
    
    if (!window.confirm(`⚠️ WARNING: Are you sure you want to permanently delete ALL ${targetLabel} performance reports? This action cannot be undone.`)) return;
    
    try {
      setIsReportActionLoading(true);
      const res = await fetch(`${API_BASE}/api/admin/performance-reports/delete-bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true, status: currentTabOnly ? reportTab : 'all' })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to delete reports');
      alert(`🗑️ ${data.message || 'Reports deleted.'}`);
      setSelectedReportIds([]);
      fetchPerfReports();
    } catch (err: any) {
      alert(`⚠️ ${err.message || 'Failed to delete reports'}`);
    } finally {
      setIsReportActionLoading(false);
    }
  };
  
  const [mode, setMode] = useState<'live' | 'dry_run'>('live');
  const [market, setMarket] = useState<'FUTURES' | 'FOREX' | 'ALL'>('ALL');
  const [isTriggering, setIsTriggering] = useState(false);
  const [disablingId, setDisablingId] = useState<string | null>(null);

  // Reset & Archive state
  const [showResetModal, setShowResetModal] = useState(false);
  const [archiveName, setArchiveName] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const [archives, setArchives] = useState<any[]>([]);

  const [outcomesPage, setOutcomesPage] = useState(1);
  const OUTCOMES_PER_PAGE = 10;

  const fetchArchives = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/admin/analytics/archives`);
      if (res.ok) {
        const data = await res.json();
        setArchives(data.archives || []);
      }
    } catch {
      // Ignore
    }
  };

  useEffect(() => {
    fetchArchives();
  }, []);

  const [triggerStrategy, setTriggerStrategy] = useState<'all' | 'sentinel_v2' | 'manna_snd'>('all');

  const handleTrigger = async () => {
    const ok = window.confirm(`⚠️ CONFIRM MANUAL RUN: Are you sure you want to trigger a manual discovery run for ${market} (${mode.toUpperCase()} mode)?`);
    if (!ok) return;

    setIsTriggering(true);
    await triggerRun(mode, market, triggerStrategy);
    setTimeout(() => {
      setIsTriggering(false);
      refetchActiveSetups();
      refetchAnalytics();
    }, 1000);
  };

  const handleMannaSndQuickScan = async (market: 'both' | 'forex' | 'futures' = 'both') => {
    const scopeLabel = market === 'both' 
      ? 'ALL ASSETS (Forex & CME Futures)' 
      : market === 'forex' 
      ? 'FOREX PAIRS ONLY' 
      : 'CME FUTURES ONLY';
    const ok = window.confirm(`⚠️ CONFIRM MANUAL SCAN: Are you sure you want to trigger a manual Manna SnD scan for ${scopeLabel}?`);
    if (!ok) return;

    setIsTriggering(true);
    try {
      const res = await triggerMannaSndScan(market, 'live', false);
      if (res.success) {
        const stats = res.data?.result?.stats || {};
        const total = stats.totalCandidates !== undefined
          ? stats.totalCandidates
          : ((stats.futuresDiscovered || 0) + (stats.forexDiscovered || 0) || (stats.created || 0) + (stats.preserved || 0) + (stats.discarded || 0));
        const pub = stats.created !== undefined ? stats.created : ((stats.futuresPublished || 0) + (stats.forexPublished || 0));
        const preserved = stats.preserved || 0;
        const discarded = stats.discarded || 0;
        const invalidated = stats.invalidated || 0;
        const label = market === 'both' ? 'All (Forex + CME)' : market === 'forex' ? 'Forex Only' : 'Futures Only';
        alert(
          `✅ Manna SnD Scan Completed (${label})!\n\n` +
          `• Candidates Evaluated: ${total}\n` +
          `• New Signals Published: ${pub}\n` +
          `• Active Signals Preserved: ${preserved}\n` +
          `• Candidates Filtered/Discarded: ${discarded}\n` +
          (invalidated > 0 ? `• Signals Invalidated: ${invalidated}\n` : '') +
          `• Scope: ${res.data?.scope?.toUpperCase() || label.toUpperCase()}`
        );
        await refetchActiveSetups();
        await refetchAnalytics();
      } else {
        alert(`⚠️ ${res.error || 'Manna SnD scan failed'}`);
      }
    } finally {
      setIsTriggering(false);
    }
  };

  const handleToggleStrategy = async (strategyId: string, currentEnabled: boolean) => {
    const success = await toggleStrategy(strategyId, !currentEnabled);
    if (success) {
      refetchAnalytics();
    }
  };

  const handleDisableSignal = async (signalId: string, signalMarket?: string) => {
    setDisablingId(signalId);
    try {
      const m = signalMarket ? signalMarket.toLowerCase() : 'futures';
      const success = await disableSignal(signalId, m);
      if (success) {
        await refetchActiveSetups();
        await refetchAnalytics();
      }
    } finally {
      setDisablingId(null);
    }
  };

  const handleCancelAllUnwanted = async () => {
    const confirmed = window.confirm(
      `🚨 CANCEL ALL PENDING SIGNALS & BROADCAST TO TELEGRAM:\n\n` +
      `Are you sure you want to cancel all currently pending ('awaiting_entry') signals?\n\n` +
      `This will immediately:\n` +
      `1. Mark all pending setups as invalidated\n` +
      `2. Remove them from client setup cards\n` +
      `3. Dispatch official CANCEL PENDING ORDER alerts to Telegram.`
    );
    if (!confirmed) return;
    setIsCancellingAll(true);
    try {
      const ok = await cancelUnwantedBatch(undefined, 'unwanted_rescan_cancelled');
      if (ok) {
        alert('✅ All pending signals have been cancelled and Telegram cancel alerts dispatched.');
        await refetchActiveSetups();
        await refetchAnalytics();
      } else {
        alert('❌ Failed to batch cancel signals.');
      }
    } finally {
      setIsCancellingAll(false);
    }
  };

  const handleCancelRebootSignals = async () => {
    const confirmed = window.confirm(
      `🚨 CANCEL REBOOT SIGNALS ONLY & BROADCAST TO TELEGRAM:\n\n` +
      `Are you sure you want to cancel the pending signals that were generated during the recent server reboot?\n\n` +
      `This will:\n` +
      `1. Cancel only signals created during the recent reboot rescan (mid_run / recent)\n` +
      `2. Keep intact any earlier legitimate signals\n` +
      `3. Dispatch official CANCEL PENDING ORDER alerts to Telegram.`
    );
    if (!confirmed) return;
    setIsCancellingReboot(true);
    try {
      const res = await cancelRebootSignals();
      if (res && res.success) {
        alert(`✅ Cancelled ${res.cancelledCount} reboot signal(s):\n${(res.cancelled || []).join('\n')}\n\nTelegram cancel notices dispatched.`);
        await refetchActiveSetups();
        await refetchAnalytics();
      } else {
        alert('❌ No reboot signals found or failed to cancel.');
      }
    } finally {
      setIsCancellingReboot(false);
    }
  };

  const isSuperAdmin = effectiveRole === 'super_admin' && !isImpersonating;



  const [showCsvExportModal, setShowCsvExportModal] = useState(false);

  const handleExportLiveCSV = () => {
    if (!isSuperAdmin) {
      alert('🔒 Access Restricted: Trade Analytics CSV Exports are available to Super Admins only.');
      return;
    }
    setShowCsvExportModal(true);
  };

  const executeCsvExport = (audience: 'public' | 'super_admin' | 'all') => {
    const params = new URLSearchParams();
    if (strategyFilter && strategyFilter !== 'all') params.append('strategy_id', strategyFilter);
    params.append('user_role', 'super_admin');
    if (user?.email) params.append('user_email', user.email);
    params.append('audience', audience);

    const url = `${API_BASE}/api/admin/analytics/export-csv?${params.toString()}`;
    window.open(url, '_blank');
    setShowCsvExportModal(false);
  };

  const handleResetAnalytics = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      alert('🔒 Access Restricted: Resetting analytics and generating CSV archives is restricted to Super Admins.');
      return;
    }
    setIsResetting(true);
    try {
      const res = await fetch(`${API_BASE}/api/admin/analytics/reset`, {
        method: 'POST',
        headers: { 
          'Content-Type': 'application/json',
          'X-User-Role': 'super_admin',
          'X-User-Email': user?.email || ''
        },
        body: JSON.stringify({ archiveName: archiveName || `Archive Epoch (${new Date().toLocaleDateString()})` })
      });
      if (res.ok) {
        const data = await res.json();
        window.open(`${API_BASE}/api/admin/analytics/archives/${data.archiveId}/download?user_role=super_admin&user_email=${encodeURIComponent(user?.email || '')}`, '_blank');
        setShowResetModal(false);
        setArchiveName('');
        await refetchAnalytics();
        await fetchArchives();
        await refetchActiveSetups();
      }
    } catch (err) {
      alert('Failed to reset analytics: ' + err);
    } finally {
      setIsResetting(false);
    }
  };

  const summary = analytics?.summary;
  const strategies = analytics?.strategies || [];
  const killzones = analytics?.killzones;
  const recentOutcomes = (analytics?.recentOutcomes || []).filter((o: any) => !isWeekendTrade(o));
  const computeStrategyFeeR = (stratId: string | 'all', totalTradesCount: number) => {
    const matching = stratId === 'all'
      ? recentOutcomes
      : recentOutcomes.filter((o: any) => (o.strategy_id || 'sentinel_v2') === stratId);
    if (matching.length === 0) return Number((totalTradesCount * 0.043).toFixed(2));
    const sampleFee = matching.reduce((sum: number, o: any) => sum + estimateTradeFeeR(o), 0);
    if (totalTradesCount > matching.length) {
      return Number(((sampleFee / matching.length) * totalTradesCount).toFixed(2));
    }
    return Number(sampleFee.toFixed(2));
  };

  const getOutcomeStrategyMeta = (outcome: any): { label: string; badgeClass: string } => {
    const rawId = String(outcome.strategy_id || 'sentinel_v2').toLowerCase().trim();
    const dbMatch = dbStrategies.find((s) => s.id.toLowerCase() === rawId);
    const resolvedName = outcome.strategy_name || dbMatch?.name;
    if (rawId === 'manna_snd' || rawId === 'manna_scalper' || rawId === 'manna_swing') {
      return { label: resolvedName || 'Manna SnD', badgeClass: 'is-gold' };
    }
    if (rawId === 'sentinel_v2' || rawId === 'manna_elite' || rawId === 'manna_elite_v1_2') {
      return { label: resolvedName || 'Manna Elite v1.2', badgeClass: 'is-vault' };
    }
    if (rawId === 'elite_fractal') {
      return { label: resolvedName || 'Elite Fractal', badgeClass: 'is-info' };
    }
    return { label: resolvedName || rawId, badgeClass: '' };
  };

  const cbThreshold: number = (status as any)?.threshold ?? (status?.circuitBreaker as any)?.threshold ?? 3;
  const convictionPerformance = analytics?.convictionPerformance;
  const totalOutcomePages = Math.ceil(recentOutcomes.length / OUTCOMES_PER_PAGE) || 1;
  const paginatedOutcomes = recentOutcomes.slice((outcomesPage - 1) * OUTCOMES_PER_PAGE, outcomesPage * OUTCOMES_PER_PAGE);
  const lastScheduled = analytics?.lastScheduledScan;
  const triggers = analytics?.triggers;

  const adminTabsConfig: AdminTabConfig[] = [
    { id: 'overview', label: 'Overview', icon: 'overview' },
    { id: 'engine', label: 'Engine & Signals', icon: 'engine', count: activeSetupsList.length },
    { id: 'analytics', label: 'Analytics', icon: 'analytics', count: recentOutcomes.length },
    { id: 'users', label: 'Users', icon: 'users', count: usersList.length },
    { id: 'support', label: 'Support', icon: 'support', alertCount: supportUnreadCount },
    { id: 'history', label: 'System & Runs', icon: 'system', count: runs.length },
  ];

  return (
    <div className="console-unified-shell admin-panel">
      <AdminHeader
        currentConsole="admin"
        userName={user?.name || 'System Admin'}
        userEmail={user?.email}
        isSuperAdminUser={isSuperAdmin}
        tabs={adminTabsConfig}
        activeTab={adminTab}
        onSelectTab={handleSelectTab}
        onOpenCommandCenter={() => setIsCommandCenterOpen(true)}
        onLogout={() => { logout(); navigate('/login'); }}
        quickShortcut={{
          label: 'Performance Calendar',
          icon: 'calendar',
          tone: 'emerald',
          active: adminTab === 'analytics' && analyticsSubTab === 'performance',
          title: 'Jump directly to Analytics > Performance & Calendar',
          onClick: handleOpenPerformanceCalendar,
        }}
      />

      <AdminCommandCenter
        isOpen={isCommandCenterOpen}
        onClose={() => setIsCommandCenterOpen(false)}
        currentConsole="admin"
        isSuperAdminUser={isSuperAdmin}
        onSelectTab={handleSelectTab}
        onTriggerAction={handleCommandAction}
      />

      <main className="console-main-content admin-main">
        {/* Compact Status Strip: Shown when Circuit Breaker is Tripped (Maintenance banner renders globally) */}
        {status.status !== 'ok' && adminTab !== 'history' && (
          <div className="console-alert-strip is-warning">
            <div className="console-alert-strip-body">
              <ConsoleIcon name="activity" size={16} />
              <span>
                <strong>Circuit Breaker Tripped</strong> ({status.failureCount} / {cbThreshold} failures) — Automated discovery is paused.
              </span>
            </div>
            <button
              type="button"
              className="console-btn console-btn-sm"
              onClick={resetCircuitBreaker}
            >
              Reset Circuit Breaker
            </button>
          </div>
        )}

        {/* OVERVIEW: VITALS & WORKSPACE DIRECTORY */}
        {adminTab === 'overview' && (
          <AdminLandingTiles
            currentConsole="admin"
            onNavigateTab={handleSelectTab}
            adminData={{
              activeSetupsCount: activeSetupsList.length,
              usersCount: usersList.length,
              recentOutcomesCount: recentOutcomes.length,
              runsCount: runs.length,
              unreadSupportCount: supportUnreadCount,
              systemHealth: systemHealth,
              circuitBreakerActive: Boolean(status?.circuitBreaker?.tripped || status.status !== 'ok'),
              maintenanceEnabled: maintenance.enabled,
              onTriggerMannaScan: () => {
                triggerMannaSndScan();
                alert('⚡ Manna SnD Scan triggered!');
              },
              onRunHealthCheck: handleRunManualHealthCheck
            }}
          />
        )}

        {/* TAB 1: User Impersonation & Account Management Desk */}
        {adminTab === 'users' && (
          <UserManagementSystem isSuperAdmin={false} adminEmail={user?.email || 'admin@mannaedge.com'} />
        )}

        {/* TAB 2: Strategy Engine & Manual Scans */}
        {adminTab === 'engine' && (
          <>
            {/* Strategy Control Panel (Enable / Disable Strategies) */}
            <div className="console-surface">
              <div className="console-surface-header">
                <div>
                  <h2 className="console-surface-title">Strategy Engine Controls</h2>
                  <p className="console-surface-desc">
                    Enable or disable individual discovery strategies. Disabled strategies are automatically skipped during scheduled and manual discovery runs.
                  </p>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
                  gap: '12px',
                }}
              >
                {dbStrategies.map(strat => (
                  <div
                    key={strat.id}
                    className="console-surface-inset"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '14px',
                      borderColor: strat.enabled ? 'var(--console-border-strong)' : 'var(--console-border)',
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '4px' }}>
                        <span
                          style={{
                            fontWeight: 700,
                            fontSize: '0.92rem',
                            color: strat.enabled ? 'var(--console-text-primary)' : 'var(--console-text-muted)',
                          }}
                        >
                          {strat.name}
                        </span>
                        <span className="console-table-code">{strat.id}</span>
                      </div>
                      <span className={`console-badge ${strat.enabled ? 'is-success' : 'is-danger'}`}>
                        <span className="console-badge-dot" aria-hidden="true" />
                        <span>{strat.enabled ? 'Online & Scanning' : 'Disabled'}</span>
                      </span>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={Boolean(strat.enabled)}
                      aria-label={`Toggle ${strat.name}`}
                      className="console-switch is-gold"
                      onClick={() => handleToggleStrategy(strat.id, strat.enabled)}
                    />
                  </div>
                ))}
              </div>
            </div>

        {/* Unified Discovery & Manual Scans Section */}
        <div className={isSuperAdmin ? 'console-grid-2' : ''}>
          {isSuperAdmin && (
            <div className="console-surface" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '14px' }}>
              <div className="console-surface-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="console-surface-title" style={{ color: 'var(--admin-gold)' }}>
                    Manna SnD Quick Scans
                  </h2>
                  <p className="console-surface-desc">
                    Trigger immediate Supply &amp; Demand discovery by market scope. Super Admin only.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <button
                  type="button"
                  className="console-btn console-btn-primary"
                  style={{ padding: '11px 16px', justifyContent: 'space-between' }}
                  onClick={() => handleMannaSndQuickScan('both')}
                  disabled={isTriggering}
                  title="Scan all Forex and CME Futures assets for Manna SnD setups"
                >
                  <span>{isTriggering ? 'Scanning All Assets...' : 'Scan All Assets (Manna SnD)'}</span>
                  <span style={{ opacity: 0.78, fontSize: '0.74rem' }}>Forex + CME Futures</span>
                </button>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <button
                    type="button"
                    className="console-btn"
                    style={{ padding: '10px 12px' }}
                    onClick={() => handleMannaSndQuickScan('forex')}
                    disabled={isTriggering}
                    title="Scan Forex pairs only for Manna SnD setups"
                  >
                    {isTriggering ? 'Scanning...' : 'Scan Forex Only'}
                  </button>
                  <button
                    type="button"
                    className="console-btn"
                    style={{ padding: '10px 12px' }}
                    onClick={() => handleMannaSndQuickScan('futures')}
                    disabled={isTriggering}
                    title="Scan CME Futures contracts only for Manna SnD setups"
                  >
                    {isTriggering ? 'Scanning...' : 'Scan Futures Only'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="console-surface" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '16px' }}>
            <div>
              <div className="console-surface-header" style={{ marginBottom: '14px' }}>
                <div>
                  <h2 className="console-surface-title">Custom Discovery Run</h2>
                  <p className="console-surface-desc">
                    Run the Discovery Engine with explicit mode, market, and strategy parameters.
                  </p>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '12px' }}>
                <div className="console-field">
                  <label className="console-label" htmlFor="custom-run-mode">Run Mode</label>
                  <select id="custom-run-mode" className="console-select" value={mode} onChange={e => setMode(e.target.value as any)}>
                    <option value="dry_run">Dry Run (No execution)</option>
                    <option value="live">Live (Execute actions)</option>
                  </select>
                </div>

                <div className="console-field">
                  <label className="console-label" htmlFor="custom-run-market">Market Scope</label>
                  <select id="custom-run-market" className="console-select" value={market} onChange={e => setMarket(e.target.value as any)}>
                    <option value="ALL">All Markets</option>
                    <option value="FUTURES">Futures Only</option>
                    <option value="FOREX">Forex Only</option>
                  </select>
                </div>

                <div className="console-field">
                  <label className="console-label" htmlFor="custom-run-strategy">Strategy Scope</label>
                  <select id="custom-run-strategy" className="console-select" value={triggerStrategy} onChange={e => setTriggerStrategy(e.target.value as any)}>
                    <option value="all">All Strategies</option>
                    {dbStrategies.map(strat => (
                      <option key={strat.id} value={strat.id}>
                        {strat.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>

            <button
              type="button"
              className="console-btn console-btn-primary"
              style={{ width: '100%', padding: '11px 16px' }}
              onClick={handleTrigger}
              disabled={isTriggering}
            >
              {isTriggering ? 'Triggering...' : 'Trigger Custom Run'}
            </button>
          </div>
        </div>

        {/* Active Signals Control Desk (Manual Signal Invalidation) */}
        <div className="console-surface">
          <div className="console-surface-header">
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h2 className="console-surface-title">Active Signals Control Desk</h2>
                <span className="console-badge is-gold console-tabular">{activeSetupsList.length} Active</span>
              </div>
              <p className="console-surface-desc">
                Manually disable, rescan, or resend active signals across Futures &amp; Forex.
              </p>
            </div>
            {activeSetupsList.some((s: any) => (s.signal_state || s.state || '').toLowerCase() === 'awaiting_entry') && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="console-btn console-btn-sm"
                  onClick={handleCancelRebootSignals}
                  disabled={isCancellingReboot || isCancellingAll}
                  title="Cancels only setups generated during the recent reboot rescan while preserving earlier legitimate signals"
                >
                  {isCancellingReboot ? 'Cancelling Reboot Signals...' : 'Cancel Reboot Signals'}
                </button>
                <button
                  type="button"
                  className="console-btn console-btn-danger console-btn-sm"
                  onClick={handleCancelAllUnwanted}
                  disabled={isCancellingAll || isCancellingReboot}
                >
                  {isCancellingAll ? 'Cancelling All...' : 'Cancel All Pending'}
                </button>
              </div>
            )}
          </div>

          {activeSetupsList.length > 0 ? (
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Symbol &amp; Market</th>
                    <th>Strategy</th>
                    <th>Bias</th>
                    <th>Created Time</th>
                    <th className="is-num">Entry Zone</th>
                    <th className="is-num">Stop Loss</th>
                    <th className="is-num">TP1 / TP2</th>
                    <th>State</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {activeSetupsList.map((setup: any) => {
                    const stratName = (setup.strategy_id === 'sentinel_v2' || setup.strategy_id === 'manna_elite' || setup.strategy_id === 'manna_elite_v1_2') ? 'Manna Elite v1.2' : (setup.strategy_id === 'manna_snd' ? 'Manna SnD' : 'Manna Basic');
                    const isDisabling = disablingId === setup.id;
                    const isLong = (setup.bias || 'long').toLowerCase() === 'long';
                    const createdTimeStr = setup.created_at ? new Date(setup.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' }) + ' UTC' : '--';

                    return (
                      <tr key={setup.id}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <strong>{setup.instrument}</strong>
                            <span className="console-badge">{(setup.market || 'futures').toUpperCase()}</span>
                          </div>
                        </td>
                        <td>
                          <span className={`strat-badge badge-${setup.strategy_id || 'manna_basic'}`}>
                            {stratName}
                          </span>
                        </td>
                        <td>
                          <span className={`console-badge ${isLong ? 'is-success' : 'is-danger'}`}>
                            {isLong ? 'Long' : 'Short'}
                          </span>
                        </td>
                        <td>
                          <div className="console-tabular" style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)' }}>
                            {createdTimeStr}
                          </div>
                          {setup.created_by_run && (
                            <div className="console-tabular" style={{ fontSize: '0.68rem', color: 'var(--console-text-muted)' }}>
                              {setup.created_by_run.substring(0, 16)}
                            </div>
                          )}
                        </td>
                        <td className="is-num">{setup.entry_zone_mid || setup.entryMin}</td>
                        <td className="is-num text-red">{setup.stop || setup.levels?.stopLoss}</td>
                        <td className="is-num text-green">
                          {setup.tp1 || setup.levels?.takeProfit1} / {setup.tp2 || setup.levels?.takeProfit2 || '--'}
                        </td>
                        <td>
                          <span className="state-badge committed">
                            {(setup.signal_state || setup.state || 'active').toUpperCase()}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' }}>
                            {(setup.signal_state || setup.state || '').toLowerCase() === 'awaiting_entry' && (
                              <button
                                type="button"
                                className="console-btn console-btn-sm"
                                onClick={() => handleAdminSingleRescan(setup)}
                                disabled={rescanningId === setup.id}
                                title="Run single-asset rescan for this pending signal"
                              >
                                {rescanningId === setup.id ? 'Scanning...' : 'Rescan & Replace'}
                              </button>
                            )}
                            <button
                              type="button"
                              className="console-btn console-btn-danger console-btn-sm"
                              onClick={() => {
                                const confirmed = window.confirm(`CONFIRMATION REQUIRED:\n\nAre you sure you want to disable and invalidate the signal for ${setup.instrument}? This will dispatch a Telegram CANCEL notice and remove it from client cards.`);
                                if (confirmed) {
                                  handleDisableSignal(setup.id, setup.market);
                                }
                              }}
                              disabled={isDisabling}
                            >
                              {isDisabling ? 'Disabling...' : 'Disable'}
                            </button>
                            {isSuperAdmin && (
                              <button
                                type="button"
                                className="console-btn console-btn-sm"
                                onClick={() => setTelegramResendSetup(setup)}
                                title="Super Admin: Resend signal to Telegram (with Trade ID reassignment option)"
                              >
                                Resend TG
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ color: 'var(--console-text-muted)', padding: '16px 0', fontSize: '0.86rem' }}>
              No active signals currently open in the database.
            </div>
          )}
        </div>

        {/* Collapsible Danger Zone: Purge Signals */}
        <div className="console-disclosure" style={{ borderColor: 'var(--op-red-border)' }}>
          <button
            type="button"
            className="console-disclosure-trigger"
            aria-expanded={showDangerZone}
            onClick={() => setShowDangerZone(prev => !prev)}
            style={{ color: '#fca5a5' }}
          >
            <span>Danger Zone: Permanent Signal Database Purge</span>
            <ConsoleIcon name="chevron-down" size={15} className="console-disclosure-chevron" />
          </button>
          {showDangerZone && (
            <div className="console-disclosure-body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px' }}>
                <span style={{ fontSize: '0.82rem', color: '#fecaca' }}>
                  Permanently remove active, pending, or historical signal records from the database.
                </span>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <select
                    className="console-select"
                    value={deleteSignalsScope}
                    onChange={e => setDeleteSignalsScope(e.target.value as any)}
                    style={{ width: 'auto', borderColor: 'var(--op-red-border)' }}
                  >
                    <option value="all">Delete ALL Signals &amp; History</option>
                    <option value="pending_only">Delete Active &amp; Pending Signals Only</option>
                  </select>

                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.82rem', color: '#fca5a5', fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      checked={confirmDeleteSignals}
                      onChange={e => setConfirmDeleteSignals(e.target.checked)}
                      style={{ accentColor: '#ef4444', width: '16px', height: '16px', cursor: 'pointer' }}
                    />
                    Confirm Deletion
                  </label>

                  <button
                    type="button"
                    className="console-btn console-btn-danger"
                    onClick={handleDeleteAllSignals}
                    disabled={!confirmDeleteSignals || isDeletingSignals}
                  >
                    {isDeletingSignals ? 'Deleting...' : 'Delete Signals'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
        </>
        )}

        {/* TAB 3: Analytics, Outcomes & Reports (Cleanly segmented into 3 sub-views) */}
        {adminTab === 'analytics' && (
          <>
            <ConsoleSubNav
              label="Analytics views"
              variant="admin"
              activeId={analyticsSubTab}
              onSelect={(id) => handleSelectAnalyticsSubTab(id as any)}
              items={[
                { id: 'performance', label: 'Performance & Calendar', icon: 'analytics', highlight: 'emerald' },
                { id: 'outcomes', label: 'Outcomes & Accuracy', icon: 'accuracy', badge: recentOutcomes.length },
                { id: 'reports', label: 'Reports & Archives', icon: 'file-text', badge: perfReports.filter(r => r.status === 'draft_pending_approval').length || undefined },
              ]}
              rightSlot={
                <button
                  type="button"
                  onClick={toggleFees}
                  className="console-btn console-btn-sm"
                  style={includeFees ? { borderColor: 'rgba(245,158,11,0.65)', color: '#fbbf24', background: 'rgba(245,158,11,0.14)' } : undefined}
                  title="Toggle estimated broker round-turn fees & commissions on/off"
                >
                  Fees: {includeFees ? 'Net of Fees' : 'Gross R'}
                </button>
              }
            />

            {/* Strategy Scope Filter Strip (applies to Performance & Outcomes) */}
            {analyticsSubTab !== 'reports' && (
              <div className="strategy-filter-tabs" style={{ marginBottom: 0, flexWrap: 'wrap', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span className="filter-title">Strategy Scope:</span>
                  <button
                    type="button"
                    className={`strat-tab ${strategyFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setStrategyFilter('all')}
                  >
                    All Strategies
                  </button>
                  {dbStrategies.map(strat => (
                    <button
                      type="button"
                      key={strat.id}
                      className={`strat-tab ${strat.id === 'sentinel_v2' ? 'strat-basic' : 'strat-snd'} ${strategyFilter === strat.id ? 'active' : ''}`}
                      onClick={() => setStrategyFilter(strat.id as any)}
                    >
                      {strat.name}
                    </button>
                  ))}
                </div>

                {isSuperAdmin && analyticsSubTab === 'performance' && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)' }}>Calendar Visibility:</span>
                    <button
                      type="button"
                      disabled={savingCalendarVis}
                      onClick={() => updateCalendarVisibility({ admins: !calendarVisibility.admins })}
                      className="console-btn console-btn-sm"
                      style={calendarVisibility.admins ? { borderColor: 'rgba(16,185,129,0.55)', color: '#6ee7b7', background: 'rgba(16,185,129,0.14)' } : undefined}
                    >
                      Admins: {calendarVisibility.admins ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      disabled={savingCalendarVis}
                      onClick={() => updateCalendarVisibility({ clients: !calendarVisibility.clients })}
                      className="console-btn console-btn-sm"
                      style={calendarVisibility.clients ? { borderColor: 'rgba(16,185,129,0.55)', color: '#6ee7b7', background: 'rgba(16,185,129,0.14)' } : undefined}
                    >
                      Clients: {calendarVisibility.clients ? 'ON' : 'OFF'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* SUB-TAB 1: Performance & Calendar */}
            {analyticsSubTab === 'performance' && (
              <>
                {(isSuperAdmin || calendarVisibility.admins) && (
                  <ExpandableCalendar
                    outcomes={recentOutcomes}
                    mtfOutcomes={analytics?.mtfOutcomes || []}
                    strategyFilter={strategyFilter}
                    enableStyleToggle={true}
                    includeFees={includeFees}
                    onToggleFees={toggleFees}
                    viewerMode={isSuperAdmin ? 'super_admin' : 'compact'}
                    consoleTheme={true}
                    defaultExpanded={true}
                    enablePropSimulator={isSuperAdmin}
                    propSimulatorLabel={
                      strategyFilter === 'manna_snd'
                        ? 'Manna SnD'
                        : strategyFilter === 'sentinel_v2'
                        ? 'Manna Elite v1.2'
                        : 'All Strategies'
                    }
                  />
                )}

                {/* Strategy Performance Matrix Comparison Cards */}
                <div className="strategy-matrix-container">
                  <div className="matrix-section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                    <div>
                      <h2 className="section-title">Strategy Performance Matrix</h2>
                      <span className="matrix-subtitle">Real-time institutional performance metrics &amp; strategy breakdown (80/20 scale-out R)</span>
                    </div>
                  </div>

          <div className="strategy-cards-grid">
            {analytics?.collective && (
              <div className="strategy-card strat-border-collective">
                <div className="strat-card-header">
                  <div className="strat-title-group">
                    <span className="strat-badge" style={{ color: 'var(--op-cyan)' }}>Collective (All Strategies)</span>
                  </div>
                  <span className="console-badge is-info">Portfolio Wide</span>
                </div>

                <div className="strat-counters-grid">
                  <div className="strat-counter-box">
                    <span className="counter-label">Total Signals</span>
                    <span className="counter-value">{analytics.collective.totalSignals}</span>
                  </div>
                  <div className="strat-counter-box active-box">
                    <span className="counter-label">Active</span>
                    <span className="counter-value text-gold">{analytics.collective.activeSignals}</span>
                  </div>
                  <div className="strat-counter-box">
                    <span className="counter-label">Resolved</span>
                    <span className="counter-value">{analytics.collective.resolvedSignals}</span>
                  </div>
                </div>

                <div className="strat-details-list">
                  <div className="strat-metric-row">
                    <span className="row-label">Win Rate</span>
                    <div className="row-value-group">
                      <span className="stat-pill win-rate-pill">{analytics.collective.winRate}%</span>
                      <span className="stat-subtext">({analytics.collective.wins}W · {analytics.collective.losses}L · {analytics.collective.breakevens || 0}BE)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Runner Positions</span>
                    <div className="row-value-group">
                      <span className="stat-pill runner-pill">{analytics.collective.runnerCount || 0} Runners</span>
                      <span className="stat-subtext">({analytics.collective.runnerRealizedR && analytics.collective.runnerRealizedR > 0 ? '+' : ''}{analytics.collective.runnerRealizedR || 0}R)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Target Hits</span>
                    <div className="row-value-group targets-group">
                      <span className="target-pill tp1-pill">TP1: <strong>{analytics.collective.tp1Hits || 0}</strong></span>
                      <span className="target-pill tp2-pill">TP2: <strong>{analytics.collective.tp2Hits || 0}</strong></span>
                    </div>
                  </div>
                </div>

                <div className="strat-hero-return-box">
                  {(() => {
                    const colFeeR = includeFees
                      ? computeStrategyFeeR('all', (analytics.collective.resolvedSignals || 0) + (analytics.collective.runnerCount || 0))
                      : 0;
                    const colDisplayR = Number((analytics.collective.totalRealizedR - colFeeR).toFixed(2));
                    return (
                      <>
                        <span className="hero-return-label">
                          {includeFees ? `Net Realized Return (-${colFeeR}R Fees)` : 'Net Realized Return (Gross)'}
                        </span>
                        <span className={`hero-return-value ${colDisplayR > 0 ? 'text-green' : colDisplayR < 0 ? 'text-red' : 'text-cyan'}`}>
                          {colDisplayR > 0 ? '+' : ''}{colDisplayR}R
                        </span>
                      </>
                    );
                  })()}
                </div>
              </div>
            )}

            {strategies.map((strat) => (
              <div key={strat.id} className={`strategy-card strat-border-${strat.id}`}>
                <div className="strat-card-header">
                  <div className="strat-title-group">
                    <span className={`strat-badge badge-${strat.id}`}>{strat.name}</span>
                  </div>
                  <span className="strat-tier-tag">{strat.tier} Tier</span>
                </div>

                <div className="strat-counters-grid">
                  <div className="strat-counter-box">
                    <span className="counter-label">Total Signals</span>
                    <span className="counter-value">{strat.totalSignals}</span>
                  </div>
                  <div className="strat-counter-box active-box">
                    <span className="counter-label">Active</span>
                    <span className="counter-value text-gold">{strat.activeSignals}</span>
                  </div>
                  <div className="strat-counter-box">
                    <span className="counter-label">Resolved</span>
                    <span className="counter-value">{strat.resolvedSignals}</span>
                  </div>
                </div>

                <div className="strat-details-list">
                  <div className="strat-metric-row">
                    <span className="row-label">Win Rate</span>
                    <div className="row-value-group">
                      <span className="stat-pill win-rate-pill">{strat.winRate}%</span>
                      <span className="stat-subtext">({strat.wins}W · {strat.losses}L · {strat.breakevens || 0}BE)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Runner Positions</span>
                    <div className="row-value-group">
                      <span className="stat-pill runner-pill">{strat.runnerCount || 0} Runners</span>
                      <span className="stat-subtext">({strat.runnerRealizedR && strat.runnerRealizedR > 0 ? '+' : ''}{strat.runnerRealizedR || 0}R)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Target Hits</span>
                    <div className="row-value-group targets-group">
                      <span className="target-pill tp1-pill">TP1: <strong>{strat.tp1Hits || 0}</strong></span>
                      <span className="target-pill tp2-pill">TP2: <strong>{strat.tp2Hits || 0}</strong></span>
                    </div>
                  </div>
                </div>

                <div className="strat-hero-return-box">
                  {(() => {
                    const stratFeeR = includeFees
                      ? computeStrategyFeeR(strat.id, (strat.resolvedSignals || 0) + (strat.runnerCount || 0))
                      : 0;
                    const stratDisplayR = Number((strat.totalRealizedR - stratFeeR).toFixed(2));
                    return (
                      <>
                        <span className="hero-return-label">
                          {includeFees ? `Net Realized Return (-${stratFeeR}R Fees)` : 'Net Realized Return (Gross)'}
                        </span>
                        <span className={`hero-return-value ${stratDisplayR > 0 ? 'text-green' : stratDisplayR < 0 ? 'text-red' : 'text-cyan'}`}>
                          {stratDisplayR > 0 ? '+' : ''}{stratDisplayR}R
                        </span>
                      </>
                    );
                  })()}
                </div>
              </div>
            ))}
          </div>
        </div>
              </>
            )}

        {/* SUB-TAB 3: Reports, Exports & Archives */}
        {analyticsSubTab === 'reports' && (
          <>
        {/* Action Header for CSV Export & Reset */}
        <div className="analytics-action-bar">
          <div className="action-bar-left">
            <span className="bar-title">Analytics Tracking Engine</span>
            <span className="bar-desc">
              Currently viewing: <strong style={{ color: 'var(--console-text-primary)' }}>{strategyFilter === 'all' ? 'All Strategies (Unified)' : strategyFilter === 'sentinel_v2' ? 'Manna Elite v1.2 Strategy' : 'Manna SnD Strategy'}</strong>. Export raw CSV or reset epoch tracking.
            </span>
          </div>
          <div className="action-bar-btns">
            <button type="button" className="console-btn console-btn-primary" onClick={handleExportLiveCSV}>
              Export CSV ({strategyFilter.toUpperCase()})
            </button>
            <button type="button" className="console-btn console-btn-danger" onClick={() => setShowResetModal(true)}>
              Save &amp; Reset Analytics
            </button>
          </div>
        </div>

        {/* CSV Export Target Audience Modal (Super Admin Only) */}
        {showCsvExportModal && (
          <div className="console-modal-overlay" onClick={() => setShowCsvExportModal(false)}>
            <div className="console-modal" onClick={(e) => e.stopPropagation()}>
              <div className="console-modal-header">
                <h2 className="console-modal-title">Select Target Export Audience Dataset</h2>
                <button
                  type="button"
                  className="console-btn console-btn-ghost console-btn-sm"
                  onClick={() => setShowCsvExportModal(false)}
                  aria-label="Close modal"
                >
                  <ConsoleIcon name="x" size={16} />
                </button>
              </div>
              <div className="console-modal-body">
                <p style={{ fontSize: '0.84rem', color: 'var(--console-text-muted)', marginTop: 0, marginBottom: '16px', lineHeight: 1.5 }}>
                  Choose which institutional dataset to generate and export. All datasets contain 134 structured machine-readable columns and calculated summary statistics headers.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <button
                    type="button"
                    className="console-surface-inset"
                    style={{ textAlign: 'left', cursor: 'pointer', borderColor: 'var(--op-cyan-border)' }}
                    onClick={() => executeCsvExport('public')}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '4px' }}>
                      <strong style={{ color: 'var(--console-text-primary)', fontSize: '0.9rem' }}>Client &amp; Admin Delivered Signals Dataset</strong>
                      <span className="console-badge is-info">Public Feed</span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)' }}>
                      Exports trades delivered to clients and admins under the Manna Elite v1.2 public profile.
                    </div>
                  </button>

                  <button
                    type="button"
                    className="console-surface-inset"
                    style={{ textAlign: 'left', cursor: 'pointer', borderColor: 'var(--vault-purple-border)' }}
                    onClick={() => executeCsvExport('super_admin')}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '4px' }}>
                      <strong style={{ color: 'var(--console-text-primary)', fontSize: '0.9rem' }}>Super Admin Master Signals Dataset</strong>
                      <span className="console-badge is-vault">Master Feed</span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)' }}>
                      Exports signals generated under the Manna Elite v1.2 master profile.
                    </div>
                  </button>

                  <button
                    type="button"
                    className="console-surface-inset"
                    style={{ textAlign: 'left', cursor: 'pointer', borderColor: 'var(--admin-gold-border)' }}
                    onClick={() => executeCsvExport('all')}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px', marginBottom: '4px' }}>
                      <strong style={{ color: 'var(--console-text-primary)', fontSize: '0.9rem' }}>Unified System Complete Dataset</strong>
                      <span className="console-badge is-gold">All Feeds</span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)' }}>
                      Combines all signals across both feeds into a single institutional CSV file.
                    </div>
                  </button>
                </div>
              </div>
              <div className="console-modal-footer">
                <button type="button" className="console-btn console-btn-ghost" onClick={() => setShowCsvExportModal(false)}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Reset Confirmation Modal */}
        {showResetModal && (
          <div className="console-modal-overlay" onClick={() => setShowResetModal(false)}>
            <div className="console-modal" onClick={(e) => e.stopPropagation()}>
              <div className="console-modal-header">
                <h2 className="console-modal-title">Archive Dataset &amp; Reset Analytics</h2>
                <button
                  type="button"
                  className="console-btn console-btn-ghost console-btn-sm"
                  onClick={() => setShowResetModal(false)}
                  aria-label="Close modal"
                >
                  <ConsoleIcon name="x" size={16} />
                </button>
              </div>

              <form onSubmit={handleResetAnalytics}>
                <div className="console-modal-body">
                  <p style={{ marginTop: 0, fontSize: '0.86rem', color: 'var(--console-text-secondary)', lineHeight: 1.5 }}>
                    You are about to reset live analytics tracking. All current resolved trades, win rates, and durations will be{' '}
                    <strong style={{ color: 'var(--console-text-primary)' }}>exported and saved to a permanent CSV archive</strong>{' '}
                    before resetting tracking anew.
                  </p>

                  <div className="archive-summary-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Total Trades to Archive</span>
                      <strong className="console-tabular" style={{ color: 'var(--console-text-primary)' }}>{summary?.totalTradesResolved || 0}</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Win Rate</span>
                      <strong className="console-tabular text-green">{((summary?.winRate || 0) * 100).toFixed(1)}%</strong>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                      <span>Total Realized Return</span>
                      <strong className={`console-tabular ${(summary?.totalRealizedR || 0) >= 0 ? 'text-green' : 'text-red'}`}>
                        {(summary?.totalRealizedR || 0) > 0 ? '+' : ''}{(summary?.totalRealizedR || 0).toFixed(2)}R
                      </strong>
                    </div>
                  </div>

                  <div className="console-field">
                    <label className="console-label" htmlFor="archive-epoch-name">Archive Epoch Name / Label</label>
                    <input
                      id="archive-epoch-name"
                      type="text"
                      className="console-input"
                      placeholder="e.g. Phase 1 — Baseline Strategy Test"
                      value={archiveName}
                      onChange={e => setArchiveName(e.target.value)}
                      required
                    />
                  </div>
                </div>

                <div className="console-modal-footer">
                  <button type="button" className="console-btn console-btn-ghost" onClick={() => setShowResetModal(false)}>
                    Cancel
                  </button>
                  <button type="submit" className="console-btn console-btn-primary" disabled={isResetting}>
                    {isResetting ? 'Archiving...' : 'Save to CSV & Reset'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* Performance Report Approval Queue & Control Desk */}
        <div className="console-surface">
          <div className="console-surface-header">
            <div>
              <h2 className="console-surface-title">Performance Report Approval Desk</h2>
              <p className="console-surface-desc">
                Reports auto-generate at session boundaries (Asia, London, NY AM, NY PM). Review metrics, add admin commentary, and approve to publish to traders.
              </p>
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="console-btn console-btn-sm"
                onClick={() => handleGenerateReport('daily')}
                disabled={isReportActionLoading}
              >
                + Daily Draft
              </button>
              <button
                type="button"
                className="console-btn console-btn-sm"
                onClick={() => handleGenerateReport('weekly')}
                disabled={isReportActionLoading}
              >
                + Weekly Draft
              </button>
              <button
                type="button"
                className="console-btn console-btn-sm"
                onClick={() => handleGenerateReport('monthly')}
                disabled={isReportActionLoading}
              >
                + Monthly Draft
              </button>

              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <select
                  value={selectedReportSession}
                  onChange={(e: any) => setSelectedReportSession(e.target.value)}
                  className="console-select"
                  style={{ width: 'auto', padding: '5px 10px', fontSize: '0.78rem' }}
                >
                  <option value="asia">Asia Session</option>
                  <option value="london">London Session</option>
                  <option value="ny_am">NY AM Session</option>
                  <option value="ny_pm">NY PM Session</option>
                  <option value="all">All Sessions</option>
                </select>
                <button
                  type="button"
                  className="console-btn console-btn-primary console-btn-sm"
                  onClick={() => handleGenerateReport('session', selectedReportSession)}
                  disabled={isReportActionLoading}
                >
                  + Session Draft
                </button>
              </div>
            </div>
          </div>

          {/* Tab Filter */}
          <div style={{ marginBottom: '16px' }}>
            <div className="console-segmented" role="tablist" aria-label="Performance report status filter">
              <button
                type="button"
                role="tab"
                aria-selected={reportTab === 'drafts'}
                className={`console-segmented-btn ${reportTab === 'drafts' ? 'is-active is-gold' : ''}`}
                onClick={() => setReportTab('drafts')}
              >
                <span>Drafts Pending Approval</span>
                <span className="console-tabular" style={{ opacity: 0.8 }}>
                  ({perfReports.filter(r => r.status === 'draft_pending_approval').length})
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={reportTab === 'published'}
                className={`console-segmented-btn ${reportTab === 'published' ? 'is-active is-gold' : ''}`}
                onClick={() => setReportTab('published')}
              >
                <span>Published to Traders</span>
                <span className="console-tabular" style={{ opacity: 0.8 }}>
                  ({perfReports.filter(r => r.status === 'published').length})
                </span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={reportTab === 'recalled'}
                className={`console-segmented-btn ${reportTab === 'recalled' ? 'is-active is-gold' : ''}`}
                onClick={() => setReportTab('recalled')}
              >
                <span>Recalled Reports</span>
                <span className="console-tabular" style={{ opacity: 0.8 }}>
                  ({perfReports.filter(r => r.status === 'recalled').length})
                </span>
              </button>
            </div>
          </div>

          {/* List of Reports */}
          {(() => {
            const filteredReports = perfReports.filter(r => (reportTab === 'drafts' ? r.status === 'draft_pending_approval' : reportTab === 'published' ? r.status === 'published' : r.status === 'recalled'));
            const selectedInTabCount = selectedReportIds.filter(id => filteredReports.some(r => r.id === id)).length;
            const isAllSelectedInTab = filteredReports.length > 0 && filteredReports.every(r => selectedReportIds.includes(r.id));

            return (
              <>
                {/* Bulk Actions Toolbar */}
                {filteredReports.length > 0 && (
                  <div
                    className="console-surface-inset"
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: '14px',
                      padding: '10px 14px',
                      flexWrap: 'wrap',
                      gap: '10px',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.82rem', color: 'var(--console-text-primary)', userSelect: 'none', fontWeight: 600 }}>
                        <input
                          type="checkbox"
                          checked={isAllSelectedInTab}
                          onChange={() => handleSelectAllInTab(filteredReports)}
                          style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                        />
                        <span>
                          Select All in {reportTab === 'drafts' ? 'Drafts' : reportTab === 'published' ? 'Published' : 'Recalled'} ({filteredReports.length})
                        </span>
                      </label>
                      {selectedInTabCount > 0 && (
                        <span className="console-badge is-gold console-tabular">
                          {selectedInTabCount} Selected
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      {selectedInTabCount > 0 && (
                        <>
                          <button
                            type="button"
                            className="console-btn console-btn-danger console-btn-sm"
                            onClick={handleDeleteSelectedReports}
                            disabled={isReportActionLoading}
                          >
                            Delete Selected ({selectedInTabCount})
                          </button>
                          <button
                            type="button"
                            className="console-btn console-btn-ghost console-btn-sm"
                            onClick={() => {
                              const tabIds = filteredReports.map(r => r.id);
                              setSelectedReportIds(prev => prev.filter(id => !tabIds.includes(id)));
                            }}
                          >
                            Clear Selection
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="console-btn console-btn-danger console-btn-sm"
                        onClick={() => handleDeleteAllReports(true)}
                        disabled={isReportActionLoading || filteredReports.length === 0}
                      >
                        Delete All {reportTab === 'drafts' ? 'Drafts' : reportTab === 'published' ? 'Published' : 'Recalled'} ({filteredReports.length})
                      </button>
                    </div>
                  </div>
                )}

                {filteredReports.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '28px 16px', color: 'var(--console-text-muted)', fontSize: '0.85rem' }}>
                    No {reportTab} performance reports found. Use the controls above to generate a draft report manually.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                    {filteredReports.map(r => {
                      let summary: any = {};
                      try { summary = typeof r.summary_json === 'string' ? JSON.parse(r.summary_json) : r.summary_json; } catch {}
                      const notesVal = editingNotes[r.id] !== undefined ? editingNotes[r.id] : (r.admin_notes || '');
                      const isSelected = selectedReportIds.includes(r.id);

                      const isSessionType = r.period_type === 'session';
                      let sessionTitleStr = (r.period_type || 'daily').toUpperCase();
                      if (isSessionType) {
                        const sessName = (summary.sessionName || 'session').toLowerCase();
                        const sMap: Record<string, string> = { asia: 'ASIA', london: 'LONDON', ny_am: 'NY AM', ny_pm: 'NY PM', all: 'PER-SESSION' };
                        sessionTitleStr = `${sMap[sessName] || sessName.toUpperCase()} SESSION`;
                      }

                      return (
                        <div
                          key={r.id}
                          className="console-surface-inset"
                          style={{
                            borderColor: isSelected ? 'var(--admin-gold-border)' : undefined,
                            background: isSelected ? 'rgba(212, 175, 55, 0.05)' : undefined,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleSelectReport(r.id)}
                                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                title="Select report"
                              />
                              <div>
                                <strong style={{ fontSize: '0.94rem', color: 'var(--console-text-primary)' }}>
                                  {sessionTitleStr} Performance Report
                                </strong>
                                <span className="console-tabular" style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)', marginLeft: '10px' }}>
                                  Period: {r.period_start?.slice(0, 10)} to {r.period_end?.slice(0, 10)}
                                </span>
                              </div>
                            </div>
                            <span className={`console-badge ${r.status === 'published' ? 'is-success' : r.status === 'recalled' ? 'is-warning' : 'is-gold'}`}>
                              <span className="console-badge-dot" aria-hidden="true" />
                              <span>{r.status === 'published' ? 'Published' : r.status === 'recalled' ? 'Recalled' : 'Draft Pending Approval'}</span>
                            </span>
                          </div>

                          {/* Metrics Bar */}
                          <div
                            style={{
                              display: 'grid',
                              gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                              gap: '10px',
                              marginBottom: '12px',
                              background: 'var(--console-surface-1)',
                              border: '1px solid var(--console-border)',
                              padding: '10px 12px',
                              borderRadius: '8px',
                            }}
                          >
                            <div>
                              <div style={{ color: 'var(--console-text-muted)', fontSize: '0.72rem' }}>Total Trades</div>
                              <strong className="console-tabular" style={{ color: 'var(--console-text-primary)', fontSize: '0.9rem' }}>{summary.totalTrades ?? 0}</strong>
                            </div>
                            <div>
                              <div style={{ color: 'var(--console-text-muted)', fontSize: '0.72rem' }}>Wins / Losses / BE</div>
                              <div className="console-tabular" style={{ fontSize: '0.86rem', fontWeight: 700 }}>
                                <span className="text-green">{summary.wins ?? 0}W</span> /{' '}
                                <span className="text-red">{summary.losses ?? 0}L</span> /{' '}
                                <span className="text-gold">{summary.breakevens ?? 0}BE</span>
                              </div>
                            </div>
                            <div>
                              <div style={{ color: 'var(--console-text-muted)', fontSize: '0.72rem' }}>Target Hits</div>
                              <div className="console-tabular" style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--op-green-bright)' }}>
                                TP1: {summary.tp1Hits ?? 0} · TP2: {summary.tp2Hits ?? 0}
                              </div>
                            </div>
                            <div>
                              <div style={{ color: 'var(--console-text-muted)', fontSize: '0.72rem' }}>Win Rate</div>
                              <strong className="console-tabular text-green" style={{ fontSize: '0.9rem' }}>{summary.winRate ?? 0}%</strong>
                            </div>
                            <div>
                              <div style={{ color: 'var(--console-text-muted)', fontSize: '0.72rem' }}>Net Realized R</div>
                              <strong className={`console-tabular ${(summary.totalRealizedR ?? 0) >= 0 ? 'text-green' : 'text-red'}`} style={{ fontSize: '0.9rem' }}>
                                {(summary.totalRealizedR ?? 0) >= 0 ? '+' : ''}{summary.totalRealizedR ?? 0}R
                              </strong>
                            </div>
                          </div>

                          {/* Admin Notes Box */}
                          <div className="console-field" style={{ marginBottom: '12px' }}>
                            <label className="console-label">
                              Admin Commentary / Corrections (Visible to Traders in Mailbox)
                            </label>
                            <textarea
                              rows={2}
                              className="console-textarea"
                              placeholder="Add notes, error corrections, or market context before approving..."
                              value={notesVal}
                              onChange={e => setEditingNotes({ ...editingNotes, [r.id]: e.target.value })}
                            />
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
                              <button
                                type="button"
                                className="console-btn console-btn-sm"
                                onClick={() => handleSaveReportNotes(r.id, notesVal)}
                              >
                                Save Notes
                              </button>
                            </div>
                          </div>

                          {/* Action Buttons */}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', borderTop: '1px solid var(--console-border)', paddingTop: '10px' }}>
                            <span className="console-tabular" style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)' }}>
                              Created: {r.created_at?.slice(0, 16)}{' '}
                              {r.published_at ? `| Approved by ${r.published_by || 'Admin'}${r.published_by_email ? ` (${r.published_by_email})` : ''} on ${r.published_at?.slice(0, 16)}` : ''}
                            </span>

                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                              {r.status !== 'published' ? (
                                <button
                                  type="button"
                                  className="console-btn console-btn-success console-btn-sm"
                                  onClick={() => handleApproveReport(r.id, notesVal)}
                                  disabled={isReportActionLoading}
                                >
                                  Approve &amp; Push to Traders
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="console-btn console-btn-success console-btn-sm"
                                    onClick={() => handleApproveReport(r.id, notesVal)}
                                    disabled={isReportActionLoading}
                                  >
                                    Resend Report
                                  </button>
                                  <button
                                    type="button"
                                    className="console-btn console-btn-danger console-btn-sm"
                                    onClick={() => handleRecallReport(r.id)}
                                    disabled={isReportActionLoading}
                                  >
                                    Recall Report
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                className="console-btn console-btn-ghost console-btn-sm"
                                onClick={() => handleDeleteReport(r.id)}
                              >
                                Delete
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            );
          })()}
        </div>

        {/* Archived Datasets History Table */}
        {archives.length > 0 && (
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Historical Archived Datasets ({archives.length})</h2>
                <p className="console-surface-desc">Permanent CSV epoch snapshots saved prior to analytics resets.</p>
              </div>
            </div>
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Archive Epoch Name</th>
                    <th>Captured Date Range</th>
                    <th className="is-num">Resolved Trades</th>
                    <th className="is-num">Win Rate</th>
                    <th className="is-num">Net Realized R</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {archives.map((arch: any) => (
                    <tr key={arch.id}>
                      <td><strong>{arch.archive_name}</strong></td>
                      <td className="console-tabular">{arch.captured_from?.slice(0, 10)} to {arch.captured_until?.slice(0, 10)}</td>
                      <td className="is-num">{arch.total_resolved}</td>
                      <td className="is-num text-green">{(arch.win_rate * 100).toFixed(1)}%</td>
                      <td className={`is-num ${arch.total_realized_r >= 0 ? 'text-green' : 'text-red'}`}>
                        {arch.total_realized_r > 0 ? '+' : ''}{arch.total_realized_r.toFixed(2)}R
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                          <a
                            href={`${API_BASE}/api/admin/analytics/archives/${arch.id}/download?user_role=super_admin&user_email=${encodeURIComponent(user?.email || '')}`}
                            target="_blank"
                            rel="noreferrer"
                            className="console-btn console-btn-sm"
                            style={!isSuperAdmin ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
                            onClick={(e) => {
                              if (!isSuperAdmin) {
                                e.preventDefault();
                                alert('Access Restricted: Downloading CSV dataset archives is available to Super Admins only.');
                              }
                            }}
                          >
                            {isSuperAdmin ? 'Download CSV' : 'Super Admin Only'}
                          </a>
                          <button
                            type="button"
                            className="console-btn console-btn-danger console-btn-sm"
                            onClick={() => handleDeleteArchive(arch.id, arch.archive_name)}
                            title="Delete this historical archived dataset"
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
          </>
        )}

        {/* SUB-TAB 2: Outcomes & Accuracy */}
        {analyticsSubTab === 'outcomes' && (
          <>
            {canAccessConfluenceAnalytics && (
              <div style={{ marginBottom: '20px' }}>
                <ConfluencePerformanceTracker />
              </div>
            )}

        {/* Killzones Performance Table in R */}
        {killzones && (
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Killzone Session Performance (R)</h2>
                <p className="console-surface-desc">Breakdown of trade outcomes and realized return across killzone windows.</p>
              </div>
            </div>
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Killzone Session</th>
                    <th className="is-num">Total Setups</th>
                    <th className="is-num">Wins</th>
                    <th className="is-num">Losses</th>
                    <th className="is-num">Win Rate</th>
                    <th className="is-num">Realized Return (R)</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(killzones as Record<string, any>).map(([kz, data]) => {
                    const wr = data.total > 0 ? `${((data.wins / data.total) * 100).toFixed(1)}%` : '--%';
                    const plR = data.plR || 0;
                    return (
                      <tr key={kz}>
                        <td><strong>{kz.toUpperCase().replace('_', ' ')}</strong></td>
                        <td className="is-num">{data.total}</td>
                        <td className="is-num text-green">{data.wins}</td>
                        <td className="is-num text-red">{data.losses}</td>
                        <td className="is-num">{wr}</td>
                        <td className={`is-num ${plR >= 0 ? 'text-green' : 'text-red'}`}>
                          {plR > 0 ? '+' : ''}{plR.toFixed(2)}R
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Decision Matrix Accuracy Tracker */}
        {analytics?.summary?.decisionMatrixAccuracy && (() => {
          const dma = analytics.summary.decisionMatrixAccuracy as any;
          const breakevensCount = dma.breakevens ?? 0;
          const unrankedExcluded = dma.unrankedLegacyExcluded ?? 0;
          return (
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Decision Matrix Accuracy Tracker</h2>
                <p className="console-surface-desc">
                  Tracks how often the Decision Matrix&apos;s <strong style={{ color: 'var(--console-text-primary)' }}>Rank #1 Selection (Best Trade)</strong> resolved with a winning outcome (TP hit) rather than a loss (SL hit).
                </p>
              </div>
              <span className="console-badge is-info">Rank #1 Tracking</span>
            </div>

            <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
              <div
                className="console-surface-inset"
                style={{
                  borderColor: 'var(--op-cyan-border)',
                  flex: '1 1 220px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center',
                }}
              >
                <span style={{ fontSize: '0.74rem', color: 'var(--op-cyan)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Best Trade Win Rate
                </span>
                <span className="console-tabular" style={{ fontSize: '2.2rem', fontWeight: 800, margin: '6px 0', color: 'var(--op-cyan)' }}>
                  {dma.winRate}%
                </span>
                <span style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)' }}>
                  Overall Selection Accuracy
                </span>
              </div>

              <div
                className="console-surface-inset"
                style={{
                  flex: '2 1 360px',
                  display: 'flex',
                  justifyContent: 'space-around',
                  alignItems: 'center',
                  gap: '12px',
                  flexWrap: 'wrap',
                }}
              >
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', marginBottom: '4px', fontWeight: 600 }}>Rank 1 Selections</div>
                  <div className="console-tabular" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--console-text-primary)' }}>{dma.totalSelected}</div>
                </div>
                <div style={{ height: '30px', width: '1px', background: 'var(--console-border)' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', marginBottom: '4px', fontWeight: 600 }}>Wins</div>
                  <div className="console-tabular" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--op-green-bright)' }}>{dma.wins}</div>
                </div>
                <div style={{ height: '30px', width: '1px', background: 'var(--console-border)' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', marginBottom: '4px', fontWeight: 600 }}>Losses</div>
                  <div className="console-tabular" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--op-red-soft)' }}>{dma.losses}</div>
                </div>
                <div style={{ height: '30px', width: '1px', background: 'var(--console-border)' }} />
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', marginBottom: '4px', fontWeight: 600 }}>Breakevens</div>
                  <div className="console-tabular" style={{ fontSize: '1.45rem', fontWeight: 800, color: 'var(--op-amber-soft)' }}>{breakevensCount}</div>
                </div>
              </div>
            </div>

            {unrankedExcluded > 0 && (
              <p style={{ margin: '12px 0 0', fontSize: '0.76rem', color: 'var(--console-text-muted)', lineHeight: 1.45 }}>
                Excluded <strong className="console-tabular" style={{ color: 'var(--console-text-secondary)' }}>{unrankedExcluded}</strong> legacy resolved {unrankedExcluded === 1 ? 'trade' : 'trades'} recorded before entry rank tracking was enabled so Rank #1 accuracy is never inflated.
              </p>
            )}
          </div>
          );
        })()}

        {/* Conviction Score Performance Influence Tracker */}
        {convictionPerformance && (
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Conviction Score Performance Influence</h2>
                <p className="console-surface-desc">
                  Tracks how AI conviction scores (0–100%) influence winning trade outcomes, profit factor, and return expectancy (R).
                </p>
              </div>
              <span className="console-badge is-gold">Win Rate Correlation</span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px', marginBottom: '14px' }}>
              {Object.entries(convictionPerformance as Record<string, any>).map(([key, data]) => {
                const isHigh = key === 'high';
                const isMed = key === 'medium';
                return (
                  <div
                    key={key}
                    className="console-surface-inset"
                    style={{
                      borderColor: isHigh ? 'var(--op-cyan-border)' : isMed ? 'var(--admin-gold-border)' : 'var(--console-border)',
                    }}
                  >
                    <div
                      style={{
                        fontSize: '0.82rem',
                        color: isHigh ? 'var(--op-cyan)' : isMed ? 'var(--admin-gold)' : 'var(--console-text-secondary)',
                        fontWeight: 700,
                        marginBottom: '6px',
                      }}
                    >
                      {data.label}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '6px' }}>
                      <span className={`console-tabular ${data.winRate >= 50 ? 'text-green' : 'text-red'}`} style={{ fontSize: '1.3rem', fontWeight: 800 }}>
                        {data.total > 0 ? `${data.winRate}%` : '--'}
                      </span>
                      <span className="console-tabular" style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)' }}>
                        {data.wins}W / {data.losses}L ({data.total})
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: 'var(--console-text-secondary)' }}>
                      <span>Net Return</span>
                      <span className={`console-tabular ${data.plR >= 0 ? 'text-green' : 'text-red'}`} style={{ fontWeight: 700 }}>
                        {data.plR > 0 ? '+' : ''}{data.plR.toFixed(2)}R
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Insights Banner */}
            <div
              style={{
                background: 'var(--op-cyan-bg)',
                border: '1px solid var(--op-cyan-border)',
                padding: '10px 14px',
                borderRadius: '8px',
                fontSize: '0.82rem',
                color: 'var(--console-text-secondary)',
                lineHeight: 1.45,
              }}
            >
              <strong style={{ color: 'var(--console-text-primary)' }}>Conviction Insight:</strong> Setups with Ultra High Conviction (≥90%) demonstrate strong structure alignment and higher win rates. High conviction setups deliver consistent risk-adjusted returns (R).
            </div>
          </div>
        )}

        {/* Recent Resolved Trade Outcomes (10 per page pagination) */}
        {recentOutcomes.length > 0 && (
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Recent Resolved Trade Outcomes ({recentOutcomes.length})</h2>
                <p className="console-surface-desc">Click any row to open the trade chart replay or copy its Telegram Trade ID.</p>
              </div>
              <span className="console-badge is-gold console-tabular">
                Page {outcomesPage} of {totalOutcomePages}
              </span>
            </div>
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Trade ID</th>
                    <th>Symbol &amp; Market</th>
                    <th>Strategy</th>
                    <th className="is-num">Conviction</th>
                    <th>Discovered (ET)</th>
                    <th>Entered (ET)</th>
                    <th>Exited (ET)</th>
                    <th className="is-num">Fill Time</th>
                    <th className="is-num">Duration</th>
                    <th>Outcome</th>
                    <th className="is-num">Result (R)</th>
                    <th>Chart</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedOutcomes.map((o: any) => {
                    const isWin = o.outcome_type?.includes('tp');
                    const rVal = getEffectiveRealizedR(o, includeFees);
                    const telegramId = formatTelegramTradeId({ id: o.setup_id || o.id, instrument: o.instrument });
                    const isCopied = copiedOutcomeTradeId === o.id || copiedOutcomeTradeId === o.setup_id;
                    const strategyMeta = getOutcomeStrategyMeta(o);

                    return (
                      <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => setChartReviewSetup(convertOutcomeToReviewSetup(o))}>
                        <td>
                          <span
                            className="console-table-code"
                            style={{ cursor: 'pointer', color: isCopied ? 'var(--op-green-bright)' : undefined }}
                            title={`Trade ID: ${o.setup_id || o.id}\nClick to copy Trade ID`}
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(telegramId);
                              setCopiedOutcomeTradeId(o.id);
                              setTimeout(() => setCopiedOutcomeTradeId(null), 2000);
                            }}
                          >
                            {isCopied ? 'Copied' : telegramId}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <strong>{o.instrument || 'SETUP'}</strong>
                            <span className="console-badge">{(o.market || o.setup_market || 'futures').toUpperCase()}</span>
                          </div>
                        </td>
                        <td>
                          <span className={`console-badge ${strategyMeta.badgeClass}`}>
                            {strategyMeta.label}
                          </span>
                        </td>
                        <td className="is-num text-gold">
                          <strong>{o.conviction_score || 85}%</strong>
                        </td>
                        <td className="console-tabular" style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)' }}>{formatETTime(o.time_signaled || o.created_at)}</td>
                        <td className="console-tabular text-gold" style={{ fontSize: '0.78rem' }}>{o.time_entered ? formatETTime(o.time_entered) : '--'}</td>
                        <td className="console-tabular text-green" style={{ fontSize: '0.78rem' }}>{o.time_exited ? formatETTime(o.time_exited) : '--'}</td>
                        <td className="is-num">{o.time_to_fill_min !== undefined ? `${o.time_to_fill_min}m` : '--'}</td>
                        <td className="is-num">{o.holding_duration_min !== undefined ? `${o.holding_duration_min}m` : '--'}</td>
                        <td>
                          <span className={`state-badge ${isWin ? 'committed' : 'rolled_back'}`}>
                            {(o.outcome_type || '').toUpperCase()}
                          </span>
                        </td>
                        <td className={`is-num ${rVal >= 0 ? 'text-green' : 'text-red'}`}>
                          <strong>{rVal > 0 ? '+' : ''}{rVal.toFixed(2)}R</strong>
                        </td>
                        <td>
                          <button
                            type="button"
                            className="console-btn console-btn-sm"
                            onClick={(e) => {
                              e.stopPropagation();
                              setChartReviewSetup(convertOutcomeToReviewSetup(o));
                            }}
                          >
                            Chart
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls */}
            {totalOutcomePages > 1 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '14px', paddingTop: '12px', borderTop: '1px solid var(--console-border)', flexWrap: 'wrap', gap: '12px' }}>
                <div className="console-tabular" style={{ fontSize: '0.8rem', color: 'var(--console-text-muted)' }}>
                  Showing {(outcomesPage - 1) * OUTCOMES_PER_PAGE + 1}–{Math.min(outcomesPage * OUTCOMES_PER_PAGE, recentOutcomes.length)} of {recentOutcomes.length} outcomes
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    disabled={outcomesPage === 1}
                    onClick={() => setOutcomesPage(prev => Math.max(1, prev - 1))}
                  >
                    Prev
                  </button>

                  {Array.from({ length: totalOutcomePages }, (_, i) => i + 1).map(p => (
                    <button
                      key={p}
                      type="button"
                      className="console-btn console-btn-sm console-tabular"
                      style={
                        p === outcomesPage
                          ? {
                              background: 'var(--admin-gold-soft)',
                              borderColor: 'var(--admin-gold-border)',
                              color: '#f4dc85',
                            }
                          : undefined
                      }
                      onClick={() => setOutcomesPage(p)}
                    >
                      {p}
                    </button>
                  ))}

                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    disabled={outcomesPage >= totalOutcomePages}
                    onClick={() => setOutcomesPage(prev => Math.min(totalOutcomePages, prev + 1))}
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
          </>
        )}
        </>
        )}

        {/* TAB 4: System Health, Maintenance, Circuit Breaker & Run History */}
        {adminTab === 'history' && (
          <>
            {/* Automated System Health Diagnostics (Single Authoritative Location) */}
            <div className="console-surface">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <h2 className="console-surface-title" style={{ color: systemHealth?.heroStatus === 'critical' ? '#fca5a5' : systemHealth?.heroStatus === 'warning' ? '#fcd34d' : '#34d399' }}>
                    System Health Diagnostics
                  </h2>
                  <span className={`console-status-chip ${systemHealth?.heroStatus === 'critical' ? 'is-error' : systemHealth?.heroStatus === 'warning' ? 'is-warn' : 'is-ok'}`}>
                    <span className="console-status-dot" aria-hidden="true" />
                    <span>{systemHealth?.heroStatus === 'critical' ? 'Critical' : systemHealth?.heroStatus === 'warning' ? 'Standby' : 'All Systems Go'}</span>
                  </span>
                  <span style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)' }}>
                    Checks every 15m · Last: {systemHealth?.lastCheckedAt ? new Date(systemHealth.lastCheckedAt).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }) + ' ET' : 'Just now'}
                  </span>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    onClick={handleRunManualHealthCheck}
                    disabled={isHealthChecking}
                  >
                    <ConsoleIcon name="refresh" size={13} />
                    <span>{isHealthChecking ? 'Checking...' : 'Run Check'}</span>
                  </button>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    onClick={() => setIsHealthPanelExpanded(!isHealthPanelExpanded)}
                  >
                    {isHealthPanelExpanded ? 'Hide Subsystems' : 'Inspect Subsystems'}
                  </button>
                </div>
              </div>

              {isHealthPanelExpanded && (
                <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid var(--console-border)' }}>
                  <p style={{ margin: '0 0 12px', fontSize: '0.84rem', color: 'var(--console-text-secondary)' }}>
                    {systemHealth?.simpleSummary || 'All 5 core engine subsystems (Database, Live Prices, Session Scheduler, Live Feed Stream, and Support Inbox) are healthy.'}
                  </p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                    {(systemHealth?.subsystems || []).map((sub: any) => (
                      <div key={sub.id} style={{ background: 'var(--console-surface-2)', border: '1px solid var(--console-border)', borderRadius: '8px', padding: '10px 12px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
                            {sub.name}
                          </span>
                          <span className="console-tabular" style={{ fontSize: '0.72rem', fontWeight: 800, color: sub.status === 'healthy' ? '#34d399' : sub.status === 'warning' ? '#fcd34d' : '#fca5a5' }}>
                            {sub.status === 'healthy' ? 'OK' : sub.status.toUpperCase()}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)', lineHeight: 1.35 }}>
                          {sub.plainEnglishStatus}
                        </div>
                        <div className="console-tabular" style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', marginTop: '6px' }}>
                          Latency: {sub.latencyMs}ms
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Long-Term System Uptime & 30-Day Run Retention Card */}
            {(() => {
              const rawRoot = systemUptime?.uptime || systemUptime?.summary || systemUptime || {};
              const last30d = rawRoot.last30d || rawRoot.last30Days || {};
              const allTime = rawRoot.allTime || {};
              const uptime30d = last30d.uptimePct ?? rawRoot.uptime30dPct ?? null;
              const uptimeAllTime = allTime.uptimePct ?? rawRoot.uptimeAllTimePct ?? null;
              const healthyHours = last30d.healthyHours ?? allTime.healthyHours ?? rawRoot.healthyHours ?? 0;
              const degradedHours =
                last30d.warningHours ??
                last30d.degradedHours ??
                allTime.warningHours ??
                rawRoot.warningHours ??
                rawRoot.degradedHours ??
                0;
              const criticalHours =
                last30d.criticalHours ??
                allTime.criticalHours ??
                rawRoot.criticalHours ??
                0;
              const runSuccessRate =
                last30d.runSuccessRatePct ??
                allTime.runSuccessRatePct ??
                rawRoot.runSuccessRatePct ??
                null;
              const totalRuns30d = last30d.totalRuns ?? rawRoot.activeRunsInWindow ?? null;
              const cbTrips =
                last30d.cbTrips ??
                allTime.cbTrips ??
                rawRoot.cbTrips ??
                rawRoot.circuitBreakerTrips ??
                0;
              const trackingSince: string | null = rawRoot.trackingSince || null;

              const rawDaily: any[] =
                rawRoot.dailyHistory ||
                systemUptime?.dailyHistory ||
                rawRoot.daily ||
                rawRoot.days ||
                [];

              const dailyByDate = new Map<string, any>();
              rawDaily.forEach((d: any) => {
                const key = String(d?.dayUtc || d?.day_utc || d?.date || d?.day || '').slice(0, 10);
                if (key) dailyByDate.set(key, d);
              });

              const thirtyDaySlots = Array.from({ length: 30 }, (_, idx) => {
                const nowUtc = new Date();
                const dt = new Date(
                  Date.UTC(nowUtc.getUTCFullYear(), nowUtc.getUTCMonth(), nowUtc.getUTCDate() - (29 - idx))
                );
                const dateStr = dt.toISOString().slice(0, 10);
                const entry = dailyByDate.get(dateStr);
                if (!entry || entry.status === 'no_data') {
                  return {
                    dateStr,
                    tone: 'is-nodata',
                    tooltip: `${dateStr}: No telemetry recorded`,
                  };
                }
                const dayUptime = entry.uptimePct ?? entry.uptime_pct ?? entry.uptime ?? null;
                const failedRuns = entry.failedRuns ?? entry.failed_runs ?? 0;
                const totalRuns = entry.totalRuns ?? entry.total_runs ?? 0;
                const rawStatus = String(entry.status || '').toLowerCase();
                let tone = 'is-healthy';
                if (
                  rawStatus === 'critical' ||
                  rawStatus === 'down' ||
                  (typeof dayUptime === 'number' && dayUptime < 95)
                ) {
                  tone = 'is-critical';
                } else if (
                  rawStatus === 'degraded' ||
                  rawStatus === 'warning' ||
                  failedRuns > 0 ||
                  (typeof dayUptime === 'number' && dayUptime < 99.5)
                ) {
                  tone = 'is-degraded';
                }
                const pctStr = typeof dayUptime === 'number' ? `${dayUptime.toFixed(1)}% uptime` : 'Operational';
                const runsStr =
                  totalRuns > 0
                    ? ` · ${failedRuns} failed / ${totalRuns} runs`
                    : failedRuns > 0
                    ? ` · ${failedRuns} failed runs`
                    : '';
                const errStr = entry.lastError ? ` · Last error: ${entry.lastError}` : '';
                return {
                  dateStr,
                  tone,
                  tooltip: `${dateStr}: ${pctStr}${runsStr}${errStr}`,
                };
              });

              const formatPct = (val: number | null) =>
                typeof val === 'number' && Number.isFinite(val) ? `${val.toFixed(2)}%` : '—';

              return (
                <div className="console-surface">
                  <div className="console-surface-header">
                    <div>
                      <h2 className="console-surface-title">Long-Term System Uptime &amp; Reliability</h2>
                      <p className="console-surface-desc">
                        Rolling 30-day availability telemetry, all-time uptime, run completion rate, and circuit breaker stability
                        {trackingSince ? ` (tracking since ${trackingSince})` : ''}.
                      </p>
                    </div>
                    <button
                      type="button"
                      className="console-btn console-btn-sm"
                      onClick={fetchSystemUptime}
                      disabled={loadingUptime}
                    >
                      <ConsoleIcon name="refresh" size={13} />
                      <span>{loadingUptime ? 'Refreshing...' : 'Refresh Uptime'}</span>
                    </button>
                  </div>

                  <div className="console-uptime-kpis">
                    <div className="console-uptime-kpi">
                      <span className="console-uptime-kpi-label">30-Day Uptime</span>
                      <span
                        className="console-uptime-kpi-value"
                        style={{
                          color:
                            typeof uptime30d === 'number'
                              ? uptime30d >= 99
                                ? 'var(--op-green-bright)'
                                : uptime30d >= 95
                                ? 'var(--op-amber-soft)'
                                : 'var(--op-red-soft)'
                              : 'var(--console-text-primary)',
                        }}
                      >
                        {formatPct(uptime30d)}
                      </span>
                      <span className="console-uptime-kpi-sub">Rolling 30d window</span>
                    </div>

                    <div className="console-uptime-kpi">
                      <span className="console-uptime-kpi-label">All-Time Uptime</span>
                      <span className="console-uptime-kpi-value" style={{ color: 'var(--op-cyan)' }}>
                        {formatPct(uptimeAllTime)}
                      </span>
                      <span className="console-uptime-kpi-sub">
                        {rawRoot.totalTrackedDays ? `${rawRoot.totalTrackedDays} tracked days` : 'Cumulative reliability'}
                      </span>
                    </div>

                    <div className="console-uptime-kpi">
                      <span className="console-uptime-kpi-label">Healthy vs Degraded / Critical</span>
                      <span className="console-uptime-kpi-value">
                        <span style={{ color: 'var(--op-green-bright)' }}>{healthyHours}h</span>
                        <span style={{ color: 'var(--console-text-muted)', fontSize: '0.95rem' }}> / </span>
                        <span style={{ color: degradedHours > 0 ? 'var(--op-amber-soft)' : 'var(--console-text-secondary)' }}>{degradedHours}h</span>
                        <span style={{ color: 'var(--console-text-muted)', fontSize: '0.95rem' }}> / </span>
                        <span style={{ color: criticalHours > 0 ? 'var(--op-red-soft)' : 'var(--console-text-secondary)' }}>{criticalHours}h</span>
                      </span>
                      <span className="console-uptime-kpi-sub">Healthy · Degraded · Critical</span>
                    </div>

                    <div className="console-uptime-kpi">
                      <span className="console-uptime-kpi-label">Run Success Rate</span>
                      <span className="console-uptime-kpi-value" style={{ color: 'var(--admin-gold)' }}>
                        {formatPct(runSuccessRate)}
                      </span>
                      <span className="console-uptime-kpi-sub">
                        {totalRuns30d !== null ? `${totalRuns30d} runs in 30d window` : 'Publish cycle completion'}
                      </span>
                    </div>

                    <div className="console-uptime-kpi">
                      <span className="console-uptime-kpi-label">Circuit Breaker Trips</span>
                      <span
                        className="console-uptime-kpi-value"
                        style={{ color: cbTrips > 0 ? 'var(--op-red-soft)' : 'var(--op-green-bright)' }}
                      >
                        {cbTrips}
                      </span>
                      <span className="console-uptime-kpi-sub">Threshold: {cbThreshold} failures</span>
                    </div>
                  </div>

                  <div className="console-uptime-bar-wrap">
                    <div className="console-uptime-bar-header">
                      <span className="console-uptime-bar-title">30-Day Daily Availability Timeline</span>
                      <div className="console-uptime-legend">
                        <span className="console-uptime-legend-item">
                          <span className="console-uptime-legend-dot is-healthy" />
                          <span>Healthy</span>
                        </span>
                        <span className="console-uptime-legend-item">
                          <span className="console-uptime-legend-dot is-degraded" />
                          <span>Degraded</span>
                        </span>
                        <span className="console-uptime-legend-item">
                          <span className="console-uptime-legend-dot is-critical" />
                          <span>Critical</span>
                        </span>
                        <span className="console-uptime-legend-item">
                          <span className="console-uptime-legend-dot is-nodata" />
                          <span>No Data</span>
                        </span>
                      </div>
                    </div>

                    <div className="console-uptime-bar" role="img" aria-label="30-day daily uptime status bar">
                      {thirtyDaySlots.map((slot) => (
                        <div
                          key={slot.dateStr}
                          className={`console-uptime-pill ${slot.tone}`}
                          title={slot.tooltip}
                        />
                      ))}
                    </div>

                    <div className="console-uptime-axis">
                      <span>30 days ago ({thirtyDaySlots[0]?.dateStr})</span>
                      <span>Today ({thirtyDaySlots[thirtyDaySlots.length - 1]?.dateStr})</span>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Maintenance Mode + Circuit Breaker */}
            <MaintenanceControlCard />

            <div className="console-grid-2">
              <div className="console-surface">
                <div className="console-surface-header">
                  <div>
                    <h2 className="console-surface-title">Circuit Breaker Safety</h2>
                    <p className="console-surface-desc">Safety mechanism for repeated strategy failures.</p>
                  </div>
                </div>
                <div className={`cb-status-large ${status.status === 'ok' ? 'ok' : 'tripped'}`}>
                  <div className="cb-icon">{status.status === 'ok' ? 'OK' : '!'}</div>
                  <div className="cb-info">
                    <h3>{status.status === 'ok' ? 'System OK' : 'Tripped'}</h3>
                    <span className="console-tabular">Failures: {status.failureCount} / {cbThreshold} threshold</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="console-btn console-btn-danger"
                  style={{ width: '100%' }}
                  onClick={resetCircuitBreaker}
                  disabled={status.status === 'ok'}
                >
                  Reset Circuit Breaker
                </button>
              </div>

              <div className="console-surface">
                <div className="console-surface-header">
                  <div>
                    <h2 className="console-surface-title">Last Scheduled Session Scan &amp; Triggers</h2>
                    <p className="console-surface-desc">Recent automated killzone execution metrics and manual trigger counts.</p>
                  </div>
                </div>
                {lastScheduled ? (
                  <>
                    <div className="analytics-stat-row">
                      <span className="stat-label">Last Session</span>
                      <span className="stat-val text-gold">{lastScheduled.killzone?.toUpperCase()}</span>
                    </div>
                    <div className="analytics-stat-row">
                      <span className="stat-label">Execution Time (ET)</span>
                      <span className="stat-val">{formatETTime(lastScheduled.run_timestamp || lastScheduled.created_at)}</span>
                    </div>
                    <div className="analytics-stat-row">
                      <span className="stat-label">Created / Invalidated / Preserved</span>
                      <span className="stat-val">
                        +{lastScheduled.setups_created || 0} / {lastScheduled.setups_invalidated || 0} / {lastScheduled.setups_preserved || 0}
                      </span>
                    </div>
                  </>
                ) : (
                  <div className="card-desc">No scheduled session scans logged yet.</div>
                )}
                <div className="analytics-stat-row" style={{ marginTop: '6px', paddingTop: '10px', borderTop: '1px solid var(--console-border)' }}>
                  <span className="stat-label">Scheduled Runs</span>
                  <span className="stat-val">{triggers?.scheduled?.totalRuns || 0} runs (+{triggers?.scheduled?.created || 0} setups)</span>
                </div>
                <div className="analytics-stat-row">
                  <span className="stat-label">Manual Triggers</span>
                  <span className="stat-val">{triggers?.manual?.totalRuns || 0} triggers (+{triggers?.manual?.created || 0} setups)</span>
                </div>
              </div>
            </div>

            {/* Recent Publish Runs */}
        {runs.length > 0 && (
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Publish Run History (Scheduled vs Manual)</h2>
                <p className="console-surface-desc">Publish Run History (Last 30 Days) — Latest discovery engine publish cycles and outcome counts.</p>
              </div>
              <button
                type="button"
                className="console-btn console-btn-sm"
                onClick={handlePruneOldRuns}
                disabled={isPruningRuns}
                title="Archive summary telemetry and prune detailed publish run rows older than 30 days"
              >
                {isPruningRuns ? 'Pruning >30d Runs...' : 'Archive & Prune >30d Runs'}
              </button>
            </div>
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Time (ET)</th>
                    <th>Killzone</th>
                    <th>Trigger Source</th>
                    <th>Mode</th>
                    <th>State</th>
                    <th className="is-num">Created</th>
                    <th className="is-num">Invalidated</th>
                    <th className="is-num">Preserved</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map(run => {
                    const runTimestamp = run.timestamp || (run as any).run_timestamp || (run as any).created_at;
                    const runMode = run.mode || (run as any).run_mode || 'live';
                    const runState = run.state || (run as any).run_state || 'committed';
                    const triggerType = (run as any).trigger_type || 'scheduled';
                    return (
                      <tr key={run.id}>
                        <td className="console-tabular" style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)' }}>{formatETTime(runTimestamp)}</td>
                        <td><strong>{run.killzone}</strong></td>
                        <td>
                          <span className={triggerType === 'manual' ? 'badge-manual' : 'badge-scheduled'}>
                            {triggerType === 'manual' ? 'Manual' : 'Scheduled'}
                          </span>
                        </td>
                        <td>
                          <span className={`mode-badge ${runMode}`}>{String(runMode).replace('_', ' ')}</span>
                        </td>
                        <td>
                          <span className={`state-badge ${runState}`}>{runState}</span>
                          {(run as any).error_detail && (
                            <span style={{ fontSize: '0.72rem', display: 'block', color: 'var(--op-red-soft)', marginTop: '4px', maxWidth: '180px', wordBreak: 'break-word' }}>
                              {(run as any).error_detail}
                            </span>
                          )}
                        </td>
                        <td className="is-num">{run.created ?? (run as any).setups_created ?? 0}</td>
                        <td className="is-num">{run.invalidated ?? (run as any).setups_invalidated ?? 0}</td>
                        <td className="is-num">{run.preserved ?? (run as any).setups_preserved ?? 0}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        </>
        )}

        {/* TAB 5: Support Command Centre */}
        {adminTab === 'support' && (
          <div className="console-surface" style={{ minHeight: '620px', display: 'flex', flexDirection: 'column' }}>
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Admin Support Command Centre</h2>
                <p className="console-surface-desc">
                  Manage upgrade requests, reply to clients, send invoices, and transfer tickets across admins. Users are notified in real time when you respond.
                </p>
              </div>
            </div>
            <div style={{ flex: 1, minHeight: 0 }}>
              <AdminSupportInbox />
            </div>
          </div>
        )}

        {rescanCandidate && rescanCurrentSetup && (
          <SignalReplaceModal
            currentSetup={rescanCurrentSetup}
            candidate={rescanCandidate}
            onClose={() => {
              setRescanCandidate(null);
              setRescanCurrentSetup(null);
            }}
            onSuccess={() => {
              setRescanCandidate(null);
              setRescanCurrentSetup(null);
              // Small delay so the DB write fully commits before we re-fetch,
              // otherwise the superseded old setup can still appear in the list.
              setTimeout(() => {
                refetchActiveSetups();
                refetchAnalytics();
              }, 800);
            }}
          />
        )}
        {chartReviewSetup && (
          <SetupChartModal
            setup={chartReviewSetup}
            onClose={() => setChartReviewSetup(null)}
          />
        )}
        {telegramResendSetup && (
          <TelegramResendModal
            setup={telegramResendSetup}
            isOpen={Boolean(telegramResendSetup)}
            onClose={() => setTelegramResendSetup(null)}
            onSuccess={() => {
              setTelegramResendSetup(null);
              refetchActiveSetups();
            }}
          />
        )}
      </main>
    </div>
  );
};
