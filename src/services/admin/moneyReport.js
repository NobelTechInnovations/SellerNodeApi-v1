import mongoose from 'mongoose';
import { getPolicy, round2, payoutHoldDaysFor } from '@oykloom/events';
import Order from '../../models/orders/order.js';
import SellerCharge from '../../models/earn/sellerCharge.js';
import SellerPayment from '../../models/earn/sellerPayment.js';
import AdClick from '../../models/ads/adClick.js';
import User from '../../models/users/user.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';

/*
 * Admin ▸ Money: what moved through the marketplace in a date range (by the
 * day orders were placed, or with ?basis=delivered the day they were delivered), from the
 * amounts fixed on each order when it was placed (order.fees, extra.fees), the
 * seller charges, the ad clicks and the payouts. Each block says which date
 * it counts by. Dates are Indian days (IST).
 */

const IST = '+05:30';
const DAY = 86400e3;
const CLOSED = ['cancelled', 'rejected', 'failed', 'payment_failed'];
const DELIVERED = ['delivered', 'return_requested', 'return_in_process', 'return_rejected', 'returned', 'refunded'];
const RETURNED = ['returned', 'refunded'];

export class ReportError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const istDay = (d) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Money a seller gives back to a buyer (from a ticket) comes off its payout like a charge, but it is not Oykloom's income.
const FEES_ONLY = { kind: { $ne: 'ticket_refund' } };

/**
 * Which date an order counts by: 'placed' (createdAt, the default) or
 * 'delivered' (delivered_at: only delivered orders, the basis for revenue
 * once goods reach the buyer and for the payout clock).
 */
export function basisOf(query = {}) {
    return query.basis === 'delivered' ? 'delivered' : 'placed';
}
const orderMatch = (basis, between) => (basis === 'delivered'
    ? { delivered_at: between }
    : { createdAt: between });
const orderDate = (basis) => (basis === 'delivered' ? '$delivered_at' : '$createdAt');

/** { from, to } as YYYY-MM-DD (default: the last 30 days) → the range as Dates. */
export function rangeOf({ from, to } = {}) {
    const t = to || istDay(new Date());
    if (!DATE.test(String(t))) throw new ReportError(400, 'Dates look like 2026-12-31');
    const f = from || istDay(new Date(Date.parse(`${t}T00:00:00${IST}`) - 29 * DAY));
    if (!DATE.test(String(f))) throw new ReportError(400, 'Dates look like 2026-12-31');
    const start = new Date(`${f}T00:00:00.000${IST}`);
    const end = new Date(`${t}T23:59:59.999${IST}`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) throw new ReportError(400, 'That is not a real date');
    if (end < start) throw new ReportError(400, '“From” must be on or before “to”');
    if (end - start > 370 * DAY) throw new ReportError(400, 'Choose a range of one year or less');
    return { from: f, to: t, start, end };
}

const n = (path) => ({ $ifNull: [path, 0] });
const sumIf = (cond, value) => ({ $sum: { $cond: [cond, value, 0] } });
const isClosed = { $in: ['$status', CLOSED] };
const isLive = { $not: [isClosed] };
const isDelivered = { $in: ['$status', DELIVERED] };
const gross = { $ifNull: ['$fees.gross', n('$sub_total_amount')] };

// Order money fields, summed over live (not cancelled / rejected / failed) orders.
const ORDER_MONEY = {
    gmv: sumIf(isLive, gross),
    paid_by_buyers: sumIf(isLive, n('$final_amount')),
    buyer_delivery: sumIf(isLive, n('$extra.fees.delivery')),
    buyer_platform: sumIf(isLive, n('$extra.fees.platform')),
    buyer_handling: sumIf(isLive, n('$extra.fees.handling')),
    commission: sumIf(isLive, n('$fees.commission')),
    platform_fee: sumIf(isLive, n('$fees.platform_fee')),
    cgst: sumIf(isLive, n('$fees.cgst')),
    sgst: sumIf(isLive, n('$fees.sgst')),
    igst: sumIf(isLive, n('$fees.igst')),
    seller_fees: sumIf(isLive, n('$fees.fees')),
    seller_net: sumIf(isLive, n('$fees.net')),
};

const rounded = (obj) => Object.fromEntries(Object.entries(obj || {}).map(([k, v]) => [k, typeof v === 'number' ? round2(v) : v]));

export async function moneySummary(query = {}) {
    const r = rangeOf(query);
    const basis = basisOf(query);
    const placed = orderMatch(basis, { $gte: r.start, $lte: r.end });
    const policy = getPolicy();
    const holdSince = new Date(Date.now() - policy.payoutHoldDays * DAY);
    const sameDayHoldSince = new Date(Date.now() - payoutHoldDaysFor('same_day', policy) * DAY);

    const [orders, daily, charges, ads, payouts, waiting] = await Promise.all([
        Order.aggregate([
            { $match: placed },
            {
                $group: {
                    _id: null,
                    placed: { $sum: 1 },
                    delivered: sumIf(isDelivered, 1),
                    cancelled: sumIf(isClosed, 1),
                    returned: sumIf({ $in: ['$status', RETURNED] }, 1),
                    cod: sumIf({ $and: [isLive, { $eq: ['$extra.payment.method', 'cod'] }] }, 1),
                    delivered_value: sumIf(isDelivered, gross),
                    cancelled_value: sumIf(isClosed, gross),
                    returned_value: sumIf({ $in: ['$status', RETURNED] }, { $ifNull: ['$return_request.amount', gross] }), // only what came back
                    ...ORDER_MONEY,
                },
            },
        ]),
        Order.aggregate([
            { $match: placed },
            {
                $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: orderDate(basis), timezone: IST } },
                    orders: { $sum: 1 },
                    gmv: sumIf(isLive, gross),
                    fees: sumIf(isLive, n('$fees.fees')),
                },
            },
            { $sort: { _id: 1 } },
        ]),
        SellerCharge.aggregate([
            { $match: { ...FEES_ONLY, createdAt: { $gte: r.start, $lte: r.end } } },
            { $group: { _id: '$kind', count: { $sum: 1 }, amount: { $sum: '$amount' }, cgst: { $sum: '$cgst' }, sgst: { $sum: '$sgst' }, igst: { $sum: '$igst' }, total: { $sum: '$total' } } },
        ]),
        AdClick.aggregate([
            { $match: { createdAt: { $gte: r.start, $lte: r.end } } },
            {
                $group: {
                    _id: null,
                    clicks: { $sum: 1 },
                    charged: sumIf({ $gt: ['$charge', 0] }, 1),
                    cost: { $sum: n('$charge') },
                    cgst: { $sum: n('$gst.cgst') },
                    sgst: { $sum: n('$gst.sgst') },
                    igst: { $sum: n('$gst.igst') },
                    // charged clicks from before the split was stored
                    unsplit_cost: sumIf({ $and: [{ $gt: ['$charge', 0] }, { $not: [{ $gt: [n('$gst.total'), 0] }] }] }, n('$charge')),
                },
            },
        ]),
        SellerPayment.aggregate([
            { $match: { payment_date: { $gte: r.start, $lte: r.end } } },
            {
                $group: {
                    _id: '$payout_status',
                    count: { $sum: 1 },
                    net: { $sum: n('$net_amount') },
                    sales: { $sum: n('$order_amount') },
                    fees: { $sum: n('$marketplace_fees') },
                    gst_on_fees: { $sum: n('$gst.total') },
                    ads: { $sum: n('$ads_cost') },
                    ads_gst: { $sum: n('$ads_gst') },
                    charges: { $sum: n('$charges') },
                },
            },
        ]),
        // Delivered sales still inside the payout wait (not range-bound: what is owed soon).
        Order.aggregate([
            { $match: { status: 'delivered', $or: [
                { delivery_type: 'standard', delivered_at: { $gte: holdSince } },
                { delivery_type: { $ne: 'standard' }, delivered_at: { $gte: sameDayHoldSince } },
            ] } },
            { $group: { _id: null, orders: { $sum: 1 }, net: { $sum: n('$fees.net') } } },
        ]),
    ]);

    const o = rounded(orders[0] || {});
    const chargeRows = charges.map((c) => rounded({ kind: c._id, ...c, _id: undefined }));
    const sumOf = (rows, k) => round2(rows.reduce((t, x) => t + (x[k] || 0), 0));
    const payoutBy = Object.fromEntries(payouts.map((p) => [p._id || 'pending', rounded({ ...p, _id: undefined })]));
    const a = rounded(ads[0] || {});
    const gstOnFees = round2((o.cgst || 0) + (o.sgst || 0) + (o.igst || 0));

    return {
        range: { from: r.from, to: r.to },
        basis,
        basis_note: basis === 'delivered'
            ? 'Orders and daily figures count by the day they were delivered (only delivered orders). Charges, ads and payouts count by their own dates.'
            : 'Orders and daily figures count by the day they were placed. Charges, ads and payouts count by their own dates.',
        gst_state: { code: policy.gstStateCode, name: policy.gstStateName },
        payout_hold_days: policy.payoutHoldDays,
        same_day_payout_hold_days: payoutHoldDaysFor('same_day', policy),
        orders: {
            placed: o.placed || 0,
            delivered: o.delivered || 0,
            cancelled: o.cancelled || 0,
            returned: o.returned || 0,
            cod: o.cod || 0,
            gmv: o.gmv || 0,
            delivered_value: o.delivered_value || 0,
            cancelled_value: o.cancelled_value || 0,
            returned_value: o.returned_value || 0,
            average: o.placed - (o.cancelled || 0) > 0 ? round2(o.gmv / (o.placed - o.cancelled)) : 0,
            paid_by_buyers: o.paid_by_buyers || 0,
        },
        buyer_fees: {
            delivery: o.buyer_delivery || 0,
            platform: o.buyer_platform || 0,
            handling: o.buyer_handling || 0,
            total: round2((o.buyer_delivery || 0) + (o.buyer_platform || 0) + (o.buyer_handling || 0)),
        },
        seller_fees: {
            commission: o.commission || 0,
            platform_fee: o.platform_fee || 0,
            gst: { cgst: o.cgst || 0, sgst: o.sgst || 0, igst: o.igst || 0, total: gstOnFees },
            total: o.seller_fees || 0,
            sellers_receive: o.seller_net || 0,
        },
        charges: {
            rows: chargeRows,
            amount: sumOf(chargeRows, 'amount'),
            gst: { cgst: sumOf(chargeRows, 'cgst'), sgst: sumOf(chargeRows, 'sgst'), igst: sumOf(chargeRows, 'igst') },
            total: sumOf(chargeRows, 'total'),
        },
        ads: {
            clicks: a.clicks || 0,
            charged_clicks: a.charged || 0,
            cost: a.cost || 0,
            gst: { cgst: a.cgst || 0, sgst: a.sgst || 0, igst: a.igst || 0, total: round2((a.cgst || 0) + (a.sgst || 0) + (a.igst || 0)) },
            unsplit_cost: a.unsplit_cost || 0,
        },
        payouts: {
            completed: payoutBy.completed || null,
            pending: payoutBy.pending || null,
            processing: payoutBy.processing || null,
            failed: payoutBy.failed || null,
            waiting: rounded(waiting[0] ? { orders: waiting[0].orders, net: waiting[0].net } : { orders: 0, net: 0 }),
        },
        daily: daily.map((d) => rounded({ date: d._id, orders: d.orders, gmv: d.gmv, fees: d.fees })),
    };
}

/** One row per seller: sales, Oykloom's fees with the GST split, charges, ads and payouts (for GST invoices and reconciliation). */
export async function moneyBySeller(query = {}) {
    const r = rangeOf(query);
    const basis = basisOf(query);
    const between = { $gte: r.start, $lte: r.end };
    const [orders, charges, ads, payouts] = await Promise.all([
        Order.aggregate([
            { $match: { ...orderMatch(basis, between), seller_id: { $ne: null } } },
            {
                $group: {
                    _id: '$seller_id',
                    orders: { $sum: 1 },
                    cancelled: sumIf(isClosed, 1),
                    intra: { $max: { $cond: ['$fees.gst_intra', 1, 0] } },
                    ...ORDER_MONEY,
                },
            },
        ]),
        SellerCharge.aggregate([
            { $match: { ...FEES_ONLY, createdAt: between } },
            { $group: { _id: '$seller_id', amount: { $sum: '$amount' }, cgst: { $sum: '$cgst' }, sgst: { $sum: '$sgst' }, igst: { $sum: '$igst' }, total: { $sum: '$total' } } },
        ]),
        AdClick.aggregate([
            { $match: { createdAt: between } },
            { $group: { _id: '$seller_id', clicks: { $sum: 1 }, cost: { $sum: n('$charge') }, cgst: { $sum: n('$gst.cgst') }, sgst: { $sum: n('$gst.sgst') }, igst: { $sum: n('$gst.igst') } } },
        ]),
        SellerPayment.aggregate([
            { $match: { payment_date: between } },
            { $group: { _id: '$seller_id', paid: sumIf({ $eq: ['$payout_status', 'completed'] }, n('$net_amount')), pending: sumIf({ $in: ['$payout_status', ['pending', 'processing']] }, n('$net_amount')) } },
        ]),
    ]);

    const ids = [...new Set([...orders, ...charges, ...ads, ...payouts].map((x) => String(x._id)).filter((id) => mongoose.isValidObjectId(id)))];
    const [users, businesses] = await Promise.all([
        User.find({ _id: { $in: ids } }).select('name phone').lean(),
        SellerBusinessDetails.find({ seller_id: { $in: ids } }).select('seller_id business_name pincode business_identity_type business_identity_number').lean(),
    ]);
    const userOf = new Map(users.map((u) => [String(u._id), u]));
    const bizOf = new Map(businesses.map((b) => [String(b.seller_id), b]));
    const by = (rows) => new Map(rows.map((x) => [String(x._id), x]));
    const [o, c, a, p] = [by(orders), by(charges), by(ads), by(payouts)];

    const rows = ids.map((id) => {
        const ord = o.get(id) || {};
        const ch = c.get(id) || {};
        const ad = a.get(id) || {};
        const pay = p.get(id) || {};
        const biz = bizOf.get(id) || {};
        const type = String(biz.business_identity_type || '').toLowerCase();
        return rounded({
            seller_id: id,
            name: biz.business_name || userOf.get(id)?.name || null,
            phone: userOf.get(id)?.phone || null,
            gstin: type.includes('gst') ? biz.business_identity_number || null : null,
            pan: type.includes('pan') ? biz.business_identity_number || null : null,
            gst_type: ord.intra === 1 ? 'CGST + SGST' : ord.orders ? 'IGST' : null,
            orders: ord.orders || 0,
            cancelled: ord.cancelled || 0,
            gmv: ord.gmv || 0,
            commission: ord.commission || 0,
            platform_fee: ord.platform_fee || 0,
            cgst: (ord.cgst || 0) + (ch.cgst || 0) + (ad.cgst || 0),
            sgst: (ord.sgst || 0) + (ch.sgst || 0) + (ad.sgst || 0),
            igst: (ord.igst || 0) + (ch.igst || 0) + (ad.igst || 0),
            charges: ch.amount || 0,
            ad_clicks: ad.clicks || 0,
            ads: ad.cost || 0,
            ads_gst: (ad.cgst || 0) + (ad.sgst || 0) + (ad.igst || 0),
            fees_total: (ord.seller_fees || 0) + (ch.total || 0) + (ad.cost || 0) + (ad.cgst || 0) + (ad.sgst || 0) + (ad.igst || 0),
            payouts_paid: pay.paid || 0,
            payouts_pending: pay.pending || 0,
        });
    });
    rows.sort((x, y) => y.gmv - x.gmv || y.fees_total - x.fees_total);
    return { range: { from: r.from, to: r.to }, basis, rows };
}
