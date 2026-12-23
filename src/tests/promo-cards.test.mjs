/**
 * Settings ▸ Promo cards: the super admin's cards for the buyer app, kept apart from the App section admins edit.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/promo-cards.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const { MongoMemoryServer } = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'))('mongodb-memory-server');
process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
process.env.KAFKA_BROKERS = '127.0.0.1:1';

const mongo = await MongoMemoryServer.create();
const settings = await import('../services/settings/platformSettings.js');
const { default: routes } = await import('../modules/admin/routes/settingsRoutes.js');
const { livePromos } = await import('@oykloom/events');
before(() => mongoose.connect(mongo.getUri('promos')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

const card = { title: 'Oykloom Card', text: '5% back on every café order', cta: 'Apply now', sponsor: 'A partner bank', link: 'https://example.com/card', color: '#0B503D', places: ['cafe_order_done', 'shop_order_done'] };

test('the super admin saves promo cards; an admin saving the App section keeps them', async () => {
    const saved = await settings.savePromoCards([card, { ...card, title: 'Ended', ends: '2020-01-01' }]);
    assert.equal(saved.values.promos.length, 2);
    assert.deepEqual(saved.promo_places && Object.keys(saved.promo_places).includes('cafe_order_done'), true);
    assert.deepEqual(livePromos(saved.values.promos, { place: 'cafe_order_done' }).map((p) => p.title), ['Oykloom Card']);

    const appBody = { ...saved.values, promos: [] }; // an admin's App page sends no (or stale) cards
    appBody.services.cafe.title = 'Coffee near you';
    const after2 = await settings.saveAppSettings(appBody);
    assert.equal(after2.values.services.cafe.title, 'Coffee near you');
    assert.equal(after2.values.promos.length, 2);

    await assert.rejects(settings.savePromoCards([{ ...card, link: 'http://plain.example' }]), /https/);
});

test('only the super admin can change promo cards', () => {
    const layer = (p, method) => routes.stack.find((l) => l.route?.path === p && l.route.methods[method]);
    const allowed = (p, method, role) => {
        let ok = false;
        const res = { status() { return this; }, json() { return this; } };
        layer(p, method).route.stack[1].handle({ admin: { role } }, res, () => { ok = true; });
        return ok;
    };
    assert.deepEqual(['super_admin', 'admin', 'manager'].map((r) => allowed('/promos', 'put', r)), [true, false, false]);
    assert.deepEqual(['super_admin', 'admin'].map((r) => allowed('/promos/image', 'post', r)), [true, false]);
    assert.deepEqual(['super_admin', 'admin'].map((r) => allowed('/app', 'put', r)), [true, true]);
});

// 20 Dec 2026: Oykloom offers, banners and pages are saved from their own pages; each keeps the others.
test('offers, banners and pages each keep the other parts; a running offer marked "tell buyers" is told once', async () => {
    const soon = new Date(Date.now() + 3 * 86400e3).toISOString();
    const offer = { title: 'Weekend sale', text: '₹100 off orders over ₹999', kind: 'flat', value: 100, min_order: 999, ends: soon, announce: true };
    const a = await settings.saveShopOffers([offer]);
    const saved = a.values.offers[0];
    assert.ok(saved.announced_at, 'told when saved while running');
    assert.equal(a.values.promos.length, 2, 'promo cards kept');
    const notices = async () => (await mongoose.connection.db.collection('outbox_events').find({ type: 'buyer.notice' }).toArray()).map((d) => JSON.parse(d.payload).data);
    assert.equal((await notices()).length, 1);
    assert.equal((await notices())[0].room, 'buyers');

    const b = await settings.saveBanners([{ image: 'https://cdn.example.in/banner.jpg', slot: 'home_top', link: { kind: 'offer', value: saved.id } }]);
    assert.equal(b.values.offers[0].announced_at, saved.announced_at, 'offers kept as they were');
    assert.equal(b.values.banners[0].link.value, saved.id);

    const again = await settings.saveShopOffers([{ ...saved, title: 'Weekend sale!' }]);
    assert.equal((await notices()).length, 1, 'not told twice');
    assert.equal(again.values.banners.length, 1, 'banners kept');

    // An offer removed: a banner that opened it opens nothing now.
    const removed = await settings.saveShopOffers([]);
    assert.deepEqual(removed.values.banners[0].link, { kind: 'none', value: '' });

    const p = await settings.savePages({ faqs: [{ topic: 'Orders', q: 'Where is my order?', a: 'Open Your orders.' }], social: { instagram: 'https://instagram.com/oykloom' } });
    assert.equal(p.values.pages.faqs.length, 1);
    assert.equal(p.values.banners.length, 1);
    assert.equal(p.values.promos.length, 2);
    await assert.rejects(settings.saveShopOffers([{ ...offer, kind: 'percent', value: 90, max_discount: 100 }]), /50%/);
});

test('admins and super admins manage offers, banners and pages', () => {
    const layer = (p, method) => routes.stack.find((l) => l.route?.path === p && l.route.methods[method]);
    const allowed = (p, method, role) => {
        let ok = false;
        const res = { status() { return this; }, json() { return this; } };
        layer(p, method).route.stack[1].handle({ admin: { role } }, res, () => { ok = true; });
        return ok;
    };
    for (const [p, m] of [['/offers', 'put'], ['/banners', 'put'], ['/banners/image', 'post'], ['/pages', 'put']]) {
        assert.deepEqual(['super_admin', 'admin', 'manager', 'support'].map((r) => allowed(p, m, r)), [true, true, false, false], p);
    }
});

// 20 Dec 2026: Settings ▸ Oyklane Ads (one ad unit code per space), kept apart like the promo cards.
test('the super admin saves the Oyklane Ads codes; the other parts keep theirs, and the shop is told', async () => {
    const before2 = (await settings.appSettingsView()).values;
    assert.deepEqual(before2.oyklane, { site_key: '', units: {} });
    const saved = await settings.saveOyklaneAds({ site_key: 'PUB-AB12CD34', units: { web_home: 'UNIT-AAAA1111', app_home: 'UNIT-BBBB2222' } });
    assert.deepEqual(saved.values.oyklane, { site_key: 'PUB-AB12CD34', units: { web_home: 'UNIT-AAAA1111', app_home: 'UNIT-BBBB2222' } });
    assert.equal(saved.values.promos.length, before2.promos.length, 'promo cards kept');
    assert.ok(Object.keys(saved.oyklane_spaces).includes('app_categories'));

    // An admin's App page (which doesn't send the codes) and the promo cards page keep them.
    const { oyklane: _left, ...appBody } = saved.values;
    assert.equal((await settings.saveAppSettings(appBody)).values.oyklane.units.web_home, 'UNIT-AAAA1111');
    assert.equal((await settings.savePromoCards([card])).values.oyklane.site_key, 'PUB-AB12CD34');

    const told = (await mongoose.connection.db.collection('outbox_events').find({ type: 'settings.updated' }).toArray()).map((d) => JSON.parse(d.payload).data);
    assert.equal(told.at(-1).values.oyklane.units.app_home, 'UNIT-BBBB2222');

    await assert.rejects(settings.saveOyklaneAds({ units: { web_home: 'PUB-AB12CD34' } }), /UNIT-/);
    assert.deepEqual((await settings.saveOyklaneAds({})).values.oyklane, { site_key: '', units: {} }, 'emptied = off again');
});

test('only the super admin can change the Oyklane Ads codes', () => {
    const layer = routes.stack.find((l) => l.route?.path === '/oyklane-ads' && l.route.methods.put);
    const allowed = (role) => {
        let ok = false;
        layer.route.stack[1].handle({ admin: { role } }, { status() { return this; }, json() { return this; } }, () => { ok = true; });
        return ok;
    };
    assert.deepEqual(['super_admin', 'admin', 'manager'].map(allowed), [true, false, false]);
});
