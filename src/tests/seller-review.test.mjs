/**
 * Automatic seller approval and the sign-up steps behind it, against an
 * in-memory MongoDB. No network: the address lookup is a stub.
 * Run: cd services/seller-service && MONGOMS_VERSION=7.0.14 node --test src/tests/seller-review.test.mjs
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import express from 'express';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';

const here = path.dirname(fileURLToPath(import.meta.url));
const requireE2e = createRequire(path.resolve(here, '../../../../tests/e2e/package.json'));
const { MongoMemoryServer } = requireE2e('mongodb-memory-server');

process.env.JWT_SECRET = 'test-secret-only-for-this-test';
process.env.NODE_ENV = 'test';
delete process.env.GOOGLE_MAPS_API_KEY;

const { _setPlacesTransport } = await import('@oykloom/events/places');
const ids = await import('../services/sellers/indiaIds.js');
const review = await import('../services/sellers/sellerReview.js');
const { saveReviewSettings, reviewSettings } = await import('../services/settings/reviewSettings.js');
const { orderPlaces } = await import('../events/orderEvents.js');
const { default: User } = await import('../models/users/user.js');
const { default: Business } = await import('../models/users/sellerBusinessDetails.js');
const { default: Bank } = await import('../models/users/sellerBankDetails.js');
const { default: SellerReview } = await import('../models/users/sellerReview.js');
const { default: Zone } = await import('../models/admin/ServiceableZone.js');
const { default: userRoutes } = await import('../modules/seller/routes/userRoutes.js');
const { default: accountRoutes } = await import('../modules/seller/routes/accountRoutes.js');

const quiet = { log() {}, warn() {} };
const realLog = console.log;
let mongo, server, base;
let phone = 9000000000;

// Jaipur for every lookup, named the way OpenStreetMap names it.
const jaipur = { city: 'Jaipur Municipal Corporation', suburb: 'Nirman Nagar', road: 'Ajmer Road', state: 'Rajasthan', postcode: '302024' };
_setPlacesTransport(async (url) => {
    const body = url.includes('/reverse') ? { address: jaipur } : [{ lat: '26.8919', lon: '75.7352', address: jaipur }];
    return new Response(JSON.stringify(body), { status: 200 });
});

const tokenOf = (id) => jwt.sign({ id: String(id) }, process.env.JWT_SECRET);
const call = async (id, method, url, body) => {
    const res = await fetch(`${base}${url}`, {
        method,
        headers: { 'content-type': 'application/json', ...(id ? { authorization: `Bearer ${tokenOf(id)}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, ...(await res.json()) };
};
const gstin = (first14) => first14 + ids.gstinCheckChar(first14);
const nextPhone = () => String(phone += 1);
const newSeller = async () => (await User.create({ phone: nextPhone() }))._id;

const steps = {
    register: { name: 'Kartik Sharma', email: 'k@example.com', password: 'longpassword1' },
    business: { business_name: 'Sharma Textiles', business_address: '12 Ajmer Road, Nirman Nagar, Jaipur', pincode: '302024', documents: { pan: 'abcpe1234f' }, latitude: 26.8919, longitude: 75.7352 },
    bank: { account_holder_name: 'KARTIK SHARMA', account_number: '50100234567890', ifsc_code: 'hdfc0001234', radius_km: 25 },
};
/** A seller through all three sign-up steps; changes override a step's fields. */
async function signUp(n, { register = {}, business = {}, bank = {} } = {}) {
    const id = await newSeller();
    await call(id, 'POST', '/user/register', { ...steps.register, email: `s${n}@example.com`, ...register });
    const b = await call(id, 'POST', '/user/business-data', { ...steps.business, documents: { pan: `ABCPE${1000 + n}F` }, ...business });
    const last = await call(id, 'POST', '/user/add-bank-details', { ...steps.bank, account_number: `501002345${10000 + n}`, ...bank });
    return { id, business: b, last, user: await User.findById(id).lean(), review: await SellerReview.findOne({ seller_id: id }).lean() };
}

before(async () => {
    console.log = () => {}; // the auth middleware logs every token check
    mongo = await MongoMemoryServer.create();
    await mongoose.connect(mongo.getUri());
    await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
    const app = express();
    app.use(express.json());
    app.use('/user', userRoutes);
    app.use('/accounts', accountRoutes);
    await new Promise((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
    console.log = realLog;
    _setPlacesTransport(null);
    server?.close();
    await mongoose.disconnect();
    await mongo?.stop();
});

test('ids: GSTIN check character, PAN, IFSC, pincode states, names', () => {
    assert.equal(ids.gstinProblem('27AAPFU0939F1ZV'), null);
    assert.match(ids.gstinProblem('27AAPFU0939F1ZX'), /typing mistake/);
    assert.match(ids.gstinProblem('45AAPFU0939F1ZV'), /isn’t a state code/);
    assert.equal(ids.panProblem('abcpe1234f'), null);
    assert.match(ids.panProblem('ABCDE1234F'), /doesn’t look right/, 'the 4th letter says who holds the PAN');
    assert.match(ids.ifscProblem('HDFC1001234'), /11 characters/);
    assert.match(ids.accountProblem('000000000000'), /doesn’t look right/);
    assert.deepEqual(ids.statesForPincode('302024'), ['08']);
    assert.deepEqual(ids.statesForPincode('110001'), ['07']);
    assert.equal(ids.statesForPincode('290001'), null);
    assert.ok(ids.namesOverlap('K SHARMA', 'Kartik Sharma'));
    assert.ok(!ids.namesOverlap('Ravi Traders', 'Mohan Traders'));
});

test('sign-up: every step answers what is still missing; complete and clean is approved by itself', async () => {
    const id = await newSeller();
    const one = await call(id, 'POST', '/user/register', steps.register);
    assert.equal(one.status, 201);
    assert.equal(one.data.review.state, 'details');
    assert.equal(one.data.review.next_step, 'business');
    const saved = await User.findById(id).select('+password').lean();
    assert.match(saved.password, /^\$argon2id\$/, 'the password is stored hashed');
    assert.equal(saved.status, 'pending');

    const two = await call(id, 'POST', '/user/business-data', steps.business);
    assert.equal(two.status, 200);
    assert.equal(two.data.review.next_step, 'bank');
    assert.equal(two.data.businessDetails.documents.pan, 'ABCPE1234F');

    const three = await call(id, 'POST', '/user/add-bank-details', steps.bank);
    assert.equal(three.data.review.state, 'approved');
    const user = await User.findById(id).lean();
    assert.equal(user.status, 'active');
    assert.equal(user.profile_complete, true);
    assert.equal((await Zone.findOne({ seller_id: id }).lean()).status, 'active');
    assert.equal((await Zone.findOne({ seller_id: id }).lean()).radius, 25000);

    // Sending a step again corrects it instead of adding a second copy.
    await call(id, 'POST', '/user/business-data', { ...steps.business, business_name: 'Sharma Textiles Jaipur' });
    await call(id, 'POST', '/user/add-bank-details', { ...steps.bank, account_holder_name: 'K SHARMA' });
    assert.equal(await Business.countDocuments({ seller_id: id }), 1);
    assert.equal(await Bank.countDocuments({ seller_id: id }), 1);
    assert.equal((await User.findById(id).lean()).status, 'active', 'an approved seller stays approved');
});

test('sign-up needs a login and can’t touch another account', async () => {
    const victim = await newSeller();
    const { phone: victimPhone } = await User.findById(victim).lean();
    assert.equal((await call(null, 'POST', '/user/register', { ...steps.register, phone: victimPhone })).status, 401);
    const me = await newSeller();
    await call(me, 'POST', '/user/register', { name: 'Someone', email: 'someone@example.com', password: 'longpassword1', phone: victimPhone });
    assert.equal((await User.findById(victim).lean()).name, undefined);
    const again = await call(victim, 'POST', '/user/register', { name: 'Victim', email: 'someone@example.com', password: 'longpassword1' });
    assert.equal(again.status, 409, 'one email, one seller account');
});

test('held for details: the seller sees exactly what to correct, and correcting it approves the account', async () => {
    const s = await signUp(1, { business: { documents: { tax_id: gstin('07ABCPE9001F1Z') } } });
    assert.equal(s.last.data.review.state, 'details');
    assert.equal(s.user.status, 'pending');
    assert.deepEqual(s.review.reasons.map((r) => r.code), ['gstin_state']);
    assert.match(s.review.reasons[0].text, /registered in Delhi, but pincode 302024 is in Rajasthan/);
    const fixed = await call(s.id, 'POST', '/user/business-data', { ...steps.business, documents: { tax_id: gstin('08ABCPE9001F1Z') } });
    assert.equal(fixed.data.review.state, 'approved');

    const bad = await call(await newSeller(), 'POST', '/user/business-data', { ...steps.business, documents: { tax_id: '08ABCPE9001F1Z0' } });
    assert.equal(bad.status, 400);
    assert.match(bad.message, /typing mistake/);
});

test('the shop’s pin is exact only when it was set on the spot, and stays so until it moves', async () => {
    const s = await signUp(30);
    const source = async () => (await Business.findOne({ seller_id: s.id }).lean()).location_source;
    const exact = async () => (await orderPlaces({ _id: new mongoose.Types.ObjectId(), seller_id: s.id })).shop.exact;
    assert.deepEqual([await source(), await exact()], ['seller', false]);
    const at = { latitude: 26.9, longitude: 75.74 };
    assert.equal((await call(s.id, 'PUT', '/accounts/delivery-area', { ...at, radius_km: 20, exact: true })).status, 200);
    assert.deepEqual([await source(), await exact()], ['exact', true]);
    await call(s.id, 'PUT', '/accounts/delivery-area', { ...at, radius_km: 30 });
    assert.equal(await exact(), true, 'only the radius changed');
    const area = (await call(s.id, 'GET', '/accounts/delivery-area')).data;
    assert.equal(area.store.exact, true, 'the panel knows whether to ask for the exact spot');
    await call(s.id, 'PUT', '/accounts/delivery-area', { latitude: 26.95, longitude: 75.74 });
    assert.equal(await exact(), false, 'moved by an app that doesn’t say how');
});

test('no GPS: the store’s point comes from the address; city names are cleaned', async () => {
    const s = await signUp(2, { business: { latitude: undefined, longitude: undefined } });
    assert.equal(s.user.status, 'active');
    const b = await Business.findOne({ seller_id: s.id }).lean();
    assert.equal(b.location_source, 'address');
    assert.deepEqual(b.location.coordinates, [75.7352, 26.8919]);
    const place = await call(s.id, 'POST', '/accounts/place/reverse', { latitude: 26.8919, longitude: 75.7352 });
    assert.equal(place.data.address, 'Ajmer Road, Nirman Nagar, Jaipur, Rajasthan 302024');
    assert.equal(place.data.label, 'Nirman Nagar, Jaipur 302024');
    assert.equal(place.data.pincode_sure, true);
});

test('waits for staff: shared PAN or bank account, someone else’s bank account, Oykloom’s name', async () => {
    const first = await signUp(3);
    assert.equal(first.user.status, 'active');
    const twin = await signUp(4, { business: { documents: { pan: 'ABCPE1003F' } }, bank: { account_number: '50100234510003' } });
    assert.equal(twin.user.status, 'pending');
    assert.equal(twin.review.result, 'staff');
    assert.match(twin.review.flags.join(' '), /Same PAN as another seller: Sharma Textiles \(active\)/);
    assert.match(twin.review.flags.join(' '), /Same bank account/);
    assert.equal(twin.last.data.review.state, 'staff');
    assert.ok(!JSON.stringify(twin.last.data.review).includes('another seller'), 'the seller isn’t told about other accounts');

    const stranger = await signUp(5, { bank: { account_holder_name: 'RAMESH GUPTA' } });
    assert.match(stranger.review.flags[0], /in the name “RAMESH GUPTA”/);
    const copycat = await signUp(6, { business: { business_name: 'Oykloom Official Store' } });
    assert.match(copycat.review.flags[0], /Oykloom’s or Oyklane’s name/);
});

test('staff: ask for details, then look again; reject and suspend stay; approve opens the store', async () => {
    const s = await signUp(7, { bank: { account_holder_name: 'RAMESH GUPTA' } });
    await assert.rejects(review.decideSeller(s.id, 'ask', { note: '' }), /Write what/);
    await review.decideSeller(s.id, 'ask', { note: 'Add a bank account in your own name.', logger: quiet });
    let seen = await call(s.id, 'GET', '/accounts/review');
    assert.equal(seen.data.review.state, 'details');
    assert.deepEqual(seen.data.review.reasons.map((r) => r.text), ['Add a bank account in your own name.']);

    // Answering brings it back to staff, even though every check now passes.
    const bank = (await Bank.findOne({ seller_id: s.id }).lean())._id;
    await call(s.id, 'DELETE', `/accounts/bank-details/${bank}`);
    const added = await call(s.id, 'POST', '/accounts/bank-details', { ...steps.bank, account_number: '50100999900001' });
    assert.equal(added.review.state, 'staff');
    assert.match((await SellerReview.findOne({ seller_id: s.id }).lean()).flags[0], /Updated after staff asked/);

    await review.decideSeller(s.id, 'approve', { logger: quiet });
    assert.equal((await User.findById(s.id).lean()).status, 'active');

    await review.decideSeller(s.id, 'suspend', { note: 'Too many late orders.', logger: quiet });
    assert.equal((await Zone.findOne({ seller_id: s.id }).lean()).status, 'suspended');
    await call(s.id, 'PUT', '/accounts/personal-details', { name: 'Kartik Sharma', email: 's7b@example.com' });
    seen = await call(s.id, 'GET', '/accounts/review');
    assert.equal(seen.data.status, 'suspended', 'the automatic check never lifts a staff decision');
    assert.equal(seen.data.review.message, 'Too many late orders.');
});

test('settings: automatic approval off sends clean sellers to staff; old sign-ups are picked up by the sweep', async () => {
    assert.ok((await saveReviewSettings({ listing_review_minutes: -1 })).errors);
    await saveReviewSettings({ seller_auto_approve: false });
    const s = await signUp(8);
    assert.equal(s.user.status, 'pending');
    assert.match(s.review.flags[0], /Automatic approval is off/);
    await saveReviewSettings({ seller_auto_approve: true });
    assert.equal((await reviewSettings({ fresh: true })).seller_auto_approve, true);

    // An account from before this: status "in-review", no check yet.
    const old = await signUp(9, { bank: { account_number: '' } });
    await User.collection.updateOne({ _id: old.id }, { $set: { status: 'in-review' } });
    await Bank.create({ seller_id: old.id, account_holder_name: 'Kartik Sharma', account_number: '50100777700001', ifsc_code: 'HDFC0001234' });
    await SellerReview.deleteMany({ seller_id: { $in: [old.id, s.id] } });
    assert.ok(await review.reviewSellersDue({ logger: quiet }) >= 2);
    assert.equal((await User.findById(old.id).lean()).status, 'active');
    assert.equal((await User.findById(s.id).lean()).status, 'active');
});

test('a bank account and a pickup address saved by several taps are there once', async () => {
    const id = await signUp(77);
    const seller = id?.id || id;
    const before = await Bank.countDocuments({ seller_id: seller });
    const account = { bank_name: 'HDFC Bank', account_number: '50100999888777', account_holder_name: 'KARTIK SHARMA', branch_name: 'MI Road', ifsc_code: 'HDFC0001234', is_primary: true };
    const taps = await Promise.all([1, 2, 3].map(() => call(seller, 'POST', '/accounts/bank-details', account)));
    assert.ok(taps.every((r) => r.status < 300), taps.map((r) => `${r.status} ${r.message}`).join());
    assert.equal(await Bank.countDocuments({ seller_id: seller }), before + 1);
    assert.equal(await Bank.countDocuments({ seller_id: seller, is_primary: true }), 1, 'one account gets the payouts');

    const Warehouse = mongoose.models.Warehouse; // the one accountController.js writes
    const had = await Warehouse.countDocuments({ seller_id: seller });
    const shed = { address: 'Plot 7, Sitapura, Jaipur', pincode: '302022', contact_person: 'Ravi', contact_number: '9811122233' };
    await Promise.all([1, 2, 3].map(() => call(seller, 'POST', '/accounts/warehouse', shed)));
    assert.equal(await Warehouse.countDocuments({ seller_id: seller }), had + 1);
});
