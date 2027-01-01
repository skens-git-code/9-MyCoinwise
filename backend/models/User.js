/* —————————————————————————————————————
 * User Model
 * Stores identity, financial profile, security state, and
 * preferences for each account.
 *
 * Key behaviors:
 *   - Passwords are hashed with bcrypt (cost 12) in pre-save.
 *   - Brute-force lock: MAX_FAILED_LOGINS attempts trigger a
 *     LOCK_DURATION_MINUTES lockout via `locked_until`.
 *   - `session_version` is bumped to invalidate all issued JWTs.
 *   - Sensitive fields use `select: false` and must be explicitly
 *     requested (e.g. `.select('+password')`).
 *   - Reset tokens are stored as SHA-256 hashes, not raw values.
 *   - `MAX_FAILED_LOGINS` and `LOCK_DURATION_MINUTES` are also
 *     exported on the model for reuse by routes.
 *
 * Indexes:
 *   - email (unique)              : login lookup.
 *   - household_id                : household member queries.
 *   - reset_password_token (sparse): password reset lookup.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const mongoose = require('mongoose');
const bcrypt   = require('bcryptjs');
const crypto   = require('crypto');

// ── Brute-force lock constants ──
const MAX_FAILED_LOGINS = 5;
const LOCK_DURATION_MINUTES = 30;

// ── Hex color pattern for profile accent ──
const HEX_COLOR_PATTERN = /^#(?:[A-Fa-f0-9]{3}|[A-Fa-f0-9]{6})$/;

// ── Define schema ──
const userSchema = new mongoose.Schema({
  /* —————————————————————————————————————
   * Core Identity
   * ————————————————————————————————————— */

  // ── Display name (first name / handle) ──
  username: {
    type: String,
    required: true,
    trim: true,
    maxlength: 80
  },

  // ── Last name ──
  last_name: {
    type: String,
    default: '',
    trim: true,
    maxlength: 80
  },

  // ── Profession shown on the profile ──
  profession: {
    type: String,
    default: 'Trader',
    trim: true,
    maxlength: 80
  },

  // ── Household root user (self-reference) ──
  household_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    default: null,
    index: true
  },

  // ── Login email (unique, lowercase, RFC format validated) ──
  email: {
    type: String,
    required: true,
    unique: true,
    lowercase: true,
    trim: true,
    maxlength: 254,
    validate: {
      validator: (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
      message: 'Email must be a valid email address.',
    },
  },

  // ── Hashed password (hidden by default) ──
  password: {
    type: String,
    required: true,
    maxlength: 128,
    select: false
  },

  // ── Contact phone number ──
  phone: {
    type: String,
    default: null,
    trim: true
  },

  // ── Date of birth ──
  date_of_birth: {
    type: Date,
    default: null
  },

  /* —————————————————————————————————————
   * Financial Profile
   * ————————————————————————————————————— */

  // ── Cached account balance ──
  // Serializes concurrent bulk ledger operations for this user.
  ledger_revision: { type: Number, default: 0, select: false },
  balance: {
    type: Number,
    default: 0.00
  },
  // Backward-compatible exact integer minor-unit balance (null until backfilled/written).
  balance_minor: {
    type: Number,
    default: null,
  },

  // ── Monthly savings goal ──
  monthly_goal: {
    type: Number,
    default: 0.00
  },

  // ── Preferred currency ──
  currency: {
    type: String,
    default: 'INR',
    maxlength: 10
  },

  // ── Starting / initial balance ──
  starting_balance: {
    type: Number,
    default: 0.00
  },
  startingBalance: {
    type: Number,
    default: 0.00
  },

  /* —————————————————————————————————————
   * Appearance & Localization
   * ————————————————————————————————————— */

  // ── UI theme preference ──
  theme: {
    type: String,
    enum: ['light', 'amoled', 'auto'],
    default: 'light'
  },

  // ── Preferred language code ──
  language: {
    type: String,
    enum: ['en', 'hi', 'mr', 'bgc', 'kn'],
    default: 'en'
  },

  // ── Emoji avatar ──
  profile_avatar: {
    type: String,
    default: '😊'
  },

  // ── Profile accent color (validated hex) ──
  profile_color: {
    type: String,
    default: '#0ea5e9',
    validate: {
      validator: (v) => !v || HEX_COLOR_PATTERN.test(v),
      message: 'Profile color must be a valid hex color code.',
    },
  },

  /* —————————————————————————————————————
   * Account Status
   * ————————————————————————————————————— */

  // ── Master account enabled flag ──
  is_active: {
    type: Boolean,
    default: true
  },

  // ── Whether the email has been verified ──
  email_verified: {
    type: Boolean,
    default: false
  },

  // ── Email verification token (hidden) ──
  email_verify_token: {
    type: String,
    default: null,
    select: false
  },

  // ── Email verification expiry (hidden) ──
  email_verify_expires: {
    type: Date,
    default: null,
    select: false
  },

  /* —————————————————————————————————————
   * Security — Brute-force Protection
   * ————————————————————————————————————— */

  // ── Consecutive failed login counter ──
  failed_login_count: {
    type: Number,
    default: 0
  },

  // ── Window anchor for decaying failed login attempts ──
  failed_login_window_start: {
    type: Date,
    default: null
  },

  // ── Whether the account is currently locked ──
  account_locked: {
    type: Boolean,
    default: false
  },

  // ── Timestamp after which the lock expires ──
  locked_until: {
    type: Date,
    default: null
  },

  /* —————————————————————————————————————
   * Security — Session Tracking
   * ————————————————————————————————————— */

  // ── Timestamp of the last successful login ──
  last_login: {
    type: Date,
    default: null
  },

  // ── IP of the last successful login ──
  last_login_ip: {
    type: String,
    default: null
  },

  // ── Incremented to invalidate all issued JWTs ──
  session_version: {
    type: Number,
    default: 0
  },

  /* —————————————————————————————————————
   * Security — Password Reset
   * ————————————————————————————————————— */

  // ── When the password was last changed ──
  password_changed_at: {
    type: Date,
    default: null
  },

  // ── Hashed reset token (hidden) ──
  reset_password_token: {
    type: String,
    default: null,
    select: false
  },

  // ── Reset token expiry (hidden) ──
  reset_password_expires: {
    type: Date,
    default: null,
    select: false
  },

  /* —————————————————————————————————————
   * Preferences
   * ————————————————————————————————————— */

  // ── User-defined account type labels ──
  custom_account_types: {
    type: [String],
    default: []
  },

  // ── Notification preferences ──
  notification_prefs: {
    type: Object,
    default: {
      emailReports:     true,
      budgetAlerts:     true,
      goalMilestones:   true,
      unusualSpending:  false,
      pushNotifications: true,
      weeklyDigest:     true,
      taxAlerts:        false,
      quietHoursEnabled: false,
      quietHoursStart:  '22:00',
      quietHoursEnd:    '08:00'
    }
  },

  /* —————————————————————————————————————
   * Two-Factor Auth (future-ready)
   * ————————————————————————————————————— */

  // ── 2FA enabled flag ──
  two_factor_enabled: {
    type: Boolean,
    default: false
  },

  // ── TOTP shared secret (hidden) ──
  two_factor_secret: {
    type: String,
    default: null,
    select: false
  },

  /* —————————————————————————————————————
   * Advanced Preferences
   * ————————————————————————————————————— */

  // ── Display and formatting preferences ──
  advanced_prefs: {
    type: Object,
    default: {
      dateFormat: 'MM/DD/YYYY',
      timeFormat: '12h',
      firstDayOfWeek: 'Sunday',
      decimalSeparator: '.',
      compactMode: false,
      autoSave: true,
      animationsEnabled: true,
      showWeekNumbers: false
    }
  },

  // ── MongoDB-persisted workspace state (Task 5: replaces browser-only storage) ──
  wealth_target_allocation: {
    type: Object,
    default: {},
  },
  notification_state: {
    type: Object,
    default: {
      read_ids: [],
      pinned_ids: [],
      archived_ids: [],
      updated_at: null,
    },
  },
  anomaly_reviews: {
    type: Object,
    default: {},
  },
  forecasting_prefs: {
    type: Object,
    default: {},
  },
  // ── Persistent multi-instance lease for recurring transaction worker ──
  recurring_processing_until: {
    type: Date,
    default: null,
  },
  recurring_last_run_at: {
    type: Date,
    default: null,
  },

  // ── Linked bank accounts (masked account numbers only) ──
  bank_accounts: {
    type: [
      {
        id: { type: String, trim: true, maxlength: 80 },
        bankName: { type: String, trim: true, maxlength: 120 },
        accountNumber: { type: String, trim: true, maxlength: 32 },
        ifsc: { type: String, trim: true, uppercase: true, maxlength: 11 },
        accountHolder: { type: String, trim: true, maxlength: 100 },
        accountType: { type: String, trim: true, maxlength: 30, default: 'Savings' },
        verified: { type: Boolean, default: true },
      },
    ],
    default: [],
  },

  // ── Payment methods (PCI-safe: masked last-4 cards & UPI IDs only, never CVV/full PAN) ──
  payment_methods: {
    type: Object,
    default: {
      cards: [],
      upi: [],
    },
  },

  // ── Recurring auto-pay mandates ──
  auto_pays: {
    type: [
      {
        id: { type: String, trim: true, maxlength: 80 },
        name: { type: String, trim: true, maxlength: 120 },
        amount: { type: Number, min: 0, max: 999999999.99 },
        nextDate: { type: String, trim: true, maxlength: 32 },
        enabled: { type: Boolean, default: true },
        color: { type: String, trim: true, maxlength: 64 },
      },
    ],
    default: [],
  },

  // ── Connected third-party app integrations ──
  integrations: {
    type: Object,
    default: {
      googleDrive: false,
      appleICloud: false,
      telegramAlerts: false,
      whatsappAlerts: false,
    },
  }

}, {
  // ── Auto-managed created_at / updated_at fields ──
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  toJSON: {
    virtuals: true,
    transform: (_doc, ret) => {
      delete ret.password;
      delete ret.session_version;
      delete ret.reset_password_token;
      delete ret.reset_password_expires;
      delete ret.email_verify_token;
      delete ret.email_verify_expires;
      delete ret.__v;
      return ret;
    }
  },
  toObject: {
    virtuals: true,
    transform: (_doc, ret) => {
      delete ret.password;
      delete ret.session_version;
      delete ret.reset_password_token;
      delete ret.reset_password_expires;
      delete ret.email_verify_token;
      delete ret.email_verify_expires;
      delete ret.__v;
      return ret;
    }
  }
});

/* —————————————————————————————————————
 * Indexes
 * ————————————————————————————————————— */

// ── Password reset token lookup (only when token is present) ──
userSchema.index({ reset_password_token: 1 }, { sparse: true });

/* —————————————————————————————————————
 * Middleware
 * ————————————————————————————————————— */

// ── Pre-save: hash password when it changes (cost 12 per OWASP recommendations) ──
userSchema.pre('save', async function() {
  if (!this.isModified('password')) return;
  const salt = await bcrypt.genSalt(12);
  this.password = await bcrypt.hash(this.password, salt);
  this.password_changed_at = new Date();
});

/* —————————————————————————————————————
 * Instance Methods
 * ————————————————————————————————————— */

// ── Compare a candidate password with the stored hash ──
userSchema.methods.comparePassword = async function(candidate) {
  try {
    if (!this.password || typeof candidate !== 'string') return false;
    return await bcrypt.compare(candidate, this.password);
  } catch (_err) {
    return false;
  }
};

// ── Return true if the account is currently locked ──
userSchema.methods.isLocked = function() {
  if (!this.account_locked) return false;
  if (this.locked_until && this.locked_until < new Date()) {
    // Lock expired — will be cleared on next save
    return false;
  }
  return true;
};

// ── Atomically increment failed logins and lock if the threshold is reached within the window ──
userSchema.methods.incrementFailedLogin = async function() {
  const now = new Date();
  const windowMs = LOCK_DURATION_MINUTES * 60 * 1000;
  const windowCutoff = new Date(now.getTime() - windowMs);
  const UserModel = this.constructor;

  // Offline/unit-test fallback when Mongoose is not connected (e.g. stubbed save()).
  if (!UserModel?.db || UserModel.db.readyState !== 1) {
    if (!this.failed_login_window_start || now.getTime() - this.failed_login_window_start.getTime() > windowMs) {
      this.failed_login_count = 0;
      this.failed_login_window_start = now;
    }
    this.failed_login_count += 1;
    if (this.failed_login_count >= MAX_FAILED_LOGINS) {
      this.account_locked = true;
      this.locked_until = new Date(now.getTime() + windowMs);
    }
    return this.save({ validateBeforeSave: false });
  }

  // Atomic pipeline prevents concurrent login attempts from overwriting each other's counter.
  const updated = await UserModel.findOneAndUpdate(
    { _id: this._id },
    [
      {
        $set: {
          _inWindow: {
            $and: [
              { $ne: ['$failed_login_window_start', null] },
              { $gte: ['$failed_login_window_start', windowCutoff] },
            ],
          },
        },
      },
      {
        $set: {
          failed_login_window_start: {
            $cond: ['$_inWindow', '$failed_login_window_start', now],
          },
          failed_login_count: {
            $cond: [
              '$_inWindow',
              { $add: [{ $ifNull: ['$failed_login_count', 0] }, 1] },
              1,
            ],
          },
        },
      },
      {
        $set: {
          account_locked: {
            $cond: [
              { $gte: ['$failed_login_count', MAX_FAILED_LOGINS] },
              true,
              { $ifNull: ['$account_locked', false] },
            ],
          },
          locked_until: {
            $cond: [
              { $gte: ['$failed_login_count', MAX_FAILED_LOGINS] },
              new Date(now.getTime() + windowMs),
              '$locked_until',
            ],
          },
        },
      },
      { $unset: '_inWindow' },
    ],
    { returnDocument: 'after', updatePipeline: true }
  );

  if (updated) {
    this.failed_login_count = updated.failed_login_count;
    this.failed_login_window_start = updated.failed_login_window_start;
    this.account_locked = updated.account_locked;
    this.locked_until = updated.locked_until;
  }
  return updated || this;
};

// ── Clear lock state and record a successful login ──
userSchema.methods.resetLoginAttempts = async function(ip) {
  this.failed_login_count = 0;
  this.failed_login_window_start = null;
  this.account_locked     = false;
  this.locked_until       = null;
  this.last_login         = new Date();
  this.last_login_ip      = ip || null;
  return this.save({ validateBeforeSave: false });
};

// ── Generate a password reset token; store only its SHA-256 hash ──
userSchema.methods.generatePasswordResetToken = function() {
  const token = crypto.randomBytes(32).toString('hex');
  this.reset_password_token   = crypto.createHash('sha256').update(token).digest('hex');
  this.reset_password_expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
  return token; // Return raw token to send in email
};

// ── Generate an email verification token; store only its SHA-256 hash ──
userSchema.methods.generateEmailVerificationToken = function() {
  const token = crypto.randomBytes(32).toString('hex');
  this.email_verify_token   = crypto.createHash('sha256').update(token).digest('hex');
  this.email_verify_expires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours
  return token; // Return raw token to send in email
};

/* —————————————————————————————————————
 * Virtuals
 * ————————————————————————————————————— */

// ── Expose string _id as `id` ──
userSchema.virtual('id').get(function() {
  return this._id.toHexString();
});

// ── Alias for username (get + set) ──
userSchema.virtual('name').get(function() {
  return this.username;
}).set(function(value) {
  this.username = value;
});

/* —————————————————————————————————————
 * Indexes
 * ————————————————————————————————————— */
userSchema.index({ username: 1 });
userSchema.index({ email_verify_token: 1 }, { sparse: true });

// ── Standardize schema serialization and ObjectId validation ──
const { standardizeSchema } = require('../utils/schemaStandardizer');
standardizeSchema(userSchema);

/* —————————————————————————————————————
 * Export
 * ————————————————————————————————————— */

// ── Register and export the model ──
module.exports = mongoose.model('User', userSchema);

// ── Re-export security constants for route handlers ──
module.exports.MAX_FAILED_LOGINS = MAX_FAILED_LOGINS;
module.exports.LOCK_DURATION_MINUTES = LOCK_DURATION_MINUTES;
