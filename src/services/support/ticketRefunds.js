import { EVENTS, isCafeOrder, round2 } from '@oykloom/events';
import Complaint from '../../models/support/complaint.js';
import Order from '../../models/orders/order.js';
import Refund from '../../models/orders/refund.js';
import SellerCharge from '../../models/earn/sellerCharge.js';
import { bus } from '../../events/bus.js';

/*
 * Money back from a ticket (Admin ▸ Complaints, 28 Dec 2026).
 *
 * A shopping order: staff ask here, buyer-service (which owns its refunds) starts it (refund.asked) and answers
 * with refund.updated, or refund.refused when it can't. A café order's money goes back through Café orders
 * (cafe-service owns that). Either way the refund is written into the order's ticket once it exists, so the
 * buyer reads it there, and it can never be asked twice while an answer is out.
 */
const KIND = 'ticket_refund';
export const TICKET_REFUND_REASONS = Object.freeze({
    missing_item: 'Something was missing',
    wrong_item: 'The wrong item came',
    damaged: 'It was damaged',
    late: 'It came very late',
    not_received: 'It did not arrive',
    goodwill: 'We are sorry for the trouble',
});
const HANDED_OVER = ['delivered', 'return_requested', 'return_in_process', 'return_rejected', 'returned', 'refunded'];
const UPI_ID = /^[a-z0-9._-]{2,}@[a-z][a-z0-9.]+$/i;
const rupees = (n) => `₹${Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });

const paidOnline = (o) => { const p = o.extra?.payment || {}; return p.method === 'payu' || p.method === 'balance' || Boolean(p.door || p.cod_paid); };

/** The order's money as a ticket shows it: its refunds, and for a shopping order what can still go back. */
export async function ticketMoney(c) {
    if (!c.order_number) return null;
    const list = await Refund.find({ order_number: c.order_number }).sort({ initiated_at: 1 }).lean();
    const refunds = list.map((r) => ({ key: r.key, amount: r.amount, status: r.status, reason: r.reason, gateway: r.gateway, upi: r.method?.startsWith('upi:') ? r.method.slice(4) : null, at: r.initiated_at, processed_at: r.processed_at || null, error: r.error || null }));
    if (isCafeOrder(c.order_number)) return { cafe: true, refunds };
    const o = await Order.findOne({ order_number: c.order_number }, { status: 1, final_amount: 1, extra: 1 }).lean();
    if (!o) return { refunds, left: 0, can: false };
    const out = (c.asked || []).filter((a) => a.state === 'asked');
    const left = Math.max(0, round2((o.final_amount || 0) - list.reduce((t, r) => t + (r.amount || 0), 0) - out.reduce((t, a) => t + a.amount, 0)));
    return { refunds, status: o.status, left, can: HANDED_OVER.includes(o.status) && left > 0 && !out.length, waiting: out.length > 0, cash: !paidOnline(o) };
}

/** { amount, reason, note?, seller_pays?, upi? } → the ticket as saved. */
export async function giveBack(c, { amount, reason, note = '', seller_pays: sellerPays = false, upi = '' } = {}, staff) {
    if (!c.order_number) throw fail('This ticket is not about an order.', 409);
    if (isCafeOrder(c.order_number)) throw fail('Give the money of a café order back in Café orders.', 409);
    const m = await ticketMoney(c);
    if (m.waiting) throw fail('A refund from this ticket has just been asked for. Wait a moment and open it again.', 409);
    if (!HANDED_OVER.includes(m.status)) throw fail('This order is still going on, or was cancelled. Cancel it in Orders instead.', 409);
    if (!m.left) throw fail('Everything the buyer paid is already going back.', 409);
    if (!Object.hasOwn(TICKET_REFUND_REASONS, String(reason))) throw fail('Choose why the money goes back.');
    const value = round2(Number(amount));
    if (!(value > 0)) throw fail('Enter the amount to give back.');
    if (value > m.left) throw fail(`At most ${rupees(m.left)} can go back.`);
    const upiId = m.cash ? String(upi || '').trim() : null;
    if (m.cash && !UPI_ID.test(upiId)) throw fail('It was paid in cash: ask the buyer for their UPI ID (like name@bank) and enter it.');
    if (sellerPays) {
        if (!c.seller_id) throw fail('The seller of this order is not known.', 409);
        if (await SellerCharge.exists({ order_number: c.order_number, kind: KIND })) throw fail('The seller already paid for one refund of this order. Oykloom pays this one.', 409);
    }
    const key = `ticket:${c.reference}:${(c.asked?.length || 0) + 1}`;
    const why = [TICKET_REFUND_REASONS[reason], String(note || '').trim().slice(0, 200)].filter(Boolean).join('. ');
    const at = new Date();
    const saved = await Complaint.findOneAndUpdate(
        { _id: c._id, ...(c.asked?.length ? { asked: { $size: c.asked.length } } : { 'asked.0': { $exists: false } }) },
        { $push: {
            asked: { key, amount: value, reason, seller_pays: Boolean(sellerPays), by_name: staff.name, at, state: 'asked' },
            history: { at, by_name: staff.name, text: `Asked for ${rupees(value)} back to the buyer (${TICKET_REFUND_REASONS[reason]}), paid by ${sellerPays ? 'the seller' : 'Oykloom'}` },
        } },
        { new: true },
    ).lean();
    if (!saved) throw fail('This ticket just changed. Open it again.', 409);
    await bus.publish(EVENTS.REFUND_ASKED, c.order_number, { order_number: c.order_number, key, amount: value, note: why, upi: upiId, by_name: staff.name, at: at.toISOString() });
    return saved;
}

/** The part of a refund's key that names it: the rest of a payment made partly from the balance is the same refund. */
const base = (key) => String(key || '').replace(/:rest$/, '');

/** refund.updated: a refund of an order with a ticket goes into its chat, once; the seller is charged when it bears it. */
export async function noteRefund(event) {
    const d = event.data || {};
    if (!d.order_number || !d.key || !(d.amount > 0)) return;
    const key = base(d.key);
    if (/^ticket:/.test(key)) {
        const ticket = await Complaint.findOneAndUpdate({ asked: { $elemMatch: { key, state: 'asked' } } }, { $set: { 'asked.$.state': 'started' } }, { new: true }).lean()
            || await Complaint.findOne({ 'asked.key': key }).lean();
        const asked = ticket?.asked.find((a) => a.key === key);
        if (asked?.seller_pays && ticket.seller_id) await chargeSeller(ticket, asked);
    }
    if (!d.buyer_text) return;
    const at = new Date(d.initiated_at || d.at || Date.now());
    const eventId = `refund:${d.order_number}:${d.key}`;
    const ticket = await Complaint.findOneAndUpdate(
        { order_number: d.order_number, status: { $ne: 'closed' }, 'notes.event_id': { $ne: eventId } },
        { $push: { notes: { from: 'staff', by_name: 'Oykloom', text: d.buyer_text, internal: false, at, event_id: eventId }, history: { at, by_name: 'Oykloom', text: `${rupees(d.amount)} started on its way back to the buyer` } } },
        { new: true, sort: { filed_at: -1 } },
    ).lean();
    if (!ticket) return;
    // quiet: the buyer's phone already said it with the refund itself.
    await bus.publish(EVENTS.COMPLAINT_UPDATED, ticket.reference, { reference: ticket.reference, customer_id: ticket.customer_id || null, status: ticket.status, message: d.buyer_text, quiet: true, at: at.toISOString() });
}

/** What the seller bears comes off its next payout, like its other charges. No GST: it is the buyer's money, not a fee. */
async function chargeSeller(ticket, asked) {
    const o = await Order.findOne({ order_number: ticket.order_number }, { _id: 1, order_number: 1, final_amount: 1 }).lean();
    if (!o) return;
    try {
        await SellerCharge.create({ seller_id: ticket.seller_id, order_id: o._id, order_number: o.order_number, kind: KIND, order_value: o.final_amount || 0, rate: 0, amount: asked.amount, gst: 0, total: asked.amount, reason: `Money back to the buyer (${TICKET_REFUND_REASONS[asked.reason]}), ticket ${ticket.reference}` });
    } catch (err) {
        if (err?.code !== 11000) throw err; // charged already
    }
}

/** refund.refused: the ask was not possible; staff read why. */
export async function noteRefused(event) {
    const d = event.data || {};
    const message = String(d.message || 'It could not be given back.').slice(0, 200);
    await Complaint.updateOne(
        { asked: { $elemMatch: { key: String(d.key || ''), state: 'asked' } } },
        { $set: { 'asked.$.state': 'refused', 'asked.$.message': message }, $push: { history: { at: new Date(d.at || Date.now()), by_name: 'Oykloom', text: `The money did not go back: ${message}` } } },
    );
}
