/**
 * Settings ▸ Keys ▸ Firebase: the owner adds the key file, checks it, and every service gets it (sealed) again at each start.
 * Firebase is a stand-in here. Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/firebase-key.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const { MongoMemoryServer } = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'))('mongodb-memory-server');
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1', SETTINGS_SECRET: 'test-settings-secret-1234' });

const mongo = await MongoMemoryServer.create();
const settings = await import('../services/settings/platformSettings.js');
const { openSettings } = await import('@oykloom/events');

let google;
const asked = [];
let answer = { status: 200, body: { name: 'projects/oykloom-test/messages/1' } };
before(async () => {
    await mongoose.connect(mongo.getUri('firebase_key'));
    google = http.createServer((req, res) => {
        let body = '';
        req.on('data', (d) => { body += d; });
        req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            if (req.url === '/token') return res.end(JSON.stringify({ access_token: 'test-token', expires_in: 3600 }));
            asked.push({ url: req.url, body: JSON.parse(body) });
            res.statusCode = answer.status;
            return res.end(JSON.stringify(answer.body));
        });
    }).listen(0);
    await new Promise((r) => google.once('listening', r));
    const base = `http://127.0.0.1:${google.address().port}`;
    Object.assign(process.env, { GOOGLE_TOKEN_URL: `${base}/token`, FCM_URL: base });
});
after(async () => { google.close(); await mongoose.disconnect(); await mongo.stop(); });

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const file = (over = {}) => JSON.stringify({ type: 'service_account', project_id: 'oykloom-test', private_key_id: 'x', private_key: privateKey, client_email: 'push@oykloom-test.iam.gserviceaccount.com', client_id: '1', ...over });
const box = async () => (await settings.integrationsView()).sections.find((s) => s.id === 'firebase');
const sent = async () => (await mongoose.connection.db.collection('outbox_events').find({ type: 'settings.updated' }).sort({ created_at: 1 }).toArray()).map((e) => JSON.parse(e.payload).data);

test('the key file is saved sealed, shown only as its project, and checked with Firebase without a message to anyone', async () => {
    assert.equal((await box()).fields[0].json, true, 'the page shows a file button');
    await assert.rejects(settings.saveIntegration('firebase', { service_account: '{"project_info":{},"client":[]}' }), /google-services|service account/i);
    await settings.saveIntegration('firebase', { service_account: file() }, 'staff1');
    const shown = await box();
    assert.equal(shown.configured, true);
    assert.match(shown.values.service_account, /oykloom-test/);
    assert.ok(!JSON.stringify(shown).includes('PRIVATE KEY'));

    const ok = await settings.testIntegration('firebase');
    assert.equal(ok.ok, true, ok.detail);
    assert.equal(asked.at(-1).body.validate_only, true);
    answer = { status: 403, body: { error: { status: 'PERMISSION_DENIED', message: 'Firebase Cloud Messaging API has not been used in project 1 before or it is disabled.' } } };
    const off = await settings.testIntegration('firebase');
    assert.equal(off.ok, false);
    assert.match(off.detail, /switch that API on/);
});

test('at every start the saved settings go out once more, with the same version, so nobody saves them twice', async () => {
    const before1 = await sent();
    const saved = before1.at(-1);
    assert.equal(JSON.parse(openSettings(saved.sealed.firebase).service_account).project_id, 'oykloom-test');
    assert.equal(await settings.sendSavedSettings(), 1);
    const again = (await sent()).at(-1);
    assert.equal((await sent()).length, before1.length + 1);
    assert.deepEqual([again.section, again.version, again.sealed.firebase], ['integrations', saved.version, saved.sealed.firebase]);
});
