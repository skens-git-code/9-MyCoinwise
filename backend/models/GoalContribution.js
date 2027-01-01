/* —————————————————————————————————————
 * GoalContribution Model
 * Scalable append-only ledger of savings goal contributions.
 * Replaces bounded embedded arrays so history is never truncated.
 * ————————————————————————————————————— */

'use strict';

const mongoose = require('mongoose');

const goalContributionSchema = new mongoose.Schema(
  {
    user_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    goal_id: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Goal',
      required: true,
      index: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    note: {
      type: String,
      trim: true,
      maxlength: 200,
      default: '',
    },
    source: {
      type: String,
      enum: ['manual', 'auto_save', 'adjustment', 'migration'],
      default: 'manual',
    },
    date: {
      type: Date,
      default: Date.now,
    },
  },
  { timestamps: true }
);

goalContributionSchema.index({ user_id: 1, goal_id: 1, date: -1 });

module.exports = mongoose.model('GoalContribution', goalContributionSchema);
