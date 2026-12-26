/**
 * The questions the panels ask most are answered from an index, not by reading every order or photo.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/indexes.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');

const { default: Order } = await import('../models/orders/order.js');
const { default: OrderProduct } = await import('../models/orders/orderProduct.js');
const { default: ProductImage } = await import('../models/products/productImage.js');
const { default: ProductDescription } = await import('../models/products/productDescription.js');

const ids = (n) => Array.from({ length: n }, () => new mongoose.Types.ObjectId());
const sellers = ids(40); const buyers = ids(100); const lines = ids(2000);
const day = (i) => new Date(1.7e12 + i * 1e6);
const plan = async (q) => (await q.explain('executionStats')).executionStats;
/** Reads what it returns, and at most one more. */
const direct = async (q) => { const s = await plan(q); assert.ok(s.totalDocsExamined <= s.nReturned + 1, `read ${s.totalDocsExamined} for ${s.nReturned}`); assert.ok(s.nReturned > 0, 'found nothing'); };

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('indexes'));
    await Promise.all([Order, OrderProduct, ProductImage, ProductDescription].map((m) => m.init()));
    await Order.collection.insertMany(lines.map((line, i) => ({ order_number: `T${i}`, seller_id: sellers[i % 40], customer_id: buyers[i % 100], orderProduct: line, status: Math.floor(i / 40) % 4 ? 'delivered' : 'pending', createdAt: day(i) })));
    await OrderProduct.collection.insertMany(lines.map((_id, i) => ({ _id, order_id: new mongoose.Types.ObjectId(), sellerId: sellers[i % 40], createdAt: day(i) })));
    for (const m of [ProductImage, ProductDescription]) await m.collection.insertMany(Array.from({ length: 500 }, (_, i) => ({ product_id: `P${i}` })));
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });

test('a seller’s orders of one kind, newest first', () => direct(Order.find({ seller_id: sellers[0], status: 'pending' }).sort({ createdAt: -1 }).limit(25)));
test('a seller’s orders, newest first', () => direct(Order.find({ seller_id: sellers[0] }).sort({ createdAt: -1 }).limit(25)));
test('a buyer’s orders, newest first', () => direct(Order.find({ customer_id: buyers[3] }).sort({ createdAt: -1 }).limit(15)));
test('Admin’s orders of one kind, newest first', () => direct(Order.find({ status: 'pending' }).sort({ createdAt: -1 }).limit(25)));
test('Admin’s newest orders', () => direct(Order.find({}).sort({ createdAt: -1 }).limit(25)));
test('the orders of a dashboard’s lines', () => direct(Order.find({ orderProduct: { $in: lines.slice(10, 15) } })));
test('a seller’s lines of a week', () => direct(OrderProduct.find({ sellerId: sellers[1], createdAt: { $gte: day(400), $lte: day(900) } })));
test('a product’s photos', () => direct(ProductImage.find({ product_id: 'P250' })));
test('a product’s texts', () => direct(ProductDescription.find({ product_id: { $in: ['P250', 'P251'] } })));
