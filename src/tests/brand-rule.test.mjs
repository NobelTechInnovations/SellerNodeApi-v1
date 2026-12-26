/**
 * The brand rule: who may sell a brand, and "this product has no brand".
 * Against an in-memory MongoDB, no network.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/brand-rule.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
process.env.LISTING_REVIEW_MINUTES = '0';

const rules = await import('../services/catalog/brandRules.js');
const shared = await import('../services/shops/sharedCatalog.js');
const review = await import('../services/catalog/listingReview.js');
const photos = await import('../services/catalog/mainImage.js');
const { default: Brand } = await import('../models/shops/brand.js');
const { default: BrandPermission } = await import('../models/shops/brandPermission.js');
const { default: Product } = await import('../models/products/product.js');
const { default: ProductDescription } = await import('../models/products/productDescription.js');
const { default: ProductImage } = await import('../models/products/productImage.js');
const { default: ProductMeta } = await import('../models/products/productMeta.js');
const { default: ProductPrice } = await import('../models/products/productPrice.js');
const { default: ProductSellerSKU } = await import('../models/products/productSellerSku.js');
const { default: Category } = await import('../models/products/category.js');
const { default: ListingCheck } = await import('../models/products/listingCheck.js');
const { default: User } = await import('../models/users/user.js');

const quiet = { log() {}, warn() {} };
photos._setPhotoReader(async () => null); // the photo check has its own tests

let mongo;
let chips;
let shoes;
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri('brand_rule'));
    await Promise.all([Brand.syncIndexes(), BrandPermission.syncIndexes(), Product.syncIndexes()]);
});
after(async () => {
    await mongoose.disconnect();
    await mongo?.stop();
});
beforeEach(async () => {
    await Promise.all((await mongoose.connection.db.collections()).map((c) => c.deleteMany({})));
    chips = await Category.create({ name: 'Chips & Crisps', slug: 'chips' });
    shoes = await Category.create({ name: 'Sports Shoes', slug: 'sports-shoes' });
});

const refused = (field, re) => (err) => {
    assert.equal(err.field, field, `field of "${err.message}"`);
    assert.match(err.message, re);
    return true;
};
const card = (over = {}) => ({ title: "Lay's India's Magic Masala", brand: "Lay's", pack_size: '48 g', mrp: 20, category_id: String(chips._id), ...over });

let n = 0;
/** A seller's own listing with everything the review asks for, sent for review. */
async function listing({ title = 'Running shoes for men', brand, no_brand, seller, status = 'in-review', category = shoes } = {}) {
    n += 1;
    const owner = seller || new User({ name: `Seller ${n}`, email: `s${n}@example.test`, phone: `90000${String(10000 + n)}`, status: 'active' });
    if (!seller) await User.collection.insertOne(owner.toObject()); // past the slow password hashing
    const p = await Product.create({ category_id: category._id, brand, no_brand, status, slug: `p-${n}`, slug_hash: `h-${n}`, type: 'simple' });
    const id = p.product_id;
    await ProductDescription.create({ product_id: id, title: `${title} ${n}`, description: 'Light mesh upper, rubber sole, sizes 6 to 11, with a box and a spare pair of laces.', language: 'en' });
    await ProductImage.create({ product_id: id, thumbnail_image: `https://photos.example.test/${n}.jpg`, gallery_images: [] });
    await ProductMeta.create({ product_id: id, stock: 5, has_variations: false, attributes: [] });
    await ProductPrice.create({ product_id: id, mrp: 999, selling_price: 799 });
    await ProductSellerSKU.create({ product_id: id, seller_id: owner._id, product: p._id });
    return { id, seller: owner };
}
const statusOf = async (id) => (await Product.findOne({ product_id: id }).lean()).status;
const run = (id) => review.reviewListing(id, { logger: quiet });

// ───────────── names

test('one brand, however it is written', () => {
    for (const same of [["Lay's", 'Lays', "LAY'S", 'lay’s', ' Lay‘s '], ['Coca-Cola', 'coca cola', 'COCA COLA®'], ['7UP', '7 Up'], ['Dabur & Co', 'dabur and co'], ['Nestlé', 'NESTLE']]) {
        assert.equal(new Set(same.map(rules.brandKey)).size, 1, same.join(' = '));
    }
    assert.notEqual(rules.brandKey('Parle'), rules.brandKey('Parle Agro'));
    assert.notEqual(rules.brandKey('पारले'), rules.brandKey('पारला'), 'vowel signs count');
});

test('empty, Generic and Generic Product mean no brand', () => {
    for (const none of ['', '  ', null, undefined, 'Generic', 'GENERIC PRODUCT', 'generic-product', 'Unbranded', 'No brand', 'N/A', 'None']) assert.equal(rules.isNoBrand(none), true, String(none));
    for (const brand of ['Parle', 'General Mills', 'Nonna']) assert.equal(rules.isNoBrand(brand), false, brand);
});

// ───────────── every product says exactly one thing

test('a product says a brand or ticks "no brand"', () => {
    assert.deepEqual(rules.sayBrand({ brand: "  Lay's ", no_brand: false }), { brand: "Lay's", no_brand: false });
    assert.deepEqual(rules.sayBrand({ brand: '', no_brand: true }), { brand: undefined, no_brand: true });
    assert.deepEqual(rules.sayBrand({ brand: 'Generic', no_brand: true }), { brand: undefined, no_brand: true });
});

test('neither, or both: a clear message at the field', () => {
    assert.throws(() => rules.sayBrand({ brand: '', no_brand: false }), refused('brand', /This product has no brand/));
    assert.throws(() => rules.sayBrand({ brand: 'Generic Product', no_brand: false }), refused('brand', /This product has no brand/));
    assert.throws(() => rules.sayBrand({ brand: 'Nike', no_brand: true }), refused('no_brand', /Nike/));
});

test('a client that doesn’t know the tick is never refused', () => {
    for (const brand of [undefined, '', 'Generic', 'Generic Product']) assert.deepEqual(rules.sayBrand({ brand }), { brand: undefined, no_brand: true }, String(brand));
    assert.deepEqual(rules.sayBrand({ brand: 'Nike' }), { brand: 'Nike', no_brand: false });
});

// ───────────── open or authorised

test('a brand nobody has judged counts as authorised until staff decide once', async () => {
    assert.equal((await rules.judgeBrand('Gopal')).kind, 'undecided');
    await rules.noteBrand('Gopal', 'seller');
    await rules.noteBrand('GOPAL', 'seller');
    const { brands } = await rules.listBrands({ kind: 'undecided' });
    assert.deepEqual(brands.map((b) => b.name), ['Gopal'], 'staff see it once');
    await rules.decideBrand('gopal', { kind: 'open', staffId: 's1' });
    assert.equal((await rules.judgeBrand("Gopal's")).kind, 'undecided');
    assert.equal((await rules.judgeBrand('GOPAL')).kind, 'open');
    assert.equal((await rules.listBrands({ kind: 'undecided' })).total, 0);
});

test('other spellings of a brand follow it', async () => {
    await rules.decideBrand("Haldiram's", { kind: 'open', aliases: ['Haldiram', 'Haldiram Snacks'] });
    assert.deepEqual({ ...(await rules.judgeBrand('haldiram')) }, { kind: 'open', key: 'haldirams', name: "Haldiram's" });
    await assert.rejects(rules.decideBrand('Bikaji', { kind: 'open', aliases: ['Haldiram'] }), refused('aliases', /Haldiram's/));
});

test('a brand with shared items on sale can’t be closed under them', async () => {
    await rules.decideBrand("Lay's", { kind: 'open' });
    const c = await shared.createSharedCard(card());
    await assert.rejects(rules.decideBrand('Lays', { kind: 'authorised' }), refused('kind', /1 shared item/));
    await shared.updateSharedCard(c.product_id, { status: 'archived' });
    assert.equal((await rules.decideBrand('Lays', { kind: 'authorised' })).kind, 'authorised');
});

// ───────────── shared cards

test('a shared card takes an open brand or no brand', async () => {
    await rules.decideBrand("Lay's", { kind: 'open' });
    const lays = await shared.createSharedCard(card({ brand: 'lays' }));
    assert.equal(lays.brand, "Lay's", 'in the brand’s own spelling');
    assert.equal(lays.no_brand, false);
    const diya = await shared.createSharedCard(card({ title: 'Clay diya', brand: '', no_brand: true, pack_size: '12 pcs' }));
    assert.equal(diya.brand, null);
    assert.equal(diya.no_brand, true);
    await assert.rejects(shared.createSharedCard(card({ title: 'Clay cup', brand: '', no_brand: false })), refused('brand', /no brand/));
});

test('an authorised brand is refused with the reason, for staff and for a suggestion', async () => {
    await rules.decideBrand('Nike', { kind: 'authorised' });
    const nike = card({ title: 'Nike running shoes', brand: 'NIKE', category_id: String(shoes._id) });
    await assert.rejects(shared.createSharedCard(nike), refused('brand', /Nike.*only.*permission/));
    await assert.rejects(shared.createSharedCard(nike, { status: 'in-review', requestedBy: new mongoose.Types.ObjectId() }), refused('brand', /Nike.*only.*permission/));
    assert.equal(await Product.countDocuments(), 0);
});

test('a new brand: a shop may suggest it, staff decide before it is published', async () => {
    await assert.rejects(shared.createSharedCard(card({ brand: 'Gopal' })), (err) => refused('brand', /Gopal.*decide/i)(err) && err.more.code === 'brand_undecided');
    const asked = await shared.createSharedCard(card({ brand: 'Gopal' }), { status: 'in-review', requestedBy: new mongoose.Types.ObjectId() });
    assert.equal(asked.status, 'in-review');
    assert.equal(asked.brand_kind, 'undecided');
    assert.equal((await rules.listBrands({ kind: 'undecided' })).total, 1);
    await assert.rejects(shared.updateSharedCard(asked.product_id, { status: 'published' }), (err) => err.more.code === 'brand_undecided');
    await rules.decideBrand('Gopal', { kind: 'open' });
    assert.equal((await shared.updateSharedCard(asked.product_id, { status: 'published' })).status, 'published');
});

test('changing a live card to an authorised brand is refused', async () => {
    await rules.decideBrand("Lay's", { kind: 'open' });
    await rules.decideBrand('Nike', { kind: 'authorised' });
    const c = await shared.createSharedCard(card());
    await assert.rejects(shared.updateSharedCard(c.product_id, { brand: 'Nike' }), refused('brand', /Nike/));
    await assert.rejects(shared.updateSharedCard(c.product_id, { no_brand: true, brand: "Lay's" }), refused('no_brand', /Lay's/));
    const plain = await shared.updateSharedCard(c.product_id, { no_brand: true, brand: '' });
    assert.equal(plain.brand, null);
    assert.equal(plain.no_brand, true);
});

// ───────────── a seller's own listing

test('an open brand or no brand goes live without a paper', async () => {
    await rules.decideBrand("Lay's", { kind: 'open' });
    for (const say of [{ brand: 'LAYS' }, { no_brand: true }, { brand: 'Generic Product' }, {}]) {
        const { id } = await listing(say);
        await run(id);
        assert.equal(await statusOf(id), 'published', JSON.stringify(say));
    }
});

test('an authorised or unjudged brand waits for staff', async () => {
    await rules.decideBrand('Nike', { kind: 'authorised' });
    for (const brand of ['Nike', 'Gopal']) {
        const { id } = await listing({ brand });
        await run(id);
        assert.equal(await statusOf(id), 'in-review', brand);
        const check = await ListingCheck.findOne({ product_id: id }).lean();
        assert.equal(check.hold, 'brand');
        assert.match(check.flags[0], new RegExp(brand));
        const view = review.sellerView('in-review', check);
        assert.equal(view.state, 'team');
        assert.match(view.message, new RegExp(brand));
    }
    assert.deepEqual((await rules.listBrands({ kind: 'undecided' })).brands.map((b) => b.name), ['Gopal'], 'the new one is listed for staff');
});

test('staff approve the seller’s paper once; its held listings go on by themselves', async () => {
    await rules.decideBrand('Nike', { kind: 'authorised' });
    const a = await listing({ brand: 'Nike' });
    const b = await listing({ brand: 'nike', seller: a.seller });
    const other = await listing({ brand: 'Nike' });
    for (const x of [a, b, other]) await run(x.id);
    const asked = await rules.askPermission(a.seller._id, 'NIKE', 'https://files.example.test/nike-letter.pdf');
    assert.equal(asked.status, 'waiting');
    const [row] = await rules.listPermissions({ status: 'waiting' });
    assert.equal(row.brand, 'Nike');
    assert.equal(row.listings, 2);
    assert.equal(row.document_url, 'https://files.example.test/nike-letter.pdf');
    await rules.decidePermission(row.id, { status: 'approved', staffId: 's1' });
    await review.reviewDue({ logger: quiet });
    assert.equal(await statusOf(a.id), 'published');
    assert.equal(await statusOf(b.id), 'published');
    assert.equal(await statusOf(other.id), 'in-review', 'another seller still waits');
    // asking again does not undo it
    assert.equal((await rules.askPermission(a.seller._id, 'Nike', 'https://files.example.test/again.pdf')).status, 'approved');
});

test('a refused paper sends the listing back with the reason', async () => {
    await rules.decideBrand('Nike', { kind: 'authorised' });
    const a = await listing({ brand: 'Nike' });
    await rules.askPermission(a.seller._id, 'Nike', 'https://files.example.test/bill.jpg');
    await run(a.id);
    const [row] = await rules.listPermissions({ status: 'waiting' });
    await assert.rejects(rules.decidePermission(row.id, { status: 'refused' }), refused('note', /why/i));
    await rules.decidePermission(row.id, { status: 'refused', note: 'The bill is for one pair of shoes, not from Nike.' });
    await review.reviewDue({ logger: quiet });
    assert.equal(await statusOf(a.id), 'varification_failed');
    const check = await ListingCheck.findOne({ product_id: a.id }).lean();
    assert.match(check.reasons.join(' '), /one pair of shoes/);
});

test('staff open a brand: every listing held for it goes on', async () => {
    const a = await listing({ brand: 'Gopal' });
    await run(a.id);
    assert.equal(await statusOf(a.id), 'in-review');
    await rules.decideBrand('Gopal', { kind: 'open' });
    await review.reviewDue({ logger: quiet });
    assert.equal(await statusOf(a.id), 'published');
});

test('what was on sale before the rule stays on sale', async () => {
    const a = await listing({ brand: 'Laxmira', status: 'published' });
    await review.markLiveProducts({ logger: quiet });
    await review.noteBrandsOnSale({ logger: quiet });
    await Product.updateOne({ product_id: a.id }, { $set: { status: 'in-review' } }); // the seller changes the title
    await run(a.id);
    assert.equal(await statusOf(a.id), 'published');
    await Product.updateOne({ product_id: a.id }, { $set: { status: 'in-review', brand: 'Nike' } });
    await run(a.id);
    assert.equal(await statusOf(a.id), 'in-review', 'another brand is a new question');
});

test('staff publishing a held listing allows its brand for that listing', async () => {
    const a = await listing({ brand: 'Gopal' });
    await run(a.id);
    await Product.updateOne({ product_id: a.id }, { $set: { status: 'published' } });
    await review.recordStaffDecision(a.id, 'published', { staffId: 's1' });
    await Product.updateOne({ product_id: a.id }, { $set: { status: 'in-review' } });
    await run(a.id);
    assert.equal(await statusOf(a.id), 'published');
});

test('"no brand" with an authorised brand in the title waits for staff', async () => {
    await rules.decideBrand('Nike', { kind: 'authorised' });
    await rules.decideBrand('Apple', { kind: 'authorised', common_word: true });
    const held = await listing({ title: 'NIKE Air running shoes', no_brand: true });
    const cover = await listing({ title: 'Lace set for Nike shoes', no_brand: true });
    const fruit = await listing({ title: 'Shimla Apple box', no_brand: true });
    for (const x of [held, cover, fruit]) await run(x.id);
    assert.equal(await statusOf(held.id), 'in-review');
    assert.match((await ListingCheck.findOne({ product_id: held.id }).lean()).flags[0], /title names .*Nike/i);
    assert.equal(await statusOf(cover.id), 'published', 'something for that brand');
    assert.equal(await statusOf(fruit.id), 'published', 'an ordinary word');
});

// ───────────── what a page asks

test('a page learns at once whether a brand needs a paper', async () => {
    await rules.decideBrand("Lay's", { kind: 'open' });
    await rules.decideBrand('Nike', { kind: 'authorised' });
    const seller = new mongoose.Types.ObjectId();
    const lays = await rules.brandHints('lay', seller);
    assert.deepEqual(lays.brands.map((b) => [b.name, b.kind]), [["Lay's", 'open']]);
    assert.equal(lays.exact.kind, 'undecided', '“lay” itself is nobody’s brand yet: the page offers Lay’s first');
    assert.equal((await rules.brandHints('LAYS', seller)).exact.needs_paper, false);
    assert.equal((await rules.brandHints('nike', seller)).exact.needs_paper, true);
    assert.equal((await rules.brandHints('Something New', seller)).exact.needs_paper, true);
    await rules.askPermission(seller, 'Nike', 'https://files.example.test/letter.pdf');
    assert.equal((await rules.brandHints('nike', seller)).exact.permission, 'waiting');
});
