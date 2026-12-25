/**
 * Staff's list of buyers (Admin ▸ Buyers) when a buyer deletes their account (24 Dec 2026): nothing personal is left
 * with staff, and the account can't be blocked or unblocked.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/buyer-accounts.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');
const mongo = await MongoMemoryServer.create();
Object.assign(process.env, { JWT_SECRET: 'test-secret-only-for-this-test', KAFKA_BROKERS: '127.0.0.1:1' });
const { storeBuyerAccount } = await import('../events/customerEvents.js');
const buyers = await import('../modules/admin/controllers/buyerAdminController.js');
before(() => mongoose.connect(mongo.getUri('buyer_accounts')));
after(async () => { await mongoose.disconnect(); await mongo.stop(); });

const ASHA = '65f000000000000000000001';
const RAVI = '65f000000000000000000002';
const at = (min) => new Date(Date.UTC(2026, 11, 24, 10, min)).toISOString();
const news = (id, min, over) => storeBuyerAccount({ data: { customer_id: id, phone: '9000000001', name: 'Asha Rao', email: 'asha@test.local', account_status: 'good', created_at: at(0), updated_at: at(min), ...over } });
const gone = { phone: null, name: null, email: null, account_status: 'deleted' };
/** Calls an admin handler → { status, message, data } */
async function ask(handler, { id, query = {}, body = {} } = {}) {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return res; }, json(j) { Object.assign(out, { message: j.message, data: j.data }); return res; } };
    await handler({ params: { id }, query, body, admin: { _id: new mongoose.Types.ObjectId(), name: 'Meera' } }, res);
    return out;
}

test('a deleted account: name, number and email go everywhere staff see them', async () => {
    const db = (n) => mongoose.connection.db.collection(n);
    await news(ASHA, 1);
    await news(RAVI, 1, { phone: '9000000002', name: 'Ravi' });
    await db('support_inbox').insertMany([
        { _id: 'buyer:c1', app: 'buyer', user: { id: ASHA, name: 'Asha Rao', phone: '9000000001' }, status: 'waiting' },
        { _id: 'buyer:c2', app: 'buyer', user: { id: RAVI, name: 'Ravi', phone: '9000000002' }, status: 'waiting' },
    ]);
    await db('complaints').insertMany([
        { reference: 'C1', customer_id: ASHA, customer_name: 'Asha Rao', customer_phone: '9000000001', order_number: 'O-1' },
        { reference: 'C2', customer_id: RAVI, customer_name: 'Ravi', customer_phone: '9000000002' },
    ]);
    await news(ASHA, 5, gone);

    const list = (await ask(buyers.listBuyers)).data;
    assert.deepEqual(list.buyers.map((b) => [b.id, b.status, b.name, b.phone, b.email]).sort(), [[ASHA, 'deleted', null, null, null], [RAVI, 'active', 'Ravi', '9000000002', 'asha@test.local']]);
    assert.deepEqual([list.counts.all, list.counts.active, list.counts.deleted], [2, 1, 1]);
    assert.deepEqual((await ask(buyers.listBuyers, { query: { status: 'deleted' } })).data.buyers.map((b) => b.id), [ASHA]);
    assert.deepEqual((await ask(buyers.listBuyers, { query: { status: 'active' } })).data.buyers.map((b) => b.id), [RAVI]);

    const chats = await db('support_inbox').find().sort({ _id: 1 }).toArray();
    assert.deepEqual(chats.map((c) => [c.user.name, c.user.phone, c.status]), [['Deleted account', '', 'closed'], ['Ravi', '9000000002', 'waiting']]);
    const complaints = await db('complaints').find().sort({ reference: 1 }).toArray();
    assert.deepEqual(complaints.map((c) => [c.customer_name, c.customer_phone, c.order_number ?? null]), [['Deleted account', null, 'O-1'], ['Ravi', '9000000002', null]]);

    await news(ASHA, 3);
    assert.equal((await ask(buyers.listBuyers, { query: { status: 'deleted' } })).data.buyers.length, 1, 'older news arrives late');
});

test('a deleted account can’t be blocked or unblocked', async () => {
    for (const [handler, body] of [[buyers.blockBuyer, { reason: 'Refuses orders' }], [buyers.unblockBuyer, {}]]) {
        const r = await ask(handler, { id: ASHA, body });
        assert.equal(r.status, 409);
        assert.match(r.message, /deleted/);
    }
    assert.equal((await ask(buyers.blockBuyer, { id: RAVI, body: { reason: 'Refuses orders' } })).status, 200);
});
