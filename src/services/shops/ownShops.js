import mongoose from 'mongoose';
import { EVENTS, startTimer } from '@oykloom/events';
import { bus } from '../../events/bus.js';
import BuyerAccount from '../../models/customers/buyerAccount.js';
import User from '../../models/users/user.js';

/*
 * Nobody buys from their own shop (31 Dec 2026). A buyer account and a seller account belong together when they have the
 * same mobile number or email (the seller's own or the one of their Google account). Only this service knows both, so it
 * tells the services that sell which shops are a buyer's own (customer.shops_set), and nothing else about the seller.
 * What was told is kept in `buyer_shops`, so only news goes out.
 */
const told = () => mongoose.connection.db.collection('buyer_shops');
const phoneOf = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : null; };
const mailOf = (v) => String(v || '').trim().toLowerCase() || null;
const listed = (values) => [...new Set(values.filter(Boolean))];

/** Compares these buyer accounts ({ _id, phone, email }) with the sellers and tells what changed. → how many */
export async function matchBuyers(buyers, now = new Date()) {
    if (!buyers.length) return 0;
    const phones = listed(buyers.map((b) => phoneOf(b.phone)));
    const mails = listed(buyers.map((b) => mailOf(b.email)));
    const [sellers, before] = await Promise.all([
        phones.length || mails.length ? User.find({ deleted_at: null, $or: [{ phone: { $in: phones } }, { email: { $in: mails } }, { 'google.email': { $in: mails } }] }, { phone: 1, email: 1, 'google.email': 1 }).lean() : [],
        told().find({ _id: { $in: buyers.map((b) => String(b._id)) } }).toArray(),
    ]);
    const known = new Map(before.map((r) => [r._id, r.shops]));
    let news = 0;
    for (const b of buyers) {
        const id = String(b._id);
        const [phone, mail] = [phoneOf(b.phone), mailOf(b.email)];
        const shops = sellers.filter((s) => (phone && s.phone === phone) || (mail && [mailOf(s.email), mailOf(s.google?.email)].includes(mail))).map((s) => String(s._id)).sort();
        if (shops.join() === (known.get(id) || []).join()) continue;
        await bus.publish(EVENTS.CUSTOMER_SHOPS_SET, id, { customer_id: id, shops, at: now });
        await told().updateOne({ _id: id }, { $set: { shops } }, { upsert: true });
        news += 1;
    }
    return news;
}

const AT_ONCE = 500;

/** The same for the buyers of sellers who signed up or changed since then. */
export async function matchSellers({ since }) {
    let news = 0;
    let after = null;
    for (;;) {
        const sellers = await User.find({ updatedAt: { $gte: since }, ...(after ? { _id: { $gt: after } } : {}) }, { phone: 1, email: 1, 'google.email': 1 }).sort({ _id: 1 }).limit(AT_ONCE).lean();
        if (!sellers.length) return news;
        const phones = listed(sellers.map((s) => s.phone));
        const mails = listed(sellers.flatMap((s) => [mailOf(s.email), mailOf(s.google?.email)]));
        const theirs = (await told().find({ shops: { $in: sellers.map((s) => String(s._id)) } }, { projection: { _id: 1 } }).toArray()).map((r) => new mongoose.Types.ObjectId(r._id));
        // the number as buyer-service writes it, with and without the country
        const buyers = await BuyerAccount.find({ $or: [{ _id: { $in: theirs } }, { phone: { $in: phones.flatMap((p) => [p, `91${p}`, `+91${p}`]) } }, { email: { $in: mails } }] }, { phone: 1, email: 1 }).lean();
        news += await matchBuyers(buyers);
        after = sellers.at(-1)._id;
    }
}

/** Every minute: new and changed sellers; the first run looks at all of them. A buyer's own news is looked at when it comes. */
export function startOwnShops({ logger = console } = {}) {
    let since = new Date(0);
    return startTimer(mongoose.connection, 'seller-service:own-shops', async () => {
        const next = new Date(Date.now() - 10_000); // a save under way while this runs
        const n = await matchSellers({ since });
        since = next;
        if (n) logger.log(`[own-shops] ${n} buyer(s) run a shop, or no longer do: told`);
    }, { everyMs: 60_000, firstMs: 5000, logger });
}
