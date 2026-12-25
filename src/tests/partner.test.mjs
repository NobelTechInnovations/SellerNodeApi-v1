/**
 * Partner API (Oyklane) against an in-memory MongoDB — no Kafka needed.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/partner.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
process.env.PARTNER_WEBHOOKS = 'off';
// New products go live at once here; the test of the review time sets it itself.
process.env.LISTING_REVIEW_MINUTES = '0';

const { default: partnerModule } = await import('../modules/partner/index.js');
const { default: partnerRoutes } = await import('../modules/seller/routes/partnerRoutes.js');
const { tick } = await import('../modules/partner/webhooks.js');
const { _resetCategoryCache } = await import('../modules/partner/products.js');
const { default: User } = await import('../models/users/user.js');
const { default: SellerBusinessDetails } = await import('../models/users/sellerBusinessDetails.js');
const { default: Category } = await import('../models/products/category.js');
const { default: Attribute } = await import('../models/products/attribute.js');
const { default: AttributeOption } = await import('../models/products/attributeOption.js');
const { default: CategoryAttribute } = await import('../models/products/categoryAttribute.js');
const { default: Product } = await import('../models/products/product.js');
const { default: ProductCombination } = await import('../models/products/productCombination.js');
const { default: Order } = await import('../models/orders/order.js');
const { default: OrderProduct } = await import('../models/orders/orderProduct.js');

const { default: sharp } = await import('sharp');
const { _setPhotoReader } = await import('../services/catalog/mainImage.js');
// Photos on white; one whose address says "street" isn't. Each address is its own picture.
_setPhotoReader(async (url) => {
    const shade = [...url].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 200, 7);
    const block = await sharp({ create: { width: 300 + shade, height: 500, channels: 3, background: { r: 160, g: shade, b: 40 } } }).png().toBuffer();
    return sharp({ create: { width: 1000, height: 1200, channels: 3, background: url.includes('street') ? '#6f7b5d' : '#ffffff' } })
        .composite([{ input: block, left: 200 + shade, top: 300 }]).jpeg().toBuffer();
});

let mongo, server, base, hook, hookUrl, sellerToken, seller;
const events = [];
let webhookSecret = null;

const b64url = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const verifier = b64url(crypto.randomBytes(40));
const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());

async function call(method, url, { body, token } = {}) {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

const { decideBrand } = await import('../services/catalog/brandRules.js');
before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await decideBrand('Asha', { kind: 'open' }); // a brand nobody has judged waits for staff (brand-listings.test.mjs)

    seller = await User.create({ phone: '9990001111', name: 'Asha', status: 'active' });
    await SellerBusinessDetails.create({ seller_id: seller._id, business_name: 'Asha Crafts' });
    sellerToken = jwt.sign({ id: seller._id }, process.env.JWT_SECRET, { expiresIn: '1d' });

    const root = await Category.create({ name: 'Fashion', slug: 'fashion' });
    const leaf = await Category.create({ name: 'T-Shirts', slug: 't-shirts', parent: root._id, ancestors: [root._id] });
    const size = await Attribute.create({ name: 'Size', type: 'variant' });
    const fabric = await Attribute.create({ name: 'Fabric', type: 'meta' });
    await AttributeOption.create([
        { name: 'Size', value: 'S', attributeId: size._id },
        { name: 'Size', value: 'M', attributeId: size._id },
        { name: 'Fabric', value: 'Cotton', attributeId: fabric._id },
    ]);
    await CategoryAttribute.create([
        { category_id: leaf._id, attribute_id: size._id },
        { category_id: root._id, attribute_id: fabric._id, is_required: true },
    ]);

    const app = express();
    app.use(express.json());
    app.use('/v1/partner', partnerModule);
    app.use('/v1/seller/partner', partnerRoutes);
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;

    // Fake Oyklane: records signed webhooks.
    hook = http.createServer((req, res) => {
        let raw = '';
        req.on('data', (c) => { raw += c; });
        req.on('end', () => {
            const sig = /t=(\d+),v1=([0-9a-f]+)/.exec(req.headers['x-oykloom-signature'] || '');
            const want = sig && crypto.createHmac('sha256', webhookSecret).update(`${sig[1]}.${raw}`).digest('hex');
            events.push({ ok: Boolean(sig) && want === sig[2], body: JSON.parse(raw) });
            res.writeHead(200).end('{}');
        });
    }).listen(0);
    hookUrl = `http://127.0.0.1:${hook.address().port}/api/public/oykloom/callback`;
});

after(async () => {
    server?.close();
    hook?.close();
    await mongoose.disconnect();
    await mongo?.stop();
});

const state = {};

test('connect: consent page, PKCE code, token exchange', async () => {
    let r = await call('GET', `/v1/seller/partner/client?client_id=oyklane&redirect_uri=${encodeURIComponent('https://evil.example/cb')}`, { token: sellerToken });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'invalid_redirect_uri');

    r = await call('GET', `/v1/seller/partner/client?client_id=oyklane&redirect_uri=${encodeURIComponent(hookUrl)}`, { token: sellerToken });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.name, 'Oyklane');

    r = await call('POST', '/v1/seller/partner/authorize', { token: sellerToken, body: { client_id: 'oyklane', redirect_uri: hookUrl, code_challenge: challenge, code_challenge_method: 'S256' } });
    assert.equal(r.status, 200);
    const code = r.body.data.code;

    r = await call('POST', '/v1/partner/oauth/token', { body: { grant_type: 'authorization_code', client_id: 'oyklane', code, redirect_uri: hookUrl, code_verifier: b64url(crypto.randomBytes(40)) } });
    assert.equal(r.status, 400, 'wrong PKCE verifier is refused');

    // The code was used up by the failed try: start again, as a real app would.
    r = await call('POST', '/v1/seller/partner/authorize', { token: sellerToken, body: { client_id: 'oyklane', redirect_uri: hookUrl, code_challenge: challenge, code_challenge_method: 'S256' } });
    const code2 = r.body.data.code;
    r = await call('POST', '/v1/partner/oauth/token', { body: { grant_type: 'authorization_code', client_id: 'oyklane', code: code2, redirect_uri: hookUrl, code_verifier: verifier } });
    assert.equal(r.status, 200);
    assert.ok(r.body.access_token && r.body.refresh_token && r.body.webhook_secret);
    assert.deepEqual(r.body.seller.name, 'Asha Crafts');
    assert.equal(r.body.seller.status, 'active');
    Object.assign(state, { access: r.body.access_token, refresh: r.body.refresh_token });
    webhookSecret = r.body.webhook_secret;

    r = await call('POST', '/v1/partner/oauth/token', { body: { grant_type: 'authorization_code', client_id: 'oyklane', code: code2, redirect_uri: hookUrl, code_verifier: verifier } });
    assert.equal(r.status, 400, 'a code works once');

    r = await call('GET', '/v1/partner/seller', { token: 'oyk_at_nope' });
    assert.equal(r.status, 401);
});

test('categories: leaves carry inherited attributes with options', async () => {
    _resetCategoryCache();
    const r = await call('GET', '/v1/partner/categories');
    assert.equal(r.status, 200);
    const leaf = r.body.categories.find((c) => c.name === 'T-Shirts');
    assert.equal(leaf.leaf, true);
    assert.deepEqual(leaf.path, ['Fashion', 'T-Shirts']);
    const fabric = leaf.attributes.find((a) => a.name === 'Fabric');
    assert.equal(fabric.required, true);
    Object.assign(state, {
        leaf: leaf.id,
        root: r.body.categories.find((c) => c.name === 'Fashion').id,
        size: leaf.attributes.find((a) => a.name === 'Size'),
        fabric,
    });
});

const productBody = (over = {}) => ({
    title: 'Block print tee',
    description: 'Soft cotton tee, hand block printed in Jaipur.',
    description_html: '<p>Soft cotton tee.</p>',
    brand: 'Asha',
    manufacturer: 'Asha Crafts, Jaipur',
    packer: 'Asha Crafts, Jaipur',
    country_of_origin: 'IN',
    category_id: state.leaf,
    images: ['https://cdn.example/tee.jpg'],
    attributes: [{ attribute_id: state.fabric.id, option_id: state.fabric.options[0].id }],
    variants: ['S', 'M'].map((v) => ({
        external_id: `var-${v}`,
        seller_sku: `OYK-TEE-${v}`,
        title: v,
        options: [{ attribute_id: state.size.id, option_id: state.size.options.find((o) => o.value === v).id }],
        price: 499,
        mrp: 699,
        stock: 10,
        packed_weight_g: 250,
    })),
    active: true,
    ...over,
});

test('products: missing details → draft; complete → checked and live; price stays live; content → checked again', async () => {
    let r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody({ attributes: [] }) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'draft');
    assert.deepEqual(r.body.missing.map((m) => m.name), ['Fabric']);

    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody({ category_id: state.root }) });
    assert.equal(r.status, 422);
    assert.equal(r.body.error.errors[0].code, 'not_leaf');

    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody() });
    assert.equal(r.status, 200);
    assert.equal(r.body.status, 'published', 'the automatic review publishes a complete listing from an approved seller');
    assert.equal(r.body.reason, null);
    assert.equal(r.body.variants.length, 2);
    state.productId = r.body.product_id;
    const combos = await ProductCombination.find({ product_id: state.productId }).lean();
    assert.equal(combos.length, 2);
    assert.ok(combos.every((c) => c.stock === 10));
    state.comboS = combos.find((c) => (c.variant.get ? c.variant.get('Size') : c.variant.Size).value === 'S');

    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody({ variants: productBody().variants.map((v) => ({ ...v, price: 449, stock: 3 })) }) });
    assert.equal(r.body.status, 'published', 'a price change stays live');
    const after = await ProductCombination.findById(state.comboS._id).lean();
    assert.equal(after.stock, 10, 'stock is not set by product updates');
    assert.equal(String(after._id), String(state.comboS._id), 'variant ids are kept');

    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody({ title: 'Block print tee, new' }) });
    assert.equal(r.body.status, 'published', 'a content change is checked again and stays live when it passes');

    // A broken rule goes back to the seller with the reason, and the partner app hears it.
    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody({ description: 'Soft cotton tee. WhatsApp 98765 43210 for bulk orders.' }) });
    assert.equal(r.body.status, 'varification_failed');
    assert.match(r.body.reason, /phone numbers/);
    r = await call('GET', '/v1/partner/seller/products', { token: state.access });
    assert.match(r.body.products.find((p) => p.external_id === 'prod-1').reason, /phone numbers/);
    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody() });
    assert.equal(r.body.status, 'published', 'fixed, it goes live again');

    // A seller Oykloom hasn't approved yet: held in review, then live once approved.
    await User.updateOne({ _id: seller._id }, { status: 'pending' });
    r = await call('PUT', '/v1/partner/seller/products/prod-1', { token: state.access, body: productBody({ title: 'Block print tee, organic' }) });
    assert.equal(r.body.status, 'in-review');
    await User.updateOne({ _id: seller._id }, { status: 'active' });
    const { reviewDue } = await import('../services/catalog/listingReview.js');
    assert.equal(await reviewDue({ logger: { log() {}, warn() {} } }), 1);
    assert.equal((await Product.findOne({ product_id: state.productId }).lean()).status, 'published');

    r = await call('PUT', '/v1/partner/seller/products/prod-2', { token: state.access, body: productBody() });
    assert.equal(r.status, 409);
    assert.equal(r.body.error.code, 'duplicate_sku');
});

test('review: the state, when it goes live and what could be better reach the partner', async () => {
    process.env.LISTING_REVIEW_MINUTES = '30';
    const variants = [{ ...productBody().variants[0], external_id: 'saree-1', seller_sku: 'OYK-SAREE-1' }];
    const body = productBody({ title: 'Cotton saree with zari border', images: ['https://cdn.example/street-saree.jpg', 'https://cdn.example/saree-2.jpg'], variants });
    let r = await call('PUT', '/v1/partner/seller/products/saree', { token: state.access, body });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'in-review', 'a new product takes the review time');
    assert.equal(r.body.review.state, 'scheduled');
    assert.ok(new Date(r.body.review.live_at) > new Date(Date.now() + 29 * 60 * 1000));
    assert.deepEqual(r.body.review.reasons, []);
    assert.ok(r.body.review.warnings.some((w) => w.code === 'main_image_not_white' && /white background/.test(w.text)));

    r = await call('GET', '/v1/partner/seller/products', { token: state.access });
    assert.equal(r.body.products.find((p) => p.external_id === 'saree').review.state, 'scheduled');

    // Its details are gone by the time it would go live: it comes back with the reasons.
    process.env.LISTING_REVIEW_MINUTES = '0';
    r = await call('PUT', '/v1/partner/seller/products/saree', { token: state.access, body: { ...body, description: 'Call 98765 43210', description_html: '' } });
    assert.equal(r.body.status, 'varification_failed');
    assert.equal(r.body.review.state, 'fix');
    assert.ok(r.body.review.reasons.length >= 1);
    r = await call('DELETE', '/v1/partner/seller/products/saree', { token: state.access });
    assert.equal(r.body.status, 'archived');

    r = await call('GET', '/v1/partner/seller', { token: state.access });
    assert.equal(r.body.seller.review.state, 'approved');
});

test('batch: up to 50 products in one call, each with its own result', async () => {
    // The same title on purpose: products made side by side still get their own slug and SKU.
    const tee = (n, over = {}) => ({
        external_id: `bulk-${n}`,
        ...productBody({
            title: 'Bulk tee',
            images: [`https://cdn.example/bulk-${n}.jpg`],
            variants: productBody().variants.map((v) => ({ ...v, external_id: `bulk-${n}-${v.title}`, seller_sku: `BULK-${n}-${v.title}` })),
        }),
        ...over,
    });
    const products = Array.from({ length: 12 }, (_, i) => tee(i + 1));
    products.push(tee(13, { title: '' }));
    products.push(tee(14, { external_id: 'bulk-1' }));
    products.push({ ...tee(15), variants: tee(2).variants });
    products.push({ ...tee(16), variants: productBody().variants });
    let r = await call('POST', '/v1/partner/seller/products/batch', { token: state.access, body: { products } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.results.length, 16);
    assert.deepEqual(r.body.results.map((x) => x.external_id).slice(0, 12), products.slice(0, 12).map((p) => p.external_id), 'results come back in the order sent');
    assert.equal(r.body.saved, 12, JSON.stringify(r.body.results.filter((x) => !x.ok)));
    assert.ok(r.body.results.slice(0, 12).every((x) => x.ok && x.status === 'published' && x.variants.length === 2));
    assert.equal(r.body.results[12].error.code, 'invalid_product');
    assert.equal(r.body.results[12].error.errors[0].field, 'title');
    assert.equal(r.body.results[13].error.code, 'duplicate_external_id');
    assert.equal(r.body.results[14].error.code, 'duplicate_sku');
    assert.equal(r.body.results[15].error.code, 'duplicate_sku', 'a SKU another product already uses on Oykloom');
    const ids = r.body.results.slice(0, 12).map((x) => x.product_id);
    const made = await Product.find({ product_id: { $in: ids } }).lean();
    assert.equal(new Set(made.map((p) => p.slug)).size, 12);
    assert.equal(new Set(made.map((p) => p.unified_sku)).size, 12);

    // Sent again: the same products are updated, none made twice.
    const before = await Product.countDocuments();
    r = await call('POST', '/v1/partner/seller/products/batch', { token: state.access, body: { products: products.slice(0, 12) } });
    assert.equal(r.body.saved, 12);
    assert.deepEqual(r.body.results.map((x) => x.product_id), ids);
    assert.equal(await Product.countDocuments(), before);

    r = await call('POST', '/v1/partner/seller/products/batch', { token: state.access, body: { products: Array.from({ length: 51 }, (_, i) => tee(100 + i)) } });
    assert.equal(r.status, 422);
    r = await call('POST', '/v1/partner/seller/products/batch', { body: { products: [tee(99)] } });
    assert.equal(r.status, 401);

    // Out of time: what wasn't reached comes back to send again.
    const { upsertBatch } = await import('../modules/partner/products.js');
    const { default: PartnerLink } = await import('../models/partner/partnerLink.js');
    const link = await PartnerLink.findOne({ seller_id: seller._id, revoked_at: null }).lean();
    let t = 0;
    const late = await upsertBatch(link, { products: [tee(30), tee(31)] }, { clock: () => (t += 50_000) });
    assert.deepEqual(late.results.map((x) => x.error?.code), ['try_again', 'try_again']);
    assert.equal(late.results[0].error.status, 503);
});

test('orders and stock: watermark, pull, webhooks', async () => {
    const order = await Order.create({
        order_number: 'OYK-1001', status: 'pending', customer_id: new mongoose.Types.ObjectId(), seller_id: seller._id,
        delivery_type: 'standard', total_amount: 898, final_amount: 898, sub_total_amount: 898,
        extra: { payment: { method: 'cod', status: 'pending' } }, fees: { fees: 90, net: 808 },
    });
    await OrderProduct.create({ order_id: order._id, sku: state.comboS.sku, productId: state.productId, qty: 2, base_price: 449, total: 898, product_instance: { name: 'Block print tee - S' } });
    await Order.create({ order_number: 'OYK-1002', status: 'pending', customer_id: new mongoose.Types.ObjectId(), seller_id: seller._id }); // not a partner product

    let r = await call('POST', '/v1/partner/seller/inventory', { token: state.access, body: { orders_seen_seq: 0, items: [{ seller_sku: 'OYK-TEE-S', stock: 10 }, { seller_sku: 'NOPE', stock: 1 }] } });
    assert.equal(r.status, 200);
    assert.equal(r.body.results[0].stock, 8, 'an order Oyklane hasn’t seen is taken off');
    assert.equal(r.body.results[1].error, 'unknown_sku');

    r = await call('GET', '/v1/partner/seller/orders', { token: state.access });
    assert.equal(r.body.orders.length, 1);
    const o = r.body.orders[0];
    assert.equal(o.seq, 1);
    assert.equal(o.items[0].seller_sku, 'OYK-TEE-S');
    assert.equal(o.items[0].external_variant_id, 'var-S');
    assert.equal(o.payment.method, 'cod');
    assert.equal(o.seller_receives, 808);
    assert.equal(o.ship_to?.phone, undefined);

    r = await call('POST', '/v1/partner/seller/inventory', { token: state.access, body: { orders_seen_seq: 1, items: [{ seller_sku: 'OYK-TEE-S', stock: 8 }] } });
    assert.equal(r.body.results[0].stock, 8, 'a seen order isn’t taken off twice');

    await tick();
    const created = events.filter((e) => e.body.type === 'order.created');
    assert.equal(created.length, 1);
    assert.ok(created[0].ok, 'webhook signature checks out');
    assert.equal(created[0].body.order.number, 'OYK-1001');

    await Order.updateOne({ _id: order._id }, { status: 'shipped', tracking: { courier: 'Delhivery', tracking_id: 'DL1' } });
    await Product.updateOne({ product_id: state.productId }, { status: 'suspended' });
    await tick();
    const updated = events.filter((e) => e.body.type === 'order.updated');
    assert.equal(updated.length, 1);
    assert.equal(updated[0].body.order.status, 'shipped');
    assert.equal(updated[0].body.order.tracking.tracking_id, 'DL1');
    assert.ok(events.some((e) => e.body.type === 'product.status_changed' && e.body.product.status === 'suspended'));

    await tick();
    assert.equal(events.filter((e) => e.body.type === 'order.updated').length, 1, 'nothing is sent twice');
});

test('refresh, then the seller disconnects, then connects again', async () => {
    let r = await call('POST', '/v1/partner/oauth/token', { body: { grant_type: 'refresh_token', client_id: 'oyklane', refresh_token: state.refresh } });
    assert.equal(r.status, 200);
    const fresh = r.body.access_token;
    assert.equal((await call('GET', '/v1/partner/seller', { token: state.access })).status, 200, 'the previous access token still works');
    assert.equal((await call('GET', '/v1/partner/seller', { token: fresh })).status, 200);

    r = await call('GET', '/v1/seller/partner/links', { token: sellerToken });
    assert.equal(r.body.data.links.length, 1);
    await call('DELETE', `/v1/seller/partner/links/${r.body.data.links[0].id}`, { token: sellerToken });
    assert.equal((await call('GET', '/v1/partner/seller', { token: fresh })).status, 401, 'tokens stop at once');
    r = await call('POST', '/v1/partner/oauth/token', { body: { grant_type: 'refresh_token', client_id: 'oyklane', refresh_token: state.refresh } });
    assert.equal(r.body.error.code, 'invalid_grant');
    await tick();
    assert.ok(events.some((e) => e.body.type === 'link.revoked' && e.ok));

    r = await call('POST', '/v1/seller/partner/authorize', { token: sellerToken, body: { client_id: 'oyklane', redirect_uri: hookUrl, code_challenge: challenge, code_challenge_method: 'S256' } });
    r = await call('POST', '/v1/partner/oauth/token', { body: { grant_type: 'authorization_code', client_id: 'oyklane', code: r.body.data.code, redirect_uri: hookUrl, code_verifier: verifier } });
    assert.equal(r.status, 200);
    const orders = await call('GET', '/v1/partner/seller/orders', { token: r.body.access_token });
    assert.equal(orders.body.orders[0].seq, 1, 'sequence numbers carry over a reconnect');
});
