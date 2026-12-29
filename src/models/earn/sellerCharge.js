import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * A charge on a seller for one order, taken from the next payout:
 *   late_dispatch        — same-day order shipped after the SLA
 *   auto_cancellation    — same-day order not shipped within 24 hours
 *   seller_cancellation  — the seller rejected or cancelled the order
 *   ticket_refund        — money back to the buyer from a ticket that the seller bears (staff decide; no GST)
 * One charge per kind per order (the unique index makes retries safe).
 */
const sellerChargeSchema = new Schema({
  seller_id: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  order_id: { type: Schema.Types.ObjectId, ref: 'Order', required: true },
  order_number: { type: String },
  kind: { type: String, enum: ['late_dispatch', 'auto_cancellation', 'seller_cancellation', 'ticket_refund'], required: true },
  order_value: { type: Number, default: 0 },
  rate: { type: Number, default: 0 },
  amount: { type: Number, default: 0 },
  gst: { type: Number, default: 0 },
  // GST split: CGST + SGST for a seller in Delhi (Oykloom's GST state), IGST otherwise
  cgst: { type: Number, default: 0 },
  sgst: { type: Number, default: 0 },
  igst: { type: Number, default: 0 },
  total: { type: Number, default: 0 },
  reason: { type: String },
  billed_payment_id: { type: Schema.Types.ObjectId, ref: 'SellerPayment', default: null },
}, { timestamps: true });

sellerChargeSchema.index({ order_id: 1, kind: 1 }, { unique: true });
sellerChargeSchema.index({ seller_id: 1, billed_payment_id: 1, createdAt: 1 });

export default mongoose.models.SellerCharge || mongoose.model('SellerCharge', sellerChargeSchema);
