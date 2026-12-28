/**
 * Returns on the shop's side (owner, 23 Dec 2026): approving a same-day return sends a driver who checks the
 * item; a try that brings nothing is repeated or decided by staff; the shop's code ends it and the refund starts.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/returns.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { setReturnSettings, returnSettings, setPolicyOverrides, getPolicy } from '@oykloom/events';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
process.env.NODE_ENV = 'test';
process.env.KAFKA_BROKERS = '127.0.0.1:1';

const ret = await import('../services/orders/returns.js');
const { applyReturnRequest } = await import('../events/orderEvents.js');
const { orderDetail } = await import('../services/admin/orderControl.js');
const { sellerOrderView } = await import('../services/orders/buyerDetails.js');
const { processOrder } = await import('../modules/seller/controllers/orderController.js');
const admin = await import('../modules/admin/controllers/returnController.js');
const { returnedLines } = await import('../services/payouts/returnedLines.js');
const settings = await import('../services/settings/platformSettings.js');
const { default: Order } = await import('../models/orders/order.js');
const { default: OrderProduct } = await import('../models/orders/orderProduct.js');
const { default: ShopOffer } = await import('../models/shops/shopOffer.js');
const { default: ProductCombination } = await import('../models/products/productCombination.js');

let mongod;
before(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri('returns_seller')); });
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => { setReturnSettings({}); setPolicyOverrides({}); await db('outbox_events').deleteMany({}); });

const db = (n) => mongoose.connection.db.collection(n);
const ist = (h, day = 23) => new Date(Date.UTC(2026, 11, day, h) - 330 * 60000);
const NOON = ist(12);
const seller = new mongoose.Types.ObjectId();
let n = 0;
/** A delivered order (2 × P, 1 × SKU) whose buyer asks to return one P. */
async function requested({ type = 'same_day', reason = 'damaged', at = NOON, ...more } = {}) {
    n += 1;
    const _id = new mongoose.Types.ObjectId();
    const customer = new mongoose.Types.ObjectId();
    const number = `OK-${n}`;
    if (n === 1) {
        await db('serviceablezones').insertOne({ seller_id: seller, location: { type: 'Point', coordinates: [72.8362, 19.0607] } });
        await db('sellerbusinessdetails').insertOne({ seller_id: seller, business_name: 'Bandra Shop', business_address: 'Hill Road', pincode: '400052' });
        await db('users').insertOne({ _id: seller, name: 'Shop owner', phone: '9876543210' });
    }
    await ShopOffer.collection.insertOne({ seller_id: seller, product_id: `P${n}`, active: true, price: 5, mrp: 5, stock: 8 });
    await ProductCombination.collection.insertOne({ product_id: `Q${n}`, sku: `SKU-${n}`, stock: 3 });
    await db('ordercustomers').insertOne({ _id: customer, orderId: _id, name: 'Asha Rao', phone: '9000000101', address: '12 Carter Road', pincode: '400050', latitude: 19.065, longitude: 72.83, exact: true });
    await OrderProduct.collection.insertMany([
        { order_id: _id, sellerId: seller, productId: `P${n}`, qty: 2, total: 500, base_price: 250, product_instance: { name: 'Phone case' } },
        { order_id: _id, sellerId: seller, productId: `Q${n}`, sku: `SKU-${n}`, qty: 1, total: 100, base_price: 100 },
    ]);
    await Order.collection.insertOne({
        _id, order_number: number, seller_id: seller, customer_id: new mongoose.Types.ObjectId(), status: 'delivered', final_amount: 600, delivery_type: type, orderCustomer: customer, delivered_at: at, extra: {},
        stock: { reserved: true, released_at: null, lines: [{ kind: 'offer', seller_id: String(seller), product_id: `P${n}`, qty: 2 }, { kind: 'combination', sku: `SKU-${n}`, qty: 1 }] },
    });
    await applyReturnRequest({ occurredAt: at.toISOString(), data: {
        order_number: number, reason_code: reason, reason: 'words', details: 'Cracked', refund_method: 'original', amount: 250, requested_at: at.toISOString(), photos: ['/v1/shop/return-photos/a'],
        items: [{ item_id: 'i1', product_id: `P${n}`, sku: null, name: 'Phone case', image: 'https://img.test/p.jpg', qty: 1, amount: 250 }], ...more,
    } });
    return { _id, number, i: n };
}
const load = (o) => Order.findById(o._id);
const rr = async (o) => (await Order.findById(o._id).lean()).return_request;
const events = async (type) => (await db('outbox_events').find(type ? { type } : {}).sort({ created_at: 1 }).toArray()).map((d) => JSON.parse(d.payload).data);
const driver = { id: 'd1', name: 'Ravi', phone: '9111111111', vehicle_number: 'MH01' };
/** The delivery service says how the pickup goes. */
let tick = 0;
const says = (o, stage, more = {}, attempt = 1) => { tick += 1; return ret.applyReturnPickup({ data: { order_number: o.number, attempt, stage, at: new Date(+NOON + tick * 1000).toISOString(), job_id: 'j1', ...more } }); };
async function onTheWay(set) {
    const o = await requested(set);
    await ret.approveReturn(await load(o), { now: NOON });
    await says(o, 'searching', { store_code: '445566', pickup_code: '112233' });
    await says(o, 'assigned', { driver });
    return o;
}
const act = async (o, body) => {
    let status = 200; let json;
    await processOrder({ params: { orderId: String(o._id) }, body, user: { _id: seller } }, { status(s) { status = s; return this; }, json(b) { json = b; return this; } });
    return { status, ...json };
};
const stock = async (o) => (await ShopOffer.findOne({ product_id: `P${o.i}` }).lean()).stock;

test('approving a same-day return asks for a driver, with what to check', async () => {
    const o = await requested();
    assert.equal((await rr(o)).requested_at instanceof Date, true);
    assert.equal((await ret.approveReturn(await load(o), { now: NOON })).ok, true);
    const [ask] = await events('return.pickup_requested');
    assert.deepEqual([ask.order_number, ask.attempt, ask.reason_code], [o.number, 1, 'damaged']);
    assert.deepEqual([ask.pickup.address, ask.pickup.phone, ask.pickup.coordinates], ['12 Carter Road', '9000000101', [72.83, 19.065]]);
    assert.deepEqual([ask.drop.name, ask.drop.coordinates], ['Bandra Shop', [72.8362, 19.0607]]);
    assert.deepEqual([ask.pickup.exact, ask.drop.exact], [true, false], 'which pins were set on the spot');
    assert.deepEqual(ask.items[0], { name: 'Phone case', sku: null, qty: 1, image: 'https://img.test/p.jpg', amount: 250 });
    assert.deepEqual(ask.buyer_photos, ['/v1/shop/return-photos/a']);
    assert.ok(ask.plan.photos.length >= 3 && ask.plan.checks.some((c) => c.key === 'problem_seen'));
    const [moved] = await events('order.status_changed');
    assert.deepEqual([moved.status, moved.return_pickup.by], ['return_in_process', 'driver']);
    await ret.runReturns({ now: NOON });
    assert.equal((await events('return.pickup_requested')).length, 1, 'asked once');
    const seen = sellerOrderView(await Order.findById(o._id).populate('orderCustomer').lean());
    assert.equal(seen.orderCustomer.address, null, 'the shop needs no address: a driver goes');
});

test('at night the driver is asked in the morning', async () => {
    const o = await requested();
    await ret.approveReturn(await load(o), { now: ist(22) });
    assert.equal((await events('return.pickup_requested')).length, 0);
    assert.equal(+(await rr(o)).pickup.next_try_at, +ist(9, 24));
    await ret.runReturns({ now: ist(8, 24) });
    assert.equal((await events('return.pickup_requested')).length, 0);
    await ret.runReturns({ now: ist(9, 24) });
    assert.equal((await events('return.pickup_requested')).length, 1);
});

test('the pickup is followed to the shop; late and repeated messages change nothing', async () => {
    const o = await onTheWay();
    let v = sellerOrderView(await Order.findById(o._id).populate('orderCustomer').lean()).return_request;
    assert.deepEqual([v.pickup.stage, v.pickup.driver.name, v.pickup.store_code], ['assigned', 'Ravi', null], 'no code before the item is on its way');
    const checks = [{ key: 'all_parts', question: 'All there?', ok: false, note: 'No box' }];
    await says(o, 'collected', { checks, flagged: true, photos: [{ slot: 'product', label: 'The product', url: '/api/driver/return-photos/x' }] });
    await says(o, 'assigned', { driver });
    v = sellerOrderView(await Order.findById(o._id).populate('orderCustomer').lean()).return_request;
    assert.deepEqual([v.pickup.stage, v.pickup.store_code, v.pickup.flagged, v.pickup.checks[0].note, v.pickup.photos.length], ['collected', '445566', true, 'No box', 1]);
    const staff = (await orderDetail(o.number)).return_request;
    assert.ok(!JSON.stringify(staff).includes('445566'), 'staff see no codes');
    await says(o, 'handed_over', { checks, flagged: true, photos: [{ slot: 'product' }, { slot: 'shop' }] });
    await says(o, 'handed_over', {});
    assert.equal((await load(o)).status, 'returned');
    assert.equal((await events('order.status_changed')).filter((e) => e.status === 'returned').length, 1);
    assert.equal((await rr(o)).pickup.photos.length, 2);
});

test('nobody there: another driver later; after the last try a person decides', async () => {
    const o = await onTheWay();
    await says(o, 'not_collected', { reason: 'customer_unreachable', note: 'No answer', photos: [{ slot: 'door' }] });
    let r = await rr(o);
    assert.deepEqual([r.pickup.attempt, r.pickup.stage, r.pickup.tries.length], [2, 'waiting', 1]);
    assert.ok(r.pickup.next_try_at > ist(14) && r.pickup.next_try_at < ist(16));
    assert.equal((await events('order.return_updated'))[0].step, 'retry');
    await says(o, 'assigned', { driver });
    assert.equal((await rr(o)).pickup.stage, 'waiting', 'a late word from the first try');
    await ret.runReturns({ now: ist(16) });
    assert.equal((await events('return.pickup_requested')).at(-1).attempt, 2);
    await says(o, 'not_collected', { reason: 'customer_unreachable' }, 2);
    r = await rr(o);
    assert.equal(r.review.reason, 'customer_unreachable');
    assert.equal((await events('order.return_updated')).at(-1).step, 'review');
    assert.equal((await load(o)).status, 'return_in_process');
});

test('a failed check goes to a person at once; they send a driver again, refund, or reject', async () => {
    const failed = async () => { const o = await onTheWay(); await says(o, 'not_collected', { reason: 'check_failed' }); assert.equal((await rr(o)).review.reason, 'check_failed'); return o; };
    let o = await failed();
    assert.equal((await ret.sendDriver(await load(o), { by: 'staff', now: NOON })).ok, true);
    assert.equal((await events('return.pickup_requested')).at(-1).attempt, 2);
    assert.equal((await rr(o)).review, null);
    assert.equal((await ret.refundWithoutPickup(await load(o), { by: 'staff' })).ok, false, 'a driver is asked now');
    o = await failed();
    assert.equal((await ret.refundWithoutPickup(await load(o), { by: 'staff', reason: 'Goodwill' })).ok, true);
    assert.deepEqual([(await load(o)).status, (await rr(o)).pickup.by], ['returned', 'none']);
    o = await failed();
    assert.equal((await ret.rejectReturn(await load(o), { by: 'staff', reason: 'Another product' })).ok, true);
    assert.equal((await load(o)).status, 'return_rejected');
    assert.equal((await ret.rejectReturn(await load(await onTheWay()), { by: 'staff', reason: 'x' })).ok, false, 'not while a driver is on the way');
});

test('staff can stop a driver: then a person decides', async () => {
    const o = await onTheWay();
    assert.equal((await ret.stopDriver(await load(o), { by: 'staff', reason: 'The buyer called' })).ok, true);
    assert.equal((await events('return.pickup_cancelled'))[0].attempt, 1);
    await says(o, 'cancelled', { reason: 'The buyer called' });
    assert.equal((await rr(o)).review.reason, 'stopped');
});

test('a missing item is refunded without a pickup, fee or stock', async () => {
    const o = await requested({ reason: 'missing_item' });
    assert.equal(sellerOrderView(await Order.findById(o._id).lean()).return_request.how, 'none');
    assert.equal((await act(o, { order_process: 'approve_return' })).status, 200);
    const [moved] = await events('order.status_changed');
    assert.deepEqual([moved.status, moved.return_pickup.by], ['returned', 'none']);
    assert.equal((await act(o, { order_process: 'restock_return' })).status, 409);
});

test('a standard order: the shop arranges it, sees the address and marks it received', async () => {
    const o = await requested({ type: 'standard' });
    assert.equal((await act(o, { order_process: 'approve_return' })).status, 200);
    assert.equal((await events('return.pickup_requested')).length, 0);
    const seen = sellerOrderView(await Order.findById(o._id).populate('orderCustomer').lean());
    assert.equal(seen.orderCustomer.address, '12 Carter Road');
    assert.equal((await act(o, { order_process: 'receive_return' })).status, 200);
    assert.equal((await load(o)).status, 'returned');
    const d = await onTheWay();
    assert.equal((await act(d, { order_process: 'receive_return' })).status, 409, 'a driver brings it: the code ends it');
});

test('no answer from the shop: approved by itself, but never a refund without a pickup', async () => {
    const o = await requested();
    const missing = await requested({ reason: 'missing_item' });
    const old = await requested({ reason_code: null });
    const later = ist(13, 24);
    await ret.runReturns({ now: ist(11, 24) });
    assert.equal((await load(o)).status, 'return_requested');
    await ret.runReturns({ now: later });
    assert.deepEqual([(await load(o)).status, (await rr(o)).decided_by], ['return_in_process', 'system']);
    assert.deepEqual([(await load(missing)).status, (await rr(missing)).review.reason], ['return_requested', 'no_answer']);
    assert.equal((await load(old)).status, 'return_requested', 'asked before this existed');
    setReturnSettings({ auto_approve_hours: 0 });
    const off = await requested();
    await ret.runReturns({ now: ist(13, 28) });
    assert.equal((await load(off)).status, 'return_requested');
});

test('Admin ▸ Returns: what needs a decision comes first, with counts, and staff act on it', async () => {
    await Order.deleteMany({});
    const waits = await requested();
    const failed = await onTheWay();
    await says(failed, 'not_collected', { reason: 'check_failed' });
    await onTheWay();
    const list = async (query) => { let out; await admin.listReturns({ query }, { json(b) { out = b.data; return this; }, status() { return this; } }); return out; };
    const all = await list({});
    assert.deepEqual([all.counts.decide, all.counts.requested, all.counts.pickup, all.rows[0].order_number], [1, 1, 2, failed.number]);
    assert.equal((await list({ tab: 'requested' })).rows[0].order_number, waits.number);
    assert.equal((await list({ q: waits.number })).rows.length, 1);
    const go = async (o, action, body = {}) => { let status = 200; let json; await admin.actOnReturn({ params: { orderId: String(o._id), action }, body, admin: { role: 'admin' } }, { status(s) { status = s; return this; }, json(b) { json = b; return this; } }); return { status, ...json }; };
    assert.equal((await go(failed, 'reject')).status, 400, 'with a reason');
    assert.equal((await go(failed, 'refund', { reason: 'Goodwill' })).status, 200);
    assert.equal((await go(waits, 'approve')).status, 200);
    assert.equal((await go(waits, 'fly')).status, 400);
    assert.equal((await load(failed)).status, 'returned');
});

test('staff see only the steps that will work', async () => {
    const { returnRequestView } = await import('../services/orders/returnView.js');
    const can = async (o) => { const a = returnRequestView(await Order.findById(o._id).lean(), { staff: true }).actions; return Object.keys(a).filter((k) => a[k]).sort(); };
    assert.deepEqual(await can(await requested()), ['approve', 'refund', 'reject']);
    const o = await onTheWay();
    assert.deepEqual(await can(o), ['stop_driver']);
    await ret.stopDriver(await load(o), { by: 'staff' });
    assert.deepEqual(await can(o), [], 'the driver is being told');
    await says(o, 'cancelled');
    assert.deepEqual(await can(o), ['refund', 'reject', 'send_driver']);
    const shop = await requested({ type: 'standard' });
    await ret.approveReturn(await load(shop), { now: NOON });
    assert.deepEqual(await can(shop), ['received', 'refund', 'reject']);
});

test('the buyer keeps it after all', async () => {
    const cancel = (o) => ret.applyReturnCancelled({ data: { order_number: o.number, at: NOON.toISOString() } });
    let o = await requested();
    await cancel(o);
    assert.deepEqual([(await load(o)).status, (await rr(o)).decision], ['return_rejected', 'cancelled']);
    assert.equal((await events('order.status_changed')).at(-1).by, 'buyer');
    o = await onTheWay();
    await cancel(o);
    assert.equal((await load(o)).status, 'return_in_process', 'first the driver is called off');
    assert.equal((await events('return.pickup_cancelled')).length, 1);
    await says(o, 'cancelled');
    assert.deepEqual([(await load(o)).status, (await rr(o)).decision], ['return_rejected', 'cancelled']);
    o = await onTheWay();
    await cancel(o);
    await says(o, 'collected', { checks: [], photos: [] });
    assert.deepEqual([(await load(o)).status, (await rr(o)).pickup.cancelling], ['return_in_process', null], 'collected in the same seconds: it goes on');
});

test('the shop puts it back on sale once, or marks it damaged', async () => {
    const back = async () => { const o = await onTheWay(); await says(o, 'collected', { checks: [], photos: [] }); await says(o, 'handed_over', {}); return o; };
    let o = await back();
    assert.equal(sellerOrderView(await Order.findById(o._id).lean()).return_request.actions.restock, true);
    assert.equal((await act(o, { order_process: 'restock_return' })).status, 200);
    assert.equal((await act(o, { order_process: 'restock_return' })).status, 409);
    assert.equal(await stock(o), 9, 'one of the two');
    o = await back();
    assert.equal((await act(o, { order_process: 'discard_return' })).status, 200);
    assert.equal(await stock(o), 8);
});

test('only what came back is taken from the payout', () => {
    const lines = [{ _id: 'a', productId: 'P', qty: 2 }, { _id: 'b', productId: 'Q', sku: 'S', qty: 1 }, { _id: 'c', productId: 'Q', sku: 'T', qty: 4 }];
    const share = (items) => Object.fromEntries([...returnedLines(lines, { items })].map(([k, v]) => [k, v.share]));
    assert.deepEqual(share([{ product_id: 'P', qty: 1 }]), { a: 0.5 });
    assert.deepEqual(share([{ product_id: 'Q', sku: 'T', qty: 4 }]), { c: 1 });
    assert.deepEqual(share([{ sku: 'S', qty: 1 }]), { b: 1 }, 'a request from before had no product id');
    assert.deepEqual(share([{ name: 'unknown', qty: 1 }]), { a: 1, b: 1, c: 1 }, 'as it was: everything');
    assert.deepEqual(share([]), { a: 1, b: 1, c: 1 });
});

test('Settings ▸ Returns and ▸ Notifications: saved, used at once and sent to every service', async () => {
    const v = await settings.saveReturnSettings({ ...returnSettings(), pickup_tries: 3 }, 'staff1');
    assert.equal(v.values.pickup_tries, 3);
    assert.equal(returnSettings().pickup_tries, 3);
    assert.ok(v.reasons.damaged);
    await assert.rejects(settings.saveReturnSettings({ pickup_tries: 99 }), (e) => e.status === 400 && Boolean(e.errors.pickup_tries));
    const n1 = await settings.notifySettingsView();
    assert.ok(n1.types.length > 20 && n1.auto.length > 10);
    await settings.saveNotifySettings(n1.values, 'staff1');
    const sent = await events('settings.updated');
    assert.deepEqual([...new Set(sent.map((e) => e.section))].sort(), ['notify', 'returns']);
    assert.equal(await settings.sendSavedSettings(), 2);
    assert.ok(getPolicy());
});
