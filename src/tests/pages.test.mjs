/**
 * Staff and seller lists never send more than their page, whatever is asked for.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/pages.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { pageOf } from '../utils/page.js';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const { getAttributes } = await import('../modules/admin/controllers/attributeController.js');
const { getAttributeOptions } = await import('../modules/admin/controllers/attributeOptionController.js');
const { getSubCategories } = await import('../modules/admin/controllers/categoryController.js');
const { listProducts } = await import('../modules/admin/controllers/catalogAdminController.js');
const { photo } = await import('@oykloom/events/photos');
const { getAllSellers, getSellerProducts } = await import('../modules/admin/controllers/sellerController.js');
const { getQueries } = await import('../modules/seller/controllers/supportController.js');
const coll = (name) => mongoose.connection.db.collection(name);
const seller = new mongoose.Types.ObjectId(); const parent = new mongoose.Types.ObjectId(); const attribute = new mongoose.Types.ObjectId();

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('pages'));
    const many = (n, make) => Array.from({ length: n }, (_, i) => ({ createdAt: new Date(Date.UTC(2026, 11, 25) - i * 60_000), ...make(i) }));
    await coll('attributes').insertMany([{ _id: attribute, name: 'Size', createdAt: new Date() }, ...many(299, (i) => ({ name: `A${i}` }))]);
    await coll('attributeoptions').insertMany(many(130, (i) => ({ attributeId: attribute, name: `O${i}` })));
    await coll('categories').insertMany([{ _id: parent, name: 'Home', slug: 'home' }, ...many(130, (i) => ({ name: `C${i}`, slug: `c${i}`, parent }))]);
    await coll('users').insertMany(many(60, (i) => ({ name: `S${i}`, phone: `98${i}`, status: 'active', deleted_at: null })));
    await coll('supportqueries').insertMany(many(130, (i) => ({ sellerId: seller, subject: `Q${i}`, status: 'open' })));
    const products = many(60, (i) => ({ _id: new mongoose.Types.ObjectId(), product_id: `P${i}`, slug: `p${i}`, slug_hash: `p${i}`, unified_sku: `U${i}`, status: 'published', deleted_at: null }));
    await coll('products').insertMany(products);
    await coll('productsellerskus').insertMany(products.map((p) => ({ product_id: p.product_id, product: p._id, seller_id: seller, snapzo_sku: `S-${p.product_id}`, deleted_at: null, createdAt: p.createdAt })));
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });

const ask = (handler, query = {}, params = {}) => new Promise((resolve) => {
    const res = { status: () => res, json: (body) => resolve(JSON.parse(JSON.stringify(body)).data) };
    handler({ query, params, user: { _id: seller } }, res);
});

test('Admin’s product list brings a tiny photo next to the original', async () => {
    const image = 'https://media.test/p7.jpg';
    await coll('productimages').insertOne({ product_id: 'P7', thumbnail_image: image });
    Object.assign(process.env, { PHOTO_SECRET: 'only-for-this-test', PHOTO_BASE_URL: 'https://api.test.local/img' });
    try {
        const { products } = await ask(listProducts, { limit: '20' });
        const [p7, p8] = ['P7', 'P8'].map((id) => products.find((p) => p.product_id === id));
        assert.deepEqual([p7.image, p7.thumb, p8.image, p8.thumb], [image, photo(image, 160), null, null]);
    } finally { delete process.env.PHOTO_SECRET; delete process.env.PHOTO_BASE_URL; }
});

test('nobody can ask for a million rows', () => {
    assert.deepEqual(pageOf({ page: '3', limit: '1000000' }), { page: 3, limit: 100, skip: 200 });
    assert.deepEqual(pageOf({}, { def: 10 }), { page: 1, limit: 10, skip: 0 });
    for (const odd of ['-2', '0', 'x', '1e999', { $gt: 0 }]) assert.deepEqual(pageOf({ page: odd, limit: odd }), { page: 1, limit: odd === '1e999' ? 1 : 25, skip: 0 }, String(odd));
});

test('Admin still gets all attributes in one go, and 500 shops for the map', async () => {
    const all = await ask(getAttributes, { limit: '1000' });
    assert.deepEqual([all.attributes.length, all.pagination], [300, { total: 300, page: 1, limit: 1000, pages: 1 }]);
    assert.deepEqual((await ask(getAllSellers, { limit: '500' })).pagination, { total: 60, page: 1, limit: 500, totalPages: 1 });
});

test('every list keeps its usual page, and its most', async () => {
    const far = { limit: '999999' };
    const sizes = async (handler, key, params) => [(await ask(handler, {}, params))[key].length, (await ask(handler, far, params))[key].length];
    assert.deepEqual(await sizes(getAttributes, 'attributes'), [10, 300]);
    assert.deepEqual(await sizes(getAttributeOptions, 'attributeOptions'), [10, 130]);
    assert.deepEqual(await sizes(getSubCategories, 'categories', { parent_id: String(parent) }), [10, 100]);
    assert.deepEqual(await sizes(getAllSellers, 'sellers'), [50, 60]);
    assert.deepEqual(await sizes(getQueries, 'queries'), [10, 100]);
});

test('a shop’s products for staff: 25 a page, the newest first, each once', async () => {
    const at = async (page) => ask(getSellerProducts, { page }, { id: String(seller) });
    const [one, two, three] = [await at(1), await at(2), await at(3)];
    assert.deepEqual([one, two, three].map((r) => r.products.length), [25, 25, 10]);
    assert.deepEqual([one.products[0].product_id, one.products[0].product.product_id, one.pagination], ['P0', 'P0', { total: 60, page: 1, limit: 25, totalPages: 3 }]);
    assert.equal(new Set([one, two, three].flatMap((r) => r.products.map((p) => p.product_id))).size, 60);
});
