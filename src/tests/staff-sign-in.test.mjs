/**
 * Staff sign-in for the admin console (22 Dec 2026): the first owner account, "Forgot password",
 * and the fixed passwords the old seed script gave its accounts.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/staff-sign-in.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import express from 'express';
import mongoose from 'mongoose';
import { sealSettings, setIntegrationSettings } from '@oykloom/events';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const mongo = await MongoMemoryServer.create();
const DB = mongo.getUri('staff_sign_in');
const CONSOLE = 'https://admin.example.test';
Object.assign(process.env, {
    JWT_SECRET: 'test-secret-only-for-this-test',
    SETTINGS_SECRET: 'a-test-secret-of-enough-length-123',
    ADMIN_PANEL_URL: CONSOLE,
});

const { default: authRoutes } = await import('../modules/admin/routes/authRoutes.js');
const { default: staffRoutes } = await import('../modules/admin/routes/staffRoutes.js');
const { default: Admin } = await import('../models/admin/Admin.js');

// The two passwords the old seed script gave its accounts. They were on GitHub, so nothing may open with them.
const OLD_PASSWORDS = ['QWRtaW5AMjAyNCM=', 'QWRtaW4xMjM0'].map((s) => Buffer.from(s, 'base64').toString());

const inbox = []; // the emails Zoho was asked to send
let zohoDown = false;
const realFetch = globalThis.fetch;
let server;
before(async () => {
    await mongoose.connect(DB);
    await Admin.init();
    server = express().use(express.json()).use('/v1/admin/auth', authRoutes).use('/v1/admin/staff', staffRoutes).listen(0, '127.0.0.1');
    await once(server, 'listening');
    globalThis.fetch = async (url, init) => {
        if (!String(url).startsWith('https://cpaas.zoho.in/')) return realFetch(url, init);
        if (zohoDown) return new Response(JSON.stringify({ error: { code: 'TM_5001', message: 'Try again later' } }), { status: 500 });
        inbox.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ data: [{ code: 'EM_104', message: 'Email request received' }], message: 'OK', request_id: 'r1' }), { status: 201 });
    };
});
after(async () => {
    globalThis.fetch = realFetch;
    server?.close();
    await mongoose.disconnect();
    await mongo.stop();
});
beforeEach(async () => {
    await Admin.deleteMany({});
    inbox.length = 0;
    zohoDown = false;
    setIntegrationSettings({ zoho_email: sealSettings({ token: 'not-a-real-key', from_email: 'hello@oykloom.test' }) });
});

async function api(method, path, { token, ...body } = {}) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/v1/admin${path}`, {
        method,
        headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const signIn = (email, password) => api('POST', '/auth', { email, password });
const forgot = (email) => api('POST', '/auth/forgot', { email });
const choose = (link, password) => fetch(`http://127.0.0.1:${server.address().port}/v1/admin/auth/reset`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: link, password }),
}).then((r) => r.status);

const staff = async (email, { password = 'the first password', role = 'manager', ...rest } = {}) => Admin.create({ name: 'Asha', email, role, password: await bcrypt.hash(password, 4), ...rest });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** The secret part of the link in a text, or undefined. */
const linkIn = (text) => new RegExp(`${CONSOLE}/reset-password#([\\w-]{20,})`).exec(text)?.[1];
/** Asks for a link and takes it from the email. */
async function linkByEmail(email) {
    const seen = inbox.length;
    await forgot(email);
    for (let i = 0; i < 100 && inbox.length === seen; i += 1) await wait(20);
    return linkIn(inbox[seen]?.textbody);
}
/** Moves this test's clock forward. */
const later = (t, minutes) => t.mock.timers.enable({ apis: ['Date'], now: Date.now() + minutes * 60_000 });

const SCRIPT = fileURLToPath(new URL('../../scripts/makeSuperAdmin.js', import.meta.url));
/** Runs the script the way it runs on the server. It gets this test's database only, never a settings file. */
const scriptWith = ({ typed = '', ...env }, ...args) => new Promise((ok) => {
    execFile(process.execPath, [SCRIPT, ...args], { cwd: os.tmpdir(), env: { PATH: process.env.PATH, SELLER_DB_URI: DB, ...env } }, (err, stdout, stderr) => ok({ code: err?.code ?? 0, out: stdout + stderr })).stdin.end(typed);
});
const script = (...args) => scriptWith({ ADMIN_PANEL_URL: CONSOLE }, ...args);

// ── the first owner

test('nobody has a staff account yet: the script makes the owner, who chooses the password with its link', async () => {
    const made = await script('--email', 'Owner@Oykloom.store', '--name', 'Asha Rao', '--write');
    assert.equal(made.code, 0, made.out);
    assert.equal(await choose(linkIn(made.out), 'chosen by the owner'), 200);
    const r = await signIn('owner@oykloom.store', 'chosen by the owner');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.role, 'super_admin');
    assert.equal(r.body.data.name, 'Asha Rao');
});

test('the email can be typed when the script asks for it; with no answer nothing happens', async () => {
    const made = await scriptWith({ ADMIN_PANEL_URL: CONSOLE, typed: ' Owner@oykloom.test \nAsha Rao\n' }, '--write');
    assert.equal(await choose(linkIn(made.out), 'chosen by the owner'), 200, made.out);
    assert.equal((await signIn('owner@oykloom.test', 'chosen by the owner')).body.data.name, 'Asha Rao');
    assert.equal((await scriptWith({ ADMIN_PANEL_URL: CONSOLE }, '--write')).code, 1);
    assert.equal(await Admin.countDocuments(), 1);
});

test('without --write the script only says what it would do', async () => {
    await staff('manager@oykloom.test');
    const [fresh, known] = [await script('--email', 'owner@oykloom.test'), await script('--email', 'manager@oykloom.test')];
    assert.deepEqual([fresh.code, known.code], [0, 0], fresh.out + known.out);
    assert.equal(await Admin.countDocuments(), 1);
    assert.equal((await Admin.findOne()).role, 'manager');
});

test('an existing staff account becomes the owner, and its password works until the link is used', async () => {
    await staff('asha@oykloom.test', { password: 'what I use today', role: 'support', active: false });
    const made = await script('--email', 'asha@oykloom.test', '--write');
    const r = await signIn('asha@oykloom.test', 'what I use today');
    assert.equal(r.status, 200);
    assert.equal(r.body.data.role, 'super_admin');
    assert.equal(await choose(linkIn(made.out), 'something else now'), 200);
    assert.equal((await signIn('asha@oykloom.test', 'what I use today')).status, 401);
    assert.equal((await signIn('asha@oykloom.test', 'something else now')).status, 200);
});

test('making an owner switches off the old seed script’s other accounts, and nobody else’s', async () => {
    for (const email of ['admin@snapzo.in', 'admin@example.com', 'manager@oykloom.test']) await staff(email, { role: 'admin' });
    await script('--email', 'admin@snapzo.in', '--write');
    const on = (await Admin.find({ active: true }).sort({ email: 1 }).lean()).map((a) => a.email);
    assert.deepEqual(on, ['admin@snapzo.in', 'manager@oykloom.test']);
});

test('without ADMIN_PANEL_URL the console is the “admin.” website in the server’s own list; with neither, nothing is changed', async () => {
    const live = await scriptWith({ CORS_ORIGINS: `https://shop.example.test, ${CONSOLE},https://seller.example.test` }, '--email', 'owner@oykloom.test', '--write');
    assert.equal(await choose(linkIn(live.out), 'chosen by the owner'), 200, live.out);
    const lost = await scriptWith({}, '--email', 'second@oykloom.test', '--write');
    assert.equal(lost.code, 1);
    assert.equal(await Admin.countDocuments(), 1);
});

// ── the link

test('the sign-in carries the person’s name, so every service writes down who did what', async () => {
    await staff('asha@oykloom.test');
    const { body } = await signIn('asha@oykloom.test', 'the first password');
    const inside = JSON.parse(Buffer.from(body.data.token.split('.')[1], 'base64url').toString());
    assert.equal(inside.name, 'Asha');
});

test('a link works once', async () => {
    await staff('asha@oykloom.test');
    const link = await linkByEmail('asha@oykloom.test');
    assert.equal(await choose(link, 'the first choice'), 200);
    assert.equal(await choose(link, 'someone else’s choice'), 400);
    assert.equal((await signIn('asha@oykloom.test', 'the first choice')).status, 200);
});

test('a link stops working after an hour', async (t) => {
    await staff('asha@oykloom.test');
    const link = await linkByEmail('asha@oykloom.test');
    later(t, 61);
    assert.equal(await choose(link, 'an hour too late'), 400);
});

test('a newer link replaces the older one', async (t) => {
    await staff('asha@oykloom.test');
    const older = await linkByEmail('asha@oykloom.test');
    later(t, 5);
    const newer = await linkByEmail('asha@oykloom.test');
    assert.equal(await choose(older, 'with the older link'), 400);
    assert.equal(await choose(newer, 'with the newer link'), 200);
});

test('a link that was never made opens nothing, also for accounts without one', async () => {
    await staff('asha@oykloom.test');
    for (const bad of [undefined, null, '', 'x'.repeat(43), { $ne: null }]) assert.equal(await choose(bad, 'let me in please'), 400, `link: ${JSON.stringify(bad)}`);
});

// ── Forgot password

test('forgot password: the link goes to that person’s own email', async () => {
    await staff('asha@oykloom.test');
    await staff('ravi@oykloom.test');
    const link = await linkByEmail('  ASHA@oykloom.test ');
    assert.deepEqual(inbox.map((m) => m.to.map((x) => x.email_address.address)), [['asha@oykloom.test']]);
    assert.equal(await choose(link, 'remembered this time'), 200);
    assert.equal((await signIn('asha@oykloom.test', 'remembered this time')).status, 200);
    assert.equal((await signIn('ravi@oykloom.test', 'the first password')).status, 200, 'nobody else’s password changed');
});

test('forgot password never tells whether an email belongs to staff', async () => {
    await staff('asha@oykloom.test');
    const known = await forgot('asha@oykloom.test');
    const unknown = await forgot('someone@else.test');
    assert.equal(known.status, 200);
    assert.deepEqual(unknown, known);
    await wait(200);
    assert.equal(inbox.length, 1);
});

test('asking again within two minutes sends no second email', async () => {
    await staff('asha@oykloom.test');
    await linkByEmail('asha@oykloom.test');
    assert.equal((await forgot('asha@oykloom.test')).status, 200);
    await wait(200);
    assert.equal(inbox.length, 1);
});

test('when the email could not be sent, they can ask again at once', async () => {
    await staff('asha@oykloom.test');
    zohoDown = true;
    await forgot('asha@oykloom.test');
    await wait(200);
    zohoDown = false;
    assert.ok(await linkByEmail('asha@oykloom.test'));
});

test('someone whose account was switched off gets no link, and an earlier one stops working', async () => {
    await staff('asha@oykloom.test');
    const link = await linkByEmail('asha@oykloom.test');
    await staff('left@oykloom.test', { active: false });
    await Admin.updateOne({ email: 'asha@oykloom.test' }, { active: false });
    assert.equal(await choose(link, 'back in again'), 400);
    await forgot('left@oykloom.test');
    await wait(200);
    assert.equal(inbox.length, 1);
});

test('when no email is set up, forgot password says so instead of pretending', async () => {
    await staff('asha@oykloom.test');
    setIntegrationSettings({});
    const r = await forgot('asha@oykloom.test');
    assert.equal(r.status, 503);
    assert.match(r.body.message, /owner/i);
});

// ── what a new password does

test('a new password ends the sessions that were open before it', async (t) => {
    await staff('asha@oykloom.test');
    const before = (await signIn('asha@oykloom.test', 'the first password')).body.data.token;
    assert.equal((await api('GET', '/auth/me', { token: before })).status, 200);
    later(t, 1);
    await choose(await linkByEmail('asha@oykloom.test'), 'nobody else knows');
    assert.equal((await api('GET', '/auth/me', { token: before })).status, 401);
    const now = (await signIn('asha@oykloom.test', 'nobody else knows')).body.data.token;
    assert.equal((await api('GET', '/auth/me', { token: now })).status, 200);
});

test('so does a password the owner sets under Staff', async (t) => {
    const ravi = await staff('ravi@oykloom.test');
    await staff('owner@oykloom.test', { role: 'super_admin' });
    const his = (await signIn('ravi@oykloom.test', 'the first password')).body.data.token;
    later(t, 1);
    const owner = (await signIn('owner@oykloom.test', 'the first password')).body.data.token;
    assert.equal((await api('POST', `/staff/${ravi._id}/password`, { token: owner, password: 'set by the owner' })).status, 200);
    assert.equal((await api('GET', '/auth/me', { token: his })).status, 401);
    assert.equal((await api('GET', '/auth/me', { token: owner })).status, 200, 'the owner stays signed in');
});

// ── passwords that are refused

test('the old seed script’s passwords no longer sign anyone in', async () => {
    for (const [i, password] of OLD_PASSWORDS.entries()) {
        await staff(`old${i}@oykloom.test`, { password, role: 'admin' });
        const r = await signIn(`old${i}@oykloom.test`, password);
        assert.equal(r.status, 403);
        assert.equal(r.body.data?.token, undefined);
    }
});

test('a password that is too short, or one of the old ones, can’t be chosen; the link still works after that', async () => {
    await staff('asha@oykloom.test');
    const link = await linkByEmail('asha@oykloom.test');
    for (const bad of ['', 'seven77', ...OLD_PASSWORDS]) assert.equal(await choose(link, bad), 400, bad);
    assert.equal(await choose(link, 'eight888'), 200);
});

test('the owner can’t give staff one of the old passwords either, and longer email endings are fine', async () => {
    const ravi = await staff('ravi@oykloom.test');
    await staff('owner@oykloom.test', { role: 'super_admin' });
    const token = (await signIn('owner@oykloom.test', 'the first password')).body.data.token;
    const add = (password) => api('POST', '/staff', { token, name: 'Meera', email: 'meera@oykloom.store', password, role: 'support' });
    assert.equal((await add(OLD_PASSWORDS[0])).status, 400);
    assert.equal((await api('POST', `/staff/${ravi._id}/password`, { token, password: OLD_PASSWORDS[1] })).status, 400);
    assert.equal((await add('a good password')).status, 201);
});

// ─── The other services hear of every change (staff.changed), so somebody removed is out everywhere at once.
const told = async () => (await mongoose.connection.db.collection('outbox_events').find({ type: 'staff.changed' }).sort({ created_at: 1, _id: 1 }).toArray()).map((e) => {
    const { data } = JSON.parse(e.payload);
    assert.deepEqual([e.topic, e.key], ['oykloom.settings', data.staff_id]);
    return data;
});
const forget = () => mongoose.connection.db.collection('outbox_events').deleteMany({});

test('a new person, a new role, switched off, a new password: each is told to the other services, without the password', async () => {
    const owner = await staff('owner@oykloom.test', { role: 'super_admin' });
    const { token } = (await signIn('owner@oykloom.test', 'the first password')).body.data;
    await forget();
    const made = await api('POST', '/staff', { token, name: 'Ravi', email: 'ravi@oykloom.test', password: 'a good password', role: 'admin' });
    const id = String(made.body.data.staff.id);
    await api('PATCH', `/staff/${id}`, { token, role: 'support' });
    await api('POST', `/staff/${id}/password`, { token, password: 'another password' });
    await api('PATCH', `/staff/${id}`, { token, active: false });
    const news = await told();
    assert.deepEqual(news.map((n) => [n.staff_id === id, n.role, n.active, Boolean(n.signed_out_before)]), [[true, 'admin', true, false], [true, 'support', true, false], [true, 'support', true, true], [true, 'support', false, true]]);
    assert.ok(news.every((n, i) => i === 0 || Date.parse(n.at) >= Date.parse(news[i - 1].at)), 'newest last');
    assert.deepEqual(Object.keys(news[0]).sort(), ['active', 'at', 'role', 'signed_out_before', 'staff_id']);

    await forget();
    assert.equal(await choose(await linkByEmail('owner@oykloom.test'), 'chosen by the owner'), 200);
    assert.deepEqual((await told()).map((n) => [n.staff_id, Boolean(n.signed_out_before)]), [[String(owner._id), true]]);
});

test('the script on the server tells of the new owner and of the old accounts it switches off', async () => {
    const old = await staff('admin@example.com', { role: 'super_admin' });
    await forget();
    assert.equal((await script('--email', 'me@oykloom.test', '--name', 'Me', '--write')).code, 0);
    const me = await Admin.findOne({ email: 'me@oykloom.test' }).lean();
    assert.deepEqual((await told()).map((n) => [n.staff_id, n.role, n.active]).sort(), [[String(old._id), 'super_admin', false], [String(me._id), 'super_admin', true]].sort());
});

test('at every start everybody is told of once more', async () => {
    const { tellOfEverybody } = await import('../services/admin/staffNews.js');
    const [a, b] = [await staff('a@oykloom.test'), await staff('b@oykloom.test', { active: false })];
    await forget();
    await tellOfEverybody();
    assert.deepEqual((await told()).map((n) => [n.staff_id, n.active]).sort(), [[String(a._id), true], [String(b._id), false]].sort());
});
