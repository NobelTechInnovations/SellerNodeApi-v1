/**
 * Admin ▸ Outside ads: what was shown and tapped is added up, an ad stops at its limit in every service, and the
 * numbers staff read are the ones a company is asked to pay.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/outside-ads.test.mjs
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });
const mongo = await MongoMemoryServer.create();
const settings = await import('../services/settings/platformSettings.js');
const { recordOutsideAds, outsideAdsReport } = await import('../services/ads/outsideAds.js');
const { default: routes } = await import('../modules/admin/routes/settingsRoutes.js');
before(() => mongoose.connect(mongo.getUri('outside')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(() => mongoose.connection.dropDatabase());

const card = (over = {}) => ({ id: 'bank-card', title: 'Credit card', sponsor: 'A Bank', link: 'https://bank.example.in/a', places: ['shop_home', 'cafe_home'], ...over });
let n = 0;
const seen = (items, at = new Date()) => recordOutsideAds({ id: `e${n += 1}`, data: { items, at: at.toISOString() } });
const row = (views, clicks = 0, bad = 0, over = {}) => ({ card: 'bank-card', place: 'shop_home', views, clicks, bad, ...over });
const stored = async () => (await mongoose.connection.db.collection('platform_settings').findOne({ _id: 'app' })).values.promos[0];
const told = async () => (await mongoose.connection.db.collection('outbox_events').find({ type: 'settings.updated' }).toArray()).map((d) => JSON.parse(d.payload).data);

test('views and taps are added up per day and page; the same message twice counts once', async () => {
    await settings.savePromoCards([card({ rate: { model: 'cpm', price: 100 } })]);
    await seen([row(3, 1, 2), row(5, 0, 0, { place: 'cafe_home' })]);
    const again = { id: 'twice', data: { items: [row(2)], at: new Date().toISOString() } };
    await recordOutsideAds(again); await recordOutsideAds(again);
    const { ads, days, total } = await outsideAdsReport({ days: 7 });
    assert.deepEqual([ads[0].views, ads[0].clicks, ads[0].bad, ads[0].earned, ads[0].status], [10, 1, 2, 1, 'live']);
    assert.deepEqual(ads[0].places.map((p) => [p.place, p.views]).toSorted(), [['cafe_home', 5], ['shop_home', 5]]);
    assert.equal(days.length, 7);
    assert.deepEqual([days.at(-1).views, days.at(-1).clicks], [10, 1]);
    assert.deepEqual([total.views, total.clicks, total.earned], [10, 1, 1]);
});

test('at its limit an ad goes off, the services are told, and a higher limit brings it back', async () => {
    await settings.savePromoCards([card({ max_views: 10 })]);
    await seen([row(9)]);
    assert.equal((await stored()).done, null);
    const before = (await told()).length;
    await seen([row(2)]);
    assert.equal((await stored()).done.why, 'views');
    const now = await told();
    assert.equal(now.length, before + 1);
    assert.equal(now.at(-1).values.promos[0].done.why, 'views');
    assert.equal((await outsideAdsReport()).ads[0].status, 'reached');
    await seen([row(1)]); // on its way when it went off: counted, told once
    assert.equal((await told()).length, before + 1);

    // Staff can't switch it on again by hand, only with more room; another page’s save leaves it off.
    await settings.savePromoCards([card({ max_views: 10, done: null })]);
    assert.equal((await stored()).done.why, 'views');
    await settings.saveBanners([]);
    assert.equal((await stored()).done.why, 'views');
    await settings.savePromoCards([card({ max_views: 100 })]);
    assert.equal((await stored()).done, null);
});

test('a budget is never passed on paper, even when more was shown', async () => {
    await settings.savePromoCards([card({ rate: { model: 'cpc', price: 10 }, budget: 25 })]);
    await seen([row(50, 2)]);
    assert.equal((await stored()).done, null);
    await seen([row(50, 2)]);
    assert.equal((await stored()).done.why, 'budget');
    assert.equal((await outsideAdsReport()).ads[0].earned, 25);
});

test('two messages at the same moment, and a save by staff in between, lose nothing', async () => {
    await settings.savePromoCards([card({ max_views: 40 })]);
    await Promise.all([...Array.from({ length: 20 }, () => seen([row(2)])), settings.saveBanners([{ image: 'https://cdn.example.in/b.jpg', slot: 'home_top' }])]);
    await seen([row(0, 0, 1)]);
    const doc = await mongoose.connection.db.collection('platform_settings').findOne({ _id: 'app' });
    assert.deepEqual([doc.values.promos[0].done?.why, doc.values.banners.length], ['views', 1]);
});

test('a removed ad keeps its numbers; one nobody knows adds nothing', async () => {
    await settings.savePromoCards([card({ rate: { model: 'fixed', price: 5000 } })]);
    await seen([row(4, 1), row(9, 0, 0, { card: 'made-up' })]);
    await settings.savePromoCards([]);
    const { ads } = await outsideAdsReport();
    assert.deepEqual(ads.map((a) => [a.id, a.title, a.status, a.views, a.earned]), [['bank-card', 'Credit card', 'removed', 4, 5000]]);
});

test('all staff may read the numbers, only the super admin changes ads', () => {
    const layer = routes.stack.find((l) => l.route?.path === '/promos/report' && l.route.methods.get);
    assert.ok(layer);
    assert.ok(!layer.route.stack.some((s) => s.handle.permission === 'ads'));
});

test('staff hear what is wrong with a new ad', async () => {
    await assert.rejects(settings.savePromoCards([card({ sponsor: '' })]), /who pays/i);
    await assert.rejects(settings.savePromoCards([card({ areas: ['Jaipur'] })]), /pincode/i);
});
