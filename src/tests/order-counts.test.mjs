/**
 * The numbers on the tabs of Admin's order page: counted once for everybody who looks, right at once after a change.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/order-counts.test.mjs  (needs redis-server)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { countQueries, watched } from './helpers/queries.mjs';
import { startRedis } from '../../../../tests/e2e/redisServer.mjs';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const redis = await startRedis();
Object.assign(process.env, { NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1', REDIS_URL: redis.url });

const { closeRedis, getCacheRedis } = await import('@oykloom/events/fast');
const { listOrders } = await import('../modules/admin/controllers/orderController.js');
const { changeOrderStatus } = await import('../events/orderEvents.js');
const { default: Order } = await import('../models/orders/order.js');

let mongod; const seller = new mongoose.Types.ObjectId();
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(watched(mongod.getUri('order_counts')));
    const add = (n, status, delivery_type) => Order.collection.insertOne({ order_number: `OK-${n}`, seller_id: seller, status, final_amount: 100, createdAt: new Date(), ...(delivery_type ? { delivery_type } : {}) });
    await add(1, 'pending', 'same_day'); await add(2, 'pending'); await add(3, 'delivered', 'standard');
    while (!getCacheRedis()) await new Promise((r) => setTimeout(r, 20));
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); await closeRedis(); redis.stop(); });

const list = (query = {}) => countQueries(() => new Promise((resolve) => {
    const res = { status: () => res, json: (body) => resolve(body.data) };
    listOrders({ query }, res);
}));

test('the tabs are counted once; the list itself is read every time', async () => {
    const first = await list();
    assert.deepEqual(first.result.summary, { same_day: 2, standard: 1, by_status: { pending: 2, delivered: 1 } });
    const again = await list({ status: 'delivered' });
    assert.deepEqual([again.result.summary, again.result.orders.length, again.touched('orders')], [first.result.summary, 1, 2]);
});

test('after a change the tabs are right at once', async () => {
    await list();
    const r = await changeOrderStatus(await Order.findOne({ order_number: 'OK-1' }), 'cancelled', { by: 'admin', reason: 'Asked by phone' });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual((await list()).result.summary.by_status, { pending: 1, cancelled: 1, delivered: 1 });
});
