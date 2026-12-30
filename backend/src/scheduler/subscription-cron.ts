import cron from 'node-cron';
import { getAllUsers, pauseUserSubscription, resumeUserSubscription, upsertUser } from '../db/user-store.js';
import { sendNotificationToUser, recordAuditLog } from '../db/user-management-store.js';
import { evaluateAndSyncUserAccess, SKOOL_UPGRADE_URL } from '../auth/session-auth.js';
import { reconcileKajabiPurchases } from '../integrations/kajabi-sync.js';

/**
 * Fast sweep (runs every 5 minutes) to finalize expired 24-hour grace windows
 * and timed 7-day trial passes promptly, immediately invalidating sessions via SSE.
 */
export async function checkGraceAndTimedAccessExpirations(): Promise<{
  checkedCount: number;
  graceRevokedCount: number;
  timedExpiredCount: number;
}> {
  const users = await getAllUsers();
  let graceRevokedCount = 0;
  let timedExpiredCount = 0;

  for (const user of users) {
    if (user.role === 'admin' || user.role === 'super_admin') continue;
    const prevStatus = user.status;
    const hadGrace = Boolean(user.graceExpiresAt);
    const access = await evaluateAndSyncUserAccess(user);

    if (!access.allowed && prevStatus === 'active') {
      if (access.code === 'GRACE_EXPIRED' && hadGrace) {
        graceRevokedCount++;
        await sendNotificationToUser(
          user.id,
          '24-Hour Grace Period Ended',
          `Your 24-hour grace window has concluded and Manna Edge Markets access is now paused. Renew on Skool (${SKOOL_UPGRADE_URL}) anytime to unlock instant access.`,
          'sub_expiring'
        ).catch(() => {});
      } else if (access.code === 'ACCESS_EXPIRED') {
        timedExpiredCount++;
      }
    }
  }

  return { checkedCount: users.length, graceRevokedCount, timedExpiredCount };
}

export async function checkSubscriptionAndTrialExpirations(): Promise<{
  checkedCount: number;
  autoResumedCount: number;
  expiredTrialsCount: number;
  notificationsSentCount: number;
}> {
  const users = await getAllUsers();
  const now = Date.now();
  let autoResumedCount = 0;
  let expiredTrialsCount = 0;
  let notificationsSentCount = 0;

  for (const user of users) {
    // 1. Auto-resume paused subscriptions if pauseResumeDate has arrived
    if (user.status === 'paused' && user.pauseResumeDate) {
      const resumeTime = new Date(user.pauseResumeDate).getTime();
      if (now >= resumeTime) {
        await resumeUserSubscription(user.id);
        autoResumedCount++;
        await sendNotificationToUser(
          user.id,
          'Subscription Resumed',
          'Your subscription pause period has completed. Access to Manna Edge Markets has been automatically restored.',
          'sub_resumed'
        );
        notificationsSentCount++;
      }
    }

    // 2. Evaluate Trial Expirations & Warnings
    if (user.isTrial && user.trialExpiresAt) {
      const expiryMs = new Date(user.trialExpiresAt).getTime();
      const remainingMs = expiryMs - now;
      const daysLeft = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));

      if (remainingMs <= 0) {
        user.trialExpired = true;
        user.trialDaysRemaining = 0;
        user.status = 'expired';
        await upsertUser(user);
        expiredTrialsCount++;
        await sendNotificationToUser(
          user.id,
          'VIP Trial Expired',
          'Your VIP trial pass for Manna Edge Markets has expired. Upgrade your plan to continue accessing live signals.',
          'trial_expiring'
        );
        notificationsSentCount++;
      } else if (daysLeft === 7 || daysLeft === 3 || daysLeft === 1) {
        await sendNotificationToUser(
          user.id,
          `Trial Expiring in ${daysLeft} Day${daysLeft > 1 ? 's' : ''}`,
          `Your trial pass expires in ${daysLeft} day${daysLeft > 1 ? 's' : ''}. Secure your subscription to prevent signal access interruption.`,
          'trial_expiring'
        );
        notificationsSentCount++;
      }
    }

    // 3. Evaluate Paid Subscription Expirations & Warnings
    if (!user.isTrial && user.subscriptionEnd && user.status === 'active') {
      const expiryMs = new Date(user.subscriptionEnd).getTime();
      const remainingMs = expiryMs - now;
      const daysLeft = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));

      if (remainingMs <= 0) {
        user.status = 'expired';
        user.subscriptionStatus = 'expired';
        await upsertUser(user);
        await sendNotificationToUser(
          user.id,
          'Subscription Expired',
          'Your subscription to Manna Edge Markets has expired. Please renew to restore live market signal access.',
          'sub_expiring'
        );
        notificationsSentCount++;
      } else if (daysLeft === 7 || daysLeft === 3 || daysLeft === 1) {
        await sendNotificationToUser(
          user.id,
          `Subscription Expiring in ${daysLeft} Day${daysLeft > 1 ? 's' : ''}`,
          `Your subscription will expire in ${daysLeft} day${daysLeft > 1 ? 's' : ''}. Renew today to stay ahead of market killzones.`,
          'sub_expiring'
        );
        notificationsSentCount++;
      }
    }

    // 4. Friendly Upcoming Monthly Renewal Reminders (Skool / Stripe auto-renew members)
    if (!user.isTrial && user.status === 'active' && !user.graceExpiresAt && user.billingRenewalAt) {
      const renewalMs = new Date(user.billingRenewalAt).getTime();
      const remainingMs = renewalMs - now;
      const daysLeft = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));

      if (remainingMs <= 0 && user.autoRenew) {
        // Roll forward 30-day reminder cycle automatically for active auto-renewing Skool members
        user.billingRenewalAt = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();
        await upsertUser(user);
      } else if (daysLeft === 3 || daysLeft === 1) {
        await sendNotificationToUser(
          user.id,
          `Friendly Reminder: Membership Renews in ${daysLeft} Day${daysLeft > 1 ? 's' : ''}`,
          `Just a friendly heads-up — your monthly Kingdom Day Traders membership renews in ${daysLeft} day${daysLeft > 1 ? 's' : ''}. Make sure your payment method on Skool is up to date so your Manna Edge signals stay uninterrupted.`,
          'sub_expiring'
        );
        notificationsSentCount++;
      }
    }
  }

  if (autoResumedCount > 0 || expiredTrialsCount > 0 || notificationsSentCount > 0) {
    await recordAuditLog({
      adminEmail: 'System Cron Scheduler',
      adminRole: 'super_admin',
      action: 'CRON_EXPIRATION_RUN',
      detailsJson: JSON.stringify({ checkedCount: users.length, autoResumedCount, expiredTrialsCount, notificationsSentCount })
    });
  }

  return {
    checkedCount: users.length,
    autoResumedCount,
    expiredTrialsCount,
    notificationsSentCount
  };
}

export function startSubscriptionScheduler() {
  console.log('⏳ Starting Automated User Subscription & Trial Expiry Scheduler...');
  // Run daily at 00:00 midnight
  cron.schedule('0 0 * * *', async () => {
    try {
      console.log('⏰ Running daily User Subscription & Trial Expiry evaluation...');
      const res = await checkSubscriptionAndTrialExpirations();
      console.log(`✅ Subscription Cron completed: Checked ${res.checkedCount} users, Auto-resumed ${res.autoResumedCount}, Notifications sent ${res.notificationsSentCount}`);
    } catch (e: any) {
      console.error('⚠️ Error running subscription cron:', e.message);
    }
  });

  // Fast 5-minute sweep for 24-hour disconnect grace periods & timed 7-day trial cut-offs
  cron.schedule('*/5 * * * *', async () => {
    try {
      const res = await checkGraceAndTimedAccessExpirations();
      if (res.graceRevokedCount > 0 || res.timedExpiredCount > 0) {
        console.log(`🔒 Grace/Access sweep: revoked ${res.graceRevokedCount} expired grace accounts, expired ${res.timedExpiredCount} trials.`);
      }
    } catch (e: any) {
      console.error('⚠️ Error running 5-minute grace expiry sweep:', e.message);
    }
  });

  // 15-minute Kajabi Public API reconciliation (auto-catches PayPal & Stripe cancellations when KAJABI_API_KEY/SECRET are set)
  cron.schedule('*/15 * * * *', async () => {
    try {
      const res = await reconcileKajabiPurchases();
      if (res.ran && (res.revokedCount > 0 || res.reactivatedCount > 0)) {
        console.log(`🔄 Kajabi API sync: revoked ${res.revokedCount}, reactivated ${res.reactivatedCount} across ${res.offersChecked} offers.`);
      }
    } catch (e: any) {
      console.error('⚠️ Error running Kajabi API sync:', e.message);
    }
  });

  // Also run immediate pass on server start
  setTimeout(async () => {
    try {
      await checkGraceAndTimedAccessExpirations();
      await checkSubscriptionAndTrialExpirations();
    } catch (e: any) {
      console.error('⚠️ Error on initial subscription check:', e.message);
    }
  }, 5000);
}
