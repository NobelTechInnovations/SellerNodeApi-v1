import mongoose from 'mongoose';

const { Schema } = mongoose;

const OrderSchema = new Schema({
  order_number: { type: String, required: true, unique: true },
  status: {
    type: String,
    enum: [
      'pending',
      'payment_failed',
      'on_hold',
      'payment_received',
      'confirmed',
      'processing',
      'ready_to_ship',
      'ready_to_pickup', // sent for driver
      'driver_accepted',
      'shipped',
      'out_for_delivery',
      'delivered',
      'rto_return',
      'return_requested',
      'return_in_process',
      'returned',
      'refunded',
      'cancelled',
      'failed',
      'rejected',
      'cod_pending_verification',
      'cod_confirmed',
      'return_rejected'
    ],
    default: 'pending',
  },
  customer_id: { type: Schema.Types.ObjectId, required: true, ref: 'Customer' },
  // Not required: customers who sign up via phone-only OTP (the primary
  // auth path in this app) legitimately have no email — Customer.email is
  // itself optional, so requiring it here always broke checkout for any
  // customer who never added one.
  customer_email: { type: String },
  // Every order placed after the multi-seller checkout split belongs to
  // exactly one seller (a cart spanning N sellers creates N separate Order
  // documents). Not `required` so pre-existing order docs stay valid.
  seller_id: { type: Schema.Types.ObjectId, ref: 'User' },
  // Set by buyer-service at checkout. same_day: the buyer is inside this
  // seller's ServiceableZone (local driver). standard: outside it (Oykloom
  // global delivery). Missing on older orders, which count as same_day.
  delivery_type: { type: String, enum: ['same_day', 'standard'], index: true },
  // Shared across all sibling orders created from one checkout, so a buyer
  // can see "these were placed together" even though each order is fully
  // independent (own status, own totals, own fulfillment).
  order_group_id: { type: String, index: true },
  total_amount: { type: Number, default: 0 },
  total_qty: { type: Number, default: 0 },
  total_item: { type: Number, default: 0 },
  sub_total_amount: { type: Number, default: 0 },
  final_amount: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  tax: { type: Number, default: 0 },
  shipping: { type: Number, default: 0 },
  refund: { type: Number, default: 0 },
  extra: { type: Schema.Types.Mixed, default: {} },
  // Marketplace fees for this order, fixed when it was placed (packages/events policy.js).
  fees: { type: Schema.Types.Mixed, default: null },
  // Same-day: pack and hand over by dispatch_by (SLA); not done by auto_cancel_at → cancelled.
  dispatch_by: { type: Date, default: null },
  auto_cancel_at: { type: Date, default: null, index: true },
  // Shared generic items: Oykloom picked this shop. Not accepted by
  // accept_by → rejected and moved to the next shop (buyer-service).
  routing: {
    shared: { type: Boolean, default: false },
    accept_by: { type: Date, default: null },
    attempt: { type: Number, default: 0 },
  },
  dispatched_at: { type: Date, default: null },
  // Standard: the courier and tracking number the seller entered when shipping.
  tracking: {
    courier: String,
    tracking_id: String,
    url: String,
    at: Date,
  },
  delivered_at: { type: Date, default: null },
  // Stock taken when the order arrived; given back once if it is cancelled,
  // rejected or fails. lines: where each unit came from (combination by sku, or product meta).
  stock: {
    reserved: { type: Boolean, default: false },
    lines: { type: Schema.Types.Mixed, default: undefined },
    released_at: { type: Date, default: null },
  },
  cancellation: {
    by: String, // buyer | seller | system | admin
    reason: String,
    at: Date,
  },
  // What the buyer asked to return, the decision, the pickup and what became of the item (services/orders/returns.js).
  return_request: { type: Schema.Types.Mixed, default: null },
  // @deprecated — only ever points at the FIRST line item of the order.
  // Kept for backward compat with existing reverse-lookups in
  // paymentController/returnController/dashboardController. Use
  // OrderProduct.find({ order_id }) instead for the full line-item list.
  orderProduct: { type: Schema.Types.ObjectId, ref: 'OrderProduct' },
  orderCustomer: { type: Schema.Types.ObjectId, ref: 'OrderCustomer' },
}, { timestamps: true });

// The return scheduler's two questions (services/orders/returns.js runReturns).
// The lists of the panels: a seller's, a buyer's and Admin's orders, newest first; and the orders of a dashboard's lines.
OrderSchema.index({ seller_id: 1, status: 1, createdAt: -1 });
OrderSchema.index({ seller_id: 1, createdAt: -1 });
OrderSchema.index({ customer_id: 1, createdAt: -1 });
OrderSchema.index({ status: 1, createdAt: -1 });
OrderSchema.index({ createdAt: -1 });
OrderSchema.index({ orderProduct: 1 });
OrderSchema.index({ 'return_request.requested_at': 1 }, { sparse: true });
OrderSchema.index({ 'return_request.pickup.next_try_at': 1 }, { sparse: true });

export default mongoose.model('Order', OrderSchema);
