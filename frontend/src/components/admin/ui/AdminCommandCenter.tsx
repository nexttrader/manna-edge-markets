import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ConsoleIcon, type ConsoleIconName } from './ConsoleIcons';

export interface CommandItem {
  id: string;
  title: string;
  description: string;
  category: 'Workspaces' | 'Quick Actions' | 'Switch Console';
  icon: ConsoleIconName;
  tag?: string;
  isVault?: boolean;
  onSelect: () => void;
}

export interface AdminCommandCenterProps {
  isOpen: boolean;
  onClose: () => void;
  currentConsole: 'admin' | 'super_admin';
  isSuperAdminUser?: boolean;
  onSelectTab: (tabId: string) => void;
  onTriggerAction?: (actionId: string) => void;
}

export const AdminCommandCenter: React.FC<AdminCommandCenterProps> = ({
  isOpen,
  onClose,
  currentConsole,
  isSuperAdminUser = false,
  onSelectTab,
  onTriggerAction,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    if (isOpen) {
      const timer = setTimeout(() => {
        setQuery('');
        setSelectedIndex(0);
        inputRef.current?.focus();
      }, 10);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const allCommands = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [];

    if (currentConsole === 'admin') {
      items.push(
        {
          id: 'admin_overview',
          title: 'Overview',
          description: 'Operational vitals and workspace directory',
          category: 'Workspaces',
          icon: 'overview',
          tag: 'Admin',
          onSelect: () => { onSelectTab('overview'); onClose(); },
        },
        {
          id: 'admin_engine',
          title: 'Engine & Live Signals',
          description: 'Strategy toggles, manual discovery scans, and active signal control desk',
          category: 'Workspaces',
          icon: 'engine',
          tag: 'Admin',
          onSelect: () => { onSelectTab('engine'); onClose(); },
        },
        {
          id: 'admin_analytics',
          title: 'Analytics & Performance',
          description: 'Performance calendar, strategy R-multiples, outcomes, and trader reports',
          category: 'Workspaces',
          icon: 'analytics',
          tag: 'Admin',
          onSelect: () => { onSelectTab('analytics'); onClose(); },
        },
        {
          id: 'admin_users',
          title: 'User Accounts',
          description: 'Manage client accounts, subscriptions, coupons, and impersonation',
          category: 'Workspaces',
          icon: 'users',
          tag: 'Admin',
          onSelect: () => { onSelectTab('users'); onClose(); },
        },
        {
          id: 'admin_support',
          title: 'Support Centre',
          description: 'Live trader support tickets and upgrade requests',
          category: 'Workspaces',
          icon: 'support',
          tag: 'Admin',
          onSelect: () => { onSelectTab('support'); onClose(); },
        },
        {
          id: 'admin_history',
          title: 'System & Run History',
          description: 'Subsystem health, maintenance mode, circuit breaker, and run logs',
          category: 'Workspaces',
          icon: 'system',
          tag: 'Admin',
          onSelect: () => { onSelectTab('history'); onClose(); },
        }
      );

      items.push(
        {
          id: 'action_manna_scan',
          title: 'Trigger Manna SnD Scan',
          description: 'Run on-demand Supply & Demand scan across all markets',
          category: 'Quick Actions',
          icon: 'engine',
          tag: 'Action',
          onSelect: () => {
            if (onTriggerAction) onTriggerAction('manna_scan');
            else onSelectTab('engine');
            onClose();
          },
        },
        {
          id: 'action_health_check',
          title: 'Run System Health Diagnostics',
          description: 'Check latency across DB, pricing feeds, scheduler, and live sockets',
          category: 'Quick Actions',
          icon: 'activity',
          tag: 'Diagnostics',
          onSelect: () => {
            if (onTriggerAction) onTriggerAction('health_check');
            onClose();
          },
        }
      );
    } else {
      items.push(
        {
          id: 'vault_overview',
          title: 'Vault Overview',
          description: 'Executive telemetry vitals and quick workspace directory',
          category: 'Workspaces',
          icon: 'overview',
          tag: 'Vault',
          isVault: true,
          onSelect: () => { onSelectTab('overview'); onClose(); },
        },
        {
          id: 'vault_notifications',
          title: 'Signal Center & Audit PDF',
          description: 'Telegram stream routing, market filters, exit rules, and pre-scan PDF audit',
          category: 'Workspaces',
          icon: 'signals',
          tag: 'Signals',
          isVault: true,
          onSelect: () => { onSelectTab('notifications'); onClose(); },
        },
        {
          id: 'vault_broker_feed',
          title: 'Broker Auto-Execution',
          description: 'Futures prop forwarding, ProjectX / webhook bridge, and dry-run simulator',
          category: 'Workspaces',
          icon: 'broker',
          tag: 'Signals',
          isVault: true,
          onSelect: () => { onSelectTab('broker_feed'); onClose(); },
        },
        {
          id: 'vault_assets',
          title: 'Asset Visibility Hub',
          description: 'Toggle active Forex & Futures instruments and session visibility',
          category: 'Workspaces',
          icon: 'assets',
          tag: 'Signals',
          isVault: true,
          onSelect: () => { onSelectTab('assets'); onClose(); },
        },
        {
          id: 'vault_daily_ledger',
          title: 'Daily Ledger & Record Wall',
          description: 'Daily published trade audit, CSV/JSON exports, and Record Wall publishing',
          category: 'Workspaces',
          icon: 'ledger',
          tag: 'Signals',
          isVault: true,
          onSelect: () => { onSelectTab('daily_ledger'); onClose(); },
        },
        {
          id: 'vault_strategies',
          title: 'Strategy Governance & SnD Risk Rules',
          description: 'Master switches, tailored floors, daily signal caps, and EdgeFinder rollout',
          category: 'Workspaces',
          icon: 'strategies',
          tag: 'Strategies',
          isVault: true,
          onSelect: () => { onSelectTab('strategies'); onClose(); },
        },
        {
          id: 'vault_sentinel',
          title: 'Manna Elite Tuning & Live Cards',
          description: 'Conviction cutoffs, session caps, and Manna Elite v1.2 live signals',
          category: 'Workspaces',
          icon: 'tuning',
          tag: 'Strategies',
          isVault: true,
          onSelect: () => { onSelectTab('sentinel'); onClose(); },
        },
        {
          id: 'vault_exclusive',
          title: 'Elite Fractal — Live Signal Cards',
          description: 'Private Super Admin Elite Fractal live signals, runners, charts, and 4TF verification',
          category: 'Workspaces',
          icon: 'intel',
          tag: 'Strategies',
          isVault: true,
          onSelect: () => { onSelectTab('exclusive_signals'); onClose(); },
        },
        {
          id: 'vault_elite_fractal_telemetry',
          title: 'Elite Fractal — Setup Criteria & Telemetry',
          description: 'Live H1/M15/M5/M1 stage pipeline, POI criteria per pair, and live setup charts',
          category: 'Workspaces',
          icon: 'activity',
          tag: 'Telemetry',
          isVault: true,
          onSelect: () => { onSelectTab('elite_fractal_telemetry'); onClose(); },
        },
        {
          id: 'vault_elite_fractal_calendar',
          title: 'Elite Fractal Performance Calendar',
          description: 'Super Admin exclusive Elite Fractal daily trading calendar, R-multiples, and session audit',
          category: 'Workspaces',
          icon: 'calendar',
          tag: 'Calendar',
          isVault: true,
          onSelect: () => { onSelectTab('elite_fractal_calendar'); onClose(); },
        },
        {
          id: 'vault_strategy_comparison',
          title: 'Strategy & Style Benchmarks',
          description: 'Scalp vs. Intraday vs. Swing comparison and strategy equity curves',
          category: 'Workspaces',
          icon: 'analytics',
          tag: 'Analytics',
          isVault: true,
          onSelect: () => { onSelectTab('strategy_comparison'); onClose(); },
        },
        {
          id: 'vault_confluence',
          title: 'Confluence Lab',
          description: 'EdgeFinder confluence performance tracker and research export',
          category: 'Workspaces',
          icon: 'confluence',
          tag: 'Analytics',
          isVault: true,
          onSelect: () => { onSelectTab('confluence_tracker'); onClose(); },
        },
        {
          id: 'vault_client_accuracy',
          title: 'Client Accuracy Intelligence',
          description: 'Community signal tagging accuracy vs. Decision Matrix baseline',
          category: 'Workspaces',
          icon: 'accuracy',
          tag: 'Analytics',
          isVault: true,
          onSelect: () => { onSelectTab('client_accuracy'); onClose(); },
        },
        {
          id: 'vault_roster',
          title: 'Users & Admin Roster',
          description: 'Promote admins, manage staff access, subscriptions, and user profiles',
          category: 'Workspaces',
          icon: 'users',
          tag: 'Users',
          isVault: true,
          onSelect: () => { onSelectTab('roster'); onClose(); },
        },
        {
          id: 'vault_growth',
          title: 'Growth, Funnel & Usage Heatmap',
          description: 'Conversion funnel, MRR/ARPU, churn alerts, and route/feature heatmaps',
          category: 'Workspaces',
          icon: 'growth',
          tag: 'Growth',
          isVault: true,
          onSelect: () => { onSelectTab('marketing'); onClose(); },
        },
        {
          id: 'vault_system',
          title: 'Maintenance & Feed Health',
          description: 'Maintenance lock, IC Markets cTrader tokens, and Twelve Data quota',
          category: 'Workspaces',
          icon: 'system',
          tag: 'System',
          isVault: true,
          onSelect: () => { onSelectTab('system'); onClose(); },
        },
        {
          id: 'vault_admin_audit',
          title: 'Admin Audit Trail',
          description: 'Immutable ledger of staff actions and setting changes',
          category: 'Workspaces',
          icon: 'audit',
          tag: 'System',
          isVault: true,
          onSelect: () => { onSelectTab('admin_audit'); onClose(); },
        }
      );

      items.push(
        {
          id: 'action_download_audit_pdf',
          title: 'Download Latest SND Audit PDF',
          description: 'Download the most recent pre-scan signal audit PDF report',
          category: 'Quick Actions',
          icon: 'file-text',
          tag: 'PDF',
          isVault: true,
          onSelect: () => {
            if (onTriggerAction) onTriggerAction('download_audit_pdf');
            onClose();
          },
        },
        {
          id: 'action_refresh_twelve_data',
          title: 'Refresh Twelve Data Credits',
          description: 'Fetch live Twelve Data reserve quota remaining for today',
          category: 'Quick Actions',
          icon: 'refresh',
          tag: 'API',
          isVault: true,
          onSelect: () => {
            if (onTriggerAction) onTriggerAction('refresh_twelve_data');
            onClose();
          },
        }
      );
    }

    if (isSuperAdminUser) {
      if (currentConsole === 'admin') {
        items.push({
          id: 'nav_switch_vault',
          title: 'Switch to Super Admin Vault',
          description: 'Open root telemetry, asset visibility, signal center, and governance',
          category: 'Switch Console',
          icon: 'vault',
          tag: 'Vault',
          isVault: true,
          onSelect: () => { onClose(); navigate('/vault-5287'); },
        });
      } else {
        items.push(
          {
            id: 'nav_switch_admin',
            title: 'Switch to Admin Console',
            description: 'Open operational engine scans, reports, users, and support inbox',
            category: 'Switch Console',
            icon: 'shield',
            tag: 'Admin',
            onSelect: () => { onClose(); navigate('/admin'); },
          },
          {
            id: 'nav_admin_perf_calendar',
            title: 'Open Admin Performance Calendar',
            description: 'Jump to the Admin Console SnD & session performance calendar',
            category: 'Switch Console',
            icon: 'calendar',
            tag: 'Admin',
            onSelect: () => { onClose(); navigate('/admin?tab=analytics&sub=performance'); },
          }
        );
      }
    }

    items.push({
      id: 'nav_trader_dashboard',
      title: 'Return to Trader Dashboard',
      description: 'Open live client terminal and active setups',
      category: 'Switch Console',
      icon: 'arrow-left',
      tag: 'Client',
      onSelect: () => { onClose(); navigate('/dashboard'); },
    });

    return items;
  }, [currentConsole, isSuperAdminUser, onSelectTab, onTriggerAction, onClose, navigate]);

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allCommands;
    return allCommands.filter(
      (cmd) =>
        cmd.title.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.category.toLowerCase().includes(q) ||
        (cmd.tag && cmd.tag.toLowerCase().includes(q))
    );
  }, [allCommands, query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, filteredCommands.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % Math.max(1, filteredCommands.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredCommands[selectedIndex]) {
        filteredCommands[selectedIndex].onSelect();
      }
    }
  };

  useEffect(() => {
    if (resultsRef.current) {
      const selectedEl = resultsRef.current.querySelector('.command-item.selected') as HTMLElement;
      if (selectedEl) {
        selectedEl.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [selectedIndex]);

  if (!isOpen) return null;

  return (
    <div className="command-modal-overlay" role="dialog" aria-modal="true" aria-label="Console command palette" onClick={onClose}>
      <div className="command-dialog" onClick={(e) => e.stopPropagation()} onKeyDown={handleKeyDown}>
        <div className="command-input-row">
          <span className="command-search-icon">
            <ConsoleIcon name="search" size={16} />
          </span>
          <input
            ref={inputRef}
            type="text"
            className="command-search-input"
            placeholder={
              currentConsole === 'admin'
                ? 'Search Admin workspaces or actions...'
                : 'Search Vault workspaces, tools, or actions...'
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
          />
          {query && (
            <button
              type="button"
              className="command-clear-btn"
              aria-label="Clear search"
              onClick={() => setQuery('')}
            >
              <ConsoleIcon name="x" size={15} />
            </button>
          )}
        </div>

        <div className="command-results-list" ref={resultsRef}>
          {filteredCommands.length === 0 ? (
            <div className="command-empty-state">
              No matching workspaces or actions for "{query}"
            </div>
          ) : (
            filteredCommands.map((cmd, idx) => {
              const isSelected = idx === selectedIndex;
              const isPrevDiffCat = idx === 0 || filteredCommands[idx - 1].category !== cmd.category;

              return (
                <React.Fragment key={cmd.id}>
                  {isPrevDiffCat && <div className="command-group-heading">{cmd.category}</div>}
                  <button
                    type="button"
                    className={`command-item ${isSelected ? 'selected' : ''} ${cmd.isVault ? 'vault-highlight' : ''}`}
                    onClick={cmd.onSelect}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <div className="command-item-left">
                      <span className="command-item-icon">
                        <ConsoleIcon name={cmd.icon} size={16} />
                      </span>
                      <div className="command-item-info">
                        <div className="command-item-title">{cmd.title}</div>
                        <div className="command-item-desc">{cmd.description}</div>
                      </div>
                    </div>
                    <div className="command-item-right">
                      {cmd.tag && <span className="command-item-tag">{cmd.tag}</span>}
                    </div>
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <div className="command-footer">
          <div className="command-keys-legend">
            <span>↑↓ Navigate</span>
            <span>↵ Open</span>
            <span>Esc Close</span>
          </div>
          <span>
            {currentConsole === 'super_admin' ? 'Super Admin Vault' : 'Admin Console'}
          </span>
        </div>
      </div>
    </div>
  );
};
