/**
 * Seller uploads (/v1/seller/media) against an in-memory MongoDB, stored on a temp folder.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/media-upload.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import express from 'express';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

const mediaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'oykloom-media-'));
process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
process.env.ALGOLIA_APP_ID = ''; // never the real search index, whatever .env says
process.env.MEDIA_STORAGE = 'local';
process.env.MEDIA_DIR = mediaDir;
process.env.MEDIA_PUBLIC_URL = 'https://api.example.test/media';

const { default: mediaRoutes, MAX_BYTES } = await import('../modules/seller/routes/mediaRoutes.js');
const { default: User } = await import('../models/users/user.js');

let mongo, server, base, token;

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(64, 3)]);

async function upload({ bytes, name = 'photo.png', type = 'image/png', folder, auth = true } = {}) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type }), name);
    const qs = folder ? `?folder=${encodeURIComponent(folder)}` : '';
    const res = await fetch(`${base}/v1/seller/media${qs}`, {
        method: 'POST',
        headers: auth ? { authorization: `Bearer ${token}` } : {},
        body: form,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}

async function storedFiles() {
    const out = [];
    async function walk(dir) {
        for (const e of await fs.readdir(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) await walk(p); else out.push(path.relative(mediaDir, p));
        }
    }
    await walk(mediaDir);
    return out.sort();
}

const fileOf = (url) => path.join(mediaDir, decodeURIComponent(new URL(url).pathname.replace(/^\/media\//, '')));

before(async () => {
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    const seller = await User.create({ phone: '9990002222', name: 'Mira', status: 'active' });
    token = jwt.sign({ id: seller._id }, process.env.JWT_SECRET, { expiresIn: '1d' });

    const app = express();
    app.use(express.json());
    app.use('/v1/seller/media', mediaRoutes);
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
    server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
    await fs.rm(mediaDir, { recursive: true, force: true });
});

test('needs a signed-in seller', async () => {
    const r = await upload({ bytes: PNG, auth: false });
    assert.equal(r.status, 401);
    assert.deepEqual(await storedFiles(), []);
});

test('stores a photo and answers its public link', async () => {
    const r = await upload({ bytes: PNG });
    assert.equal(r.status, 201);
    assert.equal(r.body.success, true);
    assert.match(r.body.url, /^https:\/\/api\.example\.test\/media\/products\/\d+_[0-9a-f]{12}\.png$/);
    assert.deepEqual(await fs.readFile(fileOf(r.body.url)), PNG);

    const v = await upload({ bytes: JPG, name: 'red.jpeg', type: 'image/jpeg', folder: 'variations' });
    assert.equal(v.status, 201);
    assert.match(v.body.url, /\/media\/variations\/\d+_[0-9a-f]{12}\.jpg$/);
});

test('the stored name and type come from the file itself, never the seller', async () => {
    const before = await storedFiles();
    const html = Buffer.from('<html><body><script>alert(1)</script></body></html>');
    const fake = await upload({ bytes: html, name: 'evil.html', type: 'image/png' });
    assert.equal(fake.status, 400);
    assert.equal(fake.body.message, 'Use a JPG, PNG or WebP photo');
    assert.deepEqual(await storedFiles(), before);

    const odd = await upload({ bytes: PNG, name: '../../../etc/passwd.html', type: 'text/html' });
    assert.equal(odd.status, 201);
    assert.match(odd.body.url, /\/media\/products\/\d+_[0-9a-f]{12}\.png$/);
});

test('documents take a PDF; product photos do not', async () => {
    const doc = await upload({ bytes: PDF, name: 'brand-letter.pdf', type: 'application/pdf', folder: 'documents' });
    assert.equal(doc.status, 201);
    assert.match(doc.body.url, /\/media\/documents\/\d+_[0-9a-f]{12}\.pdf$/);

    const photo = await upload({ bytes: PDF, name: 'brand-letter.pdf', type: 'application/pdf', folder: 'products' });
    assert.equal(photo.status, 400);
    assert.equal(photo.body.message, 'Use a JPG, PNG or WebP photo');
});

test('refuses unknown folders and files over 5 MB', async () => {
    const before = await storedFiles();
    const folder = await upload({ bytes: PNG, folder: '../secrets' });
    assert.equal(folder.status, 400);
    assert.equal(folder.body.message, 'Unknown upload folder');

    const big = await upload({ bytes: Buffer.concat([PNG, Buffer.alloc(MAX_BYTES)]) });
    assert.equal(big.status, 413);
    assert.equal(big.body.message, 'Files must be 5 MB or smaller');
    assert.deepEqual(await storedFiles(), before);
});
