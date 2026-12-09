import crypto from 'crypto';
import Order from '../../models/orders/order.js';
import Product from '../../models/products/product.js';
import PartnerLink from '../../models/partner/partnerLink.js';
import PartnerListing from '../../models/partner/partnerListing.js';
import PartnerOrder from '../../models/partner/partnerOrder.js';
import { ensureSeqs, ordersJson } from './orders.js';
import { reasonOf } from './products.js';
import { checksFor } from '../../services/catalog/listingReview.js';
import { open, sign } from './tokens.js';

/*
 * Tells partner apps about their orders and products, every 15 seconds:
 *   order.created / order.updated, product.status_changed, link.revoked.
 * Signed with the link's webhook secret. A failed delivery stops that link's
 * queue and is tried again after 1 m, 5 m, 30 m, 2 h, then every 12 h; the
 * partner also pulls /orders, so nothing is lost. A lease per link keeps two
 * seller-service instances from sending the same events.
 * PARTNER_WEBHOOKS=off stops it.
 */

const BACKOFF_S = [60, 300, 1800, 7200, 43200];
const TICK_MS = 15000;
const LEASE_MS = 60000;
let timer = null;

export async function deliver(link, type, data, fetchImpl = fetch) {
    const body = JSON.stringify({
        id: `evt_${crypto.randomBytes(12).toString('hex')}`,
        type,
        created_at: new Date().toISOString(),
        seller_id: String(link.seller_id),
        ...data,
    });
    const id = JSON.parse(body).id;
    const res = await fetchImpl(link.webhook_url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-oykloom-event-id': id, 'x-oykloom-signature': sign(open(link.webhook_secret), body) },
        body,
        signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`${type}: HTTP ${res.status}`);
}

async function sendOrders(link, fetchImpl) {
    await ensureSeqs(link);
    for (let round = 0; round < 10; round += 1) {
        const at = link.order_cursor || link.linked_at;
        const q = { seller_id: link.seller_id, updatedAt: { $gte: at } };
        const orders = (await Order.find(q).sort({ updatedAt: 1, _id: 1 }).limit(50).lean())
            .filter((o) => +o.updatedAt > +at || !link.order_cursor_id || String(o._id) > String(link.order_cursor_id));
        if (!orders.length) return;
        const rows = new Map((await ordersJson(link, orders)).map((r) => [r.order.id, r]));
        for (const o of orders) {
            const row = rows.get(String(o._id));
            if (row) {
                const { po, order } = row;
                const same = po.sent_at && po.sent_status === o.status && po.sent_updated_at && +po.sent_updated_at >= +o.updatedAt;
                if (!same) {
                    await deliver(link, po.sent_at ? 'order.updated' : 'order.created', { order }, fetchImpl);
                    await PartnerOrder.updateOne({ _id: po._id }, { sent_at: new Date(), sent_status: o.status, sent_updated_at: o.updatedAt });
                }
            }
            link.order_cursor = o.updatedAt;
            link.order_cursor_id = o._id;
            await PartnerLink.updateOne({ _id: link._id }, { order_cursor: o.updatedAt, order_cursor_id: o._id });
        }
        if (orders.length < 50) return;
    }
}

async function sendProductChanges(link, fetchImpl) {
    const listings = await PartnerListing.find({ seller_id: link.seller_id, client_id: link.client_id }, { external_id: 1, product_id: 1, last_status: 1 }).lean();
    if (!listings.length) return;
    const products = new Map((await Product.find({ product_id: { $in: listings.map((l) => l.product_id) } }, { product_id: 1, status: 1 }).lean()).map((p) => [p.product_id, p]));
    for (const l of listings) {
        const status = products.get(l.product_id)?.status || 'archived';
        if (status === l.last_status) continue;
        const reason = status === 'varification_failed' ? reasonOf((await checksFor([l.product_id])).get(l.product_id)) : null;
        await deliver(link, 'product.status_changed', { product: { external_id: l.external_id, product_id: l.product_id, status, reason } }, fetchImpl);
        await PartnerListing.updateOne({ _id: l._id }, { last_status: status });
    }
}

/** One link's queue. Throws on a failed delivery. */
export async function runLink(link, fetchImpl = fetch) {
    if (link.revoked_at) {
        if (link.revoke_notice === 'pending') {
            await deliver(link, 'link.revoked', { reason: link.revoked_by || 'seller' }, fetchImpl);
            await PartnerLink.updateOne({ _id: link._id }, { revoke_notice: 'sent' });
        }
        return;
    }
    await sendOrders(link, fetchImpl);
    await sendProductChanges(link, fetchImpl);
}

export async function tick(fetchImpl = fetch) {
    const now = new Date();
    const links = await PartnerLink.find({
        webhook_url: { $ne: null },
        $and: [
            { $or: [{ revoked_at: null }, { revoke_notice: 'pending' }] },
            { $or: [{ next_attempt_at: null }, { next_attempt_at: { $lte: now } }] },
        ],
    }, { _id: 1 }).lean();
    for (const { _id } of links) {
        const link = await PartnerLink.findOneAndUpdate(
            { _id, $or: [{ lock_until: null }, { lock_until: { $lt: new Date() } }] },
            { lock_until: new Date(Date.now() + LEASE_MS) },
            { new: true },
        );
        if (!link) continue;
        try {
            await runLink(link, fetchImpl);
            await PartnerLink.updateOne({ _id }, { lock_until: null, fail_count: 0, next_attempt_at: null, last_error: null });
        } catch (err) {
            const fails = (link.fail_count || 0) + 1;
            const wait = BACKOFF_S[Math.min(fails - 1, BACKOFF_S.length - 1)];
            console.warn(`[partner-webhooks] link ${_id}: ${err.message} (try again in ${wait}s)`);
            await PartnerLink.updateOne({ _id }, { lock_until: null, fail_count: fails, next_attempt_at: new Date(Date.now() + wait * 1000), last_error: String(err.message).slice(0, 300) });
        }
    }
}

export function startPartnerWebhooks() {
    if (process.env.PARTNER_WEBHOOKS === 'off' || timer) return;
    let running = false;
    timer = setInterval(async () => {
        if (running) return;
        running = true;
        try { await tick(); } catch (err) { console.warn('[partner-webhooks]', err.message); } finally { running = false; }
    }, TICK_MS);
    timer.unref?.();
}

export function stopPartnerWebhooks() {
    if (timer) clearInterval(timer);
    timer = null;
}
