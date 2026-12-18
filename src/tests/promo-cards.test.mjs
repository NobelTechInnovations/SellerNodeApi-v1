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
