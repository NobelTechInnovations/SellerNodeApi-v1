import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * One click on a sponsored product, as received from buyer-service, with what
 * it cost. Clicks with a charge are taken from the seller's next payout
 * (calculateSellerPayments sets billed_payment_id).
 */
const adClickSchema = new Schema({
  click_id: { type: String, required: true, unique: true }, // from buyer-service: makes the charge idempotent
  campaign_id: { type: Schema.Types.ObjectId, ref: 'AdCampaign', required: true, index: true },
  seller_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  product_id: { type: String, required: true },
  placement: { type: String, enum: ['search', 'category'], required: true },
  query: { type: String, default: null },
  category_id: { type: String, default: null },
  customer_id: { type: String, default: null }, // buyer, when logged in (used for order attribution)
  anon_id: { type: String, default: null },
  bid: { type: Number, default: 0 },    // CPC when the ad was shown
  price: { type: Number, default: null }, // second price set by the auction (≤ bid)
  charge: { type: Number, default: 0 }, // ₹ actually charged
  // GST on the charge, fixed when the click is recorded (Oykloom is registered
  // in Delhi: CGST + SGST for a Delhi seller, IGST otherwise). Older clicks have none.
  gst: {
    cgst: { type: Number, default: 0 },
    sgst: { type: Number, default: 0 },
    igst: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
    state_code: { type: String, default: null },
  },
  not_charged_reason: { type: String, default: null }, // paused | ended | budget | expired | unknown_campaign | invalid_click
  invalid_reason: { type: String, default: null }, // why buyer-service flagged it: bot_agent | too_fast | viewer_mismatch | subnet_burst | campaign_burst
  date: { type: String, required: true }, // YYYY-MM-DD (Indian time)
  clicked_at: { type: Date, required: true },
  billed_payment_id: { type: Schema.Types.ObjectId, ref: 'SellerPayment', default: null },
}, { timestamps: true });

adClickSchema.index({ seller_id: 1, billed_payment_id: 1 });
adClickSchema.index({ seller_id: 1, clicked_at: -1 });
adClickSchema.index({ createdAt: 1 });

export default mongoose.model('AdClick', adClickSchema);
