// complaint.filed (buyer-service) → the staff queue. Idempotent: one row per reference.
import Complaint from '../models/support/complaint.js';
import Order from '../models/orders/order.js';
import { COMPLAINT_CATEGORIES, complaintClocks } from '@oykloom/events';

const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

export async function storeComplaint(event) {
    const d = event.data || {};
    if (!d.reference) return;
    const filedAt = new Date(d.filed_at || event.occurredAt || Date.now());
    const clocks = complaintClocks(filedAt);
    let sellerId = null;
    if (d.order_number) {
        const o = await Order.findOne({ order_number: d.order_number }, { seller_id: 1 }).lean();
        sellerId = o?.seller_id || null;
    }
    await Complaint.updateOne(
        { reference: String(d.reference) },
        {
            $setOnInsert: {
                reference: String(d.reference),
                customer_id: clip(d.customer_id, 40),
                customer_name: clip(d.customer_name, 120),
                customer_phone: clip(d.customer_phone, 20),
                customer_email: clip(d.customer_email, 120),
                order_number: clip(d.order_number, 40),
                seller_id: sellerId,
                category: COMPLAINT_CATEGORIES[d.category] ? d.category : 'other',
                subject: clip(d.subject, 120) || '(no subject)',
                details: clip(d.details, 4000) || '',
                status: 'open',
                filed_at: filedAt,
                ack_due: d.ack_due ? new Date(d.ack_due) : clocks.ack_due,
                resolve_due: d.resolve_due ? new Date(d.resolve_due) : clocks.resolve_due,
                notes: [{ from: 'buyer', text: clip(d.details, 4000) || '', internal: false, at: filedAt }],
            },
        },
        { upsert: true },
    );
}

// complaint.message (buyer-service): the buyer replied in the chat. Idempotent by message id.
export async function storeComplaintMessage(event) {
    const d = event.data || {};
    if (!d.reference || !d.message_id || !d.text) return;
    const at = new Date(d.at || event.occurredAt || Date.now());
    await Complaint.updateOne(
        { reference: String(d.reference), 'notes.event_id': { $ne: String(d.message_id) } },
        { $push: { notes: { from: 'buyer', text: clip(d.text, 4000), internal: false, at, event_id: String(d.message_id) } } },
    );
}
