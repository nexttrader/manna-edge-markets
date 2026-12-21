import React from 'react';
import { ConsoleIcon, type ConsoleIconName } from './ConsoleIcons';

export interface AdminLandingTilesProps {
  currentConsole: 'admin' | 'super_admin';
  onNavigateTab: (tabId: string) => void;

  // Admin Data Vitals
  adminData?: {
    activeSetupsCount?: number;
    usersCount?: number;
    recentOutcomesCount?: number;
    runsCount?: number;
    unreadSupportCount?: number;
    systemHealth?: {
      heroStatus?: string;
      heroBadgeText?: string;
      simpleSummary?: string;
      lastCheckedAt?: string;
    } | null;
    circuitBreakerActive?: boolean;
    maintenanceEnabled?: boolean;
    onTriggerMannaScan?: () => void;
    onRunHealthCheck?: () => void;
  };

  // Super Admin Data Vitals
  vaultData?: {
    sentinelSetupsCount?: number;
    sentinelWinRate?: number;
    estimatedMRR?: number;
    onlineTradersCount?: number;
    rosterCount?: number;
    strategiesCount?: number;
    adminLogsCount?: number;
    auditReportNumber?: number | string;
    onDownloadAuditPdf?: () => void;
  };
}

interface WorkspaceTile {
  id: string;
  targetTab: string;
  title: string;
  description: string;
  icon: ConsoleIconName;
  statLabel: string;
  quickLinks?: Array<{ label: string; targetTab: string }>;
  quickAction?: { label: string; onClick: () => void };
}

export const AdminLandingTiles: React.FC<AdminLandingTilesProps> = ({
  currentConsole,
  onNavigateTab,
  adminData,
  vaultData,
}) => {
  if (currentConsole === 'admin') {
    const {
      activeSetupsCount = 0,
      usersCount = 0,
      recentOutcomesCount = 0,
      runsCount = 0,
      unreadSupportCount = 0,
      systemHealth,
      circuitBreakerActive = false,
      maintenanceEnabled = false,
      onTriggerMannaScan,
      onRunHealthCheck,
    } = adminData || {};

    const isSystemHealthy = systemHealth?.heroStatus !== 'critical' && !circuitBreakerActive;

    const tradingTiles: WorkspaceTile[] = [
      {
        id: 'engine',
        targetTab: 'engine',
        title: 'Engine & Live Signals',
        description:
          'Enable or pause strategies, run manual discovery scans, manage active trade setups, or purge pending signals.',
        icon: 'engine',
        statLabel: `${activeSetupsCount} active`,
        quickAction: onTriggerMannaScan
          ? { label: 'Quick SnD Scan', onClick: onTriggerMannaScan }
          : undefined,
      },
      {
        id: 'analytics',
        targetTab: 'analytics',
        title: 'Analytics & Reports',
        description:
          'Performance calendar, strategy R-multiples, decision matrix accuracy, resolved outcomes, and trader report approvals.',
        icon: 'analytics',
        statLabel: `${recentOutcomesCount} outcomes`,
      },
    ];

    const operationsTiles: WorkspaceTile[] = [
      {
        id: 'users',
        targetTab: 'users',
        title: 'User Accounts',
        description:
          'Manage client subscriptions, trial access, coupons, tags, and account impersonation for live support.',
        icon: 'users',
        statLabel: `${usersCount} accounts`,
      },
      {
        id: 'support',
        targetTab: 'support',
        title: 'Support Centre',
        description:
          'Respond to trader tickets, upgrade requests, and billing inquiries in real time.',
        icon: 'support',
        statLabel: unreadSupportCount > 0 ? `${unreadSupportCount} unread` : 'All clear',
      },
      {
        id: 'history',
        targetTab: 'history',
        title: 'System & Run History',
        description:
          'Subsystem diagnostics, maintenance mode lock, circuit breaker safety, and scheduled vs. manual run logs.',
        icon: 'system',
        statLabel: `${runsCount} runs`,
        quickAction: onRunHealthCheck
          ? { label: 'Run Health Check', onClick: onRunHealthCheck }
          : undefined,
      },
    ];

    return (
      <div className="console-hub-container">
        <section className="console-vitals-strip" aria-label="Operational vitals">
          <div className="console-vital-card">
            <div className="console-vital-header">
              <span>Active Signals</span>
              <ConsoleIcon name="engine" size={14} />
            </div>
            <div className="console-vital-value" style={{ color: '#38bdf8' }}>
              {activeSetupsCount}
            </div>
            <div className="console-vital-desc">Published trade setups live in market</div>
          </div>

          <div className="console-vital-card">
            <div className="console-vital-header">
              <span>Registered Traders</span>
              <ConsoleIcon name="users" size={14} />
            </div>
            <div className="console-vital-value" style={{ color: 'var(--admin-gold)' }}>
              {usersCount}
            </div>
            <div className="console-vital-desc">Total accounts across all subscription tiers</div>
          </div>

          <div className="console-vital-card">
            <div className="console-vital-header">
              <span>Engine Health</span>
              <ConsoleIcon name="activity" size={14} />
            </div>
            <div
              className="console-vital-value"
              style={{ color: isSystemHealthy ? '#34d399' : '#fca5a5' }}
            >
              {circuitBreakerActive
                ? 'Tripped'
                : maintenanceEnabled
                ? 'Maintenance'
                : isSystemHealthy
                ? 'Healthy'
                : 'Degraded'}
            </div>
            <div className="console-vital-desc">
              {maintenanceEnabled
                ? 'Client maintenance screen currently active'
                : 'Core database, pricing feed & scheduler'}
            </div>
          </div>

          <div className="console-vital-card">
            <div className="console-vital-header">
              <span>Support Queue</span>
              <ConsoleIcon name="support" size={14} />
            </div>
            <div
              className="console-vital-value"
              style={{ color: unreadSupportCount > 0 ? '#fca5a5' : 'var(--console-text-primary)' }}
            >
              {unreadSupportCount}
            </div>
            <div className="console-vital-desc">Unread trader inquiries awaiting reply</div>
          </div>
        </section>

        <section className="console-domain-group">
          <div className="console-domain-header">
            <h2 className="console-domain-title">Trading &amp; Performance</h2>
            <span className="console-domain-count">2 workspaces</span>
          </div>
          <div className="console-tiles-grid">
            {tradingTiles.map((tile) => (
              <div
                key={tile.id}
                className="console-tile"
                role="button"
                tabIndex={0}
                onClick={() => onNavigateTab(tile.targetTab)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigateTab(tile.targetTab);
                  }
                }}
              >
                <div>
                  <div className="console-tile-top">
                    <div className="console-tile-heading-wrap">
                      <span className="console-tile-icon-wrap">
                        <ConsoleIcon name={tile.icon} size={17} />
                      </span>
                      <h3 className="console-tile-title">{tile.title}</h3>
                    </div>
                    <span className="console-tile-stat-badge">{tile.statLabel}</span>
                  </div>
                  <p className="console-tile-desc" style={{ marginTop: '10px' }}>
                    {tile.description}
                  </p>
                </div>
                <div className="console-tile-footer">
                  <span className="console-tile-launch-label">
                    <span>Open workspace</span>
                    <ConsoleIcon name="arrow-right" size={14} />
                  </span>
                  {tile.quickAction && (
                    <button
                      type="button"
                      className="console-tile-secondary-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        tile.quickAction?.onClick();
                      }}
                    >
                      {tile.quickAction.label}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="console-domain-group">
          <div className="console-domain-header">
            <h2 className="console-domain-title">Accounts &amp; Infrastructure</h2>
            <span className="console-domain-count">3 workspaces</span>
          </div>
          <div className="console-tiles-grid">
            {operationsTiles.map((tile) => (
              <div
                key={tile.id}
                className="console-tile"
                role="button"
                tabIndex={0}
                onClick={() => onNavigateTab(tile.targetTab)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigateTab(tile.targetTab);
                  }
                }}
              >
                <div>
                  <div className="console-tile-top">
                    <div className="console-tile-heading-wrap">
                      <span className="console-tile-icon-wrap">
                        <ConsoleIcon name={tile.icon} size={17} />
                      </span>
                      <h3 className="console-tile-title">{tile.title}</h3>
                    </div>
                    <span className="console-tile-stat-badge">{tile.statLabel}</span>
                  </div>
                  <p className="console-tile-desc" style={{ marginTop: '10px' }}>
                    {tile.description}
                  </p>
                </div>
                <div className="console-tile-footer">
                  <span className="console-tile-launch-label">
                    <span>Open workspace</span>
                    <ConsoleIcon name="arrow-right" size={14} />
                  </span>
                  {tile.quickAction && (
                    <button
                      type="button"
                      className="console-tile-secondary-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        tile.quickAction?.onClick();
                      }}
                    >
                      {tile.quickAction.label}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  // --- Super Admin Vault Mode ---
  const {
    sentinelSetupsCount = 0,
    sentinelWinRate = 0,
    estimatedMRR = 0,
    onlineTradersCount = 0,
    rosterCount = 0,
    strategiesCount = 0,
    adminLogsCount = 0,
    auditReportNumber,
    onDownloadAuditPdf,
  } = vaultData || {};

  const vaultGroups: Array<{ title: string; tiles: WorkspaceTile[] }> = [
    {
      title: 'Execution & Markets',
      tiles: [
        {
          id: 'signals',
          targetTab: 'notifications',
          title: 'Signals & Feed',
          description:
            'Telegram Signal Center, Pre-Scan Audit PDF, Broker Auto-Execution prop feed, Multi-Market Asset Visibility, and Daily Record Wall.',
          icon: 'signals',
          statLabel: '4 tools',
          quickLinks: [
            { label: 'Broker Feed', targetTab: 'broker_feed' },
            { label: 'Assets', targetTab: 'assets' },
            { label: 'Daily Ledger', targetTab: 'daily_ledger' },
          ],
          quickAction: onDownloadAuditPdf
            ? { label: `Audit PDF #${auditReportNumber || 'Latest'}`, onClick: onDownloadAuditPdf }
            : undefined,
        },
        {
          id: 'strategies',
          targetTab: 'strategies',
          title: 'Strategies & Tuning',
          description:
            'Master strategy killswitches, Manna SnD execution & daily cap rules, EdgeFinder rollout, Manna Elite tuning, and Elite Fractal (Classified Intel).',
          icon: 'strategies',
          statLabel: `${strategiesCount} modules`,
          quickLinks: [
            { label: 'Elite Tuning', targetTab: 'sentinel' },
            { label: 'Elite Fractal Live', targetTab: 'exclusive_signals' },
            { label: 'Setup Criteria', targetTab: 'elite_fractal_telemetry' },
            { label: 'Elite Fractal Calendar', targetTab: 'elite_fractal_calendar' },
          ],
        },
      ],
    },
    {
      title: 'Analytics & Intelligence',
      tiles: [
        {
          id: 'analytics',
          targetTab: 'strategy_comparison',
          title: 'Analytics & Proof',
          description:
            'Strategy comparison matrix, Scalping vs. Intraday vs. Swing benchmarks, Confluence Lab, and Client Accuracy tracking.',
          icon: 'analytics',
          statLabel: '3 modules',
          quickLinks: [
            { label: 'Confluence Lab', targetTab: 'confluence_tracker' },
            { label: 'Client Accuracy', targetTab: 'client_accuracy' },
          ],
        },
        {
          id: 'growth',
          targetTab: 'marketing',
          title: 'Growth & Telemetry',
          description:
            'Subscription conversion funnel, MRR & ARPU breakdown, churn-risk alerts, route visits, and feature adoption heatmap.',
          icon: 'growth',
          statLabel: `$${estimatedMRR} MRR`,
        },
      ],
    },
    {
      title: 'Governance & Infrastructure',
      tiles: [
        {
          id: 'roster',
          targetTab: 'roster',
          title: 'Users & Admin Roster',
          description:
            'Full user lifecycle management, admin promotions, subscription tiers, coupons, tags, and impersonation.',
          icon: 'users',
          statLabel: `${rosterCount} accounts`,
        },
        {
          id: 'system',
          targetTab: 'system',
          title: 'System & Audit',
          description:
            'Platform maintenance mode, IC Markets cTrader & Twelve Data feed diagnostics, and immutable Admin Command Audit Trail.',
          icon: 'system',
          statLabel: `${adminLogsCount} audit events`,
          quickLinks: [{ label: 'Audit Trail', targetTab: 'admin_audit' }],
        },
      ],
    },
  ];

  return (
    <div className="console-hub-container">
      <section className="console-vitals-strip" aria-label="Vault telemetry vitals">
        <div className="console-vital-card">
          <div className="console-vital-header">
            <span>Manna Elite Signals</span>
            <ConsoleIcon name="tuning" size={14} />
          </div>
          <div className="console-vital-value" style={{ color: 'var(--vault-purple)' }}>
            {sentinelSetupsCount}
          </div>
          <div className="console-vital-desc">Live Elite v1.2 signals currently tracked</div>
        </div>

        <div className="console-vital-card">
          <div className="console-vital-header">
            <span>Elite Win Rate</span>
            <ConsoleIcon name="accuracy" size={14} />
          </div>
          <div className="console-vital-value" style={{ color: '#34d399' }}>
            {sentinelWinRate}%
          </div>
          <div className="console-vital-desc">Realized model accuracy across sessions</div>
        </div>

        <div className="console-vital-card">
          <div className="console-vital-header">
            <span>Estimated MRR</span>
            <ConsoleIcon name="growth" size={14} />
          </div>
          <div className="console-vital-value" style={{ color: '#38bdf8' }}>
            ${estimatedMRR}
          </div>
          <div className="console-vital-desc">Projected monthly subscription revenue</div>
        </div>

        <div className="console-vital-card">
          <div className="console-vital-header">
            <span>Online Sessions</span>
            <ConsoleIcon name="activity" size={14} />
          </div>
          <div className="console-vital-value" style={{ color: 'var(--admin-gold)' }}>
            {onlineTradersCount}
          </div>
          <div className="console-vital-desc">Active traders streaming live feeds</div>
        </div>
      </section>

      {vaultGroups.map((group) => (
        <section key={group.title} className="console-domain-group">
          <div className="console-domain-header">
            <h2 className="console-domain-title">{group.title}</h2>
            <span className="console-domain-count">{group.tiles.length} workspaces</span>
          </div>
          <div className="console-tiles-grid">
            {group.tiles.map((tile) => (
              <div
                key={tile.id}
                className="console-tile vault-card"
                role="button"
                tabIndex={0}
                onClick={() => onNavigateTab(tile.targetTab)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onNavigateTab(tile.targetTab);
                  }
                }}
              >
                <div>
                  <div className="console-tile-top">
                    <div className="console-tile-heading-wrap">
                      <span className="console-tile-icon-wrap">
                        <ConsoleIcon name={tile.icon} size={17} />
                      </span>
                      <h3 className="console-tile-title">{tile.title}</h3>
                    </div>
                    <span className="console-tile-stat-badge">{tile.statLabel}</span>
                  </div>
                  <p className="console-tile-desc" style={{ marginTop: '10px' }}>
                    {tile.description}
                  </p>
                </div>

                <div className="console-tile-footer">
                  <span className="console-tile-launch-label">
                    <span>Open</span>
                    <ConsoleIcon name="arrow-right" size={14} />
                  </span>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {tile.quickLinks?.map((ql) => (
                      <button
                        key={ql.targetTab}
                        type="button"
                        className="console-tile-secondary-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigateTab(ql.targetTab);
                        }}
                      >
                        {ql.label}
                      </button>
                    ))}
                    {tile.quickAction && (
                      <button
                        type="button"
                        className="console-tile-secondary-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          tile.quickAction?.onClick();
                        }}
                      >
                        {tile.quickAction.label}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};
