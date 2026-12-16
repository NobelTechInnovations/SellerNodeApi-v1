// review.saved and review.hold_changed (buyer-service) → the staff copy behind
// Admin ▸ Reviews and the seller's Reviews page. Idempotent: an event older
// than the copy (lower version) changes nothing.
import mongoose from 'mongoose';
import ReviewCopy from '../models/reviews/reviewCopy.js';
import ReviewHoldCopy from '../models/reviews/reviewHoldCopy.js';

const clip = (v, n) => (v == null ? null : String(v).slice(0, n));
const date = (v) => (v ? new Date(v) : null);
const oid = (v) => (mongoose.isValidObjectId(v) ? new mongoose.Types.ObjectId(String(v)) : null);

export async function storeReview(event) {
    const d = event.data || {};
    const id = oid(d.review_id);
    if (!id) return;
    const version = Number(d.version) || 0;
    const doc = {
        version,
        product_id: clip(d.product_id, 100),
        seller_id: oid(d.seller_id),
        customer_id: oid(d.customer_id),
        name: clip(d.name, 80),
        order_number: clip(d.order_number, 40),
        rating: Number(d.rating) || null,
        title: clip(d.title, 120) || '',
        body: clip(d.body, 3000) || '',
        status: clip(d.status, 20),
        flags: (Array.isArray(d.flags) ? d.flags : []).slice(0, 20).map((f) => ({ code: clip(f?.code, 30), detail: clip(f?.detail, 120) })),
        verified_purchase: d.verified_purchase !== false,
        submitted_at: date(d.submitted_at),
        hold_until: date(d.hold_until),
        published_at: date(d.published_at),
        moderation: d.moderation ? { action: clip(d.moderation.action, 20), note: clip(d.moderation.note, 500), by_name: clip(d.moderation.by_name, 80), at: date(d.moderation.at) } : null,
        created_at: date(d.created_at),
        updated_at: date(d.updated_at),
    };
    // Newer than the copy, or no copy yet. A pending staff action is settled by any newer version.
    const res = await ReviewCopy.updateOne({ _id: id, version: { $lt: version } }, { $set: doc, $unset: { pending_action: '' } });
    if (res.matchedCount) return;
    try {
        await ReviewCopy.create({ _id: id, ...doc });
    } catch (err) {
        if (err.code !== 11000) throw err; // a copy at this version or newer is already there
    }
}

export async function storeReviewHold(event) {
    const d = event.data || {};
    const id = oid(d.customer_id);
    if (!id) return;
    const version = Number(d.version) || 0;
    const doc = {
        held: Boolean(d.held),
        until: date(d.until),
        reason: clip(d.reason, 300) || '',
        source: clip(d.source, 10) || 'auto',
        by_name: clip(d.by_name, 80),
        review_id: oid(d.review_id),
        version,
        at: date(d.at) || new Date(),
    };
    const res = await ReviewHoldCopy.updateOne({ _id: id, version: { $lt: version } }, { $set: doc });
    if (res.matchedCount) return;
    try {
        await ReviewHoldCopy.create({ _id: id, ...doc });
    } catch (err) {
        if (err.code !== 11000) throw err;
    }
}
