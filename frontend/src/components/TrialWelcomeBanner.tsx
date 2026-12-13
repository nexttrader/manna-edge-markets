import React, { useState, useEffect } from 'react';
import { useAuth } from '../context/AuthContext';
import { SKOOL_UPGRADE_URL } from '../config';

export const TrialWelcomeBanner: React.FC = () => {
  const { user, refreshProfile } = useAuth();
  const [dismissed, setDismissed] = useState(false);
  const [timeLeftStr, setTimeLeftStr] = useState<string>('');
  const [graceLeftStr, setGraceLeftStr] = useState<string>('');

  // 1. Live 24-hour disconnect grace countdown timer
  useEffect(() => {
    if (!user || !user.graceExpiresAt) {
      setGraceLeftStr('');
      return;
    }
    const targetTime = new Date(user.graceExpiresAt).getTime();

    const updateGraceTimer = () => {
      const diff = targetTime - Date.now();
      if (diff <= 0) {
        setGraceLeftStr('00h 00m 00s');
        refreshProfile();
        return;
      }
      const hours = Math.floor(diff / 3600000);
      const minutes = Math.floor((diff % 3600000) / 60000);
      const seconds = Math.floor((diff % 60000) / 1000);
      setGraceLeftStr(
        `${String(hours).padStart(2, '0')}h ${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`
      );
    };

    updateGraceTimer();
    const interval = setInterval(updateGraceTimer, 1000);
    return () => clearInterval(interval);
  }, [user?.graceExpiresAt]);

  // 2. Live trial / access_expires_at countdown timer
  const effectiveTrialExpiry = user?.accessExpiresAt || user?.trialExpiresAt;
  useEffect(() => {
    if (!user || !effectiveTrialExpiry) {
      setTimeLeftStr('');
      return;
    }
    const targetTime = new Date(effectiveTrialExpiry).getTime();

    const updateTimer = () => {
      const diff = targetTime - Date.now();
      if (diff <= 0) {
        setTimeLeftStr('Expired');
        refreshProfile();
        return;
      }

      const days = Math.floor(diff / 86400000);
      const hours = Math.floor((diff % 86400000) / 3600000);
      const minutes = Math.floor((diff % 3600000) / 60000);
      const seconds = Math.floor((diff % 60000) / 1000);

      setTimeLeftStr(`${days}d ${hours}h ${minutes}m ${seconds}s Left`);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 1000);
    return () => clearInterval(interval);
  }, [effectiveTrialExpiry]);

  if (!user || user.role === 'admin' || user.role === 'super_admin') return null;

  // PRIORITY 1: 24-Hour Grace Countdown Banner (when Skool/Stripe membership disconnected)
  if (user.graceExpiresAt && new Date(user.graceExpiresAt).getTime() > Date.now()) {
    return (
      <div
        className="font-mono"
        style={{
          background: 'linear-gradient(135deg, rgba(245, 158, 11, 0.22), rgba(239, 68, 68, 0.24))',
          border: '1px solid #f59e0b',
          borderRadius: '10px',
          padding: '16px 20px',
          marginBottom: '20px',
          color: '#fff',
          boxShadow: '0 0 24px rgba(245, 158, 11, 0.25)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: '1 1 360px' }}>
          <span style={{ fontSize: '1.9rem' }}>⏳</span>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, color: '#fbbf24', fontSize: '0.98rem', fontWeight: 900 }}>
                MEMBERSHIP DISCONNECTED — 24-HOUR GRACE PERIOD ACTIVE
              </h3>
              <span
                style={{
                  background: '#ef4444',
                  color: '#fff',
                  padding: '3px 9px',
                  borderRadius: '4px',
                  fontSize: '0.78rem',
                  fontWeight: 900,
                }}
              >
                ⏱️ {graceLeftStr || '24h Left'}
              </span>
            </div>
            <p style={{ margin: '5px 0 0 0', fontSize: '0.82rem', color: '#f1f5f9', lineHeight: '1.45' }}>
              Your Kingdom Day Traders membership on Skool has been disconnected. Renew or upgrade within the next{' '}
              <strong>{graceLeftStr || '24 hours'}</strong> to keep your Manna Edge Markets &amp; EdgeFinder access active without interruption.
            </p>
          </div>
        </div>

        <a
          href={SKOOL_UPGRADE_URL}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            background: 'linear-gradient(135deg, #f5e096 0%, #d4af37 52%, #b8860b 100%)',
            color: '#09090b',
            padding: '10px 18px',
            borderRadius: '6px',
            textDecoration: 'none',
            fontSize: '0.82rem',
            fontWeight: 900,
            whiteSpace: 'nowrap',
            boxShadow: '0 4px 14px rgba(212, 175, 55, 0.35)',
          }}
        >
          👑 Renew on Skool →
        </a>
      </div>
    );
  }

  // PRIORITY 2: 7-Day Trial Pass / Active Trial Countdown Banner
  if (user.isTrial && !user.trialExpired && !dismissed) {
    const isKdt7Day = user.membershipTier === 'trial_7day' || (user.membershipSource || '').startsWith('skool');
    const hasCustomTrial = Boolean(user.customFeatures?.trialName);
    const trialName = isKdt7Day
      ? '7-DAY FULL ACCESS PASS'
      : user.customFeatures?.trialName || 'VIP PASS';
    const displayTimeLeft =
      timeLeftStr ||
      (user.trialDaysRemaining !== undefined ? `${user.trialDaysRemaining} Days Left` : '7 Days Left');

    const bgStyle =
      isKdt7Day || hasCustomTrial
        ? 'linear-gradient(135deg, rgba(255, 215, 0, 0.18), rgba(123, 31, 162, 0.24))'
        : 'linear-gradient(135deg, rgba(224, 86, 253, 0.25), rgba(0, 229, 255, 0.2))';
    const borderStyle = isKdt7Day || hasCustomTrial ? '1px solid #ffd700' : '1px solid #e056fd';
    const shadowStyle = isKdt7Day || hasCustomTrial ? '0 0 20px rgba(255, 215, 0, 0.2)' : '0 0 20px rgba(224, 86, 253, 0.25)';
    const badgeBg = isKdt7Day || hasCustomTrial ? '#ffd700' : '#e056fd';
    const badgeColor = '#090314';

    const desc = isKdt7Day
      ? 'You have full Manna Edge Markets & EdgeFinder access for 7 days. Upgrade to a monthly plan on Skool anytime before your pass expires so your signals never skip a beat.'
      : hasCustomTrial
        ? `Your custom VIP trial profile is active. Tier Access: ${user.tier === 'futures_forex' ? 'Futures & Forex' : user.tier === 'forex_only' ? 'Forex Only' : 'Free'}. Max Signals: ${user.customFeatures?.maxSignals || 'Unlimited'}. Strategy Limit: ${user.customFeatures?.strategyAccess || 'Institutional'}.`
        : 'We completely rebuilt Manna Edge Markets with institutional-grade scanning & automated bias engines! Enjoy your VIP Access (All CME Futures & Forex signals) on us.';

    return (
      <div
        className="font-mono"
        style={{
          background: bgStyle,
          border: borderStyle,
          borderRadius: '10px',
          padding: '16px 20px',
          marginBottom: '20px',
          color: '#fff',
          boxShadow: shadowStyle,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: '1 1 340px' }}>
          <span style={{ fontSize: '2rem' }}>{isKdt7Day || hasCustomTrial ? '👑' : '🎁'}</span>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
              <h3 style={{ margin: 0, color: isKdt7Day || hasCustomTrial ? '#ffd700' : '#e056fd', fontSize: '1rem', fontWeight: 900 }}>
                {isKdt7Day ? `YOUR ${trialName} IS ACTIVE` : `WELCOME BACK! YOUR ${trialName.toUpperCase()} IS ACTIVE`}
              </h3>
              <span style={{ background: badgeBg, color: badgeColor, padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: 900 }}>
                ⏱️ {displayTimeLeft}
              </span>
            </div>
            <p style={{ margin: '4px 0 0 0', fontSize: '0.82rem', color: '#e2e8f0', lineHeight: '1.4' }}>
              {desc}
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {isKdt7Day && (
            <a
              href={SKOOL_UPGRADE_URL}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                background: 'linear-gradient(135deg, #f5e096 0%, #d4af37 52%, #b8860b 100%)',
                color: '#09090b',
                padding: '7px 14px',
                borderRadius: '5px',
                textDecoration: 'none',
                fontSize: '0.78rem',
                fontWeight: 900,
                whiteSpace: 'nowrap',
              }}
            >
              Upgrade on Skool →
            </a>
          )}
          <button
            onClick={() => setDismissed(true)}
            style={{
              background: 'rgba(255,255,255,0.1)',
              border: '1px solid rgba(255,255,255,0.2)',
              color: '#ccc',
              padding: '6px 12px',
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '0.75rem',
              fontWeight: 700,
            }}
          >
            Dismiss ✖
          </button>
        </div>
      </div>
    );
  }

  // PRIORITY 3: Friendly Monthly Renewal Heads-Up (within 3 days of billingRenewalAt)
  if (!user.isTrial && user.status === 'active' && user.billingRenewalAt && !dismissed) {
    const renewalMs = new Date(user.billingRenewalAt).getTime();
    const diffMs = renewalMs - Date.now();
    const daysLeft = Math.ceil(diffMs / 86400000);
    if (diffMs > 0 && daysLeft <= 3) {
      return (
        <div
          className="font-mono"
          style={{
            background: 'linear-gradient(135deg, rgba(0, 229, 255, 0.14), rgba(212, 175, 55, 0.16))',
            border: '1px solid rgba(0, 229, 255, 0.45)',
            borderRadius: '10px',
            padding: '14px 18px',
            marginBottom: '20px',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '12px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: '1 1 320px' }}>
            <span style={{ fontSize: '1.6rem' }}>🔔</span>
            <div>
              <h3 style={{ margin: 0, color: '#00e5ff', fontSize: '0.92rem', fontWeight: 900 }}>
                FRIENDLY HEADS-UP: MEMBERSHIP RENEWS IN {daysLeft} DAY{daysLeft > 1 ? 'S' : ''}
              </h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '0.8rem', color: '#cbd5e1', lineHeight: '1.4' }}>
                Your monthly Kingdom Day Traders plan renews automatically soon. Just make sure your card on Skool is up to date so your Manna Edge access stays uninterrupted.
              </p>
            </div>
          </div>

          <button
            onClick={() => setDismissed(true)}
            style={{
              background: 'rgba(255,255,255,0.1)',
              border: '1px solid rgba(255,255,255,0.2)',
              color: '#cbd5e1',
              padding: '6px 12px',
              borderRadius: '4px',
              cursor: 'pointer',
              fontSize: '0.75rem',
              fontWeight: 700,
            }}
          >
            Got it ✖
          </button>
        </div>
      );
    }
  }

  return null;
};
