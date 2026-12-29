/**
 * Admin ▸ Festival look: the buyer app's icon and start screen from one day to another (events/src/festive.js has the rules).
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/looks.test.mjs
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
before(() => mongoose.connect(mongo.getUri('looks')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

const day = (n) => new Date(Date.now() + n * 86400e3).toISOString();
const look = { name: 'Diwali 2027', starts: day(5), ends: day(9), icon: 'diwali', screen: { image: '', fit: 'middle', color: '#3A1230', text: 'Happy Diwali' }, active: true };

test('staff save a look; the other parts of the app stay, and staff see what is on and what comes', async () => {
    await settings.saveBanners([{ image: 'https://cdn.example.in/banner.jpg', slot: 'home_top', link: { kind: 'none' } }]);
    const saved = await settings.saveLooks([look, { ...look, name: 'Sale week', icon: 'sale', screen: null, starts: day(-1), ends: day(2) }]);
    assert.deepEqual(saved.values.looks.map((l) => [l.name, l.icon]), [['Diwali 2027', 'diwali'], ['Sale week', 'sale']]);
    assert.equal(saved.values.banners.length, 1);
    assert.equal(saved.look_icons.diwali, 'Diwali (lamp)');

    const after2 = await settings.saveAppSettings({ ...saved.values, looks: [] }); // the App page sends no looks
    assert.equal(after2.values.looks.length, 2);

    const { elsewhere, changes } = await settings.controlSettingsView();
    assert.deepEqual([elsewhere.looks.on?.name, elsewhere.looks.next?.name], ['Sale week', 'Diwali 2027']);
    assert.ok(changes.some((c) => c.changes.includes('Festival look saved')));
});

test('a look without an end, or with an icon the app does not have, is refused', async () => {
    await assert.rejects(settings.saveLooks([{ ...look, ends: null }]), (e) => e.status === 400 && Boolean(e.errors['looks.0.ends']));
    await assert.rejects(settings.saveLooks([{ ...look, icon: 'easter' }]), /Choose one of the icons/);
});

test('admins and the owner change looks, nobody else', () => {
    const allowed = (p, method, role) => {
        let ok = false;
        const res = { status() { return this; }, json() { return this; } };
        routes.stack.find((l) => l.route?.path === p && l.route.methods[method]).route.stack[1].handle({ admin: { role } }, res, () => { ok = true; });
        return ok;
    };
    for (const [p, m] of [['/looks', 'put'], ['/looks/image', 'post']]) assert.deepEqual(['super_admin', 'admin', 'manager', 'moderator'].map((r) => allowed(p, m, r)), [true, true, false, false]);
});
