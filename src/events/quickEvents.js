// quick.sale (quick-service) → the shop's money. A repeated or older message changes nothing.
import mongoose from 'mongoose';
import QuickSale from '../models/earn/quickSale.js';

const FIELDS = ['state', 'amount', 'commission', 'gst', 'net', 'back', 'ticket_open', 'paid_at', 'delivered_at', 'tickets_until', 'at'];

export async function storeQuickSale(event) {
    const d = event.data || {};
    if (!d.order_number || !mongoose.isValidObjectId(d.seller_id) || !Number.isFinite(d.v)) return;
    try {
        const r = await QuickSale.findOneAndUpdate(
            { order_number: d.order_number, v: { $lt: d.v } },
            { $set: { v: d.v, seller_id: d.seller_id, ...Object.fromEntries(FIELDS.map((f) => [f, d[f] ?? null])) } },
            { upsert: true },
        ).lean();
        if (r?.payment_id && r.net !== d.net) console.warn(`[quick-sales] ${d.order_number} changed from ₹${r.net} to ₹${d.net} after it was in a payout`);
    } catch (err) {
        if (err?.code !== 11000) throw err; // we already have this one, or a newer one
    }
}
