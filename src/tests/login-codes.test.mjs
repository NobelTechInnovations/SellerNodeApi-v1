/**
 * Too many login codes for a number: the seller reads why.
 * Run: node --test src/tests/login-codes.test.mjs
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { NODE_ENV: 'test', REDIS_URL: '', JWT_SECRET: 'test-secret-seller', ADMIN_JWT_SECRET: 'test-secret-staff' });
const { otpGenrate: requestOtp } = await import('../modules/seller/controllers/userController.js');
const ask = (phone) => new Promise((done) => {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { done({ status: this.code, message: body.message }); } };
    requestOtp({ body: { phone } }, res);
});

test('too many codes for a number, or a wrong number: the seller reads why', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    for (let i = 0; i < 5; i += 1) { assert.equal((await ask('9810000001')).status, 200); mock.timers.tick(60_000); }
    assert.deepEqual(await ask('9810000001'), { status: 429, message: 'Too many codes for this number. Please try again in an hour.' });
    assert.deepEqual(await ask('98100'), { status: 400, message: 'Enter a valid phone number' });
});

test('no way to send codes is set up: it says so', async () => {
    process.env.NODE_ENV = 'production';
    assert.deepEqual(await ask('9810000002'), { status: 503, message: 'Login codes can’t be sent right now. Please try again in a little while.' });
    process.env.NODE_ENV = 'test';
});
