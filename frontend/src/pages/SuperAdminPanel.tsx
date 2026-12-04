import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import './SuperAdminPanel.css';
import '../components/admin/ui/AdminDesignSystem.css';
import { AdminHeader } from '../components/admin/ui/AdminHeader';
import type { AdminTabConfig } from '../components/admin/ui/AdminHeader';
import { EdgeFinderRolloutCard } from '../components/edge-finder/EdgeFinderRolloutCard';
import { ResearchEngineExportCard } from '../components/edge-finder/ResearchEngineExportCard';
import { ConfluencePerformanceTracker } from '../components/edge-finder/ConfluencePerformanceTracker';
import { AdminLandingTiles } from '../components/admin/ui/AdminLandingTiles';
import { AdminCommandCenter } from '../components/admin/ui/AdminCommandCenter';
import { useAuth } from '../context/AuthContext';
import { API_BASE } from '../config';
import { UserManagementSystem } from '../components/admin/UserManagementSystem';
import { MaintenanceControlCard } from '../components/admin/MaintenanceControlCard';
import { StrategyComparisonDashboard } from '../components/admin/StrategyComparisonDashboard';
import { TradingStyleComparisonCard } from '../components/admin/TradingStyleComparisonCard';
import { AssetControlHub } from '../components/admin/AssetControlHub';
import { formatETDate, formatETTime } from '../utils/time';
import { ExclusiveSignalsDashboard } from '../components/admin/ExclusiveSignalsDashboard';
import { DailyTradeLedgerPanel } from '../components/admin/DailyTradeLedgerPanel';
import { BrokerAutoExecutionPanel } from '../components/admin/BrokerAutoExecutionPanel';
import { startVisibilityPoll } from '../utils/visibilityPoll';

export const SuperAdminPanel: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialActiveTab = (searchParams.get('tab') as any) || 'overview';

  const [activeTab, setActiveTab] = useState<'overview' | 'broker_feed' | 'assets' | 'sentinel' | 'strategy_comparison' | 'confluence_tracker' | 'roster' | 'marketing' | 'heatmap' | 'governance' | 'strategies' | 'admin_audit' | 'health' | 'client_accuracy' | 'exclusive_signals' | 'notifications' | 'daily_ledger'>(initialActiveTab);
  const [isCommandCenterOpen, setIsCommandCenterOpen] = useState(false);

  const handleSelectTab = (tab: string) => {
    setActiveTab(tab as any);
    setSearchParams({ tab }, { replace: true });
    if (tab === 'notifications') {
      fetchNotifSettings();
    } else if (tab === 'client_accuracy') {
      fetchClientAccuracy();
    }
  };

  const handleCommandAction = (actionId: string) => {
    if (actionId === 'download_audit_pdf') {
      downloadReportPdf();
    } else if (actionId === 'refresh_twelve_data') {
      fetchTwelveDataUsage(true);
      alert('🔄 Twelve Data credits refreshed!');
    }
  };

  const [data, setData] = useState<any>(null);
  const [strategiesList, setStrategiesList] = useState<any[]>([]);

  // Notification toggles state & multi-market governance
  const [notifSettings, setNotifSettings] = useState<Array<{ key: string; label: string; description: string; category?: string; market?: string; enabled: boolean }>>([]);
  const [registeredMarkets, setRegisteredMarkets] = useState<Array<{ market: string; label: string }>>([
    { market: 'futures', label: 'Futures' },
    { market: 'forex', label: 'Forex' }
  ]);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifSaving, setNotifSaving] = useState<string | null>(null);
  const [showAddMarketModal, setShowAddMarketModal] = useState(false);
  const [newMarketName, setNewMarketName] = useState('');
  const [newMarketLabel, setNewMarketLabel] = useState('');

  // Sentinel Specific State
  const [sentinelAnalytics, setSentinelAnalytics] = useState<any>(null);
  const [sentinelSetups, setSentinelSetups] = useState<any[]>([]);
  const [sentinelRollout, setSentinelRollout] = useState<{ visibleToAdmins: boolean; visibleToTraders: boolean }>({ visibleToAdmins: false, visibleToTraders: false });
  const [sentinelScanning, setSentinelScanning] = useState(false);

  // Client Accuracy Intelligence State
  const [clientAccuracy, setClientAccuracy] = useState<any>(null);
  const [loadingClientAccuracy, setLoadingClientAccuracy] = useState(false);

  // SND Signal-by-Signal Audit State
  const [auditReport, setAuditReport] = useState<any>(null);
  const [auditTriggering, setAuditTriggering] = useState(false);
  const [auditMessage, setAuditMessage] = useState<string | null>(null);

  // Live Twelve Data Credit Tracking State
  const [twelveDataUsage, setTwelveDataUsage] = useState<{
    credits_left_today: number;
    plan_daily_limit: number;
    daily_usage: number;
    current_usage: number;
    plan_limit: number;
    timestamp?: string;
  } | null>(null);

  // Live IC Markets cTrader OAuth & Token Health State
  const [ctraderStatus, setCtraderStatus] = useState<{
    connected: boolean;
    accountId: string;
    environment: string;
    expiresAt: string | null;
    daysRemaining: number | null;
    expiringSoon: boolean;
    expired: boolean;
    lastRefreshedAt: string | null;
    lastConnectedAt: string | null;
    lastRefreshError: string | null;
    tokenSource: string;
    watchedSymbolsCount?: number;
  } | null>(null);
  const [isCtraderModalOpen, setIsCtraderModalOpen] = useState(false);
  const [ctraderBusy, setCtraderBusy] = useState(false);
  const [ctraderFeedback, setCtraderFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [manualAccessToken, setManualAccessToken] = useState('');
  const [manualRefreshToken, setManualRefreshToken] = useState('');

  const fetchCtraderStatus = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/ctrader/status`);
      if (res.ok) {
        const json = await res.json();
        if (json.status) setCtraderStatus(json.status);
      }
    } catch {}
  };

  const handleForceRefreshCtrader = async () => {
    setCtraderBusy(true);
    setCtraderFeedback(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/ctrader/refresh`, { method: 'POST' });
      const json = await res.json();
      if (json.status) setCtraderStatus(json.status);
      if (res.ok && json.success) {
        setCtraderFeedback({ type: 'success', text: 'Refreshed cTrader OAuth tokens and reconnected live!' });
      } else {
        setCtraderFeedback({ type: 'error', text: json.error || 'Auto-refresh failed. Paste a fresh token pair below.' });
      }
    } catch (e: any) {
      setCtraderFeedback({ type: 'error', text: e?.message || 'Network error refreshing cTrader token.' });
    } finally {
      setCtraderBusy(false);
    }
  };

  const handleSaveManualCtraderTokens = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualAccessToken.trim()) {
      setCtraderFeedback({ type: 'error', text: 'Please paste an Access Token.' });
      return;
    }
    setCtraderBusy(true);
    setCtraderFeedback(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/ctrader/tokens`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accessToken: manualAccessToken.trim(),
          refreshToken: manualRefreshToken.trim(),
        }),
      });
      const json = await res.json();
      if (json.status) setCtraderStatus(json.status);
      if (res.ok && json.success) {
        setManualAccessToken('');
        setManualRefreshToken('');
        setCtraderFeedback({ type: 'success', text: 'Saved tokens to database and reconnected live to IC Markets!' });
      } else {
        setCtraderFeedback({ type: 'error', text: json.error || 'Failed to authenticate with provided tokens.' });
      }
    } catch (e: any) {
      setCtraderFeedback({ type: 'error', text: e?.message || 'Network error saving cTrader tokens.' });
    } finally {
      setCtraderBusy(false);
    }
  };

  const fetchTwelveDataUsage = async (force = false) => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/twelve-data-usage${force ? '?force=true' : ''}`);
      if (res.ok) {
        const json = await res.json();
        if (json.usage) setTwelveDataUsage(json.usage);
      }
    } catch {}
  };

  const downloadReportPdf = (repId?: string, repNum?: number | string) => {
    const targetId = repId || auditReport?.id || auditReport?.reportId || 'latest';
    const reportNumber = repNum || auditReport?.report_number || auditReport?.reportNumber || 'latest';
    const filename = `SND_Signal_Audit_Report_${reportNumber}.pdf`;
    const url = `${API_BASE}/api/super-admin/signal-audit/pdf/${targetId}?download=true`;

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const fetchLatestAuditReport = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/signal-audit/latest`);
      if (res.ok) {
        const json = await res.json();
        if (json.report) setAuditReport(json.report);
      }
    } catch {}
  };

  const handleTriggerAuditReport = async (sendTelegram: boolean) => {
    setAuditTriggering(true);
    setAuditMessage(null);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/signal-audit/trigger`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sendTelegram })
      });
      const data = await res.json();
      if (res.ok && data.success && data.report) {
        setAuditReport(data.report);
        const repId = data.report.id || data.report.reportId || 'latest';
        const repNum = data.report.report_number || data.report.reportNumber;
        
        if (!sendTelegram) {
          // Immediately trigger browser file download for Generate PDF Only
          downloadReportPdf(repId, repNum);
          setAuditMessage(`✅ Report #${repNum} compiled successfully! Your browser download has started automatically.`);
        } else {
          setAuditMessage(`✅ Report #${repNum} compiled successfully and dispatched to your Telegram channel!`);
        }
      } else {
        setAuditMessage(`❌ Failed to trigger audit: ${data.details || data.error || 'Server error'}`);
      }
    } catch (e: any) {
      setAuditMessage(`❌ Error: ${e.message}`);
    } finally {
      setAuditTriggering(false);
    }
  };

  const fetchClientAccuracy = async () => {
    setLoadingClientAccuracy(true);
    try {
      const res = await fetch(`${API_BASE}/api/admin/client-accuracy-analytics?role=super_admin`);
      if (res.ok) {
        const json = await res.json();
        setClientAccuracy(json);
      }
    } catch {} finally {
      setLoadingClientAccuracy(false);
    }
  };

  const fetchNotifSettings = async () => {
    setNotifLoading(true);
    fetchLatestAuditReport();
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/notification-settings`);
      if (res.ok) {
        const json = await res.json();
        setNotifSettings(json.settings || []);
        if (json.markets) setRegisteredMarkets(json.markets);
      }
    } catch {} finally {
      setNotifLoading(false);
    }
  };

  const toggleNotifSetting = async (key: string, enabled: boolean) => {
    setNotifSaving(key);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/notification-settings/${key}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled })
      });
      if (res.ok) {
        const json = await res.json();
        setNotifSettings(json.settings || []);
        if (json.markets) setRegisteredMarkets(json.markets);
      }
    } catch {} finally {
      setNotifSaving(null);
    }
  };

  const handleBulkToggle = async (filter: { market?: string; category?: string; keys?: string[] }, enabled: boolean) => {
    setNotifSaving('bulk');
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/notification-settings/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...filter, enabled })
      });
      if (res.ok) {
        const json = await res.json();
        setNotifSettings(json.settings || []);
        if (json.markets) setRegisteredMarkets(json.markets);
      }
    } catch {} finally {
      setNotifSaving(null);
    }
  };

  const handleRegisterMarket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newMarketName.trim()) return;
    setNotifSaving('new_market');
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/notification-settings/markets`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ market: newMarketName.trim().toLowerCase(), label: newMarketLabel.trim() || undefined })
      });
      if (res.ok) {
        const json = await res.json();
        setNotifSettings(json.settings || []);
        if (json.markets) setRegisteredMarkets(json.markets);
        setNewMarketName('');
        setNewMarketLabel('');
        setShowAddMarketModal(false);
      } else {
        const err = await res.json().catch(() => ({}));
        alert(err.error || 'Failed to add market');
      }
    } catch (err: any) {
      alert(err.message);
    } finally {
      setNotifSaving(null);
    }
  };

  const handleDeleteMarket = async (market: string) => {
    if (!confirm(`Are you sure you want to remove the custom market "${market.toUpperCase()}" and its notification toggles?`)) return;
    setNotifSaving(`del_${market}`);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/notification-settings/markets/${market}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        const json = await res.json();
        setNotifSettings(json.settings || []);
        if (json.markets) setRegisteredMarkets(json.markets);
      }
    } catch {} finally {
      setNotifSaving(null);
    }
  };

  // User Activity Audit Modal State
  const [activityModalEmail, setActivityModalEmail] = useState<string | null>(null);
  const [userActivityData] = useState<any>(null);
  const [loadingUserActivity] = useState(false);

  // Edit User Governance Modal State
  const [editingUser, setEditingUser] = useState<any | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<'trader' | 'admin' | 'super_admin'>('trader');
  const [editTier, setEditTier] = useState<'free' | 'forex_only' | 'futures_forex'>('futures_forex');
  const [editStatus, setEditStatus] = useState<'active' | 'suspended'>('active');

  // Sentinel Engine Tuning State
  const [superAdminMaxSignals, setSuperAdminMaxSignals] = useState(6);
  const [superAdminMinConviction, setSuperAdminMinConviction] = useState(75.0);
  const [publicMaxSignals, setPublicMaxSignals] = useState(3);
  const [publicMinConviction, setPublicMinConviction] = useState(85.0);
  const [savingTuning, setSavingTuning] = useState(false);

  const fetchTuningData = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/sentinel/tuning`);
      if (res.ok) {
        const json = await res.json();
        if (json.tuning) {
          setSuperAdminMaxSignals(json.tuning.superAdminMaxSignals);
          setSuperAdminMinConviction(json.tuning.superAdminMinConviction);
          setPublicMaxSignals(json.tuning.publicMaxSignals);
          setPublicMinConviction(json.tuning.publicMinConviction);
        }
      }
    } catch {}
  };

  const handleSaveTuning = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTuning(true);
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/sentinel/tuning`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          superAdminMaxSignals,
          superAdminMinConviction,
          publicMaxSignals,
          publicMinConviction
        })
      });
      if (res.ok) {
        alert('✅ Engine tuning parameters saved successfully!');
      } else {
        const errJson = await res.json().catch(() => ({}));
        alert(`⚠️ Failed to save tuning parameters: ${errJson.error || errJson.details || res.statusText || 'Server Error'}`);
      }
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    } finally {
      setSavingTuning(false);
    }
  };

  const fetchSuperStrategies = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/status`);
      if (res.ok) {
        const json = await res.json();
        if (json.strategies) setStrategiesList(json.strategies);
      }
    } catch {}
  };

  const fetchSuperAdminData = async () => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/dashboard`);
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch {}
  };

  const fetchSentinelData = async () => {
    try {
      const [analyticsRes, setupsRes] = await Promise.all([
        fetch(`${API_BASE}/api/super-admin/sentinel/analytics`),
        fetch(`${API_BASE}/api/super-admin/sentinel/setups`)
      ]);
      if (analyticsRes.ok) {
        const json = await analyticsRes.json();
        if (json.analytics) setSentinelAnalytics(json.analytics);
      }
      if (setupsRes.ok) {
        const json = await setupsRes.json();
        if (json.setups) setSentinelSetups(json.setups);
        if (json.rollout) setSentinelRollout(json.rollout);
      }
    } catch {}
  };

  const handleToggleRollout = async (target: 'admins' | 'traders', currentValue: boolean) => {
    try {
      const body = target === 'admins' ? { visibleToAdmins: !currentValue } : { visibleToTraders: !currentValue };
      const res = await fetch(`${API_BASE}/api/super-admin/sentinel/rollout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update rollout');
      if (data.rollout) setSentinelRollout(data.rollout);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleSaveUserGovernance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingUser) return;
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/users/${editingUser.id || editingUser.email}/full`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: editName,
          role: editRole,
          tier: editTier,
          status: editStatus
        })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to update user');
      
      setEditingUser(null);
      alert(`✅ Account for "${editingUser.email}" updated successfully!`);
      fetchSuperAdminData();
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleToggleStrategyEngine = async (strategyId: string, currentEnabled: boolean) => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !currentEnabled })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to toggle strategy engine');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`⚡ Strategy "${strategyId}" engine ${!currentEnabled ? 'ENABLED (ON)' : 'DISABLED (OFF)'} successfully!`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleToggleStrategyVisibility = async (strategyId: string, target: 'admins' | 'traders', currentVisible: boolean) => {
    try {
      const body = target === 'admins' ? { visibleToAdmins: !currentVisible } : { visibleToTraders: !currentVisible };
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/visibility`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to update visibility');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`👁️ Strategy "${strategyId}" visibility for ${target.toUpperCase()} updated successfully!`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleDeleteStrategy = async (strategyId: string, name: string) => {
    const confirmed = window.confirm(`⚠️ SUPER ADMIN PERMANENT DELETION:\n\nAre you sure you want to PERMANENTLY DELETE strategy "${name}" (${strategyId})?`);
    if (!confirmed) return;
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}`, { method: 'DELETE' });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to delete strategy');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`🗑️ Strategy "${name}" deleted permanently.`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleToggleHalvedFloor = async (strategyId: string, currentVal: boolean) => {
    try {
      const nextVal = !currentVal;
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/toggle-halved-floor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextVal })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to toggle mode');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`⚡ ${strategyId === 'manna_snd' ? 'Manna SnD' : strategyId}: ${nextVal ? 'OPTIMIZED MODE ACTIVATED (50% Floor + TP1 Break-Even)' : 'REVERTED TO STANDARD RULES (100% Floor + 1.0R Break-Even)'}`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const [dailyCapData, setDailyCapData] = useState<any>(null);
  const [loadingDailyCap, setLoadingDailyCap] = useState(false);
  const [selectedCapDay, setSelectedCapDay] = useState<string>('');

  const fetchDailyCapStatus = async (day?: string) => {
    setLoadingDailyCap(true);
    try {
      const url = day 
        ? `${API_BASE}/api/super-admin/daily-signal-cap-status?day=${encodeURIComponent(day)}`
        : `${API_BASE}/api/super-admin/daily-signal-cap-status`;
      const res = await fetch(url);
      if (res.ok) {
        const json = await res.json();
        setDailyCapData(json);
        if (!selectedCapDay && json.selectedDayET) {
          setSelectedCapDay(json.selectedDayET);
        }
      }
    } catch {} finally {
      setLoadingDailyCap(false);
    }
  };

  const handleToggleDailyCap = async (strategyId: string, currentVal: boolean) => {
    try {
      const nextVal = !currentVal;
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/toggle-daily-cap`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextVal, maxSignals: 2 })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to toggle daily cap');
      if (resData.strategies) setStrategiesList(resData.strategies);
      await fetchDailyCapStatus(selectedCapDay);
      alert(`🛡️ ${strategyId === 'manna_snd' ? 'Manna SnD' : strategyId}: ${nextVal ? 'DAILY SIGNAL CAP ACTIVATED (Max 2 Signals/Day Per Asset)' : 'DAILY SIGNAL CAP DEACTIVATED (Uncapped Mode)'}`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleTogglePreLondonFilter = async (strategyId: string, currentVal: boolean) => {
    try {
      const nextVal = !currentVal;
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/toggle-pre-london-filter`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextVal })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to toggle pre-London filter');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`🇬🇧 ${strategyId === 'manna_snd' ? 'Manna SnD' : strategyId}: ${nextVal ? 'PRE-LONDON FILTER ON (05:00-07:00 UTC Forex Blocked)' : 'PRE-LONDON FILTER OFF (All Hours Allowed)'}`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleToggleLossHalt = async (strategyId: string, currentVal: boolean) => {
    try {
      const nextVal = !currentVal;
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/toggle-loss-halt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: nextVal })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to toggle loss halt');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`🛑 ${strategyId === 'manna_snd' ? 'Manna SnD' : strategyId}: ${nextVal ? 'SMART 2-LOSS HALT ON (Forex Asset Paused on 2 Consecutive Stop-Outs)' : 'SMART 2-LOSS HALT OFF'}`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleSetCapScope = async (strategyId: string, scope: 'forex_only' | 'all' | 'futures_only') => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/strategies/${strategyId}/set-cap-scope`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to set cap scope');
      if (resData.strategies) setStrategiesList(resData.strategies);
      alert(`🎯 Signal Cap Scope updated to: ${scope.toUpperCase()}`);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const [boostingInstrument, setBoostingInstrument] = useState<string | null>(null);
  const [boostExtra, setBoostExtra] = useState<number>(1);
  const [boostScope, setBoostScope] = useState<'session' | '24hr'>('session');
  const [savingBoost, setSavingBoost] = useState(false);

  const handleApplyCapOverride = async (instrument: string, market: string) => {
    try {
      setSavingBoost(true);
      const res = await fetch(`${API_BASE}/api/super-admin/signal-cap/override`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          instrument,
          market,
          strategyId: 'manna_snd',
          extraSignals: boostExtra,
          scopeType: boostScope
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to apply cap override');
      setBoostingInstrument(null);
      await fetchDailyCapStatus(selectedCapDay);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    } finally {
      setSavingBoost(false);
    }
  };

  const handleResetCapOverride = async (instrument: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/signal-cap/override/${encodeURIComponent(instrument)}`, {
        method: 'DELETE'
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to reset cap override');
      await fetchDailyCapStatus(selectedCapDay);
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const [showAddAccountModal, setShowAddAccountModal] = useState(false);
  const [newAccName, setNewAccName] = useState('');
  const [newAccEmail, setNewAccEmail] = useState('');
  const [newAccRole, setNewAccRole] = useState<'trader' | 'admin'>('trader');
  const [newAccTier, setNewAccTier] = useState<'free' | 'forex_only' | 'futures_forex'>('futures_forex');

  const handleSuperCreateAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAccName || !newAccEmail) {
      alert('Please provide display name and email');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/super-admin/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newAccName,
          email: newAccEmail,
          role: newAccRole,
          tier: newAccTier
        })
      });
      const resData = await res.json();
      if (!res.ok) throw new Error(resData.error || 'Failed to create account');

      setShowAddAccountModal(false);
      setNewAccName('');
      setNewAccEmail('');
      setNewAccRole('trader');
      setNewAccTier('futures_forex');
      alert(`✅ ${newAccRole.toUpperCase()} account for "${newAccName}" created successfully!`);
      fetchSuperAdminData();
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleSentinelScan = async () => {
    const ok = window.confirm('⚠️ CONFIRM MANUAL SCAN: Are you sure you want to trigger a manual Sentinel scan?');
    if (!ok) return;

    try {
      setSentinelScanning(true);
      const res = await fetch(`${API_BASE}/api/super-admin/sentinel/scan`, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Scan failed');
      alert(`✅ Sentinel scan completed! ${data.result?.stats?.created || 0} signals created.`);
      fetchSentinelData();
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    } finally {
      setSentinelScanning(false);
    }
  };

  const [mannaSndScanning, setMannaSndScanning] = useState(false);

  const handleMannaSndScan = async (market: 'both' | 'forex' | 'futures' = 'both', force: boolean = false) => {
    const scopeLabel = market === 'both' 
      ? 'ALL ASSETS (Forex & CME Futures)' 
      : market === 'forex' 
      ? 'FOREX PAIRS ONLY' 
      : 'CME FUTURES ONLY';
    const ok = window.confirm(`⚠️ CONFIRM MANUAL SCAN: Are you sure you want to trigger a manual Manna SnD scan for ${scopeLabel}?`);
    if (!ok) return;

    try {
      setMannaSndScanning(true);
      const res = await fetch(`${API_BASE}/api/super-admin/manna-snd/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ market, force })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Scan failed');
      const stats = data.result?.stats || {};
      const total = (stats.futuresDiscovered || 0) + (stats.forexDiscovered || 0);
      const pub = (stats.futuresPublished || 0) + (stats.forexPublished || 0);
      const label = market === 'both' ? 'All (Forex + CME)' : market === 'forex' ? 'Forex Only' : 'Futures Only';
      alert(`✅ Manna SnD Scan Completed (${label})!\n\n• Candidates Analyzed: ${total}\n• Signals Published: ${pub}\n• New Signals: ${stats.created || 0}\n• Preserved: ${stats.preserved || 0}\n• Invalidated: ${stats.invalidated || 0}\n• Scope: ${data.scope?.toUpperCase() || label.toUpperCase()}`);
      fetchSuperAdminData();
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    } finally {
      setMannaSndScanning(false);
    }
  };

  useEffect(() => {
    fetchSuperAdminData();
    fetchSuperStrategies();
    fetchSentinelData();
    fetchTuningData();
    fetchClientAccuracy();
    fetchLatestAuditReport();
    fetchDailyCapStatus();
    fetchTwelveDataUsage();
    fetchCtraderStatus();
    return startVisibilityPoll(() => {
      fetchSuperAdminData();
      fetchSentinelData();
      fetchCtraderStatus();
    }, 30000, { immediate: false, wakeOnSseEvents: true });
  }, []);

  const roster = data?.roster || [];
  const adminLogs = data?.adminLogs || [];
  const metrics = data?.metrics || {};
  const marketing = data?.marketing || {};
  const heatmap = data?.heatmap || {};

  const superAdminTabsConfig: AdminTabConfig[] = [
    { id: 'overview', label: 'Mission Control', icon: '🎛️' },
    { id: 'broker_feed', label: 'Broker Auto-Execution', icon: '⚡', color: '#10b981' },
    { id: 'daily_ledger', label: 'Daily Ledger & Record Wall', icon: '📜', color: '#00e5ff' },
    { id: 'assets', label: 'Asset & Signal Visibility', icon: '🎯', color: '#6366f1' },
    { id: 'strategy_comparison', label: 'Strategy Analytics', icon: '⚔️', color: '#ffab00' },
    { id: 'confluence_tracker', label: 'Confluence Lab', icon: '🧭', color: '#00e676' },
    { id: 'sentinel', label: 'Manna Elite Tuning', icon: '🤖', count: sentinelSetups.length, color: '#ce93d8' },
    { id: 'roster', label: 'User & Admin Roster', icon: '👥', count: roster.length, color: '#b388ff' },
    { id: 'notifications', label: 'Notification Governance', icon: '📡', color: '#29b6f6' },
    { id: 'strategies', label: 'Strategy Controls', icon: '⚙️', count: strategiesList.length, color: '#ffab00' },
    { id: 'marketing', label: 'Marketing & Funnel', icon: '📈', color: '#00e676' },
    { id: 'heatmap', label: 'Usage Heatmap', icon: '📊', color: '#00e5ff' },
    { id: 'admin_audit', label: 'Admin Audit', icon: '🛡️', count: adminLogs.length, color: '#ffab00' },
    { id: 'client_accuracy', label: 'Client Accuracy', icon: '🏷️', color: '#00e676' },
    { id: 'exclusive_signals', label: 'Classified Intel', icon: '🛡️', color: '#8b5cf6' },
  ];

  return (
    <div className="console-unified-shell super-admin-panel">
      <AdminHeader
        currentConsole="super_admin"
        userName={user?.name || 'Super Admin'}
        userEmail={user?.email}
        isSuperAdminUser={true}
        tabs={superAdminTabsConfig}
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        onOpenCommandCenter={() => setIsCommandCenterOpen(true)}
        onLogout={() => { logout(); navigate('/login'); }}
        twelveDataUsage={twelveDataUsage}
        onRefreshTwelveData={() => fetchTwelveDataUsage(true)}
        ctraderStatus={ctraderStatus}
        onOpenCtraderModal={() => { setCtraderFeedback(null); setIsCtraderModalOpen(true); }}
      />

      <AdminCommandCenter
        isOpen={isCommandCenterOpen}
        onClose={() => setIsCommandCenterOpen(false)}
        currentConsole="super_admin"
        isSuperAdminUser={true}
        onSelectTab={handleSelectTab}
        onTriggerAction={handleCommandAction}
      />

      <main className="container" style={{ maxWidth: '1540px', margin: '20px auto', padding: '0 24px' }}>
        {ctraderStatus && (!ctraderStatus.connected || ctraderStatus.expiringSoon) && (
          <div
            className="font-mono"
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '16px',
              padding: '12px 16px',
              marginBottom: '16px',
              borderRadius: '10px',
              background: !ctraderStatus.connected
                ? 'rgba(239, 68, 68, 0.14)'
                : 'rgba(245, 158, 11, 0.14)',
              border: !ctraderStatus.connected
                ? '1px solid rgba(239, 68, 68, 0.5)'
                : '1px solid rgba(245, 158, 11, 0.5)',
              color: !ctraderStatus.connected ? '#fecaca' : '#fde68a',
              fontSize: '0.82rem',
            }}
          >
            <div>
              <strong>
                {!ctraderStatus.connected
                  ? '🔴 IC MARKETS cTRADER OFFLINE (FALLBACK: TWELVE DATA): '
                  : `⚠️ cTRADER TOKEN EXPIRES IN ${ctraderStatus.daysRemaining} DAYS: `}
              </strong>
              <span>
                {!ctraderStatus.connected
                  ? ctraderStatus.lastRefreshError || 'Forex charts fell back to Twelve Data. Refresh or paste a new cTrader token pair.'
                  : 'Auto-renewal runs every 6 hours, or you can refresh/update tokens right now.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => { setCtraderFeedback(null); setIsCtraderModalOpen(true); }}
              style={{
                whiteSpace: 'nowrap',
                padding: '6px 12px',
                borderRadius: '6px',
                border: '1px solid rgba(255,255,255,0.28)',
                background: 'rgba(15, 23, 42, 0.75)',
                color: '#fff',
                fontWeight: 700,
                cursor: 'pointer',
                fontSize: '0.76rem',
              }}
            >
              Manage cTrader Tokens
            </button>
          </div>
        )}

        {isCtraderModalOpen && (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              background: 'rgba(2, 6, 23, 0.78)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '20px',
            }}
            onClick={() => setIsCtraderModalOpen(false)}
          >
            <div
              className="font-mono"
              style={{
                width: '100%',
                maxWidth: '560px',
                background: '#0b1220',
                border: '1px solid rgba(148, 163, 184, 0.28)',
                borderRadius: '14px',
                padding: '22px',
                color: '#e2e8f0',
                boxShadow: '0 24px 60px rgba(0, 0, 0, 0.55)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                <h3 style={{ margin: 0, fontSize: '1rem', color: '#f8fafc' }}>
                  🔌 IC Markets cTrader OAuth & Auto-Renewal
                </h3>
                <button
                  type="button"
                  onClick={() => setIsCtraderModalOpen(false)}
                  style={{ background: 'transparent', border: 'none', color: '#94a3b8', fontSize: '1.1rem', cursor: 'pointer' }}
                >
                  ✕
                </button>
              </div>

              {ctraderStatus && (
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '10px',
                    padding: '12px',
                    borderRadius: '8px',
                    background: 'rgba(15, 23, 42, 0.75)',
                    border: '1px solid rgba(148, 163, 184, 0.16)',
                    fontSize: '0.78rem',
                    marginBottom: '14px',
                  }}
                >
                  <div>
                    <span style={{ color: '#94a3b8' }}>Status: </span>
                    <strong style={{ color: ctraderStatus.connected ? '#34d399' : '#f87171' }}>
                      {ctraderStatus.connected ? 'CONNECTED' : 'OFFLINE (TWELVE DATA)'}
                    </strong>
                  </div>
                  <div>
                    <span style={{ color: '#94a3b8' }}>Days Left: </span>
                    <strong style={{ color: ctraderStatus.expiringSoon ? '#fbbf24' : '#34d399' }}>
                      {ctraderStatus.daysRemaining !== null ? `${ctraderStatus.daysRemaining}d` : 'Unknown'}
                    </strong>
                  </div>
                  <div>
                    <span style={{ color: '#94a3b8' }}>Account: </span>
                    <span>{ctraderStatus.accountId} ({ctraderStatus.environment})</span>
                  </div>
                  <div>
                    <span style={{ color: '#94a3b8' }}>Storage: </span>
                    <span>{ctraderStatus.tokenSource}</span>
                  </div>
                  {ctraderStatus.expiresAt && (
                    <div style={{ gridColumn: '1 / -1', color: '#94a3b8' }}>
                      Expires: <span style={{ color: '#cbd5e1' }}>{new Date(ctraderStatus.expiresAt).toLocaleString()}</span>
                    </div>
                  )}
                  {ctraderStatus.lastRefreshError && (
                    <div style={{ gridColumn: '1 / -1', color: '#fca5a5' }}>
                      Last Error: {ctraderStatus.lastRefreshError}
                    </div>
                  )}
                </div>
              )}

              {ctraderFeedback && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: '8px',
                    marginBottom: '14px',
                    fontSize: '0.78rem',
                    background: ctraderFeedback.type === 'success' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(239, 68, 68, 0.14)',
                    border: ctraderFeedback.type === 'success' ? '1px solid rgba(16, 185, 129, 0.45)' : '1px solid rgba(239, 68, 68, 0.45)',
                    color: ctraderFeedback.type === 'success' ? '#6ee7b7' : '#fca5a5',
                  }}
                >
                  {ctraderFeedback.text}
                </div>
              )}

              <div style={{ display: 'flex', gap: '10px', marginBottom: '18px' }}>
                <button
                  type="button"
                  disabled={ctraderBusy}
                  onClick={handleForceRefreshCtrader}
                  style={{
                    flex: 1,
                    padding: '9px 12px',
                    borderRadius: '8px',
                    border: '1px solid rgba(16, 185, 129, 0.5)',
                    background: 'rgba(16, 185, 129, 0.18)',
                    color: '#6ee7b7',
                    fontWeight: 700,
                    cursor: ctraderBusy ? 'not-allowed' : 'pointer',
                    fontSize: '0.8rem',
                  }}
                >
                  {ctraderBusy ? 'Refreshing...' : '🔄 Auto-Refresh Token Now'}
                </button>
              </div>

              <form onSubmit={handleSaveManualCtraderTokens} style={{ borderTop: '1px solid rgba(148,163,184,0.18)', paddingTop: '14px' }}>
                <div style={{ fontSize: '0.76rem', color: '#94a3b8', marginBottom: '10px' }}>
                  Zero-Deploy Override — Paste fresh tokens from cTrader Open API Playground (saved to DB & reconnected live):
                </div>
                <label style={{ display: 'block', fontSize: '0.74rem', color: '#cbd5e1', marginBottom: '4px' }}>
                  Access Token
                </label>
                <input
                  type="text"
                  value={manualAccessToken}
                  onChange={(e) => setManualAccessToken(e.target.value)}
                  placeholder="Paste new cTrader Access Token"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid rgba(148,163,184,0.3)',
                    background: '#0f172a',
                    color: '#f8fafc',
                    marginBottom: '10px',
                    fontSize: '0.78rem',
                  }}
                />
                <label style={{ display: 'block', fontSize: '0.74rem', color: '#cbd5e1', marginBottom: '4px' }}>
                  Refresh Token
                </label>
                <input
                  type="text"
                  value={manualRefreshToken}
                  onChange={(e) => setManualRefreshToken(e.target.value)}
                  placeholder="Paste new cTrader Refresh Token"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: '8px 10px',
                    borderRadius: '6px',
                    border: '1px solid rgba(148,163,184,0.3)',
                    background: '#0f172a',
                    color: '#f8fafc',
                    marginBottom: '12px',
                    fontSize: '0.78rem',
                  }}
                />
                <button
                  type="submit"
                  disabled={ctraderBusy || !manualAccessToken.trim()}
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: '8px',
                    border: '1px solid rgba(56, 189, 248, 0.5)',
                    background: 'rgba(56, 189, 248, 0.16)',
                    color: '#7dd3fc',
                    fontWeight: 700,
                    cursor: ctraderBusy || !manualAccessToken.trim() ? 'not-allowed' : 'pointer',
                    fontSize: '0.8rem',
                  }}
                >
                  {ctraderBusy ? 'Saving & Reconnecting...' : '💾 Save Tokens & Reconnect Live'}
                </button>
              </form>
            </div>
          </div>
        )}
        <TradingStyleComparisonCard />
        {/* LANDING SECTION: MISSION CONTROL DESTINATION TILES */}
        {activeTab === 'overview' && (
          <>
          <AdminLandingTiles
            currentConsole="super_admin"
            onNavigateTab={handleSelectTab}
            vaultData={{
              sentinelSetupsCount: sentinelSetups.length,
              sentinelWinRate: sentinelAnalytics?.winRate || 0,
              estimatedMRR: marketing.estimatedMRR || 0,
              onlineTradersCount: metrics.onlineCount || 0,
              rosterCount: roster.length,
              strategiesCount: strategiesList.length,
              adminLogsCount: adminLogs.length,
              auditReportNumber: auditReport?.report_number || auditReport?.reportNumber,
              onDownloadAuditPdf: () => downloadReportPdf(),
              onTriggerTwelveDataRefresh: () => fetchTwelveDataUsage(true)
            }}
          />
          <div style={{ marginTop: '18px' }}>
            <EdgeFinderRolloutCard />
          </div>
          </>
        )}

        {/* SUBTAB HEADER CONTROLS (Displayed when navigating into submodules) */}
        {activeTab !== 'overview' && (
          <>
            {/* LIVE FOREX MARKET FEED & API CREDITS BANNER */}
            <div className="font-mono" style={{
              background: 'linear-gradient(90deg, rgba(0, 229, 255, 0.08) 0%, rgba(124, 77, 255, 0.08) 100%)',
              border: '1px solid rgba(0, 229, 255, 0.3)',
              borderRadius: '10px',
              padding: '12px 18px',
              marginBottom: '18px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '12px'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span style={{ fontSize: '1.4rem' }}>⚡</span>
                <div>
                  <div style={{ fontWeight: 800, fontSize: '0.92rem', color: '#00e5ff', letterSpacing: '0.02em' }}>
                    PRIMARY FEED: IC MARKETS CTRADER (FOREX UNLIMITED) &amp; IBKR/YAHOO (FUTURES)
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#a0aec0' }}>
                    IC Markets Raw ECN Spreads • Twelve Data Reserve Quota preserved
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '20px' }}>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '0.72rem', color: '#888', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Credits Left Today
                  </div>
                  <div style={{
                    fontSize: '1.15rem',
                    fontWeight: 900,
                    color: (twelveDataUsage?.credits_left_today ?? 800) < 100 ? '#ff1744' : '#00e676'
                  }}>
                    {twelveDataUsage ? `${twelveDataUsage.credits_left_today} / ${twelveDataUsage.plan_daily_limit}` : 'Checking...'}
                  </div>
                </div>

                <div style={{ textAlign: 'right', borderLeft: '1px solid rgba(255,255,255,0.1)', paddingLeft: '16px' }}>
                  <div style={{ fontSize: '0.72rem', color: '#888', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    Used Today (Min Usage)
                  </div>
                  <div style={{ fontSize: '0.95rem', fontWeight: 700, color: '#e0e0e0' }}>
                    {twelveDataUsage ? `${twelveDataUsage.daily_usage} used (${twelveDataUsage.current_usage}/${twelveDataUsage.plan_limit} min)` : '...'}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => fetchTwelveDataUsage(true)}
                  style={{
                    background: 'rgba(0, 229, 255, 0.15)',
                    border: '1px solid #00e5ff',
                    color: '#00e5ff',
                    borderRadius: '6px',
                    padding: '6px 12px',
                    fontSize: '0.75rem',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                  title="Refresh live Twelve Data credits"
                >
                  🔄 Refresh
                </button>
              </div>
            </div>

            {/* High-Level Executive Summary Cards */}
            <div className="stat-grid-4 font-mono">
              <div className="stat-box" style={{ borderColor: '#ce93d8', background: 'rgba(156, 39, 176, 0.05)' }}>
                <div className="stat-box-title">🎯 Manna Elite v1.2 Signals</div>
                <div className="stat-box-value" style={{ color: '#ce93d8' }}>{sentinelSetups.length}</div>
              </div>

              <div className="stat-box" style={{ borderColor: '#00e676', background: 'rgba(0, 230, 118, 0.05)' }}>
                <div className="stat-box-title">🏆 Manna Elite v1.2 Win Rate</div>
                <div className="stat-box-value" style={{ color: '#00e676' }}>{sentinelAnalytics?.winRate || 0}%</div>
              </div>

              <div className="stat-box" style={{ borderColor: '#00e5ff', background: 'rgba(0, 229, 255, 0.05)' }}>
                <div className="stat-box-title">💵 Estimated MRR</div>
                <div className="stat-box-value" style={{ color: '#00e5ff' }}>${marketing.estimatedMRR || 0}</div>
              </div>

              <div className="stat-box" style={{ borderColor: '#ffab00', background: 'rgba(255, 171, 0, 0.05)' }}>
                <div className="stat-box-title">🟢 Currently Online</div>
                <div className="stat-box-value" style={{ color: '#ffab00' }}>{metrics.onlineCount || 0}</div>
              </div>
            </div>

            {/* SYSTEM MAINTENANCE MODE CONTROL CARD */}
            <MaintenanceControlCard />
          </>
        )}

        {/* TAB: Asset & Signal Visibility Hub */}
        {activeTab === 'assets' && (
          <div style={{ marginBottom: '24px' }}>
            <AssetControlHub />
          </div>
        )}

        {/* TAB: Telegram Feature Toggles */}
        {activeTab === 'notifications' && (
          <div id="notif-tab-section" className="font-mono">
            {/* Header & Controls */}
            <div className="super-card font-mono" style={{ borderColor: '#29b6f6', background: 'rgba(41, 182, 246, 0.06)', marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div>
                  <h2 style={{ margin: 0, color: '#29b6f6', display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span>📡</span> TELEGRAM MULTI-MARKET BROADCAST CONTROL CENTER
                  </h2>
                  <p style={{ margin: '6px 0 0 0', fontSize: '0.82rem', color: '#aaa', lineHeight: '1.4' }}>
                    Granularly toggle <b>Signals</b>, <b>Trade Management</b>, and <b>Status Updates</b> globally, per-market (<b>Futures</b>, <b>Forex</b>), or for <b>custom markets</b>. All toggle states are saved to persistent database &amp; disk snapshot and remembered across Render server reboots.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setShowAddMarketModal(true)}
                    style={{ padding: '7px 16px', background: 'rgba(0, 230, 118, 0.15)', border: '1px solid #00e676', color: '#00e676', borderRadius: '6px', cursor: 'pointer', fontWeight: 800, fontSize: '0.82rem' }}
                  >
                    ➕ Add New Market
                  </button>
                  <button
                    type="button"
                    onClick={fetchNotifSettings}
                    style={{ padding: '7px 16px', background: 'rgba(41, 182, 246, 0.15)', border: '1px solid #29b6f6', color: '#29b6f6', borderRadius: '6px', cursor: 'pointer', fontWeight: 800, fontSize: '0.82rem' }}
                  >
                    🔄 Refresh Toggles
                  </button>
                </div>
              </div>
            </div>

            {/* Add Market Modal */}
            {showAddMarketModal && (
              <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '20px' }}>
                <div className="super-card font-mono" style={{ maxWidth: '480px', width: '100%', borderColor: '#00e676', background: '#0d061a', padding: '24px' }}>
                  <h3 style={{ margin: '0 0 12px 0', color: '#00e676' }}>➕ Register New Market Stream</h3>
                  <p style={{ fontSize: '0.8rem', color: '#aaa', marginBottom: '16px' }}>
                    Adding a market automatically creates its dedicated <b>Signals</b>, <b>Manage</b>, and <b>Status</b> toggles in the database with reboot persistence.
                  </p>
                  <form onSubmit={handleRegisterMarket}>
                    <div style={{ marginBottom: '14px' }}>
                      <label style={{ display: 'block', fontSize: '0.78rem', color: '#ccc', marginBottom: '6px' }}>Market Identifier (Code)</label>
                      <input
                        type="text"
                        placeholder="e.g. crypto, indices, commodities"
                        value={newMarketName}
                        onChange={e => setNewMarketName(e.target.value)}
                        required
                        style={{ width: '100%', padding: '10px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '6px', color: '#fff', boxSizing: 'border-box' }}
                      />
                    </div>
                    <div style={{ marginBottom: '20px' }}>
                      <label style={{ display: 'block', fontSize: '0.78rem', color: '#ccc', marginBottom: '6px' }}>Display Label (Optional)</label>
                      <input
                        type="text"
                        placeholder="e.g. Crypto Majors, US Indices"
                        value={newMarketLabel}
                        onChange={e => setNewMarketLabel(e.target.value)}
                        style={{ width: '100%', padding: '10px', background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '6px', color: '#fff', boxSizing: 'border-box' }}
                      />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                      <button
                        type="button"
                        onClick={() => setShowAddMarketModal(false)}
                        style={{ padding: '8px 16px', background: 'transparent', border: '1px solid #666', color: '#ccc', borderRadius: '6px', cursor: 'pointer' }}
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={notifSaving === 'new_market'}
                        style={{ padding: '8px 20px', background: '#00e676', border: 'none', color: '#000', borderRadius: '6px', fontWeight: 800, cursor: 'pointer' }}
                      >
                        {notifSaving === 'new_market' ? 'Saving…' : 'Register Market'}
                      </button>
                    </div>
                  </form>
                </div>
              </div>
            )}

            {notifLoading && (
              <p style={{ color: '#888', textAlign: 'center', padding: '30px' }}>Loading broadcast feature toggles…</p>
            )}

            {!notifLoading && (
              <>
                {/* ── SECTION 1: GLOBAL MASTER CATEGORY TOGGLES ── */}
                <div className="super-card font-mono" style={{ borderColor: '#7c4dff', background: 'rgba(124, 77, 255, 0.05)', marginBottom: '24px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
                    <h3 style={{ margin: 0, color: '#b388ff', fontSize: '1rem' }}>🌐 GLOBAL MASTER CATEGORY SWITCHES</h3>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button
                        type="button"
                        onClick={() => handleBulkToggle({ category: 'master' }, true)}
                        style={{ padding: '4px 10px', fontSize: '0.72rem', background: 'rgba(0, 230, 118, 0.15)', border: '1px solid #00e676', color: '#00e676', borderRadius: '4px', cursor: 'pointer', fontWeight: 700 }}
                      >
                        Turn All ON
                      </button>
                      <button
                        type="button"
                        onClick={() => handleBulkToggle({ category: 'master' }, false)}
                        style={{ padding: '4px 10px', fontSize: '0.72rem', background: 'rgba(255, 23, 68, 0.15)', border: '1px solid #ff1744', color: '#ff5252', borderRadius: '4px', cursor: 'pointer', fontWeight: 700 }}
                      >
                        Turn All OFF
                      </button>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px' }}>
                    {[
                      { key: 'notify_all_signal', icon: '🟡', title: 'ALL SIGNALS (GLOBAL)', desc: 'Master toggle for all new trade alerts across every market', color: '#ffd54f' },
                      { key: 'notify_all_manage', icon: '🛡️', title: 'ALL TRADE MANAGEMENT (GLOBAL)', desc: 'Master toggle for Invalidations, BE, TP1, TP2, and Superseded cancels', color: '#29b6f6' },
                      { key: 'notify_all_status', icon: '⚡', title: 'ALL STATUS UPDATES (GLOBAL)', desc: 'Master toggle for Order Filled, Stop Loss Hit, and Breakeven Exits', color: '#00e676' },
                    ].map(item => {
                      const setting = notifSettings.find(s => s.key === item.key);
                      const isEnabled = setting ? setting.enabled : true;
                      return (
                        <div
                          key={item.key}
                          style={{
                            padding: '16px',
                            borderRadius: '8px',
                            border: isEnabled ? `1px solid ${item.color}55` : '1px solid rgba(255,255,255,0.08)',
                            background: isEnabled ? `${item.color}10` : 'rgba(255,255,255,0.02)',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '12px'
                          }}
                        >
                          <div>
                            <div style={{ fontWeight: 800, fontSize: '0.88rem', color: isEnabled ? item.color : '#888' }}>
                              {item.icon} {item.title}
                            </div>
                            <div style={{ fontSize: '0.72rem', color: '#888', marginTop: '4px' }}>{item.desc}</div>
                          </div>
                          <button
                            type="button"
                            disabled={notifSaving === item.key}
                            onClick={() => toggleNotifSetting(item.key, !isEnabled)}
                            style={{
                              padding: '6px 14px',
                              borderRadius: '6px',
                              border: isEnabled ? '1px solid #00e676' : '1px solid #ff1744',
                              background: isEnabled ? 'rgba(0, 230, 118, 0.2)' : 'rgba(255, 23, 68, 0.15)',
                              color: isEnabled ? '#00e676' : '#ff5252',
                              fontWeight: 800,
                              cursor: notifSaving === item.key ? 'wait' : 'pointer',
                              fontSize: '0.78rem',
                              minWidth: '78px'
                            }}
                          >
                            {notifSaving === item.key ? '…' : isEnabled ? '🟢 ON' : '🔴 OFF'}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* ── SECTION 2: PER-MARKET STREAM MATRIX ── */}
                <div className="super-card font-mono" style={{ borderColor: '#ffd54f', background: 'rgba(255, 213, 79, 0.04)', marginBottom: '24px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '16px' }}>
                    <div>
                      <h3 style={{ margin: 0, color: '#ffd54f', fontSize: '1rem' }}>📊 PER-MARKET CONTROL MATRIX</h3>
                      <p style={{ margin: '4px 0 0 0', fontSize: '0.76rem', color: '#aaa' }}>
                        Independently toggle Signals, Management, and Status for Futures, Forex, and any dynamically added market.
                      </p>
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
                    {registeredMarkets.map(m => {
                      const mKey = m.market.toLowerCase().trim();
                      const masterKey = `market_${mKey}_all`;
                      const sigKey = `${mKey}_signals`;
                      const manKey = `${mKey}_manage`;
                      const statKey = `${mKey}_status`;

                      const masterSetting = notifSettings.find(s => s.key === masterKey);
                      const isMasterOn = masterSetting ? masterSetting.enabled : true;

                      const sigSetting = notifSettings.find(s => s.key === sigKey);
                      const isSigOn = sigSetting ? sigSetting.enabled : true;

                      const manSetting = notifSettings.find(s => s.key === manKey);
                      const isManOn = manSetting ? manSetting.enabled : true;

                      const statSetting = notifSettings.find(s => s.key === statKey);
                      const isStatOn = statSetting ? statSetting.enabled : true;

                      const isCustom = mKey !== 'futures' && mKey !== 'forex';

                      return (
                        <div
                          key={mKey}
                          style={{
                            background: 'rgba(15, 6, 32, 0.85)',
                            border: isMasterOn ? '1px solid rgba(255, 213, 79, 0.35)' : '1px solid rgba(255,255,255,0.08)',
                            borderRadius: '10px',
                            padding: '16px',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '12px'
                          }}
                        >
                          {/* Market Card Header */}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: '10px' }}>
                            <div>
                              <span style={{ fontSize: '0.7rem', textTransform: 'uppercase', padding: '2px 8px', borderRadius: '4px', background: isCustom ? 'rgba(156, 39, 176, 0.2)' : 'rgba(41, 182, 246, 0.2)', color: isCustom ? '#ce93d8' : '#29b6f6', fontWeight: 800 }}>
                                {isCustom ? 'CUSTOM MARKET' : 'CORE MARKET'}
                              </span>
                              <div style={{ fontWeight: 900, color: '#fff', fontSize: '1.05rem', marginTop: '4px' }}>
                                {m.label || mKey.toUpperCase()}
                              </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              {isCustom && (
                                <button
                                  type="button"
                                  title="Delete Custom Market"
                                  onClick={() => handleDeleteMarket(mKey)}
                                  style={{ padding: '4px 8px', background: 'rgba(255,23,68,0.15)', border: '1px solid #ff1744', color: '#ff5252', borderRadius: '4px', cursor: 'pointer', fontSize: '0.75rem' }}
                                >
                                  🗑️
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={notifSaving === masterKey}
                                onClick={() => toggleNotifSetting(masterKey, !isMasterOn)}
                                style={{
                                  padding: '5px 12px',
                                  borderRadius: '5px',
                                  border: isMasterOn ? '1px solid #00e676' : '1px solid #ff1744',
                                  background: isMasterOn ? 'rgba(0, 230, 118, 0.15)' : 'rgba(255, 23, 68, 0.15)',
                                  color: isMasterOn ? '#00e676' : '#ff5252',
                                  fontWeight: 800,
                                  fontSize: '0.75rem',
                                  cursor: notifSaving === masterKey ? 'wait' : 'pointer'
                                }}
                              >
                                {isMasterOn ? '🟢 MARKET ACTIVE' : '🔴 MUTED'}
                              </button>
                            </div>
                          </div>

                          {/* 3 Streams inside Market */}
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {/* Signals */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: isSigOn ? 'rgba(255, 213, 79, 0.06)' : 'rgba(255,255,255,0.02)', borderRadius: '6px', border: isSigOn ? '1px solid rgba(255, 213, 79, 0.2)' : '1px solid rgba(255,255,255,0.05)' }}>
                              <div>
                                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: isSigOn ? '#ffd54f' : '#777' }}>🟡 Signals (SIGNAL)</div>
                                <div style={{ fontSize: '0.68rem', color: '#666' }}>New setup alerts for {m.label}</div>
                              </div>
                              <button
                                type="button"
                                disabled={notifSaving === sigKey}
                                onClick={() => toggleNotifSetting(sigKey, !isSigOn)}
                                style={{ padding: '4px 10px', borderRadius: '4px', border: isSigOn ? '1px solid #00e676' : '1px solid #ff1744', background: isSigOn ? 'rgba(0,230,118,0.15)' : 'rgba(255,23,68,0.15)', color: isSigOn ? '#00e676' : '#ff5252', fontWeight: 800, fontSize: '0.72rem', cursor: notifSaving === sigKey ? 'wait' : 'pointer' }}
                              >
                                {isSigOn ? 'ON' : 'OFF'}
                              </button>
                            </div>

                            {/* Management */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: isManOn ? 'rgba(41, 182, 246, 0.06)' : 'rgba(255,255,255,0.02)', borderRadius: '6px', border: isManOn ? '1px solid rgba(41, 182, 246, 0.2)' : '1px solid rgba(255,255,255,0.05)' }}>
                              <div>
                                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: isManOn ? '#29b6f6' : '#777' }}>🛡️ Management (MANAGE)</div>
                                <div style={{ fontSize: '0.68rem', color: '#666' }}>Invalidations, BE, TP1 &amp; TP2 for {m.label}</div>
                              </div>
                              <button
                                type="button"
                                disabled={notifSaving === manKey}
                                onClick={() => toggleNotifSetting(manKey, !isManOn)}
                                style={{ padding: '4px 10px', borderRadius: '4px', border: isManOn ? '1px solid #00e676' : '1px solid #ff1744', background: isManOn ? 'rgba(0,230,118,0.15)' : 'rgba(255,23,68,0.15)', color: isManOn ? '#00e676' : '#ff5252', fontWeight: 800, fontSize: '0.72rem', cursor: notifSaving === manKey ? 'wait' : 'pointer' }}
                              >
                                {isManOn ? 'ON' : 'OFF'}
                              </button>
                            </div>

                            {/* Status */}
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: isStatOn ? 'rgba(0, 230, 118, 0.06)' : 'rgba(255,255,255,0.02)', borderRadius: '6px', border: isStatOn ? '1px solid rgba(0, 230, 118, 0.2)' : '1px solid rgba(255,255,255,0.05)' }}>
                              <div>
                                <div style={{ fontSize: '0.8rem', fontWeight: 700, color: isStatOn ? '#00e676' : '#777' }}>⚡ Status Updates (STATUS)</div>
                                <div style={{ fontSize: '0.68rem', color: '#666' }}>Order Fill, Stop Loss &amp; BE exits for {m.label}</div>
                              </div>
                              <button
                                type="button"
                                disabled={notifSaving === statKey}
                                onClick={() => toggleNotifSetting(statKey, !isStatOn)}
                                style={{ padding: '4px 10px', borderRadius: '4px', border: isStatOn ? '1px solid #00e676' : '1px solid #ff1744', background: isStatOn ? 'rgba(0,230,118,0.15)' : 'rgba(255,23,68,0.15)', color: isStatOn ? '#00e676' : '#ff5252', fontWeight: 800, fontSize: '0.72rem', cursor: notifSaving === statKey ? 'wait' : 'pointer' }}
                              >
                                {isStatOn ? 'ON' : 'OFF'}
                              </button>
                            </div>
                          </div>

                          {/* Quick Market Actions */}
                          <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
                            <button
                              type="button"
                              onClick={() => handleBulkToggle({ market: mKey }, true)}
                              style={{ flex: 1, padding: '4px', fontSize: '0.68rem', background: 'rgba(0,230,118,0.1)', border: '1px solid rgba(0,230,118,0.3)', color: '#00e676', borderRadius: '4px', cursor: 'pointer' }}
                            >
                              Enable All {m.label}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleBulkToggle({ market: mKey }, false)}
                              style={{ flex: 1, padding: '4px', fontSize: '0.68rem', background: 'rgba(255,23,68,0.1)', border: '1px solid rgba(255,23,68,0.3)', color: '#ff5252', borderRadius: '4px', cursor: 'pointer' }}
                            >
                              Mute All {m.label}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* ── SECTION 3: GRANULAR ACTION EVENT TOGGLES ── */}
                <div className="super-card font-mono" style={{ borderColor: '#29b6f6', background: 'rgba(41, 182, 246, 0.04)' }}>
                  <h3 style={{ margin: '0 0 16px 0', color: '#29b6f6', fontSize: '1rem' }}>⚙️ GRANULAR ACTION EVENT TOGGLES</h3>

                  {/* Grouped Lists */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
                    {/* MANAGE Group (Highlight Pre-Entry Invalidation) */}
                    <div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#29b6f6', textTransform: 'uppercase', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span>🛡️</span> TRADE MANAGEMENT ACTIONS (MANAGE)
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {notifSettings
                          .filter(s => s.category === 'manage' && s.market === 'all')
                          .map(s => (
                            <div
                              key={s.key}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '12px 16px',
                                borderRadius: '8px',
                                border: s.enabled ? '1px solid rgba(41, 182, 246, 0.35)' : '1px solid rgba(255,255,255,0.08)',
                                background: s.key === 'notify_invalidation' ? (s.enabled ? 'rgba(41, 182, 246, 0.12)' : 'rgba(255,255,255,0.03)') : (s.enabled ? 'rgba(41, 182, 246, 0.06)' : 'rgba(255,255,255,0.03)'),
                                gap: '16px',
                                flexWrap: 'wrap'
                              }}
                            >
                              <div style={{ flex: 1, minWidth: '220px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <span style={{ fontWeight: 800, color: s.enabled ? '#e0e0e0' : '#888', fontSize: '0.88rem' }}>{s.label}</span>
                                  <span style={{ fontSize: '0.68rem', padding: '1px 6px', borderRadius: '3px', background: 'rgba(41, 182, 246, 0.2)', color: '#29b6f6', fontWeight: 800 }}>MANAGE</span>
                                </div>
                                <div style={{ fontSize: '0.74rem', color: '#888', marginTop: '3px' }}>{s.description}</div>
                                <div style={{ fontSize: '0.68rem', color: '#555', marginTop: '2px', fontFamily: 'monospace' }}>{s.key}</div>
                              </div>
                              <button
                                type="button"
                                disabled={notifSaving === s.key}
                                onClick={() => toggleNotifSetting(s.key, !s.enabled)}
                                style={{
                                  padding: '6px 16px',
                                  borderRadius: '6px',
                                  border: s.enabled ? '1px solid #00e676' : '1px solid #ff1744',
                                  background: s.enabled ? 'rgba(0, 230, 118, 0.18)' : 'rgba(255, 23, 68, 0.15)',
                                  color: s.enabled ? '#00e676' : '#ff5252',
                                  fontWeight: 800,
                                  cursor: notifSaving === s.key ? 'wait' : 'pointer',
                                  fontSize: '0.78rem',
                                  minWidth: '85px'
                                }}
                              >
                                {notifSaving === s.key ? '…' : s.enabled ? '🟢 ON' : '🔴 OFF'}
                              </button>
                            </div>
                          ))}
                      </div>
                    </div>

                    {/* STATUS Group */}
                    <div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#00e676', textTransform: 'uppercase', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span>⚡</span> LIFECYCLE &amp; EXECUTION STATUS UPDATES (STATUS)
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {notifSettings
                          .filter(s => s.category === 'status' && s.market === 'all')
                          .map(s => (
                            <div
                              key={s.key}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '12px 16px',
                                borderRadius: '8px',
                                border: s.enabled ? '1px solid rgba(0, 230, 118, 0.35)' : '1px solid rgba(255,255,255,0.08)',
                                background: s.enabled ? 'rgba(0, 230, 118, 0.06)' : 'rgba(255,255,255,0.03)',
                                gap: '16px',
                                flexWrap: 'wrap'
                              }}
                            >
                              <div style={{ flex: 1, minWidth: '220px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <span style={{ fontWeight: 800, color: s.enabled ? '#e0e0e0' : '#888', fontSize: '0.88rem' }}>{s.label}</span>
                                  <span style={{ fontSize: '0.68rem', padding: '1px 6px', borderRadius: '3px', background: 'rgba(0, 230, 118, 0.2)', color: '#00e676', fontWeight: 800 }}>STATUS</span>
                                </div>
                                <div style={{ fontSize: '0.74rem', color: '#888', marginTop: '3px' }}>{s.description}</div>
                                <div style={{ fontSize: '0.68rem', color: '#555', marginTop: '2px', fontFamily: 'monospace' }}>{s.key}</div>
                              </div>
                              <button
                                type="button"
                                disabled={notifSaving === s.key}
                                onClick={() => toggleNotifSetting(s.key, !s.enabled)}
                                style={{
                                  padding: '6px 16px',
                                  borderRadius: '6px',
                                  border: s.enabled ? '1px solid #00e676' : '1px solid #ff1744',
                                  background: s.enabled ? 'rgba(0, 230, 118, 0.18)' : 'rgba(255, 23, 68, 0.15)',
                                  color: s.enabled ? '#00e676' : '#ff5252',
                                  fontWeight: 800,
                                  cursor: notifSaving === s.key ? 'wait' : 'pointer',
                                  fontSize: '0.78rem',
                                  minWidth: '85px'
                                }}
                              >
                                {notifSaving === s.key ? '…' : s.enabled ? '🟢 ON' : '🔴 OFF'}
                              </button>
                            </div>
                          ))}
                      </div>
                    </div>

                    {/* SIGNAL & REPORT Group */}
                    <div>
                      <div style={{ fontSize: '0.82rem', fontWeight: 800, color: '#ffd54f', textTransform: 'uppercase', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span>🟡</span> SIGNALS &amp; REPORTS
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        {notifSettings
                          .filter(s => (s.category === 'signal' || s.category === 'report') && s.market === 'all')
                          .map(s => (
                            <div
                              key={s.key}
                              style={{
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '12px 16px',
                                borderRadius: '8px',
                                border: s.enabled ? '1px solid rgba(255, 213, 79, 0.35)' : '1px solid rgba(255,255,255,0.08)',
                                background: s.enabled ? 'rgba(255, 213, 79, 0.06)' : 'rgba(255,255,255,0.03)',
                                gap: '16px',
                                flexWrap: 'wrap'
                              }}
                            >
                              <div style={{ flex: 1, minWidth: '220px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <span style={{ fontWeight: 800, color: s.enabled ? '#e0e0e0' : '#888', fontSize: '0.88rem' }}>{s.label}</span>
                                  <span style={{ fontSize: '0.68rem', padding: '1px 6px', borderRadius: '3px', background: s.category === 'signal' ? 'rgba(255, 213, 79, 0.2)' : 'rgba(156, 39, 176, 0.2)', color: s.category === 'signal' ? '#ffd54f' : '#ce93d8', fontWeight: 800 }}>
                                    {(s.category || 'signal').toUpperCase()}
                                  </span>
                                </div>
                                <div style={{ fontSize: '0.74rem', color: '#888', marginTop: '3px' }}>{s.description}</div>
                                <div style={{ fontSize: '0.68rem', color: '#555', marginTop: '2px', fontFamily: 'monospace' }}>{s.key}</div>
                              </div>
                              <button
                                type="button"
                                disabled={notifSaving === s.key}
                                onClick={() => toggleNotifSetting(s.key, !s.enabled)}
                                style={{
                                  padding: '6px 16px',
                                  borderRadius: '6px',
                                  border: s.enabled ? '1px solid #00e676' : '1px solid #ff1744',
                                  background: s.enabled ? 'rgba(0, 230, 118, 0.18)' : 'rgba(255, 23, 68, 0.15)',
                                  color: s.enabled ? '#00e676' : '#ff5252',
                                  fontWeight: 800,
                                  cursor: notifSaving === s.key ? 'wait' : 'pointer',
                                  fontSize: '0.78rem',
                                  minWidth: '85px'
                                }}
                              >
                                {notifSaving === s.key ? '…' : s.enabled ? '🟢 ON' : '🔴 OFF'}
                              </button>
                            </div>
                          ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* ── SECTION 4: SND SIGNAL-BY-SIGNAL AUDIT REPORT (PRE-SCAN PDF) ── */}
                <div className="super-card font-mono" style={{ borderColor: '#ab47bc', background: 'rgba(171, 71, 188, 0.05)', marginTop: '24px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', marginBottom: '16px' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '1.25rem' }}>📋</span>
                        <h3 style={{ margin: 0, color: '#e1bee7', fontSize: '1.05rem', fontWeight: 800 }}>
                          SND SIGNAL-BY-SIGNAL PROCESSING AUDIT (PRE-SCAN PDF)
                        </h3>
                        <span style={{ fontSize: '0.68rem', padding: '2px 8px', borderRadius: '4px', background: 'rgba(171, 71, 188, 0.25)', color: '#e1bee7', fontWeight: 800 }}>
                          PRE-SCAN REPORT
                        </span>
                      </div>
                      <p style={{ margin: '6px 0 0 0', fontSize: '0.78rem', color: '#bbb' }}>
                        Audits every signal produced during the trading cycle (starting 8:00 PM EST Asia open). Automated updates run 30 mins before every scan session (01:30 ET London, 07:30 ET NY AM, 13:30 ET NY PM, 19:30 ET Asia).
                      </p>
                    </div>

                    <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={auditTriggering}
                        onClick={() => handleTriggerAuditReport(true)}
                        style={{
                          padding: '8px 16px',
                          fontSize: '0.78rem',
                          fontWeight: 800,
                          background: 'rgba(171, 71, 188, 0.3)',
                          border: '1px solid #ab47bc',
                          color: '#e1bee7',
                          borderRadius: '6px',
                          cursor: auditTriggering ? 'wait' : 'pointer'
                        }}
                      >
                        {auditTriggering ? '⏳ Compiling Audit PDF...' : '⚡ Generate & Send to Telegram (PDF)'}
                      </button>
                      <button
                        type="button"
                        disabled={auditTriggering}
                        onClick={() => handleTriggerAuditReport(false)}
                        style={{
                          padding: '8px 14px',
                          fontSize: '0.78rem',
                          fontWeight: 800,
                          background: 'rgba(255,255,255,0.08)',
                          border: '1px solid rgba(255,255,255,0.25)',
                          color: '#fff',
                          borderRadius: '6px',
                          cursor: auditTriggering ? 'wait' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '6px'
                        }}
                      >
                        📄 Generate &amp; Download PDF
                      </button>

                      {(auditReport?.id || auditReport?.reportId) && (
                        <>
                          <button
                            type="button"
                            onClick={() => downloadReportPdf(auditReport.id || auditReport.reportId, auditReport.report_number || auditReport.reportNumber)}
                            style={{
                              padding: '8px 14px',
                              fontSize: '0.78rem',
                              fontWeight: 800,
                              background: 'rgba(0, 230, 118, 0.18)',
                              border: '1px solid #00e676',
                              color: '#00e676',
                              borderRadius: '6px',
                              cursor: 'pointer',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px'
                            }}
                          >
                            📥 Download Latest PDF (#{auditReport.report_number || auditReport.reportNumber})
                          </button>

                          <a
                            href={`${API_BASE}/api/super-admin/signal-audit/pdf/${auditReport.id || auditReport.reportId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              padding: '8px 14px',
                              fontSize: '0.78rem',
                              fontWeight: 700,
                              background: 'rgba(41, 182, 246, 0.15)',
                              border: '1px solid #29b6f6',
                              color: '#29b6f6',
                              borderRadius: '6px',
                              textDecoration: 'none',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '6px'
                            }}
                          >
                            👁️ View PDF in Tab
                          </a>
                        </>
                      )}
                    </div>
                  </div>

                  {auditMessage && (
                    <div style={{
                      padding: '12px 16px',
                      borderRadius: '8px',
                      background: 'rgba(171, 71, 188, 0.15)',
                      fontSize: '0.82rem',
                      color: '#fff',
                      marginBottom: '14px',
                      border: '1px solid rgba(171, 71, 188, 0.5)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '12px'
                    }}>
                      <div>
                        <div style={{ fontWeight: 700 }}>{auditMessage}</div>
                        {(auditReport?.pdf_path || auditReport?.pdfPath) && (
                          <div style={{ fontSize: '0.72rem', color: '#ccc', marginTop: '4px' }}>
                            Server archive path: <code style={{ color: '#ce93d8', background: 'rgba(0,0,0,0.4)', padding: '2px 6px', borderRadius: '4px' }}>{auditReport.pdf_path || auditReport.pdfPath}</code>
                          </div>
                        )}
                      </div>
                      {(auditReport?.id || auditReport?.reportId) && (
                        <div style={{ display: 'flex', gap: '8px' }}>
                          <button
                            type="button"
                            onClick={() => downloadReportPdf(auditReport.id || auditReport.reportId, auditReport.report_number || auditReport.reportNumber)}
                            style={{
                              padding: '6px 12px',
                              fontSize: '0.75rem',
                              fontWeight: 800,
                              background: '#00e676',
                              color: '#000',
                              border: 'none',
                              borderRadius: '4px',
                              cursor: 'pointer'
                            }}
                          >
                            📥 Re-Download PDF
                          </button>
                          <a
                            href={`${API_BASE}/api/super-admin/signal-audit/pdf/${auditReport.id || auditReport.reportId}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{
                              padding: '6px 12px',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              background: 'rgba(255,255,255,0.1)',
                              color: '#fff',
                              border: '1px solid rgba(255,255,255,0.2)',
                              borderRadius: '4px',
                              textDecoration: 'none'
                            }}
                          >
                            👁️ Open PDF
                          </a>
                        </div>
                      )}
                    </div>
                  )}

                  {auditReport ? (
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', background: 'rgba(0,0,0,0.25)', padding: '14px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.08)' }}>
                      <div>
                        <div style={{ fontSize: '0.68rem', color: '#888' }}>REPORT NUMBER</div>
                        <div style={{ fontSize: '1rem', fontWeight: 800, color: '#ce93d8' }}>Report #{auditReport.report_number || auditReport.reportNumber}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', color: '#888' }}>TRADING DAY (FROM 8 PM EST)</div>
                        <div style={{ fontSize: '0.88rem', fontWeight: 700, color: '#e0e0e0' }}>{auditReport.period_start?.split('T')[0] || auditReport.tradingDate}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', color: '#888' }}>TOTAL SIGNALS AUDITED</div>
                        <div style={{ fontSize: '1rem', fontWeight: 800, color: '#fff' }}>{auditReport.signals_count ?? auditReport.signalsCount ?? 0}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', color: '#888' }}>ACTIVE / PENDING</div>
                        <div style={{ fontSize: '1rem', fontWeight: 800, color: '#29b6f6' }}>{auditReport.active_count ?? auditReport.activeCount ?? 0}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', color: '#888' }}>CLOSED / RESOLVED</div>
                        <div style={{ fontSize: '1rem', fontWeight: 800, color: '#00e676' }}>{auditReport.closed_count ?? auditReport.closedCount ?? 0}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: '0.68rem', color: '#888' }}>TELEGRAM DISPATCH</div>
                        <div style={{ fontSize: '0.88rem', fontWeight: 700, color: (auditReport.telegram_sent || auditReport.telegramSent) ? '#00e676' : '#ff9800' }}>
                          {(auditReport.telegram_sent || auditReport.telegramSent) ? '🟢 Dispatched' : '⚪ Generated (Not Sent)'}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div style={{ fontSize: '0.78rem', color: '#888', fontStyle: 'italic', padding: '12px 0' }}>
                      No signal audit report has been generated yet for today. Click "Generate &amp; Send to Telegram (PDF)" to trigger the first report.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* TAB 1: Sentinel V2 Intelligence & Signal Cards */}
        {activeTab === 'sentinel' && (
          <div className="font-mono">
            {/* Sentinel Staged Rollout Control Bar */}
            <div className="super-card font-mono" style={{ borderColor: '#ce93d8', background: 'rgba(156, 39, 176, 0.08)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
                <div>
                  <h2 style={{ margin: 0, color: '#ce93d8' }}>🎯 MANNA ELITE V1.2 — STAGED ROLLOUT GOVERNANCE</h2>
                  <p style={{ margin: '4px 0 0 0', fontSize: '0.8rem', color: '#aaa' }}>
                    Control where Manna Elite v1.2 trade cards appear across the platform.
                  </p>
                </div>

                <div style={{ display: 'flex', gap: '12px' }}>
                  <button
                    type="button"
                    className="font-mono"
                    style={{
                      background: sentinelRollout.visibleToAdmins ? 'rgba(0, 230, 118, 0.2)' : 'rgba(255, 23, 68, 0.15)',
                      border: sentinelRollout.visibleToAdmins ? '1px solid #00e676' : '1px solid #ff1744',
                      color: sentinelRollout.visibleToAdmins ? '#00e676' : '#ff1744',
                      padding: '6px 14px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontWeight: 800
                    }}
                    onClick={() => handleToggleRollout('admins', sentinelRollout.visibleToAdmins)}
                  >
                    {sentinelRollout.visibleToAdmins ? '🟢 Visible to Admins (Stage 2 Active)' : '🔴 Hidden from Admins (Stage 1 Private)'}
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{
                      background: sentinelRollout.visibleToTraders ? 'rgba(0, 230, 118, 0.2)' : 'rgba(255, 23, 68, 0.15)',
                      border: sentinelRollout.visibleToTraders ? '1px solid #00e676' : '1px solid #ff1744',
                      color: sentinelRollout.visibleToTraders ? '#00e676' : '#ff1744',
                      padding: '6px 14px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontWeight: 800
                    }}
                    onClick={() => handleToggleRollout('traders', sentinelRollout.visibleToTraders)}
                  >
                    {sentinelRollout.visibleToTraders ? '🚀 Live for Client Traders (Stage 3 Active)' : '🔒 Hidden from Client Traders'}
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: mannaSndScanning ? '#ffab00' : '#ffd700', color: '#000', border: 'none', padding: '6px 14px', borderRadius: '6px', fontWeight: 900, cursor: mannaSndScanning ? 'not-allowed' : 'pointer', boxShadow: '0 0 10px rgba(255, 215, 0, 0.4)' }}
                    onClick={() => handleMannaSndScan('both', false)}
                    disabled={mannaSndScanning}
                    title="Scan all Forex and Futures assets for Manna SnD setups"
                  >
                    {mannaSndScanning ? 'Scanning All...' : '🌐 Scan All Assets (Manna SnD)'}
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: 'rgba(255, 215, 0, 0.15)', color: '#ffd700', border: '1px solid #ffd700', padding: '6px 14px', borderRadius: '6px', fontWeight: 800, cursor: mannaSndScanning ? 'not-allowed' : 'pointer' }}
                    onClick={() => handleMannaSndScan('forex', false)}
                    disabled={mannaSndScanning}
                    title="Scan Forex pairs only for Manna SnD setups"
                  >
                    {mannaSndScanning ? 'Scanning Forex...' : '💱 Scan Forex Only'}
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: 'rgba(255, 215, 0, 0.15)', color: '#ffd700', border: '1px solid #ffd700', padding: '6px 14px', borderRadius: '6px', fontWeight: 800, cursor: mannaSndScanning ? 'not-allowed' : 'pointer' }}
                    onClick={() => handleMannaSndScan('futures', false)}
                    disabled={mannaSndScanning}
                    title="Scan CME Futures contracts only for Manna SnD setups"
                  >
                    {mannaSndScanning ? 'Scanning Futures...' : '📊 Scan Futures Only'}
                  </button>

                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: '#ce93d8', color: '#000', border: 'none', padding: '6px 16px', borderRadius: '6px', fontWeight: 900, cursor: 'pointer' }}
                    onClick={handleSentinelScan}
                    disabled={sentinelScanning}
                  >
                    {sentinelScanning ? 'Scanning...' : '⚡ Trigger Manual Sentinel Scan'}
                  </button>
                </div>
              </div>
            </div>

            {/* Sentinel Real-Time Performance Analytics */}
            {sentinelAnalytics && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', marginBottom: '20px' }}>
                <div style={{ padding: '12px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.75rem', color: '#aaa' }}>TOTAL SIGNALS</div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 900, color: '#ce93d8' }}>{sentinelAnalytics.totalSignals}</div>
                </div>
                <div style={{ padding: '12px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.75rem', color: '#aaa' }}>WIN RATE</div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 900, color: '#00e676' }}>{sentinelAnalytics.winRate}%</div>
                </div>
                <div style={{ padding: '12px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.75rem', color: '#aaa' }}>REALIZED R-MULTIPLE</div>
                  <div style={{ fontSize: '1.4rem', fontWeight: 900, color: '#00e5ff' }}>+{sentinelAnalytics.totalRealizedR}R</div>
                </div>
                <div style={{ padding: '12px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.1)' }}>
                  <div style={{ fontSize: '0.75rem', color: '#aaa' }}>POI DISTRIBUTION</div>
                  <div style={{ fontSize: '0.8rem', color: '#ffab00', fontWeight: 700 }}>
                    FVG: {sentinelAnalytics.poiTypeDistribution?.FVG || 0} • OC: {sentinelAnalytics.poiTypeDistribution?.OC || 0}
                  </div>
                </div>
              </div>
            )}

            {/* Sentinel Signal Cards Grid */}
            <div className="super-card font-mono">
              <h2 style={{ margin: '0 0 16px 0', color: '#ce93d8' }}>🎯 Manna Elite v1.2 Live Trade Cards ({sentinelSetups.length})</h2>
              {sentinelSetups.length === 0 ? (
                <div style={{ padding: '24px', textAlign: 'center', color: '#aaa' }}>
                  No active Manna Elite v1.2 setups at this moment. Trigger a manual scan or wait for the automatic killzone scanner.
                </div>
              ) : (
                <div className="powerhouse-grid">
                  {sentinelSetups.map((s: any) => {
                    const isLong = (s.bias || 'long').toLowerCase() === 'long';
                    let meta: any = {};
                    try { meta = JSON.parse(s.metadata || '{}'); } catch {}

                    return (
                      <div key={s.id} className="powerhouse-card" style={{ borderColor: 'rgba(206, 147, 216, 0.4)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                          <span style={{ fontSize: '1.1rem', fontWeight: 900, color: '#fff' }}>{s.instrument}</span>
                          <span style={{ padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 800, background: isLong ? 'rgba(0, 230, 118, 0.15)' : 'rgba(255, 23, 68, 0.15)', color: isLong ? '#00e676' : '#ff1744' }}>
                            {isLong ? '▲ LONG' : '▼ SHORT'}
                          </span>
                        </div>

                        <div style={{ fontSize: '0.75rem', color: '#ce93d8', marginBottom: '10px', fontWeight: 700 }}>
                          POI: {meta.poi_type || 'FVG'} • Conviction: {s.conviction_score}% • Phase: {meta.sentinel_phase || 'ENTRY_ACTIVE'}
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '8px', fontSize: '0.8rem' }}>
                          <div><span style={{ color: '#aaa' }}>ENTRY:</span> <strong style={{ color: '#fff' }}>{s.entry_zone_mid}</strong></div>
                          <div><span style={{ color: '#aaa' }}>STOP:</span> <strong style={{ color: '#ff1744' }}>{s.stop}</strong></div>
                          <div><span style={{ color: '#aaa' }}>TARGET 1:</span> <strong style={{ color: '#00e5ff' }}>{s.tp1} ({s.r_multiple_1}R)</strong></div>
                          <div><span style={{ color: '#aaa' }}>TARGET 2:</span> <strong style={{ color: '#ffab00' }}>{s.tp2 || 'N/A'} (3R)</strong></div>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '12px', padding: '6px 8px', borderRadius: '4px', background: 'rgba(255, 255, 255, 0.03)', border: '1px solid rgba(255, 255, 255, 0.08)', fontSize: '0.74rem' }}>
                          <div>
                            <span style={{ color: '#00e5ff', fontWeight: 700 }}>📡 SENT: </span>
                            <span style={{ color: '#fff' }}>{s.created_at ? `${formatETDate(s.created_at)} · ${formatETTime(s.created_at)}` : '--'}</span>
                          </div>
                          <div>
                            <span style={{ color: '#00e676', fontWeight: 700 }}>📥 ENTERED: </span>
                            <span style={{ color: s.entry_triggered_at ? '#00e676' : '#ffd700' }}>
                              {s.entry_triggered_at ? `${formatETDate(s.entry_triggered_at)} · ${formatETTime(s.entry_triggered_at)}` : 'Awaiting Entry'}
                            </span>
                          </div>
                        </div>

                        <div style={{ fontSize: '0.72rem', color: '#aaa', fontStyle: 'italic', borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: '8px' }}>
                          {meta.selection_rationale || 'Sentinel V2 institutional expansion and POI retest setup.'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: Marketing & Conversion Funnel */}
        {activeTab === 'marketing' && (
          <div className="font-mono">
            <div className="powerhouse-grid">
              <div className="powerhouse-card">
                <div className="powerhouse-card-title">📈 Conversion Funnel Stage Analysis</div>
                <div className="funnel-stage">
                  <span className="funnel-label">Total Registered Traders</span>
                  <span className="funnel-val">{marketing.totalTraders || 0}</span>
                </div>
                <div className="funnel-stage">
                  <span className="funnel-label">Free Tier Users</span>
                  <span className="funnel-val" style={{ color: '#aaa' }}>{marketing.freeTierCount || 0}</span>
                </div>
                <div className="funnel-stage">
                  <span className="funnel-label">Forex Only Paid Tier ($79/mo)</span>
                  <span className="funnel-val" style={{ color: '#00e5ff' }}>{marketing.forexTierCount || 0}</span>
                </div>
                <div className="funnel-stage">
                  <span className="funnel-label">Futures + Forex VIP Tier ($149/mo)</span>
                  <span className="funnel-val" style={{ color: '#00e676' }}>{marketing.futuresForexTierCount || 0}</span>
                </div>
              </div>

              <div className="powerhouse-card">
                <div className="powerhouse-card-title">💵 Revenue &amp; ARPU Intelligence</div>
                <div style={{ padding: '12px', background: 'rgba(0, 230, 118, 0.08)', borderRadius: '8px', marginBottom: '12px', border: '1px solid rgba(0, 230, 118, 0.3)' }}>
                  <div style={{ fontSize: '0.8rem', color: '#aaa' }}>ESTIMATED MONTHLY REVENUE (MRR)</div>
                  <div style={{ fontSize: '1.8rem', fontWeight: 900, color: '#00e676' }}>${marketing.estimatedMRR || 0} USD</div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div style={{ padding: '10px', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.72rem', color: '#aaa' }}>ARPU (AVG REV/USER)</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#ffab00' }}>${marketing.arpu || 0}</div>
                  </div>
                  <div style={{ padding: '10px', background: 'rgba(255, 255, 255, 0.03)', borderRadius: '6px' }}>
                    <div style={{ fontSize: '0.72rem', color: '#aaa' }}>CONVERSION %</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: 800, color: '#00e5ff' }}>{marketing.conversionRate || 0}%</div>
                  </div>
                </div>
              </div>

              <div className="powerhouse-card">
                <div className="powerhouse-card-title">🚨 At-Risk &amp; Inactive User Alerts</div>
                <div style={{ fontSize: '0.8rem', color: '#aaa', marginBottom: '12px' }}>
                  Traders registered over 7 days ago with low recent logins. Ideal for marketing re-engagement campaigns.
                </div>
                {marketing.atRiskUsers && marketing.atRiskUsers.length > 0 ? (
                  marketing.atRiskUsers.map((u: any) => (
                    <div key={u.email} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 10px', background: 'rgba(255, 23, 68, 0.1)', border: '1px solid rgba(255, 23, 68, 0.3)', borderRadius: '4px', marginBottom: '6px', fontSize: '0.8rem' }}>
                      <span style={{ color: '#fff' }}>{u.email}</span>
                      <span style={{ color: '#ff1744' }}>Inactive {u.lastActiveAgo}</span>
                    </div>
                  ))
                ) : (
                  <div style={{ color: '#00e676', fontSize: '0.85rem' }}>✅ All active traders are engaged! No churn risks detected.</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 3: Website Usage & Feature Heatmap */}
        {activeTab === 'heatmap' && (
          <div className="font-mono">
            <div className="powerhouse-grid">
              <div className="powerhouse-card">
                <div className="powerhouse-card-title">🔥 Top Visited Routes &amp; Pages</div>
                {Object.entries(heatmap.pageViewCounts || {}).map(([path, count]: any) => (
                  <div key={path} className="heatmap-item">
                    <span className="heatmap-label">{path}</span>
                    <span className="heatmap-count">{count} views</span>
                  </div>
                ))}
              </div>

              <div className="powerhouse-card">
                <div className="powerhouse-card-title">⚡ Feature Click Adoption Heatmap</div>
                {Object.entries(heatmap.featureClickCounts || {}).length > 0 ? (
                  Object.entries(heatmap.featureClickCounts || {}).map(([feat, count]: any) => (
                    <div key={feat} className="heatmap-item">
                      <span className="heatmap-label" style={{ color: '#ffab00' }}>{feat.toUpperCase()}</span>
                      <span className="heatmap-count" style={{ color: '#00e5ff' }}>{count} clicks</span>
                    </div>
                  ))
                ) : (
                  <div style={{ color: '#888', fontSize: '0.85rem' }}>No feature clicks recorded yet. Logging live in background...</div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: User Governance & Roster */}
        {activeTab === 'roster' && (
          <UserManagementSystem isSuperAdmin={true} adminEmail="chadwinsolomon@gmail.com" />
        )}

        {/* TAB 5: Strategy Governance */}
        {activeTab === 'strategies' && (
          <>
          <EdgeFinderRolloutCard />
          <div className="super-card font-mono">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
              <h2 style={{ margin: 0, color: '#00e5ff' }}>⚙️ Strategy Governance &amp; Admin Access Control</h2>
              <button
                type="button"
                className="font-mono"
                style={{ background: 'rgba(255, 171, 0, 0.15)', border: '1px solid #ffab00', color: '#ffab00', padding: '6px 14px', borderRadius: '6px', cursor: 'pointer', fontWeight: 800, fontSize: '0.8rem' }}
                onClick={() => setActiveTab('strategy_comparison')}
              >
                ⚔️ View Strategy Success &amp; Comparison Matrix →
              </button>
            </div>
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Strategy ID &amp; Name</th>
                    <th>Engine Status</th>
                    <th>Admin Visibility</th>
                    <th>Client / Trader Visibility</th>
                    <th>Governance Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {strategiesList.map((s: any) => {
                    const stratId = s.id || s.strategyId;
                    const stratName = (stratId === 'sentinel_v2' || stratId === 'manna_elite' || stratId === 'manna_elite_v1_2') ? 'Manna Elite v1.2' : (stratId === 'manna_basic' ? 'Manna Basic' : s.name);
                    const isEnabled = s.enabled !== undefined ? Boolean(s.enabled) : true;
                    return (
                      <tr key={stratId}>
                        <td>
                          <strong style={{ color: '#fff' }}>{stratName}</strong> ({stratId})
                          {stratId === 'manna_snd' && (
                            <div style={{ marginTop: '6px' }}>
                              <span style={{
                                fontSize: '0.72rem',
                                padding: '2px 8px',
                                borderRadius: '4px',
                                background: s.halvedFloorTp1Be ? 'rgba(0, 230, 118, 0.15)' : 'rgba(255, 171, 0, 0.15)',
                                border: s.halvedFloorTp1Be ? '1px solid #00e676' : '1px solid #ffab00',
                                color: s.halvedFloorTp1Be ? '#00e676' : '#ffab00',
                                fontWeight: 700,
                                display: 'inline-block'
                              }}>
                                {s.halvedFloorTp1Be ? '⚡ OPTIMIZED: 50% FLOOR + TP1 BE' : '🛡️ STANDARD: 100% FLOOR + 1.0R BE'}
                              </span>
                            </div>
                          )}
                        </td>
                        <td>
                          <span style={{ color: isEnabled ? '#00e676' : '#ff1744', fontWeight: 800 }}>
                            {isEnabled ? '⚡ ENGINE ON' : '🛑 ENGINE OFF'}
                          </span>
                        </td>
                        <td>
                          <span style={{ color: s.visibleToAdmins ? '#00e676' : '#ff1744', fontWeight: 800 }}>
                            {s.visibleToAdmins ? '👁️ VISIBLE TO ADMINS' : '🔒 HIDDEN FROM ADMINS'}
                          </span>
                        </td>
                        <td>
                          <span style={{ color: s.visibleToTraders ? '#00e5ff' : '#ff1744', fontWeight: 800 }}>
                            {s.visibleToTraders ? '🌐 VISIBLE TO CLIENTS' : '🔒 HIDDEN FROM CLIENTS'}
                          </span>
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                            <button
                              type="button"
                              className="font-mono"
                              style={{
                                background: isEnabled ? 'rgba(255, 23, 68, 0.15)' : 'rgba(0, 230, 118, 0.15)',
                                border: isEnabled ? '1px solid #ff1744' : '1px solid #00e676',
                                color: isEnabled ? '#ff1744' : '#00e676',
                                padding: '4px 10px',
                                borderRadius: '4px',
                                cursor: 'pointer'
                              }}
                              onClick={() => handleToggleStrategyEngine(stratId, isEnabled)}
                            >
                              {isEnabled ? '🛑 Turn Engine OFF' : '⚡ Turn Engine ON'}
                            </button>

                            {stratId === 'manna_snd' && (
                              <button
                                type="button"
                                className="font-mono"
                                style={{
                                  background: s.halvedFloorTp1Be ? 'rgba(0, 230, 118, 0.15)' : 'rgba(255, 171, 0, 0.15)',
                                  border: s.halvedFloorTp1Be ? '1px solid #00e676' : '1px solid #ffab00',
                                  color: s.halvedFloorTp1Be ? '#00e676' : '#ffab00',
                                  padding: '4px 10px',
                                  borderRadius: '4px',
                                  cursor: 'pointer',
                                  fontWeight: 700
                                }}
                                onClick={() => handleToggleHalvedFloor(stratId, Boolean(s.halvedFloorTp1Be))}
                                title={s.halvedFloorTp1Be ? 'Click to revert to standard 100% stop floors and 1.0R BE' : 'Click to enable 50% stop floors and move to BE only at TP1'}
                              >
                                {s.halvedFloorTp1Be ? '⚡ 50% Floor + TP1 BE: ON' : '🛡️ Standard BE: ON'}
                              </button>
                            )}

                            <button
                              type="button"
                              className="font-mono"
                              style={{
                                background: s.visibleToAdmins ? 'rgba(255, 23, 68, 0.15)' : 'rgba(0, 230, 118, 0.15)',
                                border: s.visibleToAdmins ? '1px solid #ff1744' : '1px solid #00e676',
                                color: s.visibleToAdmins ? '#ff1744' : '#00e676',
                                padding: '4px 10px',
                                borderRadius: '4px',
                                cursor: 'pointer'
                              }}
                              onClick={() => handleToggleStrategyVisibility(stratId, 'admins', s.visibleToAdmins)}
                            >
                              {s.visibleToAdmins ? '🔒 Hide from Admins' : '👁️ Show to Admins'}
                            </button>

                            <button
                              type="button"
                              className="font-mono"
                              style={{
                                background: s.visibleToTraders ? 'rgba(255, 23, 68, 0.15)' : 'rgba(0, 229, 255, 0.15)',
                                border: s.visibleToTraders ? '1px solid #ff1744' : '1px solid #00e5ff',
                                color: s.visibleToTraders ? '#ff1744' : '#00e5ff',
                                padding: '4px 10px',
                                borderRadius: '4px',
                                cursor: 'pointer'
                              }}
                              onClick={() => handleToggleStrategyVisibility(stratId, 'traders', s.visibleToTraders)}
                            >
                              {s.visibleToTraders ? '🔒 Hide from Clients' : '🌐 Show to Clients'}
                            </button>

                            <button
                              type="button"
                              className="font-mono"
                              style={{ background: 'rgba(255, 23, 68, 0.2)', border: '1px solid #ff1744', color: '#ff1744', padding: '4px 10px', borderRadius: '4px', cursor: 'pointer' }}
                              onClick={() => handleDeleteStrategy(stratId, stratName)}
                            >
                              🗑️ Delete Strategy
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Manna SnD Execution Rules & Floor Optimization (64R Mode) */}
            <div style={{ marginTop: '24px', paddingTop: '20px', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <h3 style={{ margin: '0 0 6px 0', color: '#00e5ff', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.05rem' }}>
                    <span>⚡</span> MANNA SND AUDITED INSTITUTIONAL EXECUTION &amp; RISK ENGINE (+69R VERIFIED)
                  </h3>
                  <p style={{ fontSize: '0.85rem', color: '#aaa', margin: 0, maxWidth: '850px' }}>
                    Mathematically verified execution controls derived from bar-by-bar historical 1-minute candle replays across all 294 September trades. Integrates cTrader ECN spread protection on Forex with institutional CME Futures buffers.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                  {(() => {
                    const mannaStrat = strategiesList.find((s: any) => (s.id || s.strategyId) === 'manna_snd');
                    const isHalvedActive = mannaStrat?.halvedFloorTp1Be !== undefined ? Boolean(mannaStrat.halvedFloorTp1Be) : true;
                    const isPreLondonActive = mannaStrat?.preLondonFilterEnabled !== undefined ? Boolean(mannaStrat.preLondonFilterEnabled) : true;
                    const isLossHaltActive = mannaStrat?.consecutiveLossHaltEnabled !== undefined ? Boolean(mannaStrat.consecutiveLossHaltEnabled) : true;
                    const currentCapScope: 'forex_only' | 'all' | 'futures_only' = (mannaStrat?.signalCapMarketScope as any) || 'forex_only';

                    return (
                      <>
                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', width: '100%', marginBottom: '4px' }}>
                          <button
                            type="button"
                            className="font-mono"
                            style={{
                              flex: '1 1 200px',
                              background: mannaSndScanning ? '#ffab00' : '#ffd700',
                              color: '#000',
                              border: '2px solid #ffd700',
                              padding: '8px 14px',
                              borderRadius: '8px',
                              cursor: mannaSndScanning ? 'not-allowed' : 'pointer',
                              fontWeight: 900,
                              fontSize: '0.82rem',
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              gap: '2px',
                              boxShadow: '0 0 14px rgba(255, 215, 0, 0.45)'
                            }}
                            onClick={() => handleMannaSndScan('both', false)}
                            disabled={mannaSndScanning}
                            title="Trigger manual Manna SnD scan across all Forex and Futures assets"
                          >
                            <span>{mannaSndScanning ? '⏳ SCANNING ALL...' : '🌐 SCAN ALL ASSETS (MANNA SND)'}</span>
                            <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>Forex + CME Futures</span>
                          </button>

                          <button
                            type="button"
                            className="font-mono"
                            style={{
                              flex: '1 1 130px',
                              background: 'rgba(255, 215, 0, 0.12)',
                              color: '#ffd700',
                              border: '1.5px solid #ffd700',
                              padding: '8px 12px',
                              borderRadius: '8px',
                              cursor: mannaSndScanning ? 'not-allowed' : 'pointer',
                              fontWeight: 900,
                              fontSize: '0.82rem',
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              gap: '2px'
                            }}
                            onClick={() => handleMannaSndScan('forex', false)}
                            disabled={mannaSndScanning}
                            title="Trigger manual Manna SnD scan for Forex pairs only"
                          >
                            <span>{mannaSndScanning ? '⏳ SCANNING...' : '💱 FOREX ONLY'}</span>
                            <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>FX Pairs</span>
                          </button>

                          <button
                            type="button"
                            className="font-mono"
                            style={{
                              flex: '1 1 130px',
                              background: 'rgba(255, 215, 0, 0.12)',
                              color: '#ffd700',
                              border: '1.5px solid #ffd700',
                              padding: '8px 12px',
                              borderRadius: '8px',
                              cursor: mannaSndScanning ? 'not-allowed' : 'pointer',
                              fontWeight: 900,
                              fontSize: '0.82rem',
                              display: 'flex',
                              flexDirection: 'column',
                              alignItems: 'center',
                              gap: '2px'
                            }}
                            onClick={() => handleMannaSndScan('futures', false)}
                            disabled={mannaSndScanning}
                            title="Trigger manual Manna SnD scan for CME Futures only"
                          >
                            <span>{mannaSndScanning ? '⏳ SCANNING...' : '📊 FUTURES ONLY'}</span>
                            <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>CME Contracts</span>
                          </button>
                        </div>

                        <button
                          type="button"
                          className="font-mono"
                          style={{
                            background: isHalvedActive ? '#00e676' : '#263238',
                            color: isHalvedActive ? '#000' : '#eceff1',
                            border: isHalvedActive ? '2px solid #00e676' : '2px solid #546e7a',
                            padding: '8px 14px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontWeight: 800,
                            fontSize: '0.82rem',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '2px',
                            boxShadow: isHalvedActive ? '0 0 14px rgba(0, 230, 118, 0.45)' : 'none'
                          }}
                          onClick={() => handleToggleHalvedFloor('manna_snd', isHalvedActive)}
                          title="Toggles Tailored Forex Floor scaling and BE at TP1"
                        >
                          <span>{isHalvedActive ? '⚡ TAILORED FLOORS: ON' : '🛡️ 100% BASE FLOORS: ON'}</span>
                          <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>{isHalvedActive ? '6p EUR / 12p Cable / 8p EG' : 'Standard 100% Floors'}</span>
                        </button>

                        <button
                          type="button"
                          className="font-mono"
                          style={{
                            background: isPreLondonActive ? '#00e5ff' : '#263238',
                            color: isPreLondonActive ? '#000' : '#eceff1',
                            border: isPreLondonActive ? '2px solid #00e5ff' : '2px solid #546e7a',
                            padding: '8px 14px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontWeight: 800,
                            fontSize: '0.82rem',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '2px',
                            boxShadow: isPreLondonActive ? '0 0 14px rgba(0, 229, 255, 0.45)' : 'none'
                          }}
                          onClick={() => handleTogglePreLondonFilter('manna_snd', isPreLondonActive)}
                          title="Suppresses Forex signals during 05:00-07:00 UTC rollover"
                        >
                          <span>{isPreLondonActive ? '🇬🇧 PRE-LONDON FILTER: ON' : '🇬🇧 PRE-LONDON: ALLOWED'}</span>
                          <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>{isPreLondonActive ? 'Blocks 05-07 UTC Forex (+7R Saved)' : 'All Hours Active'}</span>
                        </button>

                        <button
                          type="button"
                          className="font-mono"
                          style={{
                            background: isLossHaltActive ? '#ffb74d' : '#263238',
                            color: isLossHaltActive ? '#000' : '#eceff1',
                            border: isLossHaltActive ? '2px solid #ffb74d' : '2px solid #546e7a',
                            padding: '8px 14px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontWeight: 800,
                            fontSize: '0.82rem',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '2px',
                            boxShadow: isLossHaltActive ? '0 0 14px rgba(255, 183, 77, 0.45)' : 'none'
                          }}
                          onClick={() => handleToggleLossHalt('manna_snd', isLossHaltActive)}
                          title="Halts Forex asset after 2 consecutive stop-outs"
                        >
                          <span>{isLossHaltActive ? '🛑 SMART 2-LOSS HALT: ON' : '🛑 2-LOSS HALT: OFF'}</span>
                          <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>{isLossHaltActive ? 'Forex Only (Futures Uncapped)' : 'Unrestricted Signals'}</span>
                        </button>

                        <button
                          type="button"
                          className="font-mono"
                          style={{
                            background: currentCapScope === 'forex_only' ? '#7c4dff' : '#263238',
                            color: currentCapScope === 'forex_only' ? '#fff' : '#eceff1',
                            border: currentCapScope === 'forex_only' ? '2px solid #7c4dff' : '2px solid #546e7a',
                            padding: '8px 14px',
                            borderRadius: '8px',
                            cursor: 'pointer',
                            fontWeight: 800,
                            fontSize: '0.82rem',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '2px',
                            boxShadow: currentCapScope === 'forex_only' ? '0 0 14px rgba(124, 77, 255, 0.45)' : 'none'
                          }}
                          onClick={() => {
                            const nextScope: 'forex_only' | 'all' | 'futures_only' =
                              currentCapScope === 'forex_only' ? 'all' : currentCapScope === 'all' ? 'futures_only' : 'forex_only';
                            handleSetCapScope('manna_snd', nextScope);
                          }}
                          title="Click to cycle cap scope (Forex Only -> All Markets -> Futures Only)"
                        >
                          <span>🎯 CAP SCOPE: {currentCapScope.replace('_', ' ').toUpperCase()}</span>
                          <span style={{ fontSize: '0.68rem', opacity: 0.85 }}>{currentCapScope === 'forex_only' ? 'Futures Uncapped (+19R Saved)' : currentCapScope === 'all' ? 'All Markets Capped' : 'Futures Capped Only'}</span>
                        </button>
                      </>
                    );
                  })()}
                </div>
              </div>

              {/* 4-Column Architectural Execution Cards */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '14px', marginTop: '14px' }}>
                {/* Rule 1: Tailored Stop Loss Floor */}
                <div style={{ background: 'rgba(0, 229, 255, 0.05)', border: '1px solid rgba(0, 229, 255, 0.25)', borderRadius: '8px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '1.1rem' }}>🎯</span>
                    <strong style={{ color: '#00e5ff', fontSize: '0.88rem' }}>1. TAILORED FLOOR MATRIX</strong>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#ccc', lineHeight: 1.5 }}>
                    <div style={{ marginBottom: '8px', padding: '8px', borderRadius: '5px', background: 'rgba(0, 230, 118, 0.12)', borderLeft: '3px solid #00e676' }}>
                      <strong style={{ color: '#00e676' }}>AUDITED FOREX MATRIX:</strong>
                      <div style={{ color: '#eee', marginTop: '3px' }}>
                        • EUR/USD: <strong>6.0 pips (0.6x)</strong><br />
                        • GBP/USD: <strong>12.0 pips (1.0x preserved)</strong><br />
                        • EUR/GBP: <strong>8.0 pips (1.0x preserved)</strong><br />
                        • USD/JPY: <strong>9.0 pips (0.5x)</strong> | AUD/USD: <strong>5.0 pips</strong><br />
                        • EUR/JPY: <strong>11.0 pips</strong> | GBP/JPY: <strong>12.5 pips</strong>
                      </div>
                    </div>
                    <div style={{ padding: '8px', borderRadius: '5px', background: 'rgba(0, 229, 255, 0.12)', borderLeft: '3px solid #00e5ff' }}>
                      <strong style={{ color: '#00e5ff' }}>🔒 CME FUTURES INSTITUTIONAL LOCK:</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        CME Futures floors are strictly locked to <strong>100% full institutional levels</strong> (ES 10.0, NQ 35.0, YM 65.0, GC 7.5, CL 0.65). Never halved!
                      </p>
                    </div>
                  </div>
                </div>

                {/* Rule 2: Move to Break-Even */}
                <div style={{ background: 'rgba(179, 136, 255, 0.05)', border: '1px solid rgba(179, 136, 255, 0.25)', borderRadius: '8px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '1.1rem' }}>⚖️</span>
                    <strong style={{ color: '#b388ff', fontSize: '0.88rem' }}>2. BREAK-EVEN (BE) AT TP1 (+2R)</strong>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#ccc', lineHeight: 1.5 }}>
                    <div style={{ marginBottom: '8px', padding: '8px', borderRadius: '5px', background: 'rgba(0, 230, 118, 0.12)', borderLeft: '3px solid #00e676' }}>
                      <strong style={{ color: '#00e676' }}>TP1 TRANSITION ONLY:</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        Stop Loss moves to Break-Even <strong>ONLY after TP1 (+2R) is locked</strong>. Bypassing the early +1.0R BE saved <strong>+23.0R on Forex</strong> that was previously scratched out during normal entry retests.
                      </p>
                    </div>
                    <div style={{ padding: '8px', borderRadius: '5px', background: 'rgba(255, 23, 68, 0.12)', borderLeft: '3px solid #ff1744' }}>
                      <strong style={{ color: '#ff5252' }}>ELIMINATED +1.0R BE TRAP:</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        Moving to BE at +1.0R turned Forex into a <strong>-20.0R loser</strong>. Holding through noise to TP1 was mathematically proven essential.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Rule 3: Pre-London Filter */}
                <div style={{ background: 'rgba(0, 229, 255, 0.05)', border: '1px solid rgba(0, 229, 255, 0.25)', borderRadius: '8px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '1.1rem' }}>🇬🇧</span>
                    <strong style={{ color: '#00e5ff', fontSize: '0.88rem' }}>3. PRE-LONDON FILTER (05-07 UTC)</strong>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#ccc', lineHeight: 1.5 }}>
                    <div style={{ marginBottom: '8px', padding: '8px', borderRadius: '5px', background: 'rgba(0, 230, 118, 0.12)', borderLeft: '3px solid #00e676' }}>
                      <strong style={{ color: '#00e676' }}>FOREX PURGE (05:00-07:00 UTC):</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        Suppresses Forex signals during Asian rollover spread spikes. In September, this window suffered <strong>15 losses vs 3 wins (-7.0R drag)</strong>.
                      </p>
                    </div>
                    <div style={{ padding: '8px', borderRadius: '5px', background: 'rgba(0, 229, 255, 0.12)', borderLeft: '3px solid #00e5ff' }}>
                      <strong style={{ color: '#00e5ff' }}>FUTURES UNTOUCHED:</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        London CME Commodities and Indices remain 100% active (e.g. Crude Oil +3.0R on Sep 16 at 06:58 UTC).
                      </p>
                    </div>
                  </div>
                </div>

                {/* Rule 4: Smart 2-Loss Halt */}
                <div style={{ background: 'rgba(255, 183, 77, 0.05)', border: '1px solid rgba(255, 183, 77, 0.25)', borderRadius: '8px', padding: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <span style={{ fontSize: '1.1rem' }}>🛑</span>
                    <strong style={{ color: '#ffb74d', fontSize: '0.88rem' }}>4. SMART 2-LOSS HALT (FOREX)</strong>
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#ccc', lineHeight: 1.5 }}>
                    <div style={{ marginBottom: '8px', padding: '8px', borderRadius: '5px', background: 'rgba(0, 230, 118, 0.12)', borderLeft: '3px solid #00e676' }}>
                      <strong style={{ color: '#00e676' }}>ASYMMETRIC HALT LOGIC:</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        If a currency pair suffers <strong>2 consecutive stop-outs</strong> today, it halts for the day. If it wins or breaks even, continuation trades are allowed!
                      </p>
                    </div>
                    <div style={{ padding: '8px', borderRadius: '5px', background: 'rgba(255, 183, 77, 0.12)', borderLeft: '3px solid #ffb74d' }}>
                      <strong style={{ color: '#ffb74d' }}>FUTURES UNCAPPED:</strong>
                      <p style={{ margin: '3px 0 0 0', color: '#eee' }}>
                        Futures remains completely uncapped. Capping Futures at 2 signals destroyed <strong>+19.0R of runner profits</strong> in September.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Verified September Performance Scorecard */}
              <div style={{ marginTop: '16px', background: 'rgba(0, 0, 0, 0.35)', border: '1px solid rgba(0, 230, 118, 0.35)', borderRadius: '8px', padding: '14px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div>
                    <h4 style={{ margin: '0 0 3px 0', color: '#00e676', fontSize: '0.92rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <span>📊</span> AUDITED SEPTEMBER 1–16, 2026 BENCHMARK SCORECARD
                    </h4>
                    <span style={{ fontSize: '0.75rem', color: '#aaa' }}>
                      Replayed bar-by-bar across 240,000+ 1-minute historical candles with cTrader broker spread friction and CME central order books.
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap' }}>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: '0.68rem', color: '#888' }}>TOTAL NET R</div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#00e676' }}>+69.00 R</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: '0.68rem', color: '#888' }}>PROFIT FACTOR</div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#00e5ff' }}>1.37 PF</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: '0.68rem', color: '#888' }}>FOREX NET</div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#ffb74d' }}>+18.00 R</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: '0.68rem', color: '#888' }}>FUTURES NET</div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#b388ff' }}>+51.00 R</div>
                    </div>
                    <div style={{ textAlign: 'center' }}>
                      <div style={{ fontSize: '0.68rem', color: '#888' }}>PRE-LONDON SAVED</div>
                      <div style={{ fontSize: '1.15rem', fontWeight: 900, color: '#00e676' }}>+7.00 R</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Manna SnD Daily Signal Cap Controls & Capped Asset Reporting */}
            <div style={{ marginTop: '24px', paddingTop: '20px', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px', marginBottom: '16px' }}>
                <div>
                  <h3 style={{ margin: '0 0 6px 0', color: '#ffb74d', display: 'flex', alignItems: 'center', gap: '8px', fontSize: '1.05rem' }}>
                    <span>🛡️</span> MANNA SND DAILY SIGNAL CAP PER ASSET (MAX 2 SIGNALS / DAY)
                  </h3>
                  <p style={{ fontSize: '0.85rem', color: '#aaa', margin: 0, maxWidth: '780px' }}>
                    Protective intraday burnout gate. Restricts each currency pair to a <strong>maximum of 2 signals per trading day (New York calendar day: 00:00 to 23:59 ET)</strong>. Eliminates 3rd+ continuation trades during late-session exhaustion and low-liquidity rollover hours.
                  </p>
                </div>
                <div>
                  {(() => {
                    const mannaStrat = strategiesList.find((s: any) => (s.id || s.strategyId) === 'manna_snd');
                    const isCapActive = mannaStrat?.dailySignalCapEnabled !== undefined ? Boolean(mannaStrat.dailySignalCapEnabled) : false;
                    return (
                      <button
                        type="button"
                        className="font-mono"
                        style={{
                          background: isCapActive ? '#00e676' : '#263238',
                          color: isCapActive ? '#000' : '#eceff1',
                          border: isCapActive ? '2px solid #00e676' : '2px solid #546e7a',
                          padding: '10px 20px',
                          borderRadius: '8px',
                          cursor: 'pointer',
                          fontWeight: 800,
                          fontSize: '0.88rem',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: '3px',
                          boxShadow: isCapActive ? '0 0 16px rgba(0, 230, 118, 0.45)' : 'none',
                          transition: 'all 0.2s ease'
                        }}
                        onClick={() => handleToggleDailyCap('manna_snd', isCapActive)}
                      >
                        <span style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.95rem' }}>
                          {isCapActive ? '⚡ 2-SIGNAL CAP: ON' : '🛡️ 2-SIGNAL CAP: OFF'}
                        </span>
                        <span style={{ fontSize: '0.72rem', opacity: 0.85, textDecoration: 'underline' }}>
                          {isCapActive ? 'Click to Turn OFF (Allow 3rd+ Signals)' : 'Click to Turn ON (Enforces 2 Signals Max / Day)'}
                        </span>
                      </button>
                    );
                  })()}
                </div>
              </div>

              {/* Side-by-Side Detailed Explanations: New Floor vs Old Floor */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px', marginTop: '14px' }}>
                {/* Impact under New Floor */}
                <div style={{ background: 'rgba(0, 230, 118, 0.05)', border: '1px solid rgba(0, 230, 118, 0.25)', borderRadius: '8px', padding: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                    <span style={{ fontSize: '1.2rem' }}>⚡</span>
                    <strong style={{ color: '#00e676', fontSize: '0.92rem' }}>EFFECT WITH NEW FLOOR (50% FLOOR + TP1 BE)</strong>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#ccc', lineHeight: 1.55 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
                      <div style={{ background: 'rgba(255,255,255,0.05)', padding: '8px', borderRadius: '4px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#888' }}>UNCAPPED (ALL 185 TRADES)</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#00e5ff' }}>+80.0R</div>
                        <div style={{ fontSize: '0.75rem', color: '#aaa' }}>37.3% WR | 1.72 PF</div>
                      </div>
                      <div style={{ background: 'rgba(0, 230, 118, 0.15)', border: '1px solid #00e676', padding: '8px', borderRadius: '4px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#00e676', fontWeight: 700 }}>CAPPED AT 2 SIGNALS (170 TRADES)</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#00e676' }}>+83.0R (+3.0R GAIN)</div>
                        <div style={{ fontSize: '0.75rem', color: '#cfd8dc' }}>38.8% WR | 1.84 PF</div>
                      </div>
                    </div>
                    <p style={{ margin: '0 0 6px 0', color: '#eee' }}>
                      Under the new rules, Signal #1 (<strong>+60.0R</strong>, 1.83 PF) and Signal #2 (<strong>+23.0R</strong>, 1.85 PF) are high-probability compounders.
                    </p>
                    <p style={{ margin: 0, color: '#bbb' }}>
                      However, 3rd+ signals on the same asset dropped to <strong>-3.0R</strong> (0.75 PF), with <strong>100% of the losses occurring during low-liquidity rollover hours (17:00–20:00 ET)</strong>. Capping at 2 signals purges this drag and lifts profit to <strong>+83.0R</strong>.
                    </p>
                  </div>
                </div>

                {/* Impact under Old Floor */}
                <div style={{ background: 'rgba(255, 171, 0, 0.05)', border: '1px solid rgba(255, 171, 0, 0.25)', borderRadius: '8px', padding: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                    <span style={{ fontSize: '1.2rem' }}>🛡️</span>
                    <strong style={{ color: '#ffb74d', fontSize: '0.92rem' }}>EFFECT WITH OLD FLOOR (100% FLOOR + 1.0R BE)</strong>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#ccc', lineHeight: 1.55 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
                      <div style={{ background: 'rgba(255,255,255,0.05)', padding: '8px', borderRadius: '4px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#888' }}>UNCAPPED (ALL 185 TRADES)</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ff5252' }}>-14.0R</div>
                        <div style={{ fontSize: '0.75rem', color: '#aaa' }}>16.8% WR | 0.83 PF</div>
                      </div>
                      <div style={{ background: 'rgba(255, 171, 0, 0.15)', border: '1px solid #ffb74d', padding: '8px', borderRadius: '4px' }}>
                        <div style={{ fontSize: '0.72rem', color: '#ffb74d', fontWeight: 700 }}>CAPPED AT 2 SIGNALS (170 TRADES)</div>
                        <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#ffb74d' }}>-8.0R (+6.0R SAVED)</div>
                        <div style={{ fontSize: '0.75rem', color: '#cfd8dc' }}>17.1% WR | 0.89 PF</div>
                      </div>
                    </div>
                    <p style={{ margin: '0 0 6px 0', color: '#eee' }}>
                      Under the old 100% stop floors and early +1.0R BE, 3rd+ continuation signals were a severe loss trap, losing <strong>-6.0R with an abysmal 0.45 Profit Factor</strong> and only 13.3% Win Rate.
                    </p>
                    <p style={{ margin: 0, color: '#bbb' }}>
                      Capping at 2 signals saved <strong>+6.0R</strong> from bleeding into whipsaws, though the old floor still suffered from early scratch-outs on Signal #1.
                    </p>
                  </div>
                </div>

                {/* Day Definition & Session Protection */}
                <div style={{ background: 'rgba(179, 136, 255, 0.05)', border: '1px solid rgba(179, 136, 255, 0.25)', borderRadius: '8px', padding: '16px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                    <span style={{ fontSize: '1.2rem' }}>🕒</span>
                    <strong style={{ color: '#b388ff', fontSize: '0.92rem' }}>DAY DEFINITION &amp; SESSION DISTRIBUTION</strong>
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#ccc', lineHeight: 1.55 }}>
                    <p style={{ margin: '0 0 8px 0', color: '#eee' }}>
                      <strong>Trading Day Boundary:</strong> Defined as the <strong>New York Calendar Day (00:00 to 23:59 ET)</strong>. The 2-signal counter resets automatically every midnight in New York.
                    </p>
                    <div style={{ background: 'rgba(0,0,0,0.25)', padding: '10px', borderRadius: '6px', borderLeft: '3px solid #b388ff' }}>
                      <div style={{ color: '#b388ff', fontWeight: 700, marginBottom: '4px' }}>Session Impact Under 2-Signal Cap:</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                        <span>🇬🇧 London Session (02:00–07:00 ET):</span>
                        <strong style={{ color: '#00e676' }}>0.0% Reduction (100% Preserved)</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                        <span>🇺🇸 NY AM Session (07:00–12:00 ET):</span>
                        <strong style={{ color: '#cfd8dc' }}>6.6% Reduction (4 filtered)</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                        <span>📉 NY PM Session (12:00–17:00 ET):</span>
                        <strong style={{ color: '#ffb74d' }}>23.5% Reduction (4 filtered)</strong>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                        <span>🚫 Rollover / Post-Close (17:00–20:00 ET):</span>
                        <strong style={{ color: '#ff5252' }}>100% Filtered (-3.0R eliminated)</strong>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* Live Panel: Assets Meeting 2-Signal Max in Last Day & Today */}
              <div style={{ marginTop: '16px', background: 'rgba(0, 0, 0, 0.35)', border: '1px solid rgba(255, 255, 255, 0.12)', borderRadius: '8px', padding: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
                  <div>
                    <h4 style={{ margin: '0 0 4px 0', color: '#fff', fontSize: '0.98rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span>📋</span> ASSETS MEETING THE 2-SIGNAL MAX (AUDIT &amp; LIVE STATUS)
                    </h4>
                    <p style={{ margin: 0, fontSize: '0.78rem', color: '#aaa' }}>
                      Real-time register of all instruments that reached the 2-signal limit for the selected trading day.
                    </p>
                  </div>

                  {/* Day Selector Pills */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '0.75rem', color: '#888', marginRight: '4px' }}>Select Day (ET):</span>
                    {dailyCapData?.availableDays && dailyCapData.availableDays.length > 0 ? (
                      dailyCapData.availableDays.slice(0, 5).map((d: string) => {
                        const isSelected = (selectedCapDay || dailyCapData.selectedDayET) === d;
                        const isToday = d === dailyCapData.currentDayET;
                        const isLastDay = d === dailyCapData.previousDayET;
                        return (
                          <button
                            key={d}
                            type="button"
                            onClick={() => {
                              setSelectedCapDay(d);
                              fetchDailyCapStatus(d);
                            }}
                            style={{
                              background: isSelected ? '#b388ff' : '#1e242b',
                              color: isSelected ? '#000' : '#ccc',
                              border: isSelected ? '1px solid #b388ff' : '1px solid #37474f',
                              padding: '4px 10px',
                              borderRadius: '4px',
                              fontSize: '0.75rem',
                              fontWeight: isSelected ? 800 : 500,
                              cursor: 'pointer'
                            }}
                          >
                            {d} {isToday ? '(Today)' : isLastDay ? '(Last Day)' : ''}
                          </button>
                        );
                      })
                    ) : (
                      <span style={{ fontSize: '0.75rem', color: '#666' }}>Loading dates...</span>
                    )}
                  </div>
                </div>

                {loadingDailyCap ? (
                  <div style={{ padding: '20px', textAlign: 'center', color: '#888', fontSize: '0.85rem' }}>
                    🔄 Querying daily signal registers...
                  </div>
                ) : dailyCapData?.allAssetsForDay && dailyCapData.allAssetsForDay.length > 0 ? (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: '12px' }}>
                    {dailyCapData.allAssetsForDay.map((asset: any) => {
                      const effectiveMax = asset.maxSignals || dailyCapData.maxSignals || 2;
                      const isCapReached = asset.signalsCount >= effectiveMax;
                      const isExcess = asset.signalsCount > effectiveMax;
                      const hasOverride = Boolean(asset.activeOverride);
                      const isBoosting = boostingInstrument === asset.instrument;

                      return (
                        <div
                          key={asset.instrument}
                          style={{
                            background: isExcess 
                              ? 'rgba(244, 67, 54, 0.08)' 
                              : isCapReached 
                              ? 'rgba(0, 230, 118, 0.08)' 
                              : 'rgba(255, 255, 255, 0.03)',
                            border: isExcess 
                              ? '1px solid rgba(244, 67, 54, 0.4)' 
                              : hasOverride
                              ? '1px solid #ffab00'
                              : isCapReached 
                              ? '1px solid rgba(0, 230, 118, 0.4)' 
                              : '1px solid rgba(255, 255, 255, 0.1)',
                            borderRadius: '6px',
                            padding: '12px'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <strong style={{ fontSize: '1rem', color: '#fff' }}>{asset.instrument}</strong>
                              <span style={{ fontSize: '0.68rem', padding: '2px 6px', borderRadius: '4px', background: 'rgba(255,255,255,0.1)', color: '#bbb' }}>
                                {asset.market.toUpperCase()}
                              </span>
                            </div>
                            <span
                              style={{
                                fontSize: '0.72rem',
                                fontWeight: 800,
                                padding: '3px 8px',
                                borderRadius: '4px',
                                background: isExcess ? '#d32f2f' : hasOverride ? '#ffab00' : isCapReached ? '#2e7d32' : '#37474f',
                                color: hasOverride ? '#000' : '#fff'
                              }}
                            >
                              {asset.signalsCount} / {effectiveMax} SIGNALS
                            </span>
                          </div>

                          <div style={{ fontSize: '0.76rem', marginBottom: '8px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span style={{ color: '#aaa' }}>Enforcement:</span>
                            {dailyCapData.isCapEnabled ? (
                              hasOverride ? (
                                <span style={{ color: '#ffab00', fontWeight: 800 }}>⚡ Boosted Cap ({effectiveMax} Max)</span>
                              ) : isCapReached ? (
                                <span style={{ color: '#00e676', fontWeight: 700 }}>🚫 CAP ACTIVE (3rd+ Blocked)</span>
                              ) : (
                                <span style={{ color: '#00e5ff' }}>✅ Open ({ effectiveMax - asset.signalsCount } remaining)</span>
                              )
                            ) : (
                              <span style={{ color: '#ffb74d' }}>⚠️ Uncapped (Toggle is OFF)</span>
                            )}
                          </div>

                          {/* Active Override Status Banner */}
                          {hasOverride && (
                            <div
                              style={{
                                margin: '8px 0',
                                padding: '8px 10px',
                                background: 'rgba(255, 171, 0, 0.1)',
                                border: '1px solid rgba(255, 171, 0, 0.4)',
                                borderRadius: '6px',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                fontSize: '0.72rem'
                              }}
                            >
                              <div>
                                <div style={{ color: '#ffab00', fontWeight: 800 }}>
                                  ⚡ +{asset.activeOverride.extra_signals} Extra Signal ({effectiveMax} Max)
                                </div>
                                <div style={{ color: '#aaa', fontSize: '0.67rem' }}>
                                  Scope: {asset.activeOverride.scope_type === 'session' ? `${(asset.activeOverride.session_name || 'Active').toUpperCase()} Session` : '24-Hour Period'}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleResetCapOverride(asset.instrument)}
                                style={{
                                  background: 'rgba(255, 23, 68, 0.2)',
                                  border: '1px solid #ff1744',
                                  color: '#ff1744',
                                  padding: '3px 8px',
                                  borderRadius: '4px',
                                  cursor: 'pointer',
                                  fontWeight: 800,
                                  fontSize: '0.7rem'
                                }}
                                title="Cancel override and revert to default cap"
                              >
                                ✕ Reset
                              </button>
                            </div>
                          )}

                          {/* Booster Controls Drawer */}
                          <div style={{ marginTop: '8px', marginBottom: '8px' }}>
                            {!isBoosting ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setBoostingInstrument(asset.instrument);
                                  setBoostExtra(1);
                                  setBoostScope('session');
                                }}
                                style={{
                                  width: '100%',
                                  background: hasOverride ? 'rgba(255, 171, 0, 0.12)' : 'rgba(0, 229, 255, 0.08)',
                                  border: hasOverride ? '1px solid rgba(255, 171, 0, 0.4)' : '1px solid rgba(0, 229, 255, 0.3)',
                                  color: hasOverride ? '#ffb74d' : '#00e5ff',
                                  padding: '5px 8px',
                                  borderRadius: '4px',
                                  cursor: 'pointer',
                                  fontWeight: 700,
                                  fontSize: '0.73rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  gap: '6px',
                                  transition: 'all 0.2s ease'
                                }}
                              >
                                <span>⚡</span> {hasOverride ? 'Modify Asset Cap' : 'Increase Cap (Session / 24hr)'}
                              </button>
                            ) : (
                              <div style={{ background: 'rgba(0, 0, 0, 0.5)', border: '1px solid #00e5ff', borderRadius: '6px', padding: '10px' }}>
                                <div style={{ fontSize: '0.73rem', fontWeight: 800, color: '#00e5ff', marginBottom: '6px' }}>
                                  ⚡ BOOST CAP: {asset.instrument}
                                </div>

                                <div style={{ marginBottom: '6px' }}>
                                  <div style={{ fontSize: '0.67rem', color: '#aaa', marginBottom: '3px' }}>Extra Allowance:</div>
                                  <div style={{ display: 'flex', gap: '6px' }}>
                                    {[1, 2].map((extra) => (
                                      <button
                                        key={extra}
                                        type="button"
                                        onClick={() => setBoostExtra(extra)}
                                        style={{
                                          flex: 1,
                                          padding: '4px 6px',
                                          borderRadius: '4px',
                                          fontSize: '0.7rem',
                                          fontWeight: boostExtra === extra ? 800 : 500,
                                          background: boostExtra === extra ? '#00e5ff' : 'rgba(255, 255, 255, 0.05)',
                                          color: boostExtra === extra ? '#000' : '#ccc',
                                          border: boostExtra === extra ? '1px solid #00e5ff' : '1px solid rgba(255, 255, 255, 0.1)',
                                          cursor: 'pointer'
                                        }}
                                      >
                                        +{extra} (Max {(dailyCapData.maxSignals || 2) + extra})
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <div style={{ marginBottom: '8px' }}>
                                  <div style={{ fontSize: '0.67rem', color: '#aaa', marginBottom: '3px' }}>Duration Scope:</div>
                                  <div style={{ display: 'flex', gap: '6px' }}>
                                    <button
                                      type="button"
                                      onClick={() => setBoostScope('session')}
                                      style={{
                                        flex: 1,
                                        padding: '4px 6px',
                                        borderRadius: '4px',
                                        fontSize: '0.7rem',
                                        fontWeight: boostScope === 'session' ? 800 : 500,
                                        background: boostScope === 'session' ? '#b388ff' : 'rgba(255, 255, 255, 0.05)',
                                        color: boostScope === 'session' ? '#000' : '#ccc',
                                        border: boostScope === 'session' ? '1px solid #b388ff' : '1px solid rgba(255, 255, 255, 0.1)',
                                        cursor: 'pointer'
                                      }}
                                    >
                                      ⏱️ Session
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setBoostScope('24hr')}
                                      style={{
                                        flex: 1,
                                        padding: '4px 6px',
                                        borderRadius: '4px',
                                        fontSize: '0.7rem',
                                        fontWeight: boostScope === '24hr' ? 800 : 500,
                                        background: boostScope === '24hr' ? '#ffb74d' : 'rgba(255, 255, 255, 0.05)',
                                        color: boostScope === '24hr' ? '#000' : '#ccc',
                                        border: boostScope === '24hr' ? '1px solid #ffb74d' : '1px solid rgba(255, 255, 255, 0.1)',
                                        cursor: 'pointer'
                                      }}
                                    >
                                      📅 24-Hour
                                    </button>
                                  </div>
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                                  <button
                                    type="button"
                                    onClick={() => setBoostingInstrument(null)}
                                    style={{
                                      background: 'transparent',
                                      border: '1px solid #546e7a',
                                      color: '#bbb',
                                      padding: '3px 8px',
                                      borderRadius: '4px',
                                      fontSize: '0.68rem',
                                      cursor: 'pointer'
                                    }}
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={savingBoost}
                                    onClick={() => handleApplyCapOverride(asset.instrument, asset.market)}
                                    style={{
                                      background: '#00e676',
                                      border: 'none',
                                      color: '#000',
                                      padding: '3px 10px',
                                      borderRadius: '4px',
                                      fontSize: '0.7rem',
                                      fontWeight: 800,
                                      cursor: savingBoost ? 'not-allowed' : 'pointer'
                                    }}
                                  >
                                    {savingBoost ? 'Saving...' : '✓ Boost'}
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Individual Signal Log */}
                          <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            {asset.signals.map((sig: any, idx: number) => {
                              const isLong = (sig.bias || '').toLowerCase() === 'long';
                              return (
                                <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', color: '#ccc' }}>
                                  <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <span style={{ color: '#888' }}>#{idx + 1}</span>
                                    <span style={{ color: '#bbb' }}>{sig.timeET || '—'} ET</span>
                                    <span style={{ color: isLong ? '#00e676' : '#ff5252', fontWeight: 700 }}>
                                      {sig.bias ? sig.bias.toUpperCase() : 'TRADE'}
                                    </span>
                                    {sig.killzone && (
                                      <span style={{ color: '#78909c', fontSize: '0.68rem' }}>({sig.killzone})</span>
                                    )}
                                  </span>
                                  <span>
                                    {sig.outcome ? (
                                      <span style={{ color: sig.realizedR > 0 ? '#00e676' : sig.realizedR < 0 ? '#ff5252' : '#ffb74d' }}>
                                        {sig.outcome.toUpperCase()} ({sig.realizedR > 0 ? `+${sig.realizedR}R` : `${sig.realizedR}R`})
                                      </span>
                                    ) : (
                                      <span style={{ color: '#00e5ff' }}>{sig.state || 'ACTIVE'}</span>
                                    )}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div style={{ padding: '24px', textAlign: 'center', color: '#888', fontSize: '0.85rem' }}>
                    No signals recorded yet for {selectedCapDay || dailyCapData?.selectedDayET || 'the selected day'}.
                  </div>
                )}
              </div>
            </div>

            {/* Twin-Profile Engine Tuning Controls for Sentinel V2 */}
            <div style={{ marginTop: '24px', paddingTop: '20px', borderTop: '1px solid rgba(255,255,255,0.1)' }}>
              <h3 style={{ margin: '0 0 12px 0', color: '#b388ff' }}>🎛️ MANNA ELITE V1 (SENTINEL V2) SPECIALIZED ENGINE TUNING PROFILES</h3>
              <p style={{ fontSize: '0.85rem', color: '#aaa', marginBottom: '16px' }}>
                Specialized tuning tool strictly for Manna Elite V1 (Sentinel V2). Independently dial signal volume limits (1-10) and conviction cutoffs for Super Admin vs Public (Admins &amp; Clients).
              </p>

              <form onSubmit={handleSaveTuning} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
                {/* Super Admin Profile */}
                <div style={{ background: 'rgba(179, 136, 255, 0.08)', border: '1px solid rgba(179, 136, 255, 0.3)', borderRadius: '8px', padding: '16px' }}>
                  <h4 style={{ margin: '0 0 12px 0', color: '#b388ff' }}>👑 Super Admin Master Profile</h4>
                  <div style={{ marginBottom: '12px' }}>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: '#ccc', marginBottom: '4px' }}>Max Signals Per Session (1-10):</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={superAdminMaxSignals}
                      onChange={(e) => setSuperAdminMaxSignals(Number(e.target.value))}
                      style={{ width: '100%', background: '#111', border: '1px solid #444', color: '#fff', padding: '6px 10px', borderRadius: '4px' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: '#ccc', marginBottom: '4px' }}>Min Conviction Cutoff (%):</label>
                    <input
                      type="number"
                      step={0.5}
                      min={70}
                      max={95}
                      value={superAdminMinConviction}
                      onChange={(e) => setSuperAdminMinConviction(Number(e.target.value))}
                      style={{ width: '100%', background: '#111', border: '1px solid #444', color: '#fff', padding: '6px 10px', borderRadius: '4px' }}
                    />
                  </div>
                </div>

                {/* Public Client Profile */}
                <div style={{ background: 'rgba(0, 229, 255, 0.08)', border: '1px solid rgba(0, 229, 255, 0.3)', borderRadius: '8px', padding: '16px' }}>
                  <h4 style={{ margin: '0 0 12px 0', color: '#00e5ff' }}>👥 Client &amp; Admin Public Profile</h4>
                  <div style={{ marginBottom: '12px' }}>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: '#ccc', marginBottom: '4px' }}>Max Signals Per Session (1-10):</label>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      value={publicMaxSignals}
                      onChange={(e) => setPublicMaxSignals(Number(e.target.value))}
                      style={{ width: '100%', background: '#111', border: '1px solid #444', color: '#fff', padding: '6px 10px', borderRadius: '4px' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', color: '#ccc', marginBottom: '4px' }}>Min Conviction Cutoff (%):</label>
                    <input
                      type="number"
                      step={0.5}
                      min={70}
                      max={95}
                      value={publicMinConviction}
                      onChange={(e) => setPublicMinConviction(Number(e.target.value))}
                      style={{ width: '100%', background: '#111', border: '1px solid #444', color: '#fff', padding: '6px 10px', borderRadius: '4px' }}
                    />
                  </div>
                </div>

                {/* Original Working Baseline Reference Card */}
                <div style={{ background: 'rgba(255, 171, 0, 0.08)', border: '1px solid rgba(255, 171, 0, 0.3)', borderRadius: '8px', padding: '16px' }}>
                  <h4 style={{ margin: '0 0 12px 0', color: '#ffab00' }}>📌 Original Baseline Reference</h4>
                  <div style={{ fontSize: '0.8rem', color: '#ccc', marginBottom: '6px' }}>
                    <strong>Max Signals / Session:</strong> <span style={{ color: '#00e676', fontWeight: 800 }}>6</span> (3 Futures + 3 Forex)
                  </div>
                  <div style={{ fontSize: '0.8rem', color: '#ccc', marginBottom: '10px' }}>
                    <strong>Min Conviction Cutoff:</strong> <span style={{ color: '#00e676', fontWeight: 800 }}>70.0%</span>
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#aaa', marginBottom: '12px' }}>
                    Original active Sentinel V2 performance baseline.
                  </div>
                  <button
                    type="button"
                    className="font-mono"
                    style={{ background: 'rgba(255, 171, 0, 0.2)', border: '1px solid #ffab00', color: '#ffab00', padding: '5px 10px', borderRadius: '4px', fontSize: '0.75rem', cursor: 'pointer' }}
                    onClick={() => {
                      setSuperAdminMaxSignals(6);
                      setSuperAdminMinConviction(70.0);
                      setPublicMaxSignals(6);
                      setPublicMinConviction(70.0);
                    }}
                  >
                    ↺ Reset Both Profiles to Baseline
                  </button>
                </div>

                <div style={{ gridColumn: '1 / -1', textAlign: 'right' }}>
                  <button
                    type="submit"
                    disabled={savingTuning}
                    className="font-mono"
                    style={{ background: '#00e5ff', color: '#000', fontWeight: 800, padding: '8px 20px', borderRadius: '6px', border: 'none', cursor: 'pointer' }}
                  >
                    {savingTuning ? 'Saving...' : '💾 Save Engine Tuning Profiles'}
                  </button>
                </div>
              </form>
            </div>
          </div>
          </>
        )}

        {/* TAB: Strategy Analytics & LLM Export */}
        {activeTab === 'strategy_comparison' && (
          <StrategyComparisonDashboard />
        )}

        {/* TAB: EdgeFinder Signal Card Confluence Performance & Mathematical Proof Lab */}
        {activeTab === 'confluence_tracker' && (
          <>
            <ConfluencePerformanceTracker />
            <ResearchEngineExportCard />
          </>
        )}

        {/* TAB 6: Admin Audit Log */}
        {activeTab === 'admin_audit' && (
          <div className="super-card font-mono">
            <h2 style={{ margin: '0 0 16px 0', color: '#ffab00' }}>🛡️ Admin Command Audit Trail ({adminLogs.length} Events)</h2>
            <div className="table-responsive">
              <table className="runs-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Admin Email</th>
                    <th>Action</th>
                    <th>Target / Details</th>
                  </tr>
                </thead>
                <tbody>
                  {adminLogs.map((l: any, idx: number) => (
                    <tr key={idx}>
                      <td style={{ fontSize: '0.8rem', color: '#888' }}>{l.timestamp}</td>
                      <td style={{ color: '#ffab00' }}>{l.userEmail}</td>
                      <td><span className="market-tag font-mono" style={{ background: 'rgba(255, 171, 0, 0.2)', color: '#ffab00' }}>{l.actionDetails?.action || l.eventType}</span></td>
                      <td style={{ fontSize: '0.82rem', color: '#aaa' }}>{JSON.stringify(l.actionDetails || {})}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB: Client Accuracy Intelligence */}
        {activeTab === 'client_accuracy' && (
          <div className="font-mono">
            {/* Header / Summary Bar */}
            <div className="super-card font-mono" style={{ borderColor: '#00e676', background: 'rgba(0, 230, 118, 0.04)', marginBottom: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
                <div>
                  <h2 style={{ margin: 0, color: '#00e676', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    🏷️ CLIENT SIGNAL SELECTION ACCURACY INTELLIGENCE
                  </h2>
                  <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: '#aaa' }}>
                    Tracking community demo-trading signal picks vs Manna's Institutional Decision Matrix.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '10px' }}>
                  <button
                    type="button"
                    className="font-mono"
                    style={{
                      background: 'rgba(0, 230, 118, 0.15)',
                      border: '1px solid #00e676',
                      color: '#00e676',
                      padding: '7px 16px',
                      borderRadius: '6px',
                      cursor: 'pointer',
                      fontWeight: 800,
                      fontSize: '0.8rem'
                    }}
                    onClick={fetchClientAccuracy}
                    disabled={loadingClientAccuracy}
                  >
                    {loadingClientAccuracy ? '⏳ Refreshing...' : '🔄 Refresh Data'}
                  </button>
                  <a
                    href={`${API_BASE}/api/admin/analytics/export-csv`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono"
                    style={{
                      background: 'rgba(255, 171, 0, 0.15)',
                      border: '1px solid #ffab00',
                      color: '#ffab00',
                      padding: '7px 16px',
                      borderRadius: '6px',
                      textDecoration: 'none',
                      fontWeight: 800,
                      fontSize: '0.8rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '6px'
                    }}
                  >
                    📥 Download CSV Analytics
                  </a>
                </div>
              </div>
            </div>

            {/* KPI Cards Grid */}
            <div className="stat-grid-4 font-mono" style={{ marginBottom: '20px' }}>
              <div className="stat-box" style={{ borderColor: '#00e5ff', background: 'rgba(0, 229, 255, 0.05)' }}>
                <div className="stat-box-title">🏷️ Total Signals Tagged</div>
                <div className="stat-box-value" style={{ color: '#00e5ff' }}>{clientAccuracy?.totalTags || 0}</div>
                <div style={{ fontSize: '0.72rem', color: '#888', marginTop: '4px' }}>
                  {clientAccuracy?.uniqueTaggers || 0} Unique Traders
                </div>
              </div>

              <div className="stat-box" style={{ borderColor: '#00e676', background: 'rgba(0, 230, 118, 0.05)' }}>
                <div className="stat-box-title">🎯 Client Win Rate</div>
                <div className="stat-box-value" style={{ color: '#00e676' }}>
                  {clientAccuracy?.clientWinRate !== undefined ? `${clientAccuracy.clientWinRate}%` : '0%'}
                </div>
                <div style={{ fontSize: '0.72rem', color: '#888', marginTop: '4px' }}>
                  {clientAccuracy?.clientWins || 0} Wins / {clientAccuracy?.resolvedCount || 0} Resolved
                </div>
              </div>

              <div className="stat-box" style={{ borderColor: '#ce93d8', background: 'rgba(156, 39, 176, 0.05)' }}>
                <div className="stat-box-title">📊 System Win Rate</div>
                <div className="stat-box-value" style={{ color: '#ce93d8' }}>
                  {clientAccuracy?.systemWinRate !== undefined ? `${clientAccuracy.systemWinRate}%` : '0%'}
                </div>
                <div style={{ fontSize: '0.72rem', color: '#888', marginTop: '4px' }}>
                  Decision Matrix Baseline
                </div>
              </div>

              <div className="stat-box" style={{ borderColor: (clientAccuracy?.edgeDelta || 0) >= 0 ? '#00e676' : '#ffab00', background: 'rgba(255, 171, 0, 0.05)' }}>
                <div className="stat-box-title">⚡ Client Edge Delta</div>
                <div className="stat-box-value" style={{ color: (clientAccuracy?.edgeDelta || 0) >= 0 ? '#00e676' : '#ffab00' }}>
                  {clientAccuracy?.edgeDelta !== undefined ? `${clientAccuracy.edgeDelta >= 0 ? '+' : ''}${clientAccuracy.edgeDelta}%` : '0.0%'}
                </div>
                <div style={{ fontSize: '0.72rem', color: '#888', marginTop: '4px' }}>
                  Client Alpha vs Matrix
                </div>
              </div>
            </div>

            {/* Breakdown Section: Instruments & Strategies */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '20px', marginBottom: '20px' }}>
              <div className="super-card font-mono" style={{ borderColor: 'rgba(255,255,255,0.1)' }}>
                <h3 style={{ margin: '0 0 12px 0', color: '#00e5ff', fontSize: '0.95rem' }}>📈 Most Tagged Instruments</h3>
                {(!clientAccuracy?.topInstruments || clientAccuracy.topInstruments.length === 0) ? (
                  <div style={{ color: '#888', fontSize: '0.8rem', padding: '12px 0' }}>No signals tagged yet.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {clientAccuracy.topInstruments.map(([sym, count]: [string, number]) => (
                      <div key={sym} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <span style={{ fontWeight: 800, color: '#ffd700' }}>{sym}</span>
                        <span className="market-tag font-mono" style={{ background: 'rgba(0, 229, 255, 0.15)', color: '#00e5ff' }}>{count} tags</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="super-card font-mono" style={{ borderColor: 'rgba(255,255,255,0.1)' }}>
                <h3 style={{ margin: '0 0 12px 0', color: '#ce93d8', fontSize: '0.95rem' }}>⚙️ Strategy Selection Distribution</h3>
                {(!clientAccuracy?.topStrategies || clientAccuracy.topStrategies.length === 0) ? (
                  <div style={{ color: '#888', fontSize: '0.8rem', padding: '12px 0' }}>No strategy tags recorded.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {clientAccuracy.topStrategies.map(([strat, count]: [string, number]) => (
                      <div key={strat} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 12px', background: 'rgba(255,255,255,0.03)', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.06)' }}>
                        <span style={{ fontWeight: 700, color: '#fff' }}>{strat === 'manna_snd' ? 'Manna SnD' : 'Sentinel V2'}</span>
                        <span className="market-tag font-mono" style={{ background: 'rgba(156, 39, 176, 0.2)', color: '#ce93d8' }}>{count} tags</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Trader Accuracy Leaderboard */}
            <div className="super-card font-mono" style={{ marginBottom: '20px' }}>
              <h3 style={{ margin: '0 0 14px 0', color: '#ffab00', fontSize: '1rem' }}>
                🏆 Trader Selection Accuracy Leaderboard
              </h3>
              {(!clientAccuracy?.perUserStats || clientAccuracy.perUserStats.length === 0) ? (
                <div style={{ color: '#888', fontSize: '0.82rem', padding: '16px 0' }}>
                  No trader tags recorded yet. As clients tag signals on their dashboard, their accuracy will appear here.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="runs-table">
                    <thead>
                      <tr>
                        <th>Trader Email</th>
                        <th>Total Tags</th>
                        <th>Wins</th>
                        <th>Losses</th>
                        <th>Win Rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {clientAccuracy.perUserStats.map((u: any, idx: number) => (
                        <tr key={idx}>
                          <td style={{ color: '#fff', fontWeight: 700 }}>{u.email}</td>
                          <td style={{ color: '#00e5ff' }}>{u.tags}</td>
                          <td style={{ color: '#00e676' }}>{u.wins}</td>
                          <td style={{ color: '#ff1744' }}>{u.losses}</td>
                          <td>
                            {u.winRate !== null ? (
                              <span style={{ fontWeight: 800, color: u.winRate >= 60 ? '#00e676' : u.winRate >= 50 ? '#ffab00' : '#ff1744' }}>
                                {u.winRate}%
                              </span>
                            ) : (
                              <span style={{ color: '#888' }}>Pending</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Recent Tags Feed */}
            <div className="super-card font-mono">
              <h3 style={{ margin: '0 0 14px 0', color: '#00e676', fontSize: '1rem' }}>
                📡 Live Community Signal Tags Feed
              </h3>
              {(!clientAccuracy?.recentTags || clientAccuracy.recentTags.length === 0) ? (
                <div style={{ color: '#888', fontSize: '0.82rem', padding: '16px 0' }}>
                  No tagged signals yet.
                </div>
              ) : (
                <div className="table-responsive">
                  <table className="runs-table">
                    <thead>
                      <tr>
                        <th>Tagged At</th>
                        <th>Trader</th>
                        <th>Instrument</th>
                        <th>Bias</th>
                        <th>Conviction</th>
                        <th>Outcome</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {clientAccuracy.recentTags.map((t: any) => (
                        <tr key={t.id}>
                          <td style={{ fontSize: '0.78rem', color: '#888' }}>
                            {t.tagged_at ? new Date(t.tagged_at).toLocaleString() : '-'}
                          </td>
                          <td style={{ color: '#aaa', fontSize: '0.82rem' }}>{t.user_email}</td>
                          <td style={{ color: '#ffd700', fontWeight: 800 }}>{t.instrument}</td>
                          <td>
                            <span style={{ color: (t.bias || '').toLowerCase() === 'long' ? '#00e676' : '#ff1744', fontWeight: 700 }}>
                              {(t.bias || 'LONG').toUpperCase()}
                            </span>
                          </td>
                          <td style={{ color: '#00e5ff' }}>{t.conviction_score ? `${t.conviction_score}%` : '-'}</td>
                          <td>
                            <span className="market-tag font-mono" style={{ background: t.outcome_type ? 'rgba(255,255,255,0.08)' : 'rgba(255, 171, 0, 0.1)', color: t.outcome_type ? '#fff' : '#ffab00' }}>
                              {t.outcome_type ? t.outcome_type.toUpperCase() : '⏳ PENDING'}
                            </span>
                          </td>
                          <td>
                            {t.outcome_type ? (
                              <span style={{ fontWeight: 800, color: t.was_correct === 1 ? '#00e676' : '#ff1744' }}>
                                {t.was_correct === 1 ? '✅ WIN' : '❌ LOSS'}
                              </span>
                            ) : (
                              <span style={{ color: '#666' }}>—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: Daily Published Trade Ledger & Verified Record Wall */}
        {activeTab === 'broker_feed' && <BrokerAutoExecutionPanel />}
        {activeTab === 'daily_ledger' && <DailyTradeLedgerPanel />}
      </main>

      {/* User Activity Audit Modal */}
      {activityModalEmail && (
        <div className="super-modal-overlay">
          <div className="super-modal-content font-mono">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '12px' }}>
              <h2 style={{ margin: 0, color: '#00e5ff' }}>📜 Activity Audit Timeline: {activityModalEmail}</h2>
              <button onClick={() => setActivityModalEmail(null)} style={{ background: 'none', border: 'none', color: '#ff1744', fontSize: '1.2rem', cursor: 'pointer' }}>✖</button>
            </div>

            {loadingUserActivity ? (
              <div style={{ color: '#aaa', padding: '20px 0' }}>Loading user timeline...</div>
            ) : userActivityData?.logs?.length === 0 ? (
              <div style={{ color: '#aaa', padding: '20px 0' }}>No specific events recorded for this user session yet.</div>
            ) : (
              <div>
                {userActivityData?.logs?.map((l: any, idx: number) => (
                  <div key={idx} className="timeline-event">
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: '#888', marginBottom: '4px' }}>
                      <span>{l.timestamp}</span>
                      <span style={{ color: '#b388ff' }}>{l.eventType.toUpperCase()}</span>
                    </div>
                    <div style={{ fontSize: '0.9rem', color: '#fff', fontWeight: 700 }}>
                      Path: <span style={{ color: '#ffab00' }}>{l.path}</span>
                    </div>
                    {l.actionDetails && (
                      <div style={{ fontSize: '0.8rem', color: '#aaa', marginTop: '4px' }}>
                        Action: {l.actionDetails.action} {l.actionDetails.instrument ? `(${l.actionDetails.instrument})` : ''}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit User Governance Modal */}
      {editingUser && (
        <div className="super-modal-overlay">
          <div className="super-modal-content font-mono" style={{ maxWidth: '500px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '12px' }}>
              <h2 style={{ margin: 0, color: '#b388ff' }}>⚙️ User Account Governance</h2>
              <button onClick={() => setEditingUser(null)} style={{ background: 'none', border: 'none', color: '#ff1744', fontSize: '1.2rem', cursor: 'pointer' }}>✖</button>
            </div>

            <form onSubmit={handleSaveUserGovernance}>
              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Email Address</label>
                <input type="text" value={editingUser.email} disabled style={{ width: '100%', padding: '8px', background: '#111', border: '1px solid #333', color: '#888', borderRadius: '4px' }} />
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Display Name</label>
                <input type="text" value={editName} onChange={e => setEditName(e.target.value)} style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #7c4dff', color: '#fff', borderRadius: '4px' }} />
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Role Privileges</label>
                <select value={editRole} onChange={e => setEditRole(e.target.value as any)} style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #ffab00', color: '#ffab00', borderRadius: '4px', fontWeight: 800 }}>
                  <option value="trader">👨‍💻 Standard Trader</option>
                  <option value="admin">⚙️ System Administrator</option>
                  <option value="super_admin">👁️ Master Super Admin</option>
                </select>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Subscription Access Tier</label>
                <select value={editTier} onChange={e => setEditTier(e.target.value as any)} style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #b388ff', color: '#b388ff', borderRadius: '4px', fontWeight: 700 }}>
                  <option value="free">Free Tier</option>
                  <option value="forex_only">Forex Only Tier</option>
                  <option value="futures_forex">Futures &amp; Forex VIP Tier</option>
                </select>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Account Status</label>
                <select value={editStatus} onChange={e => setEditStatus(e.target.value as any)} style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #00e676', color: editStatus === 'active' ? '#00e676' : '#ff1744', borderRadius: '4px', fontWeight: 800 }}>
                  <option value="active">🟢 Active Account</option>
                  <option value="suspended">🚫 Suspended Account</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setEditingUser(null)} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.1)', border: 'none', color: '#ccc', borderRadius: '4px', cursor: 'pointer' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 20px', background: '#b388ff', border: 'none', color: '#090314', fontWeight: 900, borderRadius: '4px', cursor: 'pointer' }}>Save Governance Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {activeTab === 'exclusive_signals' && (
        <div style={{ padding: '0' }}>
          <ExclusiveSignalsDashboard />
        </div>
      )}

      {/* Create Account Modal */}
      {showAddAccountModal && (
        <div className="super-modal-overlay">
          <div className="super-modal-content font-mono" style={{ maxWidth: '500px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid rgba(255,255,255,0.1)', paddingBottom: '12px' }}>
              <h2 style={{ margin: 0, color: '#b388ff' }}>➕ Create User or Admin Account</h2>
              <button onClick={() => setShowAddAccountModal(false)} style={{ background: 'none', border: 'none', color: '#ff1744', fontSize: '1.2rem', cursor: 'pointer' }}>✖</button>
            </div>

            <form onSubmit={handleSuperCreateAccount}>
              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Display Name</label>
                <input type="text" value={newAccName} onChange={e => setNewAccName(e.target.value)} required placeholder="e.g. Chadwin Solomon" style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #7c4dff', color: '#fff', borderRadius: '4px' }} />
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Email Address</label>
                <input type="email" value={newAccEmail} onChange={e => setNewAccEmail(e.target.value)} required placeholder="e.g. trader@example.com" style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #7c4dff', color: '#fff', borderRadius: '4px' }} />
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Role Privileges</label>
                <select value={newAccRole} onChange={e => setNewAccRole(e.target.value as any)} style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #ffab00', color: '#ffab00', borderRadius: '4px', fontWeight: 800 }}>
                  <option value="trader">👨‍💻 Standard Trader</option>
                  <option value="admin">⚙️ System Administrator</option>
                </select>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '0.78rem', color: '#aaa', marginBottom: '4px' }}>Subscription Access Tier</label>
                <select value={newAccTier} onChange={e => setNewAccTier(e.target.value as any)} style={{ width: '100%', padding: '8px', background: '#090314', border: '1px solid #b388ff', color: '#b388ff', borderRadius: '4px', fontWeight: 700 }}>
                  <option value="free">Free Tier</option>
                  <option value="forex_only">Forex Only Tier</option>
                  <option value="futures_forex">Futures &amp; Forex VIP Tier</option>
                </select>
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button type="button" onClick={() => setShowAddAccountModal(false)} style={{ padding: '8px 16px', background: 'rgba(255,255,255,0.1)', border: 'none', color: '#ccc', borderRadius: '4px', cursor: 'pointer' }}>Cancel</button>
                <button type="submit" style={{ padding: '8px 20px', background: '#b388ff', border: 'none', color: '#090314', fontWeight: 900, borderRadius: '4px', cursor: 'pointer' }}>Create Account</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
