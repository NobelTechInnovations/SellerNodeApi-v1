import mongoose from 'mongoose';

/**
 * Staff view of every buyer account, kept from buyer-service's
 * customer.upserted events (buyer-service owns the account). Staff block
 * decisions are kept here too and sent back as customer.status_set.
 */
const buyerAccountSchema = new mongoose.Schema({
    _id: { type: mongoose.Schema.Types.ObjectId }, // = buyer-service customer id
    phone: { type: String },
    name: { type: String },
    email: { type: String },
    account_status: { type: String, default: 'good' }, // 'suspended' = blocked
    account_level: { type: String, default: 'free' },
    created_at: { type: Date },
    last_login_at: { type: Date },
    src_updated_at: { type: Date }, // buyer-service updatedAt of the last applied event
    staff_status: {
        status: { type: String },
        reason: { type: String },
        by: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin' },
        by_name: { type: String },
        at: { type: Date },
    },
}, { timestamps: true, collection: 'buyer_accounts' });

buyerAccountSchema.index({ phone: 1 });
buyerAccountSchema.index({ email: 1 }); // services/shops/ownShops.js
buyerAccountSchema.index({ created_at: -1 });
buyerAccountSchema.index({ account_status: 1, created_at: -1 });

export default mongoose.model('BuyerAccount', buyerAccountSchema);
