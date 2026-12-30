/**
 * Café orders (OYF-…) belong to cafe-service and Quick Orders (OYQ-…) to quick-service; their driver events share the orders topic, and the
 * seller DB must never act on them, even if a seller order happened to carry the same number.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/cafe-orders-ignored.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { EVENTS } from '@oykloom/events';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
process.env.NODE_ENV = 'test';
process.env.KAFKA_BROKERS = '127.0.0.1:1';

const { applyDeliveryEvent } = await import('../events/orderEvents.js');
const { default: Order } = await import('../models/orders/order.js');

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('cafe_ignored_seller'));
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });

for (const number of ['OYF-250001', 'OYQ-250001']) test(`driver events for ${number} leave seller orders alone`, async () => {
    await Order.collection.insertOne({ order_number: number, seller_id: new mongoose.Types.ObjectId(), status: 'ready_to_ship', final_amount: 100 });
    for (const type of [EVENTS.DELIVERY_JOB_CREATED, EVENTS.DELIVERY_ASSIGNED, EVENTS.DELIVERY_PICKED_UP, EVENTS.DELIVERY_DELIVERED, EVENTS.DELIVERY_FAILED]) {
        await applyDeliveryEvent({ type, data: { order_number: number, job_id: 'j1', store_otp: '111111', driver: { id: 'd1', name: 'Ravi' }, reason: 'customer_refused' } });
    }
    const o = await Order.findOne({ order_number: number }).lean();
    assert.equal(o.status, 'ready_to_ship');
    assert.equal(o.extra, undefined);
});
