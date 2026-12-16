import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import './AdminPanel.css';
import '../components/admin/ui/AdminDesignSystem.css';
import { AdminHeader } from '../components/admin/ui/AdminHeader';
import type { AdminTabConfig } from '../components/admin/ui/AdminHeader';
import { AdminLandingTiles } from '../components/admin/ui/AdminLandingTiles';
import { AdminCommandCenter } from '../components/admin/ui/AdminCommandCenter';
import { MetricsPanel } from '../components/MetricsPanel';
import { useAdmin, usePublishRuns, useSystemStatus, useStrategies } from '../hooks/useAdmin';
import { useAnalytics } from '../hooks/useAnalytics';
import { useSetups } from '../hooks/useSetups';
import { useAuth } from '../context/AuthContext';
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
  const { user, logout, impersonateUser, effectiveRole, isImpersonating } = useAuth();
  const navigate = useNavigate();
  const { triggerRun, triggerMannaSndScan, disableSignal, cancelUnwantedBatch, cancelRebootSignals } = useAdmin();
  const [isCancellingAll, setIsCancellingAll] = useState(false);
  const [isCancellingReboot, setIsCancellingReboot] = useState(false);

  const { runs } = usePublishRuns(15);
  const { resetCircuitBreaker, status } = useSystemStatus();
  const { strategies: dbStrategies, toggleStrategy } = useStrategies();
  const { setups: activeSetupsList, refetch: refetchActiveSetups } = useSetups();

  const [usersList, setUsersList] = useState<any[]>([]);
  const [selectedUserProfile, setSelectedUserProfile] = useState<any | null>(null);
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

  const handleAdminChangePassword = async (targetId: string, targetName: string, targetRole: string) => {
    if ((targetRole === 'admin' || targetRole === 'super_admin') && user?.role !== 'super_admin' && user?.email !== targetId) {
      alert('⛔ PERMISSION DENIED:\n\nRegular Admins CANNOT change another Admin account password.\nOnly Super Admin or the Admin themselves can change an Admin password.');
      return;
    }
    const newPass = window.prompt(`🔑 Enter NEW password for "${targetName}":`);
    if (!newPass) return;
    if (newPass.length < 4) {
      alert('⚠️ Password must be at least 4 characters long.');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/admin/users/${targetId}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newPassword: newPass,
          requesterRole: user?.role || 'admin',
          requesterEmail: user?.email
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update password');
      alert(`✅ Password for "${targetName}" updated successfully!`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleImpersonateUser = (u: any) => {
    impersonateUser({
      id: u.id,
      name: u.name,
      email: u.email,
      role: 'trader',
      tier: u.tier,
      marketAccess: u.marketAccess
    });
    navigate('/dashboard');
  };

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
  const [adminTab, setAdminTab] = useState<'overview' | 'users' | 'engine' | 'analytics' | 'history' | 'support'>(initialAdminTab);
  const [isCommandCenterOpen, setIsCommandCenterOpen] = useState(false);

  const handleSelectTab = (tab: string) => {
    setAdminTab(tab as any);
    setSearchParams({ tab }, { replace: true });
  };

  const handleCommandAction = (actionId: string) => {
    if (actionId === 'manna_scan') {
      triggerMannaSndScan();
      alert('⚡ Manna SnD Scan initiated!');
    } else if (actionId === 'scan_asia' || actionId === 'scan_london' || actionId === 'scan_ny_am' || actionId === 'scan_ny_pm') {
      triggerRun('live', 'ALL');
      alert('⚡ Live Session Scan initiated!');
    } else if (actionId === 'health_check') {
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
      : recentOutcomes.filter((o: any) => (o.strategy_id || 'manna_snd') === stratId);
    if (matching.length === 0) return Number((totalTradesCount * 0.043).toFixed(2));
    const sampleFee = matching.reduce((sum: number, o: any) => sum + estimateTradeFeeR(o), 0);
    if (totalTradesCount > matching.length) {
      return Number(((sampleFee / matching.length) * totalTradesCount).toFixed(2));
    }
    return Number(sampleFee.toFixed(2));
  };
  const convictionPerformance = analytics?.convictionPerformance;
  const totalOutcomePages = Math.ceil(recentOutcomes.length / OUTCOMES_PER_PAGE) || 1;
  const paginatedOutcomes = recentOutcomes.slice((outcomesPage - 1) * OUTCOMES_PER_PAGE, outcomesPage * OUTCOMES_PER_PAGE);
  const lastScheduled = analytics?.lastScheduledScan;
  const triggers = analytics?.triggers;

  const adminTabsConfig: AdminTabConfig[] = [
    { id: 'overview', label: 'Mission Control', icon: '🎛️' },
    { id: 'users', label: 'User Accounts', icon: '👤', count: usersList.length, color: '#ffab00' },
    { id: 'engine', label: 'Strategy Engine & Scans', icon: '⚡', count: activeSetupsList.length, color: '#00e5ff' },
    { id: 'analytics', label: 'Conviction & Outcomes', icon: '🎯', count: recentOutcomes.length, color: '#e056fd' },
    { id: 'history', label: 'Run History & Audits', icon: '📜', count: runs.length, color: '#00e676' },
    { id: 'support', label: 'Support Centre', icon: '🎫', alertCount: supportUnreadCount, color: '#ffd700' },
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
      />

      <AdminCommandCenter
        isOpen={isCommandCenterOpen}
        onClose={() => setIsCommandCenterOpen(false)}
        currentConsole="admin"
        isSuperAdminUser={isSuperAdmin}
        onSelectTab={handleSelectTab}
        onTriggerAction={handleCommandAction}
      />

      <main className="container admin-main" style={{ maxWidth: '1540px', padding: '20px 24px' }}>
        {/* MISSION CONTROL: LANDING SECTION TILES */}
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
              circuitBreakerActive: Boolean(status?.circuitBreaker?.tripped),
              onTriggerMannaScan: () => {
                triggerMannaSndScan();
                alert('⚡ Manna SnD Scan triggered!');
              },
              onRunHealthCheck: handleRunManualHealthCheck
            }}
          />
        )}

        {/* SYSTEM MAINTENANCE & HEALTH CONTROLS (Displayed in Sub-Sections) */}
        {adminTab !== 'overview' && (
          <>
            <MaintenanceControlCard />

        {/* AUTOMATED SYSTEM HEALTH DIAGNOSTICS CARD (MINIMIZED BY DEFAULT) */}
        <div className="glass-card font-mono" style={{ padding: '14px 18px', marginBottom: '24px', borderRadius: '10px', background: 'rgba(0, 230, 118, 0.04)', border: '1px solid rgba(0, 230, 118, 0.3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: '1.05rem', fontWeight: 900, color: systemHealth?.heroStatus === 'critical' ? '#ff1744' : systemHealth?.heroStatus === 'warning' ? '#ffd700' : '#00e676', margin: 0 }}>
                🏥 AUTOMATED SYSTEM HEALTH OVERVIEW
              </h2>
              <span style={{
                fontSize: '0.75rem',
                fontWeight: 800,
                padding: '3px 8px',
                borderRadius: '4px',
                background: systemHealth?.heroStatus === 'critical' ? 'rgba(255, 23, 68, 0.2)' : systemHealth?.heroStatus === 'warning' ? 'rgba(255, 215, 0, 0.2)' : 'rgba(0, 230, 118, 0.2)',
                color: systemHealth?.heroStatus === 'critical' ? '#ff1744' : systemHealth?.heroStatus === 'warning' ? '#ffd700' : '#00e676',
                border: `1px solid ${systemHealth?.heroStatus === 'critical' ? '#ff1744' : systemHealth?.heroStatus === 'warning' ? '#ffd700' : '#00e676'}`
              }}>
                {systemHealth?.heroStatus === 'critical' ? '🔴 CRITICAL' : systemHealth?.heroStatus === 'warning' ? '🟡 STANDBY' : '🟢 ALL SYSTEMS GO'}
              </span>
              <span style={{ fontSize: '0.75rem', color: '#888' }}>
                Auto-diagnostics run every 15m (Last: {systemHealth?.lastCheckedAt ? new Date(systemHealth.lastCheckedAt).toLocaleTimeString('en-US', { timeZone: 'America/New_York' }) + ' ET' : 'Just now'})
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <button
                type="button"
                className="font-mono"
                onClick={handleRunManualHealthCheck}
                disabled={isHealthChecking}
                style={{ background: 'rgba(0, 229, 255, 0.15)', border: '1px solid #00e5ff', color: '#00e5ff', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 800 }}
              >
                {isHealthChecking ? '⏳ Checking...' : '⚡ Run Check'}
              </button>

              <button
                type="button"
                className="font-mono"
                onClick={() => setIsHealthPanelExpanded(!isHealthPanelExpanded)}
                style={{ background: 'rgba(255, 255, 255, 0.08)', border: '1px solid rgba(255, 255, 255, 0.2)', color: '#fff', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 800 }}
              >
                {isHealthPanelExpanded ? '▲ Minimize Panel' : '▼ Expand Diagnostics'}
              </button>
            </div>
          </div>

          {/* Expanded Diagnostics Details */}
          {isHealthPanelExpanded && (
            <div style={{ marginTop: '16px', paddingTop: '14px', borderTop: '1px solid rgba(255, 255, 255, 0.1)' }}>
              {/* Hero Status Banner */}
              <div style={{ background: systemHealth?.heroStatus === 'critical' ? 'rgba(255, 23, 68, 0.15)' : systemHealth?.heroStatus === 'warning' ? 'rgba(255, 215, 0, 0.15)' : 'rgba(0, 230, 118, 0.15)', borderLeft: `4px solid ${systemHealth?.heroStatus === 'critical' ? '#ff1744' : systemHealth?.heroStatus === 'warning' ? '#ffd700' : '#00e676'}`, padding: '10px 14px', borderRadius: '6px', marginBottom: '14px' }}>
                <strong style={{ fontSize: '0.9rem', color: systemHealth?.heroStatus === 'critical' ? '#ff1744' : systemHealth?.heroStatus === 'warning' ? '#ffd700' : '#00e676' }}>
                  {systemHealth?.heroBadgeText || '🟢 ALL SYSTEMS GO! Everything is running smoothly and trade signals are active.'}
                </strong>
                <div style={{ fontSize: '0.82rem', color: '#e2e8f0', marginTop: '4px' }}>
                  {systemHealth?.simpleSummary || 'All 5 core engine subsystems (Database, Live Prices, Session Scheduler, Live Feed Stream, and Support Inbox) are 100% healthy.'}
                </div>
              </div>

              {/* Subsystem Health Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px' }}>
                {(systemHealth?.subsystems || []).map((sub: any) => (
                  <div key={sub.id} style={{ background: 'rgba(255,255,255,0.02)', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '6px', padding: '10px 12px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <span style={{ fontSize: '0.82rem', fontWeight: 800, color: '#fff' }}>
                        {sub.icon} {sub.name}
                      </span>
                      <span style={{ fontSize: '0.72rem', fontWeight: 800, color: sub.status === 'healthy' ? '#00e676' : sub.status === 'warning' ? '#ffd700' : '#ff1744' }}>
                        {sub.status === 'healthy' ? 'OK' : sub.status.toUpperCase()}
                      </span>
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#ccc', lineHeight: 1.3 }}>
                      {sub.plainEnglishStatus}
                    </div>
                    <div style={{ fontSize: '0.68rem', color: '#666', marginTop: '4px' }}>
                      Latency: {sub.latencyMs}ms
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
        </>
        )}

        {/* TAB 1: User Impersonation & Account Management Desk */}
        {adminTab === 'users' && (
          <UserManagementSystem isSuperAdmin={false} adminEmail={user?.email || 'admin@mannaedge.com'} />
        )}

        {/* Rich User Profile Modal */}
        {selectedUserProfile && (
          <div className="modal-overlay font-mono" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(6,2,12,0.9)', backdropFilter: 'blur(10px)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
            <div className="glass-card" style={{ background: '#0f0620', border: '1px solid #ffab00', borderRadius: '12px', padding: '24px', maxWidth: '520px', width: '100%', color: '#fff' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h3 style={{ margin: 0, color: '#ffab00', fontSize: '1.2rem' }}>👤 Full User Profile — {selectedUserProfile.name}</h3>
                <button type="button" style={{ background: 'none', border: 'none', color: '#aaa', fontSize: '1.2rem', cursor: 'pointer' }} onClick={() => setSelectedUserProfile(null)}>✖</button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', marginBottom: '20px', fontSize: '0.85rem' }}>
                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Display Name:</span>
                  <strong style={{ fontSize: '1rem', color: '#fff' }}>{selectedUserProfile.name}</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Institutional Email:</span>
                  <strong style={{ color: '#00e5ff' }}>{selectedUserProfile.email}</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Account Privilege / Role:</span>
                  <span className="market-tag font-mono" style={{ background: selectedUserProfile.role === 'admin' ? 'rgba(255,171,0,0.2)' : 'rgba(0,229,255,0.2)', color: selectedUserProfile.role === 'admin' ? '#ffab00' : '#00e5ff' }}>
                    {(selectedUserProfile.role || 'trader').toUpperCase()}
                  </span>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Subscription Access Tier:</span>
                  <strong style={{ color: '#ffd700' }}>{(selectedUserProfile.tier || 'free').toUpperCase()}</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Preferred Market Focus:</span>
                  <strong>{selectedUserProfile.preferredMarket || 'Both'}</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Risk Limit Preference:</span>
                  <strong>{selectedUserProfile.riskLimit || '1%'}</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Signals Viewed:</span>
                  <strong>{selectedUserProfile.signalsViewed || 0} setups</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Watchlist Size:</span>
                  <strong>{selectedUserProfile.watchlistCount || 0} setups</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Date Joined / Created:</span>
                  <strong>{formatETTime(selectedUserProfile.createdAt)}</strong>
                </div>

                <div>
                  <span style={{ color: '#aaa', display: 'block' }}>Account Status:</span>
                  <strong style={{ color: selectedUserProfile.status === 'active' ? '#00e676' : '#ff1744' }}>
                    {(selectedUserProfile.status || 'active').toUpperCase()}
                  </strong>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={{ background: 'rgba(0, 229, 255, 0.15)', border: '1px solid #00e5ff', color: '#00e5ff', padding: '8px 16px', borderRadius: '4px', fontWeight: 800, cursor: 'pointer' }}
                  onClick={() => {
                    const u = selectedUserProfile;
                    handleAdminChangePassword(u.id || u.email, u.name, u.role || 'trader');
                  }}
                >
                  🔑 Change Password
                </button>
                <button
                  type="button"
                  style={{ background: 'rgba(255, 171, 0, 0.2)', border: '1px solid #ffab00', color: '#ffab00', padding: '8px 16px', borderRadius: '4px', fontWeight: 800, cursor: 'pointer' }}
                  onClick={() => {
                    const u = selectedUserProfile;
                    setSelectedUserProfile(null);
                    handleImpersonateUser(u);
                  }}
                >
                  🥸 Impersonate Account
                </button>
                <button
                  type="button"
                  style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)', color: '#ccc', padding: '8px 16px', borderRadius: '4px', cursor: 'pointer' }}
                  onClick={() => setSelectedUserProfile(null)}
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: Strategy Engine & Manual Scans */}
        {adminTab === 'engine' && (
          <>
            {/* Strategy Control Panel (Enable / Disable Strategies) */}
            <div className="admin-strategy-toggles-container glass-card font-mono" style={{ padding: '20px', marginBottom: '24px', borderRadius: '10px', background: 'var(--kdt-purple-card)', border: '1px solid var(--kdt-purple-border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
                <h2 className="section-title" style={{ fontSize: '1.1rem', fontWeight: 900, color: 'var(--kdt-gold)', margin: 0 }}>
                  ⚙️ STRATEGY ENGINE CONTROLS (ENABLE / DISABLE DISCOVERY)
                </h2>
            <span style={{ fontSize: '0.8rem', color: 'var(--kdt-white-muted)' }}>
              Disabled strategies will be automatically skipped during scheduled & manual discovery runs.
            </span>
          </div>

          <div className="strategy-toggles-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
            {dbStrategies.map(strat => (
              <div 
                key={strat.id} 
                className="strategy-toggle-card glass-card"
                style={{
                  padding: '16px',
                  borderRadius: '8px',
                  border: `1px solid ${strat.enabled ? (strat.id === 'sentinel_v2' ? '#ce93d8' : (strat.id === 'manna_snd' ? '#ffab00' : '#00e5ff')) : 'rgba(255,255,255,0.1)'}`,
                  background: strat.enabled ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.3)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}
              >
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.95rem', color: strat.enabled ? '#ffffff' : 'rgba(255,255,255,0.4)', marginBottom: '4px' }}>
                    {strat.name} ({strat.id})
                  </div>
                  <div style={{ fontSize: '0.75rem', color: strat.enabled ? '#00e5ff' : '#ff1744' }}>
                    ● STATUS: {strat.enabled ? 'ONLINE & SCANNING' : 'OFFLINE (DISABLED BY ADMIN)'}
                  </div>
                </div>

                <button
                  className="font-mono"
                  onClick={() => handleToggleStrategy(strat.id, strat.enabled)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: '6px',
                    border: 'none',
                    fontWeight: 900,
                    cursor: 'pointer',
                    background: strat.enabled ? '#ff1744' : '#00e5ff',
                    color: strat.enabled ? '#ffffff' : '#090314',
                    boxShadow: '0 2px 8px rgba(0,0,0,0.3)'
                  }}
                >
                  {strat.enabled ? '🛑 Turn OFF' : '⚡ Turn ON'}
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Dedicated Manual Scans Section for Manna SnD */}
        {isSuperAdmin && (
          <div className="glass-card font-mono" style={{ padding: '22px', marginBottom: '24px', borderRadius: '10px', background: 'rgba(255, 215, 0, 0.04)', border: '1px solid rgba(255, 215, 0, 0.35)', boxShadow: '0 4px 20px rgba(0,0,0,0.3)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '10px' }}>
              <div>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 900, color: '#ffd700', margin: '0 0 4px 0', letterSpacing: '0.5px' }}>
                  🟡 MANNA SND MANUAL SCAN CONTROLS
                </h2>
                <span style={{ fontSize: '0.82rem', color: '#e0e0e0' }}>
                  Trigger instant multi-timeframe Supply &amp; Demand discovery across designated market scopes. Restricted strictly to Super Admin.
                </span>
              </div>
              <span style={{ fontSize: '0.72rem', background: 'rgba(255, 215, 0, 0.15)', border: '1px solid #ffd700', color: '#ffd700', padding: '4px 10px', borderRadius: '4px', fontWeight: 800 }}>
                👑 SUPER ADMIN ONLY
              </span>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '14px' }}>
              {/* Button 1: All Assets */}
              <button
                type="button"
                className="font-mono"
                style={{
                  background: isTriggering ? '#ffab00' : 'linear-gradient(135deg, #ffd700 0%, #ffab00 100%)',
                  color: '#000',
                  border: 'none',
                  padding: '14px 18px',
                  borderRadius: '8px',
                  fontWeight: 900,
                  fontSize: '0.86rem',
                  cursor: isTriggering ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '4px',
                  boxShadow: '0 0 16px rgba(255, 215, 0, 0.4)',
                  transition: 'all 0.2s ease'
                }}
                onClick={() => handleMannaSndQuickScan('both')}
                disabled={isTriggering}
                title="Scan all Forex and CME Futures assets for Manna SnD setups"
              >
                <span style={{ fontSize: '0.92rem' }}>
                  {isTriggering ? '⏳ SCANNING ALL ASSETS...' : '🌐 SCAN ALL ASSETS (MANNA SND)'}
                </span>
                <span style={{ fontSize: '0.7rem', opacity: 0.85, fontWeight: 700 }}>
                  Forex Pairs + CME Futures
                </span>
              </button>

              {/* Button 2: Forex Only */}
              <button
                type="button"
                className="font-mono"
                style={{
                  background: isTriggering ? 'rgba(255, 215, 0, 0.1)' : 'rgba(255, 215, 0, 0.12)',
                  color: '#ffd700',
                  border: '1.5px solid #ffd700',
                  padding: '14px 18px',
                  borderRadius: '8px',
                  fontWeight: 900,
                  fontSize: '0.86rem',
                  cursor: isTriggering ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '4px',
                  boxShadow: '0 0 12px rgba(255, 215, 0, 0.2)',
                  transition: 'all 0.2s ease'
                }}
                onClick={() => handleMannaSndQuickScan('forex')}
                disabled={isTriggering}
                title="Scan Forex pairs only for Manna SnD setups"
              >
                <span style={{ fontSize: '0.92rem' }}>
                  {isTriggering ? '⏳ SCANNING FOREX...' : '💱 SCAN FOREX ONLY (MANNA SND)'}
                </span>
                <span style={{ fontSize: '0.7rem', opacity: 0.85, fontWeight: 700 }}>
                  FX Currency Pairs
                </span>
              </button>

              {/* Button 3: Futures Only */}
              <button
                type="button"
                className="font-mono"
                style={{
                  background: isTriggering ? 'rgba(255, 215, 0, 0.1)' : 'rgba(255, 215, 0, 0.12)',
                  color: '#ffd700',
                  border: '1.5px solid #ffd700',
                  padding: '14px 18px',
                  borderRadius: '8px',
                  fontWeight: 900,
                  fontSize: '0.86rem',
                  cursor: isTriggering ? 'not-allowed' : 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: '4px',
                  boxShadow: '0 0 12px rgba(255, 215, 0, 0.2)',
                  transition: 'all 0.2s ease'
                }}
                onClick={() => handleMannaSndQuickScan('futures')}
                disabled={isTriggering}
                title="Scan CME Futures contracts only for Manna SnD setups"
              >
                <span style={{ fontSize: '0.92rem' }}>
                  {isTriggering ? '⏳ SCANNING FUTURES...' : '📊 SCAN FUTURES ONLY (MANNA SND)'}
                </span>
                <span style={{ fontSize: '0.7rem', opacity: 0.85, fontWeight: 700 }}>
                  CME Futures Contracts
                </span>
              </button>
            </div>
          </div>
        )}

        {/* Custom Discovery Controls Grid */}
        <div className="admin-grid" style={{ marginBottom: '24px' }}>
          <div className="admin-card glass-card trigger-card">
            <h2>Trigger Custom Manual Discovery Run</h2>
            <p className="card-desc">Manually trigger the Discovery Engine with custom mode and strategy parameters.</p>
            
            <div className="form-group">
              <label>Run Mode</label>
              <select value={mode} onChange={e => setMode(e.target.value as any)}>
                <option value="dry_run">Dry Run (No execution)</option>
                <option value="live">Live (Execute actions)</option>
              </select>
            </div>
            
            <div className="form-group">
              <label>Market Scope</label>
              <select value={market} onChange={e => setMarket(e.target.value as any)}>
                <option value="ALL">All Markets</option>
                <option value="FUTURES">Futures Only</option>
                <option value="FOREX">Forex Only</option>
              </select>
            </div>

            <div className="form-group">
              <label>Strategy Scope</label>
              <select value={triggerStrategy} onChange={e => setTriggerStrategy(e.target.value as any)}>
                <option value="all">⚡ All Strategies</option>
                {dbStrategies.map(strat => (
                  <option key={strat.id} value={strat.id}>
                    {strat.id === 'sentinel_v2' ? '🟣' : '🟡'} {strat.name} Strategy Only
                  </option>
                ))}
              </select>
            </div>
            
            <button 
              className={`btn-trigger ${isTriggering ? 'loading' : ''}`}
              onClick={handleTrigger}
              disabled={isTriggering}
            >
              {isTriggering ? 'Triggering...' : '▶ TRIGGER MANUAL RUN'}
            </button>
          </div>

          <div className="admin-card glass-card cb-card">
            <h2>Circuit Breaker Safety</h2>
            <p className="card-desc">Safety mechanism for repeated strategy failures.</p>
            
            <div className={`cb-status-large ${status.status === 'ok' ? 'ok' : 'tripped'}`}>
              <div className="cb-icon">{status.status === 'ok' ? '✅' : '🚨'}</div>
              <div className="cb-info">
                <h3>{status.status === 'ok' ? 'System OK' : 'TRIPPED'}</h3>
                <span>Failures: {status.failureCount} / 5 threshold</span>
              </div>
            </div>
            
            <button 
              className="btn-reset-cb" 
              onClick={resetCircuitBreaker}
              disabled={status.status === 'ok'}
            >
              RESET CIRCUIT BREAKER
            </button>
          </div>
        </div>

        {/* Danger Zone: Delete All Signals Control Desk */}
        <div className="glass-card font-mono" style={{ padding: '20px', marginBottom: '24px', borderRadius: '10px', background: 'rgba(255, 23, 68, 0.08)', border: '1px solid rgba(255, 23, 68, 0.4)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
            <div>
              <h2 style={{ fontSize: '1.1rem', fontWeight: 900, color: '#ff1744', margin: '0 0 4px 0' }}>
                🗑️ DANGER ZONE: DELETE SIGNALS
              </h2>
              <span style={{ fontSize: '0.8rem', color: '#ffcdd2' }}>
                Permanently purge active, pending, or historical signal records from the database.
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap' }}>
              <select
                value={deleteSignalsScope}
                onChange={e => setDeleteSignalsScope(e.target.value as any)}
                style={{
                  background: '#090314',
                  border: '1px solid rgba(255, 23, 68, 0.5)',
                  color: '#fff',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  fontSize: '0.85rem'
                }}
              >
                <option value="all">🔥 Delete ALL Signals &amp; History</option>
                <option value="pending_only">⚡ Delete Active &amp; Pending Signals Only</option>
              </select>

              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem', color: '#ff4081', fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={confirmDeleteSignals}
                  onChange={e => setConfirmDeleteSignals(e.target.checked)}
                  style={{ accentColor: '#ff1744', width: '18px', height: '18px', cursor: 'pointer' }}
                />
                Confirm Deletion
              </label>

              <button
                type="button"
                className="font-mono"
                onClick={handleDeleteAllSignals}
                disabled={!confirmDeleteSignals || isDeletingSignals}
                style={{
                  background: confirmDeleteSignals ? '#ff1744' : 'rgba(255, 23, 68, 0.2)',
                  border: '1px solid #ff1744',
                  color: confirmDeleteSignals ? '#ffffff' : 'rgba(255, 255, 255, 0.4)',
                  padding: '9px 18px',
                  borderRadius: '6px',
                  fontWeight: 900,
                  cursor: confirmDeleteSignals ? 'pointer' : 'not-allowed',
                  fontSize: '0.85rem',
                  boxShadow: confirmDeleteSignals ? '0 0 12px rgba(255, 23, 68, 0.5)' : 'none',
                  transition: 'all 0.2s ease'
                }}
              >
                {isDeletingSignals ? '⏳ DELETING...' : '🗑️ DELETE SIGNALS'}
              </button>
            </div>
          </div>
        </div>

        {/* Active Signals Control Desk (Manual Signal Invalidation) */}
        <div className="admin-signal-control-desk glass-card font-mono" style={{ padding: '20px', marginBottom: '24px', borderRadius: '10px', background: 'var(--kdt-purple-card)', border: '1px solid var(--kdt-purple-border)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '16px' }}>
            <div>
              <h2 className="section-title" style={{ fontSize: '1.1rem', fontWeight: 900, color: 'var(--kdt-gold)', margin: 0 }}>
                📡 ACTIVE SIGNALS CONTROL DESK ({activeSetupsList.length} ACTIVE)
              </h2>
              <span style={{ fontSize: '0.8rem', color: 'var(--kdt-white-muted)' }}>
                Manually disable or invalidate active signals across Futures & Forex.
              </span>
            </div>
            {activeSetupsList.some((s: any) => (s.signal_state || s.state || '').toLowerCase() === 'awaiting_entry') && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <button
                  className="font-mono"
                  style={{
                    background: 'linear-gradient(135deg, rgba(0, 229, 255, 0.25) 0%, rgba(124, 77, 255, 0.4) 100%)',
                    border: '1px solid #00e5ff',
                    color: '#ffffff',
                    padding: '6px 14px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontWeight: 900,
                    fontSize: '0.78rem',
                    boxShadow: '0 2px 10px rgba(0, 229, 255, 0.3)',
                    transition: 'all 0.2s ease'
                  }}
                  onClick={handleCancelRebootSignals}
                  disabled={isCancellingReboot || isCancellingAll}
                  title="Cancels only setups generated during the recent reboot rescan while preserving earlier legitimate signals"
                >
                  {isCancellingReboot ? '⏳ CANCELLING REBOOT SIGNALS...' : '⛔ CANCEL REBOOT SIGNALS ONLY (TELEGRAM CANCEL)'}
                </button>
                <button
                  className="font-mono"
                  style={{
                    background: 'linear-gradient(135deg, rgba(255, 23, 68, 0.3) 0%, rgba(183, 28, 28, 0.5) 100%)',
                    border: '1px solid #ff1744',
                    color: '#ffffff',
                    padding: '6px 14px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    fontWeight: 900,
                    fontSize: '0.78rem',
                    boxShadow: '0 2px 10px rgba(255, 23, 68, 0.3)',
                    transition: 'all 0.2s ease'
                  }}
                  onClick={handleCancelAllUnwanted}
                  disabled={isCancellingAll || isCancellingReboot}
                >
                  {isCancellingAll ? '⏳ CANCELLING ALL...' : '⛔ CANCEL ALL PENDING SIGNALS'}
                </button>
              </div>
            )}
          </div>


          {activeSetupsList.length > 0 ? (
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Symbol & Market</th>
                    <th>Strategy</th>
                    <th>Bias</th>
                    <th>Created Time</th>
                    <th>Entry Zone</th>
                    <th>Stop Loss</th>
                    <th>TP1 / TP2</th>
                    <th>State</th>
                    <th>Action</th>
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
                          <strong>{setup.instrument}</strong>{' '}
                          <span className="market-tag">{(setup.market || 'futures').toUpperCase()}</span>
                        </td>
                        <td>
                          <span className={`strat-badge badge-${setup.strategy_id || 'manna_basic'}`}>
                            {stratName}
                          </span>
                        </td>
                        <td>
                          <span className={isLong ? 'text-green' : 'text-red'}>
                            {isLong ? '▲ LONG' : '▼ SHORT'}
                          </span>
                        </td>
                        <td style={{ fontSize: '0.78rem', color: 'var(--kdt-white-muted)' }}>
                          <div>{createdTimeStr}</div>
                          {setup.created_by_run && (
                            <div style={{ fontSize: '0.65rem', opacity: 0.6 }}>{setup.created_by_run.substring(0, 16)}</div>
                          )}
                        </td>
                        <td>{setup.entry_zone_mid || setup.entryMin}</td>
                        <td className="text-red">{setup.stop || setup.levels?.stopLoss}</td>
                        <td className="text-green">
                          {setup.tp1 || setup.levels?.takeProfit1} / {setup.tp2 || setup.levels?.takeProfit2 || '--'}
                        </td>
                        <td>
                          <span className="state-badge committed">
                            {(setup.signal_state || setup.state || 'active').toUpperCase()}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                            {(setup.signal_state || setup.state || '').toLowerCase() === 'awaiting_entry' && (
                              <button
                                className="font-mono"
                                style={{
                                  background: 'rgba(0, 229, 255, 0.15)',
                                  border: '1px solid #00e5ff',
                                  color: '#00e5ff',
                                  padding: '4px 10px',
                                  borderRadius: '4px',
                                  cursor: 'pointer',
                                  fontWeight: 800,
                                  fontSize: '0.75rem'
                                }}
                                onClick={() => handleAdminSingleRescan(setup)}
                                disabled={rescanningId === setup.id}
                                title="Run single-asset rescan for this pending signal"
                              >
                                {rescanningId === setup.id ? '⏳ Scanning...' : '🔍 Rescan & Replace'}
                              </button>
                            )}
                            <button
                              className="btn-disable-signal font-mono"
                              style={{
                                background: 'rgba(255, 23, 68, 0.2)',
                                border: '1px solid #ff1744',
                                color: '#ff1744',
                                padding: '4px 10px',
                                borderRadius: '4px',
                                cursor: 'pointer',
                                fontWeight: 800,
                                fontSize: '0.75rem'
                              }}
                              onClick={() => {
                                const confirmed = window.confirm(`⚠️ CONFIRMATION REQUIRED:\n\nAre you sure you want to disable and invalidate the signal for ${setup.instrument}? This will dispatch a Telegram CANCEL notice and remove it from client cards.`);
                                if (confirmed) {
                                  handleDisableSignal(setup.id, setup.market);
                                }
                              }}
                              disabled={isDisabling}
                            >
                              {isDisabling ? 'Disabling...' : '⛔ DISABLE SIGNAL'}
                            </button>
                            {isSuperAdmin && (
                              <button
                                className="font-mono"
                                style={{
                                  background: 'rgba(41, 182, 246, 0.18)',
                                  border: '1px solid #29b6f6',
                                  color: '#29b6f6',
                                  padding: '4px 10px',
                                  borderRadius: '4px',
                                  cursor: 'pointer',
                                  fontWeight: 800,
                                  fontSize: '0.75rem'
                                }}
                                onClick={() => setTelegramResendSetup(setup)}
                                title="Super Admin: Resend signal to Telegram (with Trade ID reassignment option)"
                              >
                                📲 Resend TG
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

            <div style={{ color: 'var(--kdt-white-muted)', padding: '16px 0' }}>
              No active signals currently open in the database.
            </div>
          )}
        </div>
        </>
        )}

        {/* TAB 3: Conviction & Trade Analytics */}
        {adminTab === 'analytics' && (
          <>
            {/* Strategy Filter Tabs */}
            <div className="strategy-filter-tabs glass-card font-mono">
              <span className="filter-title">STRATEGY ANALYTICS FILTER:</span>
              <button 
                className={`strat-tab ${strategyFilter === 'all' ? 'active' : ''}`}
                onClick={() => setStrategyFilter('all')}
              >
                ⚡ All Strategies
              </button>
              {dbStrategies.map(strat => (
                <button 
                  key={strat.id}
                  className={`strat-tab ${strat.id === 'sentinel_v2' ? 'strat-basic' : 'strat-snd'} ${strategyFilter === strat.id ? 'active' : ''}`}
                  onClick={() => setStrategyFilter(strat.id as any)}
                >
                  {strat.id === 'sentinel_v2' ? '🟣' : '🟡'} {strat.name}
                </button>
              ))}
            </div>

        {isSuperAdmin && (
          <div
            className="glass-card font-mono"
            style={{
              margin: '12px 0',
              padding: '12px 16px',
              borderRadius: '10px',
              border: '1px solid rgba(56, 189, 248, 0.28)',
              background: 'rgba(15, 23, 42, 0.6)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '12px'
            }}
          >
            <div>
              <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#e2e8f0' }}>
                🔒 Who Can See the Performance Calendar?
              </div>
              <div style={{ fontSize: '0.73rem', color: '#94a3b8', marginTop: '2px' }}>
                Right now only Super Admin sees the full calendar. When you turn it ON for Admins or Clients, they only see a simple summary—never your internal filters or Best-Case simulator.
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={savingCalendarVis}
                onClick={() => updateCalendarVisibility({ admins: !calendarVisibility.admins })}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: `1px solid ${calendarVisibility.admins ? 'rgba(16,185,129,0.65)' : 'rgba(255,255,255,0.2)'}`,
                  background: calendarVisibility.admins ? 'rgba(16,185,129,0.2)' : 'rgba(0,0,0,0.35)',
                  color: calendarVisibility.admins ? '#6ee7b7' : '#cbd5e1'
                }}
              >
                Admins Calendar: {calendarVisibility.admins ? 'ON (Simple View)' : 'OFF'}
              </button>
              <button
                type="button"
                disabled={savingCalendarVis}
                onClick={() => updateCalendarVisibility({ clients: !calendarVisibility.clients })}
                style={{
                  padding: '6px 12px',
                  borderRadius: '8px',
                  fontSize: '0.75rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                  border: `1px solid ${calendarVisibility.clients ? 'rgba(16,185,129,0.65)' : 'rgba(255,255,255,0.2)'}`,
                  background: calendarVisibility.clients ? 'rgba(16,185,129,0.2)' : 'rgba(0,0,0,0.35)',
                  color: calendarVisibility.clients ? '#6ee7b7' : '#cbd5e1'
                }}
              >
                Clients Calendar: {calendarVisibility.clients ? 'ON (Simple View)' : 'OFF'}
              </button>
            </div>
          </div>
        )}

        {(isSuperAdmin || calendarVisibility.admins) && (
          <ExpandableCalendar
            outcomes={recentOutcomes}
            mtfOutcomes={analytics?.mtfOutcomes || []}
            strategyFilter={strategyFilter}
            enableStyleToggle={true}
            includeFees={includeFees}
            onToggleFees={toggleFees}
            viewerMode={isSuperAdmin ? 'super_admin' : 'compact'}
          />
        )}

        <MetricsPanel />

        {canAccessConfluenceAnalytics && (
          <div style={{ margin: '18px 0' }}>
            <ConfluencePerformanceTracker />
          </div>
        )}

        {/* Strategy Performance Matrix Comparison Cards */}
        <div className="strategy-matrix-container font-mono">
          <div className="matrix-section-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h2 className="section-title">⚡ STRATEGY PERFORMANCE MATRIX</h2>
              <span className="matrix-subtitle">Real-time institutional performance metrics &amp; strategy breakdown (80/20 scale-out R)</span>
            </div>
            <button
              type="button"
              onClick={toggleFees}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: `1px solid ${includeFees ? 'rgba(245,158,11,0.7)' : 'rgba(255,255,255,0.18)'}`,
                background: includeFees ? 'rgba(245,158,11,0.2)' : 'rgba(0,0,0,0.35)',
                color: includeFees ? '#fbbf24' : 'rgba(255,255,255,0.75)',
                fontSize: '0.75rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
              title="Toggle estimated broker round-turn fees & commissions on/off"
            >
              💸 Fees: {includeFees ? 'ON (Net of Fees)' : 'OFF (Gross R)'}
            </button>
          </div>

          <div className="strategy-cards-grid font-mono">
            {analytics?.collective && (
              <div className="strategy-card glass-card strat-border-collective" style={{ borderColor: 'rgba(0, 229, 255, 0.4)', background: 'rgba(0, 229, 255, 0.03)' }}>
                <div className="strat-card-header">
                  <div className="strat-title-group">
                    <span className="strat-icon">🌐</span>
                    <span className="strat-badge" style={{ color: '#00e5ff', fontWeight: 800 }}>COLLECTIVE (ALL STRATEGIES)</span>
                  </div>
                  <span className="strat-tier-tag" style={{ borderColor: 'rgba(0, 229, 255, 0.6)', color: '#00e5ff', background: 'rgba(0, 229, 255, 0.1)' }}>PORTFOLIO WIDE</span>
                </div>

                <div className="strat-counters-grid">
                  <div className="strat-counter-box">
                    <span className="counter-label">TOTAL SIGNALS</span>
                    <span className="counter-value">{analytics.collective.totalSignals}</span>
                  </div>
                  <div className="strat-counter-box active-box">
                    <span className="counter-label">ACTIVE</span>
                    <span className="counter-value text-gold">{analytics.collective.activeSignals}</span>
                  </div>
                  <div className="strat-counter-box">
                    <span className="counter-label">RESOLVED</span>
                    <span className="counter-value">{analytics.collective.resolvedSignals}</span>
                  </div>
                </div>

                <div className="strat-details-list">
                  <div className="strat-metric-row">
                    <span className="row-label">Win Rate:</span>
                    <div className="row-value-group">
                      <span className="stat-pill win-rate-pill">{analytics.collective.winRate}%</span>
                      <span className="stat-subtext">({analytics.collective.wins}W • {analytics.collective.losses}L • {analytics.collective.breakevens || 0}BE)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Runner Positions:</span>
                    <div className="row-value-group">
                      <span className="stat-pill runner-pill">{analytics.collective.runnerCount || 0} Runners</span>
                      <span className="stat-subtext">({analytics.collective.runnerRealizedR && analytics.collective.runnerRealizedR > 0 ? '+' : ''}{analytics.collective.runnerRealizedR || 0}R)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Target Hits:</span>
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
                          {includeFees ? `NET REALIZED RETURN (-${colFeeR}R FEES)` : 'NET REALIZED RETURN (GROSS)'}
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
              <div key={strat.id} className={`strategy-card glass-card strat-border-${strat.id}`}>
                <div className="strat-card-header">
                  <div className="strat-title-group">
                    <span className="strat-icon">{strat.id === 'sentinel_v2' ? '🎯' : '📊'}</span>
                    <span className={`strat-badge badge-${strat.id}`}>{strat.name}</span>
                  </div>
                  <span className="strat-tier-tag">{strat.tier.toUpperCase()} TIER</span>
                </div>

                <div className="strat-counters-grid">
                  <div className="strat-counter-box">
                    <span className="counter-label">TOTAL SIGNALS</span>
                    <span className="counter-value">{strat.totalSignals}</span>
                  </div>
                  <div className="strat-counter-box active-box">
                    <span className="counter-label">ACTIVE</span>
                    <span className="counter-value text-gold">{strat.activeSignals}</span>
                  </div>
                  <div className="strat-counter-box">
                    <span className="counter-label">RESOLVED</span>
                    <span className="counter-value">{strat.resolvedSignals}</span>
                  </div>
                </div>

                <div className="strat-details-list">
                  <div className="strat-metric-row">
                    <span className="row-label">Win Rate:</span>
                    <div className="row-value-group">
                      <span className="stat-pill win-rate-pill">{strat.winRate}%</span>
                      <span className="stat-subtext">({strat.wins}W • {strat.losses}L • {strat.breakevens || 0}BE)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Runner Positions:</span>
                    <div className="row-value-group">
                      <span className="stat-pill runner-pill">{strat.runnerCount || 0} Runners</span>
                      <span className="stat-subtext">({strat.runnerRealizedR && strat.runnerRealizedR > 0 ? '+' : ''}{strat.runnerRealizedR || 0}R)</span>
                    </div>
                  </div>

                  <div className="strat-metric-row">
                    <span className="row-label">Target Hits:</span>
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
                          {includeFees ? `NET REALIZED RETURN (-${stratFeeR}R FEES)` : 'NET REALIZED RETURN (GROSS)'}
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

        {/* Action Header for CSV Export & Reset */}
        <div className="analytics-action-bar glass-card font-mono">
          <div className="action-bar-left">
            <span className="bar-title">📊 ANALYTICS TRACKING ENGINE</span>
            <span className="bar-desc">
              Currently viewing: <strong>{strategyFilter === 'all' ? 'All Strategies (Unified)' : strategyFilter === 'sentinel_v2' ? 'Manna Elite v1.2 Strategy' : 'Manna SnD Strategy'}</strong>. Export raw CSV or reset epoch tracking.
            </span>
          </div>
          <div className="action-bar-btns">
            <button className="btn-export-csv font-mono" onClick={handleExportLiveCSV}>
              📥 Export CSV ({strategyFilter.toUpperCase()})
            </button>
            <button className="btn-reset-analytics font-mono" onClick={() => setShowResetModal(true)}>
              🔄 Save & Reset Analytics
            </button>
          </div>
        </div>

        {/* CSV Export Target Audience Modal (Super Admin Only) */}
        {showCsvExportModal && (
          <div className="reset-modal-backdrop font-mono">
            <div className="reset-modal-card glass-card animate-scale-up" style={{ maxWidth: '520px' }}>
              <div className="modal-header">
                <h2 style={{ color: '#00e5ff', fontSize: '1.1rem' }}>📥 Select Target Export Audience Dataset</h2>
                <button className="close-btn" onClick={() => setShowCsvExportModal(false)}>✕</button>
              </div>
              <div className="modal-body" style={{ padding: '16px 0' }}>
                <p style={{ fontSize: '0.85rem', color: '#aaa', marginBottom: '16px' }}>
                  Choose which institutional dataset to generate and export. All datasets contain 134 structured machine-readable columns and calculated summary statistics headers.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: 'rgba(0, 229, 255, 0.15)', border: '1px solid #00e5ff', color: '#00e5ff', padding: '12px 16px', borderRadius: '6px', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => executeCsvExport('public')}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>👥 Client & Admin Delivered Signals Dataset</div>
                    <div style={{ fontSize: '0.75rem', color: '#aaa', marginTop: '3px' }}>Exports trades delivered to clients/admins under the Manna Elite v1.2 public profile.</div>
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: 'rgba(179, 136, 255, 0.15)', border: '1px solid #b388ff', color: '#b388ff', padding: '12px 16px', borderRadius: '6px', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => executeCsvExport('super_admin')}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>👑 Super Admin Master Signals Dataset</div>
                    <div style={{ fontSize: '0.75rem', color: '#aaa', marginTop: '3px' }}>Exports signals generated under Manna Elite v1.2 master profile.</div>
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: 'rgba(255, 171, 0, 0.15)', border: '1px solid #ffab00', color: '#ffab00', padding: '12px 16px', borderRadius: '6px', textAlign: 'left', cursor: 'pointer' }}
                    onClick={() => executeCsvExport('all')}
                  >
                    <div style={{ fontWeight: 800, fontSize: '0.9rem' }}>⚡ Unified System Complete Dataset</div>
                    <div style={{ fontSize: '0.75rem', color: '#aaa', marginTop: '3px' }}>Combines all signals across both feeds into a single institutional CSV file.</div>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Reset Confirmation Modal */}
        {showResetModal && (
          <div className="reset-modal-backdrop">
            <div className="reset-modal-card glass-card animate-scale-up">
              <div className="modal-header">
                <h2>🔄 Archive Dataset & Reset Analytics</h2>
                <button className="close-btn" onClick={() => setShowResetModal(false)}>✕</button>
              </div>

              <div className="modal-body">
                <p>You are about to reset live analytics tracking. All current resolved trades, win rates, and durations will be **exported and saved to a permanent CSV archive** before resetting tracking anew.</p>
                
                <div className="archive-summary-box font-mono">
                  <div><strong>Total Trades to Archive:</strong> {summary?.totalTradesResolved || 0}</div>
                  <div><strong>Win Rate:</strong> {((summary?.winRate || 0) * 100).toFixed(1)}%</div>
                  <div><strong>Total Realized Return:</strong> {(summary?.totalRealizedR || 0) > 0 ? '+' : ''}{(summary?.totalRealizedR || 0).toFixed(2)}R</div>
                </div>

                <form onSubmit={handleResetAnalytics}>
                  <div className="form-group">
                    <label className="font-mono">Archive Epoch Name / Label</label>
                    <input 
                      type="text" 
                      placeholder="e.g. Phase 1 — Baseline Strategy Test" 
                      value={archiveName}
                      onChange={e => setArchiveName(e.target.value)}
                      className="font-mono"
                      required
                    />
                  </div>

                  <div className="modal-actions">
                    <button type="button" className="btn-cancel font-mono" onClick={() => setShowResetModal(false)}>
                      Cancel
                    </button>
                    <button type="submit" className="btn-confirm-reset font-mono" disabled={isResetting}>
                      {isResetting ? 'Archiving...' : '📥 SAVE TO CSV & RESET ANEW'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}

        {/* Performance Report Approval Queue & Control Desk */}
        <div className="glass-card font-mono" style={{ padding: '20px', marginBottom: '24px', borderRadius: '10px', background: 'rgba(0, 229, 255, 0.04)', border: '1px solid rgba(0, 229, 255, 0.3)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h2 style={{ fontSize: '1.1rem', fontWeight: 900, color: '#00e5ff', margin: '0 0 4px 0' }}>
                📊 PERFORMANCE REPORT APPROVAL DESK
              </h2>
              <span style={{ fontSize: '0.8rem', color: '#ccc' }}>
                Reports auto-generate at session boundaries (Asia, London, NY AM, NY PM). Review metrics, add admin commentary/notes, and approve to push to traders.
              </span>
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                type="button"
                className="font-mono"
                onClick={() => handleGenerateReport('daily')}
                disabled={isReportActionLoading}
                style={{ background: 'rgba(0, 229, 255, 0.15)', border: '1px solid #00e5ff', color: '#00e5ff', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 800 }}
              >
                ➕ Generate Daily Draft
              </button>
              <button
                type="button"
                className="font-mono"
                onClick={() => handleGenerateReport('weekly')}
                disabled={isReportActionLoading}
                style={{ background: 'rgba(255, 215, 0, 0.15)', border: '1px solid #ffd700', color: '#ffd700', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 800 }}
              >
                ➕ Generate Weekly Draft
              </button>
              <button
                type="button"
                className="font-mono"
                onClick={() => handleGenerateReport('monthly')}
                disabled={isReportActionLoading}
                style={{ background: 'rgba(224, 86, 253, 0.15)', border: '1px solid #e056fd', color: '#e056fd', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 800 }}
              >
                ➕ Generate Monthly Draft
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: 'rgba(0, 230, 118, 0.08)', padding: '2px 4px 2px 8px', borderRadius: '6px', border: '1px solid rgba(0, 230, 118, 0.3)' }}>
                <select
                  value={selectedReportSession}
                  onChange={(e: any) => setSelectedReportSession(e.target.value)}
                  className="font-mono"
                  style={{ background: '#090314', color: '#00e676', border: '1px solid rgba(0, 230, 118, 0.4)', borderRadius: '4px', padding: '4px 6px', fontSize: '0.78rem', fontWeight: 800 }}
                >
                  <option value="asia">🌏 Asia Session</option>
                  <option value="london">🏛️ London Session</option>
                  <option value="ny_am">📈 NY AM Session</option>
                  <option value="ny_pm">🎯 NY PM Session</option>
                  <option value="all">🌐 All Sessions</option>
                </select>
                <button
                  type="button"
                  className="font-mono"
                  onClick={() => handleGenerateReport('session', selectedReportSession)}
                  disabled={isReportActionLoading}
                  style={{ background: 'rgba(0, 230, 118, 0.2)', border: '1px solid #00e676', color: '#00e676', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.8rem', fontWeight: 800 }}
                >
                  ➕ Generate Session Draft
                </button>
              </div>
            </div>
          </div>

          {/* Tab Filter */}
          <div style={{ display: 'flex', gap: '8px', marginBottom: '16px', borderBottom: '1px solid rgba(255, 255, 255, 0.1)', paddingBottom: '8px' }}>
            <button
              type="button"
              className="font-mono"
              onClick={() => setReportTab('drafts')}
              style={{
                padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 800,
                border: reportTab === 'drafts' ? '1px solid #ffd700' : '1px solid rgba(255,255,255,0.1)',
                background: reportTab === 'drafts' ? 'rgba(255, 215, 0, 0.2)' : 'transparent',
                color: reportTab === 'drafts' ? '#ffd700' : '#888'
              }}
            >
              ⏳ Drafts Pending Approval ({perfReports.filter(r => r.status === 'draft_pending_approval').length})
            </button>
            <button
              type="button"
              className="font-mono"
              onClick={() => setReportTab('published')}
              style={{
                padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 800,
                border: reportTab === 'published' ? '1px solid #00e676' : '1px solid rgba(255,255,255,0.1)',
                background: reportTab === 'published' ? 'rgba(0, 230, 118, 0.2)' : 'transparent',
                color: reportTab === 'published' ? '#00e676' : '#888'
              }}
            >
              🚀 Published to Traders ({perfReports.filter(r => r.status === 'published').length})
            </button>
            <button
              type="button"
              className="font-mono"
              onClick={() => setReportTab('recalled')}
              style={{
                padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.82rem', fontWeight: 800,
                border: reportTab === 'recalled' ? '1px solid #ff1744' : '1px solid rgba(255,255,255,0.1)',
                background: reportTab === 'recalled' ? 'rgba(255, 23, 68, 0.2)' : 'transparent',
                color: reportTab === 'recalled' ? '#ff1744' : '#888'
              }}
            >
              🛡️ Recalled Reports ({perfReports.filter(r => r.status === 'recalled').length})
            </button>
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
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', background: 'rgba(0,0,0,0.3)', padding: '10px 14px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)', flexWrap: 'wrap', gap: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.82rem', color: '#eee', userSelect: 'none', fontWeight: 700 }}>
                        <input
                          type="checkbox"
                          checked={isAllSelectedInTab}
                          onChange={() => handleSelectAllInTab(filteredReports)}
                          style={{ width: '16px', height: '16px', cursor: 'pointer', accentColor: '#00e5ff' }}
                        />
                        <span>
                          Select All in {reportTab === 'drafts' ? 'Drafts' : reportTab === 'published' ? 'Published' : 'Recalled'} ({filteredReports.length})
                        </span>
                      </label>
                      {selectedInTabCount > 0 && (
                        <span style={{ fontSize: '0.78rem', color: '#00e5ff', background: 'rgba(0,229,255,0.12)', border: '1px solid rgba(0,229,255,0.3)', padding: '2px 8px', borderRadius: '4px', fontWeight: 800 }}>
                          {selectedInTabCount} Selected
                        </span>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                      {selectedInTabCount > 0 && (
                        <>
                          <button
                            type="button"
                            className="font-mono"
                            onClick={handleDeleteSelectedReports}
                            disabled={isReportActionLoading}
                            style={{ background: 'rgba(255, 23, 68, 0.25)', border: '1px solid #ff1744', color: '#ff1744', padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 900 }}
                          >
                            🗑️ Delete Selected ({selectedInTabCount})
                          </button>
                          <button
                            type="button"
                            className="font-mono"
                            onClick={() => {
                              const tabIds = filteredReports.map(r => r.id);
                              setSelectedReportIds(prev => prev.filter(id => !tabIds.includes(id)));
                            }}
                            style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.2)', color: '#aaa', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.78rem' }}
                          >
                            Clear Selection
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="font-mono"
                        onClick={() => handleDeleteAllReports(true)}
                        disabled={isReportActionLoading || filteredReports.length === 0}
                        style={{ background: 'rgba(255, 23, 68, 0.12)', border: '1px solid rgba(255, 23, 68, 0.4)', color: '#ff5252', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.78rem', fontWeight: 800 }}
                      >
                        ⚠️ Delete All {reportTab === 'drafts' ? 'Drafts' : reportTab === 'published' ? 'Published' : 'Recalled'} ({filteredReports.length})
                      </button>
                    </div>
                  </div>
                )}

                {filteredReports.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '24px', color: '#666', fontSize: '0.85rem' }}>
                    No {reportTab} performance reports found. Click a button above to generate a draft report manually!
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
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
                          style={{
                            background: isSelected ? 'rgba(0, 229, 255, 0.04)' : 'rgba(255,255,255,0.02)',
                            border: isSelected ? '1px solid rgba(0, 229, 255, 0.45)' : '1px solid rgba(255,255,255,0.08)',
                            borderRadius: '8px',
                            padding: '16px',
                            transition: 'border 0.2s, background 0.2s'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={() => handleToggleSelectReport(r.id)}
                                style={{ width: '18px', height: '18px', cursor: 'pointer', accentColor: '#00e5ff' }}
                                title="Select report"
                              />
                              <div>
                                <strong style={{ fontSize: '0.95rem', color: isSelected ? '#00e5ff' : '#fff' }}>
                                  📊 {sessionTitleStr} PERFORMANCE REPORT
                                </strong>
                                <span style={{ fontSize: '0.78rem', color: '#aaa', marginLeft: '10px' }}>
                                  Period: {r.period_start?.slice(0, 10)} to {r.period_end?.slice(0, 10)}
                                </span>
                              </div>
                            </div>
                            <span className={`state-badge ${r.status === 'published' ? 'committed' : r.status === 'recalled' ? 'rolled_back' : ''}`}>
                              {r.status === 'published' ? '🚀 PUBLISHED' : r.status === 'recalled' ? '🛡️ RECALLED' : '⏳ DRAFT PENDING APPROVAL'}
                            </span>
                          </div>

                          {/* Metrics Bar */}
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '10px', marginBottom: '12px', background: 'rgba(0,0,0,0.3)', padding: '10px', borderRadius: '6px' }}>
                            <div><span style={{ color: '#888', fontSize: '0.72rem' }}>Total Trades:</span> <strong style={{ color: '#fff' }}>{summary.totalTrades ?? 0}</strong></div>
                            <div><span style={{ color: '#888', fontSize: '0.72rem' }}>Wins / Losses / BE:</span> <strong style={{ color: '#00e676' }}>{summary.wins ?? 0}W</strong> / <strong style={{ color: '#ff1744' }}>{summary.losses ?? 0}L</strong> / <strong style={{ color: '#ffd700' }}>{summary.breakevens ?? 0}BE</strong></div>
                            <div><span style={{ color: '#888', fontSize: '0.72rem' }}>Target Hits:</span> <strong style={{ color: '#00e676' }}>TP1: {summary.tp1Hits ?? 0}</strong> | <strong style={{ color: '#00e676' }}>TP2: {summary.tp2Hits ?? 0}</strong></div>
                            <div><span style={{ color: '#888', fontSize: '0.72rem' }}>Win Rate:</span> <strong style={{ color: '#00e676' }}>{summary.winRate ?? 0}%</strong></div>
                            <div><span style={{ color: '#888', fontSize: '0.72rem' }}>Net Realized R:</span> <strong className={(summary.totalRealizedR ?? 0) >= 0 ? 'text-green' : 'text-red'}>{(summary.totalRealizedR ?? 0) >= 0 ? '+' : ''}{summary.totalRealizedR ?? 0}R</strong></div>
                          </div>

                          {/* Admin Notes Box */}
                          <div style={{ marginBottom: '12px' }}>
                            <div style={{ fontSize: '0.78rem', color: '#ffd700', fontWeight: 800, marginBottom: '4px' }}>
                              ✏️ Admin Commentary / Corrections (Visible to Traders in Mailbox):
                            </div>
                            <textarea
                              rows={2}
                              placeholder="Add notes, error corrections, or market context before approving..."
                              value={notesVal}
                              onChange={e => setEditingNotes({ ...editingNotes, [r.id]: e.target.value })}
                              style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid rgba(255,215,0,0.3)', color: '#fff', borderRadius: '6px', fontSize: '0.8rem' }}
                            />
                            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
                              <button
                                type="button"
                                onClick={() => handleSaveReportNotes(r.id, notesVal)}
                                style={{ background: 'rgba(255,215,0,0.15)', border: '1px solid #ffd700', color: '#ffd700', padding: '3px 10px', borderRadius: '4px', cursor: 'pointer', fontSize: '0.72rem', fontWeight: 800 }}
                              >
                                💾 Save Notes
                              </button>
                            </div>
                          </div>

                          {/* Action Buttons */}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '10px' }}>
                            <span style={{ fontSize: '0.72rem', color: '#888' }}>
                              Created: {r.created_at?.slice(0, 16)} {r.published_at ? `| Approved & Pushed by: ${r.published_by || 'Admin'}${r.published_by_email ? ` (${r.published_by_email})` : ''} on ${r.published_at?.slice(0, 16)}` : ''}
                            </span>

                            <div style={{ display: 'flex', gap: '8px' }}>
                              {r.status !== 'published' ? (
                                <button
                                  type="button"
                                  onClick={() => handleApproveReport(r.id, notesVal)}
                                  disabled={isReportActionLoading}
                                  style={{ background: '#00e676', border: 'none', color: '#090314', padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 900, fontSize: '0.8rem' }}
                                >
                                  🚀 APPROVE &amp; PUSH TO TRADERS
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleApproveReport(r.id, notesVal)}
                                    disabled={isReportActionLoading}
                                    style={{ background: 'rgba(0, 230, 118, 0.2)', border: '1px solid #00e676', color: '#00e676', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: 800, fontSize: '0.78rem' }}
                                  >
                                    🔄 RESEND REPORT
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleRecallReport(r.id)}
                                    disabled={isReportActionLoading}
                                    style={{ background: 'rgba(255, 23, 68, 0.2)', border: '1px solid #ff1744', color: '#ff1744', padding: '6px 12px', borderRadius: '6px', cursor: 'pointer', fontWeight: 800, fontSize: '0.78rem' }}
                                  >
                                    🛡️ RECALL REPORT
                                  </button>
                                </>
                              )}
                              <button
                                type="button"
                                onClick={() => handleDeleteReport(r.id)}
                                style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.2)', color: '#888', padding: '6px 10px', borderRadius: '6px', cursor: 'pointer', fontSize: '0.78rem' }}
                              >
                                🗑️ Delete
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
          <div className="runs-card glass-card font-mono" style={{ marginBottom: '24px' }}>
            <h2>Historical Archived Datasets ({archives.length})</h2>
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Archive Epoch Name</th>
                    <th>Captured Date Range</th>
                    <th>Resolved Trades</th>
                    <th>Win Rate</th>
                    <th>Net Realized R</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {archives.map((arch: any) => (
                    <tr key={arch.id}>
                      <td><strong>{arch.archive_name}</strong></td>
                      <td>{arch.captured_from?.slice(0, 10)} to {arch.captured_until?.slice(0, 10)}</td>
                      <td>{arch.total_resolved}</td>
                      <td className="text-green">{(arch.win_rate * 100).toFixed(1)}%</td>
                      <td className={arch.total_realized_r >= 0 ? 'text-green' : 'text-red'}>
                        {arch.total_realized_r > 0 ? '+' : ''}{arch.total_realized_r.toFixed(2)}R
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
                          <a 
                            href={`${API_BASE}/api/admin/analytics/archives/${arch.id}/download?user_role=super_admin&user_email=${encodeURIComponent(user?.email || '')}`}
                            target="_blank" 
                            rel="noreferrer"
                            style={{ color: isSuperAdmin ? '#00e5ff' : '#888', textDecoration: 'none', fontWeight: 700, pointerEvents: isSuperAdmin ? 'auto' : 'none' }}
                            onClick={(e) => {
                              if (!isSuperAdmin) {
                                e.preventDefault();
                                alert('🔒 Access Restricted: Downloading CSV dataset archives is available to Super Admins only.');
                              }
                            }}
                          >
                            {isSuperAdmin ? '📥 Download CSV' : '🔒 Super Admin Only'}
                          </a>
                          <button
                            type="button"
                            className="font-mono"
                            onClick={() => handleDeleteArchive(arch.id, arch.archive_name)}
                            style={{
                              background: 'rgba(255, 23, 68, 0.15)',
                              border: '1px solid #ff1744',
                              color: '#ff1744',
                              padding: '4px 8px',
                              borderRadius: '4px',
                              cursor: 'pointer',
                              fontSize: '0.78rem',
                              fontWeight: 800
                            }}
                            title="Delete this historical archived dataset"
                          >
                            🗑️ Delete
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

        {/* Last Session Scan & Trigger Separation Grid */}
        <div className="admin-grid analytics-grid">
          {/* Last Scheduled Session Scan */}
          <div className="admin-card glass-card">
            <h2>Last Scheduled Session Scan</h2>
            {lastScheduled ? (
              <>
                <div className="analytics-stat-row">
                  <span className="stat-label">Session:</span>
                  <span className="stat-val font-mono text-gold">{lastScheduled.killzone?.toUpperCase()}</span>
                </div>
                <div className="analytics-stat-row">
                  <span className="stat-label">Execution Time (ET):</span>
                  <span className="stat-val font-mono">{formatETTime(lastScheduled.run_timestamp || lastScheduled.created_at)}</span>
                </div>
                <div className="analytics-stat-row">
                  <span className="stat-label">Setups Created:</span>
                  <span className="stat-val font-mono text-green">+{lastScheduled.setups_created || 0}</span>
                </div>
                <div className="analytics-stat-row">
                  <span className="stat-label">Setups Invalidated:</span>
                  <span className="stat-val font-mono text-red">{lastScheduled.setups_invalidated || 0}</span>
                </div>
                <div className="analytics-stat-row">
                  <span className="stat-label">Active Preserved:</span>
                  <span className="stat-val font-mono">{lastScheduled.setups_preserved || 0}</span>
                </div>
              </>
            ) : (
              <div className="card-desc">No scheduled session scans logged yet.</div>
            )}
          </div>

          {/* Trigger Separation Analytics */}
          <div className="admin-card glass-card">
            <h2>Trigger Source Metrics (Scheduled vs Manual)</h2>
            <div className="analytics-stat-row">
              <span className="stat-label">📅 Scheduled Runs:</span>
              <span className="stat-val font-mono">{triggers?.scheduled?.totalRuns || 0} runs (+{triggers?.scheduled?.created || 0} setups)</span>
            </div>
            <div className="analytics-stat-row">
              <span className="stat-label">⚙️ Manual Triggers:</span>
              <span className="stat-val font-mono">{triggers?.manual?.totalRuns || 0} triggers (+{triggers?.manual?.created || 0} setups)</span>
            </div>
          </div>
        </div>

        {/* Killzones Performance Table in R */}
        {killzones && (
          <div className="runs-card glass-card font-mono" style={{ marginBottom: '24px' }}>
            <h2>Killzone Session Performance (R)</h2>
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Killzone Session</th>
                    <th>Total Setups</th>
                    <th>Wins</th>
                    <th>Losses</th>
                    <th>Win Rate</th>
                    <th>Realized Return (R)</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(killzones as Record<string, any>).map(([kz, data]) => {
                    const wr = data.total > 0 ? `${((data.wins / data.total) * 100).toFixed(1)}%` : '--%';
                    const plR = data.plR || 0;
                    return (
                      <tr key={kz}>
                        <td><strong>{kz.toUpperCase().replace('_', ' ')}</strong></td>
                        <td>{data.total}</td>
                        <td className="text-green">{data.wins}</td>
                        <td className="text-red">{data.losses}</td>
                        <td>{wr}</td>
                        <td className={plR >= 0 ? 'text-green font-mono' : 'text-red font-mono'}>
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
        {analytics?.summary?.decisionMatrixAccuracy && (
          <div className="runs-card glass-card font-mono" style={{ marginBottom: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h2 style={{ margin: 0, color: '#00e5ff' }}>⚡ Decision Matrix Accuracy Tracker</h2>
              <span className="badge badge-manual font-mono" style={{ background: 'rgba(0, 229, 255, 0.12)', color: '#00e5ff', border: '1px solid rgba(0, 229, 255, 0.4)' }}>RANK #1 TRACKING</span>
            </div>
            <p style={{ color: 'var(--kdt-text-muted)', fontSize: '0.85rem', marginBottom: '16px' }}>
              Tracks how often the Decision Matrix's **Rank #1 Selection (Best Trade)** resolved with a winning outcome (TP hit) rather than a loss (SL hit).
            </p>
            
            <div style={{ display: 'flex', gap: '20px', flexWrap: 'wrap' }}>
              <div 
                style={{ 
                  background: 'rgba(0, 229, 255, 0.05)', 
                  border: '1px solid rgba(0, 229, 255, 0.25)', 
                  borderRadius: '8px', 
                  padding: '16px',
                  flex: '1 1 200px',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'center'
                }}
              >
                <span style={{ fontSize: '0.8rem', color: '#00e5ff', fontWeight: 800, textTransform: 'uppercase' }}>Best Trade Win Rate</span>
                <span style={{ fontSize: '2.4rem', fontWeight: 900, margin: '8px 0', color: '#00e5ff' }}>
                  {analytics.summary.decisionMatrixAccuracy.winRate}%
                </span>
                <span style={{ fontSize: '0.8rem', color: 'var(--kdt-text-muted)' }}>
                  Overall Selection Accuracy
                </span>
              </div>

              <div 
                style={{ 
                  background: 'rgba(255, 255, 255, 0.02)', 
                  border: '1px solid rgba(255, 255, 255, 0.08)', 
                  borderRadius: '8px', 
                  padding: '16px',
                  flex: '2 1 300px',
                  display: 'flex',
                  justifyContent: 'space-around',
                  alignItems: 'center'
                }}
              >
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--kdt-text-muted)', textTransform: 'uppercase', marginBottom: '4px' }}>Rank 1 Selections</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>{analytics.summary.decisionMatrixAccuracy.totalSelected}</div>
                </div>
                <div style={{ height: '30px', width: '1px', background: 'rgba(255, 255, 255, 0.1)' }}></div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--kdt-text-muted)', textTransform: 'uppercase', marginBottom: '4px' }}>Wins</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--kdt-green)' }}>{analytics.summary.decisionMatrixAccuracy.wins}</div>
                </div>
                <div style={{ height: '30px', width: '1px', background: 'rgba(255, 255, 255, 0.1)' }}></div>
                <div style={{ textAlign: 'center' }}>
                  <div style={{ fontSize: '0.78rem', color: 'var(--kdt-text-muted)', textTransform: 'uppercase', marginBottom: '4px' }}>Losses</div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--kdt-red)' }}>{analytics.summary.decisionMatrixAccuracy.losses}</div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Conviction Score Performance Influence Tracker */}
        {convictionPerformance && (
          <div className="runs-card glass-card font-mono" style={{ marginBottom: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h2 style={{ margin: 0, color: 'var(--kdt-gold)' }}>🎯 Conviction Score Performance Influence Tracker</h2>
              <span className="badge badge-manual font-mono">WIN RATE CORRELATION</span>
            </div>
            <p style={{ color: 'var(--kdt-text-muted)', fontSize: '0.85rem', marginBottom: '16px' }}>
              Tracks how AI conviction scores (0–100%) influence winning trade outcomes, profit factor, and return expectancy (R).
            </p>
            
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px', marginBottom: '14px' }}>
              {Object.entries(convictionPerformance as Record<string, any>).map(([key, data]) => {
                const isHigh = key === 'high';
                const isMed = key === 'medium';
                return (
                  <div 
                    key={key} 
                    style={{ 
                      background: isHigh ? 'rgba(0, 229, 255, 0.08)' : isMed ? 'rgba(255, 215, 0, 0.08)' : 'rgba(255, 255, 255, 0.03)',
                      border: `1px solid ${isHigh ? '#00e5ff' : isMed ? '#ffd700' : 'rgba(255, 255, 255, 0.1)'}`,
                      borderRadius: '8px',
                      padding: '14px'
                    }}
                  >
                    <div style={{ fontSize: '0.85rem', color: isHigh ? '#00e5ff' : isMed ? '#ffd700' : '#aaa', fontWeight: 800, marginBottom: '6px' }}>
                      {data.label}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '6px' }}>
                      <span style={{ fontSize: '1.3rem', fontWeight: 900 }} className={data.winRate >= 50 ? 'text-green' : 'text-red'}>
                        {data.total > 0 ? `${data.winRate}%` : '--'}
                      </span>
                      <span style={{ fontSize: '0.78rem', color: '#888' }}>
                        {data.wins}W / {data.losses}L ({data.total} trades)
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem' }}>
                      <span>Net Return:</span>
                      <span className={data.plR >= 0 ? 'text-green font-mono' : 'text-red font-mono'} style={{ fontWeight: 800 }}>
                        {data.plR > 0 ? '+' : ''}{data.plR.toFixed(2)}R
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Insights Banner */}
            <div style={{ background: 'rgba(0, 229, 255, 0.08)', borderLeft: '4px solid #00e5ff', padding: '10px 14px', borderRadius: '4px', fontSize: '0.82rem', color: '#e2e8f0' }}>
              <strong>💡 Conviction Insight:</strong> Setups with Ultra High Conviction (≥90%) demonstrate strong structure alignment and higher win rates. High conviction setups deliver consistent risk-adjusted returns (R).
            </div>
          </div>
        )}

        {/* Recent Resolved Trade Outcomes (10 per page pagination) */}
        {recentOutcomes.length > 0 && (
          <div className="runs-card glass-card font-mono" style={{ marginBottom: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ margin: 0 }}>Recent Resolved Trade Outcomes ({recentOutcomes.length})</h2>
              <span className="stat-val font-mono text-gold" style={{ fontSize: '0.85rem' }}>
                Showing 10 per page (Page {outcomesPage} of {totalOutcomePages})
              </span>
            </div>
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Trade ID</th>
                    <th>Symbol & Market</th>
                    <th>🎯 Conviction</th>
                    <th>📡 Discovered (ET)</th>
                    <th>⚡ Entered (ET)</th>
                    <th>🏁 Exited (ET)</th>
                    <th>⏱️ Fill Time</th>
                    <th>⏳ Duration</th>
                    <th>Outcome</th>
                    <th>Result (R)</th>
                    <th>Chart</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedOutcomes.map((o: any) => {
                    const isWin = o.outcome_type?.includes('tp');
                    const rVal = getEffectiveRealizedR(o, includeFees);
                    const telegramId = formatTelegramTradeId({ id: o.setup_id || o.id, instrument: o.instrument });
                    const isCopied = copiedOutcomeTradeId === o.id || copiedOutcomeTradeId === o.setup_id;

                    return (
                      <tr key={o.id} style={{ cursor: 'pointer' }} onClick={() => setChartReviewSetup(convertOutcomeToReviewSetup(o))}>
                        <td>
                          <span 
                            className="trade-card-id-badge font-mono"
                            title={`Trade ID: ${o.setup_id || o.id}\nClick to copy Trade ID`}
                            onClick={(e) => {
                              e.stopPropagation();
                              navigator.clipboard.writeText(telegramId);
                              setCopiedOutcomeTradeId(o.id);
                              setTimeout(() => setCopiedOutcomeTradeId(null), 2000);
                            }}
                          >
                            {isCopied ? '✓ COPIED' : telegramId}
                          </span>
                        </td>
                        <td>
                          <strong>{o.instrument || 'SETUP'}</strong>{' '}
                          <span className="market-tag font-mono">{(o.market || o.setup_market || 'futures').toUpperCase()}</span>
                        </td>
                        <td className="font-mono text-gold">
                          <strong>{o.conviction_score || 85}%</strong>
                        </td>
                        <td className="font-mono">{formatETTime(o.time_signaled || o.created_at)}</td>
                        <td className="font-mono text-gold">{o.time_entered ? formatETTime(o.time_entered) : '--'}</td>
                        <td className="font-mono text-green">{o.time_exited ? formatETTime(o.time_exited) : '--'}</td>
                        <td className="font-mono">{o.time_to_fill_min !== undefined ? `${o.time_to_fill_min}m` : '--'}</td>
                        <td className="font-mono">{o.holding_duration_min !== undefined ? `${o.holding_duration_min}m` : '--'}</td>
                        <td>
                          <span className={`state-badge ${isWin ? 'committed' : 'rolled_back'}`}>
                            {(o.outcome_type || '').toUpperCase()}
                          </span>
                        </td>
                        <td className={rVal >= 0 ? 'text-green font-mono' : 'text-red font-mono'}>
                          {rVal > 0 ? '+' : ''}{rVal.toFixed(2)}R
                        </td>
                        <td>
                          <button
                            type="button"
                            className="font-mono"
                            style={{
                              background: 'rgba(0, 229, 255, 0.1)',
                              border: '1px solid rgba(0, 229, 255, 0.35)',
                              color: '#00e5ff',
                              borderRadius: '4px',
                              padding: '3px 8px',
                              fontSize: '0.74rem',
                              cursor: 'pointer'
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setChartReviewSetup(convertOutcomeToReviewSetup(o));
                            }}
                          >
                            📊 Chart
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
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px', paddingTop: '12px', borderTop: '1px solid rgba(255, 255, 255, 0.1)', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ fontSize: '0.82rem', color: 'var(--kdt-text-muted)' }}>
                  Showing {(outcomesPage - 1) * OUTCOMES_PER_PAGE + 1}–{Math.min(outcomesPage * OUTCOMES_PER_PAGE, recentOutcomes.length)} of {recentOutcomes.length} outcomes
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <button
                    type="button"
                    className="btn-cancel font-mono"
                    style={{ padding: '5px 12px', fontSize: '0.8rem', cursor: outcomesPage === 1 ? 'not-allowed' : 'pointer', opacity: outcomesPage === 1 ? 0.5 : 1 }}
                    disabled={outcomesPage === 1}
                    onClick={() => setOutcomesPage(prev => Math.max(1, prev - 1))}
                  >
                    ← Prev
                  </button>

                  {Array.from({ length: totalOutcomePages }, (_, i) => i + 1).map(p => (
                    <button
                      key={p}
                      type="button"
                      className="font-mono"
                      style={{
                        padding: '4px 10px',
                        fontSize: '0.8rem',
                        borderRadius: '4px',
                        border: p === outcomesPage ? '1px solid #00e5ff' : '1px solid rgba(255, 255, 255, 0.1)',
                        background: p === outcomesPage ? 'rgba(0, 229, 255, 0.2)' : 'transparent',
                        color: p === outcomesPage ? '#00e5ff' : '#ccc',
                        cursor: 'pointer',
                        fontWeight: p === outcomesPage ? 800 : 400
                      }}
                      onClick={() => setOutcomesPage(p)}
                    >
                      {p}
                    </button>
                  ))}

                  <button
                    type="button"
                    className="btn-cancel font-mono"
                    style={{ padding: '5px 12px', fontSize: '0.8rem', cursor: outcomesPage >= totalOutcomePages ? 'not-allowed' : 'pointer', opacity: outcomesPage >= totalOutcomePages ? 0.5 : 1 }}
                    disabled={outcomesPage >= totalOutcomePages}
                    onClick={() => setOutcomesPage(prev => Math.min(totalOutcomePages, prev + 1))}
                  >
                    Next →
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        </>
        )}

        {/* TAB 4: Run History & Safety Audits */}
        {adminTab === 'history' && (
          <>
            {/* Recent Publish Runs */}
        {runs.length > 0 && (
          <div className="runs-card glass-card font-mono" style={{ marginBottom: '24px' }}>
            <h2>Publish Run History (Scheduled vs Manual)</h2>
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Time (ET)</th>
                    <th>Killzone</th>
                    <th>Trigger Source</th>
                    <th>Mode</th>
                    <th>State</th>
                    <th>Created</th>
                    <th>Invalidated</th>
                    <th>Preserved</th>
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
                        <td>{formatETTime(runTimestamp)}</td>
                        <td>{run.killzone}</td>
                        <td>
                          <span className={`badge ${triggerType === 'manual' ? 'badge-manual' : 'badge-scheduled'}`}>
                            {triggerType === 'manual' ? '⚙️ Manual' : '📅 Scheduled'}
                          </span>
                        </td>
                        <td>
                          <span className={`mode-badge ${runMode}`}>{String(runMode).replace('_', ' ')}</span>
                        </td>
                        <td>
                          <span className={`state-badge ${runState}`}>{runState}</span>
                          {(run as any).error_detail && (
                            <span style={{ fontSize: '0.7rem', display: 'block', color: '#ff1744', marginTop: '2px', maxWidth: '160px', wordBreak: 'break-word' }}>
                              {(run as any).error_detail}
                            </span>
                          )}
                        </td>
                        <td>{run.created ?? (run as any).setups_created ?? 0}</td>
                        <td>{run.invalidated ?? (run as any).setups_invalidated ?? 0}</td>
                        <td>{run.preserved ?? (run as any).setups_preserved ?? 0}</td>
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
          <div className="glass-card font-mono" style={{ padding: '20px', borderRadius: '10px', background: 'rgba(255,215,0,0.03)', border: '1px solid rgba(255,215,0,0.2)', minHeight: '600px', display: 'flex', flexDirection: 'column' }}>
            <h2 className="section-title" style={{ fontSize: '1.1rem', fontWeight: 900, color: '#ffd700', margin: '0 0 16px 0' }}>
              🎫 ADMIN SUPPORT COMMAND CENTRE
            </h2>
            <p style={{ fontSize: '0.78rem', color: '#888', margin: '0 0 16px 0', lineHeight: 1.5 }}>
              Manage upgrade requests, reply to users, send invoices, and transfer tickets to other admins. Users are notified in real-time when you respond.
            </p>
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
