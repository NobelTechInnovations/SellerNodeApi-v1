/**
 * Passwords of staff and sellers: kept with argon2id, an old one changes over by itself, and guessing ends after a few tries.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/password.test.mjs  (needs redis-server)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import bcrypt from 'bcryptjs';
import express from 'express';
import mongoose from 'mongoose';
import { startRedis } from '../../../../tests/e2e/redisServer.mjs';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const [mongod, redis] = await Promise.all([MongoMemoryServer.create(), startRedis()]);
Object.assign(process.env, { NODE_ENV: 'test', JWT_SECRET: 'test-secret-only-for-this-test', KAFKA_BROKERS: '127.0.0.1:1', REDIS_URL: redis.url });

const { closeRedis, getRedis } = await import('@oykloom/events/fast');
const { default: Admin } = await import('../models/admin/Admin.js');
const { default: User } = await import('../models/users/user.js');
const { default: staffRoutes } = await import('../modules/admin/routes/authRoutes.js');
const { default: sellerRoutes } = await import('../modules/seller/routes/userRoutes.js');
const { makePasswordLink } = await import('../services/admin/staffPasswords.js');
const { checkPassword, hashPassword } = await import('../utils/password.js');

let server; let phones = 9800000000;
before(async () => {
    await mongoose.connect(mongod.getUri('passwords'));
    server = await new Promise((ok) => { const s = express().use(express.json()).use('/staff', staffRoutes).use('/seller', sellerRoutes).listen(0, '127.0.0.1', () => ok(s)); });
    while (!getRedis()) await new Promise((r) => setTimeout(r, 20));
});
after(async () => { server.close(); await mongoose.disconnect(); await mongod.stop(); await closeRedis(); redis.stop(); });

const ARGON = /^\$argon2id\$v=19\$m=19456,t=2,p=1\$[\w+/]{22}\$[\w+/]{43}$/;
const DOORS = {
    staff: { model: Admin, path: '/staff', add: (email, password) => Admin.create({ name: 'Asha', email, role: 'manager', password }) },
    sellers: { model: User, path: '/seller/login', add: (email, password) => User.collection.insertOne({ phone: String(phones += 1), email, password, status: 'active', deleted_at: null }) },
};
async function post(path, body, ip = '10.0.0.1') {
    const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify(body) });
    const { message, data } = await r.json();
    return { in: r.ok && Boolean(data?.token), status: r.status, message };
}

test('a password is kept as argon2id with its own salt; whatever else stands there opens nothing', async () => {
    const [a, b] = [await hashPassword('right password'), await hashPassword('right password')];
    assert.match(a, ARGON);
    assert.notEqual(a, b);
    assert.deepEqual(await checkPassword('right password', a), { ok: true, old: false });
    assert.deepEqual(await checkPassword('wrong password', a), { ok: false, old: false });
    for (const stored of [undefined, null, '', 'right password', '$argon2id$', a.slice(0, -4), '$2b$10$short']) assert.equal((await checkPassword('right password', stored)).ok, false, String(stored));
});

for (const [who, { model, path, add }] of Object.entries(DOORS)) {
    const signIn = (email, password, ip) => post(path, { email, password }, ip);

    test(`${who}: an old password still opens the door and is kept the new way from then on`, async () => {
        await add(`old@${who}.test`, await bcrypt.hash('right-password', 4));
        assert.equal((await signIn(`old@${who}.test`, 'right-password')).in, true);
        assert.match((await model.findOne({ email: `old@${who}.test` }).select('+password')).password, ARGON);
        assert.equal((await signIn(`old@${who}.test`, 'right-password')).in, true);
        assert.equal((await signIn(`old@${who}.test`, 'wrong-password')).status, 401);
    });

    test(`${who}: after five wrong tries even the right password waits, but only from that address`, async () => {
        const email = `five@${who}.test`;
        await add(email, await hashPassword('right-password'));
        for (let i = 0; i < 5; i += 1) assert.equal((await signIn(email, 'wrong-password')).status, 401);
        const wait = await signIn(email, 'right-password');
        assert.deepEqual([wait.status, /Too many wrong tries\. Try again in 15 minutes/.test(wait.message)], [429, true]);
        assert.equal((await signIn(email, 'right-password', '10.0.0.2')).in, true);
    });

    test(`${who}: a burst of guesses is counted like single ones`, async () => {
        const email = `burst@${who}.test`;
        await add(email, await hashPassword('right-password'));
        const all = await Promise.all(Array.from({ length: 20 }, () => signIn(email, 'wrong-password')));
        assert.deepEqual([all.filter((r) => r.status === 401).length, all.filter((r) => r.status === 429).length], [5, 15]);
    });

    test(`${who}: an unknown email gets the same answers, in about the same time`, async () => {
        await add(`known@${who}.test`, await hashPassword('right-password'));
        const answers = {}; const took = {};
        for (const name of ['known', 'unknown']) {
            const from = performance.now(); answers[name] = [];
            for (let i = 0; i < 6; i += 1) { const r = await signIn(`${name}@${who}.test`, 'wrong-password'); answers[name].push([r.status, r.message]); }
            took[name] = performance.now() - from;
        }
        assert.deepEqual(answers.unknown, answers.known);
        assert.ok(took.unknown > took.known / 3, `${Math.round(took.unknown)} ms, a real one ${Math.round(took.known)} ms`);
    });

    test(`${who}: the right password ends the count`, async () => {
        const email = `clear@${who}.test`;
        await add(email, await hashPassword('right-password'));
        for (let round = 0; round < 2; round += 1) {
            for (let i = 0; i < 4; i += 1) await signIn(email, 'wrong-password');
            assert.equal((await signIn(email, 'right-password')).in, true);
        }
    });
}

test('thirty wrong tries from everywhere close a staff account; a new password by link opens it at once', async () => {
    const email = 'thirty@staff.test';
    await DOORS.staff.add(email, await hashPassword('right-password'));
    for (let i = 0; i < 30; i += 1) await post('/staff', { email, password: 'wrong-password' }, `10.0.1.${i % 6}`);
    assert.equal((await post('/staff', { email, password: 'right-password' }, '10.9.9.9')).status, 429);
    const { url } = await makePasswordLink({ email });
    assert.equal((await post('/staff/reset', { token: url.split('#')[1], password: 'a-new-password' })).status, 200);
    for (const ip of ['10.9.9.9', '10.0.1.0']) assert.equal((await post('/staff', { email, password: 'a-new-password' }, ip)).in, true, ip);
});

test('sellers: capital letters in the email make no difference', async () => {
    await DOORS.sellers.add('new.shop@sellers.test', await hashPassword('right-password'));
    assert.equal((await post('/seller/login', { email: 'New.Shop@Sellers.test', password: 'right-password' })).in, true);
});

test('one address alone cannot close an account for everybody', async () => {
    const email = 'open@staff.test';
    await DOORS.staff.add(email, await hashPassword('right-password'));
    for (let i = 0; i < 40; i += 1) await post('/staff', { email, password: 'wrong-password' }, '10.0.2.1');
    assert.equal((await post('/staff', { email, password: 'right-password' }, '10.0.2.2')).in, true);
});
