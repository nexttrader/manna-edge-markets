import React, { useState } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ThemeToggle } from '../components/ThemeToggle';
import { API_BASE, BOOK_DEMO_URL } from '../config';
import './LoginPage.css';

export interface LoginPageProps {
  initialMode?: 'login' | 'demo';
}

export const LoginPage: React.FC<LoginPageProps> = ({ initialMode }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();

  const isExplicitDemo =
    initialMode === 'demo' ||
    location.pathname === '/signup' ||
    location.pathname === '/trial' ||
    new URLSearchParams(location.search).get('signup') === 'true' ||
    new URLSearchParams(location.search).get('trial') === 'true' ||
    new URLSearchParams(location.search).get('demo') === 'true';

  // Auth Flow Steps: 'email' | 'create_password' | 'enter_password' | 'book_demo'
  const [step, setStep] = useState<'email' | 'create_password' | 'enter_password' | 'book_demo'>(
    isExplicitDemo ? 'book_demo' : 'email'
  );

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [role, setRole] = useState<'trader' | 'admin' | 'super_admin'>('trader');
  const [tier, setTier] = useState<'free' | 'forex_only' | 'futures_forex'>('futures_forex');
  const [unregisteredEmail, setUnregisteredEmail] = useState<string | null>(null);

  const [userInfo, setUserInfo] = useState<{
    name: string;
    isTrial?: boolean;
    trialDaysRemaining?: number;
    trialExpiresAt?: string;
    customFeatures?: any;
    role?: string;
    tier?: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Check Email
  const handleCheckEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const res = await fetch(`${API_BASE}/api/admin/auth/check-email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail })
      });

      const data = await res.json();
      setLoading(false);

      if (!res.ok) {
        throw new Error(data.error || 'Failed to verify email');
      }

      if (data.status === 'preloaded_first_login') {
        setUnregisteredEmail(null);
        setUserInfo({
          name: data.name,
          isTrial: data.isTrial,
          trialDaysRemaining: data.trialDaysRemaining,
          role: data.role,
          tier: data.tier
        });
        setRole(data.role || 'trader');
        setTier(data.tier || 'futures_forex');
        setStep('create_password');
      } else if (data.status === 'existing_member') {
        setUnregisteredEmail(null);
        setUserInfo({
          name: data.name,
          role: data.role,
          tier: data.tier,
          isTrial: data.isTrial,
          trialDaysRemaining: data.trialDaysRemaining,
          trialExpiresAt: data.trialExpiresAt,
          customFeatures: data.customFeatures
        });
        setRole(data.role || 'trader');
        setTier(data.tier || 'futures_forex');
        setStep('enter_password');
      } else {
        setUnregisteredEmail(trimmedEmail);
        setStep('book_demo');
      }
    } catch (err: any) {
      setLoading(false);
      setError(err.message || 'Error checking email address');
    }
  };

  // Step 2A: Create First Password for Preloaded Member
  const handleSetupFirstPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || password.length < 4) {
      setError('Please enter a password with at least 4 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter your password.');
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const res = await fetch(`${API_BASE}/api/admin/auth/setup-first-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password })
      });

      const data = await res.json();
      setLoading(false);

      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to save password');
      }

      const activeUser = data.user;
      login(
        activeUser.email,
        activeUser.role,
        activeUser.name,
        activeUser.tier,
        activeUser.mustChangePassword,
        activeUser.isTrial,
        activeUser.trialDaysRemaining,
        activeUser.trialExpired,
        activeUser.trialExpiresAt,
        activeUser.customFeatures
      );
      navigate(activeUser.role === 'admin' || activeUser.role === 'super_admin' ? '/admin' : '/dashboard');
    } catch (err: any) {
      setLoading(false);
      setError(err.message || 'Failed to save password');
    }
  };

  // Step 2B: Sign In Existing Member
  const handleSignIn = (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Please enter your password.');
      return;
    }
    setError(null);
    login(
      email.trim(),
      role,
      userInfo?.name || 'Institutional Trader',
      tier,
      false,
      userInfo?.isTrial,
      userInfo?.trialDaysRemaining,
      false,
      userInfo?.trialExpiresAt,
      userInfo?.customFeatures
    );
    navigate(role === 'admin' || role === 'super_admin' ? '/admin' : '/dashboard');
  };

  const handleResetStep = () => {
    setStep('email');
    setPassword('');
    setConfirmPassword('');
    setUnregisteredEmail(null);
    setError(null);
  };

  return (
    <div className="login-page-container">
      <div className="login-backdrop-glow" />
      <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 50 }}>
        <ThemeToggle />
      </div>

      <div className="login-card glass-card animate-scale-up">
        {/* Logo Header */}
        <div className="login-header">
          <Link to="/" className="login-logo-link">
            <div className="login-logo-emblem">⚡</div>
            <h1 className="login-logo-text font-mono">MANNA EDGE MARKETS</h1>
          </Link>
          <p className="login-subtitle">Institutional Killzone Discovery Engine &amp; Multi-Timeframe Trading Desk</p>
        </div>

        {/* Toggle Mode Tabs for Sign In vs Book a Demo */}
        <div style={{ display: 'flex', gap: '8px', marginBottom: '20px', background: 'rgba(255,255,255,0.05)', padding: '4px', borderRadius: '8px' }}>
          <button
            type="button"
            onClick={() => {
              setStep('email');
              setUnregisteredEmail(null);
              setError(null);
            }}
            style={{
              flex: 1,
              padding: '10px 12px',
              borderRadius: '6px',
              border: 'none',
              background: step !== 'book_demo' ? 'rgba(0, 229, 255, 0.2)' : 'transparent',
              color: step !== 'book_demo' ? '#00e5ff' : '#888',
              fontWeight: 800,
              fontSize: '0.85rem',
              cursor: 'pointer'
            }}
          >
            🔑 Member Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setStep('book_demo');
              setError(null);
            }}
            style={{
              flex: 1,
              padding: '10px 12px',
              borderRadius: '6px',
              border: 'none',
              background: step === 'book_demo' ? 'linear-gradient(135deg, rgba(245,224,150,0.28), rgba(212,175,55,0.28))' : 'transparent',
              color: step === 'book_demo' ? '#f5e096' : '#888',
              fontWeight: 800,
              fontSize: '0.85rem',
              cursor: 'pointer'
            }}
          >
            📅 Book a Demo
          </button>
        </div>

        {error && <div className="login-error-msg">{error}</div>}

        {/* STEP 1: ENTER EMAIL */}
        {step === 'email' && (
          <form onSubmit={handleCheckEmail} className="login-form">
            <div className="form-group">
              <label className="font-mono">Enter Your Member Email</label>
              <input
                type="email"
                placeholder="name@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="font-mono"
                autoFocus
                required
              />
            </div>

            <button type="submit" className="btn-submit font-mono" disabled={loading}>
              {loading ? 'Checking Member Status...' : 'Continue ➔'}
            </button>

            <div style={{ marginTop: '18px', textAlign: 'center', fontSize: '0.85rem', color: '#94a3b8' }}>
              <span>New to Manna Edge Markets? </span>
              <a
                href={BOOK_DEMO_URL}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: '#f5e096', fontWeight: 800, textDecoration: 'underline' }}
              >
                Book a Live Demo ➔
              </a>
            </div>
          </form>
        )}

        {/* STEP 2A: FIRST TIME PRELOADED LOG-IN (CREATE PASSWORD) */}
        {step === 'create_password' && (
          <form onSubmit={handleSetupFirstPassword} className="login-form">
            <div className="welcome-banner glass-card font-mono">
              <div className="welcome-icon">
                {userInfo?.role === 'admin' || userInfo?.role === 'super_admin' ? '🛡️' : userInfo?.isTrial ? '🎟️' : '⚡'}
              </div>
              <div>
                <h4>Welcome, {userInfo?.name}!</h4>
                <p>
                  {userInfo?.role === 'admin' || userInfo?.role === 'super_admin' ? (
                    <>Set up your private password below to activate your <strong>Administrative Access</strong>.</>
                  ) : userInfo?.isTrial ? (
                    <>Welcome back! Set your password below to activate your <strong>VIP Pass Access</strong>.</>
                  ) : (
                    <>Welcome back! As part of our recent system upgrade, we kindly ask that you reset your password to restore your <strong>Full Membership Access</strong>. Once set, you&apos;ll be able to log in normally moving forward.</>
                  )}
                </p>
              </div>
            </div>

            <div className="form-group">
              <label className="font-mono">Account Email</label>
              <input type="text" value={email} disabled className="font-mono disabled-input" />
            </div>

            <div className="form-group">
              <label className="font-mono">Create New Password</label>
              <input
                type="password"
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="font-mono"
                autoFocus
                required
              />
            </div>

            <div className="form-group">
              <label className="font-mono">Confirm New Password</label>
              <input
                type="password"
                placeholder="••••••••••••"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className="font-mono"
                required
              />
            </div>

            <button type="submit" className="btn-submit font-mono" disabled={loading}>
              {loading ? 'Activating Account...' : '✨ Activate VIP Access & Launch'}
            </button>

            <button type="button" onClick={handleResetStep} className="btn-back-step font-mono">
              ← Change Email
            </button>
          </form>
        )}

        {/* STEP 2B: EXISTING MEMBER SIGN IN */}
        {step === 'enter_password' && (
          <form onSubmit={handleSignIn} className="login-form">
            <div className="welcome-banner glass-card font-mono">
              <div className="welcome-icon">👋</div>
              <div>
                <h4>Welcome Back, {userInfo?.name}!</h4>
                <p>Enter your password to sign in to your Trading Desk.</p>
              </div>
            </div>

            <div className="form-group">
              <label className="font-mono">Email</label>
              <input type="text" value={email} disabled className="font-mono disabled-input" />
            </div>

            <div className="form-group">
              <label className="font-mono">Password</label>
              <input
                type="password"
                placeholder="••••••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="font-mono"
                autoFocus
                required
              />
            </div>

            <button type="submit" className="btn-submit font-mono">
              🚀 Sign In to Trading Desk
            </button>

            <button type="button" onClick={handleResetStep} className="btn-back-step font-mono">
              ← Change Email
            </button>
          </form>
        )}

        {/* STEP 2C: BOOK A LIVE DEMO (REPLACES 14-DAY FREE TRIAL) */}
        {step === 'book_demo' && (
          <div className="login-form">
            <div
              className="welcome-banner glass-card font-mono"
              style={{ border: '1px solid rgba(212, 175, 55, 0.55)', background: 'rgba(212, 175, 55, 0.08)' }}
            >
              <div className="welcome-icon">📅</div>
              <div>
                <h4 style={{ color: '#f5e096', margin: '0 0 4px 0' }}>
                  {unregisteredEmail ? 'Member Account Not Found' : 'Book a Live Manna Edge Demo'}
                </h4>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#cbd5e1', lineHeight: 1.5 }}>
                  {unregisteredEmail ? (
                    <>
                      We didn&apos;t find an active member desk for <strong>{unregisteredEmail}</strong>. Book a free live walkthrough to see Manna Edge Markets in action and get onboarded.
                    </>
                  ) : (
                    <>
                      See plug-and-play Futures &amp; Forex entries, stop losses, and 2R–3R targets scanned live in real time — free walkthrough with zero pressure.
                    </>
                  )}
                </p>
              </div>
            </div>

            <a
              href={BOOK_DEMO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-submit font-mono"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '8px',
                textDecoration: 'none',
                background: 'linear-gradient(135deg, #f5e096 0%, #d4af37 52%, #b8860b 100%)',
                color: '#09090b',
                fontWeight: 900,
                textAlign: 'center',
                boxShadow: '0 10px 26px rgba(212, 175, 55, 0.32)'
              }}
            >
              <span>📅 Book Your Live Demo →</span>
            </a>

            <p style={{ textAlign: 'center', fontSize: '0.74rem', color: '#94a3b8', margin: '6px 0 0 0' }} className="font-mono">
              Opens manna.kingdomdaytraders.com/get-started
            </p>

            <div style={{ marginTop: '14px', textAlign: 'center', fontSize: '0.85rem', color: '#94a3b8' }}>
              <span>Already a member? </span>
              <button
                type="button"
                onClick={handleResetStep}
                style={{ background: 'none', border: 'none', color: '#00e5ff', fontWeight: 800, cursor: 'pointer', textDecoration: 'underline' }}
              >
                Sign in with your email ➔
              </button>
            </div>
          </div>
        )}

        <div style={{ marginTop: '20px', paddingTop: '16px', borderTop: '1px solid rgba(255,255,255,0.08)', textAlign: 'center' }}>
          <button
            type="button"
            onClick={() => {
              login('client@mannaedge.com', 'trader', 'Institutional Client (Demo)', 'futures_forex', false, true, 14, false, '2026-10-02T09:54:46.391Z');
              navigate('/dashboard');
            }}
            style={{
              width: '100%',
              padding: '11px 16px',
              borderRadius: '8px',
              border: '1px solid rgba(0, 229, 255, 0.4)',
              background: 'linear-gradient(135deg, rgba(0, 229, 255, 0.12), rgba(0, 112, 243, 0.12))',
              color: '#00e5ff',
              fontWeight: 800,
              cursor: 'pointer',
              fontSize: '0.88rem',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              transition: 'all 0.2s ease'
            }}
          >
            <span>⚡</span>
            <span>1-Click Client Demo Access (Explore Full Site)</span>
          </button>
        </div>

        <div className="login-footer">
          <Link to="/" className="back-link font-mono">← Back to Public Home</Link>
          <span className="copyright font-mono">© 2026 MANNA EDGE MARKETS</span>
        </div>
      </div>
    </div>
  );
};
