/**
 * Admin ▸ Staff ▸ What staff did: every change of a staff member, for the owner only, a year long.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/staff-activity.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import { staffLog } from '@oykloom/events';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const mongo = await MongoMemoryServer.create();
Object.assign(process.env, { NODE_ENV: 'test', JWT_SECRET: 'test-secret-only-for-this-test', KAFKA_BROKERS: '127.0.0.1:1' });
for (const each of ['autoCreate', 'autoIndex']) mongoose.set(each, false); // making every collection and index takes longer than the test
const { bus } = await import('../events/bus.js');
const { storeStaffAction } = await import('../events/staffEvents.js');
const { default: Admin } = await import('../models/admin/Admin.js');
const { default: StaffAction } = await import('../models/admin/StaffAction.js');
const { default: adminModule } = await import('../modules/admin/index.js');

let server; const people = {};
before(async () => {
    await mongoose.connect(mongo.getUri('activity'));
    await StaffAction.createIndexes();
    for (const role of ['super_admin', 'admin', 'manager']) people[role] = await Admin.create({ name: `The ${role}`, email: `${role}@oykloom.test`, role, password: 'not used here' });
    server = await new Promise((ok) => { const s = express().use(express.json()).use(staffLog({ service: 'seller-service', publish: bus.publish })).use('/v1/admin', adminModule).listen(0, '127.0.0.1', () => ok(s)); });
});
after(async () => { server.close(); await mongoose.disconnect(); await mongo.stop(); });

const db = (n) => mongoose.connection.db.collection(n);
async function api(role, method, path, body) {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/v1/admin${path}`, {
        method, headers: { authorization: `Bearer ${jwt.sign({ id: people[role]._id, role, name: people[role].name }, process.env.JWT_SECRET)}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body),
    });
    return { status: r.status, data: (await r.json()).data };
}
/** What Kafka does: every waiting event reaches the service, here twice. (The line is written just after the answer.) */
async function deliver() {
    let waiting = [];
    for (let i = 0; i < 100 && !waiting.length; i += 1) { await new Promise((r) => setTimeout(r, 20)); waiting = await db('outbox_events').find({ type: 'staff.acted' }).toArray(); }
    for (const e of [...waiting, ...waiting]) await storeStaffAction(JSON.parse(e.payload));
    await db('outbox_events').deleteMany({});
}

test('a payout marked as paid is one line with name, call and payout; a refused try and a look are none', async () => {
    const { insertedId: payout } = await db('sellerpayments').insertOne({ seller_id: new mongoose.Types.ObjectId(), payout_status: 'pending', payout_amount: 900 });
    assert.equal((await api('manager', 'POST', `/payouts/${payout}/mark-paid`, { utr: 'UTR12345678', note: 'geheim' })).status, 403);
    assert.equal((await api('manager', 'GET', '/payouts')).status, 200);
    assert.equal((await api('admin', 'POST', `/payouts/${payout}/mark-paid`, { utr: 'UTR12345678', note: 'geheim' })).status, 200);
    await deliver();
    const { data } = await api('super_admin', 'GET', '/staff/activity');
    const [line, ...others] = data.actions;
    assert.deepEqual([others.length, data.total, data.page, data.pages], [0, 1, 1, 1]);
    assert.deepEqual([line.name, line.role, line.method, line.route, line.target, line.service], ['The admin', 'admin', 'POST', '/v1/admin/payouts/:id/mark-paid', String(payout), 'seller-service']);
    assert.ok(!JSON.stringify(await StaffAction.find().lean()).includes('geheim'), 'nothing of what was typed is kept');
});

test('only the owner sees it; newest first, by person, in pages', async () => {
    for (const role of ['admin', 'manager']) assert.equal((await api(role, 'GET', '/staff/activity')).status, 403, role);
    await StaffAction.deleteMany({});
    const line = (i, who) => ({ id: `e${i}`, data: { staff_id: String(people[who]._id), name: who, role: who, service: 'x', method: 'PUT', route: '/x', target: null, status: 200, at: new Date(Date.UTC(2026, 11, 26, 0, i)).toISOString() } });
    for (let i = 0; i < 30; i += 1) await storeStaffAction(line(i, i % 3 ? 'admin' : 'manager'));
    const all = (await api('super_admin', 'GET', '/staff/activity?page=2&limit=25')).data;
    assert.deepEqual([all.actions.length, all.total, all.page, all.pages], [5, 30, 2, 2]);
    assert.ok(Date.parse(all.actions[0].at) > Date.parse(all.actions[4].at));
    const theirs = (await api('super_admin', 'GET', `/staff/activity?staff=${people.manager._id}`)).data;
    assert.deepEqual([theirs.total, new Set(theirs.actions.map((a) => a.name)).size], [10, 1]);
});

test('a line is kept for a year', async () => {
    const ttl = (await StaffAction.collection.indexes()).find((i) => i.expireAfterSeconds);
    assert.deepEqual([ttl?.key, ttl?.expireAfterSeconds], [{ at: 1 }, 365 * 86400]);
});
