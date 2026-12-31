/**
 * Which shops a buyer runs themselves (31 Dec 2026): found by the number or email of both accounts, and told to the
 * services that sell (customer.shops_set) without the seller's number.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/own-shops.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const mongo = await MongoMemoryServer.create();
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', KAFKA_BROKERS: '127.0.0.1:1' });
const { storeBuyerAccount } = await import('../events/customerEvents.js');
const { matchSellers } = await import('../services/shops/ownShops.js');
const { default: User } = await import('../models/users/user.js');
before(() => mongoose.connect(mongo.getUri('own_shops')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

const id = (n) => `65f0000000000000000000${String(n).padStart(2, '0')}`;
let minute = 0;
const buyer = (n, over) => storeBuyerAccount({ data: { customer_id: id(n), phone: `90000000${String(n).padStart(2, '0')}`, name: 'B', email: null, account_status: 'good', updated_at: new Date(Date.UTC(2026, 11, 31, 10, minute += 1)).toISOString(), ...over } });
const seller = (n, over) => User.create({ name: `Seller ${n}`, phone: `90000000${String(n).padStart(2, '0')}`, status: 'active', ...over });
const col = () => mongoose.connection.db.collection('outbox_events');
/** What was told since the last look: [[buyer, shops]] */
async function told() {
    const rows = await col().find({ type: 'customer.shops_set' }).sort({ created_at: 1 }).toArray();
    await col().deleteMany({});
    return rows.map((r) => { const { data } = JSON.parse(r.payload); return [data.customer_id, data.shops]; });
}

test('a buyer signs in with the number of their shop: told once, and never the seller’s number', async () => {
    const shop = await seller(1);
    await seller(2);
    await buyer(1, { phone: '+919000000001' });
    const rows = await col().find({ type: 'customer.shops_set' }).toArray();
    assert.equal(rows.length, 1);
    assert.ok(!rows[0].payload.includes('9000000001'));
    assert.deepEqual(await told(), [[id(1), [String(shop._id)]]]);
    await buyer(1, { name: 'Another name' });
    await buyer(9);
    assert.deepEqual(await told(), [], 'nothing new, and nothing about who has no shop');
});

test('the same email counts too, also the one of Google', async () => {
    const [mail, google] = [await seller(3, { email: 'Asha@Test.local' }), await seller(4, { google: { sub: 'g4', email: 'asha@gmail.test' } })];
    await buyer(5, { email: 'asha@test.local' });
    await buyer(6, { email: 'ASHA@gmail.test' });
    assert.deepEqual(await told(), [[id(5), [String(mail._id)]], [id(6), [String(google._id)]]]);
});

test('a seller signs up after the buyer, changes the number, and closes the shop', async () => {
    const start = new Date();
    await buyer(7);
    assert.deepEqual(await told(), []);
    const shop = await seller(7);
    await matchSellers({ since: start });
    assert.deepEqual(await told(), [[id(7), [String(shop._id)]]]);
    await matchSellers({ since: start });
    assert.deepEqual(await told(), [], 'told already');
    await User.updateOne({ _id: shop._id }, { $set: { phone: '9000000077' } });
    await matchSellers({ since: start });
    assert.deepEqual(await told(), [[id(7), []]], 'it is no longer theirs');
    await User.updateOne({ _id: shop._id }, { $set: { phone: '9000000007' } });
    await matchSellers({ since: start });
    await told();
    await User.updateOne({ _id: shop._id }, { $set: { deleted_at: new Date() } });
    await matchSellers({ since: start });
    assert.deepEqual(await told(), [[id(7), []]]);
});

test('the first run finds everybody who was here before', async () => {
    await mongoose.connection.db.collection('buyer_shops').deleteMany({});
    await matchSellers({ since: new Date(0) });
    assert.deepEqual((await told()).map(([b]) => b).sort(), [id(1), id(5), id(6)]);
});

test('a deleted buyer account owns nothing any more', async () => {
    await buyer(1, { phone: null, name: null, email: null, account_status: 'deleted' });
    assert.deepEqual(await told(), [[id(1), []]]);
});
