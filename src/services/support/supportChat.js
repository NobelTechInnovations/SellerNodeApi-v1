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

/** What the AI may know: the seller's recent orders by status. */
export async function sellerSupportFacts(req) {
    const since = new Date(Date.now() - 30 * 86400e3);
    const rows = await Order.aggregate([
        { $match: { seller_id: req.user._id, createdAt: { $gte: since } } },
        { $group: { _id: '$status', n: { $sum: 1 } } },
    ]);
    const orders = rows.map((r) => `${r.n} ${r._id || 'unknown'}`).join(', ') || 'none';
    return `- Seller ${req.user.name || ''}, email ${req.user.email_verified_at ? 'verified' : 'not verified'}.\n- Orders in the last 30 days: ${orders}.\n- Written support requests (with a reply by email) are under Support ▸ Queries.`;
}
