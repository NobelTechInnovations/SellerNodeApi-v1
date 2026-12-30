/**
 * The catalogue on its way to the shop: many changes travel together, in the right order, none is lost, private fields stay here.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/catalog-publisher.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { countQueries, watched } from './helpers/queries.mjs';

const { MongoMemoryReplSet } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { NODE_ENV: 'test', EVENTS_ENABLED: 'false', CATALOG_LEASE_RENEW_MS: '500' });
const { askForCatalog, startCatalogPublisher } = await import('../events/catalogPublisher.js');

let replSet; let publisher;
const quiet = { log() {}, warn: console.warn };
const coll = (name) => mongoose.connection.db.collection(name);
const until = async (what, fn) => { for (let i = 0; i < 800; i += 1) { if (await fn()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`never happened: ${what}`); };
const start = async () => { publisher = startCatalogPublisher({ logger: quiet }); await until('it listens', () => publisher.status().mode === 'streaming'); };
/** What the shop will get, in the order it leaves (relay.js). */
const sent = async () => (await coll('outbox_events').find({ topic: 'oykloom.catalog' }).sort({ created_at: 1, _id: 1 }).toArray()).map((r) => JSON.parse(r.payload));
const products = (n, of) => Array.from({ length: n }, (_, i) => ({ product_id: `${of}-${i}`, slug: `${of}-${i}` }));

before(async () => {
    replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
    await mongoose.connect(watched(replSet.getUri('catalog')));
});
after(async () => { await publisher?.stop(); await mongoose.disconnect(); await replSet?.stop(); });

test('everything there is goes out first, in a few steps', async () => {
    await coll('products').insertMany(products(450, 'first'));
    await coll('sellerbusinessdetails').insertOne({ business_name: 'Sharma Store', business_identity_number: '08AAAAA0000A1Z5' });
    const r = await countQueries(start);
    const events = await sent();
    assert.deepEqual([events.length, new Set(events.map((e) => e.key)).size], [451, 451]);
    assert.deepEqual(Object.keys(events.find((e) => e.data.collection === 'sellerbusinessdetails').data.doc).sort(), ['_id', 'business_name'], 'the tax number stays here');
    assert.ok(r.touched('outbox_events') <= 6, `${r.touched('outbox_events')} writes for 451 documents`);
});

test('a big load goes out in a few steps', async () => {
    const before = (await sent()).length; const already = publisher.status().published;
    const r = await countQueries(async () => {
        await coll('products').insertMany(products(600, 'load'));
        await until('all 600 are out', () => publisher.status().published - already >= 600);
    });
    assert.equal((await sent()).length - before, 600);
    assert.ok(r.touched('outbox_events') + r.touched('cdc_offsets') <= 20, `${r.touched('outbox_events')} + ${r.touched('cdc_offsets')} writes for 600 changes`);
});

test('whatever happened to a document, its last change is the last thing the shop hears', async () => {
    const some = products(60, 'short');
    await coll('products').insertMany(some);
    await coll('products').updateMany({ product_id: /^short-/ }, { $set: { slug: 'changed' } });
    await coll('products').deleteMany({ product_id: { $in: some.slice(0, 30).map((p) => p.product_id) } });
    const last = async () => { const m = new Map(); for (const e of await sent()) m.set(e.key, e); return some.map((p) => m.get(`products:${p._id}`)); };
    await until('all are out', async () => { const l = await last(); return l.slice(0, 30).every((e) => e?.type === 'catalog.delete') && l.slice(30).every((e) => e?.data.doc?.slug === 'changed'); });
    await new Promise((r) => setTimeout(r, 1500)); // nothing older comes after it
    const l = await last();
    assert.ok(l.slice(0, 30).every((e) => e.type === 'catalog.delete') && l.slice(30).every((e) => e.data.doc.slug === 'changed'));
});

test('after a stop it goes on where it was: nothing twice, nothing missing', async () => {
    await publisher.stop();
    const before = (await sent()).length;
    await coll('products').insertMany(products(5, 'later'));
    await start();
    await until('the five are out', async () => (await sent()).length >= before + 5);
    assert.deepEqual((await sent()).slice(before).map((e) => e.data.doc.product_id).sort(), products(5, 'later').map((p) => p.product_id));
});

test('a service that is new to the catalogue asks for it: what it named goes out again, and what changes meanwhile comes after it', async () => {
    await coll('shopoffers').insertOne({ product_id: 'first-0', price: 10 });
    await coll('admins').insertOne({ email: 'x@oykloom.com' });
    await until('the offer is out', async () => (await sent()).some((e) => e.data.collection === 'shopoffers'));
    const before = (await sent()).length;
    await Promise.all([1, 2].map(() => askForCatalog({ data: { by: 'quick-service', collections: ['shopoffers', 'sellerbusinessdetails', 'admins'] } })));
    const since = async () => (await sent()).slice(before);
    await until('both are out again', async () => (await since()).length >= 2);
    await until('it listens again', () => publisher.status().mode === 'streaming');
    await coll('shopoffers').updateOne({ product_id: 'first-0' }, { $set: { price: 12 } });
    await until('the new price is out', async () => (await since()).some((e) => Number(e.data.doc.price?.$numberInt) === 12));
    const events = await since();
    assert.deepEqual(events.map((e) => e.data.collection).sort(), ['sellerbusinessdetails', 'shopoffers', 'shopoffers'], 'once, and nothing that isn’t catalogue');
    assert.equal(events.at(-1).data.doc.price.$numberInt, '12');
    for (const collections of [[], ['admins'], 'products', undefined]) await askForCatalog({ data: { collections } });
    await new Promise((r) => setTimeout(r, 1500));
    assert.equal((await since()).length, 3);
});
