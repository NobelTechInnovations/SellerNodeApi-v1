/**
 * Admin ▸ Settings ▸ Fees: what staff save counts, and numbers that don't fit together are refused.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test --test-force-exit src/tests/fee-settings.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';
import { getPolicy } from '@oykloom/events';

const here = path.dirname(fileURLToPath(import.meta.url));
const { MongoMemoryServer } = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'))('mongodb-memory-server');
process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
process.env.KAFKA_BROKERS = '127.0.0.1:1';

const mongo = await MongoMemoryServer.create();
const settings = await import('../services/settings/platformSettings.js');
before(() => mongoose.connect(mongo.getUri('fees')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

test('the smallest Quick Order: ₹300 to start with, staff change it, and never so high that nobody can order', async () => {
    assert.equal((await settings.feeSettingsView()).values.quick_order_min, 300);
    assert.equal((await settings.saveFeeSettings({ quick_order_min: 400 }, 'staff-1')).values.quick_order_min, 400);
    assert.equal(getPolicy().quick.orderMin, 400);

    const refused = (input, key) => assert.rejects(settings.saveFeeSettings(input), (e) => e.status === 400 && /smallest Quick Order/i.test(e.message) && Boolean(e.errors[key]), JSON.stringify(input));
    await refused({ quick_order_min: 1000 }, 'quick_order_min');
    await refused({ quick_first_order_max: 400 }, 'quick_first_order_max'); // checked with the ₹400 saved before
    await refused({ quick_order_max: 350 }, 'quick_order_max');
    assert.deepEqual([getPolicy().quick.orderMin, getPolicy().quick.orderMax], [400, 2000], 'nothing of it was saved');

    assert.equal((await settings.saveFeeSettings({ quick_order_min: 0, quick_shop_fee: 59 })).values.quick_order_min, 0);
    assert.equal(getPolicy().quick.shopFee, 59);
});
