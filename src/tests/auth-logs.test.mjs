/**
 * Sign-in checks never write a sign-in token, an account id or a phone number to the logs.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/auth-logs.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import util from 'node:util';
import { createRequire } from 'node:module';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const mongo = await MongoMemoryServer.create();
process.env.JWT_SECRET = 'test-secret-only-for-this-test';

const { default: auth } = await import('../middleware/auth.js');
const { default: User } = await import('../models/users/user.js');

const PHONE = '9876501234';
let account;
before(async () => {
    await mongoose.connect(mongo.getUri('auth_logs'));
    account = await User.create({ name: 'Test Seller', phone: PHONE, email: 'a@b.test', password: 'x1y2z3w4' });
});
after(async () => {
    await mongoose.disconnect();
    await mongo.stop();
});

/** Runs the sign-in check once. → { status, passed, logs } */
async function signIn(token) {
    const logs = [];
    const real = {};
    for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
        real[k] = console[k];
        console[k] = (...a) => logs.push(util.format(...a));
    }
    let status = 200;
    let passed = false;
    const res = { status(s) { status = s; return this; }, json() { return this; } };
    try {
        await auth({ header: (h) => (h === 'Authorization' ? `Bearer ${token}` : undefined) }, res, () => { passed = true; });
    } finally {
        Object.assign(console, real);
    }
    return { status, passed, logs: logs.join('\n') };
}

const sign = (claims, opts) => jwt.sign(claims, process.env.JWT_SECRET, opts);
function assertNothingPrivate(logs, token, ...secrets) {
    for (const part of token.split('.')) assert.ok(!logs.includes(part.slice(0, 8)), `a piece of the token is in the logs: ${logs}`);
    for (const s of secrets) assert.ok(!logs.includes(String(s)), `private details are in the logs: ${logs}`);
}

test('a good sign-in passes and leaves no trace of who it was', async () => {
    const token = sign({ id: String(account._id), phone: PHONE });
    const r = await signIn(token);
    assert.equal(r.passed, true);
    assertNothingPrivate(r.logs, token, account._id, PHONE);
});

test('a forged or expired token is refused without writing any of it down', async () => {
    const forged = jwt.sign({ id: String(account._id), phone: PHONE }, 'someone-elses-secret');
    const expired = sign({ id: String(account._id), phone: PHONE }, { expiresIn: -10 });
    for (const token of [forged, expired]) {
        const r = await signIn(token);
        assert.equal(r.status, 401);
        assert.equal(r.passed, false);
        assertNothingPrivate(r.logs, token, account._id, PHONE);
    }
});

test('a token of a deleted account is refused without naming it', async () => {
    const gone = new mongoose.Types.ObjectId();
    const token = sign({ id: String(gone), phone: PHONE });
    const r = await signIn(token);
    assert.equal(r.status, 401);
    assertNothingPrivate(r.logs, token, gone, PHONE);
});
