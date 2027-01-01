/* —————————————————————————————————————
 * Tax Routes
 * Full tax module: profiles, estimates, tagging, payments,
 * documents, reports, and an admin seeding endpoint.
 *
 * Key behaviors:
 *   - Feature-gated by FEATURE_TAX_MODULE env var. When disabled,
 *     every non-admin route returns 404.
 *   - Auth is required; admin routes additionally require `admin`.
 *   - Per-user rate limiters (userLimiter) key on the authenticated
 *     user ID, not IP.
 *   - Audit logs every data access via `audit()`.
 *   - Tax document `file_url` is encrypted at rest (AES-256-GCM).
 *   - Optimistic concurrency on profiles via `_version`.
 *   - All numeric/list validation uses express-validator.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const crypto = require('crypto');
const express = require('express');
const { config } = require('../config/env');
const rateLimit = require('express-rate-limit');
const { body, param, query, validationResult } = require('express-validator');
const TaxProfile = require('../models/TaxProfile');
const TaxRuleSet = require('../models/TaxRuleSet');
const TaxTag = require('../models/TaxTag');
const TaxPayment = require('../models/TaxPayment');
const TaxDocument = require('../models/TaxDocument');
const Transaction = require('../models/Transaction');
const WealthItem = require('../models/WealthItem');
const auth = require('../middleware/auth');
const admin = require('../middleware/admin');
const { logger, auditLogger } = require('../utils/logger');
const {
  estimateAnnualTax,
  calculateCapitalGains,
  calculateSalesTaxSummary,
} = require('../services/taxEngine');
const indiaRules = require('../services/taxRules/india-2024');
const usRules = require('../services/taxRules/us-federal-2024');
const builtInRules = [...indiaRules, ...usRules];

// ── Create router ──
const router = express.Router();

/* —————————————————————————————————————
 * Constants
 * ————————————————————————————————————— */

// ── Jurisdictions supported by the tax engine ──
const supportedJurisdictions = new Set(['IN', 'US']);

// ── Treatments that count as deductible for duplicate-deduction checks ──
const deductibleTreatments = new Set([
  'deductible', 'business_expense', 'medical', 'charity', 'retirement', 'education',
]);

/* —————————————————————————————————————
 * Helpers
 * ————————————————————————————————————— */

// ── Return the authenticated user's ID as a string ──
const userIdOf = (req) => String(req.user?.id || '');

// ── Feature flag check ──
// Uses the VALIDATED boolean from config/env.js, whose default is
// `NODE_ENV !== 'production'` — i.e. on in development, off in production.
//
// The previous hand-rolled check compared `process.env.FEATURE_TAX_MODULE == null`
// to detect "unset", but envalid had already coerced an empty value to the STRING
// '' (not null/undefined). So `FEATURE_TAX_MODULE=` in a .env file — the natural
// way to express "leave it at the default" — was neither 'true' nor null, and the
// module silently stayed disabled even in development.
const isEnabled = () => config.FEATURE_TAX_MODULE;

/* ── Rate limiters ────────────────────────────────────────── */

// ── Build a per-user rate limiter ──
// Keys on the authenticated user ID, falling back to 'anonymous'.
const userLimiter = (max, windowMs, message) => rateLimit({
  windowMs,
  max,
  keyGenerator: (req) => userIdOf(req) || 'anonymous',
  validate: { keyGeneratorIpFallback: false },
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: message },
});

// ── Per-route limiter instances ──
const estimateLimiter = userLimiter(60, 60 * 60 * 1000, 'Estimate rate limit reached. Please try again later.');
const gainsLimiter = userLimiter(30, 60 * 60 * 1000, 'Capital-gains estimate rate limit reached. Please try again later.');
const tagLimiter = userLimiter(200, 60 * 60 * 1000, 'Tax-tag rate limit reached. Please try again later.');
const reportLimiter = userLimiter(10, 60 * 60 * 1000, 'Tax report rate limit reached. Please try again later.');
const generalLimiter = userLimiter(120, 15 * 60 * 1000, 'Too many tax requests. Please try again later.');

/* ── Validation helpers ───────────────────────────────────── */

// ── Return 400 with the first validation error, or true if valid ──
const resultOrBadRequest = (req, res) => {
  const result = validationResult(req);
  if (!result.isEmpty()) {
    res.status(400).json({
      error: result.array()[0].msg,
      code: 'TAX_VALIDATION_ERROR',
      errors: result.array(),
    });
    return false;
  }
  return true;
};

// ── Reusable validators ──
const idParam = param('id').isMongoId().withMessage('Invalid tax resource ID.');
const profileIdBody = body('profile_id').isMongoId().withMessage('A valid tax profile is required.');

// ── Parse a monetary value from request input ──
// Returns:
//   - undefined when optional and absent
//   - null when required and absent, or when invalid
//   - a two-decimal number otherwise
const parseMoney = (value, { required = false, positive = false } = {}) => {
  if (value === undefined || value === null || value === '') return required ? null : undefined;
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < (positive ? Number.EPSILON : 0)) return null;
  return Number(amount.toFixed(2));
};

// ── Compute fiscal-year start/end bounds for a profile ──
// India: April 1 → next April 1. US: Jan 1 → next Jan 1.
const fiscalBounds = (profile) => {
  const year = Number(profile.fiscal_year);
  if (profile.jurisdiction === 'IN') {
    return {
      start: new Date(`${year}-04-01T00:00:00.000Z`),
      end: new Date(`${year + 1}-04-01T00:00:00.000Z`),
    };
  }
  return {
    start: new Date(`${year}-01-01T00:00:00.000Z`),
    end: new Date(`${year + 1}-01-01T00:00:00.000Z`),
  };
};

/* ── Audit helper ─────────────────────────────────────────── */

// ── Emit a structured audit log entry for tax data access ──
const audit = (req, action, profileId = null, extra = {}) => {
  auditLogger.info('Tax data access', {
    userId: userIdOf(req),
    profileId: profileId ? String(profileId) : null,
    action,
    ip: req.ip,
    timestamp: new Date().toISOString(),
    ...extra,
  });
};

/* ── Data-access helpers ──────────────────────────────────── */

// ── Load a tax profile owned by the authenticated user ──
const findOwnedProfile = async (req, id) =>
  TaxProfile.findOne({ _id: id, user_id: userIdOf(req) });

// ── Load the rule set matching a profile's jurisdiction/year/regime with auto-seed fallback ──
const getRuleSet = async (profile) => {
  if (!profile) return null;
  const fiscalYear = Number(profile.fiscal_year);
  let ruleSet = await TaxRuleSet.findOne({
    jurisdiction: profile.jurisdiction,
    fiscal_year: fiscalYear,
    regime: profile.tax_regime,
  }).lean();

  if (!ruleSet) {
    // 1. Check built-in rules for exact match
    const exactMatch = builtInRules.find(
      (r) => r.jurisdiction === profile.jurisdiction &&
             r.fiscal_year === fiscalYear &&
             r.regime === profile.tax_regime
    );
    if (exactMatch) {
      try {
        await TaxRuleSet.updateOne(
          { rule_key: exactMatch.rule_key },
          { $set: exactMatch },
          { upsert: true, runValidators: true }
        );
      } catch (err) {
        logger.warn(`Could not seed matched tax rule set: ${err.message}`);
      }
      return exactMatch;
    }

    // 2. Check built-in rules for baseline match by jurisdiction & regime
    const baseline = builtInRules.find(
      (r) => r.jurisdiction === profile.jurisdiction && r.regime === profile.tax_regime
    ) || builtInRules.find((r) => r.jurisdiction === profile.jurisdiction);

    if (baseline) {
      const yearDiff = fiscalYear - Number(baseline.fiscal_year || 2024);
      const shiftDate = (d) => {
        if (!d) return d;
        const copy = new Date(d);
        copy.setFullYear(copy.getFullYear() + yearDiff);
        return copy;
      };

      const adaptedKey = `${profile.jurisdiction.toUpperCase()}-${fiscalYear}-${(profile.tax_regime || baseline.regime).toUpperCase()}`;
      const adapted = {
        ...baseline,
        rule_key: adaptedKey,
        fiscal_year: fiscalYear,
        regime: profile.tax_regime || baseline.regime,
        advance_tax_dates: Array.isArray(baseline.advance_tax_dates)
          ? baseline.advance_tax_dates.map(shiftDate)
          : [],
        advance_tax_schedule: Array.isArray(baseline.advance_tax_schedule)
          ? baseline.advance_tax_schedule.map((item) => ({ ...item, date: shiftDate(item.date) }))
          : [],
      };
      try {
        await TaxRuleSet.updateOne(
          { rule_key: adaptedKey },
          { $set: adapted },
          { upsert: true, runValidators: true }
        );
      } catch (err) {
        logger.warn(`Could not seed adapted tax rule set: ${err.message}`);
      }
      return adapted;
    }
  }

  return ruleSet;
};

// ── Respond with a clear error when no matching rule set exists ──
const missingRules = (res, profile) => res.status(400).json({
  error: `Tax rules for ${profile.jurisdiction} ${profile.fiscal_year} are not yet available.`,
  code: 'TAX_RULES_MISSING',
});

// ── Load the user's transactions within the profile's fiscal year ──
const getFiscalTransactions = async (req, profile) => {
  const { start, end } = fiscalBounds(profile);
  return Transaction.find({
    user_id: userIdOf(req),
    is_deleted: { $ne: true },
    date: { $gte: start, $lt: end },
  }).sort({ date: 1 }).lean();
};

// ── Load the user's tax-tagged transactions, joined with the tag row ──
// Optionally scoped to a profile and/or a date range.
const getTaggedTransactions = async (req, profileId, start, end) => {
  const tagQuery = { user_id: userIdOf(req) };
  if (profileId) tagQuery.tax_profile_id = profileId;

  const tags = await TaxTag.find(tagQuery).lean();
  if (!tags.length) return [];

  const ids = tags.map((tag) => tag.transaction_id);
  const transactionQuery = {
    _id: { $in: ids },
    user_id: userIdOf(req),
    is_deleted: { $ne: true },
  };
  if (start || end) {
    transactionQuery.date = {
      ...(start ? { $gte: new Date(start) } : {}),
      ...(end ? { $lt: new Date(end) } : {}),
    };
  }

  const transactions = await Transaction.find(transactionQuery).lean();
  const byId = new Map(transactions.map((tx) => [String(tx._id), tx]));

  return tags
    .map((tag) => ({ tag, transaction: byId.get(String(tag.transaction_id)) }))
    .filter((item) => item.transaction);
};

// ── Helper to forward async errors to Express error handler ──
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

/* ── Document encryption ──────────────────────────────────── */

// ── Derive the AES-256-GCM key from the env-provided secret ──
const getCryptoKey = () => {
  const configured =
    config.TAX_FIELD_ENCRYPTION_KEY ||
    config.JWT_SECRET ||
    process.env.TAX_FIELD_ENCRYPTION_KEY ||
    process.env.JWT_SECRET;
  if (!configured && (config.NODE_ENV === 'production' || process.env.NODE_ENV === 'production')) {
    throw new Error('FATAL: TAX_FIELD_ENCRYPTION_KEY or JWT_SECRET must be configured in production.');
  }
  const raw = String(configured || 'mcw-default-tax-encryption-secret-key-32').trim();
  return crypto.createHash('sha256').update(raw).digest();
};

// ── Encrypt a string into iv.tag.ciphertext (base64url encoded) ──
const encrypt = (value) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getCryptoKey(), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
};

// ── Decrypt the iv.tag.ciphertext format produced by `encrypt` ──
const decrypt = (value) => {
  const [ivPart, tagPart, encryptedPart] = String(value || '').split('.');
  if (!ivPart || !tagPart || !encryptedPart) return '';
  const decipher = crypto.createDecipheriv('aes-256-gcm', getCryptoKey(), Buffer.from(ivPart, 'base64url'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedPart, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
};

// ── Prepare a document for API output (decrypts file_url) ──
const serializeDocument = (doc) => {
  const plain = { ...doc };
  try {
    plain.file_url = decrypt(doc.file_url);
  } catch {
    plain.file_url = null;
  }
  return plain;
};

/* —————————————————————————————————————
 * Router Middleware
 * ————————————————————————————————————— */

// ── Cache-Control + feature gate (admin routes bypass the gate) ──
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  if (!isEnabled() && !req.path.startsWith('/admin/')) {
    return res.status(404).json({ error: 'Tax module is not enabled.' });
  }
  return next();
});

// ── Admin route mounted BEFORE user JWT auth so x-admin-token works directly ──
router.post('/admin/seed-rules', generalLimiter, admin, asyncHandler(async (req, res) => {
  const indiaRules = require('../services/taxRules/india-2024');
  const usRules = require('../services/taxRules/us-federal-2024');
  const rules = [...indiaRules, ...usRules];

  for (const rule of rules) {
    await TaxRuleSet.updateOne(
      { rule_key: rule.rule_key },
      { $set: rule },
      { upsert: true, runValidators: true },
    );
  }

  audit(req, 'admin_seed');
  return res.json({ seeded: rules.length, message: 'Tax rules seeded idempotently.' });
}));

// ── Auth + general rate limit for all user tax routes ──
router.use(auth);
router.use(generalLimiter);

/* —————————————————————————————————————
 * Tax Profiles
 * ————————————————————————————————————— */

// ── GET /profiles
// List the user's tax profiles, excluding legacy/incomplete records.
router.get('/profiles', asyncHandler(async (req, res) => {
  // Ignore legacy/incomplete records so the UI never renders a profile
  // with undefined jurisdiction or fiscal year. They remain untouched
  // for audit.
  const profiles = await TaxProfile.find({
    user_id: userIdOf(req),
    name: { $type: 'string', $ne: '' },
    jurisdiction: { $in: Array.from(supportedJurisdictions) },
    fiscal_year: { $gte: 2000 },
  }).sort({ fiscal_year: -1, created_at: -1 }).lean();

  audit(req, 'view');
  return res.json({ profiles });
}));

// ── POST /profiles
// Create a new tax profile.
router.post('/profiles', [
  body('name').trim().isLength({ min: 1, max: 100 }),
  body('jurisdiction').isIn(Array.from(supportedJurisdictions)),
  body('fiscal_year').isInt({ min: 2000, max: 2100 }),
  body('filing_status').optional().isIn(['single', 'married_joint', 'married_separate', 'head_of_household']),
  body('tax_regime').optional().isIn(['new', 'old', 'federal']),
  body('currency').isLength({ min: 3, max: 3 }).isAlphanumeric(),
  body('tax_id_last4').optional({ checkFalsy: true, nullable: true })
    .matches(/^[A-Za-z0-9]{4}$/)
    .withMessage('Only the last four tax-ID characters may be stored.'),
], asyncHandler(async (req, res) => {
  // ── Validate input ──
  if (!resultOrBadRequest(req, res)) return;

  // ── Check for an existing profile for the same fiscal year ──
  const duplicate = await TaxProfile.exists({
    user_id: userIdOf(req),
    fiscal_year: Number(req.body.fiscal_year),
  });

  // ── Create the profile (explicit field allowlist — prevent mass assignment) ──
  const profile = await TaxProfile.create({
    user_id: userIdOf(req),
    household_id: req.user.household_id || null,
    name: req.body.name,
    jurisdiction: req.body.jurisdiction,
    fiscal_year: Number(req.body.fiscal_year),
    filing_status: req.body.filing_status || 'single',
    currency: String(req.body.currency).toUpperCase(),
    tax_id_last4: req.body.tax_id_last4
      ? String(req.body.tax_id_last4).toUpperCase()
      : null,
    tax_regime: req.body.tax_regime || (req.body.jurisdiction === 'US' ? 'federal' : 'new'),
    standard_deduction_override: req.body.standard_deduction_override ?? null,
    itemized_deductions: Array.isArray(req.body.itemized_deductions) ? req.body.itemized_deductions.slice(0, 50) : [],
    tax_credits: Array.isArray(req.body.tax_credits) ? req.body.tax_credits.slice(0, 50) : [],
    capital_loss_carryforward: Number.isFinite(Number(req.body.capital_loss_carryforward)) ? Math.max(0, Number(req.body.capital_loss_carryforward)) : 0,
    is_active: true,
  });

  audit(req, 'create', profile._id);
  return res.status(201).json({
    profile,
    warning: duplicate ? 'Another profile already exists for this fiscal year.' : null,
    message: 'Tax profile created.',
  });
}));

// ── GET /profiles/:id
// Fetch a single owned tax profile.
router.get('/profiles/:id', [idParam], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const profile = await findOwnedProfile(req, req.params.id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }

  audit(req, 'view', profile._id);
  return res.json({ profile });
}));

// ── PUT /profiles/:id
// Update a profile with optimistic concurrency via `_version`.
router.put('/profiles/:id', [idParam], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Whitelist updatable fields ──
  const allowed = [
    'name', 'jurisdiction', 'fiscal_year', 'filing_status', 'tax_regime',
    'dependents', 'residency_status', 'currency', 'pre_tax_contributions',
    'itemized_deductions', 'tax_credits', 'capital_loss_carryforward',
    'shared_with_household', 'tax_id_last4', 'notes', 'is_active',
  ];
  const updates = Object.fromEntries(
    Object.entries(req.body).filter(([key]) => allowed.includes(key))
  );

  // ── Normalize / validate specific fields ──
  if (updates.tax_id_last4 === '') updates.tax_id_last4 = null;
  if (updates.jurisdiction && !supportedJurisdictions.has(String(updates.jurisdiction))) {
    return res.status(400).json({ error: 'Unsupported tax jurisdiction.' });
  }
  if (updates.tax_id_last4 && !/^[A-Za-z0-9]{4}$/.test(String(updates.tax_id_last4))) {
    return res.status(400).json({ error: 'Only the last four tax-ID characters may be stored.' });
  }

  // ── Apply the update (guarded by `_version` when provided) ──
  const profile = await TaxProfile.findOneAndUpdate(
    {
      _id: req.params.id,
      user_id: userIdOf(req),
      ...(req.body._version !== undefined ? { _version: Number(req.body._version) } : {}),
    },
    {
      $set: {
        ...updates,
        ...(updates.currency ? { currency: String(updates.currency).toUpperCase() } : {}),
      },
      $inc: { _version: 1 },
    },
    { new: true, runValidators: true },
  );

  // ── Reject on version conflict ──
  if (!profile) {
    return res.status(409).json({
      error: 'Profile changed in another tab. Refresh and try again.',
      code: 'TAX_PROFILE_CONFLICT',
    });
  }

  audit(req, 'update', profile._id);
  return res.json({ profile, message: 'Tax profile updated.' });
}));

// ── DELETE /profiles/:id
// Delete a profile and all associated tax records.
router.delete('/profiles/:id', [idParam], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const profile = await findOwnedProfile(req, req.params.id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }

  // ── Delete tag/payment/document records and the profile itself ──
  await Promise.all([
    TaxTag.deleteMany({ user_id: userIdOf(req), tax_profile_id: profile._id }),
    TaxPayment.deleteMany({ user_id: userIdOf(req), tax_profile_id: profile._id }),
    TaxDocument.deleteMany({ user_id: userIdOf(req), tax_profile_id: profile._id }),
    TaxProfile.deleteOne({ _id: profile._id }),
  ]);

  audit(req, 'delete', profile._id);
  return res.json({ message: 'Tax profile and associated tax records deleted.' });
}));

/* —————————————————————————————————————
 * Estimates
 * ————————————————————————————————————— */

// ── Shared estimate logic, called by /estimate ──
const estimate = async (req, res) => {
  // ── Load the profile ──
  const profile = await findOwnedProfile(req, req.body.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }

  // ── Require a matching rule set ──
  const ruleSet = await getRuleSet(profile);
  if (!ruleSet) return missingRules(res, profile);

  // ── Load fiscal transactions and optional income override ──
  const transactions = await getFiscalTransactions(req, profile);
  let incomeOverride;
  if (req.body.income_override !== undefined) {
    incomeOverride = parseMoney(req.body.income_override);
    if (incomeOverride === null) {
      return res.status(400).json({
        error: 'Income cannot be negative or malformed.',
        code: 'TAX_NEGATIVE_INCOME',
      });
    }
  }
  const incomeTransactions = incomeOverride == null
    ? transactions
    : [{ type: 'income', amount: incomeOverride }];

  // ── Load supporting data ──
  const tagged = await getTaggedTransactions(
    req, profile._id, fiscalBounds(profile).start, fiscalBounds(profile).end
  );
  const payments = await TaxPayment.find({
    user_id: userIdOf(req),
    tax_profile_id: profile._id,
  }).lean();
  // Bound sold holdings to the profile's fiscal year. Previously every
  // holding the user had ever sold was re-taxed inside each year's estimate.
  const holdings = await WealthItem.find({
    user_id: userIdOf(req),
    sold_at: {
      $gte: fiscalBounds(profile).start,
      $lt: fiscalBounds(profile).end,
    },
  }).lean();

  // ── Run the tax engine ──
  const result = estimateAnnualTax({
    profile: profile.toObject(),
    ruleSet,
    transactions: incomeTransactions,
    taggedTransactions: tagged,
    payments,
    holdings,
  });
  if (!result) {
    return res.status(400).json({ error: 'Tax data is incomplete. Verify the profile and rule set.' });
  }

  audit(req, 'estimate', profile._id);
  return res.json({
    estimate: result,
    profile,
    ruleSet: {
      jurisdiction: ruleSet.jurisdiction,
      fiscal_year: ruleSet.fiscal_year,
      regime: ruleSet.regime,
      currency: ruleSet.currency,
      brackets: ruleSet.brackets,
      standard_deduction: ruleSet.standard_deduction,
      advance_tax_dates: ruleSet.advance_tax_dates,
      advance_tax_schedule: ruleSet.advance_tax_schedule,
      metadata: ruleSet.metadata,
    },
  });
};

// ── POST /estimate
// Run a tax estimate for a profile.
router.post('/estimate', estimateLimiter, [profileIdBody], async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;
  try {
    return await estimate(req, res);
  } catch (error) {
    logger.error('Tax estimate failed', error);
    return res.status(error.status || 500).json({ error: error.message || 'Tax estimate failed.' });
  }
});

// ── POST /estimate/compare
// Compare new vs. old regime for Indian profiles.
router.post('/estimate/compare', estimateLimiter, [profileIdBody], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Load and validate the profile ──
  const profile = await findOwnedProfile(req, req.body.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }
  if (profile.jurisdiction !== 'IN') {
    return res.status(400).json({ error: 'Regime comparison is currently available for India profiles only.' });
  }

  // ── Load supporting data once ──
  const transactions = await getFiscalTransactions(req, profile);
  const tagged = await getTaggedTransactions(
    req, profile._id, fiscalBounds(profile).start, fiscalBounds(profile).end
  );
  const payments = await TaxPayment.find({
    user_id: userIdOf(req),
    tax_profile_id: profile._id,
  }).lean();
  // Bound sold holdings to the profile's fiscal year. Previously every
  // holding the user had ever sold was re-taxed inside each year's estimate.
  const holdings = await WealthItem.find({
    user_id: userIdOf(req),
    sold_at: {
      $gte: fiscalBounds(profile).start,
      $lt: fiscalBounds(profile).end,
    },
  }).lean();

  // ── Run the estimate under each regime ──
  const comparison = {};
  for (const regime of ['new', 'old']) {
    const ruleSet = await getRuleSet({
      jurisdiction: 'IN',
      fiscal_year: profile.fiscal_year,
      tax_regime: regime,
    });
    if (!ruleSet) return missingRules(res, { ...profile.toObject(), jurisdiction: 'IN' });
    comparison[regime] = estimateAnnualTax({
      profile: { ...profile.toObject(), tax_regime: regime },
      ruleSet,
      transactions,
      taggedTransactions: tagged,
      payments,
      holdings,
    });
  }

  audit(req, 'regime_compare', profile._id);
  return res.json({ comparison });
}));

// ── POST /estimate/capital-gains
// Estimate capital gains tax from sold holdings.
router.post('/estimate/capital-gains', gainsLimiter, [profileIdBody], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Load the profile and matching rule set ──
  const profile = await findOwnedProfile(req, req.body.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }
  const ruleSet = await getRuleSet(profile);
  if (!ruleSet) return missingRules(res, profile);

  // ── Load sold holdings and run the calculation ──
  // Bound sold holdings to the profile's fiscal year. Previously every
  // holding the user had ever sold was re-taxed inside each year's estimate.
  const holdings = await WealthItem.find({
    user_id: userIdOf(req),
    sold_at: {
      $gte: fiscalBounds(profile).start,
      $lt: fiscalBounds(profile).end,
    },
  }).lean();
  const result = calculateCapitalGains({ holdings, ruleSet });

  audit(req, 'capital_gains_estimate', profile._id);
  return res.json({ capital_gains: result });
}));

/* —————————————————————————————————————
 * Transaction Tagging
 * ————————————————————————————————————— */

// ── POST /tag
// Create or update a tax tag for a transaction.
router.post('/tag', tagLimiter, [
  body('transaction_id').isMongoId(),
  profileIdBody,
  body('treatment').isIn([
    'deductible', 'non_deductible', 'capital_gain', 'capital_loss', 'exempt',
    'business_expense', 'medical', 'charity', 'retirement', 'education',
  ]),
  body('portion').optional().isFloat({ min: 0, max: 100 }),
], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Ensure the transaction belongs to the user ──
  const transaction = await Transaction.findOne({
    _id: req.body.transaction_id,
    user_id: userIdOf(req),
    is_deleted: { $ne: true },
  }).lean();
  if (!transaction) return res.status(403).json({ error: 'You can only tag your own transactions.' });

  // ── Ensure the profile belongs to the user ──
  const profile = await findOwnedProfile(req, req.body.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }

  // ── Guard against switching to/from a deductible treatment ──
  // SECURITY: scoped by user_id. `transaction_id` is globally unique on TaxTag,
  // so an unscoped lookup could read (and the upsert below could mutate) another
  // user's tag document.
  const existing = await TaxTag.findOne({
    transaction_id: transaction._id,
    user_id: userIdOf(req),
  }).lean();
  if (
    existing &&
    existing.treatment !== req.body.treatment &&
    (deductibleTreatments.has(existing.treatment) || deductibleTreatments.has(req.body.treatment))
  ) {
    return res.status(409).json({
      error: `This transaction is already claimed under ${existing.treatment}. Remove the other tag first.`,
      code: 'TAX_DUPLICATE_DEDUCTION',
    });
  }

  // ── Upsert the tax tag ──
  const tag = await TaxTag.findOneAndUpdate(
    { transaction_id: transaction._id, user_id: userIdOf(req) },
    {
      $set: {
        user_id: userIdOf(req),
        tax_profile_id: profile._id,
        treatment: req.body.treatment,
        portion: req.body.portion ?? 100,
        note: String(req.body.note || '').slice(0, 500),
      },
    },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  );

  audit(req, 'tag_create', profile._id, { transactionId: String(transaction._id) });
  return res.json({ tag, message: 'Transaction tagged for tax.' });
}));

// ── DELETE /tag/:transaction_id
// Remove the tax tag for a transaction.
router.delete('/tag/:transaction_id', [param('transaction_id').isMongoId()], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  await TaxTag.deleteOne({
    transaction_id: req.params.transaction_id,
    user_id: userIdOf(req),
  });
  audit(req, 'tag_delete');
  return res.json({ message: 'Tax tag removed.' });
}));

// ── GET /tagged-transactions
// List tax-tagged transactions, optionally filtered by profile and treatment.
router.get('/tagged-transactions', [query('profile_id').optional().isMongoId()], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const rows = await getTaggedTransactions(
    req, req.query.profile_id, req.query.start, req.query.end
  );
  const treatment = req.query.treatment ? String(req.query.treatment) : null;
  const filtered = treatment ? rows.filter((row) => row.tag.treatment === treatment) : rows;

  return res.json({ transactions: filtered, total: filtered.length });
}));

/* —————————————————————————————————————
 * Tax Payments
 * ————————————————————————————————————— */

// ── GET /payments
// List tax payments, optionally scoped to a profile.
router.get('/payments', [query('profile_id').optional().isMongoId()], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const filter = { user_id: userIdOf(req) };
  if (req.query.profile_id) filter.tax_profile_id = req.query.profile_id;

  const payments = await TaxPayment.find(filter).sort({ payment_date: -1 }).lean();
  return res.json({ payments });
}));

// ── POST /payments
// Record a new tax payment.
router.post('/payments', [
  profileIdBody,
  body('amount').isFloat({ gt: 0 }),
  body('currency').isLength({ min: 3, max: 3 }).isAlphanumeric(),
  body('payment_date').isISO8601(),
  body('payment_type').isIn(['advance_tax', 'tds', 'quarterly', 'self_assessment', 'other']),
], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Ensure the profile belongs to the user ──
  const profile = await findOwnedProfile(req, req.body.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }

  // ── Create the payment record (explicit field allowlist) ──
  const payment = await TaxPayment.create({
    user_id: userIdOf(req),
    tax_profile_id: profile._id,
    payment_type: req.body.payment_type,
    amount: Number(req.body.amount),
    currency: String(req.body.currency).toUpperCase(),
    payment_date: req.body.payment_date,
    quarter: req.body.quarter ?? null,
    reference: req.body.reference ? String(req.body.reference).trim().slice(0, 120) : null,
    notes: req.body.notes ? String(req.body.notes).trim().slice(0, 500) : null,
  });

  audit(req, 'payment_create', profile._id);
  return res.status(201).json({ payment, message: 'Tax payment recorded.' });
}));

// ── DELETE /payments/:id
// Remove a tax payment.
router.delete('/payments/:id', [idParam], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const deleted = await TaxPayment.findOneAndDelete({
    _id: req.params.id,
    user_id: userIdOf(req),
  });
  if (!deleted) return res.status(404).json({ error: 'Tax payment not found.' });

  audit(req, 'payment_delete', deleted.tax_profile_id);
  return res.json({ message: 'Tax payment removed.' });
}));

/* —————————————————————————————————————
 * Tax Documents
 * ————————————————————————————————————— */

// ── GET /documents
// List tax documents with `file_url` decrypted for display.
router.get('/documents', [query('profile_id').optional().isMongoId()], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const filter = { user_id: userIdOf(req) };
  if (req.query.profile_id) filter.tax_profile_id = req.query.profile_id;

  const documents = await TaxDocument.find(filter)
    .sort({ issue_date: -1, created_at: -1 })
    .lean();

  audit(req, 'document_view');
  return res.json({ documents: documents.map(serializeDocument) });
}));

// ── POST /documents
// Index a new tax document (file_url is encrypted at rest).
router.post('/documents', [
  profileIdBody,
  body('document_type').isIn(['w2', '1099', 'form16', 't4', 't5', 'receipt', 'invoice', 'other']),
  body('label').trim().isLength({ min: 1, max: 200 }),
  body('file_url').isURL({ protocols: ['http', 'https'], require_protocol: true }).isLength({ max: 4096 }),
  body('file_size').isInt({ min: 0, max: 10 * 1024 * 1024 }),
  body('mime_type').trim().isLength({ min: 1, max: 120 }),
], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Ensure the profile belongs to the user ──
  const profile = await findOwnedProfile(req, req.body.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }

  // ── Create the document with an encrypted file_url (explicit field allowlist) ──
  const document = await TaxDocument.create({
    user_id: userIdOf(req),
    tax_profile_id: profile._id,
    document_type: req.body.document_type,
    label: req.body.label,
    file_url: encrypt(req.body.file_url),
    file_size: Number(req.body.file_size),
    mime_type: req.body.mime_type,
    issue_date: req.body.issue_date || undefined,
    notes: req.body.notes ? String(req.body.notes).trim().slice(0, 500) : null,
  });

  audit(req, 'document_create', profile._id);
  return res.status(201).json({
    document: serializeDocument(document.toObject()),
    message: 'Tax document indexed.',
  });
}));

// ── DELETE /documents/:id
// Remove a tax document.
router.delete('/documents/:id', [idParam], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  const deleted = await TaxDocument.findOneAndDelete({
    _id: req.params.id,
    user_id: userIdOf(req),
  });
  if (!deleted) return res.status(404).json({ error: 'Tax document not found.' });

  audit(req, 'document_delete', deleted.tax_profile_id);
  return res.json({ message: 'Tax document removed.' });
}));

/* —————————————————————————————————————
 * Reports
 * ————————————————————————————————————— */

// ── GET /report/:profile_id
// Generate a tax report (json default, csv optional, pdf client-side).
router.get('/report/:profile_id', reportLimiter, [
  param('profile_id').isMongoId(),
  query('format').optional().isIn(['json', 'csv', 'pdf']),
], asyncHandler(async (req, res) => {
  if (!resultOrBadRequest(req, res)) return;

  // ── Load the profile and rule set ──
  const profile = await findOwnedProfile(req, req.params.profile_id);
  if (!profile) {
    return res.status(404).json({
      error: 'Tax profile not found. Create one first.',
      code: 'TAX_PROFILE_NOT_FOUND',
    });
  }
  const ruleSet = await getRuleSet(profile);
  if (!ruleSet) return missingRules(res, profile);

  // ── Load all report inputs ──
  const transactions = await getFiscalTransactions(req, profile);
  const tagged = await getTaggedTransactions(
    req, profile._id, fiscalBounds(profile).start, fiscalBounds(profile).end
  );
  const payments = await TaxPayment.find({
    user_id: userIdOf(req),
    tax_profile_id: profile._id,
  }).lean();
  // Bound sold holdings to the profile's fiscal year. Previously every
  // holding the user had ever sold was re-taxed inside each year's estimate.
  const holdings = await WealthItem.find({
    user_id: userIdOf(req),
    sold_at: {
      $gte: fiscalBounds(profile).start,
      $lt: fiscalBounds(profile).end,
    },
  }).lean();

  // ── Compute the estimate and sales-tax summary ──
  const estimateResult = estimateAnnualTax({
    profile: profile.toObject(),
    ruleSet,
    transactions,
    taggedTransactions: tagged,
    payments,
    holdings,
  });
  const salesTax = calculateSalesTaxSummary({
    transactions,
    defaultRate: ruleSet.sales_tax_default,
  });

  const report = {
    generated_at: new Date().toISOString(),
    disclaimer: 'Estimate only; not tax advice.',
    profile,
    estimate: estimateResult,
    sales_tax: salesTax,
    transactions_count: transactions.length,
  };

  const format = req.query.format || 'json';
  audit(req, 'export', profile._id, { format });

  // ── PDF is handled client-side via browser print ──
  if (format === 'pdf') {
    return res.status(501).json({
      error: 'PDF export is available through the browser print-to-PDF view.',
      code: 'TAX_PDF_CLIENT_EXPORT',
    });
  }

  // ── CSV output ──
  if (format === 'csv') {
    // Prefix formula-triggering characters so spreadsheets treat them
    // as text rather than evaluating them.
    const escape = (value) => {
      const raw = String(value ?? '');
      const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };

    const rows = [
      ['Metric', 'Value'],
      ['Gross income', estimateResult?.grossIncome ?? ''],
      ['Taxable income', estimateResult?.taxableIncome ?? ''],
      ['Tax before credits', estimateResult?.taxBeforeCredits ?? ''],
      ['Credits applied', estimateResult?.creditsApplied ?? ''],
      ['Capital gains tax', estimateResult?.capitalGains?.total ?? ''],
      ['Total liability', estimateResult?.totalLiability ?? ''],
      ['Payments made', estimateResult?.paymentsMade ?? ''],
      ['Balance due', estimateResult?.balanceDue ?? ''],
      ['Refund expected', estimateResult?.refundExpected ?? ''],
      ['Disclaimer', report.disclaimer],
    ];

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="mycoinwise-tax-${profile.fiscal_year}.csv"`);
    return res.send(`\uFEFF${rows.map((row) => row.map(escape).join(',')).join('\n')}`);
  }

  // ── Default JSON output ──
  return res.json({ report });
}));

/* —————————————————————————————————————
 * Export
 * ————————————————————————————————————— */

// ── Export router ──
module.exports = router;