/**
 * "Continue with Google" for sellers: a new Google account is linked after the phone's code,
 * then signs straight in; a number keeps its one Google account.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/google-sign-in.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const { MongoMemoryServer } = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'))('mongodb-memory-server');

let who = { sub: 's-1', email: 'shop@example.com', name: 'Meena Stores' };
let tokenAnswer = null;
const google = http.createServer((req, res) => {
    if (tokenAnswer) {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify(tokenAnswer));
    }
    const c = { iss: 'https://accounts.google.com', aud: 'cid', sub: who.sub, email: who.email, email_verified: true, name: who.name, exp: Math.floor(Date.now() / 1000) + 600 };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(c)).toString('base64url')}.y` }));
});
await new Promise((r) => google.listen(0, r));
Object.assign(process.env, {
    NODE_ENV: 'test',
    JWT_SECRET: 'seller-test-secret',
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'shh',
    GOOGLE_TOKEN_URL: `http://127.0.0.1:${google.address().port}/token`,
    PUBLIC_API_URL: 'https://api.example.test',
    SELLER_PANEL_URL: 'https://seller.example.test',
    OTP_IN_RESPONSE: 'true',
    SETTINGS_SECRET: 'a-long-random-settings-secret-for-tests-only',
});
delete process.env.REDIS_URL;
const users = await import('../modules/seller/controllers/userController.js');
const User = (await import('../models/users/user.js')).default;
const settings = await import('../services/settings/platformSettings.js');

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
    await User.init();
});
after(async () => {
    google.close();
    await mongoose.disconnect();
    await mongod.stop();
});

/** Calls one handler the way Express would. → { status, body } */
async function call(handler, body = {}, query = {}) {
    let out = { status: 200 };
    const res = {
        status(s) { out.status = s; return this; },
        json(b) { out.body = b; return this; },
        type() { return this; },
        send(b) { out.body = b; return this; },
        redirect(s, to) { out = { status: s, to }; return this; },
    };
    await handler({ body, query }, res);
    return out;
}

async function continueWithGoogle(target = 'web') {
    const start = await call(users.googleStart, { target });
    const { url, ticket } = start.body.data;
    const back = await call(users.googleCallback, {}, { state: new URL(url).searchParams.get('state'), code: 'from-google' });
    assert.equal(back.status, 303);
    assert.ok(back.to.startsWith(target === 'web' ? 'https://seller.example.test/auth/google?code=' : 'oykloom-seller://auth?code='), back.to);
    return call(users.googleFinish, { code: new URL(back.to.replace('oykloom-seller://', 'https://x/')).searchParams.get('code'), ticket });
}

test('a seller links Google with the phone’s code, then Google alone signs in (panel and app)', async () => {
    const first = await continueWithGoogle('web');
    assert.equal(first.body.data.needsPhone, true);
    const code = (await call(users.otpGenrate, { phone: '9876511111' })).body.data.otp;
    const signed = await call(users.verifyOtp, { phone: '9876511111', otp: code, google: first.body.data.link });
    assert.ok(signed.body.data.token);
    const u = await User.findOne({ phone: '9876511111' });
    assert.equal(u.google.sub, 's-1');
    assert.equal(u.email, 'shop@example.com');

    const again = await continueWithGoogle('app');
    assert.equal(again.status, 201);
    assert.equal(again.body.data.user.phone, '9876511111');
    assert.ok(again.body.data.token);
});

test('another Google account can’t take a linked number; a forged link is refused before the code is used', async () => {
    who = { sub: 's-2', email: 'other@example.com', name: 'Other' };
    const other = await continueWithGoogle('web');
    const code = (await call(users.otpGenrate, { phone: '9876511111' })).body.data.otp;
    assert.equal((await call(users.verifyOtp, { phone: '9876511111', otp: code, google: 'forged.link' })).status, 400);
    const refused = await call(users.verifyOtp, { phone: '9876511111', otp: code, google: other.body.data.link });
    assert.equal(refused.status, 409);
    assert.equal((await User.findOne({ phone: '9876511111' })).google.sub, 's-1');
});

test('Admin ▸ Keys checks the Google sign-in keys and lists the addresses to register', async () => {
    await settings.saveIntegration('google_signin', { client_id: 'cid.apps.googleusercontent.com', client_secret: 'shh' });
    tokenAnswer = { error: 'invalid_grant' };
    const good = await settings.testIntegration('google_signin');
    assert.equal(good.ok, true);
    assert.match(good.detail, /https:\/\/api\.example\.test\/v1\/seller\/user\/google\/callback/);
    tokenAnswer = { error: 'invalid_client' };
    assert.equal((await settings.testIntegration('google_signin')).ok, false);
    tokenAnswer = null;
});
