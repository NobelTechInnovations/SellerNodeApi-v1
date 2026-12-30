/**
 * Sellers' sponsored products: no fixed price of a click. What the auction knows about a campaign, campaigns that bid by
 * themselves, and what the seller is told about where the ad stands.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/ads-auction.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });
const mongo = await MongoMemoryServer.create();
const ads = await import('../services/ads/adsService.js');
const c = await import('../modules/seller/controllers/adsController.js');
const { default: Campaign } = await import('../models/ads/adCampaign.js');
const { default: Stat } = await import('../models/ads/adDailyStat.js');
before(() => mongoose.connect(mongo.getUri('ads')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

const id = () => new mongoose.Types.ObjectId();
const coll = (name) => mongoose.connection.db.collection(name);
const [fruit, me, a, b, d] = Array.from({ length: 5 }, id);
beforeEach(async () => {
    await mongoose.connection.dropDatabase();
    for (const [n, seller] of [['mango', me], ['kiwi', me], ['apple', a], ['pear', b], ['plum', d]]) {
        await coll('products').insertOne({ product_id: n, status: 'published', category_id: fruit, deleted_at: null });
        await coll('productsellerskus').insertOne({ product_id: n, seller_id: seller });
    }
});
/** A call of the panel → { status, data, message }. */
async function call(handler, seller, { body, params = {}, query = {} } = {}) {
    let out;
    const res = { status(code) { this.code = code; return this; }, json(v) { out = { status: this.code || 200, ...v }; return this; } };
    await handler({ user: { _id: String(seller) }, body, params, query }, res);
    return out;
}
const body = (over = {}) => ({ name: 'Mango season', product_ids: ['mango'], placements: ['search', 'category'], keywords: [], daily_budget: 200, cpc_bid: 5, ...over });
const rival = (seller, pid, bid, over = {}) => Campaign.create({ seller_id: seller, name: 'x', product_ids: [pid], cpc_bid: bid, daily_budget: 500, status: 'active', start_date: new Date(Date.now() - 3600e3), quality_score: 1, quality_spread: 0.1, is_new: false, ...over });
const seen = (campaign, pid, impressions, clicks) => Stat.create({ campaign_id: campaign._id, seller_id: campaign.seller_id, product_id: pid, date: ads.istDate(), impressions, clicks });

/** Buyers who clicked and then ordered that product. */
async function bought(campaign, pid, n) {
    for (let i = 0; i < n; i += 1) {
        const [customer, order] = [id(), id()];
        await coll('adclicks').insertOne({ click_id: `${pid}-${i}`, campaign_id: campaign._id, seller_id: campaign.seller_id, product_id: pid, customer_id: String(customer), clicked_at: new Date(Date.now() - 7200e3), date: ads.istDate() });
        await coll('orders').insertOne({ _id: order, order_number: String(order), customer_id: customer, status: 'confirmed', createdAt: new Date(Date.now() - 3600e3) });
        await coll('orderproducts').insertOne({ order_id: order, sellerId: campaign.seller_id, productId: pid, total: 100 });
    }
}

test('“bid for me”: only a budget is named; the bid follows the others and stays within a fifth of the day’s budget', async () => {
    await Promise.all([rival(a, 'apple', 6), rival(b, 'pear', 8), rival(d, 'plum', 9)]);
    const made = await call(c.createCampaign, me, { body: body({ auto_bid: true, cpc_bid: undefined }) });
    assert.equal(made.status, 201, JSON.stringify(made));
    assert.equal(made.data.auto_bid, true);
    assert.ok(made.data.cpc_bid >= 4 && made.data.cpc_bid <= 16, `around ₹8: ${made.data.cpc_bid}`);
    const small = await call(c.createCampaign, me, { body: body({ name: 'Small', auto_bid: true, cpc_bid: undefined, daily_budget: 50 }) });
    assert.ok(small.data.cpc_bid >= 2 && small.data.cpc_bid <= 10);

    // The others go up: so does it, at the next refresh. A price of the seller’s own stays.
    const own = await call(c.createCampaign, me, { body: body({ name: 'Own', product_ids: ['kiwi'], cpc_bid: 5 }) });
    await Campaign.updateMany({ seller_id: { $in: [a, b, d] } }, { $set: { cpc_bid: 30 } });
    await ads.refreshAds();
    const now = await Campaign.find({ seller_id: me }).lean();
    assert.ok(now.find((x) => x.name === 'Mango season').cpc_bid > 14);
    assert.equal(now.find((x) => x.name === 'Own').cpc_bid, 5);
    assert.equal(own.data.auto_bid, false);
});

test('the bidding is handed over and taken back; numbers it can’t mean are refused', async () => {
    const { data } = await call(c.createCampaign, me, { body: body() });
    const change = (b) => call(c.updateCampaign, me, { params: { id: String(data._id) }, body: b });
    assert.equal((await change({ auto_bid: true })).data.auto_bid, true);
    const back = (await change({ cpc_bid: 7 })).data;
    assert.deepEqual([back.auto_bid, back.cpc_bid], [false, 7]);
    for (const wrong of [{ cpc_bid: 1 }, { cpc_bid: 101 }, { cpc_bid: 'x' }, { daily_budget: 20 }, { cpc_bid: 90, daily_budget: 60 }]) assert.equal((await change(wrong)).status, 400, JSON.stringify(wrong));
    assert.equal((await call(c.createCampaign, me, { body: body({ auto_bid: true, daily_budget: 10 }) })).status, 400);
    assert.equal((await call(c.createCampaign, me, { body: body({ product_ids: ['apple'] }) })).status, 400, 'someone else’s product');
});

test('what the auction learns: clicks and orders of the last 30 days; a second campaign doesn’t wash a weak one clean', async () => {
    const weak = await rival(me, 'mango', 5, { quality_spread: 0.6, is_new: true });
    const good = await rival(a, 'apple', 5);
    const fresh = await rival(b, 'pear', 5, { quality_spread: 0.6, is_new: true });
    await seen(weak, 'mango', 10_000, 60);
    await seen(good, 'apple', 10_000, 400);
    await bought(good, 'apple', 16);
    await ads.refreshAds();
    const [w, g, f] = await Promise.all([weak, good, fresh].map((x) => Campaign.findById(x._id).lean()));
    assert.ok(w.quality_score < 0.6 && g.quality_score > f.quality_score && f.quality_score === 1, `${w.quality_score} ${g.quality_score} ${f.quality_score}`);
    assert.ok(f.quality_spread > 0.5 && w.quality_spread < f.quality_spread);
    assert.deepEqual([w.is_new, g.is_new, f.is_new], [false, false, true]);
    const again = (await call(c.createCampaign, me, { body: body({ name: 'Again', product_ids: ['kiwi'] }) })).data;
    const second = await Campaign.findById(again._id).lean();
    assert.ok(second.is_new === false && second.quality_score < 0.7, JSON.stringify(second));
    const before = await Campaign.find().lean();
    assert.equal((await ads.refreshAds()).updated, 0, 'nothing changed: nothing is written');
    assert.equal(before.length, 4);
});

test('before starting: what each price would bring, without one competitor’s price', async () => {
    const ask = () => call(c.suggestCpc, me, { query: { product_ids: 'mango' } });
    const alone = (await ask()).data;
    assert.deepEqual([alone.basis, alone.competing_campaigns, alone.suggested, alone.odds[0].chance, alone.odds[0].pays, alone.auto.per_click], ['default', 0, 3, 1, 2, 2]);
    await rival(a, 'apple', 6);
    const one = (await ask()).data;
    assert.deepEqual([one.basis, one.low, one.high, one.is_new], ['category', null, null, true]);
    await Promise.all([rival(b, 'pear', 8), rival(d, 'plum', 9)]);
    const { odds, low, high, suggested } = (await ask()).data;
    assert.deepEqual([low, high, suggested], [6, 9, 8]);
    assert.ok(odds.length >= 3 && odds.at(-1).chance > odds[0].chance, JSON.stringify(odds));
});

test('where a running campaign stands, and what would help it', async () => {
    await Promise.all([rival(a, 'apple', 20), rival(b, 'pear', 22), rival(d, 'plum', 25)]);
    const { data } = await call(c.createCampaign, me, { body: body() });
    const look = async () => (await call(c.getCampaign, me, { params: { id: String(data._id) } })).data.standing;
    const first = await look();
    assert.ok(first.chance < 0.4 && first.is_new && first.rivals === 3 && first.more.at(-1).chance > first.chance, JSON.stringify(first));
    assert.match(first.tips.join(' '), /extra chances.*Others bid more/);
    await seen(await Campaign.findById(data._id), 'mango', 5000, 30);
    assert.match((await look()).tips[0], /photo or a better title/);
    await call(c.setCampaignStatus, me, { params: { id: String(data._id) }, body: { status: 'paused' } });
    assert.equal(await look(), null);
});
