/**
 * Reminders for shops that send themselves (owner, 23 Dec 2026).
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/shop-notices.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { setNotifySettings } from '@oykloom/events';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });
const { runShopNotices } = await import('../services/shopNotices.js');

let mongod;
before(async () => { mongod = await MongoMemoryServer.create(); await mongoose.connect(mongod.getUri('shop_notices')); });
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
    setNotifySettings({});
    for (const { name } of await mongoose.connection.db.listCollections().toArray()) await db(name).deleteMany({});
});
const db = (n) => mongoose.connection.db.collection(n);
const ist = (h, m = 0, day = 23) => new Date(Date.UTC(2026, 11, day, h, m) - 330 * 60000);
const seller = new mongoose.Types.ObjectId();
let n = 0;
const order = async (set) => { n += 1; const o = { _id: new mongoose.Types.ObjectId(), order_number: `OK-${n}`, seller_id: seller, status: 'confirmed', final_amount: 499, createdAt: ist(12), ...set }; await db('orders').insertOne(o); return o; };
const out = async (rule) => (await db('outbox_events').find({ type: 'notify.auto' }).toArray()).map((d) => JSON.parse(d.payload).data).filter((d) => d.rule === rule);

test('an order nobody accepted: after the minutes staff set, once, also at night', async () => {
    const late = await order({ createdAt: ist(23) });
    await order({ createdAt: ist(23), status: 'processing' });
    await order({ createdAt: ist(23), routing: { shared: true, accept_by: ist(23, 5) } }); // goes to the next shop by itself
    await order({ createdAt: ist(1, 0, 2) }); // weeks old
    await runShopNotices({ now: ist(23, 10) });
    assert.deepEqual(await out('order_waiting'), []);
    await runShopNotices({ now: ist(23, 16) });
    await runShopNotices({ now: ist(23, 17) });
    const got = await out('order_waiting');
    assert.equal(got.length, 1);
    assert.deepEqual([got[0].user_id, got[0].audience, got[0].data.order_id, got[0].data.screen], [String(seller), 'seller', String(late._id), 'orders']);
    assert.match(got[0].title + got[0].body, new RegExp(`${late.order_number}.*16 minutes`));
});

test('accepted, and the time to ship is running out', async () => {
    const o = await order({ status: 'processing', dispatch_by: ist(14) });
    await order({ status: 'shipped', dispatch_by: ist(14) });
    await runShopNotices({ now: ist(13) });
    assert.equal((await out('ship_soon')).length, 0);
    await runShopNotices({ now: ist(13, 30) });
    const [m] = await out('ship_soon');
    assert.match(m.title + m.body, new RegExp(`${o.order_number}.*2:00 pm`));
});

test('a return the shop has not answered', async () => {
    const asked = (h) => ({ status: 'return_requested', extra: { return_request: { reason_code: 'damaged', requested_at: ist(h) } } });
    const o = await order(asked(1));
    await order(asked(13));
    const staffs = asked(1); staffs.extra.return_request.review = { reason: 'no_answer', at: ist(2) };
    await order(staffs);
    await runShopNotices({ now: ist(14) });
    const got = await out('return_waiting');
    assert.deepEqual(got.map((g) => g.data.order_number), [o.order_number]);
    assert.equal(got[0].data.screen, 'returns');
});

test('once a day, what sold down to the last pieces; own items, options and shared items', async () => {
    const now = ist(11);
    const other = new mongoose.Types.ObjectId();
    const item = async (id, { status = 'published', who = seller, stock, combos = [], at = ist(9), offer, price = 10 } = {}) => {
        await db('products').insertOne({ product_id: id, unified_sku: id, slug: id, slug_hash: id, status, ...(offer ? { catalog: 'shared' } : {}) });
        await db('productdescriptions').insertOne({ product_id: id, title: `Item ${id}`, language: 'en' });
        await db('productmetas').insertOne({ product_id: id, stock: stock ?? 0, updatedAt: at });
        if (offer) await db('shopoffers').insertOne({ product_id: id, seller_id: who, active: true, stock: offer, price, updatedAt: at });
        else await db('productsellerskus').insertOne({ product_id: id, seller_id: who, snapzo_sku: id });
        for (const [i, c] of combos.entries()) await db('productcombinations').insertOne({ product_id: id, sku: `${id}-${i}`, variant: { size: i }, stock: c, updatedAt: at });
    };
    await item('A', { stock: 2 });
    await item('B', { combos: [9, 1], stock: 2 });
    await item('C', { offer: 3, stock: 1 });
    await item('I', { offer: 2, price: 0 }); // on the shop's list but not priced yet: it can't sell out
    await item('D', { stock: 2, status: 'draft' });
    await item('E', { stock: 0 });
    await item('F', { stock: 2, at: ist(9, 0, 10) }); // it has been that low for days
    await item('G', { stock: 1, who: other });
    await item('H', { stock: 2, combos: [40] }); // counted by its options
    await runShopNotices({ now });
    await runShopNotices({ now: ist(12) });
    const got = await out('low_stock');
    const mine = got.filter((g) => g.user_id === String(seller));
    assert.equal(mine.length, 1);
    assert.match(mine[0].body, /^Almost sold out: Item [ABC] and 2 more\.$/);
    assert.match(got.find((g) => g.user_id === String(other)).body, /^Almost sold out: Item G\.$/);
});

test('the day in one message, only on days with orders', async () => {
    await order({ createdAt: ist(9), status: 'shipped', final_amount: 1000 });
    await order({ createdAt: ist(10), status: 'processing', final_amount: 500.5, dispatch_by: ist(10, 0, 24) });
    await order({ createdAt: ist(11), status: 'cancelled', final_amount: 99 });
    await order({ createdAt: ist(11, 0, 22), status: 'delivered', final_amount: 99 });
    await order({ createdAt: ist(11, 0, 22), status: 'delivered', final_amount: 99, seller_id: new mongoose.Types.ObjectId() });
    await runShopNotices({ now: ist(20) });
    assert.equal((await out('daily_summary')).length, 0);
    await runShopNotices({ now: ist(21) });
    await runShopNotices({ now: ist(21, 30) });
    const got = await out('daily_summary');
    assert.equal(got.length, 1);
    assert.match(got[0].title, /2/);
    assert.match(got[0].body, /₹1,500\.5.*: 1\./);
});

test('staff can switch all of it off', async () => {
    await order({ createdAt: ist(12) });
    setNotifySettings({ auto_on: false });
    assert.equal(await runShopNotices({ now: ist(13) }), 0);
});
