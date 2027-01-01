/* —————————————————————————————————————
 * JWT Authentication Middleware
 * Validates Bearer tokens, checks session revocation,
 * and attaches the authenticated user to req.user.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const Session = require('../models/Session');
const { logger } = require('../utils/logger');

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

    // Check persistent session state on every request so revocation is honored
    // immediately, including when another application instance revoked it.
    if (decodedToken.jti) {
      const results = await Session.aggregate([
        { $match: { token_id: decodedToken.jti, user_id: uid, is_active: true } },
        { $project: { _id: 1, last_active: 1, user_id: 1 } },
        {
          $lookup: {
            from: 'users',
            localField: 'user_id',
            foreignField: '_id',
            pipeline: [
              { $project: { _id: 1, session_version: 1, household_id: 1, is_active: 1 } }
            ],
            as: 'user',
          },
        },
        { $unwind: '$user' },
      ]);

      if (results.length > 0) {
        activeSession = results[0];
        authenticatedUser = results[0].user;
      } else {
        // Issuers persist the session before returning a token. A missing or
        // inactive record must never be recreated by an authenticated request.
        return res.status(401).json({ error: 'Session has been revoked or expired. Please log in again.' });
      }
    } else {
      // Legacy token without jti claim
      authenticatedUser = await User.findById(uid);
      if (!authenticatedUser) {
        return res.status(401).json({ error: 'User associated with this token no longer exists.' });
      }
    }

    if (authenticatedUser.is_active === false) {
      return res.status(401).json({ error: 'Session has been revoked or expired. Please log in again.' });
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
