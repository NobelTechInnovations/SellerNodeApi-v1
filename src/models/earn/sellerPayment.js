import mongoose from 'mongoose';

const { Schema } = mongoose;

const sellerPaymentSchema = new Schema({
  seller_id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  payment_date: { type: Date, required: true },
  payout_status: {
    type: String,
    enum: ['pending', 'processing', 'completed', 'failed'],
    default: 'pending'
  },
  order_amount: { type: Number, default: 0 }, // Amount earned from orders
  // Marketplace fees taken from the order amount (packages/events policy.js)
  commission: { type: Number, default: 0 },
  platform_fees: { type: Number, default: 0 },
  delivery_fees: { type: Number, default: 0 },
  gst_on_fees: { type: Number, default: 0 },
  marketplace_fees: { type: Number, default: 0 }, // commission, platform fee and GST (older payouts: delivery too)
  // GST on every Oykloom fee in this payout (sales fees, charges, ads, return pickups),
  // split for Oykloom's GST invoice: CGST + SGST for a seller in Delhi, IGST otherwise.
  gst: {
    cgst: { type: Number, default: 0 },
    sgst: { type: Number, default: 0 },
    igst: { type: Number, default: 0 },
    total: { type: Number, default: 0 },
  },
  ads_gst: { type: Number, default: 0 }, // GST on ads_cost
  return_fee_gst: { type: Number, default: 0 }, // GST on return_shipping_charges
  hold_days: { type: Number, default: null }, // sales paid this many days after delivery
  charges: { type: Number, default: 0 }, // late-dispatch and cancellation charges
  ads_cost: { type: Number, default: 0 }, // Amount spent on ads
  referral_earnings: { type: Number, default: 0 }, // Earnings from referrals
  shipping_charges: { type: Number, default: 0 }, // Shipping charges for normal delivery
  return_shipping_charges: { type: Number, default: 0 }, // Return shipping charges deducted
  net_amount: { type: Number, default: 0 }, // Net amount after all deductions
  transaction_id: { type: String },
  orders: [{ 
    order_id: { type: Schema.Types.ObjectId, ref: 'Order' },
    product_id: { type: Schema.Types.ObjectId, ref: 'Product' },
    order_product_id: { type: Schema.Types.ObjectId, ref: 'OrderProduct' },
    amount: { type: Number, default: 0 },
    fees: { type: Schema.Types.Mixed, default: null }, // this line's commission, platform, delivery and GST
    net: { type: Number, default: null },
    status: { type: String },
    delivery_date: { type: Date },
    is_return: { type: Boolean, default: false },
    return_date: { type: Date },
    return_shipping_charge: { type: Number, default: 0 }
  }],
  description: { type: String },
  // set on payouts the daily job created: which run made it
  run_key: { type: String },
}, { timestamps: true });

// Create indexes for better query performance
sellerPaymentSchema.index({ seller_id: 1, payment_date: -1 });
sellerPaymentSchema.index({ 'orders.order_id': 1 });
sellerPaymentSchema.index({ payout_status: 1 });
// a seller gets at most one payout per automatic run
sellerPaymentSchema.index({ seller_id: 1, run_key: 1 }, { unique: true, partialFilterExpression: { run_key: { $type: 'string' } } });

export default mongoose.model('SellerPayment', sellerPaymentSchema); 