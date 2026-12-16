// refund.updated (buyer-service) → Admin ▸ Refunds. One row per refund; a late or repeated event changes nothing.
import Refund from '../models/orders/refund.js';

const FIELDS = ['order_id', 'seller_id', 'customer_id', 'customer_name', 'order_amount', 'reason', 'amount', 'method', 'gateway',
    'status', 'token', 'request_id', 'bank_ref', 'error', 'paid_by', 'initiated_at', 'expected_by', 'processed_at'];

export async function storeRefund(event) {
    const d = event.data || {};
    if (!d.order_number || !d.key || !d.at) return;
    const at = new Date(d.at);
    try {
        await Refund.updateOne(
            { order_number: d.order_number, key: d.key, at: { $lt: at } },
            { $set: { ...Object.fromEntries(FIELDS.map((f) => [f, d[f] ?? null])), at, decision: null } },
            { upsert: true },
        );
    } catch (err) {
        if (err?.code !== 11000) throw err; // we already have this one, or a newer one
    }
}
