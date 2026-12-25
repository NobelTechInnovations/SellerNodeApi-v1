/**
 * Admin ▸ App & website (24 Dec 2026): saving it, who may, and the list of what staff changed.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/control.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const mongo = await MongoMemoryServer.create();
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });
const { default: routes } = await import('../modules/admin/routes/settingsRoutes.js');
const { default: Admin } = await import('../models/admin/Admin.js');
const { closedNow } = await import('@oykloom/events');
let server; let base;
before(async () => {
    await mongoose.connect(mongo.getUri('control'));
    server = await new Promise((r) => { const s = express().use(express.json()).use('/settings', routes).listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${server.address().port}/settings`;
});
after(async () => { server.close(); await mongoose.disconnect(); await mongo.stop(); });

async function staff(role, name) {
    const a = await Admin.create({ name, email: `${role}@test.local`, password: `for-tests-only-${role}`, role });
    return jwt.sign({ id: a._id }, process.env.JWT_SECRET);
}
async function call(method, at, token, body) {
    const res = await fetch(base + at, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, ...(await res.json()) };
}

test('an admin closes ordering: saved, sent to the other services, and written down with their name', async () => {
    const meera = await staff('admin', 'Meera Shah');
    const first = (await call('GET', '/control', meera)).data;
    assert.equal(first.values.shop.open, true);
    assert.deepEqual([Object.keys(first.areas).length, first.changes, first.elsewhere.payu], [4, [], 'off']);

    const saved = await call('PUT', '/control', meera, { ...first.values, shop: { open: false, message: 'Rain.' }, notices: [{ text: 'Shops close at 8 today' }] });
    assert.equal(saved.status, 200, saved.message);
    assert.equal(closedNow('shop').message, 'Rain.');
    const sent = await mongoose.connection.db.collection('outbox_events').find({ type: 'settings.updated' }).toArray();
    assert.deepEqual(sent.map((e) => JSON.parse(e.payload).data).map((d) => [d.section, d.values.shop.message]), [['control', 'Rain.']], 'every service gets it');
    assert.deepEqual([saved.data.changes[0].by, saved.data.changes[0].changes], ['Meera Shah', ['Shopping orders closed: “Rain.”', 'Notice added: “Shops close at 8 today”']]);

    const again = await call('PUT', '/control', meera, saved.data.values);
    assert.equal(again.data.changes.length, 1, 'nothing changed: nothing written down');
    const wrong = await call('PUT', '/control', meera, { ...saved.data.values, pay: { cod: false, online: false } });
    assert.deepEqual([wrong.status, Boolean(wrong.errors.pay)], [400, true]);
    assert.equal(closedNow('shop').message, 'Rain.', 'a mistake changes nothing');
});

test('other changes to the app and website are on the same list; support and managers may only look', async () => {
    const owner = await staff('super_admin', 'Owner');
    assert.equal((await call('PUT', '/banners', owner, { banners: [] })).status, 200);
    const list = (await call('GET', '/control', owner)).data.changes;
    assert.deepEqual([list[0].by, list[0].changes], ['Owner', ['Banners saved']]);
    for (const role of ['support', 'manager']) {
        const t = await staff(role, `The ${role}`);
        const seen = await call('GET', '/control', t);
        assert.equal(seen.status, 200);
        assert.equal((await call('PUT', '/control', t, seen.data.values)).status, 403);
    }
});

test('what closed until a time that is over shows as open', async () => {
    const owner = jwt.sign({ id: (await Admin.findOne({ role: 'super_admin' }))._id }, process.env.JWT_SECRET);
    const { values } = (await call('GET', '/control', owner)).data;
    await call('PUT', '/control', owner, { ...values, shop: { open: true }, cafe: { open: false, reopens_at: new Date(Date.now() + 700).toISOString() } });
    assert.equal((await call('GET', '/control', owner)).data.values.cafe.open, false);
    await new Promise((r) => setTimeout(r, 800));
    assert.deepEqual((await call('GET', '/control', owner)).data.values.cafe, { open: true, message: '', reopens_at: null });
});
