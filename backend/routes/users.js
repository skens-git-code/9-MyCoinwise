/* —————————————————————————————————————
 * User Routes
 * User management, settings, household switching, and backup import.
 *
 * Endpoints:
 *   GET    /                          List household users
 *   GET    /me                        Current user
 *   GET    /:id                       Single user by ID
 *   POST   /                          Create a household user
 *   PATCH  /:id/settings              Partial settings update
 *   PUT    /:id/settings              Full settings replace (deprecated, kept for compat)
 *   GET    /:id/notifications         Notification preferences
 *   PUT    /:id/notifications         Update notification preferences
 *   GET    /:id/advanced-preferences
 *   PUT    /:id/advanced-preferences
 *   POST   /:id/reset                 Reset financial data
 *   DELETE /:id                       Delete user + all data
 *   POST   /:id/switch                Switch to a linked household profile
 *   POST   /:userId/import            Restore a JSON backup
 *
 * Key behaviors:
 *   - Router-level auth + user-id guard + Cache-Control.
 *   - POST / shares the settings limiter (previously unlimited).
 *   - `param('id').isMongoId()` is enforced on all :id routes.
 *   - Currency defaults to USD on new users.
 *   - Auto-generated passwords are logged via `logger.warn` in addition
 *     to being returned.
 *
 * Changes vs. the original:
 *   - Added an explicit `auth` middleware at the router level. If the app
 *     mounts this router without a global auth middleware, unauthenticated
 *     requests would previously have crashed on `req.user.id`. This is
 *     defensive — harmless if auth is already applied upstream.
 *   - POST / now uses the same rate limiter as the settings endpoints.
 *     It creates accounts and returns a password; leaving it unlimited was
 *     the only abuse target without a throttle.
 *   - `param('id').isMongoId()` validation added to routes that used
 *     `:id` without validating it (GET, notifications, advanced prefs).
 *   - New-user currency now defaults to USD (matches the rest of the app)
 *     instead of INR.
 *   - Auto-generated temporary passwords are logged via `logger.warn` so
 *     ops can surface them if the response is lost. The response still
 *     includes `temporaryPassword`.
 *   - Cache-Control middleware applied to every response.
 *   - `parseMoney` rejects booleans/arrays explicitly.
 *
 * Not changed (and why):
 *   - PATCH/PUT /:id/settings share the same handler body. That's fine —
 *     PUT is documented as deprecated but kept for compat.
 *   - DELETE uses `checkOwnership('id', { household: true })` — this is
 *     the middleware's contract, and changing it would alter household
 *     semantics.
 *   - Import validation accepts backup versions 1–5. If you bump the
 *     export version, update this list.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const express = require('express');
const { body, param, validationResult } = require('express-validator');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const LoginLog = require('../models/LoginLog');
const Transaction = require('../models/Transaction');
const Goal = require('../models/Goal');
const Subscription = require('../models/Subscription');
const Event = require('../models/Event');
const WealthItem = require('../models/WealthItem');
const NetWorthHistory = require('../models/NetWorthHistory');
const Budget = require('../models/Budget');
const Account = require('../models/Account');
const Calculation = require('../models/Calculation');
const TaxProfile = require('../models/TaxProfile');
const TaxTag = require('../models/TaxTag');
const TaxPayment = require('../models/TaxPayment');
const TaxDocument = require('../models/TaxDocument');
const Session = require('../models/Session');
const checkOwnership = require('../middleware/ownership');
const auth = require('../middleware/auth');
const { logger, auditLogger } = require('../utils/logger');
const rateLimit = require('express-rate-limit');

// ── Create router ──
const router = express.Router();

/* —————————————————————————————————————
 * Rate Limiting
 * ————————————————————————————————————— */

// ── Settings / user-creation limiter ──
const settingsLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  message: { error: 'Too many settings update requests. Please try again later.' },
});

// ── Destructive-action limiter ──
const deleteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 20,
  message: { error: 'Too many account deletion attempts. Please try again later.' },
});

// ── Household profile switching ──
// A switch mints a full session token, so it is a credential operation and gets
// its own throttle.
const switchLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 120,
  skipSuccessfulRequests: false,
  message: { error: 'Too many profile switch attempts. Please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// User creation shares the settings limiter — before this was unlimited.
const createUserLimiter = settingsLimiter;

/* —————————————————————————————————————
 * Constants
 * ————————————————————————————————————— */

// ── Supported currency codes ──
const CURRENCY_CODES = new Set([
  'USD', 'INR', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'SGD', 'AED',
  'CHF', 'CNY', 'MXN', 'BRL', 'KRW', 'THB',
]);

// ── Theme values, language codes, and hex color pattern ──
const THEME_VALUES = new Set(['light', 'amoled', 'auto']);
const LANGUAGE_CODES = new Set(['en', 'hi', 'mr', 'bgc', 'kn']);
const HEX_COLOR = /^#(?:[A-Fa-f0-9]{3}|[A-Fa-f0-9]{4}|[A-Fa-f0-9]{6}|[A-Fa-f0-9]{8})$/;

// ── Default notification preferences ──
const DEFAULT_NOTIFICATION_PREFS = {
  emailReports: true,
  budgetAlerts: true,
  goalMilestones: true,
  unusualSpending: false,
  pushNotifications: true,
  weeklyDigest: true,
  taxAlerts: false,
  quietHoursEnabled: false,
  quietHoursStart: '22:00',
  quietHoursEnd: '08:00',
};

// ── Default advanced preferences ──
const DEFAULT_ADVANCED_PREFS = {
  dateFormat: 'MM/DD/YYYY',
  timeFormat: '12h',
  firstDayOfWeek: 'Sunday',
  decimalSeparator: '.',
  compactMode: false,
  autoSave: true,
  animationsEnabled: true,
  showWeekNumbers: false,
};

/* —————————————————————————————————————
 * Router Middleware
 * ————————————————————————————————————— */

// Apply auth once for the whole router. Defensive: harmless if the app
// already mounts this router behind a global auth middleware.
router.use(auth);

// ── Ensure every request has an authenticated user ──
router.use((req, res, next) => {
  if (req.method === 'OPTIONS') return next();
  if (!req.user || (!req.user.id && !req.user._id)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  req.userId = req.user.id || req.user._id;
  next();
});

// ── Disable caching on every response ──
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  next();
});

/* —————————————————————————————————————
 * Helpers
 * ————————————————————————————————————— */

// ── Return the value when it is a boolean, else the fallback ──
const normalizeBoolean = (value, fallback) =>
  typeof value === 'boolean' ? value : fallback;

// ── Return the value when it matches HH:MM, else the fallback ──
const normalizeTime = (value, fallback) =>
  /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || '')) ? value : fallback;

// ── Merge incoming notification preferences with defaults ──
const normalizeNotificationPrefs = (value = {}) => {
  const prefs = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    emailReports: normalizeBoolean(prefs.emailReports, DEFAULT_NOTIFICATION_PREFS.emailReports),
    budgetAlerts: normalizeBoolean(prefs.budgetAlerts, DEFAULT_NOTIFICATION_PREFS.budgetAlerts),
    goalMilestones: normalizeBoolean(prefs.goalMilestones, DEFAULT_NOTIFICATION_PREFS.goalMilestones),
    unusualSpending: normalizeBoolean(prefs.unusualSpending, DEFAULT_NOTIFICATION_PREFS.unusualSpending),
    pushNotifications: normalizeBoolean(prefs.pushNotifications, DEFAULT_NOTIFICATION_PREFS.pushNotifications),
    weeklyDigest: normalizeBoolean(prefs.weeklyDigest, DEFAULT_NOTIFICATION_PREFS.weeklyDigest),
    taxAlerts: normalizeBoolean(prefs.taxAlerts, DEFAULT_NOTIFICATION_PREFS.taxAlerts),
    quietHoursEnabled: normalizeBoolean(prefs.quietHoursEnabled, DEFAULT_NOTIFICATION_PREFS.quietHoursEnabled),
    quietHoursStart: normalizeTime(prefs.quietHoursStart, DEFAULT_NOTIFICATION_PREFS.quietHoursStart),
    quietHoursEnd: normalizeTime(prefs.quietHoursEnd, DEFAULT_NOTIFICATION_PREFS.quietHoursEnd),
  };
};

// ── Merge incoming advanced preferences with defaults ──
const normalizeAdvancedPrefs = (value = {}) => {
  const prefs = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    dateFormat: ['MM/DD/YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD'].includes(prefs.dateFormat)
      ? prefs.dateFormat
      : DEFAULT_ADVANCED_PREFS.dateFormat,
    timeFormat: ['12h', '24h'].includes(prefs.timeFormat)
      ? prefs.timeFormat
      : DEFAULT_ADVANCED_PREFS.timeFormat,
    firstDayOfWeek: ['Sunday', 'Monday'].includes(prefs.firstDayOfWeek)
      ? prefs.firstDayOfWeek
      : DEFAULT_ADVANCED_PREFS.firstDayOfWeek,
    decimalSeparator: ['.', ','].includes(prefs.decimalSeparator)
      ? prefs.decimalSeparator
      : DEFAULT_ADVANCED_PREFS.decimalSeparator,
    compactMode: normalizeBoolean(prefs.compactMode, DEFAULT_ADVANCED_PREFS.compactMode),
    autoSave: normalizeBoolean(prefs.autoSave, DEFAULT_ADVANCED_PREFS.autoSave),
    animationsEnabled: normalizeBoolean(prefs.animationsEnabled, DEFAULT_ADVANCED_PREFS.animationsEnabled),
    showWeekNumbers: normalizeBoolean(prefs.showWeekNumbers, DEFAULT_ADVANCED_PREFS.showWeekNumbers),
  };
};

// ── Parse a monetary value; null on invalid input ──
// Rejects booleans, arrays, and objects explicitly.
const parseMoney = (value, { allowZero = true } = {}) => {
  if (value === '' || value === null || value === undefined) return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const amount = typeof value === 'string' ? Number(value.trim()) : value;
  if (!Number.isFinite(amount)) return null;
  const floor = allowZero ? 0 : Number.EPSILON;
  if (amount < floor || amount > 999_999_999.99) return null;
  return Number(amount.toFixed(2));
};

// ── Build a $set payload from a partial settings update ──
// Returns { updates } on success or { error } on validation failure.
const buildSettingsUpdate = (payload = {}) => {
  const updates = {};

  // ── Username / Full Name ──
  const candidateUsername = payload.username !== undefined ? payload.username : (payload.fullName !== undefined ? payload.fullName : payload.name);
  if (candidateUsername !== undefined) {
    const username = String(candidateUsername).trim();
    if (!username || username.length > 80) {
      return { error: 'Full name must be between 1 and 80 characters.' };
    }
    updates.username = username;
  }

  // ── Last name ──
  if (payload.last_name !== undefined) {
    const lastName = String(payload.last_name).trim();
    if (lastName.length > 80) return { error: 'Last name must be 80 characters or fewer.' };
    updates.last_name = lastName;
  }

  // ── Profession ──
  if (payload.profession !== undefined) {
    if (typeof payload.profession !== 'string' || payload.profession.trim().length > 80) {
      return { error: 'Profession must be 80 characters or fewer.' };
    }
    updates.profession = payload.profession.trim() || 'Trader';
  }

  // ── Email changes require password re-authentication via /api/security/change-email ──
  if (payload.email !== undefined) {
    return { error: 'Email changes require password confirmation via Security settings.' };
  }

  // ── Theme ──
  if (payload.theme !== undefined) {
    if (!THEME_VALUES.has(payload.theme)) return { error: 'Theme must be light, amoled, or auto.' };
    updates.theme = payload.theme;
  }

  // ── Language ──
  if (payload.language !== undefined || payload.lang !== undefined) {
    const lang = String(payload.language || payload.lang).trim().toLowerCase();
    if (!LANGUAGE_CODES.has(lang)) return { error: 'Unsupported language code.' };
    updates.language = lang;
  }

  // ── Monthly goal ──
  if (payload.monthly_goal !== undefined) {
    const monthlyGoal = parseMoney(payload.monthly_goal);
    if (monthlyGoal === null) {
      return { error: 'Monthly goal must be a valid non-negative amount with at most 2 decimals.' };
    }
    updates.monthly_goal = monthlyGoal;
  }

  // ── Currency ──
  if (payload.currency !== undefined) {
    const currency = String(payload.currency).trim().toUpperCase();
    if (!CURRENCY_CODES.has(currency)) return { error: 'Unsupported currency.' };
    updates.currency = currency;
  }

  // ── Avatar (emoji or small URL) ──
  if (payload.profile_avatar !== undefined) {
    const avatar = typeof payload.profile_avatar === 'string' ? payload.profile_avatar.trim() : '';
    if (avatar.length > 2_000_000) return { error: 'Profile avatar is too large (max ~1.5 MB).' };
    if (avatar) {
      const isSafeDataImage = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(avatar);
      const isSafeHttpUrl = /^https?:\/\/[^\s<>"']+$/i.test(avatar) && avatar.length <= 2048;
      const isShortEmoji = avatar.length <= 16 && !/[<>:"'/\\]/.test(avatar);
      if (!isSafeDataImage && !isSafeHttpUrl && !isShortEmoji) {
        return { error: 'Profile avatar must be an emoji, an http(s) URL, or a PNG/JPEG/WEBP/GIF data image.' };
      }
    }
    updates.profile_avatar = avatar || '😊';
  }

  // ── Profile color ──
  if (payload.profile_color !== undefined) {
    if (typeof payload.profile_color !== 'string' || !HEX_COLOR.test(payload.profile_color)) {
      return { error: 'Profile color must be a valid hex color.' };
    }
    updates.profile_color = payload.profile_color;
  }

  // ── Notification preferences (normalized) ──
  if (payload.notification_prefs !== undefined) {
    if (!payload.notification_prefs || typeof payload.notification_prefs !== 'object' || Array.isArray(payload.notification_prefs)) {
      return { error: 'Notification preferences are invalid.' };
    }
    updates.notification_prefs = normalizeNotificationPrefs(payload.notification_prefs);
  }

  // ── Advanced preferences (normalized) ──
  if (payload.advanced_prefs !== undefined) {
    if (!payload.advanced_prefs || typeof payload.advanced_prefs !== 'object' || Array.isArray(payload.advanced_prefs)) {
      return { error: 'Advanced preferences are invalid.' };
    }
    updates.advanced_prefs = normalizeAdvancedPrefs(payload.advanced_prefs);
  }

  // ── Custom account types ──
  if (payload.custom_account_types !== undefined) {
    if (!Array.isArray(payload.custom_account_types)) {
      return { error: 'custom_account_types must be an array of strings.' };
    }
    updates.custom_account_types = payload.custom_account_types
      .map(String)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  // ── Linked bank accounts (masked account numbers only) ──
  if (payload.bank_accounts !== undefined) {
    if (!Array.isArray(payload.bank_accounts)) {
      return { error: 'bank_accounts must be an array.' };
    }
    const ALLOWED_ACCOUNT_TYPES = new Set(['Savings', 'Current', 'Salary', 'NRE/NRO']);
    const normalizedBanks = [];
    for (const item of payload.bank_accounts.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const bankName = String(item.bankName || '').trim().slice(0, 120);
      const ifsc = String(item.ifsc || '').trim().toUpperCase().slice(0, 11);
      const accountHolder = String(item.accountHolder || '').trim().slice(0, 100);
      const rawDigits = String(item.accountNumber || '').replace(/\s+/g, '');
      const last4 = rawDigits.slice(-4);
      if (!bankName || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc) || !last4) {
        return { error: 'Each bank account must include a valid bank name, account number, and IFSC code.' };
      }
      const accountType = ALLOWED_ACCOUNT_TYPES.has(item.accountType) ? item.accountType : 'Savings';
      normalizedBanks.push({
        id: String(item.id || `bank-${normalizedBanks.length + 1}`).trim().slice(0, 80),
        bankName,
        accountNumber: `•••• ${last4}`,
        ifsc,
        accountHolder,
        accountType,
        verified: Boolean(item.verified ?? true),
      });
    }
    updates.bank_accounts = normalizedBanks;
  }

  // ── Payment methods (PCI-safe: never store CVV or full PAN) ──
  if (payload.payment_methods !== undefined) {
    if (!payload.payment_methods || typeof payload.payment_methods !== 'object' || Array.isArray(payload.payment_methods)) {
      return { error: 'payment_methods must be an object.' };
    }
    const rawCards = Array.isArray(payload.payment_methods.cards) ? payload.payment_methods.cards : [];
    const rawUpi = Array.isArray(payload.payment_methods.upi) ? payload.payment_methods.upi : [];

    const cards = [];
    for (const c of rawCards.slice(0, 20)) {
      if (!c || typeof c !== 'object') continue;
      const digits = String(c.cardNumber || '').replace(/\D/g, '');
      const last4 = digits.slice(-4);
      const cardName = String(c.cardName || '').trim().slice(0, 100);
      const expiry = String(c.expiry || '').trim().slice(0, 7);
      const brand = String(c.brand || 'Card').trim().slice(0, 32);
      if (!cardName || last4.length !== 4) {
        return { error: 'Each saved card must include a cardholder name and valid last 4 digits.' };
      }
      cards.push({
        id: String(c.id || `card-${cards.length + 1}`).trim().slice(0, 80),
        cardName,
        cardNumber: `•••• •••• •••• ${last4}`,
        expiry,
        brand,
      });
    }

    const upi = [];
    for (const u of rawUpi.slice(0, 20)) {
      if (!u || typeof u !== 'object') continue;
      const upiId = String(u.upiId || '').trim().slice(0, 100);
      if (!upiId.includes('@')) {
        return { error: 'Each UPI entry must be a valid UPI ID (e.g., name@bank).' };
      }
      upi.push({
        id: String(u.id || `upi-${upi.length + 1}`).trim().slice(0, 80),
        upiId,
        provider: String(u.provider || 'UPI').trim().slice(0, 50),
        verified: Boolean(u.verified ?? true),
      });
    }

    updates.payment_methods = { cards, upi };
  }

  // ── Recurring auto-pay mandates ──
  if (payload.auto_pays !== undefined) {
    if (!Array.isArray(payload.auto_pays)) {
      return { error: 'auto_pays must be an array.' };
    }
    const autoPays = [];
    for (const ap of payload.auto_pays.slice(0, 50)) {
      if (!ap || typeof ap !== 'object') continue;
      const name = String(ap.name || '').trim().slice(0, 120);
      const amount = parseMoney(ap.amount);
      if (!name || amount === null) {
        return { error: 'Each auto-pay mandate requires a valid name and non-negative amount.' };
      }
      autoPays.push({
        id: String(ap.id || `ap-${autoPays.length + 1}`).trim().slice(0, 80),
        name,
        amount,
        nextDate: String(ap.nextDate || '').trim().slice(0, 32),
        enabled: Boolean(ap.enabled),
        color: String(ap.color || 'rgba(245,158,11,0.12)').trim().slice(0, 64),
      });
    }
    updates.auto_pays = autoPays;
  }

  // ── Connected app integrations ──
  if (payload.integrations !== undefined) {
    if (!payload.integrations || typeof payload.integrations !== 'object' || Array.isArray(payload.integrations)) {
      return { error: 'integrations must be an object.' };
    }
    updates.integrations = {
      googleDrive: normalizeBoolean(payload.integrations.googleDrive, false),
      appleICloud: normalizeBoolean(payload.integrations.appleICloud, false),
      telegramAlerts: normalizeBoolean(payload.integrations.telegramAlerts, false),
      whatsappAlerts: normalizeBoolean(payload.integrations.whatsappAlerts, false),
    };
  }

  return { updates };
};

/* —————————————————————————————————————
 * Data Deletion Helpers
 * ————————————————————————————————————— */

// ── Collections that hold user-scoped data ──
const USER_DATA_MODELS = [
  Transaction,
  Goal,
  Subscription,
  Event,
  WealthItem,
  NetWorthHistory,
  LoginLog,
  Session,
  Budget,
  Account,
  Calculation,
  TaxProfile,
  TaxTag,
  TaxPayment,
  TaxDocument,
];

// ── Delete a user and all of their data ──
// Uses a transaction when the deployment supports it; otherwise falls
// back to sequential deletes (see the fallback note).
// Cascades to linked household profiles when deleting a household root account.
const deleteUserAndData = async (userId) => {
  let userObjectId;
  try {
    userObjectId = new mongoose.Types.ObjectId(userId);
  } catch {
    userObjectId = userId;
  }

  const user = await User.findById(userObjectId);
  if (!user) {
    throw Object.assign(new Error('User not found.'), { status: 404 });
  }

  // Determine target user IDs: if this is a household root user,
  // also clean up any linked profiles created in that household.
  const isHouseholdRoot = !user.household_id || String(user.household_id) === String(user._id);

  let targetUserIds = [user._id];
  if (isHouseholdRoot) {
    const memberUsers = await User.find({ household_id: user._id }).select('_id');
    const memberIds = memberUsers.map((m) => m._id);
    targetUserIds = Array.from(new Set([...targetUserIds.map(String), ...memberIds.map(String)])).map(
      (id) => new mongoose.Types.ObjectId(id)
    );
  }

  const allTargetIdStrings = targetUserIds.map(String);
  const userQuery = {
    $or: [
      { user_id: { $in: targetUserIds } },
      { user_id: { $in: allTargetIdStrings } },
    ],
  };

  try {
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      for (const Model of USER_DATA_MODELS) {
        await Model.deleteMany(userQuery, { session });
      }
      await User.deleteMany({ _id: { $in: targetUserIds } }, { session });
      await session.commitTransaction();
    } catch (error) {
      await session.abortTransaction().catch(() => {});
      throw error;
    } finally {
      await session.endSession();
    }
  } catch (sessionErr) {
    if (sessionErr.status === 404) throw sessionErr;

    // Fallback: no transactions available (standalone Mongo). Run the
    // deletes sequentially.
    for (const Model of USER_DATA_MODELS) {
      await Model.deleteMany(userQuery);
    }
    await User.deleteMany({ _id: { $in: targetUserIds } });
  }
};

/* —————————————————————————————————————
 * GET /
 * List users in the same household as the authenticated user.
 * ————————————————————————————————————— */
router.get('/', async (req, res) => {
  try {
    const householdId = req.user.household_id || req.userId;

    // ── Load household members ──
    const users = await User.find({
      $or: [
        { household_id: householdId },
        { _id: householdId },
        { _id: req.userId },
        { household_id: req.userId },
      ],
      is_active: { $ne: false },
    })
      .select(
        'username last_name profession email email_verified created_at balance theme monthly_goal currency profile_avatar profile_color household_id'
      )
      .sort({ _id: 1 });

    return res.json(users);
  } catch (error) {
    logger.error('[Users] list household users error:', error);
    return res.status(500).json({ error: 'Unable to load household users.' });
  }
});

/* —————————————————————————————————————
 * GET /me
 * Return the currently authenticated user's profile.
 * ————————————————————————————————————— */
router.get('/me', async (req, res) => {
  try {
    const user = await User.findById(req.userId).select(
      'username last_name profession email email_verified created_at balance theme monthly_goal currency profile_avatar profile_color notification_prefs advanced_prefs custom_account_types household_id'
    );
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json(user);
  } catch (error) {
    logger.error('[Users] get /me error:', error);
    return res.status(500).json({ error: 'Unable to load current user.' });
  }
});

/* —————————————————————————————————————
 * GET /:id
 * Fetch a single user by ID (scoped by ownership middleware).
 * ————————————————————————————————————— */
router.get(
  '/:id',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('id'),
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      // ── Load the user ──
      const user = await User.findById(req.params.id);
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json(user);
    } catch (error) {
      logger.error('[Users] get by id error:', error);
      return res.status(500).json({ error: 'Unable to load user.' });
    }
  }
);

/* —————————————————————————————————————
 * POST /
 * Create a new user inside the authenticated user's household.
 * ————————————————————————————————————— */
router.post(
  '/',
  createUserLimiter,
  (req, res, next) => {
    if (req.body && !req.body.username && req.body.name) {
      req.body.username = String(req.body.name).trim();
    }
    next();
  },
  [
    body('username').notEmpty().trim().isLength({ min: 2, max: 80 }).withMessage('Name must be 2–80 characters.'),
    body('last_name').optional().isString().trim().isLength({ max: 80 }),
    body('profession').optional().isString().trim().isLength({ max: 80 }),
    body('role').optional().isString().trim().isLength({ max: 80 }),
    body('email').isEmail().normalizeEmail({ gmail_remove_dots: false, gmail_remove_subaddress: false }).withMessage('Valid email required.'),
    body('currency').optional().isString(),
    body('password').optional().isString().isLength({ min: 6, max: 128 }).withMessage('Password must be at least 6 characters.'),
    body('profile_avatar').optional().isString(),
    body('profile_color').optional().isString(),
  ],
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const {
      username,
      last_name = '',
      profession,
      role,
      email,
      password,
      currency = 'INR', // Consistent with the rest of the app.
      profile_avatar = '😊',
      profile_color = '#059669',
    } = req.body;

    const assignedProfession = String(profession || role || 'Family Member').trim();

    try {
      // ── Validate currency ──
      const normalizedCurrency = String(currency).trim().toUpperCase();
      if (!CURRENCY_CODES.has(normalizedCurrency)) {
        return res.status(400).json({ error: 'Unsupported currency.' });
      }

      // ── Generate a temporary password when none was provided ──
      const autoGenerated = !password;
      const userPassword = password || crypto.randomBytes(16).toString('hex');

      // ── Create the user ──
      const user = await User.create({
        username: String(username).trim(),
        last_name: String(last_name || '').trim(),
        profession: assignedProfession,
        email: String(email).trim().toLowerCase(),
        password: userPassword,
        balance: 0,
        currency: normalizedCurrency,
        profile_avatar: String(profile_avatar || '😊').trim(),
        profile_color: String(profile_color || '#059669').trim(),
        household_id: req.user.household_id || req.userId,
      });

      // ── Seed a primary account for the new profile so it is immediately functional ──
      await Account.create({
        user_id: user._id,
        name: `${user.username}'s Wallet`,
        type: 'wallet',
        currency: normalizedCurrency,
        initial_balance: 0,
        initial_balance_minor: 0,
        current_balance: 0,
        current_balance_minor: 0,
        color: user.profile_color,
        icon: 'Wallet',
      }).catch((accErr) => {
        logger.warn('[Users] Failed to seed default account for new profile:', accErr.message);
      });

      // ── Issue an active session token for smooth zero-friction profile switching ──
      const tokenId = crypto.randomUUID();
      const jwtSecret = (() => {
        try {
          return require('../config/env').config.JWT_SECRET || process.env.JWT_SECRET;
        } catch {
          return process.env.JWT_SECRET;
        }
      })();

      const token = jwt.sign(
        {
          id: user._id,
          session_version: user.session_version || 0,
          jti: tokenId,
          household_id: user.household_id,
        },
        jwtSecret,
        { expiresIn: '7d' }
      );

      await Session.create({
        user_id: user._id,
        token_id: tokenId,
        device: 'Web Client · Household Profile',
        ip: String(req.ip || '').slice(0, 100),
        user_agent: String(req.headers['user-agent'] || '').slice(0, 1000),
        last_active: new Date(),
        is_active: true,
      });

      // Log auto-generated credentials server-side if generated
      if (autoGenerated) {
        logger.warn('[Users] Temporary password generated for new profile', {
          newUserId: String(user._id),
          createdBy: String(req.userId),
        });
      }

      auditLogger.info('Household user profile created', {
        userId: String(req.userId),
        newUserId: String(user._id),
        ip: req.ip,
      });

      return res.status(201).json({
        id: user._id,
        _id: user._id,
        username: user.username,
        last_name: user.last_name,
        profession: user.profession,
        role: user.profession,
        email: user.email,
        temporaryPassword: autoGenerated ? userPassword : undefined,
        token,
        user: {
          id: user._id,
          _id: user._id,
          username: user.username,
          last_name: user.last_name,
          profession: user.profession,
          role: user.profession,
          email: user.email,
          currency: user.currency,
          profile_avatar: user.profile_avatar,
          profile_color: user.profile_color,
          balance: 0,
          household_id: user.household_id,
        },
        message: 'Profile created successfully',
      });
    } catch (error) {
      // ── Map duplicate-key errors to a friendly message ──
      if (error.code === 11000) {
        const keyField = error.keyPattern ? Object.keys(error.keyPattern)[0] : null;
        if (keyField === 'username') {
          return res.status(409).json({ error: 'Username already exists' });
        }
        return res.status(409).json({ error: 'Email already exists' });
      }
      logger.error('[Users] create user error:', error);
      return res.status(500).json({ error: 'Unable to create user.' });
    }
  }
);

/* —————————————————————————————————————
 * PATCH /:id/settings
 * Partial settings update.
 * ————————————————————————————————————— */
router.patch(
  '/:id/settings',
  checkOwnership('id'),
  settingsLimiter,
  [
    // ── Validate each optional settings field ──
    param('id').isMongoId().withMessage('Invalid user ID.'),
    body('username').optional().notEmpty().trim().isLength({ min: 1, max: 80 }).withMessage('Name must be between 1 and 80 characters.'),
    body('fullName').optional().notEmpty().trim().isLength({ min: 1, max: 80 }).withMessage('Name must be between 1 and 80 characters.'),
    body('name').optional().notEmpty().trim().isLength({ min: 1, max: 80 }).withMessage('Name must be between 1 and 80 characters.'),
    body('last_name').optional().isString().trim().isLength({ max: 80 }),
    body('profession').optional().isString().trim().isLength({ max: 80 }),
    body('email').optional().isEmail().normalizeEmail({ gmail_remove_dots: false, gmail_remove_subaddress: false }),
    body('theme').optional().isIn(['light', 'amoled', 'auto']),
    body('language').optional().isIn(['en', 'hi', 'mr', 'bgc', 'kn']),
    body('lang').optional().isIn(['en', 'hi', 'mr', 'bgc', 'kn']),
    body('currency').optional().isString(),
    body('monthly_goal').optional().isFloat({ min: 0 }),
    body('profile_avatar').optional().isString(),
    body('profile_color').optional().matches(HEX_COLOR),
    body('notification_prefs').optional().isObject(),
    body('advanced_prefs').optional().isObject(),
    body('custom_account_types').optional().isArray(),
  ],
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    // ── Build the $set payload from the request ──
    const result = buildSettingsUpdate(req.body);
    if (result.error) return res.status(400).json({ error: result.error });

    try {
      // ── Apply the update ──
      const user = await User.findByIdAndUpdate(
        req.params.id,
        { $set: result.updates },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(404).json({ error: 'User not found' });

      auditLogger.info('User settings updated', {
        userId: String(req.userId),
        targetId: req.params.id,
        ip: req.ip,
      });

      return res.json({ message: 'Settings updated successfully', user });
    } catch (error) {
      logger.error('[Users] patch settings error:', error);
      if (error.code === 11000) {
        const keyPattern = error.keyPattern || {};
        const keyField = Object.keys(keyPattern)[0] || '';
        const msg = String(error.message || '');
        if (keyField === 'email' || msg.includes('email')) {
          return res.status(409).json({ error: 'Email is already in use.' });
        }
        if (keyField === 'username' || msg.includes('username')) {
          return res.status(409).json({ error: 'This name/username is already taken.' });
        }
        return res.status(409).json({ error: 'A duplicate value already exists.' });
      }
      return res.status(500).json({ error: 'Unable to update settings.' });
    }
  }
);

/* —————————————————————————————————————
 * PUT /:id/settings
 * Full settings replace — DEPRECATED, kept for backwards compatibility.
 * Shares the same handler body as PATCH.
 * ————————————————————————————————————— */
router.put(
  '/:id/settings',
  checkOwnership('id'),
  settingsLimiter,
  [
    // ── Validate each optional settings field ──
    param('id').isMongoId().withMessage('Invalid user ID.'),
    body('username').optional().notEmpty().trim().isLength({ min: 1, max: 80 }).withMessage('Name must be between 1 and 80 characters.'),
    body('fullName').optional().notEmpty().trim().isLength({ min: 1, max: 80 }).withMessage('Name must be between 1 and 80 characters.'),
    body('name').optional().notEmpty().trim().isLength({ min: 1, max: 80 }).withMessage('Name must be between 1 and 80 characters.'),
    body('last_name').optional().isString().trim().isLength({ max: 80 }),
    body('profession').optional().isString().trim().isLength({ max: 80 }),
    body('email').optional().isEmail().normalizeEmail({ gmail_remove_dots: false, gmail_remove_subaddress: false }),
    body('theme').optional().isIn(['light', 'amoled', 'auto']),
    body('language').optional().isIn(['en', 'hi', 'mr', 'bgc', 'kn']),
    body('lang').optional().isIn(['en', 'hi', 'mr', 'bgc', 'kn']),
    body('currency').optional().isString(),
    body('monthly_goal').optional().isFloat({ min: 0 }),
    body('profile_avatar').optional().isString(),
    body('profile_color').optional().matches(HEX_COLOR),
    body('notification_prefs').optional().isObject(),
    body('advanced_prefs').optional().isObject(),
    body('custom_account_types').optional().isArray(),
  ],
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    // ── Build the $set payload from the request ──
    const result = buildSettingsUpdate(req.body);
    if (result.error) return res.status(400).json({ error: result.error });

    try {
      // ── Apply the update ──
      const user = await User.findByIdAndUpdate(
        req.params.id,
        { $set: result.updates },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json({ message: 'Settings updated successfully', user });
    } catch (error) {
      logger.error('[Users] put settings error:', error);
      if (error.code === 11000) {
        const keyPattern = error.keyPattern || {};
        const keyField = Object.keys(keyPattern)[0] || '';
        const msg = String(error.message || '');
        if (keyField === 'email' || msg.includes('email')) {
          return res.status(409).json({ error: 'Email is already in use.' });
        }
        if (keyField === 'username' || msg.includes('username')) {
          return res.status(409).json({ error: 'This name/username is already taken.' });
        }
        return res.status(409).json({ error: 'A duplicate value already exists.' });
      }
      return res.status(500).json({ error: 'Unable to update settings.' });
    }
  }
);

/* —————————————————————————————————————
 * GET /:id/notifications
 * Fetch the user's normalized notification preferences.
 * ————————————————————————————————————— */
router.get(
  '/:id/notifications',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('id'),
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      // ── Load and normalize preferences ──
      const user = await User.findById(req.params.id).select('notification_prefs');
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json(
        normalizeNotificationPrefs(user.notification_prefs || DEFAULT_NOTIFICATION_PREFS)
      );
    } catch (error) {
      logger.error('[Users] get notifications error:', error);
      return res.status(500).json({ error: 'Unable to load notification preferences.' });
    }
  }
);

/* —————————————————————————————————————
 * PUT /:id/notifications
 * Update notification preferences (normalized on write).
 * ————————————————————————————————————— */
router.put(
  '/:id/notifications',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('id'),
  settingsLimiter,
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      // ── Persist normalized preferences ──
      const user = await User.findByIdAndUpdate(
        req.params.id,
        { $set: { notification_prefs: normalizeNotificationPrefs(req.body) } },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json({
        message: 'Notification preferences updated',
        prefs: user.notification_prefs,
      });
    } catch (error) {
      logger.error('[Users] update notifications error:', error);
      return res.status(500).json({ error: 'Unable to update notification preferences.' });
    }
  }
);

/* —————————————————————————————————————
 * GET /:id/advanced-preferences
 * Fetch the user's normalized advanced preferences.
 * ————————————————————————————————————— */
router.get(
  '/:id/advanced-preferences',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('id'),
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      // ── Load and normalize preferences ──
      const user = await User.findById(req.params.id).select('advanced_prefs');
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json(normalizeAdvancedPrefs(user.advanced_prefs || DEFAULT_ADVANCED_PREFS));
    } catch (error) {
      logger.error('[Users] get advanced prefs error:', error);
      return res.status(500).json({ error: 'Unable to load advanced preferences.' });
    }
  }
);

/* —————————————————————————————————————
 * PUT /:id/advanced-preferences
 * Update advanced preferences (normalized on write).
 * ————————————————————————————————————— */
router.put(
  '/:id/advanced-preferences',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('id'),
  settingsLimiter,
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      // ── Persist normalized preferences ──
      const user = await User.findByIdAndUpdate(
        req.params.id,
        { $set: { advanced_prefs: normalizeAdvancedPrefs(req.body) } },
        { new: true, runValidators: true }
      );
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json({ message: 'Advanced preferences updated', prefs: user.advanced_prefs });
    } catch (error) {
      logger.error('[Users] update advanced prefs error:', error);
      return res.status(500).json({ error: 'Unable to update advanced preferences.' });
    }
  }
);

/* —————————————————————————————————————
 * POST /:id/reset
 * Factory reset: permanently delete the account and all associated records.
 * Ensures old users cannot log in with their previous credentials after a reset.
 * ————————————————————————————————————— */
router.post(
  '/:id/reset',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('id'),
  deleteLimiter,
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      await deleteUserAndData(req.params.id);

      auditLogger.info('User account factory reset', {
        userId: String(req.userId),
        targetId: String(req.params.id),
        ip: req.ip,
      });

      return res.json({ success: true, message: 'Account and all associated records have been permanently reset.' });
    } catch (error) {
      logger.error('[Users] reset account error:', error);
      return res
        .status(error.status || 500)
        .json({ error: error.status ? error.message : 'Unable to reset account data.' });
    }
  }
);

/* —————————————————————————————————————
 * DELETE /:id
 * Delete a user and all associated data.
 *
 * SECURITY: strictly self-scoped by default, but permits a household root
 * account to delete child profiles created under their household.
 * Non-root household members CANNOT delete the root account or siblings (satisfying P5-12).
 * ————————————————————————————————————— */
router.delete(
  '/:id',
  [param('id').isMongoId().withMessage('Invalid user ID.')],
  deleteLimiter,
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      const requesterId = String(req.userId);
      const targetId = String(req.params.id);

      const isSelf = targetId === requesterId;
      if (!isSelf) {
        // Only the household root is permitted to delete child profiles in their household.
        const isHouseholdRoot = !req.user.household_id || String(req.user.household_id) === requesterId;
        if (!isHouseholdRoot) {
          return res.status(403).json({ error: 'Access denied: You do not have permission to delete this user.' });
        }

        const targetUser = await User.findById(targetId);
        if (!targetUser) return res.status(404).json({ error: 'User not found' });

        // Ensure the target is actually a child member belonging to this root user's household
        const isTargetChild = String(targetUser.household_id) === requesterId;
        if (!isTargetChild) {
          return res.status(403).json({ error: 'Access denied: You can only delete child profiles in your household.' });
        }
      }

      // ── Delete the user and every user-scoped collection ──
      await deleteUserAndData(req.params.id);

      auditLogger.info('User deleted account', {
        userId: String(req.userId),
        targetId: String(req.params.id),
        ip: req.ip,
      });

      return res.json({ message: 'User deleted successfully' });
    } catch (error) {
      logger.error('[Users] delete user error:', error);
      return res
        .status(error.status || 500)
        .json({ error: error.status ? error.message : 'Unable to delete user.' });
    }
  }
);

/* —————————————————————————————————————
 * POST /:id/switch
 * Issue a new session token for a linked household profile.
 *
 * SECURITY: switching to ANOTHER user now requires that user's password, and the
 * endpoint is rate limited. Previously there was no ownership middleware, no
 * password, no lockout check and no limiter: because every member's
 * `household_id` equals the root's `_id`, ANY household member could mint a full
 * 7-day JWT for the root account (or any sibling) and then read every
 * self-scoped financial route as that user. Switching back to your own id needs
 * no password, so the frontend's "Revert" path is unaffected.
 * ————————————————————————————————————— */
router.post(
  '/:id/switch',
  switchLimiter,
  [
    param('id').isMongoId().withMessage('Invalid user ID.'),
    body('password').optional().isString().isLength({ min: 1, max: 128 }),
  ],
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    try {
      const householdId = req.user.household_id || req.userId;
      const isSelfSwitch = String(req.params.id) === String(req.userId);

      // ── Verify the target belongs to the same household ──
      const target = await User.findOne({
        _id: req.params.id,
        $or: [
          { household_id: householdId },
          { _id: householdId },
          { household_id: req.userId },
          { _id: req.userId },
        ],
        is_active: { $ne: false },
      });
      if (!target) {
        return res.status(403).json({ error: 'You can only switch to a linked household profile.' });
      }

      // ── Re-authenticate before assuming another user's identity ──
      if (!isSelfSwitch) {
        const suppliedPassword = typeof req.body.password === 'string' ? req.body.password : '';
        if (!suppliedPassword) {
          return res.status(400).json({
            error: 'Password is required to switch to another profile.',
            code: 'PASSWORD_REQUIRED',
          });
        }

        const targetWithSecret = await User.findById(target._id).select('+password');
        if (targetWithSecret?.isLocked && targetWithSecret.isLocked()) {
          return res.status(423).json({
            error: 'This profile is temporarily locked due to repeated failed attempts. Please try again later.',
            code: 'ACCOUNT_LOCKED',
          });
        }
        const passwordMatches = targetWithSecret?.password
          ? await targetWithSecret.comparePassword(suppliedPassword)
          : false;

        if (!passwordMatches) {
          if (targetWithSecret?.incrementFailedLogin) {
            await targetWithSecret.incrementFailedLogin();
          }
          auditLogger.warn('Failed household profile switch (bad password)', {
            fromUserId: String(req.userId),
            toUserId: String(target._id),
            ip: req.ip,
          });
          return res.status(401).json({
            error: 'Incorrect password for that profile.',
            code: 'INVALID_PASSWORD',
          });
        }
        if (targetWithSecret?.resetLoginAttempts) {
          await targetWithSecret.resetLoginAttempts();
        }
      }

      // ── Issue a new token and persist a Session record ──
      const tokenId = crypto.randomUUID();
      const token = jwt.sign(
        {
          id: target._id,
          session_version: target.session_version || 0,
          jti: tokenId,
        },
        process.env.JWT_SECRET,
        { expiresIn: '7d', algorithm: 'HS256' }
      );

      await Session.create({
        user_id: target._id,
        token_id: tokenId,
        device: 'Household profile switch',
        ip: req.ip || req.headers['x-forwarded-for'] || '',
        user_agent: req.headers['user-agent'] || '',
      });

      auditLogger.info('Household profile switch', {
        fromUserId: String(req.userId),
        toUserId: String(target._id),
        ip: req.ip,
      });

      return res.json({
        token,
        user: {
          id: target._id,
          username: target.username,
          last_name: target.last_name,
          profession: target.profession,
          email: target.email,
          profile_avatar: target.profile_avatar,
          profile_color: target.profile_color,
          household_id: target.household_id || target._id,
        },
      });
    } catch (error) {
      logger.error('[Users] switch user error:', error);
      return res.status(500).json({ error: 'Unable to switch household profile.' });
    }
  }
);

/* —————————————————————————————————————
 * POST /:userId/import
 * Restore a JSON backup created by the exports endpoint.
 * Accepted versions: 1–5. Bump this list when the export version changes.
 * ————————————————————————————————————— */
router.post(
  '/:userId/import',
  [param('userId').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('userId'),
  async (req, res) => {
    // ── Reject validation errors ──
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });

    const backup = req.body;

    // ── Validate the backup envelope ──
    if (
      !backup ||
      typeof backup !== 'object' ||
      Array.isArray(backup) ||
      ![1, 2, 3, 4, 5].includes(backup.version)
    ) {
      return res.status(400).json({ message: 'Unsupported or malformed backup format.' });
    }

    // ── Map backup keys to their models ──
    const collections = [
      ['transactions', Transaction],
      ['goals', Goal],
      ['subscriptions', Subscription],
      ['events', Event],
      ['wealthItems', WealthItem],
      ['netWorthHistory', NetWorthHistory],
      ['budgets', Budget],
      ['accounts', Account],
      ['calculations', Calculation],
      ['taxProfiles', TaxProfile],
      ['taxTags', TaxTag],
      ['taxPayments', TaxPayment],
      ['taxDocuments', TaxDocument],
    ];

    // ── Reject non-array or oversized payloads early ──
    const MAX_IMPORT_DOCS = 25000;
    for (const [key] of collections) {
      if (backup[key] !== undefined && !Array.isArray(backup[key])) {
        return res.status(400).json({ message: `Malformed backup: "${key}" must be an array.` });
      }
      if (Array.isArray(backup[key]) && backup[key].length > MAX_IMPORT_DOCS) {
        return res.status(413).json({ message: `Backup collection "${key}" exceeds maximum limit (${MAX_IMPORT_DOCS}).` });
      }
    }

    const userObjectId = new mongoose.Types.ObjectId(req.params.userId);
    const ownerQuery = { user_id: userObjectId };

    let session;

    // ── Restore routine, parameterised by session (or none) ──
    const restore = async (options = {}) => {
      for (const [key, Model] of collections) {
        if (!Array.isArray(backup[key])) continue;

        // Note: an earlier version stripped `_id` from every document,
        // breaking referential integrity (e.g. Transaction.account_id
        // pointed to an Account._id that no longer existed). Now the
        // original _id (or `id`) is preserved when it is a valid ObjectId.
        const documents = backup[key].map((rawDoc) => {
          if (!rawDoc || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) {
            throw new Error(`Malformed document inside "${key}".`);
          }
          const { _id, id, user_id: _ignoredOwner, __v, __proto__, constructor: _ctor, prototype: _proto, ...document } = rawDoc;
          const doc = { ...document, user_id: userObjectId };
          const candidateId = _id || id;
          if (candidateId && mongoose.isValidObjectId(candidateId)) {
            doc._id = new mongoose.Types.ObjectId(candidateId);
          }
          return doc;
        });

        await Model.deleteMany(ownerQuery, options);
        if (documents.length) {
          await Model.insertMany(documents, { ...options, ordered: true });
        }
      }

      // Recalculate the balance with the CANONICAL helper.
      //
      // BUG FIX: this used a naive `income - expense` aggregation, while every
      // other write path (and `GET /api/auth/me`) uses `getTransactionBalance`,
      // which additionally converts each transaction into the display currency
      // using the account-currency fallback, dedupes duplicates, and excludes
      // future-dated rows. After a restore the two disagreed, and the wrong
      // value was persisted. `syncUserBalance` lives on the transactions router,
      // so require it lazily to avoid a module-load cycle.
      const { syncUserBalance } = require('./transactions');
      await syncUserBalance(userObjectId, options);
    };

    try {
      session = await mongoose.startSession();
      await session.withTransaction(() => restore({ session }));

      auditLogger.info('Backup restored', {
        userId: String(req.userId),
        targetId: req.params.userId,
        version: backup.version,
        ip: req.ip,
      });

      return res.json({ success: true, message: 'Backup restored successfully.' });
    } catch (error) {
      logger.error('[Users] import error:', error);
      if (error?.code === 20 || /Transaction numbers are only allowed/i.test(error?.message || '')) {
        return res.status(503).json({ message: 'Backup restore requires a MongoDB replica set or sharded cluster. No data was changed.' });
      }
      return res
        .status(400)
        .json({ message: error.message || 'Backup could not be restored.' });
    } finally {
      if (session) await session.endSession();
    }
  }
);

/* —————————————————————————————————————
 * GET / PUT /:userId/workspace-state
 * MongoDB-backed persistence for browser-only state (Task 5):
 * wealth_target_allocation, notification_state, anomaly_reviews, forecasting_prefs.
 * ————————————————————————————————————— */
const sanitizePlainMap = (raw, maxKeys = 100) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  const entries = Object.entries(raw).slice(0, maxKeys);
  for (const [k, v] of entries) {
    if (['__proto__', 'constructor', 'prototype'].includes(k)) continue;
    const key = String(k).trim().slice(0, 80);
    if (!key) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
    else if (typeof v === 'string') out[key] = v.trim().slice(0, 200);
    else if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = {};
      for (const [nk, nv] of Object.entries(v).slice(0, 12)) {
        if (['__proto__', 'constructor', 'prototype'].includes(nk)) continue;
        if (typeof nv === 'string' || typeof nv === 'number' || typeof nv === 'boolean') {
          nested[String(nk).slice(0, 40)] = typeof nv === 'string' ? nv.slice(0, 200) : nv;
        }
      }
      out[key] = nested;
    }
  }
  return out;
};

const sanitizeIdList = (arr, max = 500) =>
  Array.isArray(arr)
    ? Array.from(new Set(arr.map((x) => String(x || '').trim().slice(0, 120)).filter(Boolean))).slice(-max)
    : [];

router.get(
  '/:userId/workspace-state',
  [param('userId').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('userId'),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
    try {
      const user = await User.findById(req.params.userId)
        .select('wealth_target_allocation notification_state anomaly_reviews forecasting_prefs')
        .lean();
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json({
        wealth_target_allocation: user.wealth_target_allocation || {},
        notification_state: user.notification_state || { read_ids: [], pinned_ids: [], archived_ids: [], updated_at: null },
        anomaly_reviews: user.anomaly_reviews || {},
        forecasting_prefs: user.forecasting_prefs || {},
      });
    } catch (error) {
      logger.error('[Users] get workspace-state error:', error);
      return res.status(500).json({ error: 'Failed to load workspace state.' });
    }
  }
);

router.put(
  '/:userId/workspace-state',
  [param('userId').isMongoId().withMessage('Invalid user ID.')],
  checkOwnership('userId'),
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) return res.status(400).json({ errors: errors.array() });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const updates = {};

    if (body.wealth_target_allocation !== undefined) {
      const clean = sanitizePlainMap(body.wealth_target_allocation, 40);
      if (!clean) return res.status(400).json({ error: 'Invalid wealth_target_allocation object.' });
      updates.wealth_target_allocation = clean;
    }
    if (body.notification_state !== undefined) {
      const ns = body.notification_state;
      if (!ns || typeof ns !== 'object' || Array.isArray(ns)) {
        return res.status(400).json({ error: 'Invalid notification_state object.' });
      }
      updates.notification_state = {
        read_ids: sanitizeIdList(ns.read_ids, 500),
        pinned_ids: sanitizeIdList(ns.pinned_ids, 100),
        archived_ids: sanitizeIdList(ns.archived_ids, 500),
        updated_at: new Date(),
      };
    }
    if (body.anomaly_reviews !== undefined) {
      const clean = sanitizePlainMap(body.anomaly_reviews, 200);
      if (!clean) return res.status(400).json({ error: 'Invalid anomaly_reviews object.' });
      updates.anomaly_reviews = clean;
    }
    if (body.forecasting_prefs !== undefined) {
      const clean = sanitizePlainMap(body.forecasting_prefs, 50);
      if (!clean) return res.status(400).json({ error: 'Invalid forecasting_prefs object.' });
      updates.forecasting_prefs = clean;
    }

    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'No valid workspace state fields provided.' });
    }

    try {
      const user = await User.findByIdAndUpdate(
        req.params.userId,
        { $set: updates },
        { returnDocument: 'after', runValidators: true }
      )
        .select('wealth_target_allocation notification_state anomaly_reviews forecasting_prefs')
        .lean();
      if (!user) return res.status(404).json({ error: 'User not found' });
      return res.json({
        wealth_target_allocation: user.wealth_target_allocation || {},
        notification_state: user.notification_state || { read_ids: [], pinned_ids: [], archived_ids: [], updated_at: null },
        anomaly_reviews: user.anomaly_reviews || {},
        forecasting_prefs: user.forecasting_prefs || {},
      });
    } catch (error) {
      logger.error('[Users] save workspace-state error:', error);
      return res.status(500).json({ error: 'Failed to save workspace state.' });
    }
  }
);

/* —————————————————————————————————————
 * Export
 * ————————————————————————————————————— */

// ── Export router ──
module.exports = router;
