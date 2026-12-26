import mongoose from 'mongoose';
import { autoRule, createAutoNotices, indianDay, indianHour, indianTime } from '@oykloom/events';
import { bus } from '../events/bus.js';
import Order from '../models/orders/order.js';
import Product from '../models/products/product.js';
import ProductCombination from '../models/products/productCombination.js';
import ProductMeta from '../models/products/productMeta.js';
import ProductSellerSKU from '../models/products/productSellerSku.js';
import Titles from '../models/products/productDescription.js';
import ShopOffer from '../models/shops/shopOffer.js';
import { NOT_ACCEPTED, PRE_DISPATCH } from './orders/orderRules.js';

/**
 * Reminders for shops that send themselves (owner, 23 Dec 2026): orders not accepted, not packed in time,
 * returns not answered, stock running out, the day in one message. When, whether and in which words is
 * staff's choice (Admin ▸ Notifications, packages/events/src/notify.js). Runs in the minute loop of
 * orders/slaScheduler.js; nothing is sent twice (autoNotices.js).
 */
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MANY = 5000;
const STOCK_HOUR = 10; // when the stock message goes out (Indian time)
export const notices = createAutoNotices(mongoose.connection, { bus });

const inr = (n) => `₹${(Number(n) || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const short = (s) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > 40 ? `${t.slice(0, 39).trim()}…` : t; };
const about = (o, screen) => ({ order_id: String(o._id), order_number: o.order_number, screen });

async function ordersNotAccepted(r, now) {
    const due = await Order.find({
        status: { $in: NOT_ACCEPTED },
        createdAt: { $gte: new Date(now - 3 * DAY), $lte: new Date(now - r.after_minutes * MIN) },
        // Not accepted within minutes, these go to the next shop by themselves (rejectUnacceptedShared).
        $nor: [{ 'routing.shared': true, 'routing.accept_by': { $ne: null } }],
    }, { order_number: 1, seller_id: 1, createdAt: 1, final_amount: 1 }).limit(MANY).lean();
    return due.map((o) => ({ user: o.seller_id, key: o.order_number, vars: { order: o.order_number, minutes: Math.floor((now - o.createdAt) / MIN), amount: inr(o.final_amount) }, data: about(o, 'orders') }));
}

async function ordersToPack(r, now) {
    const due = await Order.find({ status: 'processing', dispatch_by: { $gt: now, $lte: new Date(+now + r.before_minutes * MIN) } }, { order_number: 1, seller_id: 1, dispatch_by: 1 }).limit(MANY).lean();
    return due.map((o) => ({ user: o.seller_id, key: o.order_number, vars: { order: o.order_number, ship_by: indianTime(o.dispatch_by) }, data: about(o, 'orders') }));
}

async function returnsNotAnswered(r, now) {
    const asked = 'extra.return_request.requested_at';
    const due = await Order.find({ status: 'return_requested', [asked]: { $gte: new Date(now - 30 * DAY), $lte: new Date(now - r.after_hours * HOUR) }, 'extra.return_request.review': null }, { order_number: 1, seller_id: 1 }).limit(MANY).lean();
    return due.map((o) => ({ user: o.seller_id, key: o.order_number, vars: { order: o.order_number }, data: about(o, 'returns') }));
}

/** What sold down to the last pieces since yesterday, one message per shop. */
async function stockRunningOut(r, now) {
    const low = { stock: { $gte: Math.min(1, r.at_most), $lte: r.at_most }, updatedAt: { $gte: new Date(now - DAY - HOUR) } };
    const [offers, options, metas] = await Promise.all([
        ShopOffer.find({ ...low, active: true, price: { $gt: 0 } }, { seller_id: 1, product_id: 1 }).limit(MANY).lean(),
        ProductCombination.find(low, { product_id: 1 }).limit(MANY).lean(),
        ProductMeta.find(low, { product_id: 1 }).limit(MANY).lean(),
    ]);
    // An item with options is counted by its options, a shared item by the shop's own offer.
    const metaIds = metas.map((m) => m.product_id);
    const counted = new Set(await ProductCombination.distinct('product_id', { product_id: { $in: metaIds } }));
    const own = [...new Set([...options.map((o) => o.product_id), ...metaIds.filter((id) => !counted.has(id))])];
    const live = new Map((await Product.find({ product_id: { $in: [...own, ...offers.map((o) => o.product_id)] }, status: 'published', deleted_at: null }, { product_id: 1, catalog: 1 }).lean()).map((p) => [p.product_id, p]));
    const [links, titles] = await Promise.all([
        ProductSellerSKU.find({ product_id: { $in: own } }, { seller_id: 1, product_id: 1 }).lean(),
        Titles.find({ product_id: { $in: [...live.keys()] } }, { product_id: 1, title: 1, language: 1 }).lean(),
    ]);
    const name = new Map(titles.sort((a, b) => (a.language === 'en') - (b.language === 'en')).map((t) => [t.product_id, t.title]));
    const shops = new Map(); // seller → product ids
    const add = (seller, id) => shops.set(String(seller), (shops.get(String(seller)) || new Set()).add(id));
    for (const l of links) if (live.has(l.product_id) && live.get(l.product_id).catalog !== 'shared') add(l.seller_id, l.product_id);
    for (const o of offers) if (live.has(o.product_id)) add(o.seller_id, o.product_id);
    return [...shops].map(([user, ids]) => {
        const [first] = ids;
        return { user, key: indianDay(+now), vars: { product: short(name.get(first) || 'an item'), more: ids.size > 1 ? ` and ${ids.size - 1} more` : '', count: ids.size }, data: { screen: 'stock' } };
    });
}

/** Orders and sales since midnight, for the shops that had any. */
async function theDay(r, now) {
    const midnight = new Date(`${indianDay(+now)}T00:00:00+05:30`);
    const real = { status: { $nin: ['cancelled', 'rejected'] } };
    const rows = await Order.aggregate([{ $match: { ...real, createdAt: { $gte: midnight, $lte: now } } }, { $group: { _id: '$seller_id', orders: { $sum: 1 }, sales: { $sum: '$final_amount' } } }]);
    const open = new Map((await Order.aggregate([{ $match: { seller_id: { $in: rows.map((x) => x._id) }, status: { $in: PRE_DISPATCH } } }, { $group: { _id: '$seller_id', n: { $sum: 1 } } }])).map((x) => [String(x._id), x.n]));
    return rows.map((x) => ({ user: x._id, key: indianDay(+now), vars: { orders: x.orders, sales: inr(x.sales), waiting: open.get(String(x._id)) || 0 }, data: { screen: 'orders' } }));
}

/** at: once a day from this hour on; without it, every time. */
const JOBS = {
    order_waiting: { find: ordersNotAccepted },
    ship_soon: { find: ordersToPack },
    return_waiting: { find: returnsNotAnswered },
    low_stock: { find: stockRunningOut, at: () => STOCK_HOUR },
    daily_summary: { find: theDay, at: (r) => r.at_hour },
};

/** → messages sent now. */
export async function runShopNotices({ now = new Date() } = {}) {
    let sent = 0;
    for (const [rule, job] of Object.entries(JOBS)) {
        const r = autoRule(rule);
        if (!r?.on) continue;
        if (job.at && !(indianHour(+now) >= job.at(r) && await notices.claim(rule, indianDay(+now)))) continue;
        for (const m of await job.find(r, now)) if (await notices.send({ rule, ...m, user: String(m.user), now })) sent += 1;
    }
    return sent;
}
