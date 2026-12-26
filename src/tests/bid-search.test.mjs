/**
 * What a bid costs is guessed from how often a word was searched: the word itself, whatever signs it is made of.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/bid-search.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
Object.assign(process.env, { NODE_ENV: 'test', KAFKA_BROKERS: '127.0.0.1:1' });
const { default: bidding } = await import('../services/insights/biddingService.js');
const { default: UserEvent } = await import('../models/events/userEvent.js');

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('bids'));
    await UserEvent.collection.insertMany(['basmati rice', 'rice', 'c++ book'].map((search_query) => ({ event_type: 'search', search_query, created_at: new Date() })));
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });

const searched = async (word) => (await bidding.suggestBid(word)).search_volume_30d;

test('a word is counted as it is written, not as a pattern', async () => {
    assert.equal(await searched('Rice'), 2);
    assert.equal(await searched('.*'), 0);
    assert.equal(await searched('c++'), 1);
});
