import mongoose from 'mongoose';

const { Schema } = mongoose;

/** Impressions, clicks and spend for one product of one campaign on one day (Indian time). */
const adDailyStatSchema = new Schema({
  campaign_id: { type: Schema.Types.ObjectId, ref: 'AdCampaign', required: true },
  seller_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  product_id: { type: String, required: true },
  date: { type: String, required: true }, // YYYY-MM-DD
  impressions: { type: Number, default: 0 },
  clicks: { type: Number, default: 0 },          // every click event received
  charged_clicks: { type: Number, default: 0 },  // clicks that cost money
  invalid_clicks: { type: Number, default: 0 },  // flagged as bot-like (not in clicks, never charged)
  spend: { type: Number, default: 0 },           // ₹
}, { timestamps: true });

adDailyStatSchema.index({ campaign_id: 1, product_id: 1, date: 1 }, { unique: true });
adDailyStatSchema.index({ seller_id: 1, date: 1 });

export default mongoose.model('AdDailyStat', adDailyStatSchema);
