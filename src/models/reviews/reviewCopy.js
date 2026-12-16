import mongoose from 'mongoose';

const { Schema } = mongoose;

/**
 * Staff copy of buyer-service's product reviews (review.saved), for
 * Admin ▸ Reviews and the seller's Reviews page. buyer-service owns them:
 * staff decisions go back as review.moderated, and the copy changes only
 * when buyer-service confirms with a newer version. Never holds the buyer's
 * contact details: only the short name shown on the shop.
 */
const flagSchema = new Schema({ code: String, detail: String }, { _id: false });

const reviewCopySchema = new Schema({
    _id: { type: Schema.Types.ObjectId },                  // = buyer-service review id
    version: { type: Number, default: 0 },
    product_id: { type: String, index: true },
    seller_id: { type: Schema.Types.ObjectId, default: null, index: true },
    customer_id: { type: Schema.Types.ObjectId, index: true },
    name: String,
    order_number: String,
    rating: Number,
    title: String,
    body: String,
    status: { type: String, index: true },
    flags: { type: [flagSchema], default: [] },
    verified_purchase: { type: Boolean, default: true },
    submitted_at: Date,
    hold_until: Date,
    published_at: Date,
    moderation: { action: String, note: String, by_name: String, at: Date },
    pending_action: { action: String, by_name: String, at: Date }, // sent to buyer-service, not confirmed yet
    created_at: Date,
    updated_at: Date,
}, { timestamps: { createdAt: 'copied_at', updatedAt: 'copy_updated_at' } });

reviewCopySchema.index({ status: 1, submitted_at: -1 });
reviewCopySchema.index({ seller_id: 1, status: 1, published_at: -1 });

export default mongoose.model('ReviewCopy', reviewCopySchema, 'product_reviews');
