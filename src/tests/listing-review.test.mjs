/**
 * Automatic listing review and "Write with AI", against an in-memory MongoDB.
 * The AI provider is a stub (no network, no real key).
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/listing-review.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
// Photos for "Fill with AI" live on local disk here, whatever .env says.
process.env.MEDIA_STORAGE = 'local';
process.env.MEDIA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'oykloom-media-'));
process.env.MEDIA_PUBLIC_URL = '/media';
// New products go live at once here; the tests of the review time set it themselves.
process.env.LISTING_REVIEW_MINUTES = '0';

// The AI fails on purpose here; the next call may try again at once.
process.env.OUTSIDE_REST_MS = '0';

const review = await import('../services/catalog/listingReview.js');
const ai = await import('../services/ai/ai.js');
const { testAiSettings } = await import('../modules/admin/controllers/aiSettingsController.js');
const { writeProductCopy, suggestCategory } = await import('../services/ai/productCopy.js');
const { media } = await import('../utils/s3Service.js');
const { default: Product } = await import('../models/products/product.js');
const { default: ProductDescription } = await import('../models/products/productDescription.js');
const { default: ProductImage } = await import('../models/products/productImage.js');
const { default: ProductMeta } = await import('../models/products/productMeta.js');
const { default: ProductPrice } = await import('../models/products/productPrice.js');
const { default: ProductSellerSKU } = await import('../models/products/productSellerSku.js');
const { default: Category } = await import('../models/products/category.js');
const { default: Attribute } = await import('../models/products/attribute.js');
const { default: AttributeOption } = await import('../models/products/attributeOption.js');
const { default: CategoryAttribute } = await import('../models/products/categoryAttribute.js');
const { default: User } = await import('../models/users/user.js');
const { default: ListingCheck } = await import('../models/products/listingCheck.js');
const { default: AiSetting } = await import('../models/settings/aiSetting.js');

const { default: sharp } = await import('sharp');
const photos = await import('../services/catalog/mainImage.js');
const { saveReviewSettings } = await import('../services/settings/reviewSettings.js');

const quiet = { log() {}, warn() {} };

/** A product photo: a coloured block (x, y, w, h in %) on a background. */
async function photo({ size = [1200, 1500], on = '#ffffff', block = [25, 15, 50, 70], colour = '#8c1d40', format = 'jpeg' } = {}) {
    const [w, h] = size;
    const [x, y, bw, bh] = block;
    const box = await sharp({ create: { width: Math.round((w * bw) / 100), height: Math.round((h * bh) / 100), channels: 3, background: colour } }).png().toBuffer();
    return sharp({ create: { width: w, height: h, channels: 3, background: on } })
        .composite([{ input: box, left: Math.round((w * x) / 100), top: Math.round((h * y) / 100) }])[format]().toBuffer();
}
// Photos by address; any other address is a good photo on white.
const pictures = new Map();
const goodPhoto = await photo();
photos._setPhotoReader(async (url) => (pictures.has(url) ? pictures.get(url) : goodPhoto));
let mongo, seller, leaf, fabric, cotton;
let calls = [];
let answer = () => ({ ok: true, problems: [] });
const realFetch = globalThis.fetch;

// The provider stub: records each request and answers like the Messages API (with a thinking block first).
function stubClaude() {
    globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, headers: init.headers, body });
        const out = answer(body);
        if (out instanceof Error) return new Response(JSON.stringify({ error: { message: out.message } }), { status: out.status || 529 });
        return new Response(JSON.stringify({
            stop_reason: 'end_turn',
            content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(out) }],
        }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
}

let n = 0;
async function makeProduct({ title = `Block print cotton tee, size M, design ${n + 1}`, description = 'Soft cotton tee for everyday wear.', status = 'in-review', attributes = [{ name: 'Fabric', value: 'Cotton' }], mrp = 999, selling = 499, images = ['https://img.example/a.jpg'] } = {}) {
    n += 1;
    const p = await Product.create({ category_id: leaf._id, status, slug: `tee-${n}`, slug_hash: `h${n}`, brand: 'Indigo Co' });
    await ProductDescription.create({ product_id: p.product_id, title, description, language: 'en' });
    await ProductImage.create({ product_id: p.product_id, thumbnail_image: images[0] || null, gallery_images: images.slice(1) });
    await ProductMeta.create({ product_id: p.product_id, stock: 5, attributes: attributes.map((a) => ({ attributeId: fabric._id, name: a.name, value: a.value, optionId: cotton._id })) });
    await ProductPrice.create({ product_id: p.product_id, mrp, selling_price: selling });
    await ProductSellerSKU.create({ product_id: p.product_id, product: p._id, seller_id: seller._id });
    return p.product_id;
}
const statusOf = async (id) => (await Product.findOne({ product_id: id }).lean()).status;
const checkOf = (id) => ListingCheck.findOne({ product_id: id }).lean();
const settle = () => new Promise((r) => setTimeout(r, 300)); // lets a background AI check finish

const { decideBrand } = await import('../services/catalog/brandRules.js');
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    // Build every index first: a build racing a test write can stall it (production has its indexes).
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
    await decideBrand('Indigo Co', { kind: 'open' }); // a brand nobody has judged waits for staff (brand-rule.test.mjs)
    seller = await User.create({ phone: '9990002222', name: 'Indigo Co', status: 'active' });
    const root = await Category.create({ name: 'Clothing', slug: 'clothing' });
    leaf = await Category.create({ name: 'T-shirts', slug: 't-shirts', parent: root._id, ancestors: [root._id] });
    fabric = await Attribute.create({ name: 'Fabric' });
    cotton = await AttributeOption.create({ name: 'Cotton', value: 'Cotton', attributeId: fabric._id });
    await AttributeOption.create({ name: 'Linen', value: 'Linen', attributeId: fabric._id });
    await CategoryAttribute.create({ category_id: leaf._id, attribute_id: fabric._id, is_required: true });
});

after(async () => {
    globalThis.fetch = realFetch;
    await mongoose.disconnect();
    await mongo?.stop();
    fs.rmSync(process.env.MEDIA_DIR, { recursive: true, force: true });
});

beforeEach(async () => {
    globalThis.fetch = realFetch;
    calls = [];
    answer = () => ({ ok: true, problems: [] });
    process.env.LISTING_REVIEW_MINUTES = '0';
    pictures.clear();
    await Product.updateMany({ status: 'in-review' }, { status: 'archived' }); // left waiting by the test before
    await AiSetting.deleteMany({});
    await ai.saveAiSettings({ provider: 'anthropic', clear_key: true }); // resets the cached settings: no key = no AI
});

test('rules: a complete listing goes live without AI; broken rules go back with reasons', async () => {
    const good = await makeProduct();
    assert.equal((await review.reviewListing(good, { logger: quiet })).status, 'published');
    assert.equal((await checkOf(good)).ai, 'off');

    const bad = await makeProduct({ title: 'Tee', description: 'Mail me at shop@example.com. First copy of a famous brand.', attributes: [], images: [], selling: 1200 });
    const out = await review.reviewListing(bad, { logger: quiet });
    assert.equal(out.status, 'varification_failed');
    const reasons = (await checkOf(bad)).reasons.join(' | ');
    for (const part of ['title longer', 'photo', 'more than the MRP', 'Fill in Fabric', 'email addresses', 'genuine products']) {
        assert.ok(reasons.includes(part), `expected "${part}" in: ${reasons}`);
    }
    assert.deepEqual(review.sellerView('varification_failed', await checkOf(bad)).reasons.length, 6);
});

test('AI: background check after a save, Claude request shape, flags held for staff without a second call', async () => {
    stubClaude();
    await ai.saveAiSettings({ provider: 'anthropic', model: 'claude-opus-5-5', key: 'sk-ant-test-key-not-real-0000000000' });

    const id = await makeProduct();
    const first = await review.reviewAfterSave(id, quiet);
    assert.equal(first.status, 'in-review', 'the save answers before the AI');
    assert.equal(first.check.result, 'waiting');
    await settle();
    assert.equal(await statusOf(id), 'published');
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(call.headers['x-api-key'], 'sk-ant-test-key-not-real-0000000000');
    assert.equal(call.headers['anthropic-version'], '2026-10-21');
    assert.equal(call.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
    assert.equal(call.body.model, 'claude-opus-5-5');
    assert.equal(call.body.fallbacks, 'default');
    assert.equal(call.body.output_config.effort, 'low');
    assert.equal(call.body.output_config.format.type, 'json_schema');
    assert.equal(call.body.temperature, undefined, 'no sampling parameters');
    const asked = call.body.messages[0].content;
    assert.equal(asked.find((x) => x.type === 'image')?.source.media_type, 'image/jpeg', 'the main photo goes along, made smaller');
    assert.match(asked.find((x) => x.type === 'text').text, /Title: Block print cotton tee/);

    answer = () => ({ ok: false, problems: ['Looks like a counterfeit of a luxury brand.'] });
    const flagged = await makeProduct({ title: 'Designer bag, inspired by a famous label' });
    await review.reviewListing(flagged, { logger: quiet });
    assert.equal(await statusOf(flagged), 'in-review');
    let c = await checkOf(flagged);
    assert.equal(c.hold, 'ai');
    assert.deepEqual(c.flags, ['Looks like a counterfeit of a luxury brand.']);
    assert.equal(review.sellerView('in-review', c).message, 'Oykloom’s team is taking a closer look at this listing.');

    // Unchanged content (a stock sync bumps updatedAt): no second AI call.
    const before = calls.length;
    await Product.updateOne({ product_id: flagged }, { updatedAt: new Date(Date.now() + 1000) });
    assert.equal(await review.reviewDue({ logger: quiet }), 1);
    assert.equal(calls.length, before);
    c = await checkOf(flagged);
    assert.equal(c.ai, 'flagged');
});

test('AI down: tried 3 times, then the rules decide', async () => {
    stubClaude();
    answer = () => new Error('overloaded');
    await ai.saveAiSettings({ provider: 'anthropic', key: 'sk-ant-test-key-not-real-0000000000' });
    const id = await makeProduct();
    await review.reviewListing(id, { logger: quiet });
    assert.equal((await checkOf(id)).result, 'waiting');
    await review.reviewListing(id, { logger: quiet });
    assert.equal((await checkOf(id)).ai_tries, 2);
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'published');
    assert.equal((await checkOf(id)).ai, 'error');
    assert.equal(calls.length, 4, 'the last time also with the words alone');
});

test('the AI can’t look at photos for a while: tried again later, then it checks the words alone', async () => {
    stubClaude();
    answer = (body) => (Array.isArray(body.messages[0].content) ? Object.assign(new Error('content safety screening is temporarily unavailable'), { status: 503 }) : { ok: true, problems: [] });
    await ai.saveAiSettings({ provider: 'anthropic', key: 'sk-ant-test-key-not-real-0000000000' });
    const id = await makeProduct();
    await review.reviewListing(id, { logger: quiet });
    if (!Array.isArray(calls[0].body.messages[0].content)) return assert.fail('this product needs a photo for the test');
    assert.equal((await checkOf(id)).result, 'waiting', 'the photo matters: later once more');
    await review.reviewListing(id, { logger: quiet });
    await review.reviewListing(id, { logger: quiet });
    assert.equal((await checkOf(id)).ai, 'passed');
    assert.equal(calls.length, 4, 'three tries with the photo, then one without');
});

test('another copy of the service is checking it: this one leaves it alone', async () => {
    const { alone } = await import('@oykloom/events/fast');
    const id = await makeProduct();
    let done; const other = alone(`listing:${id}`, () => new Promise((r) => { done = r; }));
    assert.equal(await review.reviewListing(id, { logger: quiet }), null);
    assert.equal(await statusOf(id), 'in-review');
    done(); await other;
    assert.ok(await review.reviewListing(id, { logger: quiet }));
});

test('staff: a rejection stands until the seller changes the listing', async () => {
    const id = await makeProduct({ status: 'published' });
    await Product.updateOne({ product_id: id }, { status: 'varification_failed' });
    await review.recordStaffDecision(id, 'varification_failed', { note: 'Use a photo of the actual product.' });

    await Product.updateOne({ product_id: id }, { status: 'in-review', updatedAt: new Date(Date.now() + 1000) }); // sent again, unchanged
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'varification_failed');
    assert.deepEqual(review.sellerView('varification_failed', await checkOf(id)).reasons, ['Use a photo of the actual product.']);

    await ProductImage.updateOne({ product_id: id }, { thumbnail_image: 'https://img.example/real.jpg' });
    await Product.updateOne({ product_id: id }, { status: 'in-review', updatedAt: new Date(Date.now() + 2000) });
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'published', 'changed, it is checked afresh');
});

test('review time: a new product waits, then goes live by itself; the clock starts again after it was sent back', async () => {
    process.env.LISTING_REVIEW_MINUTES = '30';
    const id = await makeProduct();
    const out = await review.reviewAfterSave(id, quiet);
    assert.equal(out.status, 'in-review');
    let c = await checkOf(id);
    assert.equal(c.result, 'passed');
    assert.equal(Math.round((c.ready_at - c.submitted_at) / 60000), 30);
    const view = review.sellerView('in-review', c);
    assert.equal(view.state, 'scheduled');
    assert.equal(+view.live_at, +c.ready_at);
    assert.match(view.message, /goes live by itself at about|goes live by itself on/);
    assert.equal(await review.reviewDue({ logger: quiet }), 0, 'nothing to do before its time');

    // A change while it waits doesn't start the time again.
    await ProductDescription.updateOne({ product_id: id }, { description: 'Soft cotton tee for everyday wear, hand block printed in Jaipur.' });
    await Product.updateOne({ product_id: id }, { updatedAt: new Date(Date.now() + 1000) });
    assert.equal(await review.reviewDue({ logger: quiet }), 1);
    assert.equal(+(await checkOf(id)).ready_at, +c.ready_at);

    // Half an hour later.
    const ago = new Date(Date.now() - 31 * 60 * 1000);
    await ListingCheck.updateOne({ product_id: id }, { submitted_at: ago, ready_at: new Date(+ago + 30 * 60 * 1000) });
    assert.equal(await review.reviewDue({ logger: quiet }), 1);
    assert.equal(await statusOf(id), 'published');
    c = await checkOf(id);
    assert.equal(c.result, 'live');
    assert.ok(c.live_at);

    // Once it has been live, a change is checked straight away.
    await ProductDescription.updateOne({ product_id: id }, { description: 'Tee' });
    await Product.updateOne({ product_id: id }, { status: 'in-review', updatedAt: new Date(Date.now() + 2000) });
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'published', 'and a short text only warns');
    c = await checkOf(id);
    assert.ok(+c.live_at);

    // Sent back, then fixed an hour later: half an hour from then.
    const back = await makeProduct({ selling: 1200 });
    await review.reviewListing(back, { logger: quiet });
    assert.equal(await statusOf(back), 'varification_failed');
    await ListingCheck.updateOne({ product_id: back }, { submitted_at: new Date(Date.now() - 60 * 60 * 1000) });
    await ProductPrice.updateOne({ product_id: back }, { selling_price: 499 });
    await Product.updateOne({ product_id: back }, { status: 'in-review', updatedAt: new Date(Date.now() + 1000) });
    await review.reviewListing(back, { logger: quiet });
    c = await checkOf(back);
    assert.equal(c.result, 'passed');
    assert.ok(c.ready_at - Date.now() > 29 * 60 * 1000);
});

test('quality: a new product needs a telling title, a description and a photo that opens; a twin is sent back', async () => {
    const reasonsOf = async (id) => {
        await review.reviewListing(id, { logger: quiet });
        return (await checkOf(id)).reasons.join(' | ');
    };
    const thin = await makeProduct({ title: 'Kurta', description: 'Nice', images: ['https://img.example/tiny.jpg'] });
    pictures.set('https://img.example/tiny.jpg', await photo({ size: [200, 240] }));
    const thinReasons = await reasonsOf(thin);
    assert.match(thinReasons, /Say more in the title/);
    assert.match(thinReasons, /Write a description/);
    assert.match(thinReasons, /too small \(200 × 240\)/);

    const grocery = await makeProduct({ title: 'Aloo 1kg', description: 'Fresh potatoes, sorted and cleaned by hand.' });
    await review.reviewListing(grocery, { logger: quiet });
    assert.equal(await statusOf(grocery), 'published', 'two words that say what it is are enough');

    const text = await makeProduct({ images: ['https://img.example/page.jpg'] });
    pictures.set('https://img.example/page.jpg', Buffer.from('<html>not a photo</html>'));
    assert.match(await reasonsOf(text), /can’t be opened/);

    // Not there: once is a warning, twice (after a while) sends it back.
    process.env.LISTING_REVIEW_MINUTES = '30';
    const gone = await makeProduct({ images: ['https://img.example/gone.jpg', 'https://img.example/b.jpg'] });
    pictures.set('https://img.example/gone.jpg', null);
    await review.reviewListing(gone, { logger: quiet });
    let c = await checkOf(gone);
    assert.equal(c.result, 'passed');
    assert.deepEqual(c.warnings.map((w) => w.code), ['short_description', 'main_image_unreachable']);
    await ProductImage.updateOne({ product_id: gone }, { 'main_check.checked_at': new Date(Date.now() - 30 * 60 * 1000) });
    await ListingCheck.updateOne({ product_id: gone }, { ready_at: new Date(Date.now() - 1000) });
    assert.equal(await review.reviewDue({ logger: quiet }), 1);
    assert.match((await checkOf(gone)).reasons.join(), /can’t be loaded/);
    process.env.LISTING_REVIEW_MINUTES = '0';

    const first = await makeProduct({ title: 'Brass diya, set of 4', images: ['https://img.example/diya.jpg'] });
    await review.reviewListing(first, { logger: quiet });
    const second = await makeProduct({ title: 'Brass Diya - set of 4', images: ['https://img.example/diya-again.jpg'] });
    assert.match(await reasonsOf(second), /looks the same as your product “Brass diya, set of 4”/);
    assert.equal(await statusOf(first), 'published');
});

test('main photo: not on white is only a warning; the answer is kept with the photo', async () => {
    pictures.set('https://img.example/street.jpg', await photo({ on: '#7d8a6b' }));
    const id = await makeProduct({ images: ['https://img.example/street.jpg', 'https://img.example/b.jpg'] });
    const out = await review.reviewListing(id, { logger: quiet });
    assert.equal(out.status, 'published');
    const view = review.sellerView('published', await checkOf(id));
    assert.equal(view.state, 'live');
    assert.ok(view.warnings.some((w) => w.code === 'main_image_not_white'));
    const saved = (await ProductImage.findOne({ product_id: id }).lean()).main_check;
    assert.equal(saved.white, false);
    assert.equal(saved.url, 'https://img.example/street.jpg');
    assert.equal(saved.width, 1200);

    const seen = async (opts) => (await photos.analysePhoto(await photo(opts))).white;
    assert.equal(await seen({}), true);
    assert.equal(await seen({ format: 'png', on: '#f7f7f7' }), true, 'nearly white counts');
    assert.equal(await seen({ on: '#eeeeee' }), false, 'light grey doesn’t');
    assert.equal(await seen({ block: [25, 20, 50, 80] }), true, 'a model cut off at the bottom still counts');
    assert.equal(await seen({ block: [0, 0, 100, 100] }), false, 'a photo filled to the edges doesn’t');
    assert.equal(await photos.analysePhoto(Buffer.from('nope')), null);

    // A product listed before this check: its photo is looked at in the background.
    const old = await makeProduct({ status: 'published', images: ['https://img.example/street.jpg', 'https://img.example/b.jpg'] });
    assert.ok(await review.markLiveProducts({ logger: quiet }) >= 1);
    assert.ok((await checkOf(old)).live_at);
    assert.ok(await photos.checkPhotosDue({ logger: quiet, limit: 50 }) >= 1);
    assert.equal((await ProductImage.findOne({ product_id: old }).lean()).main_check.white, false);
});

test('publishing by itself off: staff see it passed; switched on again, it goes live', async () => {
    await saveReviewSettings({ listing_auto_publish: false });
    try {
        const id = await makeProduct();
        await review.reviewListing(id, { logger: quiet });
        const c = await checkOf(id);
        assert.equal(c.hold, 'off');
        assert.equal(review.sellerView('in-review', c).state, 'team');
        assert.equal(await review.reviewDue({ logger: quiet }), 0);
        await saveReviewSettings({ listing_auto_publish: true });
        assert.equal(await review.reviewDue({ logger: quiet }), 1);
        assert.equal(await statusOf(id), 'published');
    } finally {
        await saveReviewSettings({ listing_auto_publish: true });
    }
});

const later = (id, set = {}) => Product.updateOne({ product_id: id }, { status: 'in-review', updatedAt: new Date(Date.now() + 60e3 * (n += 1)), ...set });

test('tobacco, alcohol and medicines wait for staff, with the AI off and without asking it', async () => {
    const id = await makeProduct({ title: 'Royal Stag Whisky 750 ml', description: 'Blended whisky, sealed bottle, for adults.' });
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'in-review');
    const c = await checkOf(id);
    assert.equal(c.result, 'held');
    assert.equal(c.hold, 'restricted');
    assert.match(c.flags[0], /^Alcohol: .*Royal Stag.* in the title/);
    const view = review.sellerView('in-review', c);
    assert.equal(view.state, 'team');
    assert.match(view.message, /tobacco, alcohol and medicines/i);

    stubClaude();
    await ai.saveAiSettings({ provider: 'anthropic', key: 'sk-ant-test-key-not-real-0000000000' });
    const second = await makeProduct({ title: 'Gold Flake Kings cigarettes, pack of 10', description: 'Ten filter cigarettes in a sealed pack.' });
    await review.reviewListing(second, { logger: quiet });
    assert.equal((await checkOf(second)).hold, 'restricted');
    assert.equal(calls.length, 0);
});

test('staff approve a held medicine: it stays on sale when its price changes, but another kind is held again', async () => {
    const id = await makeProduct({ title: 'Triphala Churna 100 g, pack of 2', description: 'Ayurvedic powder for digestion, 100 g each.' });
    await review.reviewListing(id, { logger: quiet });
    assert.equal((await checkOf(id)).hold, 'restricted');
    await Product.updateOne({ product_id: id }, { status: 'published' });
    await review.recordStaffDecision(id, 'published', { staffId: 's1' });

    await ProductPrice.updateOne({ product_id: id }, { selling_price: 450 });
    await later(id);
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'published', 'a price change does not take it off sale');

    await ProductDescription.updateOne({ product_id: id }, { title: 'Gold Flake cigarettes 100 g, pack of 2' });
    await later(id);
    await review.reviewListing(id, { logger: quiet });
    assert.equal(await statusOf(id), 'in-review');
    assert.match((await checkOf(id)).flags.join(), /^Tobacco/);
});

test('what was on sale before the rule stays on sale; an ordinary product turned into alcohol is held', async () => {
    const old = await makeProduct({ title: 'Dolo 650 paracetamol tablets, strip', status: 'published' });
    const tee = await makeProduct({ status: 'published' });
    await review.markLiveProducts({ logger: quiet });
    assert.equal(await review.noteRestrictedOnSale({ logger: quiet }), 1);
    assert.equal(await review.noteRestrictedOnSale({ logger: quiet }), 0, 'once only');
    assert.equal(await statusOf(old), 'published');
    assert.match((await checkOf(old)).flags[0], /^Medicines: .*on sale before/, 'listed for staff to look at');

    await ProductPrice.updateOne({ product_id: old }, { selling_price: 450 });
    await later(old);
    await review.reviewListing(old, { logger: quiet });
    assert.equal(await statusOf(old), 'published');

    await ProductDescription.updateOne({ product_id: tee }, { title: 'Smirnoff vodka 750 ml, sealed bottle' });
    await later(tee);
    await review.reviewListing(tee, { logger: quiet });
    assert.equal(await statusOf(tee), 'in-review');
});

test('a shop\'s suggestion of a restricted item says so to staff', async () => {
    const { createSharedCard } = await import('../services/shops/sharedCatalog.js');
    const card = (title) => createSharedCard({ title, brand: 'X', pack_size: '10 pcs', mrp: 100, category_id: String(leaf._id) }, { status: 'in-review', requestedBy: seller._id });
    assert.match((await card('Ganesh Bidi')).restricted[0], /^Tobacco/);
    assert.deepEqual((await card('Glucose biscuits')).restricted, []);
});

test('a product changed during the check is not overwritten', async () => {
    const id = await makeProduct();
    const p = await Product.findOne({ product_id: id }).lean();
    // Simulate an edit landing between the read and the write.
    const realUpdate = Product.updateOne.bind(Product);
    Product.updateOne = async (filter, ...rest) => {
        if (filter?.status === 'in-review' && filter?.updatedAt) await realUpdate({ _id: p._id }, { updatedAt: new Date(Date.now() + 5000) }, { timestamps: false });
        return realUpdate(filter, ...rest);
    };
    try {
        const out = await review.reviewListing(id, { logger: quiet });
        assert.equal(out.stale, true);
    } finally {
        Product.updateOne = realUpdate;
    }
    assert.equal(await statusOf(id), 'in-review');
    assert.equal(await checkOf(id), null);
    assert.equal(await review.reviewDue({ logger: quiet }), 1, 'the next run checks the new version');
    assert.equal(await statusOf(id), 'published');
});

test('Write with AI: copy, keywords and details matched to the category options', async () => {
    stubClaude();
    await ai.saveAiSettings({ provider: 'anthropic', key: 'sk-ant-test-key-not-real-0000000000' });
    answer = () => ({
        title: '  **Indigo Co Block Print Cotton T-Shirt, Size M**  ',
        description: 'A soft tee.\n\n- Pure cotton\n- Hand block print',
        meta_title: 'Indigo Co Block Print Cotton T-Shirt',
        meta_description: 'Hand block printed cotton t-shirt from Indigo Co.',
        keywords: ['Cotton T-Shirt', 'block print', 'cotton t-shirt', '#printed tee'],
        attributes: [{ name: 'fabric', value: 'cotton' }, { name: 'Sleeve', value: 'Short' }, { name: 'Fabric', value: 'Silk' }],
    });
    const out = await writeProductCopy(String(seller._id), { title: 'block print tee', brand: 'Indigo Co', category_id: String(leaf._id) });
    assert.equal(out.title, 'Indigo Co Block Print Cotton T-Shirt, Size M');
    assert.equal(out.description, 'A soft tee.\n\n• Pure cotton\n• Hand block print');
    assert.deepEqual(out.keywords, ['cotton t-shirt', 'block print', 'printed tee']);
    assert.deepEqual(out.attributes, [{ attribute_id: String(fabric._id), name: 'Fabric', value: 'Cotton', option_id: String(cotton._id) }]);
    assert.match(calls[0].body.messages[0].content, /Fabric \(required\): one of Cotton \| Linen/);

    await assert.rejects(writeProductCopy(String(seller._id), { title: '', description: '' }), /product name/);
    await ai.saveAiSettings({ provider: 'anthropic', key: '', clear_key: true });
    await assert.rejects(writeProductCopy(String(seller._id), { title: 'tee' }), /isn’t switched on/);
});

test('Fill with AI: the photo goes to Claude, the category comes from the list, other addresses are never read', async () => {
    stubClaude();
    await ai.saveAiSettings({ provider: 'anthropic', key: 'sk-ant-test-key-not-real-0000000000' });
    const home = await Category.create({ name: 'Home', slug: 'home' });
    const sheets = await Category.create({ name: 'Bedsheets', slug: 'bedsheets', parent: home._id, ancestors: [home._id] });
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 7)]);
    const { url } = await media.put({ key: 'products/ai_tee.jpg', body: jpeg, contentType: 'image/jpeg' });
    const isCategory = (body) => body.output_config.format.schema.required.includes('choice');

    // Listed by path: 1. Clothing › T-shirts, 2. Home › Bedsheets
    answer = () => ({ choice: 1, others: [1, 2, 9] });
    const found = await suggestCategory(String(seller._id), { title: 'block print tee', images: [url, 'https://evil.test/x.jpg'] }, { logger: quiet });
    assert.deepEqual(found.category, { id: String(leaf._id), name: 'T-shirts', path: [{ id: String(leaf.parent), name: 'Clothing' }, { id: String(leaf._id), name: 'T-shirts' }] });
    assert.deepEqual(found.others.map((c) => c.id), [String(sheets._id)], 'the same, unknown and out-of-range numbers are dropped');
    assert.equal(found.photos_used, 1);
    const [call] = calls;
    assert.ok(isCategory(call.body));
    assert.deepEqual(call.body.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } });
    assert.match(call.body.messages[0].content[1].text, /Product name: block print tee[\s\S]*Photos of the product: 1/);
    assert.match(call.body.system[1].text, /^Categories:\n1\. Clothing › T-shirts\n2\. Home › Bedsheets$/);
    assert.deepEqual(call.body.system[1].cache_control, { type: 'ephemeral' }, 'the list is cached between products');
    assert.ok(calls.every((c) => c.url === 'https://api.anthropic.com/v1/messages'), 'the outside address is never fetched');

    // Not ours or not there: text only
    calls = [];
    answer = () => ({ choice: 0, others: [] });
    const none = await suggestCategory(String(seller._id), { title: 'tee', images: ['/media/../secret.jpg', 'https://evil.test/other/ai_tee.jpg', '/media/products/missing.jpg'] }, { logger: quiet });
    assert.equal(none.category, null);
    assert.equal(none.photos_used, 0);
    assert.equal(typeof calls[0].body.messages[0].content, 'string');

    // The API refuses the photo: asked once more without it
    calls = [];
    answer = (body) => (Array.isArray(body.messages[0].content) ? Object.assign(new Error('Could not process image'), { status: 400 }) : { choice: 2, others: [] });
    const retried = await suggestCategory(String(seller._id), { title: 'cotton bedsheet', images: [url] }, { logger: quiet });
    assert.equal(retried.category.id, String(sheets._id));
    assert.equal(retried.photos_used, 0);
    assert.equal(calls.length, 2);
    assert.doesNotMatch(calls[1].body.messages[0].content, /Photos of the product/);

    // Writing with a photo and no words yet
    calls = [];
    answer = () => ({ title: 'Indigo cotton t-shirt', description: 'A soft tee.', meta_title: 'Indigo cotton t-shirt', meta_description: 'Soft tee.', keywords: ['tee'], attributes: [] });
    const out = await writeProductCopy(String(seller._id), { title: '', images: [url], category_id: String(leaf._id) }, { logger: quiet });
    assert.equal(out.title, 'Indigo cotton t-shirt');
    assert.equal(out.photos_used, 1);
    assert.equal(calls[0].body.messages[0].content[0].type, 'image');
    await assert.rejects(writeProductCopy(String(seller._id), { title: '', images: ['https://evil.test/x.jpg'] }, { logger: quiet }), /product name/);
    await assert.rejects(suggestCategory(String(seller._id), {}, { logger: quiet }), /Add a photo/);
});

test('settings: the key is sealed and never shown', async () => {
    const view = await ai.saveAiSettings({ provider: 'nvidia', model: 'nvidia/nemotron-3-ultra-550b-a55b', key: 'nvapi-test-key-not-real-000000000000' });
    assert.equal(view.has_key, true);
    assert.equal(view.key_works, true);
    assert.ok(!JSON.stringify(view).includes('nvapi-test'));
    const doc = await AiSetting.findById('ai').lean();
    assert.ok(!doc.key_sealed.includes('nvapi-test'));
    await assert.rejects(ai.saveAiSettings({ provider: 'anthropic', key: 'nvapi-test-key-not-real-000000000000' }), /NVIDIA key/);
    assert.equal(view.key_end, '•••• 0000', 'only its end, to tell it from another key');
    assert.equal(view.photo_model, 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'another model looks at photos');
    await assert.rejects(ai.saveAiSettings({ provider: 'anthropic', model: 'claude-opus-5-6' }), /Paste the key for Claude/);
    await assert.rejects(ai.saveAiSettings({ provider: 'nvidia', model: 'two words' }), /no spaces/);

    // any model, without a list to choose from
    await ai.saveAiSettings({ provider: 'nvidia', model: 'moonshotai/kimi-k3.1-pro', photo_model: 'google/gemma-3-12b-it' });
    const setup = await ai.aiSetup();
    assert.deepEqual([setup.model, setup.photoModel], ['moonshotai/kimi-k3.1-pro', 'google/gemma-3-12b-it']);
});

test('settings: photos may be read by another company, with a key of its own', async () => {
    const NV = 'nvapi-test-key-not-real-000000000000';
    const GO = 'AQ.test-key-not-real-0000000000009999';
    await ai.saveAiSettings({ provider: 'nvidia', key: NV });
    await assert.rejects(ai.saveAiSettings({ provider: 'nvidia', photo_provider: 'google' }), /Paste the key for Google/);
    await assert.rejects(ai.saveAiSettings({ provider: 'nvidia', photo_provider: 'google', photo_key: NV }), /NVIDIA key/);
    await assert.rejects(ai.saveAiSettings({ provider: 'nvidia', key: GO }), /Google key/);
    await assert.rejects(ai.saveAiSettings({ provider: 'nvidia', photo_provider: 'other' }), /Choose/);

    const view = await ai.saveAiSettings({ provider: 'nvidia', photo_provider: 'google', photo_key: GO });
    assert.deepEqual([view.photo_provider, view.photo_model, view.photo_has_key, view.photo_key_works, view.photo_key_end], ['google', 'gemini-3.6-flash', true, true, '•••• 9999']);
    assert.ok(!JSON.stringify([view, await AiSetting.findById('ai').lean()]).includes(GO), 'sealed, and never shown');
    let setup = await ai.aiSetup();
    assert.deepEqual([setup.provider, setup.photoModel, setup.photos.provider, setup.photos.photoModel, setup.photos.key], ['nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 'google', 'gemini-3.6-flash', GO], 'NVIDIA still stands in');

    await ai.saveAiSettings({ provider: 'nvidia', photo_provider: 'google', photo_model: 'gemini-3.5-flash-lite' });
    setup = await ai.aiSetup();
    assert.deepEqual([setup.photos.photoModel, setup.photos.key], ['gemini-3.5-flash-lite', GO], 'an empty box keeps the saved key');

    const back = await ai.saveAiSettings({ provider: 'nvidia', photo_provider: '' });
    assert.deepEqual([back.photo_provider, back.photo_has_key], ['', false], 'a key that is not used any more is not kept');
    assert.equal((await ai.aiSetup()).photos, undefined);
    const one = await ai.saveAiSettings({ provider: 'google', photo_provider: 'google', key: GO });
    assert.deepEqual([one.provider, one.photo_provider], ['google', ''], 'the same company needs no second key');
});

test('settings: Google also takes a service account, as a file or in one line of letters', async () => {
    const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
    const file = JSON.stringify({ type: 'service_account', project_id: 'try-on', client_email: 'ai@try-on.test', private_key: privateKey, client_id: '1' }, null, 2);
    for (const key of [file, Buffer.from(file).toString('base64')]) {
        const view = await ai.saveAiSettings({ provider: 'google', key });
        assert.equal(view.key_end, 'project try-on');
        assert.deepEqual(JSON.parse((await ai.aiSetup()).key), { project_id: 'try-on', client_email: 'ai@try-on.test', private_key: privateKey });
    }
    await assert.rejects(ai.saveAiSettings({ provider: 'google', key: '{"project_id":"x"}' }), /service account/);
    await assert.rejects(ai.saveAiSettings({ provider: 'google', key: file.replace(/MII\w{8}/, 'MIIbroken00') }), /service account/);
});

test('the key test asks the company for photos too, and says what Google answered', async () => {
    await ai.saveAiSettings({ provider: 'nvidia', model: 'any/words', key: 'nvapi-test-key-not-real-000000000000', photo_provider: 'google', photo_key: 'AQ.test-key-not-real-0000000000001111' });
    let look = () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"answer":"red"}' }] }, finishReason: 'STOP' }] }));
    globalThis.fetch = async (url) => (url.includes('nvidia') ? new Response(JSON.stringify({ choices: [{ message: { content: '{"answer":true}' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } }) : look());
    const run = async () => {
        let sent;
        const res = { status() { return this; }, json(body) { sent = body; return this; } };
        await testAiSettings({}, res);
        return sent.data;
    };
    let out = await run();
    assert.deepEqual([out.words.model, out.words.ok, out.photos.model, out.photos.ok], ['any/words', true, 'gemini-3.6-flash', true]);
    look = () => new Response(JSON.stringify({ error: { message: 'Billing is not on for this project' } }), { status: 403 });
    out = await run();
    assert.deepEqual([out.words.ok, out.photos.ok], [true, false]);
    assert.match(out.photos.error, /Google doesn’t accept this key[^]*Billing/);
});

test('the key test asks the model for words and the model for photos', async () => {
    await ai.saveAiSettings({ provider: 'nvidia', model: 'any/words', photo_model: 'any/eyes', key: 'nvapi-test-key-not-real-000000000000' });
    const asked = [];
    let eyes = () => ({ choices: [{ delta: { content: '{"answer":"Red"}' }, finish_reason: 'stop' }] });
    globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        asked.push(body);
        const out = body.model === 'any/words' ? { choices: [{ delta: { content: '{"answer":true}' }, finish_reason: 'stop' }] } : eyes();
        return out.detail ? new Response(JSON.stringify(out), { status: 404 }) : new Response(`data: ${JSON.stringify(out)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
    };
    const run = async () => {
        let sent;
        const res = { status() { return this; }, json(body) { sent = body; return this; } };
        await testAiSettings({}, res);
        return sent.data;
    };
    let out = await run();
    assert.deepEqual([out.words.model, out.words.ok, out.photos.model, out.photos.ok], ['any/words', true, 'any/eyes', true]);
    const look = asked.find((b) => b.model === 'any/eyes');
    assert.match(look.messages[1].content[0].image_url.url, /^data:image\/jpeg;base64,/);
    eyes = () => ({ detail: "Function 'x': Not found for account 'y'" });
    out = await run();
    assert.deepEqual([out.words.ok, out.photos.ok], [true, false], 'each model has its own answer');
    assert.match(out.photos.error, /NVIDIA account/);
});

test('the key test names the models that this key may use when the chosen one is refused', async () => {
    await ai.saveAiSettings({ provider: 'nvidia', model: 'any/refused', photo_model: 'any/refused', key: 'nvapi-test-key-not-real-000000000000' });
    const allowed = new Set(['nvidia/nemotron-3.5-super-vl-120b-a12b', 'qwen/qwen4-35b-a3b']);
    globalThis.fetch = async (url, init) => {
        const body = JSON.parse(init.body);
        const photo = Array.isArray(body.messages[1].content);
        if (!allowed.has(body.model) || (photo && body.model.startsWith('qwen'))) return new Response(JSON.stringify({ detail: "Function 'x': Not found for account 'y'" }), { status: 404 });
        return new Response(JSON.stringify({ choices: [{ message: { content: photo ? '{"answer":"red"}' : '{"answer":true}' }, finish_reason: 'stop' }] }), { headers: { 'content-type': 'application/json' } });
    };
    let sent;
    const res = { status() { return this; }, json(body) { sent = body; return this; } };
    await testAiSettings({}, res);
    const { words, photos } = sent.data;
    assert.deepEqual([words.ok, words.works.sort()], [false, [...allowed].sort()]);
    assert.deepEqual([photos.ok, photos.works], [false, ['nvidia/nemotron-3.5-super-vl-120b-a12b']], 'for photos only what can see');

    // a wrong key: no use in trying others
    let calls = 0;
    globalThis.fetch = async () => { calls += 1; return new Response(JSON.stringify({ detail: 'no' }), { status: 401 }); };
    await testAiSettings({}, res);
    assert.equal(calls, 2);
    assert.equal(sent.data.words.works, undefined);
});
