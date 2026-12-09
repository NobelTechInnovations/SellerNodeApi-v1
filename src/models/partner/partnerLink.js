import mongoose from 'mongoose';

/**
 * A seller's link to a partner app (today only Oyklane). Created when the
 * seller presses Allow on /partner/authorize. Tokens are stored as SHA-256
 * hashes; the webhook secret is encrypted (modules/partner/tokens.js).
 */
const partnerLinkSchema = new mongoose.Schema({
    client_id: { type: String, required: true },
    seller_id: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    access_hash: { type: String, default: null, index: true },
    access_expires_at: { type: Date, default: null },
    // The access token before the last refresh stays good until it expires (two partner servers may refresh at once).
    prev_access_hash: { type: String, default: null, index: true },
    prev_access_expires_at: { type: Date, default: null },
    // Refresh tokens don't rotate: one per link, ended by disconnecting.
    refresh_hash: { type: String, default: null, index: true },
    redirect_uri: { type: String, default: null },
    webhook_url: { type: String, default: null },
    webhook_secret: { type: String, default: null },
    seq: { type: Number, default: 0 }, // last order sequence number given out
    linked_at: { type: Date, default: Date.now }, // first link: orders before it are never sent
    revoked_at: { type: Date, default: null },
    revoked_by: { type: String, default: null }, // seller | partner | admin
    // Webhook worker state.
    order_cursor: { type: Date, default: null },
    order_cursor_id: { type: mongoose.Schema.Types.ObjectId, default: null },
    lock_until: { type: Date, default: null },
    fail_count: { type: Number, default: 0 },
    next_attempt_at: { type: Date, default: null },
    last_error: { type: String, default: null },
    revoke_notice: { type: String, default: null }, // pending | sent
}, { timestamps: true });

partnerLinkSchema.index({ client_id: 1, seller_id: 1 }, { unique: true });

export default mongoose.model('PartnerLink', partnerLinkSchema);
