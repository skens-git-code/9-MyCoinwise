/* —————————————————————————————————————
 * Read-Only Ledger Reconciliation Service
 * Recomputes authoritative user & account balances in exact integer minor units
 * from persisted Transaction rows, NEVER mutating stored records.
 *
 * Rules:
 *   - `entry_kind === 'transfer'` legs adjust their linked account balance,
 *     but are EXCLUDED from user net cashflow / net balance so internal
 *     transfers never inflate income or expenses.
 *   - Unbalanced transfer groups (missing matching leg) are flagged explicitly.
 *   - Discrepancies between stored `Number` / `*_minor` fields and ledger sums
 *     are returned in full so operators inspect before repairing.
 * ————————————————————————————————————— */

'use strict';

const mongoose = require('mongoose');
const User = require('../models/User');
const Account = require('../models/Account');
const Transaction = require('../models/Transaction');
const { dedupeTransactions } = require('../utils/transactionIntegrity');
const { normalizeCurrency, convertToCurrency } = require('../utils/currency');
const { toMinorUnits, fromMinorUnits } = require('../utils/money');

/**
 * Computes exact minor-unit ledger totals and discrepancies for one user.
 * Read-only: never writes to MongoDB.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {{ session?: import('mongoose').ClientSession | null, excludeFuture?: boolean }} [options]
 */
async function reconcileUserLedger(userId, options = {}) {
  if (!mongoose.isValidObjectId(userId)) {
    throw new Error('reconcileUserLedger requires a valid userId.');
  }
  const { session = null, excludeFuture = true } = options;
  const uid = new mongoose.Types.ObjectId(String(userId));

  const user = await User.findById(uid)
    .select('currency balance balance_minor')
    .session(session)
    .lean();
  if (!user) throw new Error('User not found.');

  const accounts = await Account.find({ user_id: uid })
    .select('_id name currency initial_balance initial_balance_minor current_balance current_balance_minor')
    .session(session)
    .lean();

  const rawTxs = await Transaction.find({ user_id: uid, is_deleted: { $ne: true } })
    .select('type amount amount_minor currency account_id date entry_kind transfer_group_id import_fingerprint recurrence_instance_key category merchant note')
    .session(session)
    .lean();

  const displayCurrency = normalizeCurrency(user.currency);
  const accountMap = new Map(accounts.map((a) => [String(a._id), a]));
  const eligible = dedupeTransactions(rawTxs, { excludeFuture });

  let userNetMinor = 0;
  let incomeMinor = 0;
  let expenseMinor = 0;
  let missingAmountMinorCount = 0;
  const accountDeltasMinor = new Map();
  const transferGroups = new Map();
  const orphanedAccountRefs = [];

  for (const tx of eligible) {
    if (tx.amount_minor == null) missingAmountMinorCount += 1;
    const txCurrency = normalizeCurrency(
      tx.currency || accountMap.get(String(tx.account_id || ''))?.currency,
      displayCurrency
    );
    const kind = tx.entry_kind || 'standard';
    const lowerType = String(tx.type || '').trim().toLowerCase();

    if (kind === 'transfer') {
      const gid = tx.transfer_group_id || `ungrouped:${String(tx._id)}`;
      if (!transferGroups.has(gid)) transferGroups.set(gid, []);
      const txMinor = tx.amount_minor != null ? tx.amount_minor : toMinorUnits(tx.amount, txCurrency);
      transferGroups.get(gid).push({ id: String(tx._id), type: lowerType, amount: tx.amount, amountMinor: txMinor, currency: txCurrency });
    } else {
      const userAmount = convertToCurrency(tx.amount, txCurrency, displayCurrency);
      const userMinor = tx.amount_minor != null && txCurrency === displayCurrency
        ? tx.amount_minor
        : toMinorUnits(userAmount, displayCurrency);
      if (lowerType === 'income') {
        incomeMinor += userMinor;
        userNetMinor += userMinor;
      } else if (lowerType === 'expense') {
        expenseMinor += userMinor;
        userNetMinor -= userMinor;
      }
    }

    if (tx.account_id) {
      const accIdStr = String(tx.account_id);
      const acc = accountMap.get(accIdStr);
      if (!acc) {
        orphanedAccountRefs.push({ transactionId: String(tx._id), accountId: accIdStr });
      } else {
        const accCurrency = normalizeCurrency(acc.currency, displayCurrency);
        const accAmount = convertToCurrency(tx.amount, txCurrency, accCurrency);
        const accMinor = tx.amount_minor != null && txCurrency === accCurrency
          ? tx.amount_minor
          : toMinorUnits(accAmount, accCurrency);
        const prev = accountDeltasMinor.get(accIdStr) || 0;
        if (lowerType === 'income') accountDeltasMinor.set(accIdStr, prev + accMinor);
        else if (lowerType === 'expense') accountDeltasMinor.set(accIdStr, prev - accMinor);
      }
    }
  }

  const storedUserMinor = user.balance_minor != null
    ? user.balance_minor
    : toMinorUnits(user.balance || 0, displayCurrency);

  const accountDiscrepancies = [];
  for (const acc of accounts) {
    const accIdStr = String(acc._id);
    const accCurrency = normalizeCurrency(acc.currency, displayCurrency);
    const initialMinor = acc.initial_balance_minor != null
      ? acc.initial_balance_minor
      : toMinorUnits(acc.initial_balance || 0, accCurrency);
    const expectedMinor = initialMinor + (accountDeltasMinor.get(accIdStr) || 0);
    const storedMinor = acc.current_balance_minor != null
      ? acc.current_balance_minor
      : toMinorUnits(acc.current_balance || 0, accCurrency);
    if (expectedMinor !== storedMinor) {
      accountDiscrepancies.push({
        accountId: accIdStr,
        name: acc.name,
        currency: accCurrency,
        expected: fromMinorUnits(expectedMinor, accCurrency),
        stored: fromMinorUnits(storedMinor, accCurrency),
        diffMinor: expectedMinor - storedMinor,
      });
    }
  }

  const unbalancedTransfers = [];
  for (const [groupId, legs] of transferGroups.entries()) {
    const debitLeg = legs.find((l) => l.type === 'expense');
    const creditLeg = legs.find((l) => l.type === 'income');
    const sameCurrencyMismatch =
      debitLeg &&
      creditLeg &&
      debitLeg.currency === creditLeg.currency &&
      debitLeg.amountMinor !== creditLeg.amountMinor;
    if (legs.length !== 2 || !debitLeg || !creditLeg || sameCurrencyMismatch) {
      unbalancedTransfers.push({ groupId, legs, sameCurrencyMismatch: Boolean(sameCurrencyMismatch) });
    }
  }

  const userBalanceDiffMinor = userNetMinor - storedUserMinor;

  return {
    userId: String(uid),
    currency: displayCurrency,
    transactionCount: eligible.length,
    totals: {
      income: fromMinorUnits(incomeMinor, displayCurrency),
      expense: fromMinorUnits(expenseMinor, displayCurrency),
      expectedUserBalance: fromMinorUnits(userNetMinor, displayCurrency),
      expectedUserBalanceMinor: userNetMinor,
      storedUserBalance: fromMinorUnits(storedUserMinor, displayCurrency),
      storedUserBalanceMinor: storedUserMinor,
    },
    healthy:
      userBalanceDiffMinor === 0 &&
      accountDiscrepancies.length === 0 &&
      unbalancedTransfers.length === 0 &&
      orphanedAccountRefs.length === 0,
    discrepancies: {
      userBalanceDiffMinor,
      userBalanceDiff: fromMinorUnits(userBalanceDiffMinor, displayCurrency),
      accounts: accountDiscrepancies,
      unbalancedTransfers,
      orphanedAccountRefs,
      missingAmountMinorCount,
    },
  };
}

module.exports = { reconcileUserLedger };
