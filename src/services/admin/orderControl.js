import mongoose from 'mongoose';
import { canTransition, round2 } from '@oykloom/events';
import Order from '../../models/orders/order.js';
import OrderProduct from '../../models/orders/orderProduct.js';
import OrderCustomer from '../../models/customers/customer.js';
import SellerCharge from '../../models/earn/sellerCharge.js';
import SellerPayment from '../../models/earn/sellerPayment.js';
import AdClick from '../../models/ads/adClick.js';
import Product from '../../models/products/product.js';
import ProductSellerSku from '../../models/products/productSellerSku.js';
import User from '../../models/users/user.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import { changeOrderStatus } from '../../events/orderEvents.js';
import { ReportError } from './moneyReport.js';
import { returnRequestView } from '../orders/returnView.js';

/*
 * Admin ▸ Orders (one order in full, staff cancellation) and Admin ▸ Sellers
 * (how a seller is doing). Status changes go through changeOrderStatus, so
 * they only move forward, restock, charge and tell the other services.
 */

const DAY = 86400e3;
const CLOSED = ['cancelled', 'rejected', 'failed', 'payment_failed'];
const DELIVERED = ['delivered', 'return_requested', 'return_in_process', 'return_rejected', 'returned', 'refunded'];
const RETURNS = ['return_requested', 'return_in_process', 'returned', 'refunded', 'return_rejected'];

async function findOrder(idOrNumber) {
    const key = String(idOrNumber || '').trim();
    if (!key) return null;
    return mongoose.isValidObjectId(key) ? Order.findById(key) : Order.findOne({ order_number: key });
}

/** Everything staff need about one order. Handover codes (store/delivery OTP) are left out. */
export async function orderDetail(idOrNumber) {
    const order = await findOrder(idOrNumber);
    if (!order) throw new ReportError(404, 'Order not found');
    const o = order.toObject();
    const sid = o.seller_id ? String(o.seller_id) : null;
    const [lines, customer, charges, seller, business, payment] = await Promise.all([
        OrderProduct.find({ order_id: o._id }).lean(),
        o.orderCustomer ? OrderCustomer.findById(o.orderCustomer).lean() : null,
        SellerCharge.find({ order_id: o._id }).sort({ createdAt: 1 }).lean(),
        sid ? User.findById(sid).select('name phone').lean() : null,
        sid ? SellerBusinessDetails.findOne({ seller_id: sid }).select('business_name business_address pincode').lean() : null,
        SellerPayment.findOne({ 'orders.order_id': o._id }).select('payout_status payment_date net_amount transaction_id').lean(),
    ]);
    const delivery = o.extra?.delivery ? { ...o.extra.delivery } : null;
    if (delivery) { delete delivery.store_otp; delete delivery.delivery_otp; delete delivery.return_otp; }

    const timeline = [
        { at: o.createdAt, label: 'Placed' },
        o.dispatched_at && { at: o.dispatched_at, label: o.delivery_type === 'standard' ? 'Shipped' : 'Packed' },
        o.tracking?.at && { at: o.tracking.at, label: `Tracking added${o.tracking.courier ? ` (${o.tracking.courier})` : ''}` },
        o.delivered_at && { at: o.delivered_at, label: 'Delivered' },
        delivery?.undelivered && { at: delivery.undelivered.at, label: `Not delivered: ${String(delivery.undelivered.text || '').replace(/^The/, 'the')}` },
        ...(o.return_request?.log?.length ? o.return_request.log.map((l) => ({ at: l.at, label: `Return: ${l.text}` })) : [o.return_request?.requested_at && { at: o.return_request.requested_at, label: 'Return requested' }]),
        o.cancellation?.at && { at: o.cancellation.at, label: `${o.status === 'rejected' ? 'Rejected' : 'Cancelled'} by ${o.cancellation.by || 'unknown'}` },
        ...charges.map((c) => ({ at: c.createdAt, label: `Charge: ${c.kind.replace(/_/g, ' ')} ₹${round2(c.total)}` })),
    ].filter(Boolean).sort((a, b) => new Date(a.at) - new Date(b.at));

    return {
        _id: o._id,
        order_number: o.order_number,
        order_group_id: o.order_group_id || null,
        status: o.status,
        delivery_type: o.delivery_type || 'same_day',
        created_at: o.createdAt,
        updated_at: o.updatedAt,
        dispatch_by: o.dispatch_by,
        auto_cancel_at: o.auto_cancel_at,
        amounts: {
            items: o.sub_total_amount,
            discount: o.discount,
            tax: o.tax,
            delivery: o.extra?.fees?.delivery ?? o.shipping ?? 0,
            platform: o.extra?.fees?.platform ?? 0,
            handling: o.extra?.fees?.handling ?? 0,
            // Oykloom's own offer: already off paid_by_buyer, paid by Oykloom (the seller's fees and payout are on the full price).
            offer: o.extra?.offer?.amount > 0 ? { title: o.extra.offer.title || '', code: o.extra.offer.code || null, amount: o.extra.offer.amount } : null,
            paid_by_buyer: o.final_amount,
            refund: o.refund || 0,
        },
        fees: o.fees || null,
        payment: o.extra?.payment || null,
        items: lines.map((l) => ({
            _id: l._id,
            name: l.product_instance?.name || l.sku,
            image: l.product_instance?.image || null,
            sku: l.sku,
            qty: l.qty,
            price: l.base_price,
            total: l.total,
            fees: l.fees || null,
        })),
        customer: customer ? { name: customer.name, phone: customer.phone, email: customer.email || null, address: customer.address, pincode: customer.pincode } : null,
        seller: sid ? { id: sid, name: seller?.name || null, phone: seller?.phone || null, business_name: business?.business_name || null, address: business?.business_address || null, pincode: business?.pincode || null } : null,
        delivery,
        tracking: o.tracking?.tracking_id ? o.tracking : null,
        cancellation: o.cancellation?.at ? o.cancellation : null,
        reject_reason: o.extra?.reject_reason || null,
        return_request: returnRequestView(o, { staff: true }),
        stock: { reserved: Boolean(o.stock?.reserved), released_at: o.stock?.released_at || null },
        charges: charges.map((c) => ({ kind: c.kind, amount: c.amount, gst: c.gst, total: c.total, reason: c.reason || null, at: c.createdAt, billed: Boolean(c.billed_payment_id) })),
        payout: payment ? { status: payment.payout_status, date: payment.payment_date, net: payment.net_amount, reference: payment.transaction_id || null } : null,
        can_cancel: canTransition(o.status, 'cancelled'),
        timeline,
    };
}

/** Staff cancel an order: stock goes back, an online payment is refunded; the seller is charged only if staff say it was their fault. */
export async function adminCancel(idOrNumber, { reason, chargeSeller = false } = {}, staffId = null) {
    const text = String(reason || '').trim();
    if (text.length < 3) throw new ReportError(400, 'Write the reason for the cancellation (the buyer and seller see it).');
    if (text.length > 300) throw new ReportError(400, 'Keep the reason under 300 characters.');
    const order = await findOrder(idOrNumber);
    if (!order) throw new ReportError(404, 'Order not found');
    if (!canTransition(order.status, 'cancelled')) {
        throw new ReportError(409, `An order that is “${order.status.replace(/_/g, ' ')}” can no longer be cancelled.`);
    }
    const r = await changeOrderStatus(order, 'cancelled', {
        by: 'admin',
        reason: text,
        chargeSeller: Boolean(chargeSeller),
        set: { 'extra.cancelled_by_staff': staffId ? String(staffId) : true },
    });
    if (!r.ok) throw new ReportError(409, r.error);
    return orderDetail(order._id);
}

/** How a seller is doing over the last `days` days. */
export async function sellerPerformance(sellerId, { days = 30 } = {}) {
    if (!mongoose.isValidObjectId(sellerId)) throw new ReportError(400, 'Invalid seller');
    const span = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
    const since = new Date(Date.now() - span * DAY);
    const sid = new mongoose.Types.ObjectId(String(sellerId));
    const n = (path) => ({ $ifNull: [path, 0] });
    const sumIf = (cond, value) => ({ $sum: { $cond: [cond, value, 0] } });
    const isClosed = { $in: ['$status', CLOSED] };
    const isLive = { $not: [isClosed] };

    const [orders, charges, ads, pending, skus, user] = await Promise.all([
        Order.aggregate([
            { $match: { seller_id: sid, createdAt: { $gte: since } } },
            {
                $group: {
                    _id: null,
                    orders: { $sum: 1 },
                    delivered: sumIf({ $in: ['$status', DELIVERED] }, 1),
                    seller_cancelled: sumIf({ $and: [isClosed, { $eq: ['$cancellation.by', 'seller'] }] }, 1),
                    auto_cancelled: sumIf({ $and: [isClosed, { $eq: ['$cancellation.by', 'system'] }] }, 1),
                    rejected: sumIf({ $eq: ['$status', 'rejected'] }, 1),
                    dispatched: sumIf({ $gt: [{ $ifNull: ['$dispatched_at', null] }, null] }, 1),
                    late: sumIf({ $and: [{ $gt: [{ $ifNull: ['$dispatched_at', null] }, null] }, { $gt: [{ $ifNull: ['$dispatch_by', null] }, null] }, { $gt: ['$dispatched_at', '$dispatch_by'] }] }, 1),
                    returns: sumIf({ $in: ['$status', RETURNS] }, 1),
                    gmv: sumIf(isLive, { $ifNull: ['$fees.gross', n('$sub_total_amount')] }),
                    fees: sumIf(isLive, n('$fees.fees')),
                    net: sumIf(isLive, n('$fees.net')),
                },
            },
        ]),
        SellerCharge.aggregate([
            { $match: { seller_id: sid, createdAt: { $gte: since } } },
            { $group: { _id: '$kind', count: { $sum: 1 }, total: { $sum: '$total' } } },
        ]),
        AdClick.aggregate([
            { $match: { seller_id: sid, createdAt: { $gte: since } } },
            { $group: { _id: null, clicks: { $sum: 1 }, cost: { $sum: n('$charge') } } },
        ]),
        SellerPayment.aggregate([
            { $match: { seller_id: sid, payout_status: { $in: ['pending', 'processing'] } } },
            { $group: { _id: null, count: { $sum: 1 }, net: { $sum: n('$net_amount') } } },
        ]),
        ProductSellerSku.find({ seller_id: sid, deleted_at: null }).select('product').lean(),
        User.findById(sid).select('payout_hold').lean(),
    ]);
    if (!user) throw new ReportError(404, 'Seller not found');

    const productStatus = await Product.aggregate([
        { $match: { _id: { $in: skus.map((s) => s.product) }, deleted_at: null } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
    ]);

    const o = orders[0] || {};
    const pct = (part, whole) => (whole > 0 ? round2((part / whole) * 100) : 0);
    const decided = (o.orders || 0);
    return {
        days: span,
        orders: {
            total: o.orders || 0,
            delivered: o.delivered || 0,
            seller_cancelled: o.seller_cancelled || 0,
            auto_cancelled: o.auto_cancelled || 0,
            rejected: o.rejected || 0,
            late: o.late || 0,
            returns: o.returns || 0,
        },
        rates: {
            cancellation: pct((o.seller_cancelled || 0) + (o.auto_cancelled || 0) + (o.rejected || 0), decided),
            late_dispatch: pct(o.late || 0, o.dispatched || 0),
            returns: pct(o.returns || 0, o.delivered || 0),
        },
        money: {
            gmv: round2(o.gmv || 0),
            fees: round2(o.fees || 0),
            net: round2(o.net || 0),
            charges: round2(charges.reduce((t, c) => t + c.total, 0)),
            ads: round2(ads[0]?.cost || 0),
            ad_clicks: ads[0]?.clicks || 0,
            payouts_pending: round2(pending[0]?.net || 0),
        },
        charges: charges.map((c) => ({ kind: c._id, count: c.count, total: round2(c.total) })),
        products: Object.fromEntries(productStatus.map((x) => [x._id, x.n])),
        payout_hold: user.payout_hold?.on ? user.payout_hold : null,
    };
}
