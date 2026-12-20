import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * Staff copy of the refunds buyer-service keeps on its orders (refund.updated),
 * for Admin ▸ Refunds. buyer-service owns them: staff decisions go back as
 * refund.decided, and the answer comes in as the next refund.updated.
 */
const refundSchema = new Schema({
    order_number: { type: String, required: true },
    key: { type: String, required: true }, // one order can have several: cancellation | return | …
    order_id: String,
    seller_id: String,
    customer_id: { type: String, index: true },
    customer_name: String,
    order_amount: Number,
    reason: String,
    amount: Number,
    method: String,  // original, upi:<id> (cash on delivery), or balance
    gateway: String, // payu: sent by itself; manual: staff pay it; balance: back in the buyer's Oykloom balance at once
    status: { type: String, enum: ['initiated', 'processing', 'processed', 'failed'] },
    token: String,      // our id for it at PayU
    request_id: String, // PayU's id for it
    bank_ref: String,
    error: String,
    paid_by: String,
    initiated_at: Date,
    expected_by: Date,
    processed_at: Date,
    at: { type: Date, required: true }, // when buyer-service last changed it
    // Sent to buyer-service, answer not back yet: nobody else may act on it.
    decision: { type: new Schema({ action: String, by: String, by_name: String, at: Date }, { _id: false }), default: null },
    paid_reference: { type: String, default: undefined }, // the bank reference staff entered: pays one refund only
}, { timestamps: true, collection: 'refunds' });

refundSchema.index({ order_number: 1, key: 1 }, { unique: true });
refundSchema.index({ status: 1, expected_by: 1 });
refundSchema.index({ paid_reference: 1 }, { unique: true, partialFilterExpression: { paid_reference: { $type: 'string' } } });

export default mongoose.models.Refund || mongoose.model('Refund', refundSchema);
