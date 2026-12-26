/**
 * Category lists ask the database a few times, however many categories there are.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/categories.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { countQueries, watched } from './helpers/queries.mjs';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');

const { default: Category } = await import('../models/products/category.js');
const seller = await import('../modules/seller/controllers/categoryController.js');
const admin = await import('../modules/admin/controllers/categoryController.js');
const app = await import('../modules/admin/controllers/mobileController.js');

let mongod; const id = {};
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(watched(mongod.getUri('categories')));
    const put = async (name, parent = null) => { id[name] = (await Category.collection.insertOne({ name, slug: name, parent: parent && id[parent], status: 'active', sort_order: 0, createdAt: new Date() })).insertedId; };
    for (const top of ['food', 'home', 'toys']) await put(top);
    for (let i = 0; i < 12; i += 1) await put(`food-${i}`, 'food');
    for (const leaf of ['rice', 'oil']) await put(leaf, 'food-3');
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });

const ask = (handler, req = {}) => countQueries(() => new Promise((resolve, reject) => {
    const res = { status: () => res, json: (body) => resolve(body.data) };
    handler({ params: {}, query: {}, ...req }, res).catch(reject);
}));

test('the seller’s departments, with a mark on those that go deeper', async () => {
    const r = await ask(seller.getCategories);
    assert.deepEqual(r.result.categories.map((c) => [c.name, c.hasChildren]), [['food', true], ['home', false], ['toys', false]]);
    assert.ok(r.count <= 2, `${r.count} questions`);
});
test('the seller’s subcategories', async () => {
    const r = await ask(seller.getSubCategories, { params: { category_id: String(id.food) } });
    assert.equal(r.result.categories.length, 12);
    assert.deepEqual(r.result.categories.filter((c) => c.hasChildren).map((c) => c.name), ['food-3']);
    assert.ok(r.count <= 3, `${r.count} questions`);
});
test('Admin’s subcategories with what is below each', async () => {
    const r = await ask(admin.getSubCategories, { params: { parent_id: String(id.food) }, query: { limit: '50' } });
    assert.equal(r.result.categories.length, 12);
    assert.deepEqual(r.result.categories.find((c) => c.name === 'food-3').subcategories.map((c) => c.name), ['rice', 'oil']);
    assert.deepEqual(r.result.categories.find((c) => c.name === 'food-4').subcategories, []);
    assert.ok(r.count <= 4, `${r.count} questions`);
});
test('the app’s list of every category with its parent', async () => {
    const r = await ask(app.sendAllCategoryToMobileApp);
    assert.equal(Object.keys(r.result).length, 17);
    assert.deepEqual([r.result[id.rice].parentCategoryName, String(r.result[id.rice].parentCategoryId), r.result[id.food].parentCategoryName], ['food-3', String(id['food-3']), null]);
    assert.equal(r.count, 1);
});
