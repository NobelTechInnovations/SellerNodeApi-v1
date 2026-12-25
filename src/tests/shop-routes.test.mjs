/**
 * Shared items as the two pages ask for them: a shop browses by category and ticks many,
 * staff filter what still needs work. Through the real routes, against an in-memory MongoDB.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/shop-routes.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const { MongoMemoryReplSet } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });

const { default: shopRoutes } = await import('../modules/seller/routes/shopRoutes.js');
const admin = await import('../modules/admin/routes/sharedCatalogRoutes.js');
const { decideBrand } = await import('../services/catalog/brandRules.js');
const { addSharedCard } = await import('../services/shops/sharedCatalog.js');
const model = async (at) => (await import(`../models/${at}.js`)).default;
const [Admin, User, Business, Category] = await Promise.all(['admin/Admin', 'users/user', 'users/sellerBusinessDetails', 'products/category'].map(model));

const realLog = console.log;
let mongo; let server; let base; let snacks; let chips; let soap; let shops; let staff; let support;
const tokenOf = (id) => jwt.sign({ id: String(id) }, process.env.JWT_SECRET);
async function call(token, method, at, body) {
    const res = await fetch(base + at, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, ...(await res.json()) };
}
const ok = async (...a) => { const r = await call(...a); assert.ok(r.success, JSON.stringify(r)); return r.data; };
const PHOTO = 'https://files.example.test/lays.webp';
const card = (title, more = {}) => addSharedCard({ title, brand: "Lay's", pack_size: '52 g', category_id: String(chips._id), ...more });
const titles = (r) => r.cards.map((c) => c.title);

before(async () => {
    console.log = () => {}; // the auth middleware logs every token check
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri('shop_routes'));
    await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
    const app = express().use(express.json());
    app.use('/shop', shopRoutes).use('/shared-catalog', admin.sharedCatalogRoutes).use('/shops', admin.shopRoutes);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { console.log = realLog; server?.close(); await mongoose.disconnect(); await mongo?.stop(); });
beforeEach(async () => {
    await Promise.all((await mongoose.connection.db.collections()).map((c) => c.deleteMany({})));
    const root = await Category.create({ name: 'Grocery', slug: 'grocery', status: 'active' });
    const under = (parent, name, more) => Category.create({ name, slug: name.toLowerCase().replace(/\W+/g, '-'), status: 'active', parent: parent._id, ancestors: [...parent.ancestors, parent._id], ...more });
    snacks = await under(root, 'Snacks & Namkeen', { stand_in: 'https://files.example.test/snacks.webp' });
    chips = await under(snacks, 'Chips & Crisps');
    soap = await under(await under(root, 'Household'), 'Soap', { stand_in: 'https://files.example.test/soap.webp' });
    shops = await Promise.all([1, 2, 3, 4].map(async (i) => {
        const u = new User({ name: `Shop ${i}`, email: `shop${i}@example.test`, phone: `900001000${i}`, status: 'active' });
        await User.collection.insertOne(u.toObject()); // past the slow password hashing
        await Business.collection.insertOne({ seller_id: u._id, business_name: `Kirana ${i}`, pincode: '110001' });
        return { id: String(u._id), token: tokenOf(u._id) };
    }));
    [staff, support] = await Promise.all(['manager', 'support'].map(async (role) => {
        const a = new Admin({ name: role, email: `${role}@example.test`, role });
        await Admin.collection.insertOne({ ...a.toObject(), is_active: true, status: 'active' });
        return tokenOf(a._id);
    }));
    await decideBrand("Lay's", { kind: 'open' });
});

test('a shop sees the categories with how many items each has, and how many it has already', async () => {
    const a = await card('Classic Salted Chips');
    await card('Magic Masala Chips');
    await card('Neem Soap', { category_id: String(soap._id), brand: null, no_brand: true });
    await ok(shops[0].token, 'POST', '/shop/items', { product_id: a, mrp: 20, price: 19, stock: 5 });
    const got = await ok(shops[0].token, 'GET', '/shop/categories');
    assert.deepEqual(got.map((c) => [c.name, c.items, c.mine]), [['Household', 1, 0], ['Snacks & Namkeen', 2, 1]]);
    assert.deepEqual(got[1].children.map((c) => [c.name, c.items, c.mine]), [['Chips & Crisps', 2, 1]]);
    assert.equal(got[1].image, 'https://files.example.test/snacks.webp', 'the drawing, while the category has no picture');
    assert.equal(got[1].children[0].image, 'https://files.example.test/snacks.webp', 'the section’s, when it has none of its own');
    assert.equal(got[0].image, 'https://files.example.test/soap.webp', 'a section without a drawing shows its first category’s');
});

test('a shop can suggest an item of a kind the list doesn’t have yet', async () => {
    const root = (more) => Category.create({ status: 'active', slug: more.name.toLowerCase(), ...more });
    await root({ name: 'Books', sort_order: 9 });
    await root({ name: 'Fashion', sort_order: 5 });
    await root({ name: 'Toys', status: 'inactive' });
    assert.deepEqual(await ok(shops[0].token, 'GET', '/shop/categories'), [], 'nothing to browse yet');
    const departments = await ok(shops[0].token, 'GET', '/shop/departments');
    assert.deepEqual(departments.map((d) => d.name), ['Grocery', 'Fashion', 'Books']);
    await ok(shops[0].token, 'POST', '/shop/suggest', { title: 'Black umbrella', no_brand: true, pack_size: '1 pc', category_id: departments[1].id });
    const { cards } = await ok(staff, 'GET', '/shared-catalog?status=in-review');
    assert.deepEqual(cards.map((c) => [c.title, c.category]), [['Black umbrella', 'Fashion']]);
    const moved = await ok(staff, 'PATCH', `/shared-catalog/${cards[0].product_id}`, { category_id: String(soap._id), status: 'published' });
    assert.deepEqual([moved.category, moved.status], ['Soap', 'published'], 'staff put it in the right place');
});

test('a shop browses one category by name, without what it has, or only everyday items', async () => {
    const a = await card('Tangy Tomato Chips', { starter: true });
    await card('Magic Masala Chips', { starter: true });
    await card('Classic Salted Chips');
    await card('Neem Soap', { category_id: String(soap._id), brand: null, no_brand: true, starter: true });
    await ok(shops[0].token, 'POST', '/shop/items', { product_id: a, mrp: 20, price: 19 });
    const of = async (q) => titles(await ok(shops[0].token, 'GET', `/shop/catalog?${q}`));
    assert.deepEqual(await of(`category_id=${snacks._id}&sort=title`), ['Classic Salted Chips', 'Magic Masala Chips', 'Tangy Tomato Chips']);
    assert.deepEqual(await of(`category_id=${snacks._id}&sort=title&hide_mine=1`), ['Classic Salted Chips', 'Magic Masala Chips']);
    assert.deepEqual(await of('starter=1&sort=title&hide_mine=1'), ['Magic Masala Chips', 'Neem Soap']);
    assert.deepEqual(await of(`category_id=${snacks._id}&sort=everyday`), ['Magic Masala Chips', 'Tangy Tomato Chips', 'Classic Salted Chips'], 'everyday items first');
});

test('an item without a photo comes with the drawing of its category, or of the section above', async () => {
    await card('Classic Salted Chips');
    await card('Magic Masala Chips', { image_url: PHOTO });
    await card('Neem Soap', { category_id: String(soap._id), brand: null, no_brand: true });
    const { cards } = await ok(shops[0].token, 'GET', '/shop/catalog?sort=title');
    assert.deepEqual(cards.map((c) => [c.title, c.image, c.drawing]), [
        ['Classic Salted Chips', null, 'https://files.example.test/snacks.webp'],
        ['Magic Masala Chips', PHOTO, null],
        ['Neem Soap', null, 'https://files.example.test/soap.webp'],
    ]);
    await ok(shops[0].token, 'POST', '/shop/items', { product_id: cards[0].product_id, mrp: 20, price: 19 });
    const { items } = await ok(shops[0].token, 'GET', '/shop/items');
    assert.equal(items[0].card.drawing, 'https://files.example.test/snacks.webp', 'also in the shop’s own list');
});

test('staff filter: without a photo, without an MRP, everyday items', async () => {
    await card('Classic Salted Chips', { image_url: PHOTO, starter: true });
    await card('Magic Masala Chips', { mrp: 20, mrp_source: 'pack seen by staff' });
    await card('Loose Peanuts', { brand: null, no_brand: true, loose: true, image_url: PHOTO });
    const of = async (q) => titles(await ok(support, 'GET', `/shared-catalog?sort=title&${q}`));
    assert.deepEqual(await of('photo=none'), ['Magic Masala Chips']);
    assert.deepEqual(await of('mrp=none'), ['Classic Salted Chips'], 'loose goods have none to miss');
    assert.deepEqual(await of('starter=1'), ['Classic Salted Chips']);
    assert.deepEqual(await of(`category_id=${chips._id}`), ['Classic Salted Chips', 'Loose Peanuts', 'Magic Masala Chips']);
});

test('an MRP far from the other shops’ is shown to staff, who can accept it; the shop itself can’t', async () => {
    const id = await card('Classic Salted Chips');
    for (const s of shops.slice(0, 3)) await ok(s.token, 'POST', '/shop/items', { product_id: id, mrp: 20, price: 20, stock: 3 });
    const asked = await call(shops[3].token, 'POST', '/shop/items', { product_id: id, mrp: 40, price: 38, stock: 3 });
    assert.deepEqual([asked.status, asked.code, asked.middle], [409, 'check_mrp', 20]);
    await ok(shops[3].token, 'POST', '/shop/items', { product_id: id, mrp: 40, price: 38, stock: 3, mrp_checked: true });

    assert.deepEqual(titles(await ok(staff, 'GET', '/shared-catalog?mrp=odd')), ['Classic Salted Chips']);
    const odd = async () => (await ok(staff, 'GET', `/shared-catalog/${id}/shops`)).filter((o) => o.mrp_odd).map((o) => [o.shop, o.mrp, o.price]);
    assert.deepEqual(await odd(), [['Kirana 4', 40, 38]]);
    await call(shops[3].token, 'PATCH', `/shop/items/${id}`, { mrp_ok: true });
    assert.equal((await odd()).length, 1, 'a shop can’t clear it itself');
    await ok(staff, 'PATCH', `/shops/${shops[3].id}/items/${id}`, { mrp_ok: true });
    assert.deepEqual(await odd(), []);
});

test('a new or renamed item is found by its name at once', async () => {
    const find = async (q) => titles(await ok(shops[0].token, 'GET', `/shop/catalog?q=${encodeURIComponent(q)}`));
    const id = await card('Classic Salted Chips');
    assert.deepEqual(await find('lays salted'), ['Classic Salted Chips']);
    await card('Magic Masala Chips');
    assert.deepEqual(await find('masala'), ['Magic Masala Chips']);
    await ok(staff, 'PATCH', `/shared-catalog/${id}`, { title: 'Cream & Onion Chips' });
    assert.deepEqual(await find('onion'), ['Cream & Onion Chips']);
    assert.deepEqual(await find('salted'), []);
});

test('a shop finds an item in its own list by any words of its name or brand', async () => {
    for (const title of ['Classic Salted Chips', 'Magic Masala Chips']) await ok(shops[0].token, 'POST', '/shop/items', { product_id: await card(title, { barcode: title.startsWith('Classic') ? '8901491101837' : undefined }), mrp: 20, price: 19 });
    const find = async (q) => (await ok(shops[0].token, 'GET', `/shop/items?q=${encodeURIComponent(q)}`)).items.map((i) => i.card.title);
    assert.deepEqual(await find('lays masala'), ['Magic Masala Chips']);
    assert.deepEqual(await find('8901491101837'), ['Classic Salted Chips']);
    assert.deepEqual(await find('soap'), []);
});

test('ticking an item the shop already has says so, and its numbers stay', async () => {
    const id = await card('Classic Salted Chips');
    await ok(shops[0].token, 'POST', '/shop/items', { product_id: id, mrp: 20, price: 19, stock: 7 });
    const got = await ok(shops[0].token, 'POST', '/shop/items/bulk', { items: [{ product_id: id, stock: 0 }] });
    assert.equal(got.added, 0);
    assert.equal(got.skipped[0].code, 'have');
    const { items } = await ok(shops[0].token, 'GET', '/shop/items');
    assert.deepEqual([items[0].price, items[0].stock], [19, 7]);
});

test('staff sign up a shop with the everyday items of whole sections', async () => {
    const { decideBrand: decide } = await import('../services/catalog/brandRules.js');
    await decide('Parle', { kind: 'open' });
    await card('Magic Masala Chips', { starter: true });
    await card('Classic Salted Chips');
    await card('Neem Soap', { category_id: String(soap._id), brand: null, no_brand: true, starter: true });
    const own = await card('Tangy Tomato Chips', { starter: true });
    const cats = await ok(staff, 'GET', '/shared-catalog/categories');
    assert.deepEqual(cats.map((c) => [c.name, c.items, c.everyday]), [['Household', 1, 1], ['Snacks & Namkeen', 3, 2]]);

    const shop = { owner_name: 'Asha', shop_name: 'Asha Kirana', address: '4 Station Road', pincode: '110001', lat: 28.6, lng: 77.2, radius_km: 3 };
    const made = await ok(staff, 'POST', '/shops/onboard', { ...shop, phone: '9000020001', starter_categories: [String(snacks._id)], product_ids: [own] });
    assert.deepEqual([made.starter_items.added, made.starter_items.skipped], [2, []], 'an item that is in both lists counts once');
    const { items } = await ok(staff, 'GET', `/shops/${made.seller_id}`);
    assert.deepEqual(items.map((i) => i.card.title).sort(), ['Magic Masala Chips', 'Tangy Tomato Chips']);
    assert.ok(items.every((i) => i.needs_price), 'on its list, not on sale before it has a price');
});

test('more than 300 starter items go in too', async () => {
    const { default: Product } = await import('../models/products/product.js');
    const ids = Array.from({ length: 320 }, (_, i) => `many-${i}`);
    await Product.collection.insertMany(ids.map((id) => ({ product_id: id, unified_sku: id, slug: id, slug_hash: id, catalog: 'shared', status: 'published', deleted_at: null, starter: true, category_id: chips._id, pack_size: '50 g', brand: "Lay's" })));
    const made = await ok(staff, 'POST', '/shops/onboard', { owner_name: 'Asha', shop_name: 'Asha Kirana', address: '4 Station Road', pincode: '110001', lat: 28.6, lng: 77.2, radius_km: 3, phone: '9000020002', starter_categories: [String(chips._id)] });
    assert.equal(made.starter_items.added, 320);
});

test('items still without a price come by category and name, small packs first, so a shop can walk along its shelf', async () => {
    const ids = [
        await card('Magic Masala Chips', { pack_size: '50 g' }),
        await card('Neem Soap', { category_id: String(soap._id), brand: null, no_brand: true, pack_size: '75 g' }),
        await card('Classic Salted Chips'),
        await card('Magic Masala Chips', { pack_size: '125 g' }),
    ];
    await ok(shops[0].token, 'POST', '/shop/items/bulk', { items: ids.map((id) => ({ product_id: id, stock: 0 })) });
    const { items } = await ok(shops[0].token, 'GET', '/shop/items?filter=price');
    assert.deepEqual(items.map((i) => `${i.card.title} ${i.card.pack_size}`), ['Classic Salted Chips 52 g', 'Magic Masala Chips 50 g', 'Magic Masala Chips 125 g', 'Neem Soap 75 g']);
});
