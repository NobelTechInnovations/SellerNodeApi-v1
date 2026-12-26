/**
 * Loading the shared grocery list (scripts/seedSharedCatalog.js): the product files themselves,
 * the dry run, writing twice, what staff changed or made before, taking it out again, the photos
 * and the drawings. Against an in-memory MongoDB and a folder on disk, no network.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/seed-catalog.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { createMediaStore } from '@oykloom/events/storage';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
process.env.NODE_ENV = 'test';
const seed = await import('../../scripts/seedSharedCatalog.js');
const shared = await import('../services/shops/sharedCatalog.js');
const { decideBrand, noteBrand, judgeBrand } = await import('../services/catalog/brandRules.js');
const { default: Category } = await import('../models/products/category.js');
const { default: Product } = await import('../models/products/product.js');
const { default: ProductPrice } = await import('../models/products/productPrice.js');
const { default: ProductImage } = await import('../models/products/productImage.js');
const { default: ProductDescription } = await import('../models/products/productDescription.js');
const { default: Brand } = await import('../models/shops/brand.js');
const { default: OrderProduct } = await import('../models/orders/orderProduct.js');

let mongo; let dir; let chips; let veg; let lines;
const log = (line) => lines.push(line);
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri('seed_catalog'));
    await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-catalog-'));
});
after(async () => { await mongoose.disconnect(); await mongo?.stop(); await fs.rm(dir, { recursive: true, force: true }); });
beforeEach(async () => {
    lines = [];
    await Promise.all((await mongoose.connection.db.collections()).map((c) => c.deleteMany({})));
    const grocery = await Category.create({ name: 'Grocery', slug: 'grocery', same_day_only: true });
    const snacks = await Category.create({ name: 'Snacks & Namkeen', slug: 'snacks', parent: grocery._id, ancestors: [grocery._id] });
    const fresh = await Category.create({ name: 'Fruits & Vegetables', slug: 'fresh', parent: grocery._id, ancestors: [grocery._id] });
    chips = await Category.create({ name: 'Chips & Crisps', slug: 'chips', parent: snacks._id, ancestors: [grocery._id, snacks._id] });
    veg = await Category.create({ name: 'Fresh Vegetables', slug: 'veg', parent: fresh._id, ancestors: [grocery._id, fresh._id] });
});

const CHIPS = ['Grocery', 'Snacks & Namkeen', 'Chips & Crisps'];
const VEG = ['Grocery', 'Fruits & Vegetables', 'Fresh Vegetables'];
const PHOTO = 'https://images.openfoodfacts.org/images/products/890/149/150/3020/front_en.35.400.jpg';
const lays = (over = {}) => ({ key: 'lays-magic-masala-48-g', path: CHIPS, brand: "Lay's", title: "Lay's Magic Masala Potato Chips", size: '48 g', barcode: '8901491503020', photo: PHOTO, starter: true, from: 'openfoodfacts', ...over });
const onion = (over = {}) => ({ key: 'onion-1-kg', path: VEG, brand: null, title: 'Onion (Pyaz)', size: '1 kg', loose: true, from: 'own', ...over });
const gems = (over = {}) => ({ key: 'bingo-chips-30-g', path: CHIPS, brand: 'Bingo!', title: 'Bingo! Potato Chips', size: '30 g', draft: true, from: 'unchecked', ...over });
const BRANDS = [{ name: "Lay's", kind: 'open', aliases: ['Lay'] }, { name: 'Bingo!', kind: 'open' }, { name: 'Nike', kind: 'authorised' }];
const list = (cards = [lays(), onion(), gems()], brands = BRANDS) => ({ brands, cards });
const load = (l = list(), more = {}) => seed.seedCatalog(l, { write: true, log, ...more });
const byKey = async (key) => Product.findOne({ seed_key: key }).lean();
const titleOf = async (p) => (await ProductDescription.findOne({ product_id: p.product_id }).lean())?.title;
const everything = async () => {
    const out = {};
    for (const c of await mongoose.connection.db.collections()) out[c.collectionName] = await c.find({}).sort({ _id: 1 }).toArray();
    return out;
};

// ───────────── the files

test('the product files are right: real categories, one barcode each, open brands, nothing forbidden', () => {
    const files = seed.readList();
    assert.deepEqual(seed.checkList(files), []);
    assert.ok(files.cards.length >= 1500, `${files.cards.length} products`);
    assert.ok(files.cards.filter((c) => c.starter).length >= 200, 'everyday items');
    assert.ok(files.cards.some((c) => c.brand === null && /Diya/.test(c.title)), 'a clay diya, without a brand');
    assert.ok(files.cards.every((c) => c.mrp === undefined), 'no MRP: nobody can name a source for one');
});

test('a mistake in the files is found before anything is loaded', () => {
    const wrong = (card, brands) => seed.checkList(list([lays(), card], brands)).join('\n');
    assert.match(wrong(lays({ key: 'x', title: 'Other', barcode: '8901491503021' })), /x: barcode 8901491503021 has a wrong check digit/);
    assert.match(wrong(lays({ key: 'x', title: 'Other' })), /x: barcode 8901491503020 is also on lays-magic-masala-48-g/);
    assert.match(wrong(lays({ barcode: undefined, title: 'Other' })), /lays-magic-masala-48-g: the key is there twice/);
    assert.match(wrong(lays({ key: 'x', barcode: undefined })), /x: the same name and size as lays-magic-masala-48-g/);
    assert.match(wrong(onion({ path: ['Grocery', 'Snacks & Namkeen', 'Vegetables'] })), /onion-1-kg: no category Grocery ▸ Snacks & Namkeen ▸ Vegetables/);
    assert.match(wrong(onion({ brand: undefined })), /onion-1-kg: write the brand, or null for none/);
    assert.match(wrong(onion({ brand: 'Unknown' })), /onion-1-kg: the brand “Unknown” is not in brands.json/);
    assert.match(wrong(onion({ brand: 'Nike' })), /onion-1-kg: “Nike” is only for authorised sellers/);
    assert.match(wrong(onion({ title: 'Gold Flake Cigarettes' })), /onion-1-kg: Tobacco/);
    assert.match(wrong(onion({ photo: 'https://www.example-shop.com/onion.jpg' })), /onion-1-kg: the photo is not from an open collection/);
    assert.match(wrong(onion({ size: '' })), /onion-1-kg: write the size/);
    assert.match(wrong(onion({ mrp: 40 })), /onion-1-kg: an MRP needs mrp_source/);
    assert.match(wrong(onion(), [...BRANDS, { name: 'LAYS', kind: 'open' }]), /brand “LAYS” is there twice/);
    assert.equal(wrong(onion()), '');
});

// ───────────── loading

test('a dry run writes nothing and says how many would be added per department', async () => {
    const r = await load(list(), { write: false });
    assert.equal(await Product.countDocuments(), 0);
    assert.equal(await Brand.countDocuments(), 0);
    assert.deepEqual(r.departments, { Grocery: { new: 3 } });
    assert.match(lines.join('\n'), /Grocery\s+3 new/);
    assert.match(lines.join('\n'), /Dry run: 3 of 3 products would be added/);
});

test('writing makes the brands and the cards, as staff would have made them', async () => {
    const r = await load();
    assert.deepEqual([r.cards.new, r.brands.new], [3, 3]);
    assert.deepEqual([(await judgeBrand('LAYS')).kind, (await judgeBrand('nike')).kind], ['open', 'authorised']);

    const chip = await byKey('lays-magic-masala-48-g');
    assert.deepEqual(
        [chip.catalog, chip.status, chip.brand, chip.no_brand, chip.pack_size, chip.barcode, String(chip.category_id), chip.starter, chip.seed_tag],
        ['shared', 'published', "Lay's", false, '48 g', '8901491503020', String(chips._id), true, seed.SEED_TAG],
    );
    assert.equal(await titleOf(chip), "Lay's Magic Masala Potato Chips");
    const veggie = await byKey('onion-1-kg');
    assert.deepEqual([veggie.brand, veggie.no_brand, veggie.loose, veggie.barcode, String(veggie.category_id)], [undefined, true, true, undefined, String(veg._id)]);
    assert.equal((await byKey('bingo-chips-30-g')).status, 'draft', 'not checked yet: staff look first');
    assert.equal(await ProductPrice.countDocuments(), 0, 'no invented MRP');
});

test('a second run changes nothing at all', async () => {
    await load();
    const was = await everything();
    const r = await load();
    assert.deepEqual([r.cards.new, r.cards.same, r.brands.new, r.brands.kept], [0, 3, 0, 3]);
    assert.deepEqual(await everything(), was);
});

test('a card staff changed stays as they left it; an untouched one follows the list', async () => {
    await load();
    const chip = await byKey('lays-magic-masala-48-g');
    await shared.updateSharedCard(chip.product_id, { title: 'Lay’s Masala (new pack)' });
    await shared.updateSharedCard((await byKey('bingo-chips-30-g')).product_id, { status: 'published' });
    const r = await load(list([lays({ title: "Lay's India's Magic Masala", size: '50 g' }), onion({ title: 'Red Onion (Pyaz)' }), gems({ size: '35 g' })]));
    assert.deepEqual([r.cards.updated, r.cards.changed_by_staff], [1, 2]);
    const now = await byKey('lays-magic-masala-48-g');
    assert.deepEqual([await titleOf(now), now.pack_size], ['Lay’s Masala (new pack)', '48 g']);
    assert.equal(await titleOf(await byKey('onion-1-kg')), 'Red Onion (Pyaz)');
    assert.equal((await byKey('bingo-chips-30-g')).pack_size, '30 g');
    const again = await load(list([lays(), onion({ title: 'Red Onion (Pyaz)' }), gems()]));
    assert.deepEqual([again.cards.updated, again.cards.same], [0, 1], 'the followed one counts as untouched again');
});

test('an MRP staff put on a card stays, also when the list changes', async () => {
    await load();
    const chip = await byKey('lays-magic-masala-48-g');
    await shared.updateSharedCard(chip.product_id, { mrp: 20, mrp_source: 'Photo of the pack' });
    const r = await load(list([lays({ title: "Lay's India's Magic Masala" }), onion(), gems()]));
    assert.equal(r.cards.updated, 1, 'the MRP is not in the list, so it is no reason to leave the card out');
    assert.equal((await shared.sharedCards({ ids: [chip.product_id] }))[0].mrp, 20);
});

test('an item staff made themselves is not made twice', async () => {
    await decideBrand("Lay's", { kind: 'open' });
    await shared.createSharedCard({ title: 'Lays masala', brand: "Lay's", pack_size: '48 g', barcode: '8901491503020', category_id: String(chips._id) });
    await shared.createSharedCard({ title: 'onion (pyaz)', no_brand: true, loose: true, pack_size: '1 KG', category_id: String(veg._id) });
    const r = await load();
    assert.deepEqual([r.cards.new, r.cards.already_made], [1, 2]);
    assert.equal(await Product.countDocuments({ catalog: 'shared' }), 3);
});

test('what staff decided about a brand stays, and an authorised brand gets no cards', async () => {
    await decideBrand("Lay's", { kind: 'authorised', staffId: 'staff-1', note: 'Company asked us' });
    await noteBrand('BINGO', 'seller'); // somebody typed it, nobody judged it
    const r = await load();
    assert.deepEqual([r.brands.new, r.brands.decided, r.brands.kept], [1, 1, 1]);
    assert.deepEqual([(await judgeBrand("Lay's")).kind, (await judgeBrand('Bingo')).kind], ['authorised', 'open']);
    assert.deepEqual([r.cards.new, r.cards.brand_refused], [2, 1]);
    assert.equal(await byKey('lays-magic-masala-48-g'), null);
    assert.match(lines.join('\n'), /only for authorised sellers here: Lay's \(1\)/);
});

test('a name that staff gave to another brand is left there', async () => {
    await decideBrand('Lay', { kind: 'authorised', name: 'Lay Fashion', staffId: 'staff-1' });
    const r = await load();
    assert.equal(r.brands.new, 3);
    assert.deepEqual([(await judgeBrand('Lay')).name, (await judgeBrand("Lay's")).kind], ['Lay Fashion', 'open']);
});

test('older category names count too; a missing category is reported, not made', async () => {
    await Category.updateOne({ slug: 'grocery' }, { $set: { name: 'Grocery Fresh' } });
    await Category.updateOne({ slug: 'veg' }, { $set: { name: 'Vegetables' } });
    await Category.deleteOne({ slug: 'chips' });
    const r = await load();
    assert.deepEqual([r.cards.new, r.cards.no_category], [1, 2]);
    assert.equal(String((await byKey('onion-1-kg')).category_id), String(veg._id));
    assert.match(lines.join('\n'), /Grocery ▸ Snacks & Namkeen ▸ Chips & Crisps \(2\)/);
    assert.match(lines.join('\n'), /catalog:taxonomy/);
    assert.equal(await Category.countDocuments(), 4);
});

test('a row taken off the list leaves its card where it is, and says so', async () => {
    await load();
    const r = await load(list([lays()]));
    assert.equal(r.cards.gone, 2);
    assert.equal(await Product.countDocuments({ seed_tag: seed.SEED_TAG }), 3);
    assert.match(lines.join('\n'), /2 loaded earlier are no longer in the list/);
});

test('one card that fails does not stop the others', async () => {
    await load(list([onion()]));
    await Product.updateOne({ seed_key: 'onion-1-kg' }, { $set: { barcode: '8901491503020', seed_key: 'somebody-else' } });
    await Product.updateOne({ seed_key: 'somebody-else' }, { $set: { catalog: 'seller' } }); // a seller's own listing has this barcode
    const r = await load(list([lays(), gems()]));
    assert.deepEqual([r.cards.new, r.cards.already_made], [1, 1]);
});

// ───────────── taking it out again

test('--remove takes out what nobody uses and keeps the rest', async () => {
    const more = ['a', 'b', 'c'].map((x) => onion({ key: `diya-${x}`, title: `Clay Diya ${x.toUpperCase()}` }));
    await load(list([lays(), onion(), gems(), ...more]));
    const shop = new mongoose.Types.ObjectId();
    await shared.addOffer(shop, { product_id: (await byKey('onion-1-kg')).product_id, price: 30, stock: 4 });
    await shared.updateSharedCard((await byKey('diya-a')).product_id, { title: 'Clay Diya, big' });
    await OrderProduct.collection.insertOne({ productId: (await byKey('diya-b')).product_id, qty: 1 }); // once sold
    await decideBrand('Bingo!', { kind: 'open', staffId: 'staff-1' });

    const dry = await seed.removeCatalog({ write: false, log });
    assert.deepEqual([dry.cards, dry.kept], [3, 3]);
    assert.equal(await Product.countDocuments(), 6, 'a dry run takes nothing out');

    const r = await seed.removeCatalog({ write: true, log });
    assert.deepEqual([r.cards, r.kept, r.brands], [3, 3, 2]);
    assert.deepEqual((await Product.distinct('seed_key')).sort(), ['diya-a', 'diya-b', 'onion-1-kg']);
    assert.equal(await ProductDescription.countDocuments(), 3, 'nothing of the others is left behind');
    assert.deepEqual(await Brand.distinct('name'), ['Bingo!'], 'a brand staff decided stays');
    assert.equal((await load()).cards.new, 2, 'and it can be loaded again');
});

// ───────────── photos

const store = () => createMediaStore({}, { driver: 'local', local: { dir: path.join(dir, 'media'), publicUrl: '/media' } });
/** A wide picture, red on the left and blue on the right. */
const picture = () => sharp({ create: { width: 60, height: 30, channels: 3, background: '#0000ff' } })
    .composite([{ input: { create: { width: 30, height: 30, channels: 3, background: '#ff0000' } }, left: 0, top: 0 }]).jpeg().toBuffer();
const photos = (l, more = {}) => seed.seedPhotos(l, { write: true, log, media: store(), wait: 0, fetchPhoto: picture, ...more });
const imageOf = async (key) => ProductImage.findOne({ product_id: (await byKey(key)).product_id }).lean();
const fileOf = (url) => sharp(path.join(dir, 'media', url.replace('/media/', '')));

test('photos are stored with us, turned upright, with whose they are and the licence', async () => {
    const l = list([lays({ turn: 90 }), onion()]);
    await load(l);
    const r = await photos(l);
    assert.deepEqual([r.stored, r.failed], [1, 0]);
    const img = await imageOf('lays-magic-masala-48-g');
    assert.match(img.thumbnail_image, /^\/media\/products\/grocery\/lays-magic-masala-48-g-[0-9a-f]{8}\.webp$/);
    assert.deepEqual(img.gallery_images, [img.thumbnail_image]);
    assert.deepEqual(img.credit, { source: 'Open Food Facts contributors', licence: 'CC BY-SA 3.0', page: 'https://world.openfoodfacts.org/product/8901491503020' });
    const { width, height, format } = await fileOf(img.thumbnail_image).metadata();
    assert.deepEqual([width, height, format], [30, 60, 'webp']);
    const [red, , blue] = await fileOf(img.thumbnail_image).extract({ left: 10, top: 5, width: 5, height: 5 }).raw().toBuffer();
    assert.ok(red > 200 && blue < 60, 'turned clockwise: what was left is on top');
});

test('a dry run of the photos fetches and stores nothing', async () => {
    await load();
    const r = await photos(list(), { write: false, fetchPhoto: () => assert.fail('no fetching') });
    assert.equal(r.todo, 1);
    assert.equal(await ProductImage.countDocuments(), 0);
});

test('photos again: nothing twice, staff’s own photo stays, and one they took away does not come back', async () => {
    await load();
    await photos(list());
    const never = { fetchPhoto: () => assert.fail('fetched again') };
    assert.deepEqual((await photos(list(), never)).stored, 0);

    const chip = await byKey('lays-magic-masala-48-g');
    await shared.updateSharedCard(chip.product_id, { image_url: '' });
    assert.equal((await photos(list(), never)).stored, 0, 'staff took it away');
    await shared.updateSharedCard(chip.product_id, { image_url: 'https://cdn.example/own.jpg' });
    assert.equal((await photos(list([lays({ photo: PHOTO.replace('.35.', '.36.') })]), never)).stored, 0);
    assert.equal((await imageOf('lays-magic-masala-48-g')).thumbnail_image, 'https://cdn.example/own.jpg');
});

test('a better photo in the list replaces the one we stored', async () => {
    await load();
    await photos(list());
    const was = (await imageOf('lays-magic-masala-48-g')).thumbnail_image;
    assert.equal((await photos(list([lays({ turn: 180 })]))).stored, 1);
    assert.notEqual((await imageOf('lays-magic-masala-48-g')).thumbnail_image, was, 'a new address, so no old copy is shown');
});

test('a photo that can’t be fetched is reported and tried again next time', async () => {
    await load();
    const r = await photos(list(), { fetchPhoto: async () => { throw new Error('HTTP 503'); } });
    assert.deepEqual([r.stored, r.failed], [0, 1]);
    assert.match(lines.join('\n'), /lays-magic-masala-48-g: HTTP 503/);
    assert.equal((await photos(list(), { fetchPhoto: async () => Buffer.from('<html>not a picture</html>') })).failed, 1);
    assert.equal((await photos(list())).stored, 1);
});

test('photos already fetched are read from the folder', async () => {
    const folder = path.join(dir, 'fetched');
    await fs.mkdir(folder, { recursive: true });
    await load();
    await fs.writeFile(path.join(folder, seed.photoFile(PHOTO)), await picture());
    assert.equal((await photos(list(), { photoDir: folder, fetchPhoto: () => assert.fail('it is in the folder') })).stored, 1);
});

// ───────────── drawings

test('categories get a neutral drawing for items without a photo; one that staff chose stays', async () => {
    await Category.updateOne({ slug: 'veg' }, { $set: { stand_in: '/media/own.webp' } });
    const drawings = [{ path: CHIPS.slice(0, 2), svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#fc0"/></svg>' }, { path: VEG, svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>' }];
    const r = await seed.seedDrawings(drawings, { write: true, log, media: store() });
    assert.deepEqual([r.stored, r.kept], [1, 1]);
    const snacks = await Category.findOne({ slug: 'snacks' }).lean();
    assert.match(snacks.stand_in, /^\/media\/categories\/drawings\/grocery-snacks-and-namkeen-[0-9a-f]{8}\.webp$/);
    assert.deepEqual([(await fileOf(snacks.stand_in).metadata()).width, (await Category.findOne({ slug: 'veg' }).lean()).stand_in], [600, '/media/own.webp']);
    assert.equal((await seed.seedDrawings(drawings, { write: true, log, media: store() })).stored, 0, 'once');

    await seed.removeCatalog({ write: true, log, media: store() });
    assert.equal((await Category.findOne({ slug: 'snacks' }).lean()).stand_in, undefined);
    assert.equal((await Category.findOne({ slug: 'veg' }).lean()).stand_in, '/media/own.webp');
});

test('a drawing stays while an item that stays needs it, its category’s or its section’s', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>';
    const drawings = [{ path: CHIPS.slice(0, 2), svg }, { path: VEG, svg }];
    await load(list([lays(), onion()]));
    await seed.seedDrawings(drawings, { write: true, log, media: store() });
    const shop = new mongoose.Types.ObjectId();
    const drawn = async () => Object.fromEntries((await Category.find({ slug: { $in: ['snacks', 'veg'] } }).lean()).map((c) => [c.slug, Boolean(c.stand_in)]));

    await shared.addOffer(shop, { product_id: (await byKey('onion-1-kg')).product_id, price: 30, stock: 4 });
    const r = await seed.removeCatalog({ write: true, log, media: store() });
    assert.deepEqual([r.kept, r.drawings, await drawn()], [1, 1, { snacks: false, veg: true }]);

    await load(list([lays(), onion()]));
    await seed.seedDrawings(drawings, { write: true, log, media: store() });
    await shared.addOffer(shop, { product_id: (await byKey(lays().key)).product_id, mrp: 20, price: 20, stock: 4 });
    assert.deepEqual([(await seed.removeCatalog({ write: true, log, media: store() })).drawings, await drawn()], [0, { snacks: true, veg: true }], 'the chips are drawn by their section');
});

test('every category of the list has a drawing, its own or its section’s', () => {
    const drawn = new Set(seed.readDrawings().map((d) => d.path.join(' ▸ ')));
    const without = [...new Set(seed.readList().cards.map((c) => c.path.join(' ▸ ')))].filter((p) => !drawn.has(p) && !drawn.has(p.split(' ▸ ').slice(0, 2).join(' ▸ ')));
    assert.deepEqual(without, []);
});
