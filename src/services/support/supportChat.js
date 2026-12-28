import mongoose from 'mongoose';
import { createSupportChat, createSupportInbox } from '@oykloom/events';
import { bus } from '../../events/bus.js';
import Order from '../../models/orders/order.js';

const db = { collection: (n) => mongoose.connection.db.collection(n) };

/** Support chat in the seller panel (packages/events supportChat.js): the AI first, then a person. */
export const sellerSupport = createSupportChat({ db, app: 'seller', bus });

/** Admin ▸ Support chats: every chat handed to a person, from every app. */
export const supportInbox = createSupportInbox({ db, bus });

/** Both sides run here: the inbox takes the apps' events, the seller panel's chats take staff answers. */
export const supportHandlers = (() => {
    const out = { ...supportInbox.handlers };
    for (const [type, fn] of Object.entries(sellerSupport.handlers)) {
        const before = out[type];
        out[type] = before ? async (e, meta) => { await before(e, meta); await fn(e, meta); } : fn;
    }
    return out;
})();

export const sellerSupportUser = (req) => ({ id: String(req.user._id), name: req.user.name || '', phone: req.user.phone || '' });

/** What the chat may know: the seller's recent orders by status. */
export async function sellerSupportFacts(req) {
    const since = new Date(Date.now() - 30 * 86400e3);
    const rows = await Order.aggregate([
        { $match: { seller_id: req.user._id, createdAt: { $gte: since } } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
        { $sort: { n: -1 } },
    ]);
    const orders = rows.map((r) => `${r.n} ${String(r._id || 'unknown').replace(/_/g, ' ')}`).join(', ');
    return [
        { about: ['order', 'driver', 'payout'], text: orders ? `Your orders of the last 30 days: ${orders}.` : 'You had no orders in the last 30 days.' },
        { about: ['signin'], text: `Your email is ${req.user.email_verified_at ? 'verified' : 'not verified yet'}.` },
    ];
}
