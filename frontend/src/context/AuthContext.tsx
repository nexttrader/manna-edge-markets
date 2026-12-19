import React, { createContext, useContext, useState, useEffect } from 'react';
import { API_BASE } from '../config';

export type RoleViewMode = 'trader' | 'admin' | 'super_admin';

export interface User {
  id: string;
  name: string;
  email: string;
  role: RoleViewMode;
  status?: 'active' | 'inactive' | 'suspended' | 'paused' | 'pending_deletion' | 'expired';
  tier?: 'free' | 'forex_only' | 'futures_forex';
  marketAccess?: 'all' | 'futures' | 'forex';
  mustChangePassword?: boolean;
  isTrial?: boolean;
  trialExpiresAt?: string;
  trialDaysRemaining?: number;
  trialExpired?: boolean;
  lastActive?: string;
  membershipTier?: 'trial_7day' | 'premium' | 'vip' | string;
  membershipSource?: string;
  accessExpiresAt?: string;
  billingRenewalAt?: string;
  graceExpiresAt?: string;
  revokedReason?: string;
  customFeatures?: {
    maxSignals?: number;
    strategyAccess?: string;
    allowCalculators?: boolean;
    trialName?: string;
  };
}

export interface LoginMeta {
  token?: string;
  status?: User['status'];
  membershipTier?: string;
  membershipSource?: string;
  accessExpiresAt?: string;
  billingRenewalAt?: string;
  graceExpiresAt?: string;
  revokedReason?: string;
}

interface AuthContextType {
  user: User | null;
  token: string | null;
  originalAdmin: User | null;
  isImpersonating: boolean;
  actualRole: RoleViewMode;
  isRealSuperAdmin: boolean;
  viewRole: RoleViewMode;
  effectiveRole: RoleViewMode;
  setViewRole: (role: RoleViewMode) => void;
  login: (
    email: string,
    role?: 'trader' | 'admin' | 'super_admin',
    name?: string,
    tier?: 'free' | 'forex_only' | 'futures_forex' | string,
    mustChangePassword?: boolean,
    isTrial?: boolean,
    trialDaysRemaining?: number,
    trialExpired?: boolean,
    trialExpiresAt?: string,
    customFeatures?: any,
    meta?: LoginMeta
  ) => void;
  logout: () => void;
  refreshProfile: () => Promise<void>;
  elevateToSuperAdmin: () => void;
  impersonateUser: (targetUser: User) => void;
  stopImpersonating: () => void;
  updateMustChangePassword: (val: boolean) => void;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(() => {
    try {
      if (typeof window !== 'undefined') {
        const searchParams = new URLSearchParams(window.location.search);
        if (searchParams.get('demo') === 'true' || searchParams.get('demo') === 'client') {
          return {
            id: 'usr_client_demo',
            name: 'Institutional Client (Demo)',
            email: 'client@mannaedge.com',
            role: 'trader',
            tier: 'futures_forex',
            marketAccess: 'all',
            mustChangePassword: false,
            isTrial: true,
            trialDaysRemaining: 14,
            trialExpired: false,
            trialExpiresAt: '2026-10-02T09:54:46.391Z'
          };
        }
      }
      const saved = localStorage.getItem('manna_user');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const [token, setToken] = useState<string | null>(() => {
    try {
      return localStorage.getItem('manna_token');
    } catch {
      return null;
    }
  });

  const [originalAdmin, setOriginalAdmin] = useState<User | null>(() => {
    try {
      const saved = localStorage.getItem('manna_admin_backup');
      return saved ? JSON.parse(saved) : null;
    } catch {
      return null;
    }
  });

  const isImpersonating = !!originalAdmin;
  const actualRole: RoleViewMode = (user?.role === 'super_admin' || originalAdmin?.role === 'super_admin')
    ? 'super_admin'
    : (user?.role || 'trader');
  const isRealSuperAdmin = actualRole === 'super_admin';

  const VIEW_ROLE_KEY = 'manna_super_admin_view_role';
  const [viewRole, setViewRoleState] = useState<RoleViewMode>(() => {
    try {
      const saved = localStorage.getItem(VIEW_ROLE_KEY);
      if (saved === 'super_admin' || saved === 'admin' || saved === 'trader') {
        return saved;
      }
    } catch {}
    return 'super_admin';
  });

  const setViewRole = (nextRole: RoleViewMode) => {
    if (!isRealSuperAdmin || isImpersonating) return;
    setViewRoleState(nextRole);
    try {
      localStorage.setItem(VIEW_ROLE_KEY, nextRole);
    } catch {}
  };

  const effectiveRole: RoleViewMode = isImpersonating
    ? (user?.role || 'trader')
    : isRealSuperAdmin
      ? viewRole
      : (user?.role || 'trader');

  useEffect(() => {
    if (user) {
      localStorage.setItem('manna_user', JSON.stringify(user));
    } else {
      localStorage.removeItem('manna_user');
    }
  }, [user]);

  useEffect(() => {
    if (originalAdmin) {
      localStorage.setItem('manna_admin_backup', JSON.stringify(originalAdmin));
    } else {
      localStorage.removeItem('manna_admin_backup');
    }
  }, [originalAdmin]);

  useEffect(() => {
    try {
      if (token) {
        localStorage.setItem('manna_token', token);
      } else {
        localStorage.removeItem('manna_token');
      }
    } catch {}
  }, [token]);

  const login = (
    email: string,
    role: 'trader' | 'admin' | 'super_admin' = 'trader',
    name?: string,
    tier: 'free' | 'forex_only' | 'futures_forex' | string = 'futures_forex',
    mustChangePassword: boolean = false,
    isTrial: boolean = false,
    trialDaysRemaining?: number,
    trialExpired: boolean = false,
    trialExpiresAt?: string,
    customFeatures?: any,
    meta?: LoginMeta
  ) => {
    const defaultName = role === 'super_admin' ? 'Super Administrator (Master)' : role === 'admin' ? 'System Administrator' : 'Institutional Trader';
    const newUser: User = {
      id: `usr_${Date.now()}`,
      name: name || defaultName,
      email,
      role,
      status: meta?.status || 'active',
      tier: (role === 'admin' || role === 'super_admin') ? 'futures_forex' : tier as any,
      marketAccess: tier === 'forex_only' ? 'forex' : 'all',
      mustChangePassword,
      isTrial,
      trialDaysRemaining,
      trialExpired,
      trialExpiresAt: trialExpiresAt || meta?.accessExpiresAt,
      membershipTier: meta?.membershipTier,
      membershipSource: meta?.membershipSource,
      accessExpiresAt: meta?.accessExpiresAt,
      billingRenewalAt: meta?.billingRenewalAt,
      graceExpiresAt: meta?.graceExpiresAt,
      revokedReason: meta?.revokedReason,
      customFeatures
    };
    setOriginalAdmin(null);
    if (meta?.token !== undefined) {
      setToken(meta.token || null);
    }
    setUser(newUser);
  };

  const updateMustChangePassword = (val: boolean) => {
    if (user) {
      const updated = { ...user, mustChangePassword: val };
      setUser(updated);
      localStorage.setItem('manna_user', JSON.stringify(updated));
    }
  };

  const refreshProfile = async () => {
    if (!user || isImpersonating || user.email === 'client@mannaedge.com') return;
    try {
      const headers: Record<string, string> = {};
      const currentToken = token || localStorage.getItem('manna_token');
      if (currentToken) {
        headers['Authorization'] = `Bearer ${currentToken}`;
      }
      const res = await fetch(`${API_BASE}/api/admin/auth/profile?email=${encodeURIComponent(user.email)}`, { headers });
      const data = await res.json();

      if (res.status === 401 && data?.code === 'SESSION_REVOKED') {
        setToken(null);
        localStorage.removeItem('manna_token');
        setUser(prev => {
          if (!prev) return null;
          const revoked: User = {
            ...prev,
            status: 'inactive',
            graceExpiresAt: undefined,
            revokedReason: data?.user?.revokedReason || 'session_revoked',
            membershipTier: data?.user?.membershipTier ?? prev.membershipTier,
            membershipSource: data?.user?.membershipSource ?? prev.membershipSource,
          };
          localStorage.setItem('manna_user', JSON.stringify(revoked));
          return revoked;
        });
        return;
      }

      if (data.success && data.user) {
        setUser(prev => {
          if (!prev) return null;
          const updated: User = {
            ...prev,
            name: data.user.name,
            role: data.user.role,
            status: data.user.status,
            tier: data.user.tier,
            marketAccess: data.user.marketAccess,
            mustChangePassword: data.user.mustChangePassword,
            isTrial: data.user.isTrial,
            trialExpiresAt: data.user.trialExpiresAt,
            trialDaysRemaining: data.user.trialDaysRemaining,
            trialExpired: data.user.trialExpired,
            membershipTier: data.user.membershipTier,
            membershipSource: data.user.membershipSource,
            accessExpiresAt: data.user.accessExpiresAt,
            billingRenewalAt: data.user.billingRenewalAt,
            graceExpiresAt: data.user.graceExpiresAt,
            revokedReason: data.user.revokedReason,
            customFeatures: data.user.customFeatures,
          };
          const unchanged =
            prev.name === updated.name &&
            prev.role === updated.role &&
            prev.status === updated.status &&
            prev.tier === updated.tier &&
            prev.marketAccess === updated.marketAccess &&
            prev.mustChangePassword === updated.mustChangePassword &&
            prev.isTrial === updated.isTrial &&
            prev.trialExpiresAt === updated.trialExpiresAt &&
            prev.trialDaysRemaining === updated.trialDaysRemaining &&
            prev.trialExpired === updated.trialExpired &&
            prev.membershipTier === updated.membershipTier &&
            prev.membershipSource === updated.membershipSource &&
            prev.accessExpiresAt === updated.accessExpiresAt &&
            prev.billingRenewalAt === updated.billingRenewalAt &&
            prev.graceExpiresAt === updated.graceExpiresAt &&
            prev.revokedReason === updated.revokedReason &&
            JSON.stringify(prev.customFeatures ?? null) === JSON.stringify(updated.customFeatures ?? null);

          if (unchanged) {
            return prev;
          }
          localStorage.setItem('manna_user', JSON.stringify(updated));
          return updated;
        });
      }
    } catch (err) {
      console.error('Failed to sync user profile:', err);
    }
  };

  useEffect(() => {
    if (!user || isImpersonating || user.email === 'client@mannaedge.com') return;

    refreshProfile();

    // Periodic membership sync (every 60s) to enforce 7-day trial & 24h grace cutoffs
    const pollInterval = setInterval(() => {
      refreshProfile();
    }, 60_000);

    // Real-time SSE listener for instant revoke / grace countdown / upgrade unlocks
    let es: EventSource | null = null;
    try {
      es = new EventSource(`${API_BASE}/api/events`);
      es.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          const targetEmail = String(msg?.payload?.email || '').trim().toLowerCase();
          if (!targetEmail || targetEmail !== user.email.trim().toLowerCase()) return;

          if (msg.type === 'session_revoked') {
            setToken(null);
            try { localStorage.removeItem('manna_token'); } catch {}
            setUser(prev => {
              if (!prev) return null;
              const revoked: User = {
                ...prev,
                status: 'inactive',
                graceExpiresAt: undefined,
                revokedReason: msg.payload?.reason || 'subscription_canceled',
              };
              try { localStorage.setItem('manna_user', JSON.stringify(revoked)); } catch {}
              return revoked;
            });
          } else if (msg.type === 'membership_updated') {
            refreshProfile();
          }
        } catch {}
      };
    } catch {}

    return () => {
      clearInterval(pollInterval);
      if (es) es.close();
    };
  }, [user?.email, isImpersonating]);

  const impersonateUser = (targetUser: User) => {
    if (user?.role === 'admin' || user?.role === 'super_admin' || originalAdmin?.role === 'admin' || originalAdmin?.role === 'super_admin') {
      const adminToBackup = originalAdmin || user;
      setOriginalAdmin(adminToBackup);
      setUser({
        ...targetUser,
        tier: targetUser.tier || 'futures_forex'
      });
    } else {
      console.warn('Impersonation denied: Only Admins and Super Admins can impersonate user accounts.');
    }
  };

  const stopImpersonating = () => {
    if (originalAdmin) {
      setUser(originalAdmin);
      setOriginalAdmin(null);
    }
  };

  const elevateToSuperAdmin = () => {
    if (user) {
      const superUser: User = {
        ...user,
        role: 'super_admin',
        tier: 'futures_forex'
      };
      setUser(superUser);
      setViewRoleState('super_admin');
      try { localStorage.setItem('manna_user', JSON.stringify(superUser)); localStorage.setItem(VIEW_ROLE_KEY, 'super_admin'); } catch {}
    } else {
      setViewRoleState('super_admin');
      try { localStorage.setItem(VIEW_ROLE_KEY, 'super_admin'); } catch {}
      login('superadmin@mannaedge.com', 'super_admin', 'Master Telemetry Admin', 'futures_forex');
    }
  };

  const logout = () => {
    setUser(null);
    setToken(null);
    setOriginalAdmin(null);
    setViewRoleState('super_admin');
    try {
      localStorage.removeItem('manna_user');
      localStorage.removeItem('manna_token');
      localStorage.removeItem('manna_original_admin');
      localStorage.removeItem('manna_passcode_unlocked');
      localStorage.removeItem(VIEW_ROLE_KEY);
      sessionStorage.clear();
    } catch {
      /* ignore */
    }
  };

  return (
    <AuthContext.Provider 
      value={{ 
        user,
        token,
        originalAdmin, 
        isImpersonating, 
        actualRole,
        isRealSuperAdmin,
        viewRole,
        effectiveRole,
        setViewRole,
        login, 
        logout,
        refreshProfile,
        elevateToSuperAdmin,
        impersonateUser, 
        stopImpersonating,
        updateMustChangePassword,
        isAuthenticated: !!user 
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
