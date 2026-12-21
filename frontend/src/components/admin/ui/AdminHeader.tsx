import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useEdgeFinderAccess } from '../../../hooks/useEdgeFinder';
import { useAuth } from '../../../context/AuthContext';
import { RoleViewSwitcher } from '../../RoleViewSwitcher';
import { ConsoleIcon, type ConsoleIconName } from './ConsoleIcons';

export interface AdminTabConfig {
  id: string;
  label: string;
  icon: ConsoleIconName;
  count?: number | string;
  alertCount?: number;
}

export interface AdminQuickShortcut {
  label: string;
  icon?: ConsoleIconName | 'calendar';
  active?: boolean;
  onClick: () => void;
  title?: string;
  tone?: 'emerald' | 'gold' | 'cyan' | 'vault';
}

export interface AdminHeaderProps {
  currentConsole: 'admin' | 'super_admin';
  userName?: string;
  userEmail?: string;
  isSuperAdminUser: boolean;
  tabs: AdminTabConfig[];
  activeTab: string;
  onSelectTab: (tabId: string) => void;
  onOpenCommandCenter: () => void;
  onLogout: () => void;
  quickShortcut?: AdminQuickShortcut;
  quickShortcuts?: AdminQuickShortcut[];
  twelveDataUsage?: {
    credits_left_today: number;
    plan_daily_limit: number;
    daily_usage: number;
    timestamp?: string;
  } | null;
  onRefreshTwelveData?: () => void;
  ctraderStatus?: {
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
  } | null;
  onOpenCtraderModal?: () => void;
}

export const AdminHeader: React.FC<AdminHeaderProps> = ({
  currentConsole,
  isSuperAdminUser,
  tabs,
  activeTab,
  onSelectTab,
  onOpenCommandCenter,
  onLogout,
  quickShortcut,
  quickShortcuts,
  twelveDataUsage,
  onRefreshTwelveData,
  ctraderStatus,
  onOpenCtraderModal,
}) => {
  const navigate = useNavigate();
  const { canAccessEdgeFinder } = useEdgeFinderAccess();
  const { effectiveRole } = useAuth();
  const showSuperAdminControls = isSuperAdminUser && effectiveRole === 'super_admin';
  const isVault = currentConsole === 'super_admin';

  // Wire Cmd+K / Ctrl+K globally to open the Command Center
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenCommandCenter();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onOpenCommandCenter]);

  const ctraderTone = !ctraderStatus
    ? ''
    : !ctraderStatus.connected
    ? 'is-error'
    : ctraderStatus.expiringSoon
    ? 'is-warn'
    : 'is-ok';

  return (
    <header className="console-header">
      <div className="console-header-inner">
        {/* Left: Back Navigation, Title & Console Switcher */}
        <div className="console-brand-section">
          <div className="console-back-links">
            <Link to="/dashboard" className="console-return-btn" title="Return to Trader Dashboard">
              <ConsoleIcon name="arrow-left" size={14} />
              <span>Trader Desk</span>
            </Link>
            {canAccessEdgeFinder && (
              <Link
                to="/edge-finder"
                className="console-return-btn is-gold"
                title="Open Manna EdgeFinder Pro"
              >
                <ConsoleIcon name="compass" size={14} />
                <span>EdgeFinder</span>
              </Link>
            )}
          </div>

          <span className="console-divider-v" aria-hidden="true" />

          <div className="console-title-row">
            <h1 className="console-main-title">
              <span className={`console-main-title-icon ${isVault ? 'is-vault' : ''}`}>
                <ConsoleIcon name={isVault ? 'vault' : 'shield'} size={18} />
              </span>
              <span>{isVault ? 'Super Admin Vault' : 'Admin Console'}</span>
            </h1>

            {showSuperAdminControls && (
              <div className="console-switcher" role="group" aria-label="Switch backend console">
                <button
                  type="button"
                  className={`console-switcher-btn ${!isVault ? 'active-admin' : ''}`}
                  aria-pressed={!isVault}
                  onClick={() => navigate('/admin')}
                >
                  <ConsoleIcon name="shield" size={13} />
                  <span>Admin</span>
                </button>
                <button
                  type="button"
                  className={`console-switcher-btn ${isVault ? 'active-vault' : ''}`}
                  aria-pressed={isVault}
                  onClick={() => navigate('/vault-5287')}
                >
                  <ConsoleIcon name="vault" size={13} />
                  <span>Vault</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Center: Command Center Trigger */}
        <button
          type="button"
          className="console-command-trigger"
          onClick={onOpenCommandCenter}
          title="Open Command Center (Cmd+K)"
        >
          <span className="console-command-trigger-text">
            <ConsoleIcon name="search" size={14} />
            <span>Jump to tab or action...</span>
          </span>
          <span className="console-kbd-shortcut">⌘K</span>
        </button>

        {/* Right: Feed Status (Vault), View Preview & Sign Out */}
        <div className="console-header-right">
          {isVault && ctraderStatus && (
            <button
              type="button"
              onClick={onOpenCtraderModal}
              className={`console-status-chip is-interactive ${ctraderTone}`}
              title={
                !ctraderStatus.connected
                  ? `cTrader Offline (${ctraderStatus.lastRefreshError || 'Disconnected'}) — Click to manage tokens`
                  : ctraderStatus.expiringSoon
                  ? `cTrader token expires in ${ctraderStatus.daysRemaining}d — Click to refresh`
                  : `IC Markets cTrader connected (${ctraderStatus.daysRemaining ?? '?'}d remaining) — Click to manage`
              }
            >
              <span className="console-status-dot" aria-hidden="true" />
              <span>
                {!ctraderStatus.connected
                  ? 'cTrader Offline'
                  : `cTrader ${ctraderStatus.daysRemaining ?? '?'}d`}
              </span>
            </button>
          )}

          {isVault && twelveDataUsage && (
            <div className="console-status-chip" title="Twelve Data daily reserve credits remaining">
              <span>
                TD {twelveDataUsage.credits_left_today}/{twelveDataUsage.plan_daily_limit}
              </span>
              {onRefreshTwelveData && (
                <button
                  type="button"
                  className="console-chip-refresh"
                  onClick={onRefreshTwelveData}
                  aria-label="Refresh Twelve Data quota"
                  title="Refresh Twelve Data quota"
                >
                  <ConsoleIcon name="refresh" size={13} />
                </button>
              )}
            </div>
          )}

          <RoleViewSwitcher compact />

          <button
            type="button"
            className="console-btn-logout"
            onClick={onLogout}
            title="Sign out"
          >
            <ConsoleIcon name="logout" size={14} />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* Primary Workspace Navigation */}
      <nav className="console-nav-strip" aria-label={isVault ? 'Super Admin sections' : 'Admin sections'}>
        <div className="console-nav-inner">
          {tabs.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                className={`console-tab-item ${isActive ? 'active' : ''} ${isVault ? 'vault-style' : ''}`}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => onSelectTab(tab.id)}
              >
                <ConsoleIcon name={tab.icon} size={15} />
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span className="console-tab-counter">{tab.count}</span>
                )}
                {tab.alertCount !== undefined && tab.alertCount > 0 && (
                  <span className="console-tab-badge-alert">{tab.alertCount}</span>
                )}
              </button>
            );
          })}

          {(() => {
            const shortcuts = quickShortcuts && quickShortcuts.length > 0
              ? quickShortcuts
              : quickShortcut
              ? [quickShortcut]
              : [];
            if (shortcuts.length === 0) return null;
            return (
              <div className="console-nav-shortcuts">
                {shortcuts.map((sc) => (
                  <button
                    key={sc.label}
                    type="button"
                    className={`console-nav-shortcut is-tone-${sc.tone || 'emerald'} ${sc.active ? 'is-active' : ''}`.trim()}
                    aria-current={sc.active ? 'page' : undefined}
                    title={sc.title || sc.label}
                    onClick={sc.onClick}
                  >
                    {sc.icon === 'calendar' || !sc.icon ? (
                      <svg
                        className="console-svg-icon"
                        width={14}
                        height={14}
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.9"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <rect x="3" y="4" width="18" height="18" rx="2" />
                        <line x1="16" y1="2" x2="16" y2="6" />
                        <line x1="8" y1="2" x2="8" y2="6" />
                        <line x1="3" y1="10" x2="21" y2="10" />
                      </svg>
                    ) : (
                      <ConsoleIcon name={sc.icon} size={14} />
                    )}
                    <span>{sc.label}</span>
                  </button>
                ))}
              </div>
            );
          })()}
        </div>
      </nav>
    </header>
  );
};
