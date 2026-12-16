/**
 * Seller–buyer contact (16 Dec 2026): what a seller sees of the buyer on an
 * order, and the complaint chat, the only way sellers and buyers talk.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/contact.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

process.env.NODE_ENV = 'test';

const { sellerBuyerView, sellerOrderView, shortName } = await import('../services/orders/buyerDetails.js');
const complaints = await import('../modules/seller/controllers/complaintController.js');
const { storeComplaintMessage } = await import('../events/complaintEvents.js');
const Complaint = (await import('../models/support/complaint.js')).default;
const SellerBusinessDetails = (await import('../models/users/sellerBusinessDetails.js')).default;

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
});
after(async () => {
    await mongoose.disconnect();
    await mongod?.stop();
});

/** Calls a controller with a fake request; → { status, body } */
async function call(fn, { user, params = {}, query = {}, body = {} }) {
    let status = 200;
    let payload = null;
    const res = { status(s) { status = s; return this; }, json(b) { payload = b; return this; } };
    await fn({ user, params, query, body }, res);
    return { status, body: payload };
}

const BUYER = { name: 'Priya Sharma', phone: '9000000101', address: '12 Hill Road, Delhi', pincode: '110001', email: 'priya@example.test', latitude: 28.61, longitude: 77.21 };

test('buyer details: address and phone only while the seller ships a standard order or collects a return', () => {
    const view = (status, deliveryType) => sellerBuyerView({ status, delivery_type: deliveryType }, BUYER);
    assert.deepEqual(view('pending', 'standard'), { name: 'Priya S.', phone: null, address: null, pincode: '110001', shared: 'limited' });
    for (const s of ['processing', 'ready_to_ship', 'shipped']) {
        assert.deepEqual(view(s, 'standard'), { name: 'Priya Sharma', phone: '9000000101', address: '12 Hill Road, Delhi', pincode: '110001', shared: 'shipping' }, s);
    }
    for (const s of ['pending', 'processing', 'ready_to_ship', 'ready_to_pickup', 'driver_accepted', 'out_for_delivery', 'delivered']) {
        assert.equal(view(s, 'same_day').shared, 'limited', `same-day ${s}: Oykloom's drivers deliver`);
    }
    for (const s of ['delivered', 'cancelled', 'rejected', 'return_requested', 'returned', 'return_rejected']) assert.equal(view(s, 'standard').phone, null, s);
    assert.equal(view('return_in_process', 'same_day').address, '12 Hill Road, Delhi', 'the seller collects an approved return');

    const order = sellerOrderView({ _id: 'o1', status: 'processing', delivery_type: 'standard', customer_email: 'priya@example.test', orderCustomer: BUYER });
    const json = JSON.stringify(order);
    assert.equal(order.customer_email, undefined);
    assert.ok(!json.includes('example.test') && !json.includes('28.61'), 'never the email or the map position');
    assert.equal(sellerOrderView({ _id: 'o2', status: 'pending', orderCustomer: null }).orderCustomer.name, 'Buyer');
    assert.equal(shortName('Asha'), 'Asha');
    assert.equal(shortName('  '), 'Buyer');
});

test('complaint chat: own complaints only, buyer contact details hidden, staff notes never shown; contact details and abuse refused; clocks untouched', async () => {
    const sellerId = new mongoose.Types.ObjectId();
    const otherSeller = new mongoose.Types.ObjectId();
    await SellerBusinessDetails.create({ seller_id: sellerId, business_name: 'Test Fresh Mart' });
    const reference = 'OYC-261216-ABCDEF';
    const ackDue = new Date(Date.now() + 24 * 3600e3);
    await Complaint.create({
        reference, customer_id: 'c1', customer_name: 'Priya Sharma', customer_phone: '9000000101', customer_email: 'priya@example.test',
        order_number: 'OYK-T-1', seller_id: sellerId, category: 'order', subject: 'Box arrived damaged', details: 'Call me on 9000000101',
        status: 'open', filed_at: new Date(), ack_due: ackDue, resolve_due: new Date(Date.now() + 15 * 24 * 3600e3),
        notes: [
            { from: 'buyer', text: 'Two mangoes crushed. Call me on 9000000101 or priya@example.test', internal: false, at: new Date() },
            { from: 'staff', text: 'This seller is often slow', internal: true, by_name: 'Asha', at: new Date() },
            { from: 'staff', text: 'We have asked the seller for photos.', internal: false, by_name: 'Asha', at: new Date() },
        ],
    });

    let r = await call(complaints.listComplaints, { user: { _id: sellerId } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.complaints.length, 1);
    assert.equal(r.body.data.waiting, 1);
    assert.equal(r.body.data.complaints[0].buyer_name, 'Priya S.');
    r = await call(complaints.listComplaints, { user: { _id: otherSeller } });
    assert.equal(r.body.data.complaints.length, 0, 'another seller sees nothing');
    r = await call(complaints.getComplaint, { user: { _id: otherSeller }, params: { reference } });
    assert.equal(r.status, 404);

    r = await call(complaints.getComplaint, { user: { _id: sellerId }, params: { reference: reference.toLowerCase() } });
    const thread = r.body.data.complaint;
    const seen = JSON.stringify(thread);
    assert.ok(!seen.includes('9000000101') && !seen.includes('example.test'), 'buyer phone and email hidden');
    assert.ok(!seen.includes('often slow'), 'staff-only notes never shown');
    assert.deepEqual(thread.messages.map((m) => m.from), ['buyer', 'oykloom']);
    assert.match(thread.messages[0].text, /\[phone hidden\].*\[email hidden\]/);

    for (const text of ['Call me on 98765 43210', 'WhatsApp me please', 'see www.myshop.in', 'total chutiya buyer']) {
        r = await call(complaints.replyToComplaint, { user: { _id: sellerId }, params: { reference }, body: { text } });
        assert.equal(r.status, 400, text);
    }
    r = await call(complaints.replyToComplaint, { user: { _id: otherSeller }, params: { reference }, body: { text: 'Hello' } });
    assert.equal(r.status, 404);

    r = await call(complaints.replyToComplaint, { user: { _id: sellerId }, params: { reference }, body: { text: 'Sorry about that. We will send a new box today.' } });
    assert.equal(r.status, 201);
    const last = r.body.data.complaint.messages.at(-1);
    assert.deepEqual([last.from, last.by_name], ['seller', 'Test Fresh Mart']);
    assert.equal(r.body.data.complaint.waiting_for_you, false);

    const outbox = await mongoose.connection.db.collection('outbox_events').find({ type: 'complaint.updated' }).toArray();
    assert.equal(outbox.length, 1);
    const event = JSON.parse(outbox[0].payload);
    assert.deepEqual([event.data.reference, event.data.from, event.data.by_name, event.data.customer_id], [reference, 'seller', 'Test Fresh Mart', 'c1']);
    assert.equal(event.data.status, undefined, 'a seller reply never moves the status');
    const saved = await Complaint.findOne({ reference }).lean();
    assert.equal(saved.status, 'open');
    assert.equal(+saved.ack_due, +ackDue, 'the 24-hour clock is Oykloom’s and keeps running');

    // The buyer answers (complaint.message from buyer-service): stored once, shown to the seller masked.
    const reply = { id: 'evt-1', type: 'complaint.message', data: { reference, customer_id: 'c1', message_id: 'm-1', text: 'Thanks! My number is 9000000101', at: new Date().toISOString() } };
    await storeComplaintMessage(reply);
    await storeComplaintMessage(reply);
    r = await call(complaints.getComplaint, { user: { _id: sellerId }, params: { reference } });
    const messages = r.body.data.complaint.messages;
    assert.equal(messages.filter((m) => m.from === 'buyer').length, 2, 'a repeated event is stored once');
    assert.equal(messages.at(-1).text, 'Thanks! My number is [phone hidden]');
    assert.equal(r.body.data.complaint.waiting_for_you, true);

    await Complaint.updateOne({ reference }, { $set: { status: 'closed' } });
    r = await call(complaints.replyToComplaint, { user: { _id: sellerId }, params: { reference }, body: { text: 'One more thing' } });
    assert.equal(r.status, 409);
});
