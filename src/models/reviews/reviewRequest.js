import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * Emails Oykloom sent to a buyer at a seller's request (the seller never
 * sees the buyer's address). The unique indexes are the limits, so two
 * clicks at once can't go over them:
 *   review   — ask for a review: once per order item (order_item_id).
 *   removal  — ask to reconsider negative feedback: once per seller and
 *              buyer, and at most 3 per seller and product (slot 1–3).
 */
const reviewRequestSchema = new Schema({
    type: { type: String, enum: ['review', 'removal'], required: true },
    seller_id: { type: Schema.Types.ObjectId, required: true },
    customer_id: { type: Schema.Types.ObjectId, required: true },
    product_id: { type: String, required: true },
    order_id: { type: Schema.Types.ObjectId, default: null },
    order_number: { type: String, default: null },
    order_item_id: { type: Schema.Types.ObjectId, default: null },
    review_id: { type: Schema.Types.ObjectId, default: null },
    slot: { type: Number, default: null },                 // removal: 1–3 per seller and product
    note: { type: String, default: '' },                   // removal: the seller's short note, checked
    channel: { type: String, default: 'email' },           // email | log (no mailbox set up, not production)
    sent_at: { type: Date, default: Date.now },
}, { timestamps: true });

reviewRequestSchema.index({ order_item_id: 1 }, { unique: true, partialFilterExpression: { type: 'review' } });
reviewRequestSchema.index({ seller_id: 1, customer_id: 1 }, { unique: true, partialFilterExpression: { type: 'removal' } });
reviewRequestSchema.index({ seller_id: 1, product_id: 1, slot: 1 }, { unique: true, partialFilterExpression: { type: 'removal' } });
reviewRequestSchema.index({ seller_id: 1, type: 1, sent_at: -1 });

export default mongoose.model('ReviewRequest', reviewRequestSchema, 'review_requests');
