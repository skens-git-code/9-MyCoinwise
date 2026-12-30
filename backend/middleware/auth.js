/* —————————————————————————————————————
 * JWT Authentication Middleware
 * Validates Bearer tokens, checks session revocation,
 * and attaches the authenticated user to req.user.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const { LRUCache } = require('lru-cache');
const User = require('../models/User');
const Session = require('../models/Session');
const { logger } = require('../utils/logger');

// ── High-performance LRU cache for authenticated active sessions (15s TTL) ──
// Coalesces the initial flurry of parallel requests on page load without hitting MongoDB 8x
const sessionAuthCache = new LRUCache({
  max: 1000,
  ttl: 15 * 1000, // 15 seconds
});

// ── Define authentication middleware ──
const authenticateRequest = async (req, res, next) => {
  try {
    // ── Extract token from Authorization header or cookie ──
    let bearerToken = null;
    const authorizationHeader = req.header('Authorization');
    if (authorizationHeader && authorizationHeader.startsWith('Bearer ')) {
      bearerToken = authorizationHeader.split(' ')[1];
    } else if (req.cookies && req.cookies.token) {
      bearerToken = req.cookies.token;
    } else if (req.headers.cookie) {
      const match = req.headers.cookie.match(/(?:^|;\s*)token=([^;]+)/);
      if (match) {
        try {
          bearerToken = decodeURIComponent(match[1]);
        } catch {
          bearerToken = null;
        }
      }
    }

    if (!bearerToken) {
      return res.status(401).json({ error: 'No authentication token, authorization denied.' });
    }

    // ── Verify token signature and expiration with explicit algorithm whitelist ──
    // Prefer the validated config value; fall back to process.env for tests that
    // stub the environment without loading config/env.js.
    const jwtSecret = (() => {
      try {
        return require('../config/env').config.JWT_SECRET || process.env.JWT_SECRET;
      } catch {
        return process.env.JWT_SECRET;
      }
    })();
    if (!jwtSecret) {
      return res.status(500).json({ error: 'Server authentication is misconfigured.' });
    }
    const decodedToken = jwt.verify(bearerToken, jwtSecret, { algorithms: ['HS256'] });

    // ── Load user and session in a single DB round-trip via $lookup ──
    const userId = decodedToken.id || decodedToken._id;
    if (!userId || !mongoose.isValidObjectId(userId)) {
      return res.status(401).json({ error: 'User associated with this token no longer exists.' });
    }
    const uid = new mongoose.Types.ObjectId(userId);

    let authenticatedUser = null;
    let activeSession = null;

    const cacheKey = decodedToken.jti ? `${userId}:${decodedToken.jti}` : null;
    if (cacheKey) {
      const cached = sessionAuthCache.get(cacheKey);
      if (cached && (cached.authenticatedUser.session_version || 0) <= (decodedToken.session_version || 0)) {
        authenticatedUser = cached.authenticatedUser;
        activeSession = cached.activeSession;
      }
    }

    if (!authenticatedUser && decodedToken.jti) {
      const results = await Session.aggregate([
        { $match: { token_id: decodedToken.jti, user_id: uid, is_active: true } },
        { $project: { _id: 1, last_active: 1, user_id: 1 } },
        {
          $lookup: {
            from: 'users',
            localField: 'user_id',
            foreignField: '_id',
            pipeline: [
              { $project: { _id: 1, session_version: 1, household_id: 1 } }
            ],
            as: 'user',
          },
        },
        { $unwind: '$user' },
      ]);

      if (results.length > 0) {
        activeSession = results[0];
        authenticatedUser = results[0].user;
        if (cacheKey) {
          sessionAuthCache.set(cacheKey, { authenticatedUser, activeSession });
        }
      } else {
        // Check if session was explicitly deactivated / revoked
        const revokedSession = await Session.findOne({
          token_id: decodedToken.jti,
          user_id: uid,
          is_active: false,
        }).select('_id');

        if (revokedSession) {
          return res.status(401).json({ error: 'This session has been revoked. Please log in again.' });
        }

        // Reject purged/missing session records if token is older than the initial 5-minute race window
        const tokenIssuedAt = decodedToken.iat ? decodedToken.iat * 1000 : 0;
        const tokenAgeMs = Date.now() - tokenIssuedAt;
        if (tokenAgeMs > 5 * 60 * 1000) {
          return res.status(401).json({ error: 'Session has been revoked or expired. Please log in again.' });
        }

        // If within recent issuance window, verify user still exists before repairing session
        authenticatedUser = await User.findById(uid);
        if (!authenticatedUser) {
          return res.status(401).json({ error: 'User associated with this token no longer exists.' });
        }

        // Create missing session record
        try {
          activeSession = await Session.create({
            user_id: authenticatedUser._id,
            token_id: decodedToken.jti,
            device: 'Active session',
            ip: req.ip || req.headers['x-forwarded-for'] || '',
            user_agent: req.headers['user-agent'] || '',
            is_active: true,
          });
        } catch (createErr) {
          const { logger } = require('../utils/logger');
          logger.warn(`[auth] Session repair failed for user ${userId}: ${createErr.message}`);
          activeSession = null;
        }
      }
    } else {
      // Legacy token without jti claim
      authenticatedUser = await User.findById(uid);
      if (!authenticatedUser) {
        return res.status(401).json({ error: 'User associated with this token no longer exists.' });
      }
    }

    // ── Reject revoked session versions ──
    const tokenSessionVersion = decodedToken.session_version || 0;
    if ((authenticatedUser.session_version || 0) > tokenSessionVersion) {
      return res.status(401).json({ error: 'Session has been revoked or expired. Please log in again.' });
    }

    // ── Refresh stale last_active timestamp (fire-and-forget) ──
    if (activeSession && (!activeSession.last_active || Date.now() - new Date(activeSession.last_active).getTime() > 60_000)) {
      Session.updateOne(
        { _id: activeSession._id },
        { $set: { last_active: new Date() } }
      ).catch(() => {});
    }

    // ── Repair missing household_id on root accounts (fire-and-forget) ──
    if (!authenticatedUser.household_id) {
      authenticatedUser.household_id = authenticatedUser._id;
      User.updateOne(
        { _id: authenticatedUser._id },
        { $set: { household_id: authenticatedUser._id } }
      ).catch(() => {});
    }

    // ── Attach authenticated user to request ──
    const userIdStr = String(authenticatedUser.id || authenticatedUser._id);
    req.userId = userIdStr;
    // SECURITY: spread the token claims FIRST so that server-derived values
    // always win. Previously `...decodedToken` came last, meaning a claim named
    // `id` or `household_id` would silently shadow the database-derived value —
    // and `household_id` is exactly what ownership checks depend on.
    req.user = {
      ...decodedToken,
      id: userIdStr,
      household_id: String(authenticatedUser.household_id || authenticatedUser._id),
      session_id: activeSession?._id ? String(activeSession._id) : null,
    };

    // ── Continue to next middleware ──
    next();
  } catch (err) {
    // A database timeout is not an invalid credential. Returning 401 here
    // causes clients to discard valid sessions during a transient outage.
    if (['JsonWebTokenError', 'TokenExpiredError', 'NotBeforeError'].includes(err?.name)) {
      return res.status(401).json({ error: 'Token is invalid or expired.' });
    }

    const isDatabaseUnavailable = mongoose.connection.readyState !== 1 ||
      ['MongoNetworkError', 'MongoServerSelectionError', 'MongoTimeoutError', 'MongooseServerSelectionError'].includes(err?.name);
    logger.error(`[${req.id || 'no-request-id'}] Authentication lookup failed`, {
      errorType: err?.name || 'UnknownError',
      code: err?.code,
    });
    return res.status(isDatabaseUnavailable ? 503 : 500).json({
      error: isDatabaseUnavailable
        ? 'Authentication service is temporarily unavailable. Please try again.'
        : 'Authentication could not be completed. Please try again.',
    });
  }
};

// ── Export middleware ──
module.exports = authenticateRequest;
