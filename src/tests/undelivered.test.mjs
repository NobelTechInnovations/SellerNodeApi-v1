/**
 * The driver could not hand the order over (delivery.failed): it goes back to the shop.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/undelivered.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
process.env.NODE_ENV = 'test';
process.env.KAFKA_BROKERS = '127.0.0.1:1';

const { applyDeliveryEvent } = await import('../events/orderEvents.js');
const { orderDetail } = await import('../services/admin/orderControl.js');
const { sellerOrderView } = await import('../services/orders/buyerDetails.js');
const { default: Order } = await import('../models/orders/order.js');
const { default: ShopOffer } = await import('../models/shops/shopOffer.js');
const { default: ProductCombination } = await import('../models/products/productCombination.js');

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('undelivered_seller'));
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });

const seller = new mongoose.Types.ObjectId();
let n = 0;
async function order(status = 'out_for_delivery') {
    n += 1;
    const _id = new mongoose.Types.ObjectId();
    await ShopOffer.collection.insertOne({ seller_id: seller, product_id: `P${n}`, active: true, price: 5, mrp: 5, stock: 8 });
    await ProductCombination.collection.insertOne({ sku: `SKU-${n}`, stock: 3 });
    await Order.collection.insertOne({
        _id, order_number: `OK-${n}`, seller_id: seller, status, final_amount: 320, delivery_type: 'same_day', extra: { payment: { method: 'cod' } },
        stock: { reserved: true, released_at: null, lines: [{ kind: 'offer', seller_id: String(seller), product_id: `P${n}`, qty: 2 }, { kind: 'combination', sku: `SKU-${n}`, qty: 1 }] },
    });
    return { _id, number: `OK-${n}`, stock: async (i = n) => [(await ShopOffer.findOne({ product_id: `P${i}` }).lean()).stock, (await ProductCombination.findOne({ sku: `SKU-${i}` }).lean()).stock], i: n };
}
const failed = (number) => ({
    type: 'delivery.failed', occurredAt: '2026-12-16T10:00:00Z',
    data: { order_number: number, reason: 'customer_refused', note: 'Did not order it', location: { latitude: 19.07, longitude: 72.82 }, at: '2026-12-16T10:00:00Z', driver_id: 'd1', payment_method: 'cod' },
});

test('it goes back to the shop: the status, and its stock once, however often the event comes', async () => {
    const o = await order();
    await applyDeliveryEvent(failed(o.number));
    await applyDeliveryEvent(failed(o.number));
    assert.equal((await Order.findById(o._id).lean()).status, 'rto_return');
    assert.deepEqual(await o.stock(o.i), [10, 4]);
});

test('a first try that stopped before the stock went back is finished by the next one', async () => {
    const o = await order('rto_return');
    await applyDeliveryEvent(failed(o.number));
    assert.deepEqual(await o.stock(o.i), [10, 4]);
});

test('a late event does not touch an order that was delivered', async () => {
    const o = await order('delivered');
    await applyDeliveryEvent(failed(o.number));
    assert.equal((await Order.findById(o._id).lean()).status, 'delivered');
    assert.deepEqual(await o.stock(o.i), [8, 3]);
});

test('staff see why, when and where', async () => {
    const o = await order();
    await applyDeliveryEvent(failed(o.number));
    const d = await orderDetail(o.number);
    assert.equal(d.delivery.undelivered.reason, 'customer_refused');
    assert.equal(d.delivery.undelivered.text, 'The customer refused the order');
    assert.equal(d.delivery.undelivered.note, 'Did not order it');
    assert.deepEqual(d.delivery.undelivered.location, { latitude: 19.07, longitude: 72.82 });
    assert.ok(d.timeline.some((t) => t.label === 'Not delivered: the customer refused the order'));
});

test('the shop sees why and when, not the driver\'s note or where the buyer lives', async () => {
    const o = await order();
    await applyDeliveryEvent(failed(o.number));
    const saved = await Order.findById(o._id).lean();
    const { undelivered } = sellerOrderView(saved).extra.delivery;
    assert.equal(undelivered.text, 'The customer refused the order');
    assert.ok(undelivered.at);
    assert.deepEqual(Object.keys(undelivered).sort(), ['at', 'reason', 'text']);
    assert.equal(saved.extra.delivery.undelivered.note, 'Did not order it', 'the record itself is unchanged');
});
