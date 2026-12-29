// complaint.filed (buyer-service) → the staff queue. Idempotent: one row per reference.
import Complaint from '../models/support/complaint.js';
import Order from '../models/orders/order.js';
import SellerBusinessDetails from '../models/users/sellerBusinessDetails.js';
import { COMPLAINT_CATEGORIES, TICKET_PHOTOS, complaintClocks, isCafeOrder } from '@oykloom/events';

const clip = (v, n) => (v == null ? null : String(v).slice(0, n));

/** The buyer's photos: only links of our own API. */
const links = (list) => { const ok = (Array.isArray(list) ? list : []).filter((u) => /^\/v1\/shop\/return-photos\/[a-f0-9]{48}$/.test(u)).slice(0, TICKET_PHOTOS); return ok.length ? ok : undefined; };

export async function storeComplaint(event) {
    const d = event.data || {};
    if (!d.reference) return;
    const filedAt = new Date(d.filed_at || event.occurredAt || Date.now());
    const clocks = complaintClocks(filedAt);
    let sellerId = null;
    let order = d.order || undefined;
    if (d.order_number && !isCafeOrder(d.order_number)) {
        const o = await Order.findOne({ order_number: d.order_number }, { seller_id: 1 }).lean();
        sellerId = o?.seller_id || null;
        const shop = sellerId && await SellerBusinessDetails.findOne({ seller_id: sellerId }, { business_name: 1 }).lean();
        if (order && shop?.business_name) order = { ...order, seller: shop.business_name };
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
                order,
                photos: links(d.photos),
                seller_id: sellerId,
                category: COMPLAINT_CATEGORIES[d.category] ? d.category : 'other',
                subject: clip(d.subject, 120) || '(no subject)',
                details: clip(d.details, 4000) || '',
                status: 'open',
                filed_at: filedAt,
                ack_due: d.ack_due ? new Date(d.ack_due) : clocks.ack_due,
                resolve_due: d.resolve_due ? new Date(d.resolve_due) : clocks.resolve_due,
                notes: [{ from: 'buyer', text: clip(d.details, 4000) || '', photos: links(d.photos), internal: false, at: filedAt }],
                history: [{ at: filedAt, by_name: clip(d.customer_name, 120) || 'Buyer', text: 'Opened the ticket' }],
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
        { $push: { notes: { from: 'buyer', text: clip(d.text, 4000), photos: links(d.photos), internal: false, at, event_id: String(d.message_id) } } },
    );
}
