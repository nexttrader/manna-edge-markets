import React, { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import './SuperAdminPanel.css';
import '../components/admin/ui/AdminDesignSystem.css';
import { AdminHeader } from '../components/admin/ui/AdminHeader';
import type { AdminTabConfig } from '../components/admin/ui/AdminHeader';
import { ConsoleSubNav } from '../components/admin/ui/ConsoleSubNav';
import { ConsoleIcon } from '../components/admin/ui/ConsoleIcons';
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
import { ExclusiveSignalsDashboard, type ExclusiveSection } from '../components/admin/ExclusiveSignalsDashboard';
import { DailyTradeLedgerPanel } from '../components/admin/DailyTradeLedgerPanel';
import { BrokerAutoExecutionPanel } from '../components/admin/BrokerAutoExecutionPanel';
import { SignalCenterPanel } from '../components/admin/SignalCenterPanel';
import { startVisibilityPoll } from '../utils/visibilityPoll';

type VaultLeafTab =
  | 'overview'
  | 'notifications'
  | 'broker_feed'
  | 'assets'
  | 'daily_ledger'
  | 'strategies'
  | 'sentinel'
  | 'exclusive_signals'
  | 'strategy_comparison'
  | 'confluence_tracker'
  | 'client_accuracy'
  | 'roster'
  | 'marketing'
  | 'system'
  | 'admin_audit';

type VaultPrimaryTab = 'overview' | 'signals' | 'strategies' | 'analytics' | 'roster' | 'growth' | 'system';

function normalizeVaultTab(raw: string | null): VaultLeafTab {
  switch (raw) {
    case 'signal_center':
    case 'notifications':
    case 'signals':
      return 'notifications';
    case 'broker_feed':
    case 'assets':
    case 'daily_ledger':
    case 'strategies':
    case 'sentinel':
      return raw;
    case 'exclusive_signals':
    case 'elite_fractal':
    case 'elite_fractal_calendar':
    case 'elite_fractal_telemetry':
      return 'exclusive_signals';
    case 'strategy_comparison':
    case 'confluence_tracker':
    case 'client_accuracy':
    case 'roster':
    case 'admin_audit':
    case 'system':
      return raw;
    case 'analytics':
      return 'strategy_comparison';
    case 'growth':
    case 'marketing':
    case 'heatmap':
      return 'marketing';
    case 'health':
    case 'governance':
      return 'system';
    default:
      return 'overview';
  }
}

function getPrimaryVaultTab(leaf: VaultLeafTab): VaultPrimaryTab {
  if (leaf === 'notifications' || leaf === 'broker_feed' || leaf === 'assets' || leaf === 'daily_ledger') return 'signals';
  if (leaf === 'strategies' || leaf === 'sentinel' || leaf === 'exclusive_signals') return 'strategies';
  if (leaf === 'strategy_comparison' || leaf === 'confluence_tracker' || leaf === 'client_accuracy') return 'analytics';
  if (leaf === 'roster') return 'roster';
  if (leaf === 'marketing') return 'growth';
  if (leaf === 'system' || leaf === 'admin_audit') return 'system';
  return 'overview';
}

export const SuperAdminPanel: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const initialActiveTab = normalizeVaultTab(searchParams.get('tab'));
  const rawInitialTab = searchParams.get('tab');
  const rawInitialSection = searchParams.get('section') as ExclusiveSection | null;
  const validExclusiveSections: ExclusiveSection[] = ['live', 'runners', 'calendar', 'telemetry', 'analytics', 'history', 'export'];
  const initialExclusiveSection: ExclusiveSection =
    rawInitialTab === 'elite_fractal_calendar'
      ? 'calendar'
      : rawInitialTab === 'elite_fractal_telemetry'
      ? 'telemetry'
      : rawInitialSection && validExclusiveSections.includes(rawInitialSection)
      ? rawInitialSection
      : 'live';

  const [activeTab, setActiveTab] = useState<VaultLeafTab>(initialActiveTab);
  const [exclusiveSection, setExclusiveSection] = useState<ExclusiveSection>(initialExclusiveSection);
  const [exclusiveSectionNonce, setExclusiveSectionNonce] = useState(0);
  const [isCommandCenterOpen, setIsCommandCenterOpen] = useState(false);
  const [showSndRulesRef, setShowSndRulesRef] = useState(false);
  const [showCapHistoryRef, setShowCapHistoryRef] = useState(false);

  const handleSelectTab = (tab: string) => {
    const normalized = normalizeVaultTab(tab);
    setActiveTab(normalized);
    if (tab === 'elite_fractal_calendar') {
      setExclusiveSection('calendar');
      setExclusiveSectionNonce((n) => n + 1);
      setSearchParams({ tab: 'exclusive_signals', section: 'calendar' }, { replace: true });
    } else if (tab === 'elite_fractal_telemetry') {
      setExclusiveSection('telemetry');
      setExclusiveSectionNonce((n) => n + 1);
      setSearchParams({ tab: 'exclusive_signals', section: 'telemetry' }, { replace: true });
    } else if (tab === 'exclusive_signals' || tab === 'elite_fractal') {
      setExclusiveSection('live');
      setExclusiveSectionNonce((n) => n + 1);
      setSearchParams({ tab: 'exclusive_signals' }, { replace: true });
    } else {
      setSearchParams({ tab: normalized }, { replace: true });
    }
    if (normalized === 'notifications') {
      fetchLatestAuditReport();
    } else if (normalized === 'client_accuracy') {
      fetchClientAccuracy();
    }
  };

  const primaryTab = getPrimaryVaultTab(activeTab);

  const handleSelectPrimaryTab = (primaryId: string) => {
    const defaultLeafByPrimary: Record<string, VaultLeafTab> = {
      overview: 'overview',
      signals: 'notifications',
      strategies: 'strategies',
      analytics: 'strategy_comparison',
      roster: 'roster',
      growth: 'marketing',
      system: 'system',
    };
    handleSelectTab(defaultLeafByPrimary[primaryId] || primaryId);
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
      if (strategyId === 'sentinel_v2' || strategyId === 'manna_elite' || strategyId === 'manna_elite_v1_2') {
        setSentinelRollout(prev => ({
          ...prev,
          ...(target === 'admins' ? { visibleToAdmins: !currentVisible } : { visibleToTraders: !currentVisible }),
        }));
      }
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
    { id: 'overview', label: 'Overview', icon: 'overview' },
    { id: 'signals', label: 'Signals & Feed', icon: 'signals' },
    { id: 'strategies', label: 'Strategies', icon: 'strategies', count: strategiesList.length },
    { id: 'analytics', label: 'Analytics', icon: 'analytics' },
    { id: 'roster', label: 'Users', icon: 'users', count: roster.length },
    { id: 'growth', label: 'Growth', icon: 'growth' },
    { id: 'system', label: 'System & Audit', icon: 'system', count: adminLogs.length },
  ];

  return (
    <div className="console-unified-shell super-admin-panel">
      <AdminHeader
        currentConsole="super_admin"
        userName={user?.name || 'Super Admin'}
        userEmail={user?.email}
        isSuperAdminUser={true}
        tabs={superAdminTabsConfig}
        activeTab={primaryTab}
        onSelectTab={handleSelectPrimaryTab}
        onOpenCommandCenter={() => setIsCommandCenterOpen(true)}
        onLogout={() => { logout(); navigate('/login'); }}
        quickShortcuts={[
          {
            label: 'Elite Fractal Live',
            icon: 'intel',
            tone: 'vault',
            active: activeTab === 'exclusive_signals' && exclusiveSection !== 'calendar',
            title: 'Jump straight to Elite Fractal live signal cards, setup criteria & telemetry',
            onClick: () => handleSelectTab('exclusive_signals'),
          },
          {
            label: 'Elite Fractal Calendar',
            icon: 'calendar',
            tone: 'emerald',
            active: activeTab === 'exclusive_signals' && exclusiveSection === 'calendar',
            title: 'Jump straight to the Super Admin Elite Fractal Performance Calendar',
            onClick: () => handleSelectTab('elite_fractal_calendar'),
          },
        ]}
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

      <main className="console-main-content">
        {/* Compact Alert Strip: Shown when cTrader needs attention (Maintenance banner renders globally) */}
        {ctraderStatus && (!ctraderStatus.connected || ctraderStatus.expiringSoon) && (
          <div className={`console-alert-strip ${ctraderStatus.connected ? 'is-warning' : ''}`}>
            <div className="console-alert-strip-body">
              <ConsoleIcon name="activity" size={16} />
              <span>
                <strong>
                  {!ctraderStatus.connected
                    ? 'IC Markets cTrader Offline (Fallback: Twelve Data): '
                    : `cTrader Token Expires in ${ctraderStatus.daysRemaining} Days: `}
                </strong>
                {!ctraderStatus.connected
                  ? ctraderStatus.lastRefreshError || 'Forex charts fell back to Twelve Data. Refresh or paste a new cTrader token pair.'
                  : 'Auto-renewal runs every 6 hours, or you can refresh tokens now.'}
              </span>
            </div>
            <button
              type="button"
              className="console-btn console-btn-sm"
              onClick={() => { setCtraderFeedback(null); setIsCtraderModalOpen(true); }}
            >
              Manage Tokens
            </button>
          </div>
        )}

        {isCtraderModalOpen && (
          <div className="console-modal-overlay" onClick={() => setIsCtraderModalOpen(false)}>
            <div className="console-modal" onClick={(e) => e.stopPropagation()}>
              <div className="console-modal-header">
                <h3 className="console-modal-title">IC Markets cTrader OAuth &amp; Auto-Renewal</h3>
                <button
                  type="button"
                  className="console-btn console-btn-ghost console-btn-sm"
                  onClick={() => setIsCtraderModalOpen(false)}
                  aria-label="Close modal"
                >
                  <ConsoleIcon name="x" size={16} />
                </button>
              </div>

              <div className="console-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                {ctraderStatus && (
                  <div
                    className="console-surface-inset"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: '10px',
                      fontSize: '0.82rem',
                    }}
                  >
                    <div>
                      <span style={{ color: 'var(--console-text-muted)' }}>Status: </span>
                      <span className={`console-badge ${ctraderStatus.connected ? 'is-success' : 'is-danger'}`}>
                        <span className="console-badge-dot" aria-hidden="true" />
                        <span>{ctraderStatus.connected ? 'Connected' : 'Offline (Twelve Data)'}</span>
                      </span>
                    </div>
                    <div>
                      <span style={{ color: 'var(--console-text-muted)' }}>Days Left: </span>
                      <strong
                        className="console-tabular"
                        style={{ color: ctraderStatus.expiringSoon ? 'var(--op-amber-soft)' : 'var(--op-green-bright)' }}
                      >
                        {ctraderStatus.daysRemaining !== null ? `${ctraderStatus.daysRemaining}d` : 'Unknown'}
                      </strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--console-text-muted)' }}>Account: </span>
                      <span className="console-tabular" style={{ color: 'var(--console-text-primary)' }}>
                        {ctraderStatus.accountId} ({ctraderStatus.environment})
                      </span>
                    </div>
                    <div>
                      <span style={{ color: 'var(--console-text-muted)' }}>Storage: </span>
                      <span style={{ color: 'var(--console-text-secondary)' }}>{ctraderStatus.tokenSource}</span>
                    </div>
                    {ctraderStatus.expiresAt && (
                      <div style={{ gridColumn: '1 / -1', color: 'var(--console-text-muted)' }}>
                        Expires:{' '}
                        <span className="console-tabular" style={{ color: 'var(--console-text-secondary)' }}>
                          {new Date(ctraderStatus.expiresAt).toLocaleString()}
                        </span>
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
                    role="status"
                    style={{
                      padding: '10px 14px',
                      borderRadius: '8px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      background: ctraderFeedback.type === 'success' ? 'var(--op-green-bg)' : 'var(--op-red-bg)',
                      border: `1px solid ${ctraderFeedback.type === 'success' ? 'var(--op-green-border)' : 'var(--op-red-border)'}`,
                      color: ctraderFeedback.type === 'success' ? 'var(--op-green-bright)' : '#fca5a5',
                    }}
                  >
                    {ctraderFeedback.text}
                  </div>
                )}

                <div>
                  <button
                    type="button"
                    className="console-btn console-btn-success"
                    style={{ width: '100%' }}
                    disabled={ctraderBusy}
                    onClick={handleForceRefreshCtrader}
                  >
                    <ConsoleIcon name="refresh" size={14} />
                    <span>{ctraderBusy ? 'Refreshing...' : 'Auto-Refresh Token Now'}</span>
                  </button>
                </div>

                <form
                  onSubmit={handleSaveManualCtraderTokens}
                  style={{
                    borderTop: '1px solid var(--console-border)',
                    paddingTop: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '12px',
                  }}
                >
                  <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--console-text-muted)', lineHeight: 1.45 }}>
                    Zero-Deploy Override — Paste fresh tokens from the cTrader Open API Playground to save to the database and reconnect live.
                  </p>
                  <div className="console-field">
                    <label className="console-label" htmlFor="ctrader-access-token">Access Token</label>
                    <input
                      id="ctrader-access-token"
                      type="text"
                      className="console-input console-tabular"
                      value={manualAccessToken}
                      onChange={(e) => setManualAccessToken(e.target.value)}
                      placeholder="Paste new cTrader Access Token"
                    />
                  </div>
                  <div className="console-field">
                    <label className="console-label" htmlFor="ctrader-refresh-token">Refresh Token</label>
                    <input
                      id="ctrader-refresh-token"
                      type="text"
                      className="console-input console-tabular"
                      value={manualRefreshToken}
                      onChange={(e) => setManualRefreshToken(e.target.value)}
                      placeholder="Paste new cTrader Refresh Token"
                    />
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', paddingTop: '4px' }}>
                    <button
                      type="button"
                      className="console-btn console-btn-ghost"
                      onClick={() => setIsCtraderModalOpen(false)}
                    >
                      Close
                    </button>
                    <button
                      type="submit"
                      className="console-btn console-btn-vault"
                      disabled={ctraderBusy || !manualAccessToken.trim()}
                    >
                      {ctraderBusy ? 'Saving & Reconnecting...' : 'Save Tokens & Reconnect'}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        )}
        {/* CONTEXTUAL SUB-NAVIGATION FOR MULTI-MODULE WORKSPACES */}
        {primaryTab === 'signals' && (
          <ConsoleSubNav
            label="Signals and feed tools"
            variant="super_admin"
            activeId={activeTab}
            onSelect={handleSelectTab}
            items={[
              { id: 'notifications', label: 'Signal Center & Audit PDF', icon: 'signals' },
              { id: 'broker_feed', label: 'Broker Auto-Execution', icon: 'broker' },
              { id: 'assets', label: 'Asset Visibility', icon: 'assets' },
              { id: 'daily_ledger', label: 'Daily Ledger & Wall', icon: 'ledger' },
            ]}
          />
        )}

        {primaryTab === 'strategies' && (
          <ConsoleSubNav
            label="Strategy modules"
            variant="super_admin"
            activeId={activeTab}
            onSelect={handleSelectTab}
            items={[
              { id: 'strategies', label: 'Governance & SnD Rules', icon: 'strategies', badge: strategiesList.length },
              { id: 'sentinel', label: 'Manna Elite Tuning', icon: 'tuning', badge: sentinelSetups.length },
              { id: 'exclusive_signals', label: 'Elite Fractal (Classified)', icon: 'intel' },
            ]}
          />
        )}

        {primaryTab === 'analytics' && (
          <ConsoleSubNav
            label="Analytics modules"
            variant="super_admin"
            activeId={activeTab}
            onSelect={handleSelectTab}
            items={[
              { id: 'strategy_comparison', label: 'Strategy & Style Benchmarks', icon: 'analytics' },
              { id: 'confluence_tracker', label: 'Confluence Lab', icon: 'confluence' },
              { id: 'client_accuracy', label: 'Client Accuracy', icon: 'accuracy' },
            ]}
          />
        )}

        {primaryTab === 'system' && (
          <ConsoleSubNav
            label="System and audit modules"
            variant="super_admin"
            activeId={activeTab}
            onSelect={handleSelectTab}
            items={[
              { id: 'system', label: 'Maintenance & Live Feeds', icon: 'system' },
              { id: 'admin_audit', label: 'Admin Audit Trail', icon: 'audit', badge: adminLogs.length },
            ]}
          />
        )}

        {/* LANDING SECTION: OVERVIEW VITALS & WORKSPACE DIRECTORY */}
        {activeTab === 'overview' && (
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
            }}
          />
        )}

        {/* TAB: Asset & Signal Visibility Hub */}
        {activeTab === 'assets' && (
          <div style={{ marginBottom: '24px' }}>
            <AssetControlHub />
          </div>
        )}

        {/* TAB: Signal Center (Standalone Broadcast Control Room) */}
        {activeTab === 'notifications' && (
          <div id="notif-tab-section" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <SignalCenterPanel />

            {/* ── SECTION 4: SND SIGNAL-BY-SIGNAL AUDIT REPORT (PRE-SCAN PDF) ── */}
            <div className="console-surface" style={{ borderColor: 'var(--vault-purple-border)' }}>
              <div className="console-surface-header">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <h3 className="console-surface-title">SnD Signal-by-Signal Processing Audit</h3>
                    <span className="console-badge is-vault">Pre-Scan PDF</span>
                  </div>
                  <p className="console-surface-desc">
                    Audits every signal produced during the trading cycle (starting 8:00 PM EST Asia open). Automated updates run 30 minutes before every scan session (01:30 ET London, 07:30 ET NY AM, 13:30 ET NY PM, 19:30 ET Asia).
                  </p>
                </div>

                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="console-btn console-btn-vault console-btn-sm"
                    disabled={auditTriggering}
                    onClick={() => handleTriggerAuditReport(true)}
                  >
                    {auditTriggering ? 'Compiling Audit PDF...' : 'Generate & Send to Telegram'}
                  </button>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    disabled={auditTriggering}
                    onClick={() => handleTriggerAuditReport(false)}
                  >
                    Generate &amp; Download PDF
                  </button>

                  {(auditReport?.id || auditReport?.reportId) && (
                    <>
                      <button
                        type="button"
                        className="console-btn console-btn-success console-btn-sm"
                        onClick={() => downloadReportPdf(auditReport.id || auditReport.reportId, auditReport.report_number || auditReport.reportNumber)}
                      >
                        Download Latest (#{auditReport.report_number || auditReport.reportNumber})
                      </button>

                      <a
                        href={`${API_BASE}/api/super-admin/signal-audit/pdf/${auditReport.id || auditReport.reportId}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="console-btn console-btn-sm"
                      >
                        View PDF in Tab
                      </a>
                    </>
                  )}
                </div>
              </div>

              {auditMessage && (
                <div
                  className="console-surface-inset"
                  style={{
                    marginBottom: '14px',
                    borderColor: 'var(--vault-purple-border)',
                    fontSize: '0.82rem',
                  }}
                >
                  <div style={{ fontWeight: 600, color: 'var(--console-text-primary)' }}>{auditMessage}</div>
                  {(auditReport?.pdf_path || auditReport?.pdfPath) && (
                    <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', marginTop: '6px' }}>
                      Server archive path:{' '}
                      <span className="console-table-code">{auditReport.pdf_path || auditReport.pdfPath}</span>
                    </div>
                  )}
                </div>
              )}

              {auditReport ? (
                <div
                  className="console-surface-inset"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
                    gap: '12px',
                  }}
                >
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>Report Number</div>
                    <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--vault-purple)', marginTop: '2px' }}>
                      Report #{auditReport.report_number || auditReport.reportNumber}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>Trading Day (8 PM EST)</div>
                    <div className="console-tabular" style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--console-text-primary)', marginTop: '2px' }}>
                      {auditReport.period_start?.split('T')[0] || auditReport.tradingDate}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>Total Audited</div>
                    <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--console-text-primary)', marginTop: '2px' }}>
                      {auditReport.signals_count ?? auditReport.signalsCount ?? 0}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>Active / Pending</div>
                    <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--op-cyan)', marginTop: '2px' }}>
                      {auditReport.active_count ?? auditReport.activeCount ?? 0}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>Closed / Resolved</div>
                    <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--op-green-bright)', marginTop: '2px' }}>
                      {auditReport.closed_count ?? auditReport.closedCount ?? 0}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', fontWeight: 600 }}>Telegram Dispatch</div>
                    <div style={{ marginTop: '4px' }}>
                      <span className={`console-badge ${(auditReport.telegram_sent || auditReport.telegramSent) ? 'is-success' : 'is-warning'}`}>
                        <span className="console-badge-dot" aria-hidden="true" />
                        <span>{(auditReport.telegram_sent || auditReport.telegramSent) ? 'Dispatched' : 'Generated Only'}</span>
                      </span>
                    </div>
                  </div>
                </div>
              ) : (
                <div style={{ fontSize: '0.84rem', color: 'var(--console-text-muted)', padding: '8px 0' }}>
                  No signal audit report has been generated yet for today. Trigger a report above to compile the first PDF.
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB: Manna Elite v1.2 (Sentinel V2) Tuning & Live Cards */}
        {activeTab === 'sentinel' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Top Action & Visibility Status Bar */}
            <div className="console-surface">
              <div className="console-surface-header" style={{ marginBottom: '12px' }}>
                <div>
                  <h2 className="console-surface-title" style={{ color: 'var(--vault-purple)' }}>
                    Manna Elite v1.2 (Sentinel V2) Tuning &amp; Live Desk
                  </h2>
                  <p className="console-surface-desc">
                    Calibrate session signal limits and conviction cutoffs for Super Admin vs. Public profiles, trigger a Sentinel scan, or inspect active Elite setups.
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                  <span className={`console-status-chip ${sentinelRollout.visibleToAdmins ? 'is-ok' : ''}`}>
                    Admins: {sentinelRollout.visibleToAdmins ? 'Visible' : 'Hidden'}
                  </span>
                  <span className={`console-status-chip ${sentinelRollout.visibleToTraders ? 'is-ok' : ''}`}>
                    Clients: {sentinelRollout.visibleToTraders ? 'Live' : 'Hidden'}
                  </span>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    onClick={() => handleSelectTab('strategies')}
                  >
                    Manage Rollout in Governance
                  </button>
                  <button
                    type="button"
                    className="console-btn console-btn-vault console-btn-sm"
                    onClick={handleSentinelScan}
                    disabled={sentinelScanning}
                  >
                    {sentinelScanning ? 'Scanning...' : 'Trigger Sentinel Scan'}
                  </button>
                </div>
              </div>

              {/* Twin-Profile Engine Tuning Controls */}
              <form
                onSubmit={handleSaveTuning}
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: '14px',
                  paddingTop: '14px',
                  borderTop: '1px solid var(--console-border)',
                }}
              >
                <div className="console-surface-inset" style={{ borderColor: 'var(--vault-purple-border)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <h4 style={{ margin: 0, color: 'var(--vault-purple)', fontSize: '0.9rem', fontWeight: 700 }}>Super Admin Master Profile</h4>
                  <div className="console-field">
                    <label className="console-label" htmlFor="sa-max-signals">Max Signals Per Session (1–10)</label>
                    <input
                      id="sa-max-signals"
                      type="number"
                      className="console-input console-tabular"
                      min={1}
                      max={10}
                      value={superAdminMaxSignals}
                      onChange={(e) => setSuperAdminMaxSignals(Number(e.target.value))}
                    />
                  </div>
                  <div className="console-field">
                    <label className="console-label" htmlFor="sa-min-conviction">Min Conviction Cutoff (%)</label>
                    <input
                      id="sa-min-conviction"
                      type="number"
                      className="console-input console-tabular"
                      step={0.5}
                      min={70}
                      max={95}
                      value={superAdminMinConviction}
                      onChange={(e) => setSuperAdminMinConviction(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="console-surface-inset" style={{ borderColor: 'var(--op-cyan-border)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <h4 style={{ margin: 0, color: 'var(--op-cyan)', fontSize: '0.9rem', fontWeight: 700 }}>Client &amp; Admin Public Profile</h4>
                  <div className="console-field">
                    <label className="console-label" htmlFor="pub-max-signals">Max Signals Per Session (1–10)</label>
                    <input
                      id="pub-max-signals"
                      type="number"
                      className="console-input console-tabular"
                      min={1}
                      max={10}
                      value={publicMaxSignals}
                      onChange={(e) => setPublicMaxSignals(Number(e.target.value))}
                    />
                  </div>
                  <div className="console-field">
                    <label className="console-label" htmlFor="pub-min-conviction">Min Conviction Cutoff (%)</label>
                    <input
                      id="pub-min-conviction"
                      type="number"
                      className="console-input console-tabular"
                      step={0.5}
                      min={70}
                      max={95}
                      value={publicMinConviction}
                      onChange={(e) => setPublicMinConviction(Number(e.target.value))}
                    />
                  </div>
                </div>

                <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '12px' }}>
                  <div>
                    <h4 style={{ margin: '0 0 8px 0', color: 'var(--admin-gold)', fontSize: '0.9rem', fontWeight: 700 }}>Baseline Reference</h4>
                    <div style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)', marginBottom: '4px' }}>
                      Max Signals / Session: <strong className="console-tabular" style={{ color: 'var(--op-green-bright)' }}>6</strong> (3 Futures + 3 Forex)
                    </div>
                    <div style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)' }}>
                      Min Conviction Cutoff: <strong className="console-tabular" style={{ color: 'var(--op-green-bright)' }}>70.0%</strong>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="console-btn console-btn-sm"
                      onClick={() => {
                        setSuperAdminMaxSignals(6);
                        setSuperAdminMinConviction(70.0);
                        setPublicMaxSignals(6);
                        setPublicMinConviction(70.0);
                      }}
                    >
                      Reset Baseline
                    </button>
                    <button
                      type="submit"
                      disabled={savingTuning}
                      className="console-btn console-btn-vault console-btn-sm"
                    >
                      {savingTuning ? 'Saving...' : 'Save Tuning Profiles'}
                    </button>
                  </div>
                </div>
              </form>
            </div>

            {/* Sentinel Real-Time Performance Analytics */}
            {sentinelAnalytics && (
              <div className="console-vitals-strip">
                <div className="console-vital-card">
                  <div className="console-vital-header"><span>Total Signals</span></div>
                  <div className="console-vital-value" style={{ color: 'var(--vault-purple)' }}>{sentinelAnalytics.totalSignals}</div>
                </div>
                <div className="console-vital-card">
                  <div className="console-vital-header"><span>Win Rate</span></div>
                  <div className="console-vital-value" style={{ color: 'var(--op-green-bright)' }}>{sentinelAnalytics.winRate}%</div>
                </div>
                <div className="console-vital-card">
                  <div className="console-vital-header"><span>Realized R-Multiple</span></div>
                  <div className="console-vital-value" style={{ color: 'var(--op-cyan)' }}>+{sentinelAnalytics.totalRealizedR}R</div>
                </div>
                <div className="console-vital-card">
                  <div className="console-vital-header"><span>POI Distribution</span></div>
                  <div className="console-vital-value" style={{ fontSize: '1.1rem', color: 'var(--admin-gold)' }}>
                    FVG: {sentinelAnalytics.poiTypeDistribution?.FVG || 0} · OC: {sentinelAnalytics.poiTypeDistribution?.OC || 0}
                  </div>
                </div>
              </div>
            )}

            {/* Sentinel Signal Cards Grid */}
            <div className="console-surface">
              <div className="console-surface-header">
                <div>
                  <h2 className="console-surface-title">Manna Elite v1.2 Live Trade Cards ({sentinelSetups.length})</h2>
                  <p className="console-surface-desc">Currently active Sentinel V2 setups and execution levels.</p>
                </div>
              </div>
              {sentinelSetups.length === 0 ? (
                <div style={{ padding: '24px', textAlign: 'center', color: 'var(--console-text-muted)', fontSize: '0.85rem' }}>
                  No active Manna Elite v1.2 setups at this moment. Trigger a manual scan or wait for the automatic killzone scanner.
                </div>
              ) : (
                <div className="powerhouse-grid" style={{ marginBottom: 0 }}>
                  {sentinelSetups.map((s: any) => {
                    const isLong = (s.bias || 'long').toLowerCase() === 'long';
                    let meta: any = {};
                    try { meta = JSON.parse(s.metadata || '{}'); } catch {}

                    return (
                      <div key={s.id} className="console-surface-inset" style={{ borderColor: 'var(--vault-purple-border)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--console-text-primary)' }}>{s.instrument}</span>
                          <span className={`console-badge ${isLong ? 'is-success' : 'is-danger'}`}>
                            {isLong ? 'Long' : 'Short'}
                          </span>
                        </div>

                        <div style={{ fontSize: '0.78rem', color: 'var(--vault-purple)', fontWeight: 600 }}>
                          POI: {meta.poi_type || 'FVG'} · Conviction: <span className="console-tabular">{s.conviction_score}%</span> · Phase: {meta.sentinel_phase || 'ENTRY_ACTIVE'}
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', fontSize: '0.82rem' }}>
                          <div>
                            <span style={{ color: 'var(--console-text-muted)' }}>Entry: </span>
                            <strong className="console-tabular" style={{ color: 'var(--console-text-primary)' }}>{s.entry_zone_mid}</strong>
                          </div>
                          <div>
                            <span style={{ color: 'var(--console-text-muted)' }}>Stop: </span>
                            <strong className="console-tabular" style={{ color: 'var(--op-red-soft)' }}>{s.stop}</strong>
                          </div>
                          <div>
                            <span style={{ color: 'var(--console-text-muted)' }}>Target 1: </span>
                            <strong className="console-tabular" style={{ color: 'var(--op-cyan)' }}>{s.tp1} ({s.r_multiple_1}R)</strong>
                          </div>
                          <div>
                            <span style={{ color: 'var(--console-text-muted)' }}>Target 2: </span>
                            <strong className="console-tabular" style={{ color: 'var(--admin-gold)' }}>{s.tp2 || 'N/A'} (3R)</strong>
                          </div>
                        </div>

                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: '1fr 1fr',
                            gap: '8px',
                            padding: '8px 10px',
                            borderRadius: '6px',
                            background: 'var(--console-surface-1)',
                            border: '1px solid var(--console-border)',
                            fontSize: '0.75rem',
                          }}
                        >
                          <div>
                            <span style={{ color: 'var(--console-text-muted)', fontWeight: 600 }}>Sent: </span>
                            <span className="console-tabular" style={{ color: 'var(--console-text-primary)' }}>
                              {s.created_at ? `${formatETDate(s.created_at)} · ${formatETTime(s.created_at)}` : '--'}
                            </span>
                          </div>
                          <div>
                            <span style={{ color: 'var(--console-text-muted)', fontWeight: 600 }}>Entered: </span>
                            <span className="console-tabular" style={{ color: s.entry_triggered_at ? 'var(--op-green-bright)' : 'var(--admin-gold)' }}>
                              {s.entry_triggered_at ? `${formatETDate(s.entry_triggered_at)} · ${formatETTime(s.entry_triggered_at)}` : 'Awaiting Entry'}
                            </span>
                          </div>
                        </div>

                        <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', fontStyle: 'italic', borderTop: '1px solid var(--console-border)', paddingTop: '8px' }}>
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

        {/* TAB: Growth, Conversion Funnel & Platform Usage Heatmap (Consolidated) */}
        {activeTab === 'marketing' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div className="powerhouse-grid" style={{ marginBottom: 0 }}>
              <div className="powerhouse-card">
                <div className="powerhouse-card-title">Conversion Funnel Stage Analysis</div>
                <div className="funnel-stage">
                  <span className="funnel-label">Total Registered Traders</span>
                  <span className="funnel-val">{marketing.totalTraders || 0}</span>
                </div>
                <div className="funnel-stage">
                  <span className="funnel-label">Free Tier Users</span>
                  <span className="funnel-val" style={{ color: 'var(--console-text-secondary)' }}>{marketing.freeTierCount || 0}</span>
                </div>
                <div className="funnel-stage">
                  <span className="funnel-label">Forex Only Paid Tier ($79/mo)</span>
                  <span className="funnel-val" style={{ color: 'var(--op-cyan)' }}>{marketing.forexTierCount || 0}</span>
                </div>
                <div className="funnel-stage">
                  <span className="funnel-label">Futures + Forex VIP Tier ($149/mo)</span>
                  <span className="funnel-val" style={{ color: 'var(--op-green-bright)' }}>{marketing.futuresForexTierCount || 0}</span>
                </div>
              </div>

              <div className="powerhouse-card">
                <div className="powerhouse-card-title">Revenue &amp; ARPU Intelligence</div>
                <div className="console-surface-inset" style={{ borderColor: 'var(--op-green-border)', marginBottom: '12px' }}>
                  <div style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Estimated Monthly Revenue (MRR)</div>
                  <div className="console-tabular" style={{ fontSize: '1.75rem', fontWeight: 800, color: 'var(--op-green-bright)', marginTop: '4px' }}>
                    ${marketing.estimatedMRR || 0} USD
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div className="console-surface-inset">
                    <div style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>ARPU</div>
                    <div className="console-tabular" style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--admin-gold)', marginTop: '2px' }}>
                      ${marketing.arpu || 0}
                    </div>
                  </div>
                  <div className="console-surface-inset">
                    <div style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)', textTransform: 'uppercase', fontWeight: 600 }}>Conversion</div>
                    <div className="console-tabular" style={{ fontSize: '1.2rem', fontWeight: 800, color: 'var(--op-cyan)', marginTop: '2px' }}>
                      {marketing.conversionRate || 0}%
                    </div>
                  </div>
                </div>
              </div>

              <div className="powerhouse-card">
                <div className="powerhouse-card-title">At-Risk &amp; Inactive User Alerts</div>
                <p style={{ fontSize: '0.8rem', color: 'var(--console-text-muted)', marginTop: 0, marginBottom: '12px', lineHeight: 1.45 }}>
                  Traders registered over 7 days ago with low recent logins. Ideal for re-engagement campaigns.
                </p>
                {marketing.atRiskUsers && marketing.atRiskUsers.length > 0 ? (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {marketing.atRiskUsers.map((u: any) => (
                      <div
                        key={u.email}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '8px 10px',
                          background: 'var(--op-red-bg)',
                          border: '1px solid var(--op-red-border)',
                          borderRadius: '8px',
                          fontSize: '0.8rem',
                        }}
                      >
                        <span style={{ color: 'var(--console-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.email}</span>
                        <span className="console-tabular" style={{ color: '#fca5a5', flexShrink: 0 }}>Inactive {u.lastActiveAgo}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="console-badge is-success">All active traders are engaged. No churn risks detected.</div>
                )}
              </div>
            </div>

            <div className="powerhouse-grid" style={{ marginBottom: 0 }}>
              <div className="powerhouse-card">
                <div className="powerhouse-card-title">Top Visited Routes &amp; Pages</div>
                {Object.entries(heatmap.pageViewCounts || {}).length > 0 ? (
                  Object.entries(heatmap.pageViewCounts || {}).map(([path, count]: any) => (
                    <div key={path} className="heatmap-item">
                      <span className="heatmap-label">{path}</span>
                      <span className="heatmap-count">{count} views</span>
                    </div>
                  ))
                ) : (
                  <div style={{ color: 'var(--console-text-muted)', fontSize: '0.84rem' }}>No page views recorded yet.</div>
                )}
              </div>

              <div className="powerhouse-card">
                <div className="powerhouse-card-title">Feature Click Adoption Heatmap</div>
                {Object.entries(heatmap.featureClickCounts || {}).length > 0 ? (
                  Object.entries(heatmap.featureClickCounts || {}).map(([feat, count]: any) => (
                    <div key={feat} className="heatmap-item">
                      <span className="heatmap-label" style={{ color: 'var(--admin-gold)' }}>{feat.toUpperCase()}</span>
                      <span className="heatmap-count" style={{ color: 'var(--op-cyan)' }}>{count} clicks</span>
                    </div>
                  ))
                ) : (
                  <div style={{ color: 'var(--console-text-muted)', fontSize: '0.84rem' }}>No feature clicks recorded yet. Logging live in background.</div>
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <EdgeFinderRolloutCard />
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Strategy Governance &amp; Access Control</h2>
                <p className="console-surface-desc">
                  Control engine execution, admin access, and client rollout per strategy.
                </p>
              </div>
              <button
                type="button"
                className="console-btn console-btn-sm"
                onClick={() => handleSelectTab('strategy_comparison')}
              >
                View Strategy Benchmarks →
              </button>
            </div>
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Strategy</th>
                    <th>Engine</th>
                    <th>Admins</th>
                    <th>Clients</th>
                    <th style={{ textAlign: 'end' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {strategiesList.map((s: any) => {
                    const stratId = s.id || s.strategyId;
                    const stratName = (stratId === 'sentinel_v2' || stratId === 'manna_elite' || stratId === 'manna_elite_v1_2') ? 'Manna Elite v1.2' : (stratId === 'manna_basic' ? 'Manna Basic' : s.name);
                    const isEnabled = s.enabled !== undefined ? Boolean(s.enabled) : true;
                    const visibleAdmins = Boolean(s.visibleToAdmins);
                    const visibleClients = Boolean(s.visibleToTraders);
                    return (
                      <tr key={stratId}>
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <strong style={{ color: 'var(--console-text-primary)' }}>{stratName}</strong>
                            <span className="console-table-code">{stratId}</span>
                          </div>
                          {stratId === 'manna_snd' && (
                            <div style={{ marginTop: '6px' }}>
                              <span className={`console-badge ${s.halvedFloorTp1Be ? 'is-success' : 'is-warning'}`}>
                                {s.halvedFloorTp1Be ? 'Optimized: 50% Floor + TP1 BE' : 'Standard: 100% Floor + 1.0R BE'}
                              </span>
                            </div>
                          )}
                        </td>
                        <td>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isEnabled}
                              aria-label={`Toggle ${stratName} engine`}
                              className="console-switch"
                              onClick={() => handleToggleStrategyEngine(stratId, isEnabled)}
                            />
                            <span style={{ fontSize: '0.78rem', fontWeight: 600, color: isEnabled ? 'var(--op-green-bright)' : 'var(--console-text-muted)' }}>
                              {isEnabled ? 'On' : 'Off'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={visibleAdmins}
                              aria-label={`Toggle ${stratName} visibility for admins`}
                              className="console-switch is-vault"
                              onClick={() => handleToggleStrategyVisibility(stratId, 'admins', s.visibleToAdmins)}
                            />
                            <span style={{ fontSize: '0.78rem', fontWeight: 600, color: visibleAdmins ? 'var(--vault-purple)' : 'var(--console-text-muted)' }}>
                              {visibleAdmins ? 'Visible' : 'Hidden'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={visibleClients}
                              aria-label={`Toggle ${stratName} visibility for clients`}
                              className="console-switch is-gold"
                              onClick={() => handleToggleStrategyVisibility(stratId, 'traders', s.visibleToTraders)}
                            />
                            <span style={{ fontSize: '0.78rem', fontWeight: 600, color: visibleClients ? 'var(--admin-gold)' : 'var(--console-text-muted)' }}>
                              {visibleClients ? 'Live' : 'Hidden'}
                            </span>
                          </div>
                        </td>
                        <td style={{ textAlign: 'end' }}>
                          <button
                            type="button"
                            className="console-btn console-btn-ghost console-btn-sm"
                            style={{ color: 'var(--op-red-soft)' }}
                            onClick={() => handleDeleteStrategy(stratId, stratName)}
                          >
                            Delete
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Manna SnD Execution Rules & Floor Optimization (+69R Verified) */}
            <div style={{ marginTop: '24px', paddingTop: '20px', borderTop: '1px solid var(--console-border)' }}>
              <div className="console-surface-header">
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <h3 className="console-surface-title">Manna SnD Execution &amp; Risk Engine</h3>
                    <span className="console-badge is-success console-tabular">+69R Verified</span>
                  </div>
                  <p className="console-surface-desc">
                    Audited execution controls derived from bar-by-bar 1-minute candle replays across 294 September trades. Integrates cTrader ECN spread protection on Forex with institutional CME Futures buffers.
                  </p>
                </div>
              </div>

              {(() => {
                const mannaStrat = strategiesList.find((s: any) => (s.id || s.strategyId) === 'manna_snd');
                const isHalvedActive = mannaStrat?.halvedFloorTp1Be !== undefined ? Boolean(mannaStrat.halvedFloorTp1Be) : true;
                const isPreLondonActive = mannaStrat?.preLondonFilterEnabled !== undefined ? Boolean(mannaStrat.preLondonFilterEnabled) : true;
                const isLossHaltActive = mannaStrat?.consecutiveLossHaltEnabled !== undefined ? Boolean(mannaStrat.consecutiveLossHaltEnabled) : true;
                const isCapActive = mannaStrat?.dailySignalCapEnabled !== undefined ? Boolean(mannaStrat.dailySignalCapEnabled) : false;
                const currentCapScope: 'forex_only' | 'all' | 'futures_only' = (mannaStrat?.signalCapMarketScope as any) || 'forex_only';

                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                    {/* Part 1: Calm Quick Scan Group */}
                    <div
                      className="console-surface-inset"
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: '12px',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
                          Manual SnD Discovery Scans
                        </div>
                        <div style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)', marginTop: '2px' }}>
                          Trigger an immediate scan across all markets or isolate Forex / CME Futures.
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="console-btn console-btn-vault"
                          onClick={() => handleMannaSndScan('both', false)}
                          disabled={mannaSndScanning}
                          title="Trigger manual Manna SnD scan across all Forex and Futures assets"
                        >
                          {mannaSndScanning ? 'Scanning All...' : 'Scan All Assets (Manna SnD)'}
                        </button>
                        <button
                          type="button"
                          className="console-btn"
                          onClick={() => handleMannaSndScan('forex', false)}
                          disabled={mannaSndScanning}
                          title="Trigger manual Manna SnD scan for Forex pairs only"
                        >
                          {mannaSndScanning ? 'Scanning...' : 'Forex Only'}
                        </button>
                        <button
                          type="button"
                          className="console-btn"
                          onClick={() => handleMannaSndScan('futures', false)}
                          disabled={mannaSndScanning}
                          title="Trigger manual Manna SnD scan for CME Futures only"
                        >
                          {mannaSndScanning ? 'Scanning...' : 'Futures Only'}
                        </button>
                      </div>
                    </div>

                    {/* Part 2: Execution Rules Switch & Segmented Control Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                        gap: '12px',
                      }}
                    >
                      <div className="console-surface-inset" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                        <div>
                          <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
                            Tailored Stop Floors + TP1 BE
                          </div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
                            {isHalvedActive ? '6p EUR · 12p Cable · 8p EG · BE at TP1' : 'Standard 100% Floors · 1.0R BE'}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isHalvedActive}
                          aria-label="Toggle Tailored Floors and TP1 Break-Even"
                          className="console-switch is-vault"
                          onClick={() => handleToggleHalvedFloor('manna_snd', isHalvedActive)}
                        />
                      </div>

                      <div className="console-surface-inset" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                        <div>
                          <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
                            Pre-London Filter (05–07 UTC)
                          </div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
                            {isPreLondonActive ? 'Blocks 05:00–07:00 UTC Forex (+7R Saved)' : 'All rollover hours currently allowed'}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isPreLondonActive}
                          aria-label="Toggle Pre-London Filter"
                          className="console-switch is-vault"
                          onClick={() => handleTogglePreLondonFilter('manna_snd', isPreLondonActive)}
                        />
                      </div>

                      <div className="console-surface-inset" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
                        <div>
                          <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
                            Smart 2-Loss Halt (Forex)
                          </div>
                          <div style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)', marginTop: '4px', lineHeight: 1.4 }}>
                            {isLossHaltActive ? 'Pauses FX pair on 2 consecutive SL hits' : 'Unrestricted continuation signals'}
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={isLossHaltActive}
                          aria-label="Toggle Smart 2-Loss Halt"
                          className="console-switch is-vault"
                          onClick={() => handleToggleLossHalt('manna_snd', isLossHaltActive)}
                        />
                      </div>

                      <div className="console-surface-inset" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                          <span style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--console-text-primary)' }}>
                            Signal Cap Market Scope
                          </span>
                          <span style={{ fontSize: '0.72rem', color: 'var(--console-text-muted)' }}>
                            {currentCapScope === 'forex_only' ? 'Futures Uncapped' : currentCapScope === 'all' ? 'All Markets' : 'Futures Only'}
                          </span>
                        </div>
                        <div className="console-segmented" role="group" aria-label="Signal cap market scope">
                          {(
                            [
                              { id: 'forex_only', label: 'Forex Only' },
                              { id: 'all', label: 'All' },
                              { id: 'futures_only', label: 'Futures' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              className={`console-segmented-btn ${currentCapScope === opt.id ? 'is-active is-vault' : ''}`}
                              onClick={() => handleSetCapScope('manna_snd', opt.id)}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Collapsible Audited Execution Rules & Benchmark Reference */}
                    <div className="console-disclosure">
                      <button
                        type="button"
                        className="console-disclosure-trigger"
                        aria-expanded={showSndRulesRef}
                        onClick={() => setShowSndRulesRef(prev => !prev)}
                      >
                        <span>Audited Rule Matrix &amp; September Benchmark Reference (+69.00R · 1.37 PF)</span>
                        <ConsoleIcon name="chevron-down" size={15} className="console-disclosure-chevron" />
                      </button>
                      {showSndRulesRef && (
                        <div className="console-disclosure-body">
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px' }}>
                            {/* Rule 1: Tailored Stop Loss Floor */}
                            <div className="console-surface-inset">
                              <strong style={{ color: 'var(--op-cyan)', fontSize: '0.84rem', display: 'block', marginBottom: '8px' }}>
                                1. Tailored Floor Matrix
                              </strong>
                              <div style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)', lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-green-bg)', border: '1px solid var(--op-green-border)' }}>
                                  <strong style={{ color: 'var(--op-green-bright)' }}>Audited Forex Matrix</strong>
                                  <div className="console-tabular" style={{ color: 'var(--console-text-primary)', marginTop: '4px', fontSize: '0.75rem' }}>
                                    • EUR/USD: 6.0 pips (0.6x)<br />
                                    • GBP/USD: 12.0 pips (1.0x preserved)<br />
                                    • EUR/GBP: 8.0 pips (1.0x preserved)<br />
                                    • USD/JPY: 9.0 pips (0.5x) | AUD/USD: 5.0 pips<br />
                                    • EUR/JPY: 11.0 pips | GBP/JPY: 12.5 pips
                                  </div>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-cyan-bg)', border: '1px solid var(--op-cyan-border)' }}>
                                  <strong style={{ color: 'var(--op-cyan)' }}>CME Futures Institutional Lock</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    CME Futures floors are strictly locked to <strong>100% full institutional levels</strong> (ES 10.0, NQ 35.0, YM 65.0, GC 7.5, CL 0.65). Never halved.
                                  </p>
                                </div>
                              </div>
                            </div>

                            {/* Rule 2: Move to Break-Even */}
                            <div className="console-surface-inset">
                              <strong style={{ color: 'var(--vault-purple)', fontSize: '0.84rem', display: 'block', marginBottom: '8px' }}>
                                2. Break-Even (BE) at TP1 (+2R)
                              </strong>
                              <div style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)', lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-green-bg)', border: '1px solid var(--op-green-border)' }}>
                                  <strong style={{ color: 'var(--op-green-bright)' }}>TP1 Transition Only</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    Stop Loss moves to Break-Even <strong>only after TP1 (+2R) is locked</strong>. Bypassing early +1.0R BE saved <strong>+23.0R on Forex</strong>.
                                  </p>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-red-bg)', border: '1px solid var(--op-red-border)' }}>
                                  <strong style={{ color: '#fca5a5' }}>Eliminated +1.0R BE Trap</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    Moving to BE at +1.0R turned Forex into a <strong>-20.0R loser</strong>. Holding through noise to TP1 was mathematically proven essential.
                                  </p>
                                </div>
                              </div>
                            </div>

                            {/* Rule 3: Pre-London Filter */}
                            <div className="console-surface-inset">
                              <strong style={{ color: 'var(--op-cyan)', fontSize: '0.84rem', display: 'block', marginBottom: '8px' }}>
                                3. Pre-London Filter (05–07 UTC)
                              </strong>
                              <div style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)', lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-green-bg)', border: '1px solid var(--op-green-border)' }}>
                                  <strong style={{ color: 'var(--op-green-bright)' }}>Forex Purge (05:00–07:00 UTC)</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    Suppresses Forex signals during Asian rollover spread spikes. In September, this window suffered <strong>15 losses vs 3 wins (-7.0R drag)</strong>.
                                  </p>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-cyan-bg)', border: '1px solid var(--op-cyan-border)' }}>
                                  <strong style={{ color: 'var(--op-cyan)' }}>Futures Untouched</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    London CME Commodities and Indices remain 100% active (e.g. Crude Oil +3.0R on Sep 16 at 06:58 UTC).
                                  </p>
                                </div>
                              </div>
                            </div>

                            {/* Rule 4: Smart 2-Loss Halt */}
                            <div className="console-surface-inset">
                              <strong style={{ color: 'var(--op-amber-soft)', fontSize: '0.84rem', display: 'block', marginBottom: '8px' }}>
                                4. Smart 2-Loss Halt (Forex)
                              </strong>
                              <div style={{ fontSize: '0.78rem', color: 'var(--console-text-secondary)', lineHeight: 1.5, display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-green-bg)', border: '1px solid var(--op-green-border)' }}>
                                  <strong style={{ color: 'var(--op-green-bright)' }}>Asymmetric Halt Logic</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    If a currency pair suffers <strong>2 consecutive stop-outs</strong> today, it halts for the day. If it wins or breaks even, continuation trades are allowed.
                                  </p>
                                </div>
                                <div style={{ padding: '8px 10px', borderRadius: '6px', background: 'var(--op-amber-bg)', border: '1px solid var(--op-amber-border)' }}>
                                  <strong style={{ color: 'var(--op-amber-soft)' }}>Futures Uncapped</strong>
                                  <p style={{ margin: '3px 0 0 0', color: 'var(--console-text-primary)' }}>
                                    Futures remains completely uncapped. Capping Futures at 2 signals destroyed <strong>+19.0R of runner profits</strong> in September.
                                  </p>
                                </div>
                              </div>
                            </div>
                          </div>

                          {/* Verified September Performance Scorecard */}
                          <div className="console-surface-inset" style={{ marginTop: '14px', borderColor: 'var(--op-green-border)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                              <div>
                                <h4 style={{ margin: '0 0 3px 0', color: 'var(--op-green-bright)', fontSize: '0.9rem', fontWeight: 700 }}>
                                  Audited September 1–16, 2026 Benchmark Scorecard
                                </h4>
                                <span style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)' }}>
                                  Replayed bar-by-bar across 240,000+ 1-minute historical candles with cTrader broker spread friction and CME central order books.
                                </span>
                              </div>
                              <div style={{ display: 'flex', gap: '18px', flexWrap: 'wrap' }}>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontSize: '0.68rem', color: 'var(--console-text-muted)', textTransform: 'uppercase' }}>Total Net R</div>
                                  <div className="console-tabular" style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--op-green-bright)' }}>+69.00 R</div>
                                </div>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontSize: '0.68rem', color: 'var(--console-text-muted)', textTransform: 'uppercase' }}>Profit Factor</div>
                                  <div className="console-tabular" style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--op-cyan)' }}>1.37 PF</div>
                                </div>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontSize: '0.68rem', color: 'var(--console-text-muted)', textTransform: 'uppercase' }}>Forex Net</div>
                                  <div className="console-tabular" style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--op-amber-soft)' }}>+18.00 R</div>
                                </div>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontSize: '0.68rem', color: 'var(--console-text-muted)', textTransform: 'uppercase' }}>Futures Net</div>
                                  <div className="console-tabular" style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--vault-purple)' }}>+51.00 R</div>
                                </div>
                                <div style={{ textAlign: 'center' }}>
                                  <div style={{ fontSize: '0.68rem', color: 'var(--console-text-muted)', textTransform: 'uppercase' }}>Pre-London Saved</div>
                                  <div className="console-tabular" style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--op-green-bright)' }}>+7.00 R</div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Manna SnD Daily Signal Cap Controls & Capped Asset Reporting */}
                    <div style={{ marginTop: '8px', paddingTop: '20px', borderTop: '1px solid var(--console-border)' }}>
                      <div className="console-surface-header">
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                            <h3 className="console-surface-title">Daily Signal Cap per Asset (Max 2 Signals / Day)</h3>
                            <span className={`console-badge ${isCapActive ? 'is-success' : ''}`}>
                              <span className="console-badge-dot" aria-hidden="true" />
                              <span>{isCapActive ? 'Enforced' : 'Uncapped'}</span>
                            </span>
                          </div>
                          <p className="console-surface-desc">
                            Protective intraday burnout gate restricting each currency pair to a <strong style={{ color: 'var(--console-text-primary)' }}>maximum of 2 signals per New York trading day (00:00–23:59 ET)</strong>.
                          </p>
                        </div>

                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '10px' }}>
                          <span style={{ fontSize: '0.8rem', fontWeight: 600, color: isCapActive ? 'var(--op-green-bright)' : 'var(--console-text-secondary)' }}>
                            {isCapActive ? '2-Signal Cap On' : '2-Signal Cap Off'}
                          </span>
                          <button
                            type="button"
                            role="switch"
                            aria-checked={isCapActive}
                            aria-label="Toggle Daily 2-Signal Cap"
                            className="console-switch"
                            onClick={() => handleToggleDailyCap('manna_snd', isCapActive)}
                          />
                        </div>
                      </div>

                      {/* Collapsible Historical Cap Impact Reference */}
                      <div className="console-disclosure">
                        <button
                          type="button"
                          className="console-disclosure-trigger"
                          aria-expanded={showCapHistoryRef}
                          onClick={() => setShowCapHistoryRef(prev => !prev)}
                        >
                          <span>Historical Cap Impact &amp; Session Distribution Reference</span>
                          <ConsoleIcon name="chevron-down" size={15} className="console-disclosure-chevron" />
                        </button>
                        {showCapHistoryRef && (
                          <div className="console-disclosure-body">
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '14px' }}>
                              {/* Impact under New Floor */}
                              <div className="console-surface-inset" style={{ borderColor: 'var(--op-green-border)' }}>
                                <strong style={{ color: 'var(--op-green-bright)', fontSize: '0.86rem', display: 'block', marginBottom: '10px' }}>
                                  Effect with New Floor (50% Floor + TP1 BE)
                                </strong>
                                <div style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)', lineHeight: 1.5 }}>
                                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
                                    <div style={{ background: 'var(--console-surface-1)', border: '1px solid var(--console-border)', padding: '8px 10px', borderRadius: '6px' }}>
                                      <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)' }}>Uncapped (185 Trades)</div>
                                      <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--op-cyan)' }}>+80.0R</div>
                                      <div className="console-tabular" style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)' }}>37.3% WR · 1.72 PF</div>
                                    </div>
                                    <div style={{ background: 'var(--op-green-bg)', border: '1px solid var(--op-green-border)', padding: '8px 10px', borderRadius: '6px' }}>
                                      <div style={{ fontSize: '0.7rem', color: 'var(--op-green-bright)', fontWeight: 600 }}>Capped at 2 (170 Trades)</div>
                                      <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--op-green-bright)' }}>+83.0R (+3.0R)</div>
                                      <div className="console-tabular" style={{ fontSize: '0.74rem', color: 'var(--console-text-secondary)' }}>38.8% WR · 1.84 PF</div>
                                    </div>
                                  </div>
                                  <p style={{ margin: '0 0 6px 0', color: 'var(--console-text-primary)' }}>
                                    Under the new rules, Signal #1 (<strong>+60.0R</strong>, 1.83 PF) and Signal #2 (<strong>+23.0R</strong>, 1.85 PF) are high-probability compounders.
                                  </p>
                                  <p style={{ margin: 0, color: 'var(--console-text-muted)' }}>
                                    3rd+ signals on the same asset dropped to <strong>-3.0R</strong> (0.75 PF), with <strong>100% of losses during rollover hours (17:00–20:00 ET)</strong>.
                                  </p>
                                </div>
                              </div>

                              {/* Impact under Old Floor */}
                              <div className="console-surface-inset" style={{ borderColor: 'var(--op-amber-border)' }}>
                                <strong style={{ color: 'var(--op-amber-soft)', fontSize: '0.86rem', display: 'block', marginBottom: '10px' }}>
                                  Effect with Old Floor (100% Floor + 1.0R BE)
                                </strong>
                                <div style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)', lineHeight: 1.5 }}>
                                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '10px' }}>
                                    <div style={{ background: 'var(--console-surface-1)', border: '1px solid var(--console-border)', padding: '8px 10px', borderRadius: '6px' }}>
                                      <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)' }}>Uncapped (185 Trades)</div>
                                      <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--op-red-soft)' }}>-14.0R</div>
                                      <div className="console-tabular" style={{ fontSize: '0.74rem', color: 'var(--console-text-muted)' }}>16.8% WR · 0.83 PF</div>
                                    </div>
                                    <div style={{ background: 'var(--op-amber-bg)', border: '1px solid var(--op-amber-border)', padding: '8px 10px', borderRadius: '6px' }}>
                                      <div style={{ fontSize: '0.7rem', color: 'var(--op-amber-soft)', fontWeight: 600 }}>Capped at 2 (170 Trades)</div>
                                      <div className="console-tabular" style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--op-amber-soft)' }}>-8.0R (+6.0R)</div>
                                      <div className="console-tabular" style={{ fontSize: '0.74rem', color: 'var(--console-text-secondary)' }}>17.1% WR · 0.89 PF</div>
                                    </div>
                                  </div>
                                  <p style={{ margin: '0 0 6px 0', color: 'var(--console-text-primary)' }}>
                                    Under the old 100% stop floors and early +1.0R BE, 3rd+ continuation signals lost <strong>-6.0R (0.45 PF)</strong> with a 13.3% win rate.
                                  </p>
                                  <p style={{ margin: 0, color: 'var(--console-text-muted)' }}>
                                    Capping at 2 signals saved <strong>+6.0R</strong> from bleeding into whipsaws.
                                  </p>
                                </div>
                              </div>

                              {/* Day Definition & Session Protection */}
                              <div className="console-surface-inset" style={{ borderColor: 'var(--vault-purple-border)' }}>
                                <strong style={{ color: 'var(--vault-purple)', fontSize: '0.86rem', display: 'block', marginBottom: '10px' }}>
                                  Day Definition &amp; Session Distribution
                                </strong>
                                <div style={{ fontSize: '0.8rem', color: 'var(--console-text-secondary)', lineHeight: 1.5 }}>
                                  <p style={{ margin: '0 0 8px 0', color: 'var(--console-text-primary)' }}>
                                    <strong>Trading Day Boundary:</strong> New York Calendar Day (00:00–23:59 ET). Counter resets automatically at midnight ET.
                                  </p>
                                  <div style={{ background: 'var(--console-surface-1)', padding: '10px', borderRadius: '6px', border: '1px solid var(--console-border)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                      <span>London (02:00–07:00 ET)</span>
                                      <strong className="console-tabular" style={{ color: 'var(--op-green-bright)' }}>0.0% Reduction</strong>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                      <span>NY AM (07:00–12:00 ET)</span>
                                      <strong className="console-tabular" style={{ color: 'var(--console-text-secondary)' }}>6.6% (4 filtered)</strong>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                      <span>NY PM (12:00–17:00 ET)</span>
                                      <strong className="console-tabular" style={{ color: 'var(--op-amber-soft)' }}>23.5% (4 filtered)</strong>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                      <span>Rollover (17:00–20:00 ET)</span>
                                      <strong className="console-tabular" style={{ color: 'var(--op-red-soft)' }}>100% Filtered (-3.0R)</strong>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Live Panel: Assets Meeting 2-Signal Max in Last Day & Today */}
                      <div className="console-surface-inset" style={{ marginTop: '14px', background: 'var(--console-surface-1)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '14px' }}>
                          <div>
                            <h4 style={{ margin: '0 0 4px 0', color: 'var(--console-text-primary)', fontSize: '0.96rem', fontWeight: 700 }}>
                              Assets Meeting the 2-Signal Max
                            </h4>
                            <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--console-text-muted)' }}>
                              Real-time register of all instruments that reached the 2-signal limit for the selected trading day.
                            </p>
                          </div>

                          {/* Day Selector Pills */}
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)' }}>Day (ET):</span>
                            {dailyCapData?.availableDays && dailyCapData.availableDays.length > 0 ? (
                              <div className="console-segmented">
                                {dailyCapData.availableDays.slice(0, 5).map((d: string) => {
                                  const isSelected = (selectedCapDay || dailyCapData.selectedDayET) === d;
                                  const isToday = d === dailyCapData.currentDayET;
                                  const isLastDay = d === dailyCapData.previousDayET;
                                  return (
                                    <button
                                      key={d}
                                      type="button"
                                      className={`console-segmented-btn console-tabular ${isSelected ? 'is-active is-vault' : ''}`}
                                      onClick={() => {
                                        setSelectedCapDay(d);
                                        fetchDailyCapStatus(d);
                                      }}
                                    >
                                      {d} {isToday ? '(Today)' : isLastDay ? '(Prev)' : ''}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <span style={{ fontSize: '0.76rem', color: 'var(--console-text-muted)' }}>Loading dates...</span>
                            )}
                          </div>
                        </div>

                        {loadingDailyCap ? (
                          <div style={{ padding: '20px', textAlign: 'center', color: 'var(--console-text-muted)', fontSize: '0.84rem' }}>
                            Querying daily signal registers...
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
                                    background: 'var(--console-surface-2)',
                                    border: `1px solid ${
                                      isExcess
                                        ? 'var(--op-red-border)'
                                        : hasOverride
                                        ? 'var(--op-amber-border)'
                                        : isCapReached
                                        ? 'var(--op-green-border)'
                                        : 'var(--console-border)'
                                    }`,
                                    borderRadius: '10px',
                                    padding: '14px',
                                  }}
                                >
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', gap: '8px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                      <strong style={{ fontSize: '0.96rem', color: 'var(--console-text-primary)' }}>{asset.instrument}</strong>
                                      <span className="console-badge">{asset.market.toUpperCase()}</span>
                                    </div>
                                    <span
                                      className={`console-badge console-tabular ${
                                        isExcess ? 'is-danger' : hasOverride ? 'is-warning' : isCapReached ? 'is-success' : ''
                                      }`}
                                    >
                                      {asset.signalsCount} / {effectiveMax} Signals
                                    </span>
                                  </div>

                                  <div style={{ fontSize: '0.78rem', marginBottom: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span style={{ color: 'var(--console-text-muted)' }}>Enforcement</span>
                                    {dailyCapData.isCapEnabled ? (
                                      hasOverride ? (
                                        <span style={{ color: 'var(--op-amber-soft)', fontWeight: 700 }}>Boosted Cap ({effectiveMax} Max)</span>
                                      ) : isCapReached ? (
                                        <span style={{ color: 'var(--op-green-bright)', fontWeight: 700 }}>Cap Active (3rd+ Blocked)</span>
                                      ) : (
                                        <span style={{ color: 'var(--op-cyan)', fontWeight: 600 }}>Open ({effectiveMax - asset.signalsCount} remaining)</span>
                                      )
                                    ) : (
                                      <span style={{ color: 'var(--op-amber-soft)' }}>Uncapped (Toggle Off)</span>
                                    )}
                                  </div>

                                  {/* Active Override Status Banner */}
                                  {hasOverride && (
                                    <div
                                      style={{
                                        margin: '8px 0',
                                        padding: '8px 10px',
                                        background: 'var(--op-amber-bg)',
                                        border: '1px solid var(--op-amber-border)',
                                        borderRadius: '8px',
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        gap: '8px',
                                        fontSize: '0.75rem',
                                      }}
                                    >
                                      <div>
                                        <div style={{ color: 'var(--op-amber-soft)', fontWeight: 700 }}>
                                          +{asset.activeOverride.extra_signals} Extra Signal ({effectiveMax} Max)
                                        </div>
                                        <div style={{ color: 'var(--console-text-secondary)', fontSize: '0.7rem' }}>
                                          Scope: {asset.activeOverride.scope_type === 'session' ? `${(asset.activeOverride.session_name || 'Active').toUpperCase()} Session` : '24-Hour Period'}
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        className="console-btn console-btn-danger console-btn-sm"
                                        onClick={() => handleResetCapOverride(asset.instrument)}
                                        title="Cancel override and revert to default cap"
                                      >
                                        Reset
                                      </button>
                                    </div>
                                  )}

                                  {/* Booster Controls Drawer */}
                                  <div style={{ marginTop: '8px', marginBottom: '10px' }}>
                                    {!isBoosting ? (
                                      <button
                                        type="button"
                                        className="console-btn console-btn-sm"
                                        style={{ width: '100%' }}
                                        onClick={() => {
                                          setBoostingInstrument(asset.instrument);
                                          setBoostExtra(1);
                                          setBoostScope('session');
                                        }}
                                      >
                                        {hasOverride ? 'Modify Asset Cap' : 'Increase Cap (Session / 24hr)'}
                                      </button>
                                    ) : (
                                      <div
                                        style={{
                                          background: 'var(--console-surface-1)',
                                          border: '1px solid var(--vault-purple-border)',
                                          borderRadius: '8px',
                                          padding: '10px',
                                          display: 'flex',
                                          flexDirection: 'column',
                                          gap: '8px',
                                        }}
                                      >
                                        <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--vault-purple)' }}>
                                          Boost Cap: {asset.instrument}
                                        </div>

                                        <div>
                                          <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', marginBottom: '4px' }}>Extra Allowance</div>
                                          <div className="console-segmented" style={{ width: '100%' }}>
                                            {[1, 2].map((extra) => (
                                              <button
                                                key={extra}
                                                type="button"
                                                className={`console-segmented-btn console-tabular ${boostExtra === extra ? 'is-active is-vault' : ''}`}
                                                style={{ flex: 1, justifyContent: 'center' }}
                                                onClick={() => setBoostExtra(extra)}
                                              >
                                                +{extra} (Max {(dailyCapData.maxSignals || 2) + extra})
                                              </button>
                                            ))}
                                          </div>
                                        </div>

                                        <div>
                                          <div style={{ fontSize: '0.7rem', color: 'var(--console-text-muted)', marginBottom: '4px' }}>Duration Scope</div>
                                          <div className="console-segmented" style={{ width: '100%' }}>
                                            <button
                                              type="button"
                                              className={`console-segmented-btn ${boostScope === 'session' ? 'is-active is-vault' : ''}`}
                                              style={{ flex: 1, justifyContent: 'center' }}
                                              onClick={() => setBoostScope('session')}
                                            >
                                              Session
                                            </button>
                                            <button
                                              type="button"
                                              className={`console-segmented-btn ${boostScope === '24hr' ? 'is-active is-vault' : ''}`}
                                              style={{ flex: 1, justifyContent: 'center' }}
                                              onClick={() => setBoostScope('24hr')}
                                            >
                                              24-Hour
                                            </button>
                                          </div>
                                        </div>

                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', paddingTop: '2px' }}>
                                          <button
                                            type="button"
                                            className="console-btn console-btn-ghost console-btn-sm"
                                            onClick={() => setBoostingInstrument(null)}
                                          >
                                            Cancel
                                          </button>
                                          <button
                                            type="button"
                                            className="console-btn console-btn-success console-btn-sm"
                                            disabled={savingBoost}
                                            onClick={() => handleApplyCapOverride(asset.instrument, asset.market)}
                                          >
                                            {savingBoost ? 'Saving...' : 'Apply Boost'}
                                          </button>
                                        </div>
                                      </div>
                                    )}
                                  </div>

                                  {/* Individual Signal Log */}
                                  <div style={{ borderTop: '1px solid var(--console-border)', paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                                    {asset.signals.map((sig: any, idx: number) => {
                                      const isLong = (sig.bias || '').toLowerCase() === 'long';
                                      return (
                                        <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.75rem', color: 'var(--console-text-secondary)' }}>
                                          <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                            <span className="console-tabular" style={{ color: 'var(--console-text-muted)' }}>#{idx + 1}</span>
                                            <span className="console-tabular" style={{ color: 'var(--console-text-secondary)' }}>{sig.timeET || '—'} ET</span>
                                            <span style={{ color: isLong ? 'var(--op-green-bright)' : 'var(--op-red-soft)', fontWeight: 700 }}>
                                              {sig.bias ? sig.bias.toUpperCase() : 'TRADE'}
                                            </span>
                                            {sig.killzone && (
                                              <span style={{ color: 'var(--console-text-muted)', fontSize: '0.7rem' }}>({sig.killzone})</span>
                                            )}
                                          </span>
                                          <span className="console-tabular">
                                            {sig.outcome ? (
                                              <span style={{ color: sig.realizedR > 0 ? 'var(--op-green-bright)' : sig.realizedR < 0 ? 'var(--op-red-soft)' : 'var(--op-amber-soft)', fontWeight: 600 }}>
                                                {sig.outcome.toUpperCase()} ({sig.realizedR > 0 ? `+${sig.realizedR}R` : `${sig.realizedR}R`})
                                              </span>
                                            ) : (
                                              <span style={{ color: 'var(--op-cyan)', fontWeight: 600 }}>{sig.state || 'ACTIVE'}</span>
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
                          <div style={{ padding: '24px', textAlign: 'center', color: 'var(--console-text-muted)', fontSize: '0.84rem' }}>
                            No signals recorded yet for {selectedCapDay || dailyCapData?.selectedDayET || 'the selected day'}.
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </div>
          </div>
          </div>
        )}

        {/* TAB: Strategy Analytics & Style Comparison Benchmarks */}
        {activeTab === 'strategy_comparison' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <TradingStyleComparisonCard />
            <StrategyComparisonDashboard />
          </div>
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
          <div className="console-surface">
            <div className="console-surface-header">
              <div>
                <h2 className="console-surface-title">Admin Command Audit Trail ({adminLogs.length} Events)</h2>
                <p className="console-surface-desc">Chronological log of administrative actions, overrides, and configuration changes.</p>
              </div>
            </div>
            <div className="console-table-wrap">
              <table className="console-table">
                <thead>
                  <tr>
                    <th>Timestamp</th>
                    <th>Admin Email</th>
                    <th>Action</th>
                    <th>Target / Details</th>
                  </tr>
                </thead>
                <tbody>
                  {adminLogs.map((l: any, idx: number) => {
                    const detailsJson = JSON.stringify(l.actionDetails || {});
                    return (
                      <tr key={idx}>
                        <td className="console-tabular" style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)', whiteSpace: 'nowrap' }}>{l.timestamp}</td>
                        <td style={{ color: 'var(--admin-gold)', fontWeight: 600 }}>{l.userEmail}</td>
                        <td>
                          <span className="console-badge is-gold">
                            {l.actionDetails?.action || l.eventType}
                          </span>
                        </td>
                        <td>
                          <span
                            className="console-table-code"
                            title={JSON.stringify(l.actionDetails || {}, null, 2)}
                          >
                            {detailsJson}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB: Client Accuracy Intelligence */}
        {activeTab === 'client_accuracy' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Header / Summary Bar */}
            <div className="console-surface">
              <div className="console-surface-header" style={{ marginBottom: 0 }}>
                <div>
                  <h2 className="console-surface-title">Client Signal Selection Accuracy Intelligence</h2>
                  <p className="console-surface-desc">
                    Tracking community demo-trading signal picks vs. Manna&apos;s Institutional Decision Matrix.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    onClick={fetchClientAccuracy}
                    disabled={loadingClientAccuracy}
                  >
                    <ConsoleIcon name="refresh" size={13} />
                    <span>{loadingClientAccuracy ? 'Refreshing...' : 'Refresh Data'}</span>
                  </button>
                  <a
                    href={`${API_BASE}/api/admin/analytics/export-csv`}
                    target="_blank"
                    rel="noreferrer"
                    className="console-btn console-btn-vault console-btn-sm"
                  >
                    Download CSV Analytics
                  </a>
                </div>
              </div>
            </div>

            {/* KPI Cards Grid */}
            <div className="console-vitals-strip">
              <div className="console-vital-card">
                <div className="console-vital-header"><span>Total Signals Tagged</span></div>
                <div className="console-vital-value" style={{ color: 'var(--op-cyan)' }}>{clientAccuracy?.totalTags || 0}</div>
                <div className="console-vital-desc console-tabular">
                  {clientAccuracy?.uniqueTaggers || 0} Unique Traders
                </div>
              </div>

              <div className="console-vital-card">
                <div className="console-vital-header"><span>Client Win Rate</span></div>
                <div className="console-vital-value" style={{ color: 'var(--op-green-bright)' }}>
                  {clientAccuracy?.clientWinRate !== undefined ? `${clientAccuracy.clientWinRate}%` : '0%'}
                </div>
                <div className="console-vital-desc console-tabular">
                  {clientAccuracy?.clientWins || 0} Wins / {clientAccuracy?.resolvedCount || 0} Resolved
                </div>
              </div>

              <div className="console-vital-card">
                <div className="console-vital-header"><span>System Win Rate</span></div>
                <div className="console-vital-value" style={{ color: 'var(--vault-purple)' }}>
                  {clientAccuracy?.systemWinRate !== undefined ? `${clientAccuracy.systemWinRate}%` : '0%'}
                </div>
                <div className="console-vital-desc">Decision Matrix Baseline</div>
              </div>

              <div className="console-vital-card">
                <div className="console-vital-header"><span>Client Edge Delta</span></div>
                <div
                  className="console-vital-value"
                  style={{ color: (clientAccuracy?.edgeDelta || 0) >= 0 ? 'var(--op-green-bright)' : 'var(--op-amber-soft)' }}
                >
                  {clientAccuracy?.edgeDelta !== undefined ? `${clientAccuracy.edgeDelta >= 0 ? '+' : ''}${clientAccuracy.edgeDelta}%` : '0.0%'}
                </div>
                <div className="console-vital-desc">Client Alpha vs. Matrix</div>
              </div>
            </div>

            {/* Breakdown Section: Instruments & Strategies */}
            <div className="console-grid-2">
              <div className="console-surface">
                <div className="console-surface-header">
                  <h3 className="console-surface-title">Most Tagged Instruments</h3>
                </div>
                {(!clientAccuracy?.topInstruments || clientAccuracy.topInstruments.length === 0) ? (
                  <div style={{ color: 'var(--console-text-muted)', fontSize: '0.84rem', padding: '8px 0' }}>No signals tagged yet.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {clientAccuracy.topInstruments.map(([sym, count]: [string, number]) => (
                      <div key={sym} className="console-surface-inset" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px' }}>
                        <span style={{ fontWeight: 700, color: 'var(--admin-gold)' }}>{sym}</span>
                        <span className="console-badge is-info console-tabular">{count} tags</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="console-surface">
                <div className="console-surface-header">
                  <h3 className="console-surface-title">Strategy Selection Distribution</h3>
                </div>
                {(!clientAccuracy?.topStrategies || clientAccuracy.topStrategies.length === 0) ? (
                  <div style={{ color: 'var(--console-text-muted)', fontSize: '0.84rem', padding: '8px 0' }}>No strategy tags recorded.</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {clientAccuracy.topStrategies.map(([strat, count]: [string, number]) => (
                      <div key={strat} className="console-surface-inset" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 12px' }}>
                        <span style={{ fontWeight: 700, color: 'var(--console-text-primary)' }}>{strat === 'manna_snd' ? 'Manna SnD' : 'Sentinel V2'}</span>
                        <span className="console-badge is-vault console-tabular">{count} tags</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Trader Accuracy Leaderboard */}
            <div className="console-surface">
              <div className="console-surface-header">
                <div>
                  <h3 className="console-surface-title">Trader Selection Accuracy Leaderboard</h3>
                  <p className="console-surface-desc">Per-user demo tag win rate and resolved trade counts.</p>
                </div>
              </div>
              {(!clientAccuracy?.perUserStats || clientAccuracy.perUserStats.length === 0) ? (
                <div style={{ color: 'var(--console-text-muted)', fontSize: '0.84rem', padding: '8px 0' }}>
                  No trader tags recorded yet. As clients tag signals on their dashboard, their accuracy will appear here.
                </div>
              ) : (
                <div className="console-table-wrap">
                  <table className="console-table">
                    <thead>
                      <tr>
                        <th>Trader Email</th>
                        <th className="is-num">Total Tags</th>
                        <th className="is-num">Wins</th>
                        <th className="is-num">Losses</th>
                        <th className="is-num">Win Rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      {clientAccuracy.perUserStats.map((u: any, idx: number) => (
                        <tr key={idx}>
                          <td style={{ color: 'var(--console-text-primary)', fontWeight: 600 }}>{u.email}</td>
                          <td className="is-num" style={{ color: 'var(--op-cyan)' }}>{u.tags}</td>
                          <td className="is-num" style={{ color: 'var(--op-green-bright)' }}>{u.wins}</td>
                          <td className="is-num" style={{ color: 'var(--op-red-soft)' }}>{u.losses}</td>
                          <td className="is-num">
                            {u.winRate !== null ? (
                              <span
                                style={{
                                  fontWeight: 700,
                                  color: u.winRate >= 60 ? 'var(--op-green-bright)' : u.winRate >= 50 ? 'var(--op-amber-soft)' : 'var(--op-red-soft)',
                                }}
                              >
                                {u.winRate}%
                              </span>
                            ) : (
                              <span style={{ color: 'var(--console-text-muted)' }}>Pending</span>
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
            <div className="console-surface">
              <div className="console-surface-header">
                <div>
                  <h3 className="console-surface-title">Live Community Signal Tags Feed</h3>
                  <p className="console-surface-desc">Most recent signal selections tagged by clients.</p>
                </div>
              </div>
              {(!clientAccuracy?.recentTags || clientAccuracy.recentTags.length === 0) ? (
                <div style={{ color: 'var(--console-text-muted)', fontSize: '0.84rem', padding: '8px 0' }}>
                  No tagged signals yet.
                </div>
              ) : (
                <div className="console-table-wrap">
                  <table className="console-table">
                    <thead>
                      <tr>
                        <th>Tagged At</th>
                        <th>Trader</th>
                        <th>Instrument</th>
                        <th>Bias</th>
                        <th className="is-num">Conviction</th>
                        <th>Outcome</th>
                        <th>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {clientAccuracy.recentTags.map((t: any) => (
                        <tr key={t.id}>
                          <td className="console-tabular" style={{ fontSize: '0.78rem', color: 'var(--console-text-muted)', whiteSpace: 'nowrap' }}>
                            {t.tagged_at ? new Date(t.tagged_at).toLocaleString() : '—'}
                          </td>
                          <td style={{ color: 'var(--console-text-secondary)', fontSize: '0.82rem' }}>{t.user_email}</td>
                          <td style={{ color: 'var(--admin-gold)', fontWeight: 700 }}>{t.instrument}</td>
                          <td>
                            <span className={`console-badge ${(t.bias || '').toLowerCase() === 'long' ? 'is-success' : 'is-danger'}`}>
                              {(t.bias || 'LONG').toUpperCase()}
                            </span>
                          </td>
                          <td className="is-num" style={{ color: 'var(--op-cyan)' }}>{t.conviction_score ? `${t.conviction_score}%` : '—'}</td>
                          <td>
                            <span className={`console-badge ${t.outcome_type ? '' : 'is-warning'}`}>
                              {t.outcome_type ? t.outcome_type.toUpperCase() : 'Pending'}
                            </span>
                          </td>
                          <td>
                            {t.outcome_type ? (
                              <span className={`console-badge ${t.was_correct === 1 ? 'is-success' : 'is-danger'}`}>
                                {t.was_correct === 1 ? 'Win' : 'Loss'}
                              </span>
                            ) : (
                              <span style={{ color: 'var(--console-text-muted)' }}>—</span>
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

        {/* TAB: Daily Published Trade Ledger, Broker Feed, Classified Intel & System */}
        {activeTab === 'broker_feed' && <BrokerAutoExecutionPanel />}
        {activeTab === 'daily_ledger' && <DailyTradeLedgerPanel />}
        {activeTab === 'exclusive_signals' && (
          <ExclusiveSignalsDashboard
            initialSection={exclusiveSection}
            sectionSyncNonce={exclusiveSectionNonce}
            onSectionChange={(sec) => {
              setExclusiveSection(sec);
              setSearchParams(
                sec === 'live' ? { tab: 'exclusive_signals' } : { tab: 'exclusive_signals', section: sec },
                { replace: true }
              );
            }}
          />
        )}

        {activeTab === 'system' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Live Market Feed & API Quota Diagnostics (Single Authoritative Location) */}
            <div className="console-surface">
              <div className="console-surface-header">
                <div>
                  <h2 className="console-surface-title" style={{ color: '#38bdf8' }}>
                    Live Market Feeds &amp; API Quotas
                  </h2>
                  <p className="console-surface-desc">
                    Primary Feed: IC Markets cTrader (Forex Unlimited Raw ECN) &amp; IBKR/Yahoo (Futures). Twelve Data acts as automatic fallback reserve.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    onClick={() => { setCtraderFeedback(null); setIsCtraderModalOpen(true); }}
                  >
                    Manage cTrader OAuth
                  </button>
                  <button
                    type="button"
                    className="console-btn console-btn-sm"
                    onClick={() => fetchTwelveDataUsage(true)}
                  >
                    <ConsoleIcon name="refresh" size={13} />
                    <span>Refresh TD Quota</span>
                  </button>
                </div>
              </div>

              <div className="console-vitals-strip">
                <div className="console-vital-card">
                  <div className="console-vital-header"><span>cTrader Connection</span></div>
                  <div className="console-vital-value" style={{ color: ctraderStatus?.connected ? '#34d399' : '#fca5a5', fontSize: '1.2rem' }}>
                    {ctraderStatus ? (ctraderStatus.connected ? 'CONNECTED' : 'OFFLINE') : 'Checking...'}
                  </div>
                  <div className="console-vital-desc">
                    {ctraderStatus ? `Account ${ctraderStatus.accountId} (${ctraderStatus.environment})` : 'Polling live socket status'}
                  </div>
                </div>

                <div className="console-vital-card">
                  <div className="console-vital-header"><span>Token Lifespan</span></div>
                  <div className="console-vital-value" style={{ color: ctraderStatus?.expiringSoon ? '#fcd34d' : '#34d399', fontSize: '1.2rem' }}>
                    {ctraderStatus?.daysRemaining !== null && ctraderStatus?.daysRemaining !== undefined ? `${ctraderStatus.daysRemaining}d left` : '--'}
                  </div>
                  <div className="console-vital-desc">Auto-renews every 6 hours</div>
                </div>

                <div className="console-vital-card">
                  <div className="console-vital-header"><span>Twelve Data Left Today</span></div>
                  <div className="console-vital-value" style={{ color: (twelveDataUsage?.credits_left_today ?? 800) < 100 ? '#fca5a5' : '#34d399', fontSize: '1.2rem' }}>
                    {twelveDataUsage ? `${twelveDataUsage.credits_left_today} / ${twelveDataUsage.plan_daily_limit}` : 'Checking...'}
                  </div>
                  <div className="console-vital-desc">Reserve fallback quota</div>
                </div>

                <div className="console-vital-card">
                  <div className="console-vital-header"><span>Used Today (Per-Min)</span></div>
                  <div className="console-vital-value" style={{ fontSize: '1.2rem' }}>
                    {twelveDataUsage ? `${twelveDataUsage.daily_usage} (${twelveDataUsage.current_usage}/${twelveDataUsage.plan_limit})` : '--'}
                  </div>
                  <div className="console-vital-desc">Daily &amp; per-minute API consumption</div>
                </div>
              </div>
            </div>

            {/* Platform Maintenance Mode Control (Single Authoritative Location) */}
            <MaintenanceControlCard />
          </div>
        )}
      </main>
    </div>
  );
};
