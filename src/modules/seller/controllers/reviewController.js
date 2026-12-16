// Seller panel ▸ Reviews: reviews of the seller's deliveries, and the two
// emails a seller may ask Oykloom to send a buyer (the seller never sees the
// buyer's address). Limits (REVIEW_LIMITS in @oykloom/events) are enforced
// here and by the unique indexes on review_requests:
//   ask for a review  — only after delivery, within 60 days, once per order item
//   ask to reconsider — 1–2 star reviews only, once per buyer, 3 per product
import mongoose from 'mongoose';
import { REVIEW_LIMITS, findAbuse, findContactDetails, isNegativeReview } from '@oykloom/events';
import ReviewCopy from '../../../models/reviews/reviewCopy.js';
import ReviewRequest from '../../../models/reviews/reviewRequest.js';
import BuyerAccount from '../../../models/customers/buyerAccount.js';
import OrderCustomer from '../../../models/customers/customer.js';
import Order from '../../../models/orders/order.js';
import OrderProduct from '../../../models/orders/orderProduct.js';
import Product from '../../../models/products/product.js';
import Titles from '../../../models/products/productDescription.js';
import SellerBusinessDetails from '../../../models/users/sellerBusinessDetails.js';
import User from '../../../models/users/user.js';
import { sendError, sendSuccess } from '../../../utils/responseHandler.js';
import { deliver, removalRequestEmail, reviewLink, reviewRequestEmail } from '../../../services/reviews/reviewEmails.js';

const DAY = 24 * 3600e3;
const RECEIVED = ['delivered', 'return_rejected'];
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e || ''));

async function shopName(sellerId) {
    const b = await SellerBusinessDetails.findOne({ seller_id: sellerId }, { business_name: 1 }).lean();
    if (b?.business_name) return b.business_name;
    const u = await User.findById(sellerId, { name: 1 }).lean();
    return u?.name || 'Your seller';
}

async function productInfo(productIds) {
    const ids = [...new Set(productIds.map(String))];
    const [titles, products] = await Promise.all([
        Titles.find({ product_id: { $in: ids }, language: 'en' }, { product_id: 1, title: 1 }).lean(),
        Product.find({ product_id: { $in: ids } }, { product_id: 1, slug: 1 }).lean(),
    ]);
    const map = new Map(ids.map((id) => [id, { title: 'this product', slug: null }]));
    for (const t of titles) map.get(t.product_id).title = t.title || 'this product';
    for (const p of products) map.get(p.product_id).slug = p.slug || null;
    return map;
}

/** Why a removal request can't be sent for this review (null = it can). */
function removalBlock(review, askedBuyers, usedByProduct) {
    if (review.status !== 'published') return 'not_published';
    if (!isNegativeReview(review.rating)) return 'not_negative';
    if (askedBuyers.has(String(review.customer_id))) return 'asked_this_buyer';
    if ((usedByProduct.get(review.product_id) || 0) >= REVIEW_LIMITS.removalPerProduct) return 'product_limit';
    return null;
}
const BLOCK_TEXT = {
    not_published: 'Only published reviews',
    not_negative: 'Only 1- and 2-star reviews',
    asked_this_buyer: 'You have already asked this buyer once',
    product_limit: `You have used all ${REVIEW_LIMITS.removalPerProduct} requests for this product`,
};

/** GET /v1/seller/reviews?rating=&product_id=&page= — published reviews of this seller's deliveries. */
export const listReviews = async (req, res) => {
    try {
        const sellerId = req.user._id;
        const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
        const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
        const filter = { seller_id: sellerId, status: 'published' };
        const rating = parseInt(req.query.rating, 10);
        if (rating >= 1 && rating <= 5) filter.rating = rating;
        if (req.query.negative === '1') filter.rating = { $lte: REVIEW_LIMITS.negativeMaxRating };
        if (req.query.product_id) filter.product_id = String(req.query.product_id).slice(0, 100);

        const [rows, total, stats, removals] = await Promise.all([
            ReviewCopy.find(filter).sort({ published_at: -1, _id: -1 }).skip((page - 1) * limit).limit(limit).lean(),
            ReviewCopy.countDocuments(filter),
            ReviewCopy.aggregate([
                { $match: { seller_id: new mongoose.Types.ObjectId(String(sellerId)), status: 'published' } },
                { $group: { _id: null, n: { $sum: 1 }, avg: { $avg: '$rating' }, negative: { $sum: { $cond: [{ $lte: ['$rating', REVIEW_LIMITS.negativeMaxRating] }, 1, 0] } } } },
            ]),
            ReviewRequest.find({ seller_id: sellerId, type: 'removal' }, { customer_id: 1, product_id: 1, review_id: 1, sent_at: 1 }).lean(),
        ]);
        const askedBuyers = new Set(removals.map((r) => String(r.customer_id)));
        const askedReviews = new Map(removals.filter((r) => r.review_id).map((r) => [String(r.review_id), r.sent_at]));
        const usedByProduct = new Map();
        for (const r of removals) usedByProduct.set(r.product_id, (usedByProduct.get(r.product_id) || 0) + 1);
        const info = await productInfo(rows.map((r) => r.product_id));
        const s = stats[0] || { n: 0, avg: null, negative: 0 };
        return sendSuccess(res, 'Reviews', {
            reviews: rows.map((r) => {
                const block = removalBlock(r, askedBuyers, usedByProduct);
                return {
                    id: String(r._id),
                    product_id: r.product_id,
                    product_title: info.get(r.product_id)?.title,
                    rating: r.rating,
                    title: r.title,
                    body: r.body,
                    name: r.name,
                    verified_purchase: r.verified_purchase !== false,
                    order_number: r.order_number || null,
                    published_at: r.published_at || r.submitted_at,
                    removal: {
                        can_ask: !block,
                        reason: block ? BLOCK_TEXT[block] : null,
                        asked_at: askedReviews.get(String(r._id)) || null,
                        left_for_product: Math.max(0, REVIEW_LIMITS.removalPerProduct - (usedByProduct.get(r.product_id) || 0)),
                    },
                };
            }),
            summary: { count: s.n, average: s.avg ? Math.round(s.avg * 10) / 10 : null, negative: s.negative },
            rules: {
                negative_max_rating: REVIEW_LIMITS.negativeMaxRating,
                removal_per_product: REVIEW_LIMITS.removalPerProduct,
                removal_per_customer: REVIEW_LIMITS.removalPerCustomer,
                request_window_days: REVIEW_LIMITS.requestWindowDays,
                note_max_chars: REVIEW_LIMITS.noteMaxChars,
            },
            pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
        });
    } catch (err) {
        console.error('[seller] reviews list failed:', err.message);
        return sendError(res, 'Could not load reviews', null, 500);
    }
};

/** Reserves a removal slot (1–3 for the product); the unique indexes keep two clicks from going over. */
async function reserveRemoval(base) {
    for (let slot = 1; slot <= REVIEW_LIMITS.removalPerProduct; slot += 1) {
        try {
            return await ReviewRequest.create({ ...base, type: 'removal', slot });
        } catch (err) {
            if (err.code !== 11000) throw err;
            if (err.keyPattern?.customer_id || /customer_id/.test(err.message)) return 'asked_this_buyer';
            // that slot is taken: try the next one
        }
    }
    return 'product_limit';
}

/** POST /v1/seller/reviews/:id/removal-request { note? } — ask the buyer once to reconsider a 1–2 star review. */
export const askRemoval = async (req, res) => {
    try {
        const sellerId = req.user._id;
        if (!mongoose.isValidObjectId(req.params.id)) return sendError(res, 'Review not found', null, 404);
        const review = await ReviewCopy.findOne({ _id: req.params.id, seller_id: sellerId }).lean();
        if (!review) return sendError(res, 'Review not found', null, 404);
        const note = String(req.body?.note || '').trim().replace(/\s+\n/g, '\n');
        if (note.length > REVIEW_LIMITS.noteMaxChars) return sendError(res, `Keep the note under ${REVIEW_LIMITS.noteMaxChars} characters`, null, 400);
        const contact = findContactDetails(note);
        if (contact.length) return sendError(res, 'Take out phone numbers, emails, links and requests to talk outside Oykloom. Buyers reply through Oykloom only.', null, 400);
        if (findAbuse(note).length) return sendError(res, 'Please keep the note polite.', null, 400);

        const removals = await ReviewRequest.find({ seller_id: sellerId, type: 'removal' }, { customer_id: 1, product_id: 1 }).lean();
        const used = new Map();
        for (const r of removals) used.set(r.product_id, (used.get(r.product_id) || 0) + 1);
        const block = removalBlock(review, new Set(removals.map((r) => String(r.customer_id))), used);
        if (block) return sendError(res, BLOCK_TEXT[block], { code: block }, block === 'not_negative' || block === 'not_published' ? 400 : 409);

        const buyer = await BuyerAccount.findById(review.customer_id, { email: 1, name: 1 }).lean();
        if (!validEmail(buyer?.email)) return sendError(res, 'This buyer hasn’t added an email address to Oykloom, so we can’t pass on your request.', { code: 'no_email' }, 409);

        const reserved = await reserveRemoval({ seller_id: sellerId, customer_id: review.customer_id, product_id: review.product_id, review_id: review._id, order_number: review.order_number || null, note });
        if (typeof reserved === 'string') return sendError(res, BLOCK_TEXT[reserved], { code: reserved }, 409);

        const info = (await productInfo([review.product_id])).get(review.product_id);
        const sent = await deliver(removalRequestEmail({
            to: buyer.email,
            buyerName: buyer.name || review.name,
            shopName: await shopName(sellerId),
            productTitle: info.title,
            note,
            link: reviewLink(review.product_id, info.slug),
        }));
        if (!sent.sent) {
            await ReviewRequest.deleteOne({ _id: reserved._id }); // not sent, so it doesn't count
            return sendError(res, sent.reason === 'not_configured' ? 'Oykloom’s email isn’t set up yet. Please try again later.' : 'The email could not be sent. Please try again later.', { code: sent.reason }, 503);
        }
        await ReviewRequest.updateOne({ _id: reserved._id }, { $set: { channel: sent.channel } });
        return sendSuccess(res, 'Oykloom emailed the buyer for you. You can’t ask this buyer again.', {
            sent_at: reserved.sent_at,
            left_for_product: Math.max(0, REVIEW_LIMITS.removalPerProduct - ((used.get(review.product_id) || 0) + 1)),
        });
    } catch (err) {
        console.error('[seller] removal request failed:', err.message);
        return sendError(res, 'Could not send the request', null, 500);
    }
};

/** Each line of a delivered order: may the seller ask for a review? */
async function requestable(order) {
    const lines = await OrderProduct.find({ order_id: order._id }, { productId: 1, sku: 1, qty: 1 }).lean();
    const ids = lines.map((l) => l._id);
    const [asked, reviewed, info] = await Promise.all([
        ReviewRequest.find({ type: 'review', order_item_id: { $in: ids } }, { order_item_id: 1, sent_at: 1 }).lean(),
        ReviewCopy.find({ customer_id: order.customer_id, product_id: { $in: lines.map((l) => String(l.productId)) }, status: { $ne: 'removed' } }, { product_id: 1 }).lean(),
        productInfo(lines.map((l) => l.productId)),
    ]);
    const askedAt = new Map(asked.map((a) => [String(a.order_item_id), a.sent_at]));
    const reviewedIds = new Set(reviewed.map((r) => r.product_id));
    // Orders delivered before delivered_at was kept: their last change is the delivery.
    const deliveredAt = RECEIVED.includes(order.status) ? (order.delivered_at || order.updatedAt || null) : null;
    const delivered = Boolean(deliveredAt);
    const lastDay = deliveredAt ? new Date(new Date(deliveredAt).getTime() + REVIEW_LIMITS.requestWindowDays * DAY) : null;
    return lines.map((l) => {
        const id = String(l._id);
        let reason = null;
        if (askedAt.has(id)) reason = 'You have already asked for a review of this item';
        else if (!delivered) reason = 'You can ask once the order is delivered';
        else if (lastDay < new Date()) reason = `More than ${REVIEW_LIMITS.requestWindowDays} days since delivery`;
        else if (reviewedIds.has(String(l.productId))) reason = 'The buyer has already reviewed it';
        return {
            item_id: id,
            product_id: String(l.productId),
            title: info.get(String(l.productId))?.title,
            slug: info.get(String(l.productId))?.slug,
            can_ask: !reason,
            reason,
            asked_at: askedAt.get(id) || null,
            last_day: lastDay,
        };
    });
}

async function ownOrder(req, res, orderId) {
    if (!mongoose.isValidObjectId(orderId)) {
        sendError(res, 'Order not found', null, 404);
        return null;
    }
    const order = await Order.findOne({ _id: orderId, seller_id: req.user._id }, { status: 1, delivered_at: 1, updatedAt: 1, customer_id: 1, order_number: 1, customer_email: 1, orderCustomer: 1 }).lean();
    if (!order) sendError(res, 'Order not found', null, 404);
    return order;
}

/** GET /v1/seller/reviews/requests?order_id= — which items of an order the seller may ask a review for. */
export const orderRequests = async (req, res) => {
    try {
        const order = await ownOrder(req, res, req.query.order_id);
        if (!order) return undefined;
        return sendSuccess(res, 'Review requests', { order_id: String(order._id), items: (await requestable(order)).map(({ slug, ...i }) => i) });
    } catch (err) {
        console.error('[seller] review requests failed:', err.message);
        return sendError(res, 'Could not load review requests', null, 500);
    }
};

/** POST /v1/seller/reviews/requests { order_id, item_id } — Oykloom emails the buyer asking for a review. */
export const askReview = async (req, res) => {
    try {
        const order = await ownOrder(req, res, req.body?.order_id);
        if (!order) return undefined;
        const item = (await requestable(order)).find((i) => i.item_id === String(req.body?.item_id || ''));
        if (!item) return sendError(res, 'This item isn’t in the order', null, 404);
        if (!item.can_ask) return sendError(res, item.reason, { code: 'not_allowed' }, 409);

        const [buyer, shipTo] = await Promise.all([
            BuyerAccount.findById(order.customer_id, { email: 1, name: 1 }).lean(),
            order.orderCustomer ? OrderCustomer.findById(order.orderCustomer, { name: 1 }).lean() : null,
        ]);
        const to = validEmail(buyer?.email) ? buyer.email : (validEmail(order.customer_email) ? order.customer_email : null);
        if (!to) return sendError(res, 'This buyer hasn’t added an email address to Oykloom, so we can’t ask them.', { code: 'no_email' }, 409);

        let reserved;
        try {
            reserved = await ReviewRequest.create({
                type: 'review',
                seller_id: req.user._id,
                customer_id: order.customer_id,
                product_id: item.product_id,
                order_id: order._id,
                order_number: order.order_number,
                order_item_id: item.item_id,
            });
        } catch (err) {
            if (err.code === 11000) return sendError(res, 'You have already asked for a review of this item', { code: 'asked' }, 409);
            throw err;
        }
        const sent = await deliver(reviewRequestEmail({
            to,
            buyerName: buyer?.name || shipTo?.name,
            shopName: await shopName(req.user._id),
            productTitle: item.title,
            deliveredAt: order.delivered_at || order.updatedAt,
            link: reviewLink(item.product_id, item.slug),
        }));
        if (!sent.sent) {
            await ReviewRequest.deleteOne({ _id: reserved._id }); // not sent, so it doesn't count
            return sendError(res, sent.reason === 'not_configured' ? 'Oykloom’s email isn’t set up yet. Please try again later.' : 'The email could not be sent. Please try again later.', { code: sent.reason }, 503);
        }
        await ReviewRequest.updateOne({ _id: reserved._id }, { $set: { channel: sent.channel } });
        return sendSuccess(res, 'Oykloom emailed the buyer for you.', { item_id: item.item_id, sent_at: reserved.sent_at });
    } catch (err) {
        console.error('[seller] review request failed:', err.message);
        return sendError(res, 'Could not send the request', null, 500);
    }
};
