import mongoose from 'mongoose';

const { Schema } = mongoose;

/** Staff copy of buyer-service's review holds (review.hold_changed): buyers whose reviews wait for staff. */
const reviewHoldCopySchema = new Schema({
    _id: { type: Schema.Types.ObjectId },                  // = buyer-service customer id
    held: { type: Boolean, default: false },
    until: { type: Date, default: null },
    reason: String,
    source: String,                                        // auto | staff
    by_name: String,
    review_id: { type: Schema.Types.ObjectId, default: null },
    version: { type: Number, default: 0 },
    at: Date,
}, { timestamps: true });

reviewHoldCopySchema.index({ held: 1, at: -1 });

export default mongoose.model('ReviewHoldCopy', reviewHoldCopySchema, 'review_holds');
