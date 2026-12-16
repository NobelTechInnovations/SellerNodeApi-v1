// Admin ▸ Reviews: the staff queue for reviews the automatic checks held
// back, every other review, and buyers whose reviews are on hold. Mounted at
// /v1/admin/reviews. buyer-service owns reviews: a decision here goes there
// as review.moderated (or review.hold_set) and the copy changes when
// buyer-service confirms. Support staff can read (adminAuth blocks their writes).
import mongoose from 'mongoose';
import { EVENTS, REVIEW_ACTIONS, REVIEW_FLAGS, REVIEW_STATUSES, reviewActionTarget } from '@oykloom/events';
import ReviewCopy from '../../../models/reviews/reviewCopy.js';
import ReviewHoldCopy from '../../../models/reviews/reviewHoldCopy.js';
import BuyerAccount from '../../../models/customers/buyerAccount.js';
import Titles from '../../../models/products/productDescription.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import { bus } from '../../../events/bus.js';
import { sendError, sendSuccess } from '../../../utils/responseHandler.js';

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LIST_STATUSES = ['flagged', 'pending', 'published', 'rejected', 'hidden', 'removed'];

async function lookups(rows) {
    const productIds = [...new Set(rows.map((r) => r.product_id).filter(Boolean))];
    const sellerIds = [...new Set(rows.map((r) => r.seller_id && String(r.seller_id)).filter(Boolean))];
    const customerIds = [...new Set(rows.map((r) => r.customer_id && String(r.customer_id)).filter(Boolean))];
    const [titles, shops, holds] = await Promise.all([
        Titles.find({ product_id: { $in: productIds }, language: 'en' }, { product_id: 1, title: 1 }).lean(),
        SellerBusinessDetails.find({ seller_id: { $in: sellerIds } }, { seller_id: 1, business_name: 1 }).lean(),
        ReviewHoldCopy.find({ _id: { $in: customerIds }, held: true }).lean(),
    ]);
    const now = new Date();
    return {
        title: new Map(titles.map((t) => [t.product_id, t.title])),
        shop: new Map(shops.map((s) => [String(s.seller_id), s.business_name])),
        held: new Map(holds.filter((h) => !h.until || h.until > now).map((h) => [String(h._id), h])),
    };
}

const view = (r, l) => ({
    id: String(r._id),
    version: r.version,
    status: r.status,
    status_label: REVIEW_STATUSES[r.status] || r.status,
    actions: Object.keys(REVIEW_ACTIONS).filter((a) => reviewActionTarget(r.status, a)).map((a) => ({ action: a, label: REVIEW_ACTIONS[a].label })),
    pending_action: r.pending_action?.action ? r.pending_action : null,
    product_id: r.product_id,
    product_title: l.title.get(r.product_id) || null,
    seller_id: r.seller_id ? String(r.seller_id) : null,
    shop_name: r.seller_id ? l.shop.get(String(r.seller_id)) || null : null,
    customer_id: r.customer_id ? String(r.customer_id) : null,
    name: r.name,
    order_number: r.order_number || null,
    rating: r.rating,
    title: r.title,
    body: r.body,
    flags: (r.flags || []).map((f) => ({ code: f.code, label: REVIEW_FLAGS[f.code] || f.code, detail: f.detail || null })),
    verified_purchase: r.verified_purchase !== false,
    submitted_at: r.submitted_at,
    hold_until: r.hold_until || null,
    published_at: r.published_at || null,
    moderation: r.moderation?.action ? r.moderation : null,
    buyer_held: r.customer_id ? l.held.has(String(r.customer_id)) : false,
});

// GET /v1/admin/reviews?status=flagged|pending|published|rejected|hidden|removed|all&flag=&rating=&q=&customer_id=&page=&limit=
export const listReviews = async (req, res) => {
    try {
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 25, 1), 100);
        const filter = {};
        const st = String(req.query.status || 'flagged');
        if (LIST_STATUSES.includes(st)) filter.status = st;
        if (req.query.flag && REVIEW_FLAGS[req.query.flag]) filter['flags.code'] = String(req.query.flag);
        const rating = parseInt(req.query.rating, 10);
        if (rating >= 1 && rating <= 5) filter.rating = rating;
        if (mongoose.isValidObjectId(req.query.customer_id)) filter.customer_id = req.query.customer_id;
        const q = String(req.query.q || '').trim().slice(0, 60);
        if (q) {
            const rx = new RegExp(escapeRegex(q), 'i');
            filter.$or = [{ title: rx }, { body: rx }, { name: rx }, { product_id: rx }, { order_number: rx }];
        }
        const sort = st === 'flagged' || st === 'pending' ? { submitted_at: 1, _id: 1 } : { submitted_at: -1, _id: -1 };
        const [rows, total, counts, held] = await Promise.all([
            ReviewCopy.find(filter).sort(sort).skip((page - 1) * limit).limit(limit).lean(),
            ReviewCopy.countDocuments(filter),
            ReviewCopy.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
            ReviewHoldCopy.countDocuments({ held: true, $or: [{ until: null }, { until: { $gt: new Date() } }] }),
        ]);
        const l = await lookups(rows);
        const byStatus = Object.fromEntries(LIST_STATUSES.map((s) => [s, 0]));
        for (const c of counts) if (c._id in byStatus) byStatus[c._id] = c.n;
        return sendSuccess(res, 'OK', {
            reviews: rows.map((r) => view(r, l)),
            counts: { ...byStatus, held_buyers: held },
            flags: REVIEW_FLAGS,
            pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
        });
    } catch (err) {
        console.error('[admin] reviews list failed:', err.message);
        return sendError(res, 'Could not load reviews', null, 500);
    }
};

// POST /v1/admin/reviews/:id/moderate { action: approve|reject|hide|restore, note? }
export const moderateReview = async (req, res) => {
    try {
        if (!mongoose.isValidObjectId(req.params.id)) return sendError(res, 'Review not found', null, 404);
        const r = await ReviewCopy.findById(req.params.id).lean();
        if (!r) return sendError(res, 'Review not found', null, 404);
        const action = String(req.body?.action || '');
        if (!REVIEW_ACTIONS[action]) return sendError(res, 'Choose publish, reject, take down or publish again', null, 400);
        if (!reviewActionTarget(r.status, action)) return sendError(res, `This review is ${REVIEW_STATUSES[r.status]?.toLowerCase() || r.status} now; refresh the list`, null, 409);
        const note = String(req.body?.note || '').trim().slice(0, 500);
        if ((action === 'reject' || action === 'hide') && !note) return sendError(res, 'Add the reason the buyer will see', null, 400);
        const at = new Date();
        const byName = req.admin.name || 'Oykloom staff';
        await bus.publish(EVENTS.REVIEW_MODERATED, String(r._id), {
            review_id: String(r._id),
            version: r.version,
            action,
            note,
            by: String(req.admin._id),
            by_name: byName,
            at,
        });
        const pending = { action, by_name: byName, at };
        await ReviewCopy.updateOne({ _id: r._id, version: r.version }, { $set: { pending_action: pending } });
        const l = await lookups([r]);
        return sendSuccess(res, 'Sent. The review changes in a few seconds.', { review: view({ ...r, pending_action: pending }, l) }, 202);
    } catch (err) {
        console.error('[admin] review decision failed:', err.message);
        return sendError(res, 'Could not save the decision', null, 500);
    }
};

// GET /v1/admin/reviews/holds?all=1 — buyers whose reviews wait for staff
export const listHolds = async (req, res) => {
    try {
        const now = new Date();
        const filter = req.query.all === '1' ? {} : { held: true, $or: [{ until: null }, { until: { $gt: now } }] };
        const holds = await ReviewHoldCopy.find(filter).sort({ at: -1 }).limit(200).lean();
        const ids = holds.map((h) => h._id);
        const [buyers, counts] = await Promise.all([
            BuyerAccount.find({ _id: { $in: ids } }, { name: 1, phone: 1 }).lean(),
            ReviewCopy.aggregate([{ $match: { customer_id: { $in: ids } } }, { $group: { _id: { c: '$customer_id', s: '$status' }, n: { $sum: 1 } } }]),
        ]);
        const buyer = new Map(buyers.map((b) => [String(b._id), b]));
        const tally = new Map();
        for (const c of counts) {
            const k = String(c._id.c);
            tally.set(k, { ...(tally.get(k) || {}), [c._id.s]: c.n });
        }
        return sendSuccess(res, 'OK', {
            holds: holds.map((h) => ({
                customer_id: String(h._id),
                name: buyer.get(String(h._id))?.name || null,
                phone: buyer.get(String(h._id))?.phone || null,
                held: Boolean(h.held) && (!h.until || h.until > now),
                until: h.until || null,
                reason: h.reason || '',
                source: h.source || 'auto',
                by_name: h.by_name || null,
                at: h.at || h.updatedAt,
                reviews: tally.get(String(h._id)) || {},
            })),
        });
    } catch (err) {
        console.error('[admin] review holds failed:', err.message);
        return sendError(res, 'Could not load held buyers', null, 500);
    }
};

// POST /v1/admin/reviews/holds/:customerId { held: true|false, reason? }
export const setHold = async (req, res) => {
    try {
        const customerId = req.params.customerId;
        if (!mongoose.isValidObjectId(customerId)) return sendError(res, 'Buyer not found', null, 404);
        const held = req.body?.held === true || req.body?.held === 'true';
        const reason = String(req.body?.reason || '').trim().slice(0, 300);
        if (held && !reason) return sendError(res, 'Add a reason for the hold', null, 400);
        await bus.publish(EVENTS.REVIEW_HOLD_SET, String(customerId), {
            customer_id: String(customerId),
            held,
            reason: reason || (held ? 'Held by staff' : 'Released by staff'),
            by: String(req.admin._id),
            by_name: req.admin.name || 'Oykloom staff',
            at: new Date(),
        });
        return sendSuccess(res, held ? 'This buyer’s reviews will wait for staff.' : 'Released. New reviews from this buyer go live after the usual checks.', { customer_id: String(customerId), held }, 202);
    } catch (err) {
        console.error('[admin] review hold failed:', err.message);
        return sendError(res, 'Could not change the hold', null, 500);
    }
};
