/**
 * Admin ▸ Refunds: the staff copy of buyers' refunds, and paying one by hand.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/refunds.test.mjs
 * (mongodb-memory-server comes from tests/e2e/node_modules.)
 */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

const { MongoMemoryServer } = createRequire(new URL('../../../../tests/e2e/package.json', import.meta.url))('mongodb-memory-server');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.KAFKA_BROKERS = '127.0.0.1:1'; // events stay in the outbox here

const { storeRefund } = await import('../events/refundEvents.js');
const { listRefunds, decideRefund } = await import('../modules/admin/controllers/refundController.js');
const { default: refundRoutes } = await import('../modules/admin/routes/refundRoutes.js');
const { default: Refund } = await import('../models/orders/refund.js');

let mongod;
before(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('refunds_admin'));
    await Refund.syncIndexes();
});
after(async () => { await mongoose.disconnect(); await mongod?.stop(); });
beforeEach(async () => {
    await Refund.deleteMany({});
    await mongoose.connection.db.collection('outbox_events').deleteMany({});
});

const T = Date.parse('2026-12-16T10:00:00Z');
const heard = (data, minute = 0) => storeRefund({
    type: 'refund.updated',
    data: {
        order_number: 'OK-1', key: 'return', reason: 'return', amount: 100, method: 'upi:me@bank', gateway: 'manual', status: 'initiated',
        customer_id: 'c1', customer_name: 'Ravi', order_amount: 320, initiated_at: new Date(T), expected_by: new Date(T + 5 * 86400e3), at: new Date(T + minute * 60e3), ...data,
    },
});
async function call(fn, { params = {}, query = {}, body = {}, admin = { _id: 'a1', name: 'Asha', role: 'admin' } } = {}) {
    let status = 200; let payload = null;
    const res = { status(s) { status = s; return this; }, json(b) { payload = b; return this; } };
    await fn({ params, query, body, admin }, res);
    return { status, body: payload };
}
const list = async (status) => (await call(listRefunds, { query: { status } })).body.data;
const idOf = async (n = 'OK-1') => String((await Refund.findOne({ order_number: n }).lean())._id);
const sent = async () => (await mongoose.connection.db.collection('outbox_events').find({ type: 'refund.decided' }).toArray()).map((d) => JSON.parse(d.payload).data);

test('staff see what they must do: cash refunds to pay and online ones PayU refused; the rest is on its way or done', async () => {
    await heard({});
    await heard({ order_number: 'OK-2', method: 'original', gateway: 'payu', status: 'failed', error: 'Refund not allowed', amount: 250 });
    await heard({ order_number: 'OK-3', method: 'original', gateway: 'payu', status: 'processing', request_id: 'r3' });
    await heard({ order_number: 'OK-4', method: 'original', gateway: 'payu', status: 'processing', request_id: null });
    await heard({ order_number: 'OK-5', status: 'processed', processed_at: new Date(T) });
    const todo = await list('todo');
    assert.deepEqual(todo.refunds.map((r) => r.order_number).sort(), ['OK-1', 'OK-2', 'OK-4']);
    assert.deepEqual([todo.summary.todo_count, todo.summary.todo_amount], [3, 450]);
    assert.equal(todo.refunds.find((r) => r.order_number === 'OK-1').upi, 'me@bank');
    assert.equal(todo.refunds.find((r) => r.order_number === 'OK-2').can_retry, true);
    assert.deepEqual((await list('sending')).refunds.map((r) => r.order_number), ['OK-3']);
    assert.deepEqual((await list('done')).refunds.map((r) => r.order_number), ['OK-5']);
});

test('money put back in the buyer\'s Oykloom balance is shown as that, never as PayU\'s or staff\'s to pay', async () => {
    await heard({ order_number: 'OK-6', key: 'cancellation', method: 'balance', gateway: 'balance', status: 'processed', amount: 100, token: 'RF1', processed_at: new Date(T) });
    await heard({ order_number: 'OK-6', key: 'cancellation:rest', method: 'original', gateway: 'payu', status: 'processing', request_id: 'r6', amount: 220, token: 'RF2' });
    await heard({ order_number: 'OK-7', key: 'cancellation', method: 'balance', gateway: 'balance', status: 'initiated', amount: 50, token: 'RF3' });
    const [back] = (await list('done')).refunds;
    assert.deepEqual([back.to_balance, back.online, back.payu, back.upi], [true, false, null, null]);
    const sending = (await list('sending')).refunds;
    const rest = sending.find((r) => r.order_number === 'OK-6');
    assert.deepEqual([rest.to_balance, rest.online, rest.payu.request_id], [false, true, 'r6']);
    const waiting = sending.find((r) => r.order_number === 'OK-7');
    assert.deepEqual([waiting.to_balance, waiting.online, waiting.can_pay, waiting.can_retry], [true, false, false, false]);
    assert.equal((await list('todo')).refunds.length, 0);
});

test('an event that comes twice or late changes nothing', async () => {
    await heard({ status: 'processed' }, 5);
    await heard({ status: 'processed' }, 5);
    await heard({ status: 'initiated' }, 0);
    const rows = await Refund.find().lean();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'processed');
});

test('two staff mark the same refund paid at the same moment: one goes through', async () => {
    await heard({});
    const id = await idOf();
    const pay = (name) => call(decideRefund, { params: { id }, body: { action: 'paid', reference: '412345678901' }, admin: { _id: name, name, role: 'admin' } });
    const answers = await Promise.all([pay('Asha'), pay('Vikram')]);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 409]);
    const events = await sent();
    assert.equal(events.length, 1);
    assert.equal(events[0].order_number, 'OK-1');
    assert.equal(events[0].key, 'return');
    assert.equal(events[0].reference, '412345678901');
    assert.equal((await list('todo')).refunds.length, 0, 'gone from the to-do list at once');
});

test('marking paid needs the bank reference; a refund PayU is sending cannot be paid by hand', async () => {
    await heard({});
    assert.equal((await call(decideRefund, { params: { id: await idOf() }, body: { action: 'paid', reference: ' ' } })).status, 400);
    await heard({ order_number: 'OK-3', method: 'original', gateway: 'payu', status: 'processing', request_id: 'r3' });
    assert.equal((await call(decideRefund, { params: { id: await idOf('OK-3') }, body: { action: 'paid', reference: '412345678901' } })).status, 409);
    assert.equal((await call(decideRefund, { params: { id: await idOf('OK-3') }, body: { action: 'retry' } })).status, 409);
    assert.equal((await call(decideRefund, { params: { id: await idOf() }, body: { action: 'retry' } })).status, 409, 'a cash refund has nothing to send again');
    assert.equal((await call(decideRefund, { params: { id: String(new mongoose.Types.ObjectId()) }, body: { action: 'paid', reference: '412345678901' } })).status, 404);
    assert.equal((await sent()).length, 0);
});

test('one bank reference pays one refund', async () => {
    await heard({});
    await heard({ order_number: 'OK-2' });
    const pay = async (n) => call(decideRefund, { params: { id: await idOf(n) }, body: { action: 'paid', reference: '412345678901' } });
    assert.equal((await pay('OK-1')).status, 200);
    const again = await pay('OK-2');
    assert.equal(again.status, 409);
    assert.match(again.body.message, /OK-1/);
});

test('sent again and refused again: it comes back to the to-do list', async () => {
    const online = { method: 'original', gateway: 'payu', error: 'Refund not allowed' };
    await heard({ ...online, status: 'failed' });
    assert.equal((await call(decideRefund, { params: { id: await idOf() }, body: { action: 'retry' } })).status, 200);
    assert.equal((await list('todo')).refunds.length, 0);
    await heard({ ...online, status: 'initiated', error: null }, 1);
    await heard({ ...online, status: 'failed' }, 2);
    assert.equal((await list('todo')).refunds.length, 1);
    assert.equal((await call(decideRefund, { params: { id: await idOf() }, body: { action: 'retry' } })).status, 200);
});

test('only owners and admins move money; support staff do not see refunds', () => {
    const layers = refundRoutes.stack.filter((l) => l.route).map((l) => ({ path: l.route.path, guard: l.route.stack[0].handle }));
    const allowed = (path, role) => {
        let ok = false;
        const res = { status() { return this; }, json() { return this; } };
        layers.find((l) => l.path === path).guard({ admin: { role } }, res, () => { ok = true; });
        return ok;
    };
    assert.deepEqual(['super_admin', 'admin', 'manager', 'support'].map((r) => allowed('/', r)), [true, true, true, false]);
    assert.deepEqual(['super_admin', 'admin', 'manager', 'support'].map((r) => allowed('/:id/decide', r)), [true, true, false, false]);
});
