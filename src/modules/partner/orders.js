import mongoose from 'mongoose';
import Order from '../../models/orders/order.js';
import OrderProduct from '../../models/orders/orderProduct.js';
import OrderCustomer from '../../models/customers/customer.js';
import PartnerLink from '../../models/partner/partnerLink.js';
import PartnerListing from '../../models/partner/partnerListing.js';
import PartnerOrder from '../../models/partner/partnerOrder.js';
import { shortName } from '../../services/orders/buyerDetails.js';

/*
 * Orders a partner sees: only orders since the seller linked the app that hold
 * at least one product the partner listed, and only those lines. No buyer
 * phone, email or street address.
 */

// Orders that never took stock for good: left out of the stock sum.
const NOT_COUNTED = new Set(['cancelled', 'rejected', 'failed', 'payment_failed']);

async function listingsByProduct(link) {
    const rows = await PartnerListing.find({ seller_id: link.seller_id, client_id: link.client_id }, { product_id: 1, variants: 1 }).lean();
    return new Map(rows.map((l) => [l.product_id, l]));
}

/** The partner's lines of an order: [{ seller_sku, external_id, line }]. */
function partnerLines(lines, byProduct) {
    const out = [];
    for (const line of lines) {
        const listing = byProduct.get(line.productId);
        if (!listing) continue;
        const v = listing.variants.find((x) => x.sku && x.sku === line.sku)
            || (listing.variants.length === 1 && !listing.variants[0].combination_id ? listing.variants[0] : null);
        if (v) out.push({ seller_sku: v.seller_sku, external_id: v.external_id, line });
    }
    return out;
}

/**
 * Give every new order of this seller a sequence number (seq 0 = not the
 * partner's order). The stock watermark and order.created webhooks use it.
 */
export async function ensureSeqs(link) {
    const known = await PartnerOrder.distinct('order_id', { link_id: link._id });
    const fresh = await Order.find(
        { seller_id: link.seller_id, createdAt: { $gte: link.linked_at }, _id: { $nin: known }, status: { $ne: 'payment_failed' } },
        { _id: 1 },
    ).sort({ createdAt: 1, _id: 1 }).limit(500).lean();
    if (!fresh.length) return 0;
    const byProduct = await listingsByProduct(link);
    const lines = await OrderProduct.find({ order_id: { $in: fresh.map((o) => o._id) } }, { order_id: 1, productId: 1, sku: 1, qty: 1 }).lean();
    let added = 0;
    for (const o of fresh) {
        const mine = partnerLines(lines.filter((l) => String(l.order_id) === String(o._id)), byProduct);
        let seq = 0;
        if (mine.length) {
            const next = await PartnerLink.findOneAndUpdate({ _id: link._id }, { $inc: { seq: 1 } }, { new: true, projection: { seq: 1 } });
            seq = next.seq;
        }
        try {
            await PartnerOrder.create({ link_id: link._id, order_id: o._id, seq, items: mine.map((m) => ({ seller_sku: m.seller_sku, qty: m.line.qty || 0 })) });
            if (seq) added += 1;
        } catch (err) {
            if (err?.code !== 11000) throw err; // another worker got there first (the seq has a gap, which is safe)
        }
    }
    return added;
}

/** Units per SKU in orders the partner hasn't counted yet (seq > seen), leaving out ones that never took stock. */
export async function pendingBySku(link, seen) {
    const rows = await PartnerOrder.find({ link_id: link._id, seq: { $gt: seen } }, { order_id: 1, items: 1 }).lean();
    if (!rows.length) return new Map();
    const statuses = new Map((await Order.find({ _id: { $in: rows.map((r) => r.order_id) } }, { status: 1 }).lean()).map((o) => [String(o._id), o.status]));
    const out = new Map();
    for (const r of rows) {
        if (NOT_COUNTED.has(statuses.get(String(r.order_id)))) continue;
        for (const it of r.items) out.set(it.seller_sku, (out.get(it.seller_sku) || 0) + (it.qty || 0));
    }
    return out;
}

const RETURN = { return_requested: 'requested', return_in_process: 'approved', returned: 'received', return_rejected: 'rejected' };
const sellerUrl = (o) => (process.env.SELLER_PANEL_URL ? `${process.env.SELLER_PANEL_URL.replace(/\/$/, '')}/store-manage/orders/${o._id}` : null);

function paymentOf(o) {
    const p = o.extra?.payment || {};
    const method = /cod|cash/i.test(String(p.method || '')) ? 'cod' : 'online';
    let status = 'pending';
    if (/refund/i.test(String(p.status || '')) || o.status === 'refunded') status = 'refunded';
    else if (/paid|captured|success/i.test(String(p.status || '')) || o.status === 'payment_received' || (method === 'cod' && o.status === 'delivered')) status = 'paid';
    return { method, status };
}

/** The order as the partner sees it. */
export function orderJson(o, po, mine, customer) {
    const returned = RETURN[o.status] || (o.return_request ? RETURN[o.return_request.status] || 'requested' : null);
    return {
        id: String(o._id),
        number: o.order_number,
        seq: po.seq,
        status: o.status,
        placed_at: o.createdAt,
        updated_at: o.updatedAt,
        delivery_type: o.delivery_type || 'standard',
        currency: 'INR',
        payment: paymentOf(o),
        items: mine.map((m) => ({
            seller_sku: m.seller_sku,
            external_variant_id: m.external_id,
            title: m.line.product_instance?.name || '',
            quantity: m.line.qty || 0,
            unit_price: m.line.base_price || m.line.product_instance?.order_price || 0,
            total: m.line.total || 0,
        })),
        totals: { subtotal: o.sub_total_amount || 0, shipping: o.shipping || 0, total: o.final_amount || o.total_amount || 0 },
        ship_to: customer ? { name: shortName(customer.name), city: '', state: '', postcode: customer.pincode || '', country: 'IN' } : null, // first name + initial (services/orders/buyerDetails.js)
        tracking: o.tracking?.tracking_id ? { courier: o.tracking.courier || '', tracking_id: o.tracking.tracking_id } : null,
        dispatch_by: o.dispatch_by || null,
        fees: o.fees ? o.fees.fees ?? null : null,
        seller_receives: o.fees ? o.fees.net ?? null : null,
        return: returned ? {
            status: returned,
            items: Array.isArray(o.return_request?.items)
                ? o.return_request.items.map((i) => ({ seller_sku: mine.find((m) => (i.sku && m.line.sku === i.sku) || m.line.productId === (i.product_id || i.productId))?.seller_sku || null, quantity: i.qty || i.quantity || 0 })).filter((i) => i.seller_sku)
                : mine.map((m) => ({ seller_sku: m.seller_sku, quantity: m.line.qty || 0 })),
        } : null,
        seller_url: sellerUrl(o),
    };
}

/** Orders by id → partner JSON (only the partner's orders). */
export async function ordersJson(link, orders) {
    if (!orders.length) return [];
    const ids = orders.map((o) => o._id);
    const [pos, lines, customers, byProduct] = await Promise.all([
        PartnerOrder.find({ link_id: link._id, order_id: { $in: ids }, seq: { $gt: 0 } }).lean(),
        OrderProduct.find({ order_id: { $in: ids } }).lean(),
        OrderCustomer.find({ orderId: { $in: ids } }, { orderId: 1, name: 1, pincode: 1 }).lean(),
        listingsByProduct(link),
    ]);
    const poBy = new Map(pos.map((p) => [String(p.order_id), p]));
    const out = [];
    for (const o of orders) {
        const po = poBy.get(String(o._id));
        if (!po) continue;
        const mine = partnerLines(lines.filter((l) => String(l.order_id) === String(o._id)), byProduct);
        const customer = customers.find((c) => String(c.orderId) === String(o._id)) || null;
        out.push({ order: orderJson(o, po, mine, customer), po });
    }
    return out;
}

const encodeCursor = (o) => Buffer.from(`${new Date(o.updatedAt).toISOString()}|${o._id}`).toString('base64url');
function decodeCursor(c) {
    try {
        const [at, id] = Buffer.from(String(c), 'base64url').toString().split('|');
        const date = new Date(at);
        return Number.isNaN(+date) || !mongoose.isValidObjectId(id) ? null : { at: date, id: new mongoose.Types.ObjectId(id) };
    } catch {
        return null;
    }
}

/** GET /v1/partner/seller/orders?updated_after&cursor&limit */
export async function listOrders(link, { updated_after, cursor, limit } = {}) {
    await ensureSeqs(link);
    const n = Math.min(Math.max(Number(limit) || 100, 1), 100);
    const ids = await PartnerOrder.distinct('order_id', { link_id: link._id, seq: { $gt: 0 } });
    const q = { _id: { $in: ids } };
    const c = cursor ? decodeCursor(cursor) : null;
    if (c) q.$or = [{ updatedAt: { $gt: c.at } }, { updatedAt: c.at, _id: { $gt: c.id } }];
    else if (updated_after && !Number.isNaN(+new Date(updated_after))) q.updatedAt = { $gt: new Date(updated_after) };
    const orders = await Order.find(q).sort({ updatedAt: 1, _id: 1 }).limit(n).lean();
    const rows = await ordersJson(link, orders);
    return { orders: rows.map((r) => r.order), next_cursor: orders.length === n ? encodeCursor(orders[orders.length - 1]) : null };
}
