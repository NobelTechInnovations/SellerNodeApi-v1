/**
 * Shared grocery cards: with an MRP, without one (each shop types it from its own pack), and
 * loose goods (no MRP at all); an MRP far from the other shops'; items still to be priced;
 * browsing by category; the photo's credit. Against an in-memory MongoDB, no network.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/shared-catalog.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
process.env.NODE_ENV = 'test';
const shared = await import('../services/shops/sharedCatalog.js');
const { decideBrand } = await import('../services/catalog/brandRules.js');
const { default: Category } = await import('../models/products/category.js');
const { default: ProductPrice } = await import('../models/products/productPrice.js');
const { default: ProductImage } = await import('../models/products/productImage.js');
const { default: ShopOffer } = await import('../models/shops/shopOffer.js');

let mongo; let chips; let biscuits; let snacks; let veg;
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri('shared_catalog'));
    await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); });
beforeEach(async () => {
    await Promise.all((await mongoose.connection.db.collections()).map((c) => c.deleteMany({})));
    snacks = await Category.create({ name: 'Snacks & Namkeen', slug: 'snacks', level: 1 });
    [chips, biscuits] = await Category.create([
        { name: 'Chips & Crisps', slug: 'chips', parent: snacks._id, ancestors: [snacks._id], level: 2 },
        { name: 'Biscuits & Cookies', slug: 'biscuits', parent: snacks._id, ancestors: [snacks._id], level: 2 },
    ]);
    veg = await Category.create({ name: 'Fresh Vegetables', slug: 'veg', level: 1 });
    await decideBrand("Lay's", { kind: 'open' });
    await decideBrand('Parle', { kind: 'open' });
});

const shop = () => new mongoose.Types.ObjectId();
const packed = (over = {}) => shared.createSharedCard({ title: "Lay's Magic Masala", brand: "Lay's", pack_size: '48 g', category_id: String(chips._id), ...over });
const loose = (over = {}) => shared.createSharedCard({ title: 'Onion', no_brand: true, loose: true, pack_size: '1 kg', category_id: String(veg._id), ...over });
const refused = (status, field, re, more = {}) => (err) => {
    assert.deepEqual([err.status, err.field], [status, field], err.message);
    assert.match(err.message, re);
    for (const [k, v] of Object.entries(more)) assert.deepEqual(err.more[k], v, k);
    return true;
};
const offerOf = (seller, card) => ShopOffer.findOne({ seller_id: seller, product_id: card.product_id }).lean();

// ───────────── the card

test('a card without an MRP says so, and has no price of its own', async () => {
    const card = await packed();
    assert.deepEqual([card.mrp, card.needs_mrp, card.loose], [null, true, false]);
    assert.equal(await ProductPrice.countDocuments({ product_id: card.product_id }), 0);
    const priced = await packed({ title: "Lay's Classic Salted", mrp: 20 });
    assert.deepEqual([priced.mrp, priced.needs_mrp], [20, false]);
});

test('an MRP that is not a price is still refused at the field', async () => {
    await assert.rejects(packed({ mrp: 'abc' }), refused(400, 'mrp', /MRP printed on the pack/));
    await assert.rejects(packed({ mrp: 0 }), refused(400, 'mrp', /MRP printed on the pack/));
});

test('loose goods have no MRP', async () => {
    const card = await loose();
    assert.deepEqual([card.loose, card.mrp, card.needs_mrp], [true, null, false]);
    await assert.rejects(loose({ title: 'Potato', mrp: 40 }), refused(400, 'mrp', /no MRP/));
});

test('where an MRP comes from is kept with it', async () => {
    const card = await packed({ mrp: 20, mrp_source: 'Photo of the pack, Open Food Facts, 3 Nov 2026' });
    assert.equal(card.mrp_source, 'Photo of the pack, Open Food Facts, 3 Nov 2026');
    assert.equal((await shared.updateSharedCard(card.product_id, { mrp: 20, title: 'Magic Masala' })).mrp_source, card.mrp_source, 'the same number keeps its source');
    const typed = await shared.updateSharedCard(card.product_id, { mrp: 25 });
    assert.equal(typed.mrp_source, 'Typed by staff', 'a new number is not from the old source');
    assert.equal((await shared.updateSharedCard(card.product_id, { mrp: null })).mrp_source, null);
});

// ───────────── a shop's price

test('without an MRP on the card the shop types it from its pack, with its price', async () => {
    const card = await packed(); const a = shop();
    const o = await shared.addOffer(a, { product_id: card.product_id, mrp: 20, price: 18, stock: 12 });
    assert.deepEqual([o.mrp, o.price, o.stock], [20, 18, 12]);
    await assert.rejects(shared.addOffer(shop(), { product_id: card.product_id, price: 18, stock: 1 }), refused(400, 'mrp', /MRP printed on your pack/));
    await assert.rejects(shared.addOffer(shop(), { product_id: card.product_id, mrp: 20, price: 21, stock: 1 }), refused(400, 'price', /more than the MRP \(₹20\)/));
    assert.equal((await shared.addOffer(shop(), { product_id: card.product_id, mrp: 20, stock: 1 })).price, 20, 'no price: it sells at the MRP');
});

test('a card with an MRP works as before', async () => {
    const card = await packed({ mrp: 20 }); const a = shop();
    assert.deepEqual([(await shared.addOffer(a, { product_id: card.product_id, stock: 3 })).price, (await offerOf(a, card)).mrp], [20, 20]);
    await assert.rejects(shared.addOffer(a, { product_id: card.product_id, price: 22, mrp: 25 }), refused(400, 'price', /₹20/), 'a typed MRP can’t lift the card’s');
});

test('loose goods: the shop only sets a price', async () => {
    const card = await loose(); const a = shop();
    const o = await shared.addOffer(a, { product_id: card.product_id, price: 42.5, stock: 30 });
    assert.deepEqual([o.price, o.mrp], [42.5, null]);
    assert.equal((await shared.updateOffer(a, card.product_id, { price: 60 })).price, 60);
});

test('later changes: price and MRP together or one of them, never a price above the MRP', async () => {
    const card = await packed(); const a = shop();
    await shared.addOffer(a, { product_id: card.product_id, mrp: 20, price: 18, stock: 12 });
    assert.equal((await shared.updateOffer(a, card.product_id, { price: 19 })).price, 19, 'an older page sends only the price');
    await assert.rejects(shared.updateOffer(a, card.product_id, { price: 21 }), refused(400, 'price', /₹20/));
    await assert.rejects(shared.updateOffer(a, card.product_id, { mrp: 18 }), refused(400, 'price', /₹18/));
    const o = await shared.updateOffer(a, card.product_id, { mrp: 22, price: 21 });
    assert.deepEqual([o.mrp, o.price, o.stock], [22, 21, 12]);
});

// ───────────── many at once

test('items added without numbers wait for their price and are not on sale', async () => {
    const [a1, a2, a3] = [await packed(), await loose(), await packed({ title: "Lay's Classic Salted", mrp: 10 })]; const a = shop();
    const r = await shared.addOffers(a, [a1, a2, a3].map((c) => ({ product_id: c.product_id, stock: 0 })), { by: 'admin' });
    assert.deepEqual([r.added, r.skipped], [3, []]);
    assert.equal((await offerOf(a, a1)).price, 0);
    const all = await shared.shopItems(a);
    assert.deepEqual([all.counts.all, all.counts.price, all.counts.out], [3, 2, 1], 'the one with an MRP on its card has a price already');
    const missing = await shared.shopItems(a, { filter: 'price' });
    assert.deepEqual(missing.items.map((i) => [i.needs_price, i.card.needs_mrp]).sort(), [[true, false], [true, true]]);

    await assert.rejects(shared.updateOffer(a, a1.product_id, { price: 18 }), refused(400, 'mrp', /MRP printed on your pack/));
    assert.equal((await shared.updateOffer(a, a1.product_id, { stock: 5 })).stock, 5, 'the quantity can come first');
    const o = await shared.updateOffer(a, a1.product_id, { mrp: 20 });
    assert.deepEqual([o.price, o.mrp, o.needs_price], [20, 20, false], 'only the MRP: it sells at the MRP');
});

test('many with price and quantity; a wrong row says why and the rest are added', async () => {
    const [c1, c2, c3] = [await packed(), await packed({ title: "Lay's Classic Salted" }), await loose()]; const a = shop();
    const r = await shared.addOffers(a, [
        { product_id: c1.product_id, mrp: 20, price: 18, stock: 10 },
        { product_id: c2.product_id, mrp: 20, price: 30, stock: 10 },
        { product_id: c3.product_id, price: 40, stock: 5 },
    ]);
    assert.equal(r.added, 2);
    assert.deepEqual(r.skipped.map((s) => [s.product_id, s.field]), [[c2.product_id, 'price']]);
    assert.match(r.skipped[0].error, /₹20/);
});

test('an item the shop already has keeps its price and quantity when it is ticked again', async () => {
    const card = await packed(); const a = shop();
    await shared.addOffer(a, { product_id: card.product_id, mrp: 20, price: 18, stock: 12 });
    for (const again of [{ product_id: card.product_id }, { product_id: card.product_id, stock: 0 }]) {
        const r = await shared.addOffers(a, [again]);
        assert.deepEqual([r.added, r.skipped[0].error], [0, 'Already in the shop']);
    }
    const o = await offerOf(a, card);
    assert.deepEqual([o.price, o.stock], [18, 12]);
});

// ───────────── an MRP far from the others

test('an MRP far from what other shops typed: the shop is asked to check, then staff see it', async () => {
    const card = await packed(); const wrong = shop();
    for (const mrp of [20, 20, 22]) await shared.addOffer(shop(), { product_id: card.product_id, mrp, stock: 5 });
    assert.deepEqual((await shared.sharedCards({ ids: [card.product_id] }))[0].mrp_typed, { low: 20, middle: 20, high: 22, shops: 3 });

    await assert.rejects(shared.addOffer(wrong, { product_id: card.product_id, mrp: 200, stock: 5 }), refused(409, 'mrp', /Other shops typed an MRP of about ₹20 .*you typed ₹200\. Check your pack/, { code: 'check_mrp', middle: 20 }));
    assert.equal(await offerOf(wrong, card), null, 'nothing is saved before the shop answers');
    const o = await shared.addOffer(wrong, { product_id: card.product_id, mrp: 200, stock: 5, mrp_checked: true });
    assert.equal(o.mrp, 200);

    const odd = await shared.sharedCards({ status: 'all', mrp: 'odd' });
    assert.deepEqual([odd.total, odd.cards[0].product_id, odd.cards[0].odd_mrps], [1, card.product_id, 1]);
    await shared.updateOffer(wrong, card.product_id, { mrp: 20, price: 20 });
    assert.equal((await shared.sharedCards({ status: 'all', mrp: 'odd' })).total, 0, 'put right: off the list');
});

test('a little higher or lower is normal (a new batch), and one shop alone is not asked', async () => {
    const card = await packed();
    await shared.addOffer(shop(), { product_id: card.product_id, mrp: 200, stock: 5 });
    await shared.addOffer(shop(), { product_id: card.product_id, mrp: 160, stock: 5 });
    await shared.addOffer(shop(), { product_id: card.product_id, mrp: 230, stock: 5 });
});

test('staff can say an odd MRP is right, or put the MRP on the card for every shop', async () => {
    const card = await packed(); const a = shop();
    for (const mrp of [20, 20]) await shared.addOffer(shop(), { product_id: card.product_id, mrp, stock: 5 });
    await shared.addOffer(a, { product_id: card.product_id, mrp: 200, price: 190, stock: 5, mrp_checked: true });
    await shared.updateOffer(a, card.product_id, { mrp_ok: true }, { by: 'admin' });
    assert.equal((await shared.sharedCards({ status: 'all', mrp: 'odd' })).total, 0);

    await ShopOffer.updateOne({ seller_id: a }, { $set: { mrp_odd: true } });
    await shared.updateSharedCard(card.product_id, { mrp: 20 });
    const o = await offerOf(a, card);
    assert.deepEqual([o.mrp, o.price, o.mrp_odd], [20, 20, false], 'no shop sells above the card’s MRP');
});

test('a shop can’t clear staff’s mark itself', async () => {
    const card = await packed(); const a = shop();
    await shared.addOffer(shop(), { product_id: card.product_id, mrp: 20, stock: 5 });
    await shared.addOffer(a, { product_id: card.product_id, mrp: 200, stock: 5, mrp_checked: true });
    await shared.updateOffer(a, card.product_id, { mrp_ok: true });
    assert.equal((await offerOf(a, card)).mrp_odd, true);
});

test('taking the MRP off a card: shops keep the one they have; a loose card has none', async () => {
    const card = await packed({ mrp: 20 }); const a = shop();
    await shared.addOffer(a, { product_id: card.product_id, price: 18, stock: 5 });
    const open = await shared.updateSharedCard(card.product_id, { mrp: null });
    assert.deepEqual([open.mrp, open.needs_mrp, (await offerOf(a, card)).mrp], [null, true, 20]);
    assert.equal(await ProductPrice.countDocuments({ product_id: card.product_id }), 0);
    const now = await shared.updateSharedCard(card.product_id, { loose: true });
    assert.deepEqual([now.loose, now.needs_mrp, (await offerOf(a, card)).mrp], [true, false, null]);
});

// ───────────── photo

test('a photo keeps its source and licence, and they go when the photo is changed', async () => {
    const credit = { source: 'Open Food Facts', licence: 'CC BY-SA 3.0', page: 'https://world.openfoodfacts.org/product/8901491101837' };
    const card = await packed({ image_url: 'https://photos.example.test/lays.jpg', photo_credit: credit });
    assert.deepEqual(card.photo_credit, credit);
    assert.deepEqual((await shared.updateSharedCard(card.product_id, { title: "Lay's India’s Magic Masala" })).photo_credit, credit);
    assert.deepEqual((await shared.updateSharedCard(card.product_id, { image_url: 'https://photos.example.test/lays.jpg' })).photo_credit, credit, 'the same photo again');
    assert.equal((await shared.updateSharedCard(card.product_id, { image_url: 'https://photos.example.test/own.jpg' })).photo_credit, null);
    assert.equal((await ProductImage.findOne({ product_id: card.product_id }).lean()).thumbnail_image, 'https://photos.example.test/own.jpg');
});

test('staff can list the cards without a photo', async () => {
    await packed({ image_url: 'https://photos.example.test/lays.jpg' });
    const bare = await loose();
    const r = await shared.sharedCards({ status: 'all', photo: 'none' });
    assert.deepEqual(r.cards.map((c) => c.product_id), [bare.product_id]);
});

// ───────────── browsing

test('a shop browses by category: names in order, small packs first, its own items marked or hidden', async () => {
    const make = (title, pack_size, more = {}) => shared.createSharedCard({ title, brand: 'Parle', pack_size, category_id: String(biscuits._id), ...more });
    const big = await make('Parle-G Biscuits', '1 kg');
    const small = await make('Parle-G Biscuits', '70 g', { starter: true });
    const hide = await make('Hide & Seek', '120 g');
    await packed();
    const a = shop();
    await shared.addOffer(a, { product_id: hide.product_id, mrp: 30, stock: 2 });
    const list = await shared.sharedCards({ sellerId: a, categoryId: String(snacks._id), sort: 'title' });
    assert.deepEqual(list.cards.map((c) => `${c.title} ${c.pack_size}`), ['Hide & Seek 120 g', "Lay's Magic Masala 48 g", 'Parle-G Biscuits 70 g', 'Parle-G Biscuits 1 kg']);
    assert.equal(list.cards[0].my_offer.mrp, 30);
    const rest = await shared.sharedCards({ sellerId: a, categoryId: String(biscuits._id), sort: 'title', hideMine: true });
    assert.deepEqual([rest.total, rest.cards.map((c) => c.product_id)], [2, [small.product_id, big.product_id]]);
    assert.deepEqual((await shared.sharedCards({ sellerId: a, starter: true })).cards.map((c) => c.product_id), [small.product_id]);
    const two = await shared.sharedCards({ sellerId: a, categoryId: String(snacks._id), sort: 'title', page: 2, limit: 3 });
    assert.deepEqual(two.cards.map((c) => c.product_id), [big.product_id], 'pages follow the same order');
});

test('the categories a shop can browse: only those with items, with how many and how many it has', async () => {
    const card = await packed(); await loose(); const a = shop();
    await shared.createSharedCard({ title: 'Waiting item', no_brand: true, pack_size: '1 pc', category_id: String(biscuits._id) }, { status: 'draft' });
    await shared.addOffer(a, { product_id: card.product_id, mrp: 20, stock: 2 });
    const tree = await shared.shopCategories(a);
    assert.deepEqual(tree.map((d) => [d.name, d.items, d.mine, d.children.map((c) => [c.name, c.items, c.mine])]), [
        ['Fresh Vegetables', 1, 0, []],
        ['Snacks & Namkeen', 1, 1, [['Chips & Crisps', 1, 1]]],
    ]);
});
