import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { ThemeToggle } from '../components/ThemeToggle';
import { API_BASE, BOOK_DEMO_URL, SKOOL_UPGRADE_URL } from '../config';
import './LoginPage.css';

export interface LoginPageProps {
  initialMode?: 'login' | 'demo' | 'reset';
}

export const LoginPage: React.FC<LoginPageProps> = ({ initialMode }) => {
  const navigate = useNavigate();
  const location = useLocation();
  const { login } = useAuth();

  const searchParams = new URLSearchParams(location.search);
  const urlResetToken = searchParams.get('token') || searchParams.get('resetToken') || '';
  const isResetMode =
    initialMode === 'reset' ||
    location.pathname === '/reset-password' ||
    Boolean(urlResetToken);

  const isExplicitDemo =
    !isResetMode &&
    (initialMode === 'demo' ||
      location.pathname === '/signup' ||
      location.pathname === '/trial' ||
      searchParams.get('signup') === 'true' ||
      searchParams.get('trial') === 'true' ||
      searchParams.get('demo') === 'true');

  // Auth Flow Steps: 'email' | 'create_password' | 'enter_password' | 'forgot_password' | 'reset_password' | 'book_demo' | 'access_expired'
  const [step, setStep] = useState<'email' | 'create_password' | 'enter_password' | 'forgot_password' | 'reset_password' | 'book_demo' | 'access_expired'>(
    isResetMode ? 'reset_password' : isExplicitDemo ? 'book_demo' : 'email'
  );
  const [expiredNotice, setExpiredNotice] = useState<{ message: string; upgradeUrl: string } | null>(null);
  const [resetToken, setResetToken] = useState(urlResetToken);
  const [resetNotice, setResetNotice] = useState<{ delivered: boolean; message: string } | null>(null);
  const [resetTokenState, setResetTokenState] = useState<'checking' | 'valid' | 'invalid'>('checking');

  const urlEmail = searchParams.get('email') || '';
  const [email, setEmail] = useState(urlEmail);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [unregisteredEmail, setUnregisteredEmail] = useState<string | null>(null);

  const [userInfo, setUserInfo] = useState<{
    name: string;
    isTrial?: boolean;
    trialDaysRemaining?: number;
    trialExpiresAt?: string;
    customFeatures?: any;
    role?: string;
    tier?: string;
    membershipTier?: string;
    membershipSource?: string;
    accessExpiresAt?: string;
    graceExpiresAt?: string;
    billingRenewalAt?: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Verify password reset token when opening /reset-password?token=...
  useEffect(() => {
    if (step !== 'reset_password') return;
    if (!resetToken) {
      setResetTokenState('invalid');
      setError('No reset token found in this link. Request a new password reset below.');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        setResetTokenState('checking');
        setError(null);
        const res = await fetch(`${API_BASE}/api/admin/auth/verify-reset-token?token=${encodeURIComponent(resetToken)}`);
        const data = await res.json();
        if (cancelled) return;

        if (res.status === 403 && (data.code === 'ACCESS_EXPIRED' || data.code === 'MEMBERSHIP_INACTIVE' || data.code === 'GRACE_EXPIRED' || data.code === 'ACCOUNT_PAUSED')) {
          setExpiredNotice({
            message: data.error || 'Only active Manna Edge Markets members can reset a password.',
            upgradeUrl: data.upgradeUrl || SKOOL_UPGRADE_URL,
          });
          setStep('access_expired');
          return;
        }

        if (!res.ok || !data.valid) {
          setResetTokenState('invalid');
          setError(data.error || 'This password reset link is invalid or has expired.');
          return;
        }

        setEmail(data.email || '');
        setUserInfo({ name: data.name || 'Member' });
        setResetTokenState('valid');
      } catch (err: any) {
        if (cancelled) return;
        setResetTokenState('invalid');
        setError(err.message || 'Unable to verify reset link right now.');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [step, resetToken]);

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

      if (data.status === 'access_expired' || data.status === 'inactive') {
        setUnregisteredEmail(null);
        setExpiredNotice({
          message:
            data.message ||
            'Your Manna Edge Markets access has expired or is currently inactive. Upgrade or renew on Skool to unlock instant access.',
          upgradeUrl: data.upgradeUrl || SKOOL_UPGRADE_URL,
        });
        setStep('access_expired');
      } else if (data.status === 'preloaded_first_login') {
        setUnregisteredEmail(null);
        setUserInfo({
          name: data.name,
          isTrial: data.isTrial,
          trialDaysRemaining: data.trialDaysRemaining,
          trialExpiresAt: data.trialExpiresAt,
          role: data.role,
          tier: data.tier,
          membershipTier: data.membershipTier,
          membershipSource: data.membershipSource,
          accessExpiresAt: data.accessExpiresAt,
          graceExpiresAt: data.graceExpiresAt,
          billingRenewalAt: data.billingRenewalAt,
        });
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
          customFeatures: data.customFeatures,
          membershipTier: data.membershipTier,
          membershipSource: data.membershipSource,
          accessExpiresAt: data.accessExpiresAt,
          graceExpiresAt: data.graceExpiresAt,
          billingRenewalAt: data.billingRenewalAt,
        });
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
        activeUser.customFeatures,
        {
          token: data.token,
          status: activeUser.status,
          membershipTier: activeUser.membershipTier,
          membershipSource: activeUser.membershipSource,
          accessExpiresAt: activeUser.accessExpiresAt,
          billingRenewalAt: activeUser.billingRenewalAt,
          graceExpiresAt: activeUser.graceExpiresAt,
          revokedReason: activeUser.revokedReason,
        }
      );
      navigate(activeUser.role === 'admin' || activeUser.role === 'super_admin' ? '/admin' : '/dashboard');
    } catch (err: any) {
      setLoading(false);
      setError(err.message || 'Failed to save password');
    }
  };

  // Step 2B: Sign In Existing Member (verified server-side with active session token)
  const handleSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const res = await fetch(`${API_BASE}/api/admin/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), password })
      });

      const data = await res.json();
      setLoading(false);

      if (res.status === 403 && (data.code === 'ACCESS_EXPIRED' || data.code === 'MEMBERSHIP_INACTIVE' || data.code === 'GRACE_EXPIRED')) {
        setExpiredNotice({
          message: data.error || 'Your access has expired. Upgrade on Skool to continue.',
          upgradeUrl: data.upgradeUrl || SKOOL_UPGRADE_URL,
        });
        setStep('access_expired');
        return;
      }

      if (!res.ok || !data.success) {
        setError(data.error || 'Incorrect password. Please try again.');
        return;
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
        activeUser.customFeatures,
        {
          token: data.token,
          status: activeUser.status,
          membershipTier: activeUser.membershipTier,
          membershipSource: activeUser.membershipSource,
          accessExpiresAt: activeUser.accessExpiresAt,
          billingRenewalAt: activeUser.billingRenewalAt,
          graceExpiresAt: activeUser.graceExpiresAt,
          revokedReason: activeUser.revokedReason,
        }
      );
      navigate(activeUser.role === 'admin' || activeUser.role === 'super_admin' ? '/admin' : '/dashboard');
    } catch (err: any) {
      setLoading(false);
      setError(err.message || 'Unable to sign in right now. Please try again.');
    }
  };

  // Step 2E: Request Self-Service Password Reset (active members only)
  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }

    try {
      setLoading(true);
      setError(null);
      setResetNotice(null);

      const res = await fetch(`${API_BASE}/api/admin/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: trimmedEmail }),
      });

      const data = await res.json();
      setLoading(false);

      if (res.status === 403 && (data.code === 'ACCESS_EXPIRED' || data.code === 'MEMBERSHIP_INACTIVE' || data.code === 'GRACE_EXPIRED' || data.code === 'ACCOUNT_PAUSED')) {
        setExpiredNotice({
          message: data.error || 'Only active Manna Edge Markets members can reset a password.',
          upgradeUrl: data.upgradeUrl || SKOOL_UPGRADE_URL,
        });
        setStep('access_expired');
        return;
      }

      if (!res.ok || !data.success) {
        setError(data.error || 'Unable to request password reset right now.');
        return;
      }

      setResetNotice({
        delivered: Boolean(data.delivered),
        message: data.message || 'Password reset instructions have been processed.',
      });
    } catch (err: any) {
      setLoading(false);
      setError(err.message || 'Unable to request password reset right now.');
    }
  };

  // Step 2F: Complete Password Reset with single-use token
  const handleCompletePasswordReset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password || password.length < 6) {
      setError('Please choose a password with at least 6 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match. Please re-enter your password.');
      return;
    }

    try {
      setLoading(true);
      setError(null);

      const res = await fetch(`${API_BASE}/api/admin/auth/reset-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: resetToken, newPassword: password }),
      });

      const data = await res.json();
      setLoading(false);

      if (res.status === 403 && (data.code === 'ACCESS_EXPIRED' || data.code === 'MEMBERSHIP_INACTIVE' || data.code === 'GRACE_EXPIRED' || data.code === 'ACCOUNT_PAUSED')) {
        setExpiredNotice({
          message: data.error || 'Only active Manna Edge Markets members can reset a password.',
          upgradeUrl: data.upgradeUrl || SKOOL_UPGRADE_URL,
        });
        setStep('access_expired');
        return;
      }

      if (!res.ok || !data.success) {
        setError(data.error || 'Failed to reset password. Please request a new reset link.');
        return;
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
        activeUser.customFeatures,
        {
          token: data.token,
          status: activeUser.status,
          membershipTier: activeUser.membershipTier,
          membershipSource: activeUser.membershipSource,
          accessExpiresAt: activeUser.accessExpiresAt,
          billingRenewalAt: activeUser.billingRenewalAt,
          graceExpiresAt: activeUser.graceExpiresAt,
          revokedReason: activeUser.revokedReason,
        }
      );
      navigate(activeUser.role === 'admin' || activeUser.role === 'super_admin' ? '/admin' : '/dashboard');
    } catch (err: any) {
      setLoading(false);
      setError(err.message || 'Unable to reset password right now.');
    }
  };

  const handleResetStep = () => {
    setStep('email');
    setPassword('');
    setConfirmPassword('');
    setUnregisteredEmail(null);
    setResetNotice(null);
    setResetToken('');
    setError(null);
  };

  return (
    <div className="login-page-container">
      <div className="login-backdrop-glow" />
      <div style={{ position: 'fixed', top: 16, right: 16, zIndex: 50 }}>
        <ThemeToggle />
      </div>

      <div className="v2-login-split">
        <div className="v2-login-hero">
          <Link to="/" className="v2-login-brand">
            <span className="logo-emblem">M</span>
            <span className="font-mono v2-login-brand-name">MANNA EDGE MARKETS</span>
          </Link>
          <span className="v2-login-kicker font-mono">● INSTITUTIONAL ACCESS</span>
          <h1 className="v2-login-h1">
            Stop Guessing.<br />
            <span>Trade With Clarity.</span>
          </h1>
          <p className="v2-login-copy">
            Access ranked 56-asset conviction scores, real-time killzone setups, entry proximity alerts, and full EdgeFinder Pro analytics.
          </p>
        </div>

      <div className="login-card glass-card animate-scale-up">
        {/* Logo Header */}
        <div className="login-header">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
            <h2 className="v2-login-card-title">Member Access</h2>
            <span className="v2-login-chip font-mono">Email First</span>
          </div>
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
                  ) : userInfo?.membershipTier === 'trial_7day' ? (
                    <>Your <strong>7-Day Full Access Pass</strong> is active! Create your password below to launch Manna Edge Markets.</>
                  ) : userInfo?.membershipTier === 'fast_track_2mo' ? (
                    <>Your <strong>2-Month Fast Track Access</strong> is active! Create your password below to launch Manna Edge Markets.</>
                  ) : userInfo?.membershipTier === 'premium' || userInfo?.membershipTier === 'vip' ? (
                    <>Your <strong>Kingdom Day Traders {userInfo.membershipTier.toUpperCase()} Membership</strong> is active! Create your password below to launch Manna Edge Markets.</>
                  ) : userInfo?.isTrial ? (
                    <>Welcome back! Set your password below to activate your <strong>VIP Pass Access</strong>.</>
                  ) : (
                    <>Welcome! Set your password below to activate your <strong>Full Membership Access</strong>. Once set, you&apos;ll be able to log in normally moving forward.</>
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

            <button type="submit" className="btn-submit font-mono" disabled={loading}>
              {loading ? 'Signing In...' : '🚀 Sign In to Trading Desk'}
            </button>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
              <button
                type="button"
                onClick={handleResetStep}
                className="btn-back-step font-mono"
                style={{ padding: '6px 0', marginTop: 0 }}
              >
                ← Change Email
              </button>
              <button
                type="button"
                onClick={() => {
                  setPassword('');
                  setConfirmPassword('');
                  setResetNotice(null);
                  setError(null);
                  setStep('forgot_password');
                }}
                className="btn-back-step font-mono"
                style={{ padding: '6px 0', marginTop: 0, color: '#f5e096', fontWeight: 700 }}
              >
                Forgot password?
              </button>
            </div>
            <p className="font-mono" style={{ margin: 0, fontSize: '0.72rem', color: '#94a3b8', textAlign: 'center' }}>
              Your email address is your login — there is no separate username.
            </p>
          </form>
        )}

        {/* STEP 2E: FORGOT PASSWORD REQUEST (ACTIVE MEMBERS ONLY) */}
        {step === 'forgot_password' && (
          <form onSubmit={handleForgotPassword} className="login-form">
            <div className="welcome-banner glass-card font-mono">
              <div className="welcome-icon">🔐</div>
              <div>
                <h4>Reset Your Password</h4>
                <p>Available for verified active Manna Edge Markets members. Your email is your login (no separate username).</p>
              </div>
            </div>

            {resetNotice && (
              <div
                className="font-mono"
                style={{
                  background: 'rgba(16, 185, 129, 0.14)',
                  border: '1px solid rgba(16, 185, 129, 0.5)',
                  color: '#a7f3d0',
                  padding: '12px 14px',
                  borderRadius: '8px',
                  fontSize: '0.82rem',
                  lineHeight: 1.5,
                }}
              >
                {resetNotice.message}
              </div>
            )}

            <div className="form-group">
              <label className="font-mono">Active Member Email</label>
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
              {loading ? 'Verifying Membership...' : 'Send Reset Link'}
            </button>

            <button type="button" onClick={handleResetStep} className="btn-back-step font-mono">
              ← Back to Sign In
            </button>
          </form>
        )}

        {/* STEP 2F: SET NEW PASSWORD FROM SINGLE-USE RESET LINK */}
        {step === 'reset_password' && (
          <form onSubmit={handleCompletePasswordReset} className="login-form">
            {resetTokenState === 'checking' && (
              <div className="welcome-banner glass-card font-mono">
                <div className="welcome-icon">⏳</div>
                <div>
                  <h4>Verifying Reset Link...</h4>
                  <p>Checking link validity and confirming your active Manna Edge Markets membership.</p>
                </div>
              </div>
            )}

            {resetTokenState === 'invalid' && (
              <>
                <button
                  type="button"
                  className="btn-submit font-mono"
                  onClick={() => {
                    setError(null);
                    setResetNotice(null);
                    setResetToken('');
                    setStep('forgot_password');
                  }}
                >
                  Request a New Reset Link
                </button>
                <button type="button" onClick={handleResetStep} className="btn-back-step font-mono">
                  ← Back to Sign In
                </button>
              </>
            )}

            {resetTokenState === 'valid' && (
              <>
                <div className="welcome-banner glass-card font-mono">
                  <div className="welcome-icon">🔑</div>
                  <div>
                    <h4>Set a New Password</h4>
                    <p>Verified active member: <strong>{userInfo?.name || email}</strong>. Choose a new password (at least 6 characters).</p>
                  </div>
                </div>

                <div className="form-group">
                  <label className="font-mono">Account Email</label>
                  <input type="text" value={email} disabled className="font-mono disabled-input" />
                </div>

                <div className="form-group">
                  <label className="font-mono">New Password</label>
                  <input
                    type="password"
                    placeholder="At least 6 characters"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="font-mono"
                    minLength={6}
                    autoFocus
                    required
                  />
                </div>

                <div className="form-group">
                  <label className="font-mono">Confirm New Password</label>
                  <input
                    type="password"
                    placeholder="Re-enter new password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    className="font-mono"
                    minLength={6}
                    required
                  />
                </div>

                <button type="submit" className="btn-submit font-mono" disabled={loading}>
                  {loading ? 'Saving Password...' : 'Save New Password & Sign In'}
                </button>
              </>
            )}
          </form>
        )}

        {/* STEP 2D: EXPIRED TRIAL OR INACTIVE MEMBERSHIP — UPGRADE ON SKOOL */}
        {step === 'access_expired' && (
          <div className="login-form">
            <div
              className="welcome-banner glass-card font-mono"
              style={{ border: '1px solid rgba(255, 215, 0, 0.55)', background: 'rgba(255, 215, 0, 0.08)' }}
            >
              <div className="welcome-icon">🔒</div>
              <div>
                <h4 style={{ color: '#ffd700', margin: '0 0 4px 0' }}>
                  Membership Upgrade Required
                </h4>
                <p style={{ margin: 0, fontSize: '0.82rem', color: '#e2e8f0', lineHeight: 1.5 }}>
                  {expiredNotice?.message ||
                    'Your Manna Edge Markets pass has ended or your membership is inactive. Upgrade or renew on Skool to restore full access immediately.'}
                </p>
              </div>
            </div>

            <a
              href={expiredNotice?.upgradeUrl || SKOOL_UPGRADE_URL}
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
              <span>👑 Upgrade / Renew on Skool →</span>
            </a>

            <button type="button" onClick={handleResetStep} className="btn-back-step font-mono">
              ← Try Another Email
            </button>
          </div>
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
    </div>
  );
};
