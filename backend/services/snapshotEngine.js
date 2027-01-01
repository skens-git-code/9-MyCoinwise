/* —————————————————————————————————————
 * Snapshot Engine
 * Captures net-worth snapshots for users by hydrating wealth items
 * with live prices and depreciation, then upserting monthly records
 * into NetWorthHistory.
 *
 * Exports:
 *   takeSnapshot(userId)      – Snapshot a single user.
 *   runGlobalSnapshots()      – Snapshot all active users (CRON-friendly).
 *
 * Key behaviors:
 *   - One NetWorthHistory record per user per month (upsert by month start).
 *   - Depreciation is applied to illiquid assets and business equity.
 *   - Live market prices are used for symbol + quantity items.
 *   - `current_value_override` takes precedence over any computed value.
 *   - Global run uses Promise.allSettled so one failure doesn't abort the rest.
 * ————————————————————————————————————— */

// ── Load dependencies ──
const WealthItem = require('../models/WealthItem');
const NetWorthHistory = require('../models/NetWorthHistory');
const { getLivePrices } = require('./marketDataService');
const User = require('../models/User');
const { logger } = require('../utils/logger');

// ── Depreciation utility — mirrored from routes/wealth.js ──
// Applies compound depreciation per year of ownership using a fixed
// default rate (0.15) for illiquid physical assets.
const calculateDepreciation = (baseValue, acquisitionDate, rate = 0.15) => {
  if (!acquisitionDate || rate === 0) return baseValue;
  const yearsOwned = (Date.now() - new Date(acquisitionDate).getTime()) / (1000 * 60 * 60 * 24 * 365);
  return parseFloat((baseValue * Math.pow(1 - rate, Math.max(0, yearsOwned))).toFixed(2));
};

/* —————————————————————————————————————
 * Take Snapshot
 * Capture a Net Worth snapshot for a specific user as of "now".
 * Handles live price hydration AND depreciation for physical assets.
 * @param {String} userId
 * ————————————————————————————————————— */
const takeSnapshot = async (userId) => {
  try {
    // ── Load the user's active wealth items (exclude sold assets) ──
    const items = await WealthItem.find({ user_id: userId, sold_at: null }).lean();

    // Pin monthly snapshot date to UTC 1st of month so container timezone
    // changes cannot produce duplicate snapshots for the same month.
    const now = new Date();
    const snapshotDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

    // ── Reconcile zero snapshot when the last item is deleted ──
    if (items.length === 0) {
      await NetWorthHistory.findOneAndUpdate(
        { user_id: userId, snapshot_date: snapshotDate },
        { total_assets: 0, total_liabilities: 0, net_worth: 0 },
        { upsert: true, new: true }
      );
      return { totalAssets: 0, totalLiabilities: 0, netWorth: 0 };
    }

    // ── Identify symbols for live price hydration ──
    const symbols = [
      ...new Set(
        items
          .filter(item => item.symbol && item.quantity != null)
          .map(item => item.symbol)
      ),
    ];

    // ── Fetch live prices (best-effort so provider outages do not block snapshots) ──
    let livePrices = {};
    if (symbols.length > 0) {
      try {
        livePrices = (await getLivePrices(symbols)) || {};
      } catch (priceErr) {
        logger.warn('[Snapshot] getLivePrices failed; using base valuations', {
          userId: String(userId),
          error: priceErr.message,
        });
      }
    }

    let totalAssets = 0;
    let totalLiabilities = 0;

    // ── Compute the current value of each item ──
    items.forEach(item => {
      let currentVal;

      if (item.current_value_override !== null && item.current_value_override !== undefined) {
        // Manual override wins over any computed value
        currentVal = item.current_value_override;
      } else if (item.asset_class === 'illiquid_asset') {
        // Apply depreciation for physical assets (real estate / illiquid physical goods)
        currentVal = calculateDepreciation(item.base_value, item.acquisition_date, 0.15);
      } else if (item.asset_class === 'business_equity') {
        // Business equity does not automatically depreciate; user controls via override
        currentVal = item.base_value;
      } else if (item.quantity === 0) {
        currentVal = 0;
      } else if (item.symbol && item.quantity != null && livePrices[item.symbol] != null) {
        // Live market value for investable assets
        currentVal = item.quantity * livePrices[item.symbol];
      } else {
        // Fall back to the base value
        currentVal = item.base_value;
      }

      // ── Bucket into assets vs. liabilities ──
      if (item.asset_class === 'liability') {
        totalLiabilities += Math.abs(currentVal);
      } else {
        totalAssets += currentVal;
      }
    });

    const netWorth = totalAssets - totalLiabilities;

    // ── Upsert this month's snapshot (UTC-pinned, one record per month per user) ──
    await NetWorthHistory.findOneAndUpdate(
      { user_id: userId, snapshot_date: snapshotDate },
      {
        total_assets: parseFloat(totalAssets.toFixed(2)),
        total_liabilities: parseFloat(totalLiabilities.toFixed(2)),
        net_worth: parseFloat(netWorth.toFixed(2)),
      },
      { upsert: true, new: true }
    );

    // ── Return the computed totals ──
    return {
      totalAssets: parseFloat(totalAssets.toFixed(2)),
      totalLiabilities: parseFloat(totalLiabilities.toFixed(2)),
      netWorth: parseFloat(netWorth.toFixed(2)),
    };
  } catch (error) {
    logger.error(`[Snapshot] Error for user ${userId}: ${error.message}`);
    throw error;
  }
};

/* —————————————————————————————————————
 * Run Global Snapshots
 * Runs snapshots for all active users — suitable for a CRON job trigger.
 * Uses Promise.allSettled so one failure doesn't abort the rest.
 * ————————————————————————————————————— */
const runGlobalSnapshots = async () => {
  try {
    // ── Load all active users ──
    const users = await User.find({ is_active: true }).select('_id').lean();
    logger.info(`[Snapshot] Starting global net worth snapshots for ${users.length} users...`);

    // Use Promise.allSettled so one failure doesn't abort the rest
    const results = await Promise.allSettled(
      users.map(user => takeSnapshot(user._id))
    );

    // ── Report failures (if any) ──
    const failures = results.filter(r => r.status === 'rejected');
    if (failures.length > 0) {
      logger.error(`[Snapshot] ${failures.length} snapshot(s) failed`, {
        errors: failures.map(f => f.reason?.message),
      });
    }

    logger.info(`[Snapshot] Global snapshots completed. ${results.length - failures.length}/${results.length} succeeded.`);
  } catch (error) {
    logger.error(`[Snapshot] Global snapshot run failed: ${error.message}`);
    throw error;
  }
};

// ── Export ──
module.exports = { takeSnapshot, runGlobalSnapshots };