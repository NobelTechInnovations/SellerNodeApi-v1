/**
 * A local Oykloom partner API for testing Oyklane end to end (no Kafka):
 * in-memory MongoDB, the real /v1/partner routes, one seller, a small
 * category tree, and /test/* helpers that act as the seller and the buyer.
 *
 *   cd services/seller-service && MONGOMS_VERSION=7.0.14 SANDBOX_PORT=47200 node src/tests/partner-sandbox.mjs
 *   then, in oyklane-api/apps/api: OYKLOOM_E2E_URL=http://127.0.0.1:47200 node --test test/oykloom.e2e.js
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import express from 'express';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const { MongoMemoryServer } = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'))('mongodb-memory-server');

process.env.JWT_SECRET ||= 'sandbox-secret-only-for-local-tests';
process.env.NODE_ENV = 'test';
process.env.ALGOLIA_APP_ID = ''; // never the real search index, whatever .env says
process.env.PARTNER_WEBHOOKS = 'off'; // /test/tick sends them

const { default: partnerModule } = await import('../modules/partner/index.js');
const { authorize, revoke } = await import('../modules/partner/oauth.js');
const { tick } = await import('../modules/partner/webhooks.js');
const { default: User } = await import('../models/users/user.js');
const { default: SellerBusinessDetails } = await import('../models/users/sellerBusinessDetails.js');
const { default: Category } = await import('../models/products/category.js');
const { default: Attribute } = await import('../models/products/attribute.js');
const { default: AttributeOption } = await import('../models/products/attributeOption.js');
const { default: CategoryAttribute } = await import('../models/products/categoryAttribute.js');
const { default: Product } = await import('../models/products/product.js');
const { default: ProductCombination } = await import('../models/products/productCombination.js');
const { default: ProductMeta } = await import('../models/products/productMeta.js');
const { default: Order } = await import('../models/orders/order.js');
const { default: OrderProduct } = await import('../models/orders/orderProduct.js');
const { default: OrderCustomer } = await import('../models/customers/customer.js');
const { default: PartnerListing } = await import('../models/partner/partnerListing.js');
const { default: PartnerLink } = await import('../models/partner/partnerLink.js');

const mongo = await MongoMemoryServer.create();
await mongoose.connect(mongo.getUri());

const seller = await User.create({ phone: '9990002222', name: 'Kumhar', status: 'active' });
await SellerBusinessDetails.create({ seller_id: seller._id, business_name: 'Kumhar on Oykloom' });

async function attribute(name, values, type = 'meta') {
    const a = await Attribute.create({ name, type });
    for (const value of values) await AttributeOption.create({ name, value, attributeId: a._id });
    return a;
}
const fashion = await Category.create({ name: 'Fashion', slug: 'fashion' });
const tees = await Category.create({ name: 'T-Shirts', slug: 't-shirts', parent: fashion._id, ancestors: [fashion._id] });
const home = await Category.create({ name: 'Home & Kitchen', slug: 'home' });
const mugs = await Category.create({ name: 'Mugs', slug: 'mugs', parent: home._id, ancestors: [home._id] });
const size = await attribute('Size', ['S', 'M', 'L'], 'variant');
const colour = await attribute('Colour', ['Red', 'Blue'], 'variant');
const country = await attribute('Country of Origin', ['India', 'China']);
await CategoryAttribute.create([
    { category_id: tees._id, attribute_id: size._id },
    { category_id: tees._id, attribute_id: colour._id },
    { category_id: fashion._id, attribute_id: country._id, is_required: true },
    { category_id: mugs._id, attribute_id: country._id, is_required: true },
]);

const app = express();
app.use(express.json());
app.use('/v1/partner', partnerModule);

const ok = (fn) => async (req, res) => {
    try { res.json(await fn(req)); } catch (err) { res.status(500).json({ error: err.message }); }
};

// The seller presses Allow on the link Oyklane made.
app.post('/test/allow', ok(async (req) => {
    const q = new URL(req.body.url).searchParams;
    const redirectUri = q.get('redirect_uri');
    const { code } = await authorize(seller._id, {
        client_id: q.get('client_id'), redirect_uri: redirectUri, code_challenge: q.get('code_challenge'), code_challenge_method: q.get('code_challenge_method'),
    });
    const back = new URL(redirectUri);
    back.searchParams.set('code', code);
    back.searchParams.set('state', q.get('state'));
    return { redirect: back.toString() };
}));

app.get('/test/products', ok(async () => {
    const listings = await PartnerListing.find().lean();
    const out = [];
    for (const l of listings) {
        const p = await Product.findOne({ product_id: l.product_id }).lean();
        const combos = await ProductCombination.find({ product_id: l.product_id }).lean();
        const meta = await ProductMeta.findOne({ product_id: l.product_id }).lean();
        out.push({
            external_id: l.external_id, product_id: l.product_id, status: p?.status, category_id: String(p?.category_id),
            variants: l.variants.map((v) => ({ ...v, stock: v.combination_id ? combos.find((c) => String(c._id) === String(v.combination_id))?.stock : meta?.stock })),
            attributes: meta?.attributes?.map((a) => `${a.name}=${a.value}`) || [], manufacturer: meta?.brand_details?.manufacturer,
        });
    }
    return { products: out };
}));

app.post('/test/publish', ok(async (req) => {
    await Product.updateOne({ product_id: req.body.product_id }, { status: req.body.status || 'published' });
    return { ok: true };
}));

app.post('/test/order', ok(async (req) => {
    const { seller_sku, qty = 1, number } = req.body;
    const listing = await PartnerListing.findOne({ 'variants.seller_sku': seller_sku }).lean();
    const v = listing.variants.find((x) => x.seller_sku === seller_sku);
    const order = await Order.create({
        order_number: number, status: 'pending', customer_id: new mongoose.Types.ObjectId(), seller_id: seller._id, delivery_type: 'standard',
        total_amount: 499 * qty, final_amount: 499 * qty, sub_total_amount: 499 * qty, extra: { payment: { method: 'cod', status: 'pending' } }, fees: { fees: 50, net: 499 * qty - 50 },
    });
    await OrderProduct.create({ order_id: order._id, sku: v.sku, productId: listing.product_id, qty, base_price: 499, total: 499 * qty, product_instance: { name: 'Cotton Tee' } });
    await OrderCustomer.create({ orderId: order._id, name: 'Asha K.', phone: '9000000000', address: '1 Hidden Street', pincode: '302001' });
    if (v.combination_id) await ProductCombination.updateOne({ _id: v.combination_id }, { $inc: { stock: -qty } });
    else await ProductMeta.updateOne({ product_id: listing.product_id }, { $inc: { stock: -qty } });
    return { id: String(order._id) };
}));

app.post('/test/order-status', ok(async (req) => {
    await Order.updateOne({ order_number: req.body.number }, { status: req.body.status, ...(req.body.tracking && { tracking: req.body.tracking }) });
    return { ok: true };
}));

app.post('/test/tick', ok(async () => {
    await tick();
    const link = await PartnerLink.findOne().lean();
    return { last_error: link?.last_error || null };
}));

app.post('/test/revoke', ok(async () => {
    const link = await PartnerLink.findOne();
    await revoke(link, 'seller');
    return { ok: true };
}));

const port = Number(process.env.SANDBOX_PORT || 47200);
app.listen(port, '127.0.0.1', () => console.log(`partner sandbox on http://127.0.0.1:${port}`));
const stop = async () => { await mongoose.disconnect(); await mongo.stop(); process.exit(0); };
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
