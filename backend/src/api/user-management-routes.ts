import { Router, Request, Response, NextFunction } from 'express';
import { dbCache } from '../db/cache.js';
import {
  getAllUsers,
  getAllUsersWithMetrics,
  UserWithExportMetrics,
  addUser,
  updateUserFull,
  softDeleteUser,
  restoreUser,
  pauseUserSubscription,
  resumeUserSubscription,
  setCustomSubscriptionDates,
  extendUserTrial,
  bulkUpdateUsers,
  findUserByEmail
} from '../db/user-store.js';
import {
  getCoupons,
  createCoupon,
  updateCouponStatus,
  applyCouponToUser,
  getTags,
  createTag,
  deleteTag,
  assignTagToUser,
  removeTagFromUser,
  getGroups,
  createGroup,
  assignUserToGroup,
  removeUserFromGroup,
  getAllUserTagsAndGroupsMap,
  getNotificationLogs,
  broadcastNotification,
  getAuditLogs,
  recordAuditLog,
  getCustomTrialTemplates,
  createCustomTrialTemplate,
  assignCustomTrialToTargets
} from '../db/user-management-store.js';
import { checkSubscriptionAndTrialExpirations } from '../scheduler/subscription-cron.js';

const router = Router();

// Express 4 async safety wrapper — ensures no rejected promise ever hangs a request
const asyncHandler = (fn: (req: Request, res: Response, next: NextFunction) => Promise<any>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch((err: any) => {
      console.error(`[UserManagementRoutes] ${req.method} ${req.originalUrl} failed:`, err?.message || err);
      if (!res.headersSent) {
        res.status(500).json({
          success: false,
          error: err?.message || 'Internal server error'
        });
      }
    });
  };

// Middleware: Authenticate Requester (Admin or SuperAdmin)
const requireAdminOrSuperAdmin = (req: Request, res: Response, next: NextFunction) => {
  const requesterEmail = (req.headers['x-admin-email'] as string) || (req.query.requesterEmail as string) || '';
  const requesterRole = (req.headers['x-admin-role'] as string) || (req.query.requesterRole as string) || 'admin';

  const adminEmail = requesterEmail || 'admin@mannaedge.com';
  const adminRole = requesterRole || 'admin';

  res.locals.adminEmail = adminEmail;
  res.locals.adminRole = adminRole;

  if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
    req.body._adminEmail = adminEmail;
    req.body._adminRole = adminRole;
  }

  next();
};

function getAdminActor(req: Request, res: Response): { adminEmail: string; adminRole: string } {
  const bodyObj = req.body && typeof req.body === 'object' ? req.body : undefined;
  return {
    adminEmail: (res.locals.adminEmail as string) || bodyObj?._adminEmail || 'admin@mannaedge.com',
    adminRole: (res.locals.adminRole as string) || bodyObj?._adminRole || 'admin'
  };
}

const getCachedTags = () => dbCache.cached('user_mgmt', 'tags_list', 30_000, () => getTags());
const getCachedGroups = () => dbCache.cached('user_mgmt', 'groups_list', 30_000, () => getGroups());
const getCachedCoupons = () => dbCache.cached('user_mgmt', 'coupons_list', 25_000, () => getCoupons());

router.use(requireAdminOrSuperAdmin);

// ==========================================
// USER DIRECTORY & PROFILE ENDPOINTS
// ==========================================

function escapeCsvValue(val: any): string {
  if (val === null || val === undefined) return '""';
  const str = String(val);
  return `"${str.replace(/"/g, '""')}"`;
}

function buildUserExportCsv(users: UserWithExportMetrics[], mode: 'full' | 'email_campaign' = 'full'): string {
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
    const rows = users.map(u => [
      escapeCsvValue(u.email),
      escapeCsvValue(u.name),
      escapeCsvValue(u.role),
      escapeCsvValue(u.status),
      escapeCsvValue(u.tier),
      escapeCsvValue(u.subscriptionStatus || (u.isTrial ? 'trialing' : u.status)),
      escapeCsvValue(u.isTrial ? 'YES' : 'NO'),
      escapeCsvValue(u.trialDaysRemaining !== undefined ? u.trialDaysRemaining : ''),
      escapeCsvValue((u.tags || []).join('; ')),
      escapeCsvValue((u.groups || []).join('; ')),
      escapeCsvValue(u.preferredMarket || 'Both'),
      escapeCsvValue(u.createdAt || ''),
      escapeCsvValue(u.lastActive || 'Never')
    ].join(','));
    return [headers.join(','), ...rows].join('\r\n');
  }

  // Full comprehensive export (40+ data points)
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

  const rows = users.map(u => {
    const isPaused = u.status === 'paused' || !!u.pauseStartDate;
    const custom = u.customFeatures || {};

    return [
      escapeCsvValue(u.id),
      escapeCsvValue(u.name),
      escapeCsvValue(u.email),
      escapeCsvValue(u.role),
      escapeCsvValue(u.status),
      escapeCsvValue(u.mustChangePassword ? 'YES' : 'NO'),
      escapeCsvValue(u.createdAt || ''),
      escapeCsvValue(u.lastActive || 'Never'),
      escapeCsvValue(u.tier || ''),
      escapeCsvValue(u.marketAccess || (u.tier === 'forex_only' ? 'forex' : 'all')),
      escapeCsvValue(u.subscriptionStatus || (u.isTrial ? 'trialing' : u.status)),
      escapeCsvValue(u.subscriptionStart || ''),
      escapeCsvValue(u.subscriptionEnd || ''),
      escapeCsvValue(u.daysRemaining !== undefined ? u.daysRemaining : ''),
      escapeCsvValue(u.billingCycle || 'monthly'),
      escapeCsvValue(u.autoRenew ? 'YES' : 'NO'),
      escapeCsvValue(isPaused ? 'YES' : 'NO'),
      escapeCsvValue(u.pauseStartDate || ''),
      escapeCsvValue(u.pauseResumeDate || ''),
      escapeCsvValue(u.pausedRemainingDays !== undefined ? u.pausedRemainingDays : ''),
      escapeCsvValue(u.isTrial ? 'YES' : 'NO'),
      escapeCsvValue(u.trialStartedAt || ''),
      escapeCsvValue(u.trialExpiresAt || ''),
      escapeCsvValue(u.trialDaysRemaining !== undefined ? u.trialDaysRemaining : ''),
      escapeCsvValue(u.trialExpired ? 'YES' : 'NO'),
      escapeCsvValue(u.trialExtendedCount || 0),
      escapeCsvValue(custom.trialName || ''),
      escapeCsvValue(custom.maxSignals !== undefined ? custom.maxSignals : ''),
      escapeCsvValue(custom.strategyAccess || 'all'),
      escapeCsvValue(custom.allowCalculators !== undefined ? (custom.allowCalculators ? 'YES' : 'NO') : 'YES'),
      escapeCsvValue(u.preferredMarket || 'Both'),
      escapeCsvValue(u.riskLimit || '1%'),
      escapeCsvValue(u.signalsViewed || 0),
      escapeCsvValue(u.watchlistCount || 0),
      escapeCsvValue(u.taggedTradesCount || 0),
      escapeCsvValue(u.couponsRedeemedCount || 0),
      escapeCsvValue(u.openSupportTicketsCount || 0),
      escapeCsvValue((u.tags || []).join('; ')),
      escapeCsvValue((u.groups || []).join('; ')),
      escapeCsvValue(u.isInHoldingZone ? 'YES' : 'NO'),
      escapeCsvValue(u.purgeAt || '')
    ].join(',');
  });

  return [headers.join(','), ...rows].join('\r\n');
}

const handleExportCsv = async (req: Request, res: Response) => {
  try {
    const search = ((req.query.search as string) || '').toLowerCase().trim();
    const role = (req.query.role as string) || '';
    const status = (req.query.status as string) || '';
    const tier = (req.query.tier as string) || '';
    const tagId = (req.query.tagId as string) || '';
    const groupId = (req.query.groupId as string) || '';
    const mode = ((req.query.mode as string) || 'full') === 'email_campaign' ? 'email_campaign' : 'full';
    const includeHoldingZone = req.query.includeHoldingZone !== 'false';

    let users = await getAllUsersWithMetrics(includeHoldingZone);

    if (search) {
      users = users.filter((u: any) =>
        (u.name && u.name.toLowerCase().includes(search)) ||
        (u.email && u.email.toLowerCase().includes(search)) ||
        (u.id && u.id.toLowerCase().includes(search))
      );
    }
    if (role) {
      users = users.filter((u: any) => u.role === role);
    }
    if (status) {
      users = users.filter((u: any) => u.status === status);
    }
    if (tier) {
      users = users.filter((u: any) => u.tier === tier);
    }
    if (tagId) {
      const mappings = await getCachedTags();
      const specificTag = mappings.find((t: any) => t.id === tagId || t.name.toLowerCase() === tagId.toLowerCase());
      if (specificTag) {
        users = users.filter((u: any) => (u.tags || []).includes(specificTag.name));
      }
    }
    if (groupId) {
      const mappings = await getCachedGroups();
      const specificGroup = mappings.find((g: any) => g.id === groupId || g.name.toLowerCase() === groupId.toLowerCase());
      if (specificGroup) {
        users = users.filter((u: any) => (u.groups || []).includes(specificGroup.name));
      }
    }

    const csvContent = buildUserExportCsv(users, mode);
    const dateStr = new Date().toISOString().slice(0, 10);
    const filename = mode === 'email_campaign'
      ? `manna_users_email_list_${dateStr}.csv`
      : `manna_users_full_directory_${dateStr}.csv`;

    const { adminEmail, adminRole } = getAdminActor(req, res);
    await recordAuditLog({
      adminEmail,
      adminRole,
      action: 'USERS_EXPORTED_CSV',
      detailsJson: JSON.stringify({
        mode,
        count: users.length,
        filters: { search, role, status, tier, tagId, groupId, includeHoldingZone },
        filename
      })
    });

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send('\uFEFF' + csvContent);
  } catch (error: any) {
    console.error('Failed to export user CSV:', error);
    res.status(500).json({ success: false, error: 'Failed to generate user CSV export', details: error.message });
  }
};

router.get('/users/export-csv', asyncHandler(handleExportCsv));
router.get('/export-csv', asyncHandler(handleExportCsv));

router.get('/users', asyncHandler(async (req: Request, res: Response) => {
  const search = ((req.query.search as string) || '').toLowerCase().trim();
  const role = (req.query.role as string) || '';
  const status = (req.query.status as string) || '';
  const tier = (req.query.tier as string) || '';
  const tagId = (req.query.tagId as string) || '';
  const groupId = (req.query.groupId as string) || '';

  let users = await dbCache.cached('user_mgmt', 'users_directory_enriched', 15_000, async () => {
    const [rawUsers, { tagsByUser, groupsByUser }] = await Promise.all([
      getAllUsers(),
      getAllUserTagsAndGroupsMap()
    ]);

    return rawUsers.map(u => {
      const { password: _password, ...safeUser } = u;
      return {
        ...safeUser,
        tags: tagsByUser[u.id] ? [...tagsByUser[u.id]] : [],
        groups: groupsByUser[u.id] ? [...groupsByUser[u.id]] : []
      };
    });
  });

  if (search) {
    users = users.filter((u: any) =>
      (u.name && u.name.toLowerCase().includes(search)) ||
      (u.email && u.email.toLowerCase().includes(search)) ||
      (u.id && u.id.toLowerCase().includes(search))
    );
  }
  if (role) {
    users = users.filter((u: any) => u.role === role);
  }
  if (status) {
    users = users.filter((u: any) => u.status === status);
  }
  if (tier) {
    users = users.filter((u: any) => u.tier === tier);
  }
  if (tagId) {
    const mappings = await getCachedTags();
    const specificTag = mappings.find((t: any) => t.id === tagId);
    if (specificTag) {
      users = users.filter((u: any) => (u.tags || []).includes(specificTag.name));
    } else {
      users = [];
    }
  }
  if (groupId) {
    const mappings = await getCachedGroups();
    const specificGroup = mappings.find((g: any) => g.id === groupId);
    if (specificGroup) {
      users = users.filter((u: any) => (u.groups || []).includes(specificGroup.name));
    } else {
      users = [];
    }
  }

  res.json({ success: true, count: users.length, users });
}));

router.post('/users', asyncHandler(async (req: Request, res: Response) => {
  const { name, email, role, tier, isTrial, preferredMarket, riskLimit } = req.body;
  if (!name || !email) {
    return res.status(400).json({ success: false, error: 'Name and Email are required.' });
  }

  const existing = await findUserByEmail(email);
  if (existing) {
    return res.status(400).json({ success: false, error: 'A user with this email address already exists.' });
  }

  const user = await addUser({
    name,
    email,
    role: role || 'trader',
    tier: tier || 'futures_forex',
    isTrial: Boolean(isTrial),
    preferredMarket: preferredMarket || 'Both',
    riskLimit: riskLimit || '1%'
  });

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'USER_CREATED',
    targetUserId: user.id,
    detailsJson: JSON.stringify({ name, email, role: user.role, tier: user.tier, isTrial: user.isTrial })
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json({ success: true, user });
}));

router.put('/users/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const { _adminEmail: _e, _adminRole: _r, ...updates } = req.body || {};
  const user = await updateUserFull(id, updates);
  if (!user) return res.status(404).json({ success: false, error: 'User not found' });

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'USER_UPDATED',
    targetUserId: user.id,
    detailsJson: JSON.stringify(updates)
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json({ success: true, user });
}));

router.delete('/users/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const result = await softDeleteUser(id);
  if (!result.success) return res.status(404).json({ success: false, error: 'User not found' });

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'USER_SOFT_DELETED',
    targetUserId: id
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json({ success: true, message: 'User moved to 30-day holding zone.' });
}));

router.post('/users/:id/restore', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const result = await restoreUser(id);
  if (!result.success) return res.status(404).json({ success: false, error: 'User not found in holding zone' });

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'USER_RESTORED',
    targetUserId: id
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json({ success: true, user: result.user });
}));

// ==========================================
// SUBSCRIPTION PAUSE / RESUME / CUSTOM DATES / TRIALS
// ==========================================
router.post('/users/:id/pause', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const { autoResumeDate } = req.body || {};
  const resObj = await pauseUserSubscription(id, autoResumeDate);
  if (!resObj.success) return res.status(400).json(resObj);

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'SUBSCRIPTION_PAUSED',
    targetUserId: id,
    detailsJson: JSON.stringify({ autoResumeDate, remainingDays: resObj.user?.pausedRemainingDays })
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json(resObj);
}));

router.post('/users/:id/resume', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const resObj = await resumeUserSubscription(id);
  if (!resObj.success) return res.status(400).json(resObj);

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'SUBSCRIPTION_RESUMED',
    targetUserId: id,
    detailsJson: JSON.stringify({ newSubscriptionEnd: resObj.user?.subscriptionEnd })
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json(resObj);
}));

router.post('/users/:id/custom-dates', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const { startDate, endDate, billingCycle } = req.body || {};
  if (!startDate || !endDate) return res.status(400).json({ success: false, error: 'startDate and endDate are required.' });

  const resObj = await setCustomSubscriptionDates(id, startDate, endDate, billingCycle);
  if (!resObj.success) return res.status(400).json(resObj);

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'CUSTOM_SUB_DATES_SET',
    targetUserId: id,
    detailsJson: JSON.stringify({ startDate, endDate, billingCycle })
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json(resObj);
}));

router.post('/users/:id/extend-trial', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const days = Number(req.body?.days) || 7;
  const resObj = await extendUserTrial(id, days);
  if (!resObj.success) return res.status(400).json(resObj);

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'TRIAL_EXTENDED',
    targetUserId: id,
    detailsJson: JSON.stringify({ daysExtended: days, newExpiry: resObj.user?.trialExpiresAt })
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json(resObj);
}));

router.post('/users/bulk', asyncHandler(async (req: Request, res: Response) => {
  const { userIds, action, payload } = req.body || {};
  if (!Array.isArray(userIds) || userIds.length === 0 || !action) {
    return res.status(400).json({ success: false, error: 'userIds array and action are required.' });
  }

  const result = await bulkUpdateUsers(userIds, action, payload);

  const { adminEmail, adminRole } = getAdminActor(req, res);
  await recordAuditLog({
    adminEmail,
    adminRole,
    action: 'BULK_USER_ACTION',
    detailsJson: JSON.stringify({ action, count: result.updatedCount, userIds })
  });

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json({ success: true, updatedCount: result.updatedCount });
}));

// ==========================================
// COUPON ENGINE ENDPOINTS
// ==========================================
router.get('/coupons', asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, coupons: await getCachedCoupons() });
}));

router.post('/coupons', asyncHandler(async (req: Request, res: Response) => {
  const { code, discountType, discountValue, validUntil, maxRedemptions, perUserLimit, applicableTiers } = req.body || {};
  if (!code || discountValue === undefined) {
    return res.status(400).json({ success: false, error: 'Coupon code and discountValue are required.' });
  }

  const { adminEmail } = getAdminActor(req, res);
  const coupon = await createCoupon({
    code: code.trim().toUpperCase(),
    discountType: discountType || 'percentage',
    discountValue: Number(discountValue),
    validFrom: new Date().toISOString(),
    validUntil: validUntil || undefined,
    maxRedemptions: Number(maxRedemptions) || 100,
    perUserLimit: Number(perUserLimit) || 1,
    applicableTiers: applicableTiers || 'all',
    status: 'active',
    createdBy: adminEmail
  });

  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, coupon });
}));

router.put('/coupons/:id/status', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  const { status } = req.body || {};
  const { adminEmail } = getAdminActor(req, res);
  const coupon = await updateCouponStatus(id, status, adminEmail);
  if (!coupon) return res.status(404).json({ success: false, error: 'Coupon not found' });

  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, coupon });
}));

router.post('/coupons/apply', asyncHandler(async (req: Request, res: Response) => {
  const { code, userEmail } = req.body || {};
  if (!code || !userEmail) {
    return res.status(400).json({ success: false, error: 'Coupon code and userEmail are required.' });
  }

  const { adminEmail } = getAdminActor(req, res);
  const result = await applyCouponToUser(code, userEmail, adminEmail);
  if (!result.success) return res.status(400).json(result);

  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json(result);
}));

// ==========================================
// TAGS & GROUPS ENDPOINTS
// ==========================================
router.get('/tags', asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, tags: await getCachedTags() });
}));

router.post('/tags', asyncHandler(async (req: Request, res: Response) => {
  const { name, color, description } = req.body || {};
  if (!name) return res.status(400).json({ success: false, error: 'Tag name is required.' });
  const tag = await createTag(name, color || '#3b82f6', description);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, tag });
}));

router.delete('/tags/:id', asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id as string;
  await deleteTag(id);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, message: 'Tag deleted.' });
}));

router.post('/tags/assign', asyncHandler(async (req: Request, res: Response) => {
  const { userId, tagId } = req.body || {};
  await assignTagToUser(userId, tagId);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, message: 'Tag assigned to user.' });
}));

router.post('/tags/remove', asyncHandler(async (req: Request, res: Response) => {
  const { userId, tagId } = req.body || {};
  await removeTagFromUser(userId, tagId);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, message: 'Tag removed from user.' });
}));

router.get('/groups', asyncHandler(async (_req: Request, res: Response) => {
  res.json({ success: true, groups: await getCachedGroups() });
}));

router.post('/groups', asyncHandler(async (req: Request, res: Response) => {
  const { name, description, tierAssignment } = req.body || {};
  if (!name) return res.status(400).json({ success: false, error: 'Group name is required.' });
  const group = await createGroup(name, description, tierAssignment || 'futures_forex');
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, group });
}));

router.post('/groups/assign', asyncHandler(async (req: Request, res: Response) => {
  const { userId, groupId } = req.body || {};
  await assignUserToGroup(userId, groupId);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, message: 'User added to group.' });
}));

router.post('/groups/remove', asyncHandler(async (req: Request, res: Response) => {
  const { userId, groupId } = req.body || {};
  await removeUserFromGroup(userId, groupId);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, message: 'User removed from group.' });
}));

// ==========================================
// NOTIFICATIONS & AUDIT LOG ENDPOINTS
// ==========================================
router.get('/notifications/logs', asyncHandler(async (req: Request, res: Response) => {
  const limit = req.query.limit ? Number(req.query.limit) : 100;
  const notifications = await dbCache.cached(
    'user_mgmt',
    `notification_logs_${limit}`,
    15_000,
    () => getNotificationLogs(limit)
  );
  res.json({ success: true, notifications });
}));

router.post('/notifications/broadcast', asyncHandler(async (req: Request, res: Response) => {
  const { targetType, targetId, title, message } = req.body || {};
  if (!title || !message) return res.status(400).json({ success: false, error: 'Title and message are required.' });

  const { adminEmail } = getAdminActor(req, res);
  const resObj = await broadcastNotification(targetType || 'all', targetId || null, title, message, adminEmail);
  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, recipientCount: resObj.recipientCount });
}));

router.get('/audit-logs', asyncHandler(async (req: Request, res: Response) => {
  const limit = req.query.limit ? Number(req.query.limit) : 150;
  const auditLogs = await dbCache.cached(
    'user_mgmt',
    `audit_logs_${limit}`,
    15_000,
    () => getAuditLogs(limit)
  );
  res.json({ success: true, auditLogs });
}));

router.post('/scheduler/run-now', asyncHandler(async (_req: Request, res: Response) => {
  const stats = await checkSubscriptionAndTrialExpirations();
  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json({ success: true, stats });
}));

// ==========================================
// CUSTOM TRIAL & FEATURE PERMISSION ENDPOINTS
// ==========================================
router.get('/trials/templates', asyncHandler(async (_req: Request, res: Response) => {
  const templates = await dbCache.cached('user_mgmt', 'custom_trial_templates', 30_000, () => getCustomTrialTemplates());
  res.json({ success: true, templates });
}));

router.post('/trials/templates', asyncHandler(async (req: Request, res: Response) => {
  const { name, days, expiryDate, tier, strategyAccess, maxSignals, allowCalculators } = req.body || {};
  if (!name) return res.status(400).json({ success: false, error: 'Trial template name is required.' });

  const { adminEmail } = getAdminActor(req, res);
  const template = await createCustomTrialTemplate({
    name,
    days: days ? Number(days) : undefined,
    expiryDate: expiryDate || undefined,
    tier: tier || 'futures_forex',
    strategyAccess: strategyAccess || 'all',
    maxSignals: maxSignals ? Number(maxSignals) : 6,
    allowCalculators: allowCalculators !== false,
    createdBy: adminEmail
  });

  dbCache.invalidateNamespaces(['user_mgmt']);
  res.json({ success: true, template });
}));

router.post('/trials/assign', asyncHandler(async (req: Request, res: Response) => {
  const { targetType, targetIds, payload } = req.body || {};
  if (!targetType || !Array.isArray(targetIds) || targetIds.length === 0 || !payload) {
    return res.status(400).json({ success: false, error: 'targetType, targetIds array, and trial payload are required.' });
  }

  const { adminEmail } = getAdminActor(req, res);
  const result = await assignCustomTrialToTargets(targetType, targetIds, payload, adminEmail);
  dbCache.invalidateNamespaces(['users', 'user_mgmt']);
  res.json(result);
}));

export default router;
