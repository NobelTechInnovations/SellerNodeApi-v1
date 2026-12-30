import mongoose from 'mongoose';

const { Schema } = mongoose;

/*
 * A sponsored-listing campaign: a seller pays per click to show some of their
 * own products, marked "Sponsored", at the top of matching search results and
 * category pages on the buyer website.
 *
 * The serving fields (see PUBLIC_FIELDS.adcampaigns in @oykloom/events) are
 * copied to buyer-service through the catalog change stream; the name, budget
 * and spend never leave this database.
 */
const adCampaignSchema = new Schema({
  seller_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  name: { type: String, required: true, trim: true, maxlength: 80 },
  product_ids: { type: [String], required: true }, // Product.product_id business keys, the seller's own
  placements: { type: [String], enum: ['search', 'category'], default: ['search', 'category'] },
  keywords: { type: [String], default: [] },       // optional extra search terms, lower-case
  cpc_bid: { type: Number, required: true, min: 0 },  // ₹ the seller pays at most per click
  // It bids by itself: the seller names only the budget, and cpc_bid follows the other ads (refreshAds, every few minutes).
  auto_bid: { type: Boolean, default: false },
  daily_budget: { type: Number, required: true, min: 0 }, // ₹ per day (Indian time)
  status: { type: String, enum: ['active', 'paused', 'ended'], default: 'active', index: true },
  start_date: { type: Date, default: Date.now },
  end_date: { type: Date, default: null },
  // 'YYYY-MM-DD' (Indian time) of the day the daily budget ran out. Buyer-side
  // serving skips the campaign for the rest of that day.
  budget_exhausted_on: { type: String, default: null },
  // How well the ad does against the usual (1), from clicks and orders; how unsure that still is; and whether buyers
  // don't know this seller's ads yet. Kept fresh by refreshAds(); used by the auction (@oykloom/events/ad-auction).
  quality_score: { type: Number, default: 1 },
  quality_spread: { type: Number, default: 0.6 },
  is_new: { type: Boolean, default: true },
  ended_at: { type: Date, default: null },
}, { timestamps: true });

adCampaignSchema.index({ status: 1, placements: 1 });

export default mongoose.model('AdCampaign', adCampaignSchema);
