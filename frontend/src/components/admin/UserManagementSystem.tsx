import React, { useState, useEffect } from 'react';
import './UserManagementSystem.css';
import { API_BASE } from '../../config';
import { useAuth } from '../../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { ConsoleIcon } from './ui/ConsoleIcons';

export interface UserManagementProps {
  isSuperAdmin?: boolean;
  adminEmail?: string;
  adminRole?: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: 'trader' | 'admin' | 'super_admin';
  tier: string;
  status: 'active' | 'suspended' | 'paused' | 'pending_deletion' | 'expired';
  subscriptionStatus?: 'active' | 'trialing' | 'paused' | 'expired' | 'canceled';
  subscriptionStart?: string;
  subscriptionEnd?: string;
  billingCycle?: 'monthly' | 'yearly' | 'custom' | 'lifetime';
  pauseStartDate?: string;
  pauseResumeDate?: string;
  pausedRemainingDays?: number;
  isTrial?: boolean;
  trialExpiresAt?: string;
  trialDaysRemaining?: number;
  trialExtendedCount?: number;
  trialExpired?: boolean;
  createdAt: string;
  lastActive?: string;
  preferredMarket?: string;
  riskLimit?: string;
  tags?: string[];
  groups?: string[];
  mustChangePassword?: boolean;
  marketAccess?: string;
  autoRenew?: boolean;
  daysRemaining?: number;
  trialStartedAt?: string;
  signalsViewed?: number;
  watchlistCount?: number;
  purgeAt?: string;
  customFeatures?: any;
  taggedTradesCount?: number;
  couponsRedeemedCount?: number;
  openSupportTicketsCount?: number;
  isInHoldingZone?: boolean;
}

export interface Coupon {
  id: string;
  code: string;
  discountType: 'percentage' | 'fixed_amount' | 'trial_extension' | 'tier_upgrade';
  discountValue: number;
  validFrom: string;
  validUntil?: string;
  maxRedemptions: number;
  currentRedemptions: number;
  perUserLimit: number;
  applicableTiers: string;
  status: 'active' | 'disabled' | 'expired';
  createdBy?: string;
}

export interface UserTag {
  id: string;
  name: string;
  color: string;
  description?: string;
}

export interface UserGroup {
  id: string;
  name: string;
  description?: string;
  tierAssignment: string;
  memberCount?: number;
}

export interface AuditLog {
  id: string;
  adminEmail: string;
  adminRole: string;
  action: string;
  targetUserId?: string;
  detailsJson?: string;
  createdAt: string;
}

export interface NotificationLog {
  id: string;
  userId: string;
  type: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
}

function formatRoleLabel(role: UserProfile['role']): string {
  if (role === 'super_admin') return 'Super Admin';
  if (role === 'admin') return 'Admin';
  return 'Trader';
}

function formatStatusLabel(status: string): string {
  return status.replace(/_/g, ' ');
}

export const UserManagementSystem: React.FC<UserManagementProps> = ({
  isSuperAdmin = false,
  adminEmail = 'admin@mannaedge.com',
  adminRole = 'admin'
}) => {
  const { impersonateUser } = useAuth();
  const navigate = useNavigate();

  const handleImpersonateUser = (targetUser: UserProfile) => {
    impersonateUser({
      id: targetUser.id,
      name: targetUser.name,
      email: targetUser.email,
      role: targetUser.role as any,
      tier: targetUser.tier as any,
      marketAccess: (targetUser.tier === 'forex_only' ? 'forex' : 'all') as any,
      isTrial: Boolean(targetUser.isTrial),
      trialExpiresAt: targetUser.trialExpiresAt,
      lastActive: targetUser.lastActive
    });
    navigate('/dashboard');
  };

  const [activeTab, setActiveTab] = useState<
    'users' | 'subscriptions' | 'coupons' | 'tags_groups' | 'notifications' | 'audit_logs'
  >('users');

  // State Stores
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [tags, setTags] = useState<UserTag[]>([]);
  const [groups, setGroups] = useState<UserGroup[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [notifications, setNotifications] = useState<NotificationLog[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [warningMsg, setWarningMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');
  const [loadedTabs, setLoadedTabs] = useState<{
    coupons: boolean;
    auditLogs: boolean;
    notifications: boolean;
  }>({
    coupons: false,
    auditLogs: false,
    notifications: false
  });
  const [tabLoading, setTabLoading] = useState<{
    coupons: boolean;
    auditLogs: boolean;
    notifications: boolean;
  }>({
    coupons: false,
    auditLogs: false,
    notifications: false
  });

  // Filters & Search
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [roleFilter, setRoleFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [tierFilter, setTierFilter] = useState<string>('');

  // Selection for Bulk Actions
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);

  // Modals
  const [selectedUser, setSelectedUser] = useState<UserProfile | null>(null);
  const [showAddUserModal, setShowAddUserModal] = useState<boolean>(false);
  const [showCouponModal, setShowCouponModal] = useState<boolean>(false);
  const [showTagModal, setShowTagModal] = useState<boolean>(false);
  const [showGroupModal, setShowGroupModal] = useState<boolean>(false);
  const [showBroadcastModal, setShowBroadcastModal] = useState<boolean>(false);
  const [showExportModal, setShowExportModal] = useState<boolean>(false);
  const [exportModalTab, setExportModalTab] = useState<'full_csv' | 'campaign_csv' | 'email_list'>('full_csv');
  const [exportScope, setExportScope] = useState<'all' | 'filtered' | 'selected'>('all');
  const [emailListCohort, setEmailListCohort] = useState<'all' | 'active' | 'trials' | 'expired' | 'forex' | 'futures'>('all');
  const [emailListSeparator, setEmailListSeparator] = useState<'newline' | 'comma' | 'semicolon'>('newline');
  const [copiedSuccess, setCopiedSuccess] = useState<boolean>(false);

  // Search & Control States
  const [controlSearchQuery, setControlSearchQuery] = useState<string>('');
  const [showControlSearchResults, setShowControlSearchResults] = useState<boolean>(false);

  // Forms
  const [newUserForm, setNewUserForm] = useState({
    name: '',
    email: '',
    role: 'trader',
    tier: 'futures_forex',
    isTrial: false,
    preferredMarket: 'Both',
    riskLimit: '1%'
  });

  const [newCouponForm, setNewCouponForm] = useState({
    code: '',
    discountType: 'percentage' as Coupon['discountType'],
    discountValue: 20,
    maxRedemptions: 100,
    perUserLimit: 1,
    applicableTiers: 'all',
    validDays: 30
  });

  // Custom Trial Builder State
  const [ctName, setCtName] = useState<string>('14-Day VIP Cohort Trial');
  const [ctDurationType, setCtDurationType] = useState<'days' | 'date'>('days');
  const [ctDays, setCtDays] = useState<number>(14);
  const [ctExpiryDate, setCtExpiryDate] = useState<string>('');
  const [ctTier, setCtTier] = useState<'futures_forex' | 'forex_only' | 'free'>('futures_forex');
  const [ctStrategyAccess, setCtStrategyAccess] = useState<'all' | 'sentinel_v2' | 'manna_snd'>('all');
  const [ctMaxSignals, setCtMaxSignals] = useState<number>(6);
  const [ctAllowCalculators, setCtAllowCalculators] = useState<boolean>(true);

  const [ctTargetType, setCtTargetType] = useState<'individual' | 'group' | 'tag'>('individual');
  const [ctSelectedUserIds, setCtSelectedUserIds] = useState<string[]>([]);
  const [ctSelectedGroupId, setCtSelectedGroupId] = useState<string>('');
  const [ctSelectedTagId, setCtSelectedTagId] = useState<string>('');

  const [assigningTrial, setAssigningTrial] = useState<boolean>(false);
  const [trialNotice, setTrialNotice] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [showTrialCouponPrompt, setShowTrialCouponPrompt] = useState<boolean>(false);
  const [trialCouponCodeInput, setTrialCouponCodeInput] = useState<string>('');
  const [creatingTrialCoupon, setCreatingTrialCoupon] = useState<boolean>(false);

  const [newTagForm, setNewTagForm] = useState({ name: '', color: '#7c4dff', description: '' });
  const [newGroupForm, setNewGroupForm] = useState({ name: '', description: '', tierAssignment: 'futures_forex' });
  const [broadcastForm, setBroadcastForm] = useState({ targetType: 'all', targetId: '', title: '', message: '' });

  // Custom Dates / Pause form inside User Editor
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');
  const [savingCustomDates, setSavingCustomDates] = useState<boolean>(false);
  const [autoResumeDate, setAutoResumeDate] = useState<string>('');
  const [applyCouponCode, setApplyCouponCode] = useState<string>('');

  const adminAuthHeaders: Record<string, string> = {
    'x-admin-email': adminEmail,
    'x-admin-role': isSuperAdmin ? 'super_admin' : adminRole
  };

  const jsonApiHeaders: Record<string, string> = {
    ...adminAuthHeaders,
    'Content-Type': 'application/json'
  };

  const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

  const fetchJsonWithRetry = async <T = any>(
    url: string,
    options: RequestInit = {},
    retries = 1
  ): Promise<T> => {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const res = await fetch(url, options);
        if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
          await sleep(800);
          continue;
        }
        const contentType = res.headers.get('content-type') || '';
        const isJson = contentType.includes('application/json');
        if (!res.ok) {
          let serverMessage = `Request failed (${res.status})`;
          if (isJson) {
            try {
              const errBody = await res.json();
              serverMessage = errBody?.error || errBody?.message || serverMessage;
            } catch {
              // Keep HTTP status fallback
            }
          }
          throw new Error(serverMessage);
        }
        if (!isJson) {
          throw new Error(`Unexpected response format (${res.status})`);
        }
        return (await res.json()) as T;
      } catch (err: any) {
        lastError = err instanceof Error ? err : new Error(String(err));
        const isTransientNetworkError =
          err instanceof TypeError ||
          /failed to fetch|networkerror|load failed/i.test(lastError.message);
        if (isTransientNetworkError && attempt < retries) {
          await sleep(800);
          continue;
        }
        throw lastError;
      }
    }
    throw lastError || new Error('Request failed');
  };

  // Close open modals on Escape
  useEffect(() => {
    const anyOpen =
      showAddUserModal ||
      showCouponModal ||
      showTagModal ||
      showGroupModal ||
      showBroadcastModal ||
      showExportModal;
    if (!anyOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAddUserModal(false);
        setShowCouponModal(false);
        setShowTagModal(false);
        setShowGroupModal(false);
        setShowBroadcastModal(false);
        setShowExportModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showAddUserModal, showCouponModal, showTagModal, showGroupModal, showBroadcastModal, showExportModal]);

  // Targeted Slice Fetchers (reduces egress & avoids full 6-endpoint reloads)
  const fetchUsersSlice = async (): Promise<boolean> => {
    try {
      const uData = await fetchJsonWithRetry<{ users?: UserProfile[] }>(
        `${API_BASE}/api/admin/system/users`,
        { headers: adminAuthHeaders }
      );
      if (Array.isArray(uData.users)) {
        setUsers(uData.users);
        setSelectedUser(prev =>
          prev ? uData.users!.find(u => u.id === prev.id) || prev : null
        );
      }
      return true;
    } catch (err: any) {
      setErrorMsg('Failed to refresh users directory: ' + err.message);
      return false;
    }
  };

  const fetchTagsSlice = async (): Promise<boolean> => {
    try {
      const tData = await fetchJsonWithRetry<{ tags?: UserTag[] }>(
        `${API_BASE}/api/admin/system/tags`,
        { headers: adminAuthHeaders }
      );
      if (Array.isArray(tData.tags)) setTags(tData.tags);
      return true;
    } catch (err: any) {
      setWarningMsg('Unable to sync user tags right now: ' + err.message);
      return false;
    }
  };

  const fetchGroupsSlice = async (): Promise<boolean> => {
    try {
      const gData = await fetchJsonWithRetry<{ groups?: UserGroup[] }>(
        `${API_BASE}/api/admin/system/groups`,
        { headers: adminAuthHeaders }
      );
      if (Array.isArray(gData.groups)) setGroups(gData.groups);
      return true;
    } catch (err: any) {
      setWarningMsg('Unable to sync cohort groups right now: ' + err.message);
      return false;
    }
  };

  const fetchCouponsSlice = async () => {
    setTabLoading(prev => ({ ...prev, coupons: true }));
    try {
      const cData = await fetchJsonWithRetry<{ coupons?: Coupon[] }>(
        `${API_BASE}/api/admin/system/coupons`,
        { headers: adminAuthHeaders }
      );
      if (Array.isArray(cData.coupons)) setCoupons(cData.coupons);
      setLoadedTabs(prev => ({ ...prev, coupons: true }));
    } catch (err: any) {
      setWarningMsg('Unable to load coupons right now: ' + err.message);
    } finally {
      setTabLoading(prev => ({ ...prev, coupons: false }));
    }
  };

  const fetchAuditLogsSlice = async () => {
    setTabLoading(prev => ({ ...prev, auditLogs: true }));
    try {
      const aData = await fetchJsonWithRetry<{ auditLogs?: AuditLog[] }>(
        `${API_BASE}/api/admin/system/audit-logs`,
        { headers: adminAuthHeaders }
      );
      if (Array.isArray(aData.auditLogs)) setAuditLogs(aData.auditLogs);
      setLoadedTabs(prev => ({ ...prev, auditLogs: true }));
    } catch (err: any) {
      setWarningMsg('Unable to load audit logs right now: ' + err.message);
    } finally {
      setTabLoading(prev => ({ ...prev, auditLogs: false }));
    }
  };

  const fetchNotificationsSlice = async () => {
    setTabLoading(prev => ({ ...prev, notifications: true }));
    try {
      const nData = await fetchJsonWithRetry<{ notifications?: NotificationLog[] }>(
        `${API_BASE}/api/admin/system/notifications/logs`,
        { headers: adminAuthHeaders }
      );
      if (Array.isArray(nData.notifications)) setNotifications(nData.notifications);
      setLoadedTabs(prev => ({ ...prev, notifications: true }));
    } catch (err: any) {
      setWarningMsg('Unable to load notification logs right now: ' + err.message);
    } finally {
      setTabLoading(prev => ({ ...prev, notifications: false }));
    }
  };

  // Initial Mount: fetch ONLY core directory endpoints (/users, /tags, /groups) via Promise.allSettled
  const fetchCoreDirectory = async () => {
    setLoading(true);
    setErrorMsg('');
    setWarningMsg('');
    try {
      const [usersResult, tagsResult, groupsResult] = await Promise.allSettled([
        fetchJsonWithRetry<{ users?: UserProfile[] }>(`${API_BASE}/api/admin/system/users`, { headers: adminAuthHeaders }),
        fetchJsonWithRetry<{ tags?: UserTag[] }>(`${API_BASE}/api/admin/system/tags`, { headers: adminAuthHeaders }),
        fetchJsonWithRetry<{ groups?: UserGroup[] }>(`${API_BASE}/api/admin/system/groups`, { headers: adminAuthHeaders })
      ]);

      const secondaryFailures: string[] = [];

      if (usersResult.status === 'fulfilled' && Array.isArray(usersResult.value.users)) {
        setUsers(usersResult.value.users);
      } else if (usersResult.status === 'rejected') {
        setErrorMsg('Failed to sync users directory: ' + (usersResult.reason?.message || 'Network error'));
      }

      if (tagsResult.status === 'fulfilled' && Array.isArray(tagsResult.value.tags)) {
        setTags(tagsResult.value.tags);
      } else if (tagsResult.status === 'rejected') {
        secondaryFailures.push('tags');
      }

      if (groupsResult.status === 'fulfilled' && Array.isArray(groupsResult.value.groups)) {
        setGroups(groupsResult.value.groups);
      } else if (groupsResult.status === 'rejected') {
        secondaryFailures.push('cohort groups');
      }

      if (secondaryFailures.length > 0 && usersResult.status === 'fulfilled') {
        setWarningMsg(`Directory loaded, but ${secondaryFailures.join(' & ')} could not be synced. Click Refresh to retry.`);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleRefreshActiveView = async () => {
    setWarningMsg('');
    setErrorMsg('');
    if (activeTab === 'coupons') {
      await fetchCouponsSlice();
      return;
    }
    if (activeTab === 'audit_logs') {
      await fetchAuditLogsSlice();
      return;
    }
    if (activeTab === 'notifications') {
      await fetchNotificationsSlice();
      return;
    }
    if (activeTab === 'tags_groups') {
      setLoading(true);
      await Promise.allSettled([fetchTagsSlice(), fetchGroupsSlice()]);
      setLoading(false);
      return;
    }
    await fetchCoreDirectory();
  };

  useEffect(() => {
    fetchCoreDirectory();
  }, []);

  // Lazy-load heavy tabs ONLY when first opened
  useEffect(() => {
    if (activeTab === 'coupons' && !loadedTabs.coupons && !tabLoading.coupons) {
      fetchCouponsSlice();
    } else if (activeTab === 'audit_logs' && !loadedTabs.auditLogs && !tabLoading.auditLogs) {
      fetchAuditLogsSlice();
    } else if (activeTab === 'notifications' && !loadedTabs.notifications && !tabLoading.notifications) {
      fetchNotificationsSlice();
    }
  }, [activeTab, loadedTabs.coupons, loadedTabs.auditLogs, loadedTabs.notifications]);

  const markAuditLogsStale = () => {
    setLoadedTabs(prev => (prev.auditLogs ? { ...prev, auditLogs: false } : prev));
  };

  const showNotification = (msg: string, isError = false) => {
    if (isError) {
      setErrorMsg(msg);
      setTimeout(() => setErrorMsg(''), 4500);
    } else {
      setSuccessMsg(msg);
      setTimeout(() => setSuccessMsg(''), 4500);
    }
  };

  const showTrialBanner = (text: string, type: 'success' | 'error') => {
    setTrialNotice({ text, type });
    setTimeout(() => {
      setTrialNotice(prev => (prev?.text === text ? null : prev));
    }, 5500);
  };

  // ==========================================
  // HANDLERS
  // ==========================================
  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify(newUserForm)
      });
      if (data.success) {
        showNotification(`User ${data.user.name} created successfully.`);
        setShowAddUserModal(false);
        setNewUserForm({ name: '', email: '', role: 'trader', tier: 'futures_forex', isTrial: false, preferredMarket: 'Both', riskLimit: '1%' });
        markAuditLogsStale();
        await fetchUsersSlice();
      } else {
        showNotification(data.error || 'Failed to create user', true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handlePauseUser = async (userId: string) => {
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users/${userId}/pause`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({ autoResumeDate: autoResumeDate || undefined })
      });
      if (data.success) {
        showNotification(`Subscription paused for ${data.user.name}`);
        setSelectedUser(data.user);
        markAuditLogsStale();
        await fetchUsersSlice();
      } else {
        showNotification(data.error, true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleResumeUser = async (userId: string) => {
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users/${userId}/resume`, {
        method: 'POST',
        headers: adminAuthHeaders
      });
      if (data.success) {
        showNotification(`Subscription resumed for ${data.user.name}`);
        setSelectedUser(data.user);
        markAuditLogsStale();
        await fetchUsersSlice();
      } else {
        showNotification(data.error, true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleCustomDates = async (userId: string) => {
    if (!customStartDate || !customEndDate) {
      showNotification('Please select both Start Date and End Date', true);
      return;
    }
    setSavingCustomDates(true);
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users/${userId}/custom-dates`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({ startDate: customStartDate, endDate: customEndDate, billingCycle: 'custom' })
      });
      if (data.success) {
        showNotification(`Subscription dates updated & converted to active membership for ${data.user.name}`);
        setSelectedUser(data.user);
        markAuditLogsStale();
        await fetchUsersSlice();
      } else {
        showNotification(data.error || 'Failed to update custom subscription dates', true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    } finally {
      setSavingCustomDates(false);
    }
  };

  const handleSaveProfile = async (userId: string, role: string, tier: string) => {
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users/${userId}`, {
        method: 'PUT',
        headers: jsonApiHeaders,
        body: JSON.stringify({ role, tier })
      });
      if (data.success) {
        showNotification(`Profile settings updated successfully for ${data.user.name}`);
        setSelectedUser(data.user);
        markAuditLogsStale();
        await fetchUsersSlice();
      } else {
        showNotification(data.error || 'Failed to update profile settings', true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleExtendTrial = async (userId: string, days = 7) => {
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users/${userId}/extend-trial`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({ days })
      });
      if (data.success) {
        showNotification(`Trial extended by ${days} days for ${data.user.name}`);
        setSelectedUser(data.user);
        markAuditLogsStale();
        await fetchUsersSlice();
      } else {
        showNotification(data.error, true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleApplyCoupon = async (userEmail: string) => {
    if (!applyCouponCode) return;
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/coupons/apply`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({ code: applyCouponCode, userEmail })
      });
      if (data.success) {
        showNotification(data.message);
        setApplyCouponCode('');
        markAuditLogsStale();
        await fetchUsersSlice();
        if (loadedTabs.coupons) {
          await fetchCouponsSlice();
        }
      } else {
        showNotification(data.message || data.error, true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const validUntil = new Date(Date.now() + newCouponForm.validDays * 86400000).toISOString();
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/coupons`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({ ...newCouponForm, validUntil })
      });
      if (data.success) {
        showNotification(`Coupon ${data.coupon.code} created.`);
        setShowCouponModal(false);
        markAuditLogsStale();
        await fetchCouponsSlice();
      } else {
        showNotification(data.error, true);
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleCreateTag = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/tags`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify(newTagForm)
      });
      if (data.success) {
        showNotification(`Tag ${data.tag.name} created.`);
        setShowTagModal(false);
        setNewTagForm({ name: '', color: '#7c4dff', description: '' });
        await fetchTagsSlice();
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/groups`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify(newGroupForm)
      });
      if (data.success) {
        showNotification(`Cohort Group ${data.group.name} created.`);
        setShowGroupModal(false);
        setNewGroupForm({ name: '', description: '', tierAssignment: 'futures_forex' });
        await fetchGroupsSlice();
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleBroadcastNotification = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/notifications/broadcast`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify(broadcastForm)
      });
      if (data.success) {
        showNotification(`Announcement broadcasted to ${data.recipientCount} traders.`);
        setShowBroadcastModal(false);
        setBroadcastForm({ targetType: 'all', targetId: '', title: '', message: '' });
        markAuditLogsStale();
        await fetchNotificationsSlice();
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  const handleBulkAction = async (action: 'extend_trial_7d' | 'extend_sub_30d' | 'pause' | 'resume') => {
    if (selectedUserIds.length === 0) return;
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/users/bulk`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({ userIds: selectedUserIds, action })
      });
      if (data.success) {
        showNotification(`Bulk action completed on ${data.updatedCount} accounts.`);
        setSelectedUserIds([]);
        markAuditLogsStale();
        await fetchUsersSlice();
      }
    } catch (e: any) {
      showNotification(e.message, true);
    }
  };

  // Filtered Users List
  const filteredUsers = users.filter(u => {
    const matchSearch =
      u.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.id.toLowerCase().includes(searchTerm.toLowerCase());
    const matchRole = !roleFilter || u.role === roleFilter;
    const matchStatus = !statusFilter || u.status === statusFilter;
    const matchTier = !tierFilter || u.tier === tierFilter;
    return matchSearch && matchRole && matchStatus && matchTier;
  });

  // ==========================================
  // CSV EXPORT & EMAIL LIST HELPERS
  // ==========================================
  const escapeCsv = (val: any): string => {
    if (val === null || val === undefined) return '""';
    const str = String(val);
    return `"${str.replace(/"/g, '""')}"`;
  };

  const getTargetUsersForExport = (): UserProfile[] => {
    if (exportScope === 'selected' && selectedUserIds.length > 0) {
      return users.filter(u => selectedUserIds.includes(u.id));
    }
    if (exportScope === 'filtered') {
      return filteredUsers;
    }
    return users;
  };

  const downloadCsvBlob = (csvString: string, filename: string) => {
    const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', filename);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleClientCsvDownload = (mode: 'full' | 'email_campaign') => {
    const targetUsers = getTargetUsersForExport();
    if (targetUsers.length === 0) {
      showNotification('No user records to export in selected scope.', true);
      return;
    }

    const dateStr = new Date().toISOString().slice(0, 10);
    let csvContent = '';
    let filename = '';

    if (mode === 'email_campaign') {
      const headers = [
        'Email Address',
        'Full Name',
        'Role',
        'Account Status',
        'Tier',
        'Subscription Status',
        'Is Trial Account',
        'Trial Days Remaining',
        'Assigned Tags',
        'Assigned Cohort Groups',
        'Preferred Market',
        'Created At',
        'Last Active'
      ];
      const rows = targetUsers.map(u => [
        escapeCsv(u.email),
        escapeCsv(u.name),
        escapeCsv(u.role),
        escapeCsv(u.status),
        escapeCsv(u.tier),
        escapeCsv(u.subscriptionStatus || (u.isTrial ? 'trialing' : u.status)),
        escapeCsv(u.isTrial ? 'YES' : 'NO'),
        escapeCsv(u.trialDaysRemaining !== undefined ? u.trialDaysRemaining : ''),
        escapeCsv((u.tags || []).join('; ')),
        escapeCsv((u.groups || []).join('; ')),
        escapeCsv(u.preferredMarket || 'Both'),
        escapeCsv(u.createdAt || ''),
        escapeCsv(u.lastActive || 'Never')
      ].join(','));
      csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
      filename = `manna_email_campaign_${exportScope}_${dateStr}.csv`;
    } else {
      const headers = [
        'User ID',
        'Full Name',
        'Email Address',
        'Role',
        'Account Status',
        'Must Change Password',
        'Created At',
        'Last Active',
        'Plan Tier',
        'Market Access',
        'Subscription Status',
        'Subscription Start Date',
        'Subscription End Date',
        'Subscription Days Remaining',
        'Billing Cycle',
        'Auto Renew',
        'Is Paused',
        'Pause Start Date',
        'Pause Resume Date',
        'Paused Saved Days',
        'Is Trial Account',
        'Trial Started Date',
        'Trial Expiry Date',
        'Trial Days Remaining',
        'Trial Expired',
        'Trial Extension Count',
        'Custom Trial Template Name',
        'Custom Max Signals Limit',
        'Custom Strategy Access',
        'Custom Calculators Allowed',
        'Preferred Trading Market',
        'Risk Limit Profile',
        'Signals Viewed Count',
        'Watchlist Count',
        'Demo Trades Tagged Count',
        'Coupons Redeemed Count',
        'Open Support Tickets Count',
        'Assigned Tags',
        'Assigned Cohort Groups',
        'In Holding Zone (Soft Deleted)',
        'Purge Date'
      ];

      const rows = targetUsers.map(u => {
        const isPaused = u.status === 'paused' || !!u.pauseStartDate;
        const custom = (u as any).customFeatures || {};

        return [
          escapeCsv(u.id),
          escapeCsv(u.name),
          escapeCsv(u.email),
          escapeCsv(u.role),
          escapeCsv(u.status),
          escapeCsv((u as any).mustChangePassword ? 'YES' : 'NO'),
          escapeCsv(u.createdAt || ''),
          escapeCsv(u.lastActive || 'Never'),
          escapeCsv(u.tier || ''),
          escapeCsv((u as any).marketAccess || (u.tier === 'forex_only' ? 'forex' : 'all')),
          escapeCsv(u.subscriptionStatus || (u.isTrial ? 'trialing' : u.status)),
          escapeCsv(u.subscriptionStart || ''),
          escapeCsv(u.subscriptionEnd || ''),
          escapeCsv((u as any).daysRemaining !== undefined ? (u as any).daysRemaining : ''),
          escapeCsv(u.billingCycle || 'monthly'),
          escapeCsv((u as any).autoRenew ? 'YES' : 'NO'),
          escapeCsv(isPaused ? 'YES' : 'NO'),
          escapeCsv(u.pauseStartDate || ''),
          escapeCsv(u.pauseResumeDate || ''),
          escapeCsv(u.pausedRemainingDays !== undefined ? u.pausedRemainingDays : ''),
          escapeCsv(u.isTrial ? 'YES' : 'NO'),
          escapeCsv((u as any).trialStartedAt || ''),
          escapeCsv(u.trialExpiresAt || ''),
          escapeCsv(u.trialDaysRemaining !== undefined ? u.trialDaysRemaining : ''),
          escapeCsv(u.trialExpired ? 'YES' : 'NO'),
          escapeCsv(u.trialExtendedCount || 0),
          escapeCsv(custom.trialName || ''),
          escapeCsv(custom.maxSignals !== undefined ? custom.maxSignals : ''),
          escapeCsv(custom.strategyAccess || 'all'),
          escapeCsv(custom.allowCalculators !== undefined ? (custom.allowCalculators ? 'YES' : 'NO') : 'YES'),
          escapeCsv(u.preferredMarket || 'Both'),
          escapeCsv(u.riskLimit || '1%'),
          escapeCsv((u as any).signalsViewed || 0),
          escapeCsv((u as any).watchlistCount || 0),
          escapeCsv((u as any).taggedTradesCount || 0),
          escapeCsv((u as any).couponsRedeemedCount || 0),
          escapeCsv((u as any).openSupportTicketsCount || 0),
          escapeCsv((u.tags || []).join('; ')),
          escapeCsv((u.groups || []).join('; ')),
          escapeCsv(u.status === 'pending_deletion' ? 'YES' : 'NO'),
          escapeCsv((u as any).purgeAt || '')
        ].join(',');
      });
      csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
      filename = `manna_users_full_directory_${exportScope}_${dateStr}.csv`;
    }

    downloadCsvBlob(csvContent, filename);
    showNotification(`Successfully exported ${targetUsers.length} user records to ${filename}`);
  };

  const handleServerCsvDownload = (mode: 'full' | 'email_campaign') => {
    const params = new URLSearchParams();
    params.append('mode', mode);
    if (exportScope === 'filtered') {
      if (searchTerm) params.append('search', searchTerm);
      if (roleFilter) params.append('role', roleFilter);
      if (statusFilter) params.append('status', statusFilter);
      if (tierFilter) params.append('tier', tierFilter);
    }
    params.append('requesterEmail', adminEmail);
    params.append('requesterRole', adminRole);
    const url = `${API_BASE}/api/admin/system/users/export-csv?${params.toString()}`;
    window.open(url, '_blank');
    showNotification(`Generating server CSV export for ${exportScope} scope...`);
  };

  const getCohortEmailList = (): string[] => {
    let pool = users;
    if (emailListCohort === 'active') {
      pool = users.filter(u => u.status === 'active' && !u.isTrial);
    } else if (emailListCohort === 'trials') {
      pool = users.filter(u => u.isTrial && !u.trialExpired);
    } else if (emailListCohort === 'expired') {
      pool = users.filter(u => u.status === 'expired' || u.trialExpired || ((u as any).daysRemaining !== undefined && (u as any).daysRemaining <= 0));
    } else if (emailListCohort === 'forex') {
      pool = users.filter(u => u.preferredMarket === 'Forex' || u.tier === 'forex_only');
    } else if (emailListCohort === 'futures') {
      pool = users.filter(u => u.preferredMarket === 'Futures' || u.tier === 'futures_forex');
    }
    const emails = Array.from(new Set(pool.map(u => u.email.trim()).filter(Boolean)));
    return emails;
  };

  const handleCopyEmailList = () => {
    const emails = getCohortEmailList();
    if (emails.length === 0) {
      showNotification('No emails found for selected cohort.', true);
      return;
    }
    const sep = emailListSeparator === 'newline' ? '\n' : emailListSeparator === 'comma' ? ', ' : '; ';
    const text = emails.join(sep);
    navigator.clipboard.writeText(text).then(() => {
      setCopiedSuccess(true);
      setTimeout(() => setCopiedSuccess(false), 2500);
      showNotification(`Copied ${emails.length} email addresses to clipboard.`);
    }).catch(err => {
      showNotification('Failed to copy to clipboard: ' + err.message, true);
    });
  };

  const handleAssignCustomTrial = async () => {
    setAssigningTrial(true);
    setTrialNotice(null);

    let targetIds: string[] = [];
    if (ctTargetType === 'individual') {
      targetIds = ctSelectedUserIds;
    } else if (ctTargetType === 'group') {
      if (!ctSelectedGroupId) {
        showTrialBanner('Please select a Cohort Group before assigning a trial.', 'error');
        setAssigningTrial(false);
        return;
      }
      targetIds = [ctSelectedGroupId];
    } else if (ctTargetType === 'tag') {
      if (!ctSelectedTagId) {
        showTrialBanner('Please select a Tag before assigning a trial.', 'error');
        setAssigningTrial(false);
        return;
      }
      targetIds = [ctSelectedTagId];
    }

    if (targetIds.length === 0) {
      showTrialBanner('Please select at least one target user, group, or tag.', 'error');
      setAssigningTrial(false);
      return;
    }

    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/trials/assign`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({
          targetType: ctTargetType,
          targetIds,
          payload: {
            trialName: ctName,
            days: ctDurationType === 'days' ? Number(ctDays) : undefined,
            expiryDate: ctDurationType === 'date' ? ctExpiryDate : undefined,
            tier: ctTier,
            strategyAccess: ctStrategyAccess,
            maxSignals: Number(ctMaxSignals),
            allowCalculators: ctAllowCalculators
          }
        })
      });

      if (data.success) {
        showTrialBanner(`Custom Trial assigned successfully to ${data.affectedCount} user(s).`, 'success');
        showNotification(`Custom Trial assigned to ${data.affectedCount} user(s).`);
        markAuditLogsStale();
        setLoadedTabs(prev => (prev.notifications ? { ...prev, notifications: false } : prev));
        await fetchUsersSlice();
      } else {
        const errText = data.error || 'Failed to assign custom trial';
        showTrialBanner(errText, 'error');
        showNotification(errText, true);
      }
    } catch (err: any) {
      const errText = `Error: ${err.message}`;
      showTrialBanner(errText, 'error');
      showNotification(errText, true);
    } finally {
      setAssigningTrial(false);
    }
  };

  const handleOpenTrialCouponPrompt = () => {
    const defaultCode = `${ctName.replace(/[^a-zA-Z0-9]/g, '').substring(0, 5).toUpperCase()}${ctDays || 14}`;
    setTrialCouponCodeInput(defaultCode);
    setShowTrialCouponPrompt(true);
  };

  const handleCreateCouponFromTrial = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const code = trialCouponCodeInput.trim();
    if (!code) {
      showTrialBanner('Please enter a coupon code to generate.', 'error');
      return;
    }

    setCreatingTrialCoupon(true);
    try {
      const data = await fetchJsonWithRetry(`${API_BASE}/api/admin/system/coupons`, {
        method: 'POST',
        headers: jsonApiHeaders,
        body: JSON.stringify({
          code: code.toUpperCase(),
          discountType: 'trial_extension',
          discountValue: ctDays || 14,
          maxRedemptions: 1000,
          applicableTiers: ctTier,
          status: 'active'
        })
      });
      if (data.success) {
        const msg = `Custom Coupon "${code.toUpperCase()}" created. Users redeeming this coupon will receive this Custom Trial.`;
        showTrialBanner(msg, 'success');
        showNotification(msg);
        setShowTrialCouponPrompt(false);
        markAuditLogsStale();
        if (loadedTabs.coupons) {
          await fetchCouponsSlice();
        }
      } else {
        const errText = data.error || 'Failed to create coupon';
        showTrialBanner(errText, 'error');
        showNotification(errText, true);
      }
    } catch (err: any) {
      showTrialBanner(err.message, 'error');
      showNotification(err.message, true);
    } finally {
      setCreatingTrialCoupon(false);
    }
  };

  // Calculate Metrics
  const activeCount = users.filter(u => u.status === 'active').length;
  const trialistCount = users.filter(u => u.isTrial && !u.trialExpired).length;
  const pausedCount = users.filter(u => u.status === 'paused').length;
  const activeCouponsCount = coupons.filter(c => c.status === 'active').length;

  const matchingControlUsers = users
    .filter(u =>
      u.name.toLowerCase().includes(controlSearchQuery.toLowerCase()) ||
      u.email.toLowerCase().includes(controlSearchQuery.toLowerCase())
    )
    .slice(0, 8);

  return (
    <div className="ums-container">
      {/* Header Bar */}
      <div className="ums-header">
        <div className="ums-title-wrap">
          <span className={`ums-title-icon ${isSuperAdmin ? 'is-super' : ''}`} aria-hidden="true">
            <ConsoleIcon name="shield" size={20} />
          </span>
          <div className="ums-title-box">
            <h2>
              <span>User Management System</span>
              {isSuperAdmin ? (
                <span className="ums-badge-super">Superadmin Access</span>
              ) : (
                <span className="ums-badge-admin">Admin Control</span>
              )}
            </h2>
            <p>Manage traders, custom subscription dates, pause logic, trials, coupons, cohorts &amp; automated alerts.</p>
          </div>
        </div>

        <div className="ums-header-actions">
          <button
            type="button"
            className="ums-btn-secondary"
            onClick={() => { setExportScope('all'); setShowExportModal(true); }}
          >
            <ConsoleIcon name="file-text" size={14} />
            <span>Export Users &amp; Email Lists</span>
          </button>
          <button
            type="button"
            className="ums-btn-secondary"
            onClick={handleRefreshActiveView}
            disabled={loading || tabLoading.coupons || tabLoading.auditLogs || tabLoading.notifications}
          >
            <ConsoleIcon name="refresh" size={14} />
            <span>{loading || tabLoading.coupons || tabLoading.auditLogs || tabLoading.notifications ? 'Refreshing...' : 'Refresh Data'}</span>
          </button>
          <button type="button" className="ums-btn-primary" onClick={() => setShowAddUserModal(true)}>
            <span>+ Add New Trader</span>
          </button>
        </div>
      </div>

      {/* Inline Status Alerts */}
      {successMsg && (
        <div className="ums-banner is-success" role="status" aria-live="polite">
          <span>{successMsg}</span>
          <button type="button" className="ums-banner-close" aria-label="Dismiss message" onClick={() => setSuccessMsg('')}>
            <ConsoleIcon name="x" size={15} />
          </button>
        </div>
      )}
      {warningMsg && (
        <div
          className="ums-banner"
          role="status"
          aria-live="polite"
          style={{
            background: 'var(--admin-gold-soft, rgba(212, 175, 55, 0.14))',
            border: '1px solid var(--admin-gold-border, rgba(212, 175, 55, 0.42))',
            color: '#f4dc85'
          }}
        >
          <span>{warningMsg}</span>
          <button type="button" className="ums-banner-close" aria-label="Dismiss warning" onClick={() => setWarningMsg('')}>
            <ConsoleIcon name="x" size={15} />
          </button>
        </div>
      )}
      {errorMsg && (
        <div className="ums-banner is-error" role="alert">
          <span>{errorMsg}</span>
          <button type="button" className="ums-banner-close" aria-label="Dismiss error" onClick={() => setErrorMsg('')}>
            <ConsoleIcon name="x" size={15} />
          </button>
        </div>
      )}

      {/* Metrics Grid */}
      <div className="ums-metrics-grid">
        <div className="ums-metric-card">
          <span className="ums-metric-label">Active Users</span>
          <span className="ums-metric-value">{activeCount}</span>
          <span className="ums-metric-sub">Total provisioned accounts</span>
        </div>
        <div className="ums-metric-card">
          <span className="ums-metric-label">Active VIP Trials</span>
          <span className="ums-metric-value">{trialistCount}</span>
          <span className="ums-metric-sub">Trial passes in progress</span>
        </div>
        <div className="ums-metric-card">
          <span className="ums-metric-label">Paused Subscriptions</span>
          <span className="ums-metric-value">{pausedCount}</span>
          <span className="ums-metric-sub">Frozen access days</span>
        </div>
        <div className="ums-metric-card">
          <span className="ums-metric-label">Active Coupons</span>
          <span className="ums-metric-value">{loadedTabs.coupons ? activeCouponsCount : '—'}</span>
          <span className="ums-metric-sub">Vouchers &amp; Trial Passes</span>
        </div>
      </div>

      {/* Nav Tabs */}
      <div className="ums-nav-tabs" role="tablist" aria-label="User management sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'users'}
          className={`ums-tab-btn ${activeTab === 'users' ? 'active' : ''}`}
          onClick={() => setActiveTab('users')}
        >
          <ConsoleIcon name="users" size={15} />
          <span>Users Directory</span>
          <span className="ums-tab-count">{filteredUsers.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'subscriptions'}
          className={`ums-tab-btn ${activeTab === 'subscriptions' ? 'active' : ''}`}
          onClick={() => setActiveTab('subscriptions')}
        >
          <ConsoleIcon name="engine" size={15} />
          <span>Subscription &amp; Trial Control</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'coupons'}
          className={`ums-tab-btn ${activeTab === 'coupons' ? 'active' : ''}`}
          onClick={() => setActiveTab('coupons')}
        >
          <ConsoleIcon name="ledger" size={15} />
          <span>Coupon Engine</span>
          {loadedTabs.coupons && <span className="ums-tab-count">{coupons.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'tags_groups'}
          className={`ums-tab-btn ${activeTab === 'tags_groups' ? 'active' : ''}`}
          onClick={() => setActiveTab('tags_groups')}
        >
          <ConsoleIcon name="assets" size={15} />
          <span>Tags &amp; Cohorts</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'notifications'}
          className={`ums-tab-btn ${activeTab === 'notifications' ? 'active' : ''}`}
          onClick={() => setActiveTab('notifications')}
        >
          <ConsoleIcon name="signals" size={15} />
          <span>Notification Hub</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'audit_logs'}
          className={`ums-tab-btn ${activeTab === 'audit_logs' ? 'active' : ''}`}
          onClick={() => setActiveTab('audit_logs')}
        >
          <ConsoleIcon name="audit" size={15} />
          <span>Audit Logs</span>
        </button>
      </div>

      {/* TAB 1: USERS DIRECTORY */}
      {activeTab === 'users' && (
        <div className="ums-section-stack">
          {/* Toolbar */}
          <div className="ums-toolbar">
            <div className="ums-search-wrap">
              <span className="ums-search-icon" aria-hidden="true">
                <ConsoleIcon name="search" size={15} />
              </span>
              <input
                type="text"
                className="ums-search-input"
                placeholder="Search name, email, or user ID..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
              />
            </div>

            <div className="ums-toolbar-filters">
              <select className="ums-filter-select" aria-label="Filter by role" value={roleFilter} onChange={e => setRoleFilter(e.target.value)}>
                <option value="">All Roles</option>
                <option value="trader">Trader</option>
                <option value="admin">Admin</option>
                <option value="super_admin">Super Admin</option>
              </select>
              <select className="ums-filter-select" aria-label="Filter by status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="">All Statuses</option>
                <option value="active">Active</option>
                <option value="paused">Paused</option>
                <option value="expired">Expired</option>
                <option value="suspended">Suspended</option>
                <option value="pending_deletion">Pending Deletion</option>
              </select>
              <select className="ums-filter-select" aria-label="Filter by tier" value={tierFilter} onChange={e => setTierFilter(e.target.value)}>
                <option value="">All Tiers</option>
                <option value="futures_forex">Futures &amp; Forex</option>
                <option value="forex_only">Forex Only</option>
                <option value="free">Free Tier</option>
              </select>
              <button
                type="button"
                className="ums-btn-secondary"
                onClick={() => { setExportScope(filteredUsers.length !== users.length ? 'filtered' : 'all'); setShowExportModal(true); }}
                title="Export user directory as CSV or clean email list"
              >
                <ConsoleIcon name="file-text" size={14} />
                <span>Export ({filteredUsers.length})</span>
              </button>
            </div>
          </div>

          {/* Bulk Action Bar */}
          {selectedUserIds.length > 0 && (
            <div className="ums-bulk-bar">
              <span>
                Selected <strong className="ums-num">{selectedUserIds.length}</strong> user(s)
              </span>
              <div className="ums-bulk-actions">
                <button
                  type="button"
                  className="ums-btn-vault ums-btn-sm"
                  onClick={() => { setExportScope('selected'); setShowExportModal(true); }}
                >
                  Export Selected ({selectedUserIds.length})
                </button>
                <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => handleBulkAction('extend_trial_7d')}>+7d Trial</button>
                <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => handleBulkAction('extend_sub_30d')}>+30d Sub</button>
                <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => handleBulkAction('pause')}>Pause Selected</button>
                <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => handleBulkAction('resume')}>Resume Selected</button>
              </div>
            </div>
          )}

          {/* Users Data Table */}
          <div className="ums-table-wrapper">
            <table className="ums-table">
              <thead>
                <tr>
                  <th className="ums-col-checkbox">
                    <input
                      type="checkbox"
                      aria-label="Select all filtered users"
                      onChange={e => setSelectedUserIds(e.target.checked ? filteredUsers.map(u => u.id) : [])}
                      checked={selectedUserIds.length > 0 && selectedUserIds.length === filteredUsers.length}
                    />
                  </th>
                  <th>User Details</th>
                  <th>Role</th>
                  <th>Tier</th>
                  <th>Status</th>
                  <th>Subscription / Trial Expiry</th>
                  <th>Tags &amp; Cohorts</th>
                  <th className="ums-col-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="ums-empty-cell">
                      No matching users found.
                    </td>
                  </tr>
                ) : (
                  filteredUsers.map(user => (
                    <tr key={user.id}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${user.name}`}
                          checked={selectedUserIds.includes(user.id)}
                          onChange={e => {
                            if (e.target.checked) setSelectedUserIds([...selectedUserIds, user.id]);
                            else setSelectedUserIds(selectedUserIds.filter(id => id !== user.id));
                          }}
                        />
                      </td>
                      <td>
                        <div className="ums-user-name">{user.name}</div>
                        <div className="ums-user-email">{user.email}</div>
                      </td>
                      <td>
                        <span className={`ums-role-pill ${user.role}`}>
                          {formatRoleLabel(user.role)}
                        </span>
                      </td>
                      <td>
                        <span className="ums-tier-label">{user.tier}</span>
                      </td>
                      <td>
                        <span className={`status-pill ${user.status}`}>
                          {formatStatusLabel(user.status)}
                        </span>
                      </td>
                      <td>
                        {user.isTrial ? (
                          <div>
                            <span className="ums-trial-tag">VIP Trial</span>
                            <div className="ums-expiry-sub ums-num">
                              Expires: {user.trialExpiresAt ? new Date(user.trialExpiresAt).toLocaleDateString() : 'N/A'}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <span className="ums-expiry-sub ums-num">
                              {user.subscriptionEnd ? new Date(user.subscriptionEnd).toLocaleDateString() : 'Active (Custom)'}
                            </span>
                            {user.pauseStartDate && (
                              <div className="ums-paused-sub ums-num">
                                Paused ({user.pausedRemainingDays}d frozen)
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        {user.tags && user.tags.map(t => (
                          <span key={t} className="tag-badge">{t}</span>
                        ))}
                        {user.groups && user.groups.map(g => (
                          <span key={g} className="group-badge">{g}</span>
                        ))}
                      </td>
                      <td className="ums-col-actions">
                        <div className="ums-row-actions">
                          <button
                            type="button"
                            className="ums-btn-vault ums-btn-sm"
                            onClick={() => handleImpersonateUser(user)}
                          >
                            Impersonate
                          </button>
                          <button
                            type="button"
                            className="ums-btn-secondary ums-btn-sm"
                            onClick={() => {
                              setSelectedUser(user);
                              setActiveTab('subscriptions');
                              const defaultStart = user.subscriptionStart ? user.subscriptionStart.split('T')[0] : new Date().toISOString().split('T')[0];
                              const defaultEnd = user.subscriptionEnd ? user.subscriptionEnd.split('T')[0] : new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0];
                              setCustomStartDate(defaultStart);
                              setCustomEndDate(defaultEnd);
                              setAutoResumeDate(user.pauseResumeDate ? user.pauseResumeDate.split('T')[0] : '');
                            }}
                          >
                            Manage
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: SUBSCRIPTIONS & TRIALS CONTROL */}
      {activeTab === 'subscriptions' && (
        <div className="ums-section-stack">
          <h3 className="ums-section-title">Subscription Pause, Resumption &amp; Trial Control Center</h3>

          {/* SEARCH & SELECT TRADER */}
          <div className="ums-panel is-gold-frame">
            <div className="ums-panel-header is-compact">
              <div>
                <h4 className="ums-panel-title is-gold">Search &amp; Select Trader to Manage</h4>
                <p className="ums-panel-desc">
                  Search for a user by name or email address to manage their role, tier, custom dates, freeze options, or extend trial access.
                </p>
              </div>
            </div>

            <div className="ums-control-search-wrap">
              <input
                type="text"
                className="ums-input"
                placeholder="Type name or email address to search..."
                value={controlSearchQuery}
                onChange={e => {
                  setControlSearchQuery(e.target.value);
                  setShowControlSearchResults(true);
                }}
              />
              {showControlSearchResults && controlSearchQuery.trim() && (
                <div className="ums-search-dropdown" role="listbox">
                  {matchingControlUsers.map(u => (
                    <button
                      type="button"
                      key={u.id}
                      className="ums-search-option"
                      onClick={() => {
                        setSelectedUser(u);
                        setControlSearchQuery('');
                        setShowControlSearchResults(false);
                        const defaultStart = u.subscriptionStart ? u.subscriptionStart.split('T')[0] : new Date().toISOString().split('T')[0];
                        const defaultEnd = u.subscriptionEnd ? u.subscriptionEnd.split('T')[0] : new Date(Date.now() + 365 * 86400000).toISOString().split('T')[0];
                        setCustomStartDate(defaultStart);
                        setCustomEndDate(defaultEnd);
                        setAutoResumeDate(u.pauseResumeDate ? u.pauseResumeDate.split('T')[0] : '');
                        setCtSelectedUserIds([u.id]);
                      }}
                    >
                      <span>
                        <strong>{u.name}</strong> · {u.email}
                      </span>
                      <span className="ums-search-option-meta">
                        {formatRoleLabel(u.role)} · {u.tier}
                      </span>
                    </button>
                  ))}
                  {matchingControlUsers.length === 0 && (
                    <div className="ums-search-empty">No matching traders found</div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* INLINE USER PROFILE EDITOR */}
          {selectedUser && (
            <div className="ums-panel is-gold-frame">
              <div className="ums-panel-header">
                <div>
                  <h4 className="ums-panel-title is-gold">Manage Trader Profile: {selectedUser.name}</h4>
                  <p className="ums-panel-desc">{selectedUser.email}</p>
                </div>
                <button
                  type="button"
                  className="ums-btn-danger ums-btn-sm"
                  onClick={() => {
                    setSelectedUser(null);
                    setCtSelectedUserIds([]);
                  }}
                >
                  <ConsoleIcon name="x" size={14} />
                  <span>Clear Selection</span>
                </button>
              </div>

              <div className="ums-profile-grid">
                {/* Column 1: Profile Overview */}
                <div className="ums-subcard is-full-height">
                  <h5 className="ums-subcard-title">Account Information</h5>

                  <div className="ums-identity-row">
                    <div className="ums-avatar" aria-hidden="true">
                      {selectedUser.name.charAt(0).toUpperCase()}
                    </div>
                    <div>
                      <div className="ums-user-name">{selectedUser.name}</div>
                      <div className="ums-user-email">{selectedUser.email}</div>
                    </div>
                  </div>

                  <div className="ums-meta-list">
                    <div className="ums-meta-row">
                      <span className="ums-meta-key">Account Status</span>
                      <span className={`status-pill ${selectedUser.status}`}>
                        {formatStatusLabel(selectedUser.status)}
                      </span>
                    </div>
                    <div className="ums-meta-row">
                      <span className="ums-meta-key">Role</span>
                      <span className={`ums-role-pill ${selectedUser.role}`}>
                        {formatRoleLabel(selectedUser.role)}
                      </span>
                    </div>
                    <div className="ums-meta-row">
                      <span className="ums-meta-key">Access Tier</span>
                      <span className="ums-tier-label">{selectedUser.tier}</span>
                    </div>
                  </div>

                  {selectedUser.isTrial ? (
                    <div className="ums-membership-box is-trial">
                      <div className="ums-membership-label">Trial Active</div>
                      <div className="ums-membership-val ums-num">
                        Expires: {selectedUser.trialExpiresAt ? new Date(selectedUser.trialExpiresAt).toLocaleString() : 'N/A'}
                      </div>
                    </div>
                  ) : (
                    <div className="ums-membership-box">
                      <div className="ums-membership-label">Full Membership Active</div>
                      <div className="ums-membership-val ums-num">
                        {selectedUser.subscriptionStart ? selectedUser.subscriptionStart.split('T')[0] : 'Active'} &rarr; {selectedUser.subscriptionEnd ? selectedUser.subscriptionEnd.split('T')[0] : 'No Expiration Set'}
                      </div>
                    </div>
                  )}

                  <button
                    type="button"
                    className="ums-btn-vault ums-btn-full ums-spacer-top"
                    onClick={() => handleImpersonateUser(selectedUser)}
                  >
                    Impersonate Trader Account
                  </button>
                </div>

                {/* Column 2: General & Custom Dates */}
                <div className="ums-profile-col">
                  {/* Form A: General Role/Tier settings */}
                  <div className="ums-subcard">
                    <h5 className="ums-subcard-title">Role &amp; Tier Access</h5>

                    <div className="ums-inline-row">
                      <div>
                        <label className="ums-field-label" htmlFor="ums-edit-role">Role</label>
                        <select
                          id="ums-edit-role"
                          className="ums-select"
                          value={selectedUser.role}
                          onChange={e => setSelectedUser({ ...selectedUser, role: e.target.value as any })}
                        >
                          <option value="trader">Trader</option>
                          <option value="admin">Admin</option>
                          {isSuperAdmin && <option value="super_admin">Super Admin</option>}
                        </select>
                      </div>

                      <div>
                        <label className="ums-field-label" htmlFor="ums-edit-tier">Tier</label>
                        <select
                          id="ums-edit-tier"
                          className="ums-select"
                          value={selectedUser.tier}
                          onChange={e => setSelectedUser({ ...selectedUser, tier: e.target.value })}
                        >
                          <option value="futures_forex">Futures &amp; Forex</option>
                          <option value="forex_only">Forex Only</option>
                          <option value="free">Free</option>
                        </select>
                      </div>
                    </div>

                    <button
                      type="button"
                      className="ums-btn-primary ums-btn-full"
                      onClick={() => handleSaveProfile(selectedUser.id, selectedUser.role, selectedUser.tier)}
                    >
                      Save Role &amp; Tier Access
                    </button>
                  </div>

                  {/* Form B: Custom Dates */}
                  <div className={`ums-subcard ${customStartDate && customEndDate ? 'is-ready' : ''}`}>
                    <div className="ums-subcard-header">
                      <h5 className="ums-subcard-title">Custom Subscription Dates</h5>
                      {customStartDate && customEndDate && (
                        <span className="ums-ready-pill">Ready to Save</span>
                      )}
                    </div>

                    <div className="ums-inline-row">
                      <div>
                        <label className="ums-field-label" htmlFor="ums-start-date">Start Date</label>
                        <input
                          id="ums-start-date"
                          type="date"
                          className={`ums-input ${customStartDate ? 'is-ready' : ''}`}
                          value={customStartDate}
                          onChange={e => setCustomStartDate(e.target.value)}
                        />
                      </div>
                      <div>
                        <label className="ums-field-label" htmlFor="ums-end-date">End Date</label>
                        <input
                          id="ums-end-date"
                          type="date"
                          className={`ums-input ${customEndDate ? 'is-ready' : ''}`}
                          value={customEndDate}
                          onChange={e => setCustomEndDate(e.target.value)}
                        />
                      </div>
                    </div>

                    <button
                      type="button"
                      className="ums-btn-primary ums-btn-full"
                      onClick={() => handleCustomDates(selectedUser.id)}
                      disabled={savingCustomDates || !customStartDate || !customEndDate}
                    >
                      {savingCustomDates ? 'Saving Custom Dates...' : 'Save Custom Subscription Dates'}
                    </button>
                    <span className="ums-helper-text">
                      Setting custom dates automatically clears trial status and activates membership.
                    </span>
                  </div>
                </div>

                {/* Column 3: Pause/Resume, Coupons, Extensions */}
                <div className="ums-profile-col">
                  {/* Freeze / Pause */}
                  <div className="ums-subcard">
                    <h5 className="ums-subcard-title">Freeze or Pause Access</h5>
                    {selectedUser.status === 'paused' ? (
                      <>
                        <p className="ums-helper-text">
                          Currently paused. <strong className="ums-num">{selectedUser.pausedRemainingDays}</strong> frozen days remaining.
                        </p>
                        <button
                          type="button"
                          className="ums-btn-success ums-btn-full"
                          onClick={() => handleResumeUser(selectedUser.id)}
                        >
                          Resume Access
                        </button>
                      </>
                    ) : (
                      <>
                        <div>
                          <label className="ums-field-label" htmlFor="ums-auto-resume">Optional Auto-Resume Date</label>
                          <input
                            id="ums-auto-resume"
                            type="date"
                            className="ums-input"
                            value={autoResumeDate}
                            onChange={e => setAutoResumeDate(e.target.value)}
                          />
                        </div>
                        <button
                          type="button"
                          className="ums-btn-warn ums-btn-full"
                          onClick={() => handlePauseUser(selectedUser.id)}
                        >
                          Freeze Access Now
                        </button>
                      </>
                    )}
                  </div>

                  {/* Apply Coupon */}
                  <div className="ums-subcard">
                    <h5 className="ums-subcard-title">Apply Coupon Code</h5>
                    <div className="ums-inline-row">
                      <input
                        type="text"
                        className="ums-input"
                        placeholder="Enter coupon code..."
                        value={applyCouponCode}
                        onChange={e => setApplyCouponCode(e.target.value)}
                      />
                      <button
                        type="button"
                        className="ums-btn-secondary ums-btn-auto"
                        onClick={() => handleApplyCoupon(selectedUser.email)}
                      >
                        Apply
                      </button>
                    </div>
                  </div>

                  {/* Trial Extensions */}
                  <div className="ums-subcard">
                    <h5 className="ums-subcard-title">Trial Extension</h5>
                    <div className="ums-inline-row">
                      <button
                        type="button"
                        className="ums-btn-gold-outline"
                        onClick={() => handleExtendTrial(selectedUser.id, 7)}
                      >
                        +7 Days Trial
                      </button>
                      <button
                        type="button"
                        className="ums-btn-gold-outline"
                        onClick={() => handleExtendTrial(selectedUser.id, 14)}
                      >
                        +14 Days Trial
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* CUSTOM TRIAL & FEATURE PERMISSION BUILDER */}
          <div className="ums-panel is-vault-frame">
            <div className="ums-panel-header">
              <div>
                <h4 className="ums-panel-title">Create &amp; Assign Custom Trial with Feature Permissions</h4>
                <p className="ums-panel-desc">
                  Configure custom trial durations, market access tiers, strategy limits, and assign directly to individual users, cohort groups, or tags.
                </p>
              </div>
            </div>

            {trialNotice && (
              <div
                className={`ums-banner ${trialNotice.type === 'error' ? 'is-error' : 'is-success'}`}
                style={{ marginBottom: '1rem' }}
                role={trialNotice.type === 'error' ? 'alert' : 'status'}
              >
                <span>{trialNotice.text}</span>
                <button
                  type="button"
                  className="ums-banner-close"
                  aria-label="Dismiss trial notice"
                  onClick={() => setTrialNotice(null)}
                >
                  <ConsoleIcon name="x" size={14} />
                </button>
              </div>
            )}

            <div className="ums-trial-builder-grid">
              <div>
                <label className="ums-field-label" htmlFor="ct-name">Trial Name / Cohort Title</label>
                <input
                  id="ct-name"
                  type="text"
                  className="ums-input"
                  value={ctName}
                  onChange={e => setCtName(e.target.value)}
                  placeholder="e.g. Asia Launch Cohort 14-Day VIP Trial"
                />
              </div>

              <div>
                <label className="ums-field-label" htmlFor="ct-duration-type">Trial Duration &amp; Expiration</label>
                <div className="ums-inline-row">
                  <select
                    id="ct-duration-type"
                    className="ums-select"
                    value={ctDurationType}
                    onChange={e => setCtDurationType(e.target.value as any)}
                  >
                    <option value="days">Duration (Days)</option>
                    <option value="date">Specific End Date</option>
                  </select>
                  {ctDurationType === 'days' ? (
                    <select
                      aria-label="Trial length in days"
                      className="ums-select"
                      value={ctDays}
                      onChange={e => setCtDays(Number(e.target.value))}
                    >
                      <option value={7}>7 Days</option>
                      <option value={14}>14 Days</option>
                      <option value={21}>21 Days</option>
                      <option value={30}>30 Days</option>
                      <option value={60}>60 Days</option>
                      <option value={90}>90 Days</option>
                    </select>
                  ) : (
                    <input
                      aria-label="Specific trial end date"
                      type="date"
                      className="ums-input"
                      value={ctExpiryDate}
                      onChange={e => setCtExpiryDate(e.target.value)}
                    />
                  )}
                </div>
              </div>

              <div>
                <label className="ums-field-label" htmlFor="ct-tier">Market Access Tier</label>
                <select
                  id="ct-tier"
                  className="ums-select"
                  value={ctTier}
                  onChange={e => setCtTier(e.target.value as any)}
                >
                  <option value="futures_forex">Futures &amp; Forex (Full Access)</option>
                  <option value="forex_only">Forex Only</option>
                  <option value="free">Free Tier (Restricted)</option>
                </select>
              </div>

              <div>
                <label className="ums-field-label" htmlFor="ct-strategy">Strategy Permissions</label>
                <select
                  id="ct-strategy"
                  className="ums-select"
                  value={ctStrategyAccess}
                  onChange={e => setCtStrategyAccess(e.target.value as any)}
                >
                  <option value="all">All Strategies (Manna Elite v1.2 &amp; Manna SnD)</option>
                  <option value="sentinel_v2">Manna Elite v1.2 Only</option>
                  <option value="manna_snd">Manna SnD Only</option>
                </select>
              </div>

              <div>
                <label className="ums-field-label" htmlFor="ct-max-signals">Max Signals Viewable</label>
                <select
                  id="ct-max-signals"
                  className="ums-select"
                  value={ctMaxSignals}
                  onChange={e => setCtMaxSignals(Number(e.target.value))}
                >
                  <option value={1}>1 Live Signal</option>
                  <option value={3}>3 Live Signals</option>
                  <option value={6}>6 Live Signals</option>
                  <option value={999}>Unlimited Live Signals</option>
                </select>
              </div>

              <div>
                <span className="ums-field-label">Position Calculator Access</span>
                <button
                  type="button"
                  onClick={() => setCtAllowCalculators(!ctAllowCalculators)}
                  className={`${ctAllowCalculators ? 'ums-btn-success' : 'ums-btn-danger'} ums-btn-full`}
                  aria-pressed={ctAllowCalculators}
                >
                  {ctAllowCalculators ? 'Calculators & Tools Enabled' : 'Calculators Disabled'}
                </button>
              </div>
            </div>

            {/* TARGET ASSIGNMENT SELECTION */}
            <div className="ums-target-box">
              <span className="ums-field-label">Target Assignment (Individual User, Cohort Group, or Tag)</span>

              <div className="ums-radio-group">
                <label className="ums-radio-label">
                  <input type="radio" name="ctTarget" checked={ctTargetType === 'individual'} onChange={() => setCtTargetType('individual')} />
                  <span>Specific Individual User(s)</span>
                </label>
                <label className="ums-radio-label">
                  <input type="radio" name="ctTarget" checked={ctTargetType === 'group'} onChange={() => setCtTargetType('group')} />
                  <span>Entire Cohort Group</span>
                </label>
                <label className="ums-radio-label">
                  <input type="radio" name="ctTarget" checked={ctTargetType === 'tag'} onChange={() => setCtTargetType('tag')} />
                  <span>Tagged User Group</span>
                </label>
              </div>

              {ctTargetType === 'individual' && (
                <div>
                  <label className="ums-helper-text" htmlFor="ct-user-select" style={{ display: 'block', marginBottom: '6px' }}>
                    Select User(s) from directory (Hold Ctrl/Cmd to select multiple):
                  </label>
                  <select
                    id="ct-user-select"
                    multiple
                    className="ums-select-multi"
                    value={ctSelectedUserIds}
                    onChange={e => {
                      const opts = Array.from(e.target.selectedOptions).map(o => o.value);
                      setCtSelectedUserIds(opts);
                    }}
                  >
                    {users.map(u => (
                      <option key={u.id} value={u.id}>
                        {u.name} ({u.email}) — Tier: {u.tier}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {ctTargetType === 'group' && (
                <div>
                  <label className="ums-helper-text" htmlFor="ct-group-select" style={{ display: 'block', marginBottom: '6px' }}>
                    Select Cohort Group:
                  </label>
                  <select
                    id="ct-group-select"
                    className="ums-select"
                    value={ctSelectedGroupId}
                    onChange={e => setCtSelectedGroupId(e.target.value)}
                  >
                    <option value="">Select a Group...</option>
                    {groups.map(g => (
                      <option key={g.id} value={g.id}>
                        {g.name} ({g.memberCount || 0} members)
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {ctTargetType === 'tag' && (
                <div>
                  <label className="ums-helper-text" htmlFor="ct-tag-select" style={{ display: 'block', marginBottom: '6px' }}>
                    Select Tagged Group:
                  </label>
                  <select
                    id="ct-tag-select"
                    className="ums-select"
                    value={ctSelectedTagId}
                    onChange={e => setCtSelectedTagId(e.target.value)}
                  >
                    <option value="">Select a Tag...</option>
                    {tags.map(t => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* ACTION BUTTONS */}
            <div className="ums-trial-actions">
              <button
                type="button"
                className="ums-btn-gold-outline"
                onClick={handleOpenTrialCouponPrompt}
              >
                Generate Custom Coupon from Config
              </button>
              <button
                type="button"
                className="ums-btn-primary"
                onClick={handleAssignCustomTrial}
                disabled={assigningTrial}
              >
                {assigningTrial ? 'Assigning Trial...' : 'Assign Custom Trial Now'}
              </button>
            </div>

            {/* Inline Coupon Code Prompt (Replaces Blocking window.prompt) */}
            {showTrialCouponPrompt && (
              <form onSubmit={handleCreateCouponFromTrial} className="ums-inline-coupon-bar">
                <label className="ums-field-label" htmlFor="ums-trial-coupon-code">
                  New Coupon Code for This Custom Trial ({ctDays || 14}d · {ctTier})
                </label>
                <div className="ums-inline-coupon-row">
                  <input
                    id="ums-trial-coupon-code"
                    type="text"
                    className="ums-input"
                    value={trialCouponCodeInput}
                    onChange={e => setTrialCouponCodeInput(e.target.value)}
                    placeholder="e.g. VIPCO14"
                    autoFocus
                  />
                  <button type="submit" className="ums-btn-primary" disabled={creatingTrialCoupon}>
                    {creatingTrialCoupon ? 'Creating...' : 'Confirm & Create Coupon'}
                  </button>
                  <button
                    type="button"
                    className="ums-btn-secondary"
                    onClick={() => setShowTrialCouponPrompt(false)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* Subscriptions Quick Table */}
          <div className="ums-table-wrapper">
            <table className="ums-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Current State</th>
                  <th>Subscription End Date</th>
                  <th>Pause / Auto-Resume Info</th>
                  <th className="ums-col-actions">Quick Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map(u => (
                  <tr key={u.id}>
                    <td>
                      <div className="ums-user-name">{u.name}</div>
                      <div className="ums-user-email">{u.email}</div>
                    </td>
                    <td>
                      <span className={`status-pill ${u.status}`}>{formatStatusLabel(u.status)}</span>
                    </td>
                    <td className="ums-num">
                      {u.subscriptionEnd ? new Date(u.subscriptionEnd).toLocaleDateString() : 'Custom Date'}
                    </td>
                    <td>
                      {u.status === 'paused' ? (
                        <div className="ums-paused-sub ums-num">
                          Paused on {u.pauseStartDate ? new Date(u.pauseStartDate).toLocaleDateString() : 'Now'}
                          <div>Auto-Resume: {u.pauseResumeDate ? new Date(u.pauseResumeDate).toLocaleDateString() : 'Manual'}</div>
                        </div>
                      ) : (
                        <span className="ums-helper-text">Not paused</span>
                      )}
                    </td>
                    <td className="ums-col-actions">
                      <div className="ums-row-actions">
                        {u.status === 'paused' ? (
                          <button type="button" className="ums-btn-success ums-btn-sm" onClick={() => handleResumeUser(u.id)}>Resume Now</button>
                        ) : (
                          <button type="button" className="ums-btn-warn ums-btn-sm" onClick={() => handlePauseUser(u.id)}>Pause Access</button>
                        )}
                        <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => handleExtendTrial(u.id, 7)}>+7d Trial</button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: COUPONS ENGINE */}
      {activeTab === 'coupons' && (
        <div className="ums-section-stack">
          <div className="ums-section-header">
            <h3 className="ums-section-title">System Coupon Codes &amp; Vouchers</h3>
            <div className="ums-bulk-actions">
              <button
                type="button"
                className="ums-btn-secondary"
                onClick={fetchCouponsSlice}
                disabled={tabLoading.coupons}
              >
                <ConsoleIcon name="refresh" size={14} />
                <span>{tabLoading.coupons ? 'Loading...' : 'Refresh Coupons'}</span>
              </button>
              <button type="button" className="ums-btn-primary" onClick={() => setShowCouponModal(true)}>
                + Create New Coupon
              </button>
            </div>
          </div>

          {tabLoading.coupons && !loadedTabs.coupons ? (
            <div className="ums-helper-text">Loading coupons...</div>
          ) : (
            <div className="ums-coupons-grid">
              {coupons.map(coupon => (
                <div key={coupon.id} className="ums-coupon-card">
                  <div className="ums-coupon-header">
                    <span className="ums-coupon-code">{coupon.code}</span>
                    <span className={`status-pill ${coupon.status}`}>{formatStatusLabel(coupon.status)}</span>
                  </div>
                  <div className="ums-coupon-detail">
                    Type: <strong>{coupon.discountType.replace(/_/g, ' ')}</strong> (<span className="ums-num">{coupon.discountValue}{coupon.discountType === 'percentage' ? '%' : ' off'}</span>)
                  </div>
                  <div className="ums-coupon-meta ums-num">
                    Redemptions: {coupon.currentRedemptions} / {coupon.maxRedemptions}
                  </div>
                  <div className="ums-coupon-meta">
                    Tiers: {coupon.applicableTiers}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: TAGS & COHORTS */}
      {activeTab === 'tags_groups' && (
        <div className="ums-tags-groups-grid">
          {/* Tags Box */}
          <div className="ums-list-card">
            <div className="ums-list-card-header">
              <h4>Dynamic User Tags</h4>
              <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => setShowTagModal(true)}>
                + New Tag
              </button>
            </div>
            <div className="ums-list-items">
              {tags.map(tag => (
                <div key={tag.id} className="ums-list-row">
                  <div>
                    <span className="tag-badge" style={{ background: tag.color }}>{tag.name}</span>
                    {tag.description && <span className="ums-group-desc" style={{ marginLeft: '0.45rem' }}>{tag.description}</span>}
                  </div>
                  <button
                    type="button"
                    className="ums-btn-gold-outline ums-btn-sm"
                    onClick={() => {
                      setCtTargetType('tag');
                      setCtSelectedTagId(tag.id);
                      setActiveTab('subscriptions');
                    }}
                  >
                    Assign Trial
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Cohort Groups Box */}
          <div className="ums-list-card">
            <div className="ums-list-card-header">
              <h4>Cohort User Groups</h4>
              <button type="button" className="ums-btn-secondary ums-btn-sm" onClick={() => setShowGroupModal(true)}>
                + New Cohort Group
              </button>
            </div>
            <div className="ums-list-items">
              {groups.map(group => (
                <div key={group.id} className="ums-list-row">
                  <div>
                    <div className="ums-group-name">{group.name}</div>
                    {group.description && <div className="ums-group-desc">{group.description}</div>}
                  </div>
                  <div className="ums-bulk-actions">
                    <span className="ums-member-count">{group.memberCount || 0} members</span>
                    <button
                      type="button"
                      className="ums-btn-gold-outline ums-btn-sm"
                      onClick={() => {
                        setCtTargetType('group');
                        setCtSelectedGroupId(group.id);
                        setActiveTab('subscriptions');
                      }}
                    >
                      Assign Trial
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: NOTIFICATION HUB */}
      {activeTab === 'notifications' && (
        <div className="ums-section-stack">
          <div className="ums-section-header">
            <h3 className="ums-section-title">Automated Notifications &amp; Announcements</h3>
            <div className="ums-bulk-actions">
              <button
                type="button"
                className="ums-btn-secondary"
                onClick={fetchNotificationsSlice}
                disabled={tabLoading.notifications}
              >
                <ConsoleIcon name="refresh" size={14} />
                <span>{tabLoading.notifications ? 'Loading...' : 'Refresh Logs'}</span>
              </button>
              <button type="button" className="ums-btn-primary" onClick={() => setShowBroadcastModal(true)}>
                Send Broadcast Announcement
              </button>
            </div>
          </div>

          <div className="ums-list-card">
            <div className="ums-list-card-header">
              <h4>Notification Dispatch Log</h4>
            </div>
            <div className="ums-list-items">
              {tabLoading.notifications && !loadedTabs.notifications ? (
                <div className="ums-helper-text">Loading notification logs...</div>
              ) : notifications.length === 0 ? (
                <div className="ums-helper-text">No notifications dispatched yet.</div>
              ) : (
                notifications.map(n => (
                  <div key={n.id} className="ums-notif-item">
                    <div className="ums-notif-top">
                      <span className="ums-notif-title">
                        <span className="ums-notif-dot" aria-hidden="true" />
                        <span>{n.title}</span>
                      </span>
                      <span className="ums-notif-time">{new Date(n.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <p className="ums-notif-msg">{n.message}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 6: AUDIT LOGS */}
      {activeTab === 'audit_logs' && (
        <div className="ums-section-stack">
          <div className="ums-section-header">
            <h3 className="ums-section-title">System Admin Audit Trail</h3>
            <button
              type="button"
              className="ums-btn-secondary"
              onClick={fetchAuditLogsSlice}
              disabled={tabLoading.auditLogs}
            >
              <ConsoleIcon name="refresh" size={14} />
              <span>{tabLoading.auditLogs ? 'Loading...' : 'Refresh Audit Trail'}</span>
            </button>
          </div>
          <div className="ums-list-items">
            {tabLoading.auditLogs && !loadedTabs.auditLogs ? (
              <div className="ums-helper-text">Loading audit logs...</div>
            ) : auditLogs.length === 0 ? (
              <div className="ums-helper-text">No audit entries recorded yet.</div>
            ) : (
              auditLogs.map(log => (
                <div key={log.id} className="audit-log-item">
                  <div className="ums-audit-top">
                    <span className="ums-audit-action">{log.action}</span>
                    <span className="ums-notif-time">{new Date(log.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="ums-audit-meta">
                    Executed by: <strong>{log.adminEmail}</strong> ({log.adminRole})
                  </div>
                  {log.detailsJson && (
                    <pre className="ums-audit-pre">{log.detailsJson}</pre>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* MODAL: ADD USER */}
      {showAddUserModal && (
        <div
          className="ums-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget) setShowAddUserModal(false); }}
        >
          <div className="ums-modal-card">
            <div className="ums-modal-header">
              <h3>Provision New Trader Account</h3>
              <button type="button" className="ums-modal-close" aria-label="Close modal" onClick={() => setShowAddUserModal(false)}>
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>
            <form onSubmit={handleAddUser} className="ums-modal-body">
              <div className="ums-form-group">
                <label htmlFor="ums-new-name">Full Name</label>
                <input id="ums-new-name" type="text" required value={newUserForm.name} onChange={e => setNewUserForm({ ...newUserForm, name: e.target.value })} />
              </div>
              <div className="ums-form-group">
                <label htmlFor="ums-new-email">Email Address</label>
                <input id="ums-new-email" type="email" required value={newUserForm.email} onChange={e => setNewUserForm({ ...newUserForm, email: e.target.value })} />
              </div>
              <div className="ums-form-row">
                <div className="ums-form-group">
                  <label htmlFor="ums-new-role">Role</label>
                  <select id="ums-new-role" value={newUserForm.role} onChange={e => setNewUserForm({ ...newUserForm, role: e.target.value as any })}>
                    <option value="trader">Trader</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
                <div className="ums-form-group">
                  <label htmlFor="ums-new-tier">Tier</label>
                  <select id="ums-new-tier" value={newUserForm.tier} onChange={e => setNewUserForm({ ...newUserForm, tier: e.target.value })}>
                    <option value="futures_forex">Futures &amp; Forex</option>
                    <option value="forex_only">Forex Only</option>
                    <option value="free">Free</option>
                  </select>
                </div>
              </div>
              <div className="ums-form-group">
                <label className="ums-checkbox-label">
                  <input type="checkbox" checked={newUserForm.isTrial} onChange={e => setNewUserForm({ ...newUserForm, isTrial: e.target.checked })} />
                  <span>Issue 21-Day VIP Trial Pass</span>
                </label>
              </div>
              <button type="submit" className="ums-btn-primary">Create User Profile</button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CREATE COUPON */}
      {showCouponModal && (
        <div
          className="ums-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget) setShowCouponModal(false); }}
        >
          <div className="ums-modal-card">
            <div className="ums-modal-header">
              <h3>Create Coupon Code</h3>
              <button type="button" className="ums-modal-close" aria-label="Close modal" onClick={() => setShowCouponModal(false)}>
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateCoupon} className="ums-modal-body">
              <div className="ums-form-group">
                <label htmlFor="ums-coupon-code-input">Coupon Code</label>
                <input id="ums-coupon-code-input" type="text" required placeholder="e.g. SUMMER50" value={newCouponForm.code} onChange={e => setNewCouponForm({ ...newCouponForm, code: e.target.value })} />
              </div>
              <div className="ums-form-row">
                <div className="ums-form-group">
                  <label htmlFor="ums-coupon-type">Discount Type</label>
                  <select id="ums-coupon-type" value={newCouponForm.discountType} onChange={e => setNewCouponForm({ ...newCouponForm, discountType: e.target.value as any })}>
                    <option value="percentage">Percentage (%)</option>
                    <option value="fixed_amount">Fixed Amount ($)</option>
                    <option value="trial_extension">Trial Extension (Days)</option>
                  </select>
                </div>
                <div className="ums-form-group">
                  <label htmlFor="ums-coupon-val">Discount Value</label>
                  <input id="ums-coupon-val" type="number" required value={newCouponForm.discountValue} onChange={e => setNewCouponForm({ ...newCouponForm, discountValue: Number(e.target.value) })} />
                </div>
              </div>
              <div className="ums-form-group">
                <label htmlFor="ums-coupon-max">Max Redemptions</label>
                <input id="ums-coupon-max" type="number" value={newCouponForm.maxRedemptions} onChange={e => setNewCouponForm({ ...newCouponForm, maxRedemptions: Number(e.target.value) })} />
              </div>
              <button type="submit" className="ums-btn-primary">Generate Coupon Code</button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CREATE TAG */}
      {showTagModal && (
        <div
          className="ums-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget) setShowTagModal(false); }}
        >
          <div className="ums-modal-card">
            <div className="ums-modal-header">
              <h3>Create Dynamic Tag</h3>
              <button type="button" className="ums-modal-close" aria-label="Close modal" onClick={() => setShowTagModal(false)}>
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateTag} className="ums-modal-body">
              <div className="ums-form-group">
                <label htmlFor="ums-tag-name">Tag Name</label>
                <input id="ums-tag-name" type="text" required placeholder="e.g. High Volume Trader" value={newTagForm.name} onChange={e => setNewTagForm({ ...newTagForm, name: e.target.value })} />
              </div>
              <div className="ums-form-group">
                <label htmlFor="ums-tag-color">Color</label>
                <input id="ums-tag-color" type="color" value={newTagForm.color} onChange={e => setNewTagForm({ ...newTagForm, color: e.target.value })} />
              </div>
              <button type="submit" className="ums-btn-primary">Save Tag</button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: CREATE COHORT GROUP */}
      {showGroupModal && (
        <div
          className="ums-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget) setShowGroupModal(false); }}
        >
          <div className="ums-modal-card">
            <div className="ums-modal-header">
              <h3>Create Cohort Group</h3>
              <button type="button" className="ums-modal-close" aria-label="Close modal" onClick={() => setShowGroupModal(false)}>
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>
            <form onSubmit={handleCreateGroup} className="ums-modal-body">
              <div className="ums-form-group">
                <label htmlFor="ums-group-name">Cohort Group Name</label>
                <input id="ums-group-name" type="text" required placeholder="e.g. Q3 Mastery Cohort" value={newGroupForm.name} onChange={e => setNewGroupForm({ ...newGroupForm, name: e.target.value })} />
              </div>
              <div className="ums-form-group">
                <label htmlFor="ums-group-desc">Description</label>
                <input id="ums-group-desc" type="text" placeholder="Cohort details..." value={newGroupForm.description} onChange={e => setNewGroupForm({ ...newGroupForm, description: e.target.value })} />
              </div>
              <button type="submit" className="ums-btn-primary">Save Cohort Group</button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: BROADCAST ANNOUNCEMENT */}
      {showBroadcastModal && (
        <div
          className="ums-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget) setShowBroadcastModal(false); }}
        >
          <div className="ums-modal-card">
            <div className="ums-modal-header">
              <h3>Broadcast Announcement Notification</h3>
              <button type="button" className="ums-modal-close" aria-label="Close modal" onClick={() => setShowBroadcastModal(false)}>
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>
            <form onSubmit={handleBroadcastNotification} className="ums-modal-body">
              <div className="ums-form-group">
                <label htmlFor="ums-broadcast-target">Target Audience</label>
                <select id="ums-broadcast-target" value={broadcastForm.targetType} onChange={e => setBroadcastForm({ ...broadcastForm, targetType: e.target.value })}>
                  <option value="all">All Active Users</option>
                  <option value="tag">Specific Tag Group</option>
                  <option value="group">Specific Cohort Group</option>
                </select>
              </div>
              <div className="ums-form-group">
                <label htmlFor="ums-broadcast-title">Announcement Title</label>
                <input id="ums-broadcast-title" type="text" required placeholder="e.g. New Killzone Strategy Activated" value={broadcastForm.title} onChange={e => setBroadcastForm({ ...broadcastForm, title: e.target.value })} />
              </div>
              <div className="ums-form-group">
                <label htmlFor="ums-broadcast-msg">Message Content</label>
                <textarea id="ums-broadcast-msg" rows={4} required placeholder="Write message..." value={broadcastForm.message} onChange={e => setBroadcastForm({ ...broadcastForm, message: e.target.value })} />
              </div>
              <button type="submit" className="ums-btn-primary">Dispatch Broadcast</button>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: EXPORT USERS & EMAIL LISTS */}
      {showExportModal && (
        <div
          className="ums-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={e => { if (e.target === e.currentTarget) setShowExportModal(false); }}
        >
          <div className="ums-modal-card ums-export-modal-card">
            <div className="ums-modal-header">
              <div>
                <h3>Export User Directory &amp; Email Lists</h3>
                <p className="ums-modal-subtitle">
                  Export full account details, subscription metrics, trading preferences, and marketing email lists.
                </p>
              </div>
              <button type="button" className="ums-modal-close" aria-label="Close modal" onClick={() => setShowExportModal(false)}>
                <ConsoleIcon name="x" size={16} />
              </button>
            </div>

            <div className="ums-modal-body">
              {/* Export Scope Selector */}
              <div className="ums-export-scope-bar">
                <span className="ums-export-scope-label">Target Scope</span>
                <div className="ums-scope-chips">
                  <button
                    type="button"
                    className={`ums-scope-chip ${exportScope === 'all' ? 'active' : ''}`}
                    onClick={() => setExportScope('all')}
                  >
                    Entire User Base ({users.length})
                  </button>
                  <button
                    type="button"
                    className={`ums-scope-chip ${exportScope === 'filtered' ? 'active' : ''}`}
                    onClick={() => setExportScope('filtered')}
                  >
                    Filtered View ({filteredUsers.length})
                  </button>
                  {selectedUserIds.length > 0 && (
                    <button
                      type="button"
                      className={`ums-scope-chip ${exportScope === 'selected' ? 'active' : ''}`}
                      onClick={() => setExportScope('selected')}
                    >
                      Selected Accounts ({selectedUserIds.length})
                    </button>
                  )}
                </div>
              </div>

              {/* Export Tabs */}
              <div className="ums-export-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={exportModalTab === 'full_csv'}
                  className={`ums-export-tab-btn ${exportModalTab === 'full_csv' ? 'active' : ''}`}
                  onClick={() => setExportModalTab('full_csv')}
                >
                  Master Full CSV (41 Fields)
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={exportModalTab === 'campaign_csv'}
                  className={`ums-export-tab-btn ${exportModalTab === 'campaign_csv' ? 'active' : ''}`}
                  onClick={() => setExportModalTab('campaign_csv')}
                >
                  CRM &amp; Email Campaign CSV
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={exportModalTab === 'email_list'}
                  className={`ums-export-tab-btn ${exportModalTab === 'email_list' ? 'active' : ''}`}
                  onClick={() => setExportModalTab('email_list')}
                >
                  Quick Copy Email List
                </button>
              </div>

              {/* TAB 1: MASTER FULL CSV */}
              {exportModalTab === 'full_csv' && (
                <div className="ums-export-content-pane">
                  <div className="ums-export-info-box">
                    <h4>Complete Institutional CSV Export</h4>
                    <p>
                      Exports a full spreadsheet containing <strong>41 data points</strong> per account: Account ID, Full Name, Email, Role, Account Status, Password Setup Status, Created At, Last Active, Tier, Market Access, Subscription Status, Dates, Days Remaining, Billing Cycle, Auto Renew, Pause Details, Trial Lifecycle, Custom Strategy Allocations, Max Signals, Calculators, Preferred Market, Risk Limit, Signals Viewed, Watchlist Count, Demo Trades Tagged, Coupons Redeemed, Open Tickets, Tags, Groups, and Holding Zone Status.
                    </p>
                  </div>

                  <div className="ums-export-metrics-preview">
                    <div className="ums-preview-item">
                      <span className="label">Export Scope</span>
                      <span className="val">{exportScope.toUpperCase()}</span>
                    </div>
                    <div className="ums-preview-item">
                      <span className="label">Total Records</span>
                      <span className="val is-gold">{getTargetUsersForExport().length}</span>
                    </div>
                    <div className="ums-preview-item">
                      <span className="label">Total Columns</span>
                      <span className="val is-vault">41</span>
                    </div>
                    <div className="ums-preview-item">
                      <span className="label">Encoding</span>
                      <span className="val">UTF-8 BOM</span>
                    </div>
                  </div>

                  <div className="ums-export-actions">
                    <button
                      type="button"
                      className="ums-btn-primary"
                      onClick={() => handleClientCsvDownload('full')}
                    >
                      Download Full CSV ({getTargetUsersForExport().length})
                    </button>
                    <button
                      type="button"
                      className="ums-btn-secondary"
                      onClick={() => handleServerCsvDownload('full')}
                      title="Download via backend server stream"
                    >
                      Server Stream CSV
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 2: EMAIL CAMPAIGN CSV */}
              {exportModalTab === 'campaign_csv' && (
                <div className="ums-export-content-pane">
                  <div className="ums-export-info-box is-emerald">
                    <h4>Marketing &amp; CRM Import CSV</h4>
                    <p>
                      Clean, standardized CSV tailored for uploading straight into <strong>Mailchimp, ConvertKit, Klaviyo, Brevo, SendGrid, Beehiiv, or Google Sheets</strong>. Includes: Email Address, Full Name, Role, Account Status, Tier, Subscription Status, Trial Status, Trial Days Remaining, Tags, Groups, Preferred Market, Created At, and Last Active.
                    </p>
                  </div>

                  <div className="ums-export-metrics-preview">
                    <div className="ums-preview-item">
                      <span className="label">Export Scope</span>
                      <span className="val">{exportScope.toUpperCase()}</span>
                    </div>
                    <div className="ums-preview-item">
                      <span className="label">Total Email Rows</span>
                      <span className="val is-emerald">{getTargetUsersForExport().length}</span>
                    </div>
                    <div className="ums-preview-item">
                      <span className="label">Columns</span>
                      <span className="val">13 CRM Fields</span>
                    </div>
                  </div>

                  <div className="ums-export-actions">
                    <button
                      type="button"
                      className="ums-btn-success"
                      onClick={() => handleClientCsvDownload('email_campaign')}
                    >
                      Download Campaign CSV ({getTargetUsersForExport().length})
                    </button>
                    <button
                      type="button"
                      className="ums-btn-secondary"
                      onClick={() => handleServerCsvDownload('email_campaign')}
                    >
                      Server Stream CSV
                    </button>
                  </div>
                </div>
              )}

              {/* TAB 3: QUICK COPY EMAIL LIST */}
              {exportModalTab === 'email_list' && (
                <div className="ums-export-content-pane">
                  <div className="ums-email-controls">
                    <div className="ums-email-control-group">
                      <label htmlFor="ums-cohort-select">Filter Cohort:</label>
                      <select
                        id="ums-cohort-select"
                        className="ums-filter-select"
                        value={emailListCohort}
                        onChange={e => setEmailListCohort(e.target.value as any)}
                      >
                        <option value="all">All Registered Accounts ({users.length})</option>
                        <option value="active">Active Paid Subscribers ({users.filter(u => u.status === 'active' && !u.isTrial).length})</option>
                        <option value="trials">Active VIP Trialists ({users.filter(u => u.isTrial && !u.trialExpired).length})</option>
                        <option value="expired">Expired / Lapsed Traders ({users.filter(u => u.status === 'expired' || u.trialExpired || ((u as any).daysRemaining !== undefined && (u as any).daysRemaining <= 0)).length})</option>
                        <option value="forex">Forex Traders ({users.filter(u => u.preferredMarket === 'Forex' || u.tier === 'forex_only').length})</option>
                        <option value="futures">Futures Traders ({users.filter(u => u.preferredMarket === 'Futures' || u.tier === 'futures_forex').length})</option>
                      </select>
                    </div>

                    <div className="ums-email-control-group">
                      <span>Separator:</span>
                      <div className="ums-sep-toggle">
                        <button
                          type="button"
                          className={emailListSeparator === 'newline' ? 'active' : ''}
                          onClick={() => setEmailListSeparator('newline')}
                        >
                          New Line
                        </button>
                        <button
                          type="button"
                          className={emailListSeparator === 'comma' ? 'active' : ''}
                          onClick={() => setEmailListSeparator('comma')}
                        >
                          Comma (, )
                        </button>
                        <button
                          type="button"
                          className={emailListSeparator === 'semicolon' ? 'active' : ''}
                          onClick={() => setEmailListSeparator('semicolon')}
                        >
                          Semicolon (; )
                        </button>
                      </div>
                    </div>
                  </div>

                  <div>
                    <div className="ums-email-preview-header">
                      <span className="ums-num">Preview ({getCohortEmailList().length} unique emails)</span>
                      <span>Ready to copy into Mailchimp, SendGrid, or Email Bcc</span>
                    </div>
                    <textarea
                      readOnly
                      rows={7}
                      className="ums-email-preview-box"
                      value={getCohortEmailList().join(emailListSeparator === 'newline' ? '\n' : emailListSeparator === 'comma' ? ', ' : '; ')}
                      placeholder="No emails found for this cohort filter..."
                    />
                  </div>

                  <div className="ums-export-actions">
                    <button
                      type="button"
                      className="ums-btn-primary"
                      onClick={handleCopyEmailList}
                    >
                      {copiedSuccess ? 'Copied to Clipboard' : `Copy ${getCohortEmailList().length} Emails to Clipboard`}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default UserManagementSystem;
