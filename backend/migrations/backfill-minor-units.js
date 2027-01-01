/* —————————————————————————————————————
 * Backward-Compatible Minor-Unit Backfill Migration
 * Defaults to DRY RUN — never writes unless `{ apply: true }` or `--apply` is passed.
 * Supports safe rollback via `{ rollback: true }` / `--rollback` (unsets *_minor fields
 * while leaving original Number fields completely untouched).
 * ————————————————————————————————————— */

'use strict';

const User = require('../models/User');
const Account = require('../models/Account');
const Transaction = require('../models/Transaction');
const { normalizeCurrency } = require('../utils/currency');
const { toMinorUnits } = require('../utils/money');

async function backfillMinorUnits({ apply = false, rollback = false, userId = null } = {}) {
  if (rollback) {
    if (!apply) {
      return { mode: 'dry-run-rollback', updated: { users: 0, accounts: 0, transactions: 0 } };
    }
    const uFilter = userId ? { _id: userId } : {};
    const cFilter = userId ? { user_id: userId } : {};
    const [uRes, aRes, tRes] = await Promise.all([
      User.updateMany(uFilter, { $unset: { balance_minor: '' } }),
      Account.updateMany(cFilter, { $unset: { initial_balance_minor: '', current_balance_minor: '' } }),
      Transaction.updateMany(cFilter, { $unset: { amount_minor: '' } }),
    ]);
    return {
      mode: 'rollback',
      updated: {
        users: uRes.modifiedCount || 0,
        accounts: aRes.modifiedCount || 0,
        transactions: tRes.modifiedCount || 0,
      },
    };
  }

  const uFilter = userId ? { _id: userId } : {};
  const cFilter = userId ? { user_id: userId } : {};
  const users = await User.find(uFilter).select('_id currency balance balance_minor').lean();
  const userCurrencyMap = new Map(users.map((u) => [String(u._id), normalizeCurrency(u.currency)]));

  const userOps = [];
  for (const u of users) {
    if (u.balance_minor == null) {
      const cur = userCurrencyMap.get(String(u._id)) || 'INR';
      userOps.push({
        updateOne: {
          filter: { _id: u._id, balance_minor: null },
          update: { $set: { balance_minor: toMinorUnits(u.balance || 0, cur) } },
        },
      });
    }
  }

  const accounts = await Account.find({
    ...cFilter,
    $or: [{ initial_balance_minor: null }, { current_balance_minor: null }],
  }).select('_id user_id currency initial_balance current_balance initial_balance_minor current_balance_minor').lean();

  const accountOps = accounts.map((a) => {
    const cur = normalizeCurrency(a.currency, userCurrencyMap.get(String(a.user_id)) || 'INR');
    return {
      updateOne: {
        filter: { _id: a._id },
        update: {
          $set: {
            initial_balance_minor: a.initial_balance_minor != null ? a.initial_balance_minor : toMinorUnits(a.initial_balance || 0, cur),
            current_balance_minor: a.current_balance_minor != null ? a.current_balance_minor : toMinorUnits(a.current_balance || 0, cur),
          },
        },
      },
    };
  });

  const txs = await Transaction.find({ ...cFilter, amount_minor: null })
    .select('_id user_id currency amount')
    .lean();

  const txOps = txs.map((t) => {
    const cur = normalizeCurrency(t.currency, userCurrencyMap.get(String(t.user_id)) || 'INR');
    return {
      updateOne: {
        filter: { _id: t._id, amount_minor: null },
        update: { $set: { amount_minor: toMinorUnits(t.amount || 0, cur) } },
      },
    };
  });

  if (!apply) {
    return {
      mode: 'dry-run',
      pending: {
        users: userOps.length,
        accounts: accountOps.length,
        transactions: txOps.length,
      },
    };
  }

  let usersUpdated = 0;
  let accountsUpdated = 0;
  let txsUpdated = 0;
  if (userOps.length > 0) usersUpdated = (await User.bulkWrite(userOps, { ordered: false })).modifiedCount || 0;
  if (accountOps.length > 0) accountsUpdated = (await Account.bulkWrite(accountOps, { ordered: false })).modifiedCount || 0;
  if (txOps.length > 0) txsUpdated = (await Transaction.bulkWrite(txOps, { ordered: false })).modifiedCount || 0;

  return {
    mode: 'applied',
    updated: { users: usersUpdated, accounts: accountsUpdated, transactions: txsUpdated },
  };
}

module.exports = { backfillMinorUnits };

if (require.main === module) {
  const { connectToMongo, mongoose } = require('../db');
  const apply = process.argv.includes('--apply');
  const rollback = process.argv.includes('--rollback');
  connectToMongo()
    .then(() => backfillMinorUnits({ apply, rollback }))
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      return mongoose.disconnect();
    })
    .catch((err) => {
      console.error('Backfill failed:', err.message);
      process.exit(1);
    });
}
