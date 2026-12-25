/**
 * The brand rule where sellers, partner apps and staff meet it: saving a listing, the
 * brand field's hints, a paper for a brand, staff's brand list, a shop's suggestion.
 * Against an in-memory MongoDB (a replica set: saving a listing is a transaction), no network.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/brand-listings.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const { MongoMemoryReplSet } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', LISTING_REVIEW_MINUTES: '0', KAFKA_BROKERS: '127.0.0.1:1' });

const { default: productRoutes } = await import('../modules/seller/routes/productRoutes.js');
const { default: sellerBrandRoutes } = await import('../modules/seller/routes/brandRoutes.js');
const { default: shopRoutes } = await import('../modules/seller/routes/shopRoutes.js');
const { brandRoutes, brandPermissionRoutes } = await import('../modules/admin/routes/brandRoutes.js');
const { sharedCatalogRoutes } = await import('../modules/admin/routes/sharedCatalogRoutes.js');
const { upsertProduct } = await import('../modules/partner/products.js');
const { decideBrand } = await import('../services/catalog/brandRules.js');
const review = await import('../services/catalog/listingReview.js');
const photos = await import('../services/catalog/mainImage.js');
const model = async (at) => (await import(`../models/${at}.js`)).default;
const [Admin, User, Business, Category, Product, Meta, Brand, Check] = await Promise.all(
    ['admin/Admin', 'users/user', 'users/sellerBusinessDetails', 'products/category', 'products/product', 'products/productMeta', 'shops/brand', 'products/listingCheck'].map(model));

const quiet = { log() {}, warn() {} };
const realLog = console.log;
photos._setPhotoReader(async () => null); // the photo check has its own tests

let mongo; let server; let base; let shoes; let chips; let seller; let staff; let support;
const tokenOf = (id) => jwt.sign({ id: String(id) }, process.env.JWT_SECRET);
async function call(token, method, at, body) {
    const res = await fetch(base + at, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, ...(await res.json()) };
}
before(async () => {
    console.log = () => {}; // the auth middleware logs every token check
    mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
    await mongoose.connect(mongo.getUri('brand_listings'));
    await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
    const app = express().use(express.json());
    app.use('/product', productRoutes).use('/seller-brands', sellerBrandRoutes).use('/shop', shopRoutes);
    app.use('/brands', brandRoutes).use('/brand-permissions', brandPermissionRoutes).use('/shared-catalog', sharedCatalogRoutes);
    server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { console.log = realLog; server?.close(); await mongoose.disconnect(); await mongo?.stop(); });
beforeEach(async () => {
    await Promise.all((await mongoose.connection.db.collections()).map((c) => c.deleteMany({})));
    [shoes, chips] = await Category.create([{ name: 'Sports Shoes', slug: 'sports-shoes', status: 'active' }, { name: 'Chips & Crisps', slug: 'chips', status: 'active' }]);
    const u = new User({ name: 'Ravi', email: 'ravi@example.test', phone: '9000010001', status: 'active' });
    await User.collection.insertOne(u.toObject()); // past the slow password hashing
    await Business.collection.insertOne({ seller_id: u._id, business_name: 'Ravi Footwear' });
    seller = { id: u._id, token: tokenOf(u._id) };
    const people = await Promise.all(['manager', 'support'].map(async (role) => {
        const a = new Admin({ name: role, email: `${role}@example.test`, role });
        await Admin.collection.insertOne({ ...a.toObject(), is_active: true, status: 'active' });
        return tokenOf(a._id);
    }));
    [staff, support] = people;
    await decideBrand("Lay's", { kind: 'open' });
    await decideBrand('Nike', { kind: 'authorised' });
});

const TITLE = { title: 'Running shoes for men', description: 'Light mesh upper, rubber sole, sizes 6 to 11, with a box and a spare pair of laces.' };
const PAPER = 'https://files.example.test/documents/nike-letter.pdf';
const COLOURS = ['black', 'blue', 'grey', 'red', 'white', 'green'];
let n = 0;
/** Step 1 of the add page (title, photo, category), then step 2 (price, stock, brand). Every listing its own shoe: a seller's twins are refused. */
async function list(details, first = {}) {
    n += 1;
    const title = { ...TITLE, title: `Running shoes for men, ${COLOURS[n % 6]}, model ${n}` };
    const one = await call(seller.token, 'POST', '/product', { product: { category_id: String(shoes._id), ...first }, title, images: [`https://photos.example.test/${n}.jpg`] });
    assert.equal(one.status, 200, JSON.stringify(one));
    const id = one.data.product.product_id;
    const two = await save(id, details);
    return { id, ...two };
}
const save = (id, details) => call(seller.token, 'POST', `/product/${id}/details`, { pricing: { mrp: 999, selling_price: 799 }, stock: 5, attributes: [], hasVariations: false, ...details });
const stored = async (id) => ({ product: await Product.findOne({ product_id: id }).lean(), meta: await Meta.findOne({ product_id: id }).lean() });
const maker = { manufacturer: 'Agra Shoes', packer: 'Agra Shoes' };

// ───────────── saving a listing

test('a listing says its brand or ticks "no brand": neither or both is told at the field', async () => {
    const neither = await list({ brand: { name: '', ...maker }, no_brand: false });
    assert.equal(neither.status, 400);
    assert.equal(neither.error.field, 'brand');
    assert.match(neither.message, /Write the brand, or tick/);
    const both = await save(neither.id, { brand: { name: 'Nike', ...maker }, no_brand: true });
    assert.equal(both.status, 400);
    assert.equal(both.error.field, 'no_brand');
    assert.match(both.message, /Choose one/);
    assert.equal((await stored(neither.id)).product.status, 'draft', 'nothing was saved');
});

test('the tick is a field of its own, and needs no paper', async () => {
    const r = await list({ brand: { name: '', ...maker }, no_brand: true });
    assert.equal(r.status, 200, r.message);
    assert.equal(r.data.status, 'published');
    const { product, meta } = await stored(r.id);
    assert.equal(product.no_brand, true);
    assert.equal(product.brand, undefined);
    assert.equal(meta.brand_details.name, '');
    assert.equal(meta.brand_details.manufacturer, 'Agra Shoes', 'who made and packed it stays');
    const seen = (await call(seller.token, 'GET', `/product/${r.id}/details`)).data.product;
    assert.equal(seen.no_brand, true);
});

test('an open brand goes live without a paper, in the brand’s own spelling', async () => {
    const r = await list({ brand: { name: 'LAYS', ...maker }, no_brand: false });
    assert.equal(r.data.status, 'published', r.message);
    const { product, meta } = await stored(r.id);
    assert.equal(product.brand, "Lay's");
    assert.equal(product.no_brand, false);
    assert.equal(meta.brand_details.name, "Lay's");
});

test('an older page that sends “Generic Product”, or no brand at all, is never refused', async () => {
    const generic = await list({ brand: { name: 'Generic Product', ...maker } }, { brand: 'Generic' });
    assert.equal(generic.data.status, 'published', generic.message);
    const a = (await stored(generic.id)).product;
    assert.equal(a.no_brand, true);
    assert.equal(a.brand, undefined, 'no made-up brand is kept');
    const nothing = await list({});
    assert.equal(nothing.data.status, 'published', nothing.message);
    assert.equal((await call(seller.token, 'GET', `/product/${nothing.id}/details`)).data.product.no_brand, true);
});

test('an authorised brand without a paper waits, and the seller reads what to send', async () => {
    const r = await list({ brand: { name: 'Nike', ...maker }, no_brand: false });
    assert.equal(r.status, 200, 'the listing itself is saved');
    assert.equal(r.data.status, 'in-review');
    assert.equal(r.data.review.state, 'team');
    assert.match(r.data.review.message, /Nike.*permission/);
});

test('a paper goes to staff once; approved, the listing goes live and the next one needs no paper', async () => {
    const r = await list({ brand: { name: 'Nike', ...maker, documentUrl: PAPER }, no_brand: false });
    assert.equal(r.data.status, 'in-review');
    assert.match(r.data.review.message, /checking your paper for the brand “Nike”/);

    const waiting = (await call(staff, 'GET', '/brand-permissions')).data;
    assert.deepEqual(waiting.map((p) => [p.shop, p.brand, p.document_url, p.status, p.listings]), [['Ravi Footwear', 'Nike', PAPER, 'waiting', 1]]);
    assert.equal((await call(support, 'PATCH', `/brand-permissions/${waiting[0].id}`, { status: 'approved' })).status, 403, 'support staff look, managers decide');
    const no = await call(staff, 'PATCH', `/brand-permissions/${waiting[0].id}`, { status: 'refused' });
    assert.deepEqual([no.status, no.field], [400, 'note']);
    assert.equal((await call(staff, 'PATCH', `/brand-permissions/${waiting[0].id}`, { status: 'approved' })).status, 200);

    await review.reviewDue({ logger: quiet });
    assert.equal((await stored(r.id)).product.status, 'published');
    const next = await list({ brand: { name: 'nike', ...maker }, no_brand: false });
    assert.equal(next.data.status, 'published', 'one paper covers this seller’s other Nike listings');
});

test('from a brand to no brand on the edit page: the old brand goes', async () => {
    const r = await list({ brand: { name: 'Nike', ...maker }, no_brand: false });
    const after2 = await save(r.id, { brand: { name: '', ...maker }, no_brand: true });
    assert.equal(after2.data.status, 'published', after2.message);
    const { product, meta } = await stored(r.id);
    assert.deepEqual([product.brand, product.no_brand, meta.brand_details.name], [undefined, true, '']);
});

test('a price change on an old “Generic Product” listing doesn’t send it back to review', async () => {
    const r = await list({ brand: { name: '', ...maker }, no_brand: true });
    await Product.collection.updateOne({ product_id: r.id }, { $set: { brand: 'Generic Product' }, $unset: { no_brand: 1 } });
    await Meta.updateOne({ product_id: r.id }, { $set: { 'brand_details.name': 'Generic Product' } });
    const checkedAt = (await Check.findOne({ product_id: r.id }).lean()).checked_at;
    const out = await save(r.id, { brand: { name: '', ...maker }, no_brand: true, pricing: { mrp: 999, selling_price: 749 } });
    assert.equal(out.data.status, 'published');
    assert.deepEqual((await Check.findOne({ product_id: r.id }).lean()).checked_at, checkedAt, 'it was not checked again');
    assert.equal((await stored(r.id)).product.no_brand, true, 'and now it has the tick');
});

test('the brand field of the first edit step follows the same rule', async () => {
    const r = await list({ brand: { name: '', ...maker }, no_brand: true });
    const both = await call(seller.token, 'PUT', `/product/${r.id}`, { product: { brand: 'Nike', no_brand: true } });
    assert.deepEqual([both.status, both.error.field], [400, 'no_brand']);
    const old = await call(seller.token, 'PUT', `/product/${r.id}`, { product: { brand: 'Generic Product' } });
    assert.equal(old.status, 200);
    assert.deepEqual([(await stored(r.id)).product.brand, (await stored(r.id)).product.no_brand], [undefined, true]);
});

// ───────────── hints

test('the brand field suggests known brands and says when a paper is needed', async () => {
    const l = (await call(seller.token, 'GET', '/seller-brands?q=la')).data;
    assert.deepEqual(l.brands, [{ name: "Lay's", kind: 'open' }]);
    const nike = (await call(seller.token, 'GET', '/seller-brands?q=nike')).data;
    assert.deepEqual([nike.exact.kind, nike.exact.needs_paper], ['authorised', true]);
    const lays = (await call(seller.token, 'GET', '/seller-brands?q=lays')).data;
    assert.deepEqual([lays.exact.name, lays.exact.needs_paper], ["Lay's", false]);
});

// ───────────── partner apps

const partnerBody = (over = {}) => ({
    title: `Block print kurta, print ${over.sku}`, description: 'Pure cotton kurta with a hand block print, side pockets and a regular fit. Machine wash cold.',
    category_id: String(shoes._id), manufacturer: 'Asha Prints', packer: 'Asha Prints', images: [`https://photos.example.test/k-${over.sku}.jpg`],
    variants: [{ external_id: 'v1', seller_sku: `K-${over.sku || 1}`, price: 700, mrp: 900, stock: 4, packed_weight_g: 300 }], ...over,
});
const link = () => ({ seller_id: seller.id, client_id: 'demo' });

test('partner apps are never refused: no brand, “Generic” and an open brand go live, the rest waits for staff', async () => {
    for (const [i, brand] of [undefined, '', 'Generic', 'Generic Product'].entries()) {
        const r = await upsertProduct(link(), `none-${i}`, partnerBody({ brand, sku: `n${i}` }));
        assert.equal(r.status, 'published', String(brand));
        const { product } = await stored(r.product_id);
        assert.deepEqual([product.brand, product.no_brand], [undefined, true], String(brand));
    }
    const open = await upsertProduct(link(), 'open', partnerBody({ brand: 'lays', sku: 'o' }));
    assert.equal(open.status, 'published');
    assert.equal((await stored(open.product_id)).product.brand, "Lay's");
    const nike = await upsertProduct(link(), 'nike', partnerBody({ brand: 'Nike', sku: 'x' }));
    assert.equal(nike.status, 'in-review');
    assert.equal(nike.review.state, 'team');
    const fresh = await upsertProduct(link(), 'asha', partnerBody({ brand: 'Asha', sku: 'a' }));
    assert.equal(fresh.status, 'in-review', 'a brand nobody has judged waits too');
    assert.equal((await Brand.findOne({ key: 'asha' }).lean()).kind, null, 'and is on the staff’s list');
});

test('the same call from a partner app again changes nothing', async () => {
    const one = await upsertProduct(link(), 'g', partnerBody({ brand: 'Generic Product', sku: 'g' }));
    const checkedAt = (await Check.findOne({ product_id: one.product_id }).lean()).checked_at;
    const two = await upsertProduct(link(), 'g', partnerBody({ brand: 'Generic Product', sku: 'g' }));
    assert.equal(two.status, 'published');
    assert.deepEqual((await Check.findOne({ product_id: one.product_id }).lean()).checked_at, checkedAt);
});

// ───────────── staff

test('staff see the brands to decide first, decide one, and the listings held for it go on', async () => {
    const r = await list({ brand: { name: 'Balaji Wafers', ...maker }, no_brand: false });
    assert.equal(r.data.status, 'in-review');
    const todo = (await call(staff, 'GET', '/brands?kind=undecided')).data;
    assert.deepEqual(todo.brands.map((b) => [b.name, b.kind, b.listings, b.waiting]), [['Balaji Wafers', 'undecided', 1, 1]], 'one listing waits for this brand');
    assert.deepEqual(todo.counts, { open: 1, authorised: 1, undecided: 1, papers: 0 });
    assert.equal((await call(support, 'PATCH', '/brands/balajiwafers', { kind: 'open' })).status, 403);
    const bad = await call(staff, 'PATCH', '/brands/balajiwafers', { kind: 'maybe' });
    assert.deepEqual([bad.status, bad.field], [400, 'kind']);
    const done = await call(staff, 'PATCH', '/brands/balajiwafers', { kind: 'open', aliases: ['Balaji'] });
    assert.deepEqual([done.data.kind, done.data.aliases], ['open', ['balaji']]);
    assert.equal(String((await Brand.findOne({ key: 'balajiwafers' }).lean()).decided_by).length, 24, 'who decided is kept');
    await review.reviewDue({ logger: quiet });
    assert.equal((await stored(r.id)).product.status, 'published');
    const [balaji] = (await call(staff, 'GET', '/brands?q=balaji')).data.brands;
    assert.deepEqual([balaji.listings, balaji.waiting], [1, 0], 'nothing waits any more');
});

test('a brand’s own maker, without a file: staff allow that seller for it and its listings go on', async () => {
    const r = await upsertProduct(link(), 'asha', partnerBody({ brand: 'Asha', sku: 'a' })); // a partner app can’t send a paper
    assert.equal(r.status, 'in-review');
    const who = (await call(staff, 'GET', '/brands/asha/sellers')).data;
    assert.deepEqual(who, [{ seller_id: String(seller.id), shop: 'Ravi Footwear', listings: 1, waiting: 1, permission: null }]);
    const no = await call(staff, 'POST', '/brand-permissions', { seller_id: String(seller.id), brand: 'Asha' });
    assert.deepEqual([no.status, no.field], [400, 'note'], 'staff write down why');
    const ok = await call(staff, 'POST', '/brand-permissions', { seller_id: String(seller.id), brand: 'Asha', note: 'Own brand, seen on the GST certificate' });
    assert.deepEqual([ok.status, ok.data.status], [201, 'approved']);
    await review.reviewDue({ logger: quiet });
    assert.equal((await stored(r.product_id)).product.status, 'published');
    assert.equal((await Brand.findOne({ key: 'asha' }).lean()).kind, 'authorised', 'the brand is judged with it: only for sellers with permission');
    assert.equal((await call(staff, 'GET', '/brands/asha/sellers')).data[0].permission, 'approved');
});

const card = (over = {}) => ({ title: 'Magic Masala chips', pack_size: '48 g', mrp: 20, category_id: String(chips._id), ...over });

test('a shared item with a new brand: staff are asked to decide first', async () => {
    const ask = await call(staff, 'POST', '/shared-catalog', card({ brand: 'Balaji', no_brand: false }));
    assert.deepEqual([ask.status, ask.field, ask.code, ask.brand], [409, 'brand', 'brand_undecided', 'Balaji']);
    assert.equal((await call(staff, 'POST', '/brands', { name: 'Balaji', kind: 'open' })).status, 201);
    assert.equal((await call(staff, 'POST', '/shared-catalog', card({ brand: 'Balaji', no_brand: false }))).status, 201);
});

test('a shop’s suggestion of an authorised brand is refused with the reason, at the field', async () => {
    const r = await call(seller.token, 'POST', '/shop/suggest', card({ title: 'Sports socks', brand: 'NIKE', no_brand: false }));
    assert.deepEqual([r.status, r.field], [409, 'brand']);
    assert.match(r.error, /“Nike” can be sold only by sellers who have the brand’s permission/);
    const hidden = await call(seller.token, 'POST', '/shop/suggest', card({ title: 'Nike sports socks', no_brand: true }));
    assert.deepEqual([hidden.status, hidden.field], [409, 'title'], 'also when the name says it and the tick denies it');
    assert.match(hidden.error, /“Nike”/);
});
