/**
 * Reviews (shared checks, seller limits), the Product story cleaner and the
 * 3XL/4XL size options, against an in-memory MongoDB. No email leaves the
 * machine: without a mailbox, outside production, emails go to the log.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/reviews.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

process.env.NODE_ENV = 'test';
process.env.SMTP_HOST = ''; // never a real mailbox, whatever .env says
process.env.MEDIA_PUBLIC_URL = 'https://media.example.test';

const rules = await import('@oykloom/events');
const { sanitizeStory, prepareStory } = await import('../services/catalog/productStory.js');
const { ensureLetterSizes } = await import('../services/catalog/letterSizes.js');
const seller = await import('../modules/seller/controllers/reviewController.js');
const ReviewCopy = (await import('../models/reviews/reviewCopy.js')).default;
const ReviewRequest = (await import('../models/reviews/reviewRequest.js')).default;
const BuyerAccount = (await import('../models/customers/buyerAccount.js')).default;
const Order = (await import('../models/orders/order.js')).default;
const OrderProduct = (await import('../models/orders/orderProduct.js')).default;

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await Promise.all([ReviewRequest.syncIndexes(), ReviewCopy.syncIndexes()]);
});
after(async () => {
    await mongoose.disconnect();
    await mongod?.stop();
});

/** Calls a controller with a fake request; → { status, body } */
async function call(fn, { user, params = {}, query = {}, body = {} }) {
    let status = 200;
    let payload = null;
    const res = { status(s) { status = s; return this; }, json(b) { payload = b; return this; } };
    const quiet = console.log;
    console.log = () => {}; // the email that goes to the log
    try {
        await fn({ user, params, query, body }, res);
    } finally {
        console.log = quiet;
    }
    return { status, body: payload };
}

test('review text checks: English, Hindi and Hinglish abuse, contact details, repeats', () => {
    for (const ok of ['Nice product', 'mere kutte ko pasand aaya', 'chot lagi thi par theek hai', 'shiitake mushrooms were fresh', 'Great class, passed the assessment']) {
        assert.deepEqual(rules.checkReviewText({ body: ok }).flags, [], ok);
    }
    const codes = (body) => rules.checkReviewText({ body }).flags.map((f) => f.code);
    assert.ok(codes('total chutiya seller').includes('abuse'));
    assert.ok(codes('बहनचोद').includes('abuse'));
    assert.ok(codes('f**k this').includes('abuse'));
    assert.ok(codes('I will kill you').includes('threat'));
    assert.deepEqual(codes('whatsapp me on 98765 43210').sort(), ['contact', 'phone']);
    assert.ok(codes('buy at www.cheap-deals.example').includes('link'));
    assert.ok(codes('goooooood good good good good').includes('repeated'));
    assert.equal(rules.maskContacts('call 9876543210 or mail a@b.co'), 'call [phone hidden] or mail [email hidden]');
});

test('review decision: clean waits for the hold, spam is flagged and holds the buyer', () => {
    assert.deepEqual(rules.reviewDecision({}), { status: 'pending', flags: [], holdCustomer: false });
    const spam = rules.reviewDecision({ textFlags: rules.checkReviewText({ body: 'whatsapp 9876543210' }).flags });
    assert.equal(spam.status, 'flagged');
    assert.equal(spam.holdCustomer, true);
    const held = rules.reviewDecision({ customerHeld: true });
    assert.equal(held.status, 'flagged');
    assert.equal(held.holdCustomer, false); // already held
    assert.equal(rules.reviewActionTarget('flagged', 'approve'), 'published');
    assert.equal(rules.reviewActionTarget('published', 'approve'), null);
    assert.equal(rules.reviewActionTarget('published', 'hide'), 'hidden');
});

test('product story: scripts, frames, handlers, outside links and layout styles are removed', () => {
    const { html, removed } = sanitizeStory('<h2 onclick="x()">Hi</h2><script>alert(1)</script><iframe src="https://x.test"></iframe>'
        + '<p style="position:fixed;text-align:center">Text <a href="https://elsewhere.test">there</a> <a href="/gspin/P-1/x">here</a></p>'
        + '<div class="story-split evil"><img src="https://media.example.test/a.jpg" alt="A"><img src="data:image/png;base64,AAA"></div>');
    assert.ok(!/script|iframe|onclick|position|evil|data:|elsewhere/.test(html), html);
    assert.match(html, /<a href="\/gspin\/P-1\/x">here<\/a>/);
    assert.match(html, /text-align:center/);
    assert.match(html, /class="story-split"/);
    assert.ok(removed.length >= 4);
    assert.equal(prepareStory('<p>Call 98765 43210 for offers</p>').ok, false);
    assert.equal(prepareStory('<p>Made by hand in Jaipur.</p>').ok, true);
});

test('3XL and 4XL: added once to clothing size tags with XL, never to diaper or shoe sizes', async () => {
    const db = mongoose.connection.db;
    const [size, diaper, shoe] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
    await db.collection('attributes').insertMany([{ _id: size, name: 'Size' }, { _id: diaper, name: 'Diaper Size' }, { _id: shoe, name: 'Shoe Size' }]);
    await db.collection('attributeoptions').createIndex({ attributeId: 1, name: 1, value: 1 }, { unique: true });
    await db.collection('attributeoptions').insertMany([
        ...['S', 'M', 'L', 'XL', 'XXL'].map((v) => ({ name: v, value: v, attributeId: size })),
        ...['S', 'M', 'L', 'XL', 'XXL'].map((v) => ({ name: v, value: v, attributeId: diaper })),
        ...['UK 7', 'UK 8'].map((v) => ({ name: v, value: v, attributeId: shoe })),
    ]);
    assert.deepEqual(await ensureLetterSizes(db, { write: false }), [{ attribute: 'Size', values: ['3XL', '4XL'] }]);
    assert.equal(await db.collection('attributeoptions').countDocuments({ attributeId: size }), 5); // dry run
    await ensureLetterSizes(db, { write: true });
    assert.deepEqual(await ensureLetterSizes(db, { write: true }), []); // once
    const values = (await db.collection('attributeoptions').find({ attributeId: size }).toArray()).map((o) => o.value);
    assert.ok(values.includes('3XL') && values.includes('4XL'));
    assert.equal(await db.collection('attributeoptions').countDocuments({ attributeId: diaper }), 5);
});

test('seller limits: reconsider once per buyer and 3 per product; ask for a review once per item, after delivery, within 60 days', async () => {
    const me = new mongoose.Types.ObjectId();
    const user = { _id: me };
    const buyers = Array.from({ length: 5 }, () => new mongoose.Types.ObjectId());
    await BuyerAccount.insertMany(buyers.map((b, i) => ({ _id: b, name: `Buyer ${i}`, email: `buyer${i}@example.test` })));
    const reviews = buyers.map((b, i) => ({
        _id: new mongoose.Types.ObjectId(), version: 1, product_id: 'P-1', seller_id: me, customer_id: b, name: `Buyer ${i}`,
        rating: i === 4 ? 5 : 1, title: '', body: 'Not good', status: 'published', published_at: new Date(),
    }));
    await ReviewCopy.insertMany(reviews);

    const ask = (r, note = 'Sorry, we fixed it.') => call(seller.askRemoval, { user, params: { id: String(r._id) }, body: { note } });
    assert.equal((await ask(reviews[4])).status, 400, 'a 5-star review');
    assert.equal((await ask(reviews[0], 'Call me on 9876543210')).status, 400, 'contact details in the note');
    assert.equal((await ask(reviews[0])).status, 200);
    assert.equal((await ask(reviews[0])).status, 409, 'same buyer again');
    assert.equal((await ask(reviews[1])).status, 200);
    assert.equal((await ask(reviews[2])).status, 200);
    const fourth = await ask(reviews[3]);
    assert.equal(fourth.status, 409);
    assert.equal(fourth.body.error.code, 'product_limit');
    assert.equal(await ReviewRequest.countDocuments({ type: 'removal', seller_id: me }), 3);
    // Another seller's review is not found.
    assert.equal((await call(seller.askRemoval, { user: { _id: new mongoose.Types.ObjectId() }, params: { id: String(reviews[3]._id) }, body: {} })).status, 404);

    const order = await Order.create({ order_number: 'T-1', seller_id: me, customer_id: buyers[0], status: 'delivered', delivered_at: new Date(Date.now() - 3 * 864e5), customer_email: 'buyer0@example.test' });
    const [line, other] = await OrderProduct.insertMany([{ order_id: order._id, productId: 'P-2', qty: 1 }, { order_id: order._id, productId: 'P-1', qty: 1 }]);
    const items = (await call(seller.orderRequests, { user, query: { order_id: String(order._id) } })).body.data.items;
    assert.equal(items.find((i) => i.item_id === String(other._id)).can_ask, false, 'already reviewed P-1');
    const askReview = () => call(seller.askReview, { user, body: { order_id: String(order._id), item_id: String(line._id) } });
    assert.equal((await askReview()).status, 200);
    assert.equal((await askReview()).status, 409, 'once per item');

    const late = await Order.create({ order_number: 'T-2', seller_id: me, customer_id: buyers[1], status: 'delivered', delivered_at: new Date(Date.now() - 61 * 864e5) });
    const lateLine = await OrderProduct.create({ order_id: late._id, productId: 'P-3', qty: 1 });
    assert.equal((await call(seller.askReview, { user, body: { order_id: String(late._id), item_id: String(lateLine._id) } })).status, 409, 'more than 60 days');
    const open = await Order.create({ order_number: 'T-3', seller_id: me, customer_id: buyers[2], status: 'shipped' });
    const openLine = await OrderProduct.create({ order_id: open._id, productId: 'P-3', qty: 1 });
    assert.equal((await call(seller.askReview, { user, body: { order_id: String(open._id), item_id: String(openLine._id) } })).status, 409, 'not delivered yet');
});
