import React, { useState, useEffect, useCallback } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import './DashboardHeader.css';
import { KillzoneClock } from './KillzoneClock';
import { ThemeToggle } from './ThemeToggle';
import { OPEN_NEW_FEATURES_EVENT } from './NewFeaturesModal';
import { CircuitBreakerIndicator } from './CircuitBreakerIndicator';
import { EconomicCalendarModal } from './EconomicCalendarModal';
import { FaqModal } from './FaqModal';
import { useAuth } from '../context/AuthContext';
import { useVoice } from '../context/VoiceContext';
import { useSignalNotifications } from '../context/SignalNotificationContext';
import { LiveActivityFeed } from './LiveActivityFeed';
import { VoiceSettingsModal } from './VoiceSettingsModal';
import { UserInbox } from './UserInbox';
import { UserInboxBanner } from './UserInboxBanner';
import { API_BASE } from '../config';
import { type EdgeSetup } from '../types';
import { useEdgeFinderAccess } from '../hooks/useEdgeFinder';
import { useRecordWall } from '../hooks/useRecordWall';
import { RoleViewSwitcher } from './RoleViewSwitcher';
import { BrandTickerRibbon } from './BrandTickerRibbon';

export const DashboardHeader: React.FC<{ setups?: EdgeSetup[] }> = ({ setups = [] }) => {
  const navigate = useNavigate();
  const { user, logout, elevateToSuperAdmin, isImpersonating, effectiveRole } = useAuth();
  const { canAccessEdgeFinder } = useEdgeFinderAccess();
  const { isAvailable: hasRecordWall } = useRecordWall();
  const isAdmin = effectiveRole === 'admin' || effectiveRole === 'super_admin';
  const isSuperAdmin = effectiveRole === 'super_admin' && !isImpersonating;
  const { voiceEnabled, toggleVoice, testVoice } = useVoice();
  const { activityLogs, setShowActivityFeed } = useSignalNotifications();
  const location = useLocation();
  const [showCalendar, setShowCalendar] = useState(false);
  const [showFaq, setShowFaq] = useState(false);
  const [showInbox, setShowInbox] = useState(false);
  const [showVoiceSettings, setShowVoiceSettings] = useState(false);
  const [showUserMenu, setShowUserMenu] = useState(false);
  const [showResourcesMenu, setShowResourcesMenu] = useState(false);
  const [designVersion, setDesignVersion] = useState<'v2' | 'classic'>(() => {
    try {
      return document.documentElement.getAttribute('data-design') === 'classic' ? 'classic' : 'v2';
    } catch { return 'v2'; }
  });
  useEffect(() => {
    const onChange = (e: Event) => {
      const v = (e as CustomEvent).detail;
      setDesignVersion(v === 'classic' ? 'classic' : 'v2');
    };
    window.addEventListener('manna:design-change', onChange);
    return () => window.removeEventListener('manna:design-change', onChange);
  }, []);
  const toggleDesignVersion = () => {
    const next = designVersion === 'v2' ? 'classic' : 'v2';
    (window as any).setMannaDesign?.(next);
    setDesignVersion(next);
  };
  const [inboxUnread, setInboxUnread] = useState(0);
  const [clickCount, setClickCount] = useState(0);
  const [lastClickTime, setLastClickTime] = useState(0);


  const isTrader = effectiveRole === 'trader';

  // Close dropdowns on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest('.dropdown-wrapper')) {
        setShowUserMenu(false);
        setShowResourcesMenu(false);
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  const handleLogout = () => {
    if (window.confirm('Sign out of Manna Edge Markets?')) {
      logout();
      navigate('/login');
    }
  };

  // Poll for unread messages every 20s (traders only)
  const fetchUnread = useCallback(async () => {
    if (!user?.email || !isTrader) return;
    try {
      const res = await fetch(`${API_BASE}/api/support/tickets/user/${encodeURIComponent(user.email)}`);
      const data = await res.json();
      if (data.tickets) {
        const total: number = data.tickets.reduce((s: number, t: any) => s + (t.unreadByUser || 0), 0);
        setInboxUnread(total);
      }
    } catch { /* ignore */ }
  }, [user?.email, isTrader]);

  useEffect(() => {
    fetchUnread();
    const iv = setInterval(fetchUnread, 20000);
    return () => clearInterval(iv);
  }, [fetchUnread]);

  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [myNewPass, setMyNewPass] = useState('');

  // Close mobile menu on route change
  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname]);

  const handleChangeMyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!myNewPass || myNewPass.length < 4) {
      alert('⚠️ Password must be at least 4 characters long');
      return;
    }
    try {
      const res = await fetch(`${API_BASE}/api/admin/users/${user?.email}/password`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          newPassword: myNewPass,
          requesterRole: user?.role || 'trader',
          requesterEmail: user?.email
        })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to update password');

      setShowPasswordModal(false);
      setMyNewPass('');
      alert('✅ Your password has been changed successfully!');
    } catch (err: any) {
      alert(`⚠️ ${err.message}`);
    }
  };

  const handleAdminNameClick = () => {
    const now = Date.now();
    if (now - lastClickTime > 3000) {
      setClickCount(1);
    } else {
      const newCount = clickCount + 1;
      setClickCount(newCount);
      if (newCount >= 7) {
        elevateToSuperAdmin();
        setClickCount(0);
      }
    }
    setLastClickTime(now);
  };

  return (
    <>
      <BrandTickerRibbon />
      <header className="dashboard-header">
        <div className="container header-container">
          <div className="header-brand-left">
            <button
              className="mobile-menu-toggle-btn"
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label="Toggle navigation menu"
              title="Menu"
            >
              <span className="hamburger-bar"></span>
              <span className="hamburger-bar"></span>
              <span className="hamburger-bar"></span>
              {(inboxUnread > 0 || activityLogs.length > 0) && (
                <span className="mobile-badge-indicator"></span>
              )}
            </button>

            <Link to="/" className="header-logo font-mono" title="Manna Edge Markets — Click for Home">
              <span className="logo-emblem">M</span>
              <span className="logo-title-text">MANNA EDGE</span>
            </Link>
          </div>

          <nav className="header-nav font-mono desktop-only-nav" aria-label="Primary Navigation">
            <Link to="/dashboard" className={`nav-link is-primary-nav ${location.pathname === '/dashboard' ? 'active' : ''}`}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 2L4.5 13.5H11.5L10.5 22L19.5 10.5H12.5L13 2Z"/></svg>
              Live Signals
            </Link>
            <button
              type="button"
              className="nav-link"
              onClick={() => setShowActivityFeed(true)}
              title="Open Live Signal Activity Log & Timeline Feed"
            >
              Live Feed
              {activityLogs.length > 0 && (
                <span className="nav-count-pill">{activityLogs.length}</span>
              )}
            </button>

            {canAccessEdgeFinder && (
              <Link to="/edge-finder" className={`nav-link is-primary-nav nav-link-gold ${location.pathname === '/edge-finder' ? 'active' : ''}`}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/></svg>
                EdgeFinder Pro
              </Link>
            )}

            {isSuperAdmin && (hasRecordWall || true) && (
              <Link to="/record-wall" className={`nav-link ${location.pathname === '/record-wall' ? 'active' : ''}`} style={{ color: '#00e5ff' }}>
                Record Wall
              </Link>
            )}

            <div className="dropdown-wrapper">
              <button
                type="button"
                className={`nav-link ${showResourcesMenu ? 'active' : ''}`}
                onClick={() => {
                  setShowResourcesMenu(prev => !prev);
                  setShowUserMenu(false);
                }}
                title="Support, Calendar, FAQ & What's New"
              >
                Desk Tools ▾
                {inboxUnread > 0 && (
                  <span className="support-badge-count">{inboxUnread}</span>
                )}
              </button>

              {showResourcesMenu && (
                <div className="header-dropdown-menu nav-resources-menu font-mono animate-slide-up">
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => { setShowInbox(true); setShowResourcesMenu(false); }}
                  >
                    <span>📬 Support Desk</span>
                    {inboxUnread > 0 && <span className="mobile-pill-badge red" style={{ marginLeft: 'auto' }}>{inboxUnread}</span>}
                  </button>
                  {isSuperAdmin && (
                    <button
                      type="button"
                      className="dropdown-item"
                      onClick={() => { setShowCalendar(true); setShowResourcesMenu(false); }}
                    >
                      📅 Economic Calendar (SA)
                    </button>
                  )}
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => { toggleDesignVersion(); setShowResourcesMenu(false); }}
                    title="Instantly switch between Brand V2 and Classic UI without redeploying"
                  >
                    {designVersion === 'v2' ? '↩ Switch to Classic UI' : '✦ Switch to Brand V2 UI'}
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => { setShowFaq(true); setShowResourcesMenu(false); }}
                  >
                    ❓ Knowledge Base / FAQ
                  </button>
                  <button
                    type="button"
                    className="dropdown-item"
                    onClick={() => {
                      window.dispatchEvent(new CustomEvent(OPEN_NEW_FEATURES_EVENT));
                      setShowResourcesMenu(false);
                    }}
                  >
                    ✨ What's New
                  </button>
                </div>
              )}
            </div>

            {isAdmin && (
              <Link to="/admin" className={`nav-link ${location.pathname === '/admin' ? 'active' : ''}`}>
                Admin Console
              </Link>
            )}
            {isSuperAdmin && (
              <Link to="/vault-5287" className={`nav-link nav-link-vault ${location.pathname === '/vault-5287' ? 'active' : ''}`}>
                Vault
              </Link>
            )}
          </nav>
          
          <div className="header-actions">
            <div className="header-utility-capsule font-mono">
              <div className="desktop-voice-controls" style={{ display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                <button
                  type="button"
                  className={`utility-icon-btn ${voiceEnabled ? 'is-enabled' : 'is-disabled'}`}
                  onClick={toggleVoice}
                  title={voiceEnabled ? 'Voice Alerts ON (Click to Mute)' : 'Voice Alerts Muted (Click to Enable)'}
                >
                  {voiceEnabled ? '🔊' : '🔇'}
                </button>
                {voiceEnabled && (
                  <button
                    type="button"
                    className="utility-icon-btn"
                    onClick={() => setShowVoiceSettings(true)}
                    title="Voice Alert Settings"
                  >
                    ⚙️
                  </button>
                )}
              </div>

              <span className="utility-divider" aria-hidden="true" />

              <div className="header-circuit-breaker-wrap">
                <CircuitBreakerIndicator />
              </div>

              <span className="utility-divider" aria-hidden="true" />

              <ThemeToggle compact />
            </div>

            <RoleViewSwitcher compact />

            {/* Account Dropdown Menu */}
            {user ? (
              <div className="dropdown-wrapper font-mono">
                <button 
                  className={`header-user-btn font-mono ${showUserMenu ? 'active' : ''}`}
                  onClick={() => {
                    setShowUserMenu(!showUserMenu);
                    setShowResourcesMenu(false);
                  }}
                  title={`Account: ${user.name || user.email}`}
                >
                  <span className="user-icon-chip">👤</span>
                  <span className="user-name-short">{user.name || user.email.split('@')[0]}</span>
                  <span className="user-dropdown-arrow">{showUserMenu ? '▲' : '▼'}</span>
                </button>

                {showUserMenu && (
                  <div className="header-dropdown-menu user-dropdown-menu font-mono animate-slide-up">
                    <div className="user-info-card font-mono">
                      <div 
                        className="user-email-full"
                        onClick={handleAdminNameClick}
                        title="Click 7 times to unlock Master Desk"
                      >
                        {user.email} {isSuperAdmin ? '👁️' : ''}
                      </div>
                      <div className="user-role-badge">
                        View: <strong>{effectiveRole.toUpperCase()}</strong>
                        {effectiveRole !== user.role && (
                          <span style={{ color: '#fbbf24', marginLeft: '6px' }}>
                            (Account: {user.role.toUpperCase()})
                          </span>
                        )}
                      </div>
                      <div className="user-last-active">
                        🕒 Active: {user.lastActive || 'Just now'}
                      </div>
                    </div>

                    <div className="dropdown-divider" />

                    <button 
                      className="dropdown-item" 
                      onClick={() => { setShowPasswordModal(true); setShowUserMenu(false); }}
                    >
                      🔑 Change Password
                    </button>

                    <div className="dropdown-divider" />

                    <button 
                      className="dropdown-item item-logout" 
                      onClick={() => { setShowUserMenu(false); handleLogout(); }}
                    >
                      🚪 Sign Out
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <Link to="/login" className="login-nav-btn">
                Sign In
              </Link>
            )}
          </div>
        </div>

        {/* Mobile Navigation Slide-Down Drawer */}
        {mobileMenuOpen && (
          <div className="mobile-nav-drawer font-mono animate-slide-up">
            <div className="mobile-nav-links">
              <Link 
                to="/dashboard" 
                className={`mobile-nav-item ${location.pathname === '/dashboard' ? 'active' : ''}`}
                onClick={() => setMobileMenuOpen(false)}
              >
                📊 Dashboard
              </Link>
              
              <button 
                className="mobile-nav-item"
                onClick={() => { setShowInbox(true); setMobileMenuOpen(false); }}
              >
                <span>📬 Support Desk</span>
                {inboxUnread > 0 && <span className="mobile-pill-badge red">{inboxUnread} new</span>}
              </button>

              <button 
                className="mobile-nav-item"
                onClick={() => { setShowActivityFeed(true); setMobileMenuOpen(false); }}
              >
                <span>📡 Live Activity Feed</span>
                {activityLogs.length > 0 && <span className="mobile-pill-badge cyan">{activityLogs.length}</span>}
              </button>

              {isSuperAdmin && (
                <button 
                  className="mobile-nav-item"
                  onClick={() => { setShowCalendar(true); setMobileMenuOpen(false); }}
                >
                  📅 Economic Calendar (SA)
                </button>
              )}


              <button 
                className="mobile-nav-item"
                onClick={() => { setShowFaq(true); setMobileMenuOpen(false); }}
              >
                ❓ Knowledge Base / FAQ
              </button>

              {canAccessEdgeFinder && (
                <Link 
                  to="/edge-finder" 
                  className={`mobile-nav-item ${location.pathname === '/edge-finder' ? 'active' : ''}`}
                  style={{ color: '#DFC46B' }}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  🧭 Manna EdgeFinder Pro
                </Link>
              )}

              {isSuperAdmin && (
                <Link 
                  to="/record-wall" 
                  className={`mobile-nav-item ${location.pathname === '/record-wall' ? 'active' : ''}`}
                  style={{ color: '#00e5ff' }}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  🏛️ Verified Record Wall
                </Link>
              )}

              {isAdmin && (
                <Link 
                  to="/admin" 
                  className={`mobile-nav-item ${location.pathname === '/admin' ? 'active' : ''}`}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  🛡️ Admin Console
                </Link>
              )}

              {isSuperAdmin && (
                <Link 
                  to="/vault-5287" 
                  className={`mobile-nav-item master-desk-item ${location.pathname === '/vault-5287' ? 'active' : ''}`}
                  onClick={() => setMobileMenuOpen(false)}
                >
                  👑 Super Admin Vault
                </Link>
              )}
            </div>

            <div className="mobile-nav-footer">
              <div className="mobile-voice-section">
                <RoleViewSwitcher compact onAfterSwitch={() => setMobileMenuOpen(false)} />
              </div>

              <div className="mobile-voice-section">
                <span className="mobile-section-label">Voice Alerts</span>
                <div className="mobile-voice-controls">
                  <button 
                    className={`voice-toggle-btn ${voiceEnabled ? 'is-enabled' : 'is-disabled'}`}
                    onClick={toggleVoice}
                  >
                    {voiceEnabled ? '🔊 Enabled' : '🔇 Muted'}
                  </button>
                  {voiceEnabled && (
                    <>
                      <button className="voice-settings-btn" onClick={() => testVoice()} title="Test Voice">
                        ▶ Test
                      </button>
                      <button className="voice-settings-btn" onClick={() => { setShowVoiceSettings(true); setMobileMenuOpen(false); }} title="Settings">
                        ⚙️ Setup
                      </button>
                    </>
                  )}
                </div>
              </div>

              {user && (
                <div className="mobile-account-actions">
                  <button 
                    className="mobile-action-btn"
                    onClick={() => { setShowPasswordModal(true); setMobileMenuOpen(false); }}
                  >
                    🔑 Password
                  </button>
                  <button 
                    className="mobile-action-btn logout"
                    onClick={() => { setMobileMenuOpen(false); handleLogout(); }}
                  >
                    🚪 Sign Out
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Secondary Sub-Bar for Killzone Scanner Clock */}
        <div className="header-sub-bar font-mono">
          <div className="container sub-bar-container">
            <KillzoneClock setups={setups} />
          </div>
        </div>
      </header>

      {/* Change My Password Modal */}
      {showPasswordModal && (
        <div className="modal-overlay font-mono" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(6,2,12,0.85)', backdropFilter: 'blur(8px)', zIndex: 10000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div className="glass-card" style={{ background: '#0f0620', border: '1px solid #00e5ff', borderRadius: '12px', padding: '24px', maxWidth: '400px', width: '100%', color: '#fff' }}>
            <h3 style={{ margin: '0 0 12px 0', color: '#00e5ff', fontSize: '1.1rem' }}>🔑 Change Your Password</h3>
            <p style={{ fontSize: '0.8rem', color: '#aaa', marginBottom: '16px' }}>Account: {user?.email}</p>
            <form onSubmit={handleChangeMyPassword}>
              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '0.75rem', color: '#aaa', marginBottom: '6px' }}>New Password *</label>
                <input
                  type="password"
                  placeholder="Enter new password..."
                  value={myNewPass}
                  onChange={e => setMyNewPass(e.target.value)}
                  required
                  style={{ width: '100%', padding: '8px 12px', background: '#090314', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', borderRadius: '4px' }}
                />
              </div>

              <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  style={{ background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.2)', color: '#ccc', padding: '8px 16px', borderRadius: '4px', cursor: 'pointer' }}
                  onClick={() => setShowPasswordModal(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ background: '#00e5ff', color: '#090314', border: 'none', padding: '8px 18px', borderRadius: '4px', fontWeight: 900, cursor: 'pointer' }}
                >
                  Save New Password
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCalendar && (
        <EconomicCalendarModal onClose={() => setShowCalendar(false)} />
      )}

      {showFaq && (
        <FaqModal onClose={() => setShowFaq(false)} />
      )}

      {/* User Support Inbox Modal */}
      {showInbox && (
        <div
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(6,2,12,0.93)', backdropFilter: 'blur(16px)',
            zIndex: 10001, display: 'flex', alignItems: 'center', justifyContent: 'center',
            padding: '20px'
          }}
          onClick={e => { if (e.target === e.currentTarget) setShowInbox(false); }}
        >
          <div style={{
            background: '#0f0620',
            border: '1px solid rgba(0,229,255,0.3)',
            borderRadius: '16px', width: '100%', maxWidth: '900px',
            height: '82vh', display: 'flex', flexDirection: 'column',
            overflow: 'hidden',
            boxShadow: '0 0 60px rgba(0,229,255,0.12), 0 20px 60px rgba(0,0,0,0.5)'
          }}>
            {/* Modal Header */}
            <div style={{
              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
              padding: '18px 24px 14px',
              borderBottom: '1px solid rgba(255,255,255,0.08)'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ fontSize: '1.4rem' }}>📬</span>
                <div>
                  <div style={{ fontWeight: 900, color: '#00e5ff', fontSize: '1rem', fontFamily: 'inherit' }}>Support Inbox</div>
                  <div style={{ color: '#666', fontSize: '0.72rem' }}>Create tickets · Read admin replies · Track upgrade requests</div>
                </div>
              </div>
              <button
                onClick={() => setShowInbox(false)}
                style={{
                  background: 'transparent', border: '1px solid rgba(255,255,255,0.12)',
                  color: '#888', padding: '6px 14px', borderRadius: '6px',
                  cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.8rem',
                  transition: 'all 0.15s'
                }}
                onMouseEnter={e => (e.currentTarget.style.color = '#fff')}
                onMouseLeave={e => (e.currentTarget.style.color = '#888')}
              >
                ✕ Close
              </button>
            </div>

            {/* Inbox content */}
            <div style={{ flex: 1, overflow: 'hidden', padding: '20px 24px 24px' }}>
              <UserInbox onUnreadChange={setInboxUnread} />
            </div>
          </div>
        </div>
      )}

      {/* Slide-in banner when admin sends new reply */}
      {isTrader && <UserInboxBanner onOpenInbox={() => setShowInbox(true)} />}

      {/* Voice Engine Settings Modal */}
      {showVoiceSettings && (
        <VoiceSettingsModal onClose={() => setShowVoiceSettings(false)} />
      )}

      {/* User-Facing Live Signal Activity Feed Side Drawer */}
      <LiveActivityFeed />
    </>
  );
};
