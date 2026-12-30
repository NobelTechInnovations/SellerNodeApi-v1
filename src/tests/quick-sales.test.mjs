/**
 * Quick Order (owner, 29 Dec 2026): small shops pack the lists. What a shop sold shows as money on its way from the moment
 * the buyer pays, and is part of the shop's next payout once it was delivered, the time for tickets is over and none is open.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/quick-sales.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { setPolicyOverrides } from '@oykloom/events';

const { MongoMemoryReplSet } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });
const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
const { storeQuickSale } = await import('../events/quickEvents.js');
const { calculatePayout, runPayouts } = await import('../services/payouts/payoutService.js');
const pay = await import('../modules/seller/controllers/paymentController.js');
const { onboardShop, markSmallShops } = await import('../services/shops/shopOnboarding.js');
const { default: QuickSale } = await import('../models/earn/quickSale.js');
const { default: SellerPayment } = await import('../models/earn/sellerPayment.js');
const { default: Details } = await import('../models/users/sellerBusinessDetails.js');
before(async () => { await mongoose.connect(mongo.getUri('quicksales')); await Promise.all([QuickSale.init(), SellerPayment.init()]); });
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
const shop = new mongoose.Types.ObjectId();
beforeEach(async () => { setPolicyOverrides({}); await Promise.all([QuickSale, SellerPayment, Details].map((m) => m.deleteMany({}))); });

const DAY = 86_400_000;
const ago = (days) => new Date(Date.now() - days * DAY).toISOString();
const sale = (over = {}) => ({ type: 'quick.sale', data: { order_number: 'OYQ-1', seller_id: String(shop), v: 5, state: 'paid', amount: 321, commission: 16.05, gst: 2.89, net: 302.06, back: 0, ticket_open: false, paid_at: ago(5), delivered_at: null, tickets_until: null, at: ago(5), ...over } });
const done = (over = {}) => sale({ v: 9, state: 'delivered', delivered_at: ago(4), tickets_until: ago(3), ...over });
async function call(handler, { params = {}, query = {}, who = shop } = {}) {
    let out;
    const res = { status(code) { this.code = code; return this; }, json(v) { out = { status: this.code || 200, ...v }; return this; } };
    await handler({ user: { _id: String(who) }, params, query }, res);
    return out;
}

test('Paid by the buyer: the shop sees it as money on its way; an older or repeated message changes nothing', async () => {
    await storeQuickSale(sale());
    await storeQuickSale(sale());
    await storeQuickSale(sale({ v: 4, net: 1 }));
    const r = await call(pay.getQuickSales);
    assert.deepEqual([r.data.coming.net, r.data.coming.count, r.data.sales.length], [302.06, 1, 1]);
    assert.deepEqual([r.data.sales[0].order_number, r.data.sales[0].state, r.data.sales[0].net, r.data.sales[0].due_at], ['OYQ-1', 'paid', 302.06, null]);
    assert.equal((await call(pay.getQuickSales, { who: new mongoose.Types.ObjectId() })).data.sales.length, 0, 'only its own');
    assert.equal((await calculatePayout(shop)).created, false, 'not delivered yet');
    await storeQuickSale(sale({ v: 6, state: 'off', net: 302.06 }));
    assert.deepEqual((await call(pay.getQuickSales)).data.coming, { net: 0, count: 0 }, 'it never went out');
});

test('Delivered, the wait and the tickets over: it is in the payout, once, with Oykloom’s commission and GST', async () => {
    await storeQuickSale(done());
    const due = (await call(pay.getQuickSales)).data.sales[0].due_at;
    assert.ok(new Date(due) < new Date(), 'three days after it was delivered');
    const [a, b] = await Promise.all([calculatePayout(shop), calculatePayout(shop)]);
    const made = [a, b].filter((r) => r.created);
    assert.equal(made.length, 1);
    const p = await SellerPayment.findOne({ seller_id: shop }).lean();
    assert.deepEqual([p.order_amount, p.commission, p.gst_on_fees, p.marketplace_fees, p.net_amount, p.gst.total], [321, 16.05, 2.89, 18.94, 302.06, 2.89]);
    assert.equal(p.orders.length, 1);
    assert.equal((await calculatePayout(shop)).created, false, 'never twice');
    const one = await call(pay.getSinglePaymentDetails, { params: { paymentId: String(p._id) } });
    assert.deepEqual([one.data.orders[0].order_number, one.data.orders[0].product_name, one.data.orders[0].net], ['OYQ-1', 'Quick Order', 302.06]);
    const r = await call(pay.getQuickSales);
    assert.deepEqual([r.data.coming.count, r.data.sales[0].payout.status], [0, 'pending']);
});

test('It waits: three days after the delivery, until the time for tickets is over, and while one is open', async () => {
    await storeQuickSale(done({ delivered_at: ago(2), tickets_until: ago(1) }));
    assert.equal((await calculatePayout(shop)).created, false, 'two days only');
    await QuickSale.deleteMany({});
    await storeQuickSale(done({ tickets_until: new Date(Date.now() + 3600e3).toISOString() }));
    assert.equal((await calculatePayout(shop)).created, false, 'tickets are still possible');
    await QuickSale.deleteMany({});
    await storeQuickSale(done({ ticket_open: true }));
    assert.equal((await calculatePayout(shop)).created, false, 'one is open');
    await storeQuickSale(done({ v: 11, ticket_open: false, amount: 263, commission: 13.15, gst: 2.37, net: 247.48, back: 58 }));
    const r = await calculatePayout(shop);
    assert.deepEqual([r.created, r.data.net_amount, r.data.order_count], [true, 247.48, 1], 'what the ticket gave back is off');
});

test('The daily run finds shops that only have Quick Orders; a sale that came to nothing isn’t a payout', async () => {
    await storeQuickSale(done());
    const other = new mongoose.Types.ObjectId();
    await storeQuickSale(done({ order_number: 'OYQ-2', seller_id: String(other), amount: 0, commission: 0, gst: 0, net: 0, back: 321 }));
    const r = await runPayouts('day-1');
    assert.deepEqual([r.sellers, r.created, r.failed, r.net], [1, 1, 0, 302.06]);
});

test('A shop that staff sign up is a small shop; the ones signed up before get the mark once', async () => {
    await mongoose.connection.db.collection('users').deleteMany({});
    const made = await onboardShop({ phone: '9876500001', owner_name: 'Ram Lal', shop_name: 'Lal Kirana', address: '12 Bapu Bazar, Jaipur', pincode: '302001', lat: 26.9124, lng: 75.7873, radius_km: 25 }, null);
    assert.equal((await Details.findOne({ seller_id: made.seller_id }).lean()).small_shop, true);
    const [before, normal] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    await Details.collection.insertMany([
        { seller_id: before, business_name: 'Old small one', status: 'approved', documents: { onboarded_by: null, onboarded_at: new Date() } },
        { seller_id: normal, business_name: 'A seller', status: 'approved', documents: { gst: 'x' } },
    ]);
    assert.equal(await markSmallShops(), 1);
    assert.equal(await markSmallShops(), 0);
    assert.equal((await Details.findOne({ seller_id: before }).lean()).small_shop, true);
    assert.ok(!(await Details.findOne({ seller_id: normal }).lean()).small_shop);
});
