/**
 * Tickets for orders in Admin ▸ Complaints (owner, 28 Dec 2026): the order and photos, giving a ticket to a colleague,
 * the history, and money back (by Oykloom or the seller).
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/tickets.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { NODE_ENV: 'test', JWT_SECRET: 'test-secret-only-for-this-test', KAFKA_BROKERS: '127.0.0.1:1' });

const { storeComplaint, storeComplaintMessage } = await import('../events/complaintEvents.js');
const { storeRefund } = await import('../events/refundEvents.js');
const { noteRefund, noteRefused } = await import('../services/support/ticketRefunds.js');
const api = await import('../modules/admin/controllers/complaintController.js');
const { default: routes } = await import('../modules/admin/routes/complaintRoutes.js');
const { default: Admin } = await import('../models/admin/Admin.js');
const { default: Complaint } = await import('../models/support/complaint.js');
const { default: Order } = await import('../models/orders/order.js');
const { default: Refund } = await import('../models/orders/refund.js');
const { default: SellerCharge } = await import('../models/earn/sellerCharge.js');

let mongod; let asha; let ravi; let looker;
const seller = new mongoose.Types.ObjectId();
const outbox = () => mongoose.connection.db.collection('outbox_events');
const sent = async (type) => (await outbox().find({ type }).toArray()).map((d) => JSON.parse(d.payload).data);
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('tickets_admin'));
    await Promise.all([Refund.syncIndexes(), SellerCharge.syncIndexes(), Complaint.syncIndexes()]);
    const staff = async (name, role, active = true) => ({ _id: (await Admin.collection.insertOne({ name, role, active, email: `${name}@x.in`.toLowerCase() })).insertedId, name, role });
    [asha, ravi, looker] = [await staff('Asha', 'admin'), await staff('Ravi', 'manager'), await staff('Lata', 'support')];
    await staff('Gone', 'admin', false);
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => { await Promise.all([Complaint, Order, Refund, SellerCharge].map((m) => m.deleteMany({}))); await outbox().deleteMany({}); });

async function call(fn, { params = {}, query = {}, body = {}, admin = asha } = {}) {
    let status = 200; let payload = null;
    await fn({ params, query, body, admin }, { status(s) { status = s; return this; }, json(b) { payload = b; return this; } });
    return { status, message: payload.message, ...payload.data };
}
const PHOTO = `/v1/shop/return-photos/${'a'.repeat(48)}`;
let n = 0;
async function ticket({ number = `OK-${(n += 1)}`, kind = 'shop', order = {}, ...more } = {}) {
    const reference = `OYC-261228-T${String(n += 1).padStart(5, '2')}`;
    if (kind === 'shop') await Order.collection.insertOne({ order_number: number, seller_id: seller, status: 'delivered', final_amount: 500, extra: { payment: { method: 'payu', status: 'paid' } }, ...order });
    await storeComplaint({ data: {
        reference, customer_id: 'c1', customer_name: 'Buyer', order_number: number, order: { kind, seller: kind === 'cafe' ? 'Chai Point' : '', total: 500, paid_by: 'payu', paid: true, status: 'delivered', items: ['2 × Case'] },
        category: 'missing_item', subject: 'Something is missing', details: 'One of two is missing.', photos: [PHOTO, 'https://evil.test/x.jpg'], filed_at: new Date().toISOString(), ...more,
    } });
    return { reference, number };
}
const get = (reference) => call(api.getComplaint, { params: { reference } });
const change = (reference, body, admin) => call(api.updateComplaint, { params: { reference }, body, admin });
const back = (reference, body, admin) => call(api.refundComplaint, { params: { reference }, body, admin });
const refund = async (number, key, amount, more = {}) => { const at = new Date().toISOString(); const event = { type: 'refund.updated', data: { order_number: number, key, amount, reason: 'complaint', method: 'original', gateway: 'payu', status: 'initiated', initiated_at: at, at, ...more } }; await storeRefund(event); await noteRefund(event); return event; };

test('a ticket shows the order, the buyer’s own photos and who did what; the list finds yours, nobody’s and café ones', async () => {
    const a = await ticket();
    const b = await ticket({ number: 'OYF-77', kind: 'cafe', category: 'food_quality' });
    await storeComplaintMessage({ data: { reference: a.reference, message_id: 'm1', text: 'A photo', photos: [PHOTO] } });
    const { complaint: c, money } = await get(a.reference);
    assert.deepEqual([c.photos, c.order.total, c.notes.at(-1).photos, c.waiting, c.history.map((h) => h.text)], [[PHOTO], 500, [PHOTO], true, ['Opened the ticket']]);
    assert.deepEqual([money.left, money.can, money.cash, String(c.seller_id)], [500, true, false, String(seller)]);
    assert.deepEqual((await get(b.reference)).money, { cafe: true, refunds: [] });

    assert.deepEqual((await call(api.listAgents)).agents.map((x) => x.name), ['Asha', 'Ravi'], 'not who may only look, nor who left');
    assert.equal((await change(a.reference, { assign_to: String(looker._id) })).status, 400);
    assert.equal((await change(a.reference, { assign_to: String(ravi._id), status: 'in_progress' })).complaint.assigned_to.name, 'Ravi');
    assert.deepEqual((await get(a.reference)).complaint.history.slice(1).map((h) => `${h.by_name}: ${h.text}`), ['Asha: Moved it to “In progress”', 'Asha: Gave it to Ravi']);
    const list = async (query, admin) => (await call(api.listComplaints, { query, admin })).complaints.map((x) => x.reference);
    assert.deepEqual([await list({ agent: 'me' }, ravi), await list({ agent: 'none' }), await list({ about: 'cafe' }), await list({ about: 'shop' })], [[a.reference], [b.reference], [b.reference], [a.reference]]);
    assert.equal((await call(api.listComplaints, { admin: ravi })).summary.mine, 1);
    await change(a.reference, { assign_to: null });
    assert.equal((await get(a.reference)).complaint.assigned_to, null);
    assert.equal((await sent('complaint.updated')).length, 1, 'the buyer hears the new step, not who works on it');
});

test('money back: asked once, never more than is left, only by those who may move money; then it stands in the ticket', async () => {
    const { reference, number } = await ticket();
    const guard = routes.stack.find((l) => l.route?.path === '/:reference/refund').route.stack.map((s) => s.handle.permission).filter(Boolean);
    assert.deepEqual(guard, ['money.move']);
    assert.equal((await back(reference, { amount: 600, reason: 'missing_item' })).message, 'At most ₹500 can go back.');
    assert.equal((await back(reference, { amount: 100, reason: 'constructor' })).status, 400);
    const both = await Promise.all([back(reference, { amount: 200, reason: 'missing_item', note: 'One case' }), back(reference, { amount: 200, reason: 'missing_item' })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'pressed twice at once: one refund');
    const asked = await sent('refund.asked');
    assert.deepEqual(asked.map((a) => [a.order_number, a.amount, a.key]), [[number, 200, `ticket:${reference}:1`]]);
    assert.equal((await get(reference)).money.can, false, 'not while the answer is out');
    await outbox().deleteMany({});

    const event = await refund(number, asked[0].key, 200, { buyer_text: '₹200 is going back to how you paid: Something was missing.' });
    await noteRefund(event); // the same event again
    const { complaint: c, money } = await get(reference);
    assert.deepEqual([c.notes.filter((x) => x.text.startsWith('₹200')).length, money.left, money.can, c.asked[0].state], [1, 300, true, 'started']);
    assert.deepEqual((await sent('complaint.updated')).map((x) => x.quiet), [true], 'the phone rings once, for the refund');
    assert.equal(await SellerCharge.countDocuments(), 0, 'Oykloom pays unless staff say otherwise');
});

test('the seller can bear it: charged once, when the money really goes back', async () => {
    const { reference, number } = await ticket();
    await back(reference, { amount: 150, reason: 'wrong_item', seller_pays: true });
    const [a] = await sent('refund.asked');
    assert.equal(await SellerCharge.countDocuments(), 0);
    const event = await refund(number, a.key, 100, { method: 'balance', gateway: 'balance' });
    await refund(number, `${a.key}:rest`, 50);
    await noteRefund(event);
    const charges = await SellerCharge.find().lean();
    assert.deepEqual(charges.map((c) => [String(c.seller_id), c.kind, c.total, c.gst]), [[String(seller), 'ticket_refund', 150, 0]]);
    assert.match((await back(reference, { amount: 10, reason: 'late', seller_pays: true })).message, /already paid for one refund/);
});

test('what can’t go back says why: still on its way, paid in cash without a UPI ID, a café order, refused by the order’s own service', async () => {
    const going = await ticket({ order: { status: 'processing' } });
    assert.equal((await back(going.reference, { amount: 10, reason: 'late' })).status, 409);
    const cash = await ticket({ order: { extra: { payment: { method: 'cod' } } } });
    assert.match((await back(cash.reference, { amount: 10, reason: 'late' })).message, /UPI ID/);
    assert.equal((await back(cash.reference, { amount: 10, reason: 'late', upi: 'me@bank' })).status, 200);
    await noteRefused({ data: { order_number: cash.number, key: `ticket:${cash.reference}:1`, message: 'Nothing is left to give back on this order.' } });
    const { complaint, money } = await get(cash.reference);
    assert.deepEqual([complaint.asked[0].state, complaint.history.at(-1).text, money.can], ['refused', 'The money did not go back: Nothing is left to give back on this order.', true]);
    const cafe = await ticket({ number: 'OYF-78', kind: 'cafe' });
    assert.equal((await back(cafe.reference, { amount: 10, reason: 'late' })).status, 409);
    await refund('OYF-78', 'staff:1', 120, { buyer_text: '₹120 is going back to how you paid: The food was not good.' });
    assert.match((await get(cafe.reference)).complaint.notes.at(-1).text, /₹120/, 'a café refund stands in the ticket too');
});
