import crypto from 'crypto';
import mongoose from 'mongoose';
import { createLease, sleep } from '@oykloom/events';
import User from '../../models/users/user.js';
import SellerBusinessDetails from '../../models/users/sellerBusinessDetails.js';
import SellerBankDetails from '../../models/users/sellerBankDetails.js';
import SellerReview from '../../models/users/sellerReview.js';
import { getSellerZone, syncZoneStatus } from '../serviceableZoneService.js';
import { reviewSettings } from '../settings/reviewSettings.js';
import { emailConfigured, sendEmail } from '../messaging/email.js';
import {
    GST_STATES, accountProblem, cleanId, gstinProblem, ifscProblem, namesOverlap, panOfGstin, panProblem, pincodeProblem, statesForPincode,
} from './indiaIds.js';

/*
 * Automatic seller approval. A new seller used to wait for staff to press
 * Approve; now every save of their details (sign-up steps, profile, store
 * location) runs these checks:
 *
 *   1. Details: name, email, shop name and address, pincode, PAN or GSTIN,
 *      bank account, store location. Anything missing or mistyped holds the
 *      account and tells the seller exactly what to add (result "details").
 *   2. Doubts only a person can settle: the same PAN, GSTIN or bank account
 *      on another seller, a bank account in someone else's name, a shop name
 *      that looks like Oykloom itself. Those wait for staff (result "staff").
 *   3. Everything else is approved at once (status active), the delivery area
 *      opens, and the seller's waiting products go through their own review.
 *
 * These are format and cross checks, not KYC: nothing here proves who the
 * person is. Staff can approve, ask for details, reject or suspend at any
 * time, and the automatic check never overrides them. Admin ▸ Settings ▸
 * Review turns automatic approval off.
 */

/** Sign-up leaves 'pending'; accounts from before this had 'in-review'. */
export const WAITING_STATUSES = Object.freeze(['pending', 'in-review']);
const REFUSED = { rejected: 'not approved', suspended: 'suspended', banned: 'closed', inactive: 'switched off' };

const OWN_NAMES = /\b(oykloom|oyklane|oykshop)\b/i;

const validPoint = (c) => Array.isArray(c) && c.length === 2 && c.every((n) => Number.isFinite(Number(n)))
    && Math.abs(c[1]) <= 90 && Math.abs(c[0]) <= 180 && !(Number(c[0]) === 0 && Number(c[1]) === 0);

/** PAN and GSTIN from whichever field they were saved in (sign-up: documents.pan / tax_id; Admin ▸ Shops: business_identity_*). */
export function taxIdsOf(business) {
    const d = business?.documents && typeof business.documents === 'object' ? business.documents : {};
    const type = String(business?.business_identity_type || '').toLowerCase();
    const number = cleanId(business?.business_identity_number);
    let gstin = cleanId(d.tax_id || d.gstin || d.gst);
    let pan = cleanId(d.pan);
    let enrolment = '';
    if (number) {
        if (type.includes('enrol')) enrolment = number;
        else if (!gstin && (type.includes('gst') || number.length === 15)) gstin = number;
        else if (!pan && number.length === 10) pan = number;
    }
    return { gstin, pan: pan || (gstin.length === 15 ? panOfGstin(gstin) : ''), panGiven: Boolean(pan), enrolment };
}

async function loadSeller(sellerId) {
    const user = await User.findOne({ _id: sellerId, deleted_at: null }).lean();
    if (!user) return null;
    const [business, banks, zone] = await Promise.all([
        SellerBusinessDetails.findOne({ seller_id: sellerId }).sort({ updated_at: -1 }).lean(),
        SellerBankDetails.find({ seller_id: sellerId, deleted_at: null }).sort({ is_primary: -1, createdAt: -1 }).lean(),
        getSellerZone(sellerId),
    ]);
    return { user, business, bank: banks[0] || null, zone, ids: taxIdsOf(business) };
}

/** Everything the seller still has to add or correct, in sign-up order: [{ code, step, text }]. */
export function detailProblems({ user, business, bank, zone, ids }) {
    const out = [];
    const add = (code, step, text) => { if (text) out.push({ code, step, text }); };

    const name = String(user.name || '').trim();
    if (name.length < 2 || /^\d+$/.test(name)) add('name', 'personal', 'Add your full name.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(user.email || ''))) add('email', 'personal', 'Add your email address.');

    const started = Boolean(business?.business_name || business?.business_address || ids.pan || ids.gstin);
    if (!started) add('business', 'business', 'Add your shop’s name and address, and your PAN or GSTIN.');
    else {
        const shop = String(business?.business_name || '').trim();
        if (shop.length < 2) add('business_name', 'business', 'Add your shop or business name.');
        const address = String(business?.business_address || '').trim();
        if (!address) add('business_address', 'business', 'Add your shop or warehouse address.');
        else if (address.length < 12 || address.split(/[\s,]+/).filter(Boolean).length < 3) add('business_address', 'business', 'Write the full address: building, street, area and city.');
        const pinProblem = pincodeProblem(business?.pincode);
        add('pincode', 'business', pinProblem);

        if (ids.enrolment && !ids.gstin) {
            if (!/^[A-Z0-9]{8,20}$/.test(ids.enrolment)) add('tax_id', 'business', 'The GST enrolment number doesn’t look right. Check it.');
        } else if (ids.gstin) {
            const problem = gstinProblem(ids.gstin);
            add('gstin', 'business', problem);
            if (!problem) {
                if (ids.panGiven && ids.pan !== panOfGstin(ids.gstin)) add('pan', 'business', 'The PAN and the GSTIN belong to different people or companies. Enter both from the same business.');
                const states = statesForPincode(business?.pincode);
                const code = ids.gstin.slice(0, 2);
                if (states && !pinProblem && !states.includes(code)) {
                    add('gstin_state', 'business', `The GSTIN is registered in ${GST_STATES[code]}, but pincode ${business.pincode} is in ${GST_STATES[states[0]]}. Use the GSTIN of the state you send goods from, or correct the address.`);
                }
            }
        } else add('tax_id', 'business', panProblem(ids.pan));
    }

    if (!bank) add('bank', 'bank', 'Add the bank account your sales money should go to.');
    else {
        if (String(bank.account_holder_name || '').trim().length < 2) add('account_holder', 'bank', 'Add the account holder’s name.');
        add('account_number', 'bank', accountProblem(bank.account_number));
        add('ifsc', 'bank', ifscProblem(bank.ifsc_code));
    }

    // The business step also sets the map point, so it is only missing once that step is done.
    if (started && !validPoint(zone?.location?.coordinates) && !validPoint(business?.location?.coordinates)) {
        add('location', 'location', 'Set your shop’s location on the map, so buyers nearby can see your products.');
    }
    return out;
}

/** What only a person can judge. Empty for an ordinary seller. */
async function doubts({ user, business, bank, ids }) {
    const flags = [];
    const id = user._id;
    const describe = async (sellerId) => {
        const [u, b] = await Promise.all([
            User.findById(sellerId).select('name status phone').lean(),
            SellerBusinessDetails.findOne({ seller_id: sellerId }).select('business_name').lean(),
        ]);
        return u ? `${b?.business_name || u.name || u.phone} (${u.status})` : null;
    };
    const others = async (label, docs) => {
        const names = [];
        for (const sellerId of new Set(docs.map((d) => String(d.seller_id)))) {
            const text = await describe(sellerId);
            if (text) names.push(text);
        }
        if (names.length) flags.push(`Same ${label} as another seller: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.`);
    };

    if (ids.gstin || ids.pan) {
        const number = ids.gstin || ids.pan;
        const pan = ids.pan;
        const rows = await SellerBusinessDetails.find({
            seller_id: { $ne: id },
            $or: [
                { 'documents.tax_id': number }, { 'documents.gstin': number }, { business_identity_number: number },
                ...(pan ? [{ 'documents.pan': pan }, { business_identity_number: pan }, { 'documents.tax_id': new RegExp(`^\\d{2}${pan}`) }, { business_identity_number: new RegExp(`^\\d{2}${pan}`) }] : []),
            ],
        }).select('seller_id').limit(10).lean();
        if (rows.length) await others(ids.gstin ? 'GSTIN or PAN' : 'PAN', rows);
    }
    if (bank?.account_number) {
        const rows = await SellerBankDetails.find({ seller_id: { $ne: id }, deleted_at: null, account_number: String(bank.account_number).trim() }).select('seller_id').limit(10).lean();
        if (rows.length) await others('bank account', rows);
    }
    if (bank && !namesOverlap(bank.account_holder_name, user.name) && !namesOverlap(bank.account_holder_name, business?.business_name)) {
        flags.push(`The bank account is in the name “${bank.account_holder_name}”, but the seller is “${user.name}” of “${business?.business_name}”.`);
    }
    if (OWN_NAMES.test(`${business?.business_name || ''} ${user.name || ''}`)) flags.push('The shop name uses Oykloom’s or Oyklane’s name.');
    return flags;
}

/** A fingerprint of what was checked, so a staff decision stands until the seller changes something. */
function detailsHash({ user, business, bank, zone, ids }) {
    return crypto.createHash('sha256').update(JSON.stringify([
        user.name, user.email, business?.business_name, business?.business_address, business?.pincode, ids.gstin, ids.pan, ids.enrolment,
        bank?.account_holder_name, bank?.account_number, bank?.ifsc_code,
        zone?.location?.coordinates || business?.location?.coordinates || null,
    ])).digest('hex');
}

const PANEL = () => (process.env.SELLER_PANEL_URL || '').replace(/\/$/, '');

/** One email per new result; nothing is sent until an SMTP mailbox is set up. */
async function tellSeller(user, review, logger) {
    const key = `${review.result}:${(review.reasons || []).map((r) => r.code).join(',')}:${review.note || ''}`;
    if (review.told === key || !user.email || !emailConfigured()) return;
    const panel = PANEL();
    const link = panel ? `\n\n${panel}/store-manage` : '';
    const hello = `Hello ${user.name || ''},\n\n`.replace(' ,', ',');
    const mail = {
        approved: { subject: 'Your Oykloom seller account is approved', text: `${hello}Your account passed our checks. You can sell on Oykloom now; products you already added go live after their own check.${link}` },
        details: { subject: 'Oykloom needs a few more details', text: `${hello}Add these and your seller account is approved by itself:\n\n${(review.reasons || []).map((r) => `- ${r.text}`).join('\n')}${link}` },
        staff: { subject: 'We are checking your Oykloom seller account', text: `${hello}Thank you for the details. Oykloom’s team is looking at your account and will write to you. You can add products meanwhile.${link}` },
        refused: { subject: 'About your Oykloom seller account', text: `${hello}Your seller account is not active on Oykloom.${review.note ? `\n\nReason: ${review.note}` : ''}${link}` },
    }[review.result];
    // Someone still filling in the forms doesn't need an email for every step.
    if (!mail || (review.result === 'details' && !review.submitted_at)) return;
    const sent = await sendEmail({ to: user.email, ...mail });
    if (sent.sent) await SellerReview.updateOne({ seller_id: user._id }, { $set: { told: key } });
    else logger.warn(`[seller-review] ${user._id}: email not sent (${sent.reason})`);
}

async function runReview(sellerId, logger) {
    const facts = await loadSeller(sellerId);
    if (!facts || !WAITING_STATUSES.includes(facts.user.status)) return null;
    const { user } = facts;
    const prior = await SellerReview.findOne({ seller_id: sellerId }).lean();
    const hash = detailsHash(facts);
    const now = new Date();

    if (prior?.by === 'staff' && prior.result === 'details' && prior.hash === hash) return prior; // asked for something; still waiting for it

    const reasons = detailProblems(facts);
    const complete = !reasons.length;
    let result = 'details';
    let flags = [];
    if (complete) {
        const { seller_auto_approve: auto } = await reviewSettings();
        flags = await doubts(facts);
        // Staff asked for something: only staff can say whether the answer is good.
        if (prior?.asked) flags.push(`Updated after staff asked: “${prior.asked}”.`);
        if (flags.length) result = 'staff';
        else if (!auto) { result = 'staff'; flags = ['Every check passed. Automatic approval is off (Settings ▸ Review).']; } else result = 'approved';
    }

    if (result === 'approved') {
        // Only from a waiting status: never over a staff decision made meanwhile.
        const res = await User.updateOne({ _id: user._id, status: { $in: WAITING_STATUSES }, updatedAt: user.updatedAt }, { $set: { status: 'active', profile_complete: true } });
        if (!res.modifiedCount) return prior;
        await SellerBusinessDetails.updateMany({ seller_id: user._id }, { $set: { status: 'approved' } });
        await syncZoneStatus(user._id, 'active');
        logger.log(`[seller-review] ${user._id}: approved automatically`);
    } else if (user.status !== 'pending' || Boolean(user.profile_complete) !== complete) {
        await User.updateOne({ _id: user._id, status: { $in: WAITING_STATUSES } }, { $set: { status: 'pending', profile_complete: complete } });
    }

    const doc = await SellerReview.findOneAndUpdate(
        { seller_id: user._id },
        {
            $set: {
                result, reasons, flags, hash, by: 'auto', note: '', staff_id: null, checked_at: now,
                submitted_at: prior?.submitted_at || (complete ? now : null),
                ...(prior?.result !== result ? { decided_at: now } : {}),
            },
        },
        { upsert: true, new: true },
    ).lean();
    await tellSeller(user, doc, logger).catch((err) => logger.warn(`[seller-review] ${user._id}: ${err.message}`));
    return doc;
}

const running = new Map();

/** Checks one waiting seller now; null when the account isn't waiting. Two saves at once share one check. */
export async function reviewSeller(sellerId, { logger = console } = {}) {
    const key = String(sellerId || '');
    if (!mongoose.isValidObjectId(key)) return null;
    while (running.has(key)) await running.get(key).catch(() => null);
    const job = runReview(key, logger);
    running.set(key, job);
    try {
        return await job;
    } finally {
        running.delete(key);
    }
}

/** reviewSeller for a save handler: a problem in the check never fails the save. */
export async function reviewSellerAfterSave(sellerId, logger = console) {
    try {
        return await reviewSeller(sellerId, { logger });
    } catch (err) {
        logger.warn(`[seller-review] ${sellerId}: ${err.message}`);
        return null;
    }
}

/**
 * Staff decisions: approve | ask (more details) | reject | suspend. The note
 * is shown to the seller. Returns the review.
 */
export async function decideSeller(sellerId, action, { note = '', staffId = null, logger = console } = {}) {
    const text = String(note || '').trim().slice(0, 500);
    const facts = await loadSeller(sellerId);
    if (!facts) throw Object.assign(new Error('Seller not found'), { status: 404 });
    if (action === 'ask' && text.length < 5) throw Object.assign(new Error('Write what the seller has to send or correct.'), { status: 400 });
    const status = { approve: 'active', ask: 'pending', reject: 'rejected', suspend: 'suspended' }[action];
    if (!status) throw Object.assign(new Error('Unknown action'), { status: 400 });
    if (action === 'ask' && !WAITING_STATUSES.includes(facts.user.status)) {
        throw Object.assign(new Error('Only a seller who is waiting for approval can be asked for details. Suspend the account first.'), { status: 409 });
    }

    await User.updateOne({ _id: sellerId }, { $set: { status, ...(action === 'approve' ? { profile_complete: true } : {}) } });
    if (action === 'approve') await SellerBusinessDetails.updateMany({ seller_id: sellerId }, { $set: { status: 'approved' } });
    await syncZoneStatus(sellerId, status);

    const now = new Date();
    const result = { approve: 'approved', ask: 'details', reject: 'refused', suspend: 'refused' }[action];
    const review = await SellerReview.findOneAndUpdate(
        { seller_id: facts.user._id },
        {
            $set: {
                result, by: 'staff', note: text, staff_id: staffId ? String(staffId) : null, flags: [],
                asked: action === 'ask' ? text : '',
                reasons: action === 'ask' ? [{ code: 'staff', step: 'profile', text }] : [],
                hash: detailsHash(facts), checked_at: now, decided_at: now,
            },
            $setOnInsert: { submitted_at: now },
        },
        { upsert: true, new: true },
    ).lean();
    await tellSeller(facts.user, { ...review, submitted_at: review.submitted_at || now }, logger).catch(() => null);
    return review;
}

/**
 * Waiting sellers with no check yet, or whose details or doubts may have
 * changed (checked again every 10 minutes). Returns how many were checked.
 */
export async function reviewSellersDue({ limit = 50, logger = console, now = Date.now() } = {}) {
    const users = await User.find({ status: { $in: WAITING_STATUSES }, deleted_at: null }, { _id: 1, updatedAt: 1 }).sort({ updatedAt: 1 }).limit(2000).lean();
    if (!users.length) return 0;
    const seen = new Map((await SellerReview.find({ seller_id: { $in: users.map((u) => u._id) } }, { seller_id: 1, checked_at: 1 }).lean()).map((r) => [String(r.seller_id), r]));
    const due = users.filter((u) => {
        const r = seen.get(String(u._id));
        return !r?.checked_at || now - +r.checked_at > 10 * 60 * 1000;
    }).slice(0, limit);
    for (const u of due) await reviewSellerAfterSave(u._id, logger);
    return due.length;
}

/** Every minute, one instance at a time: catches sellers who signed up before this, or while the service was down. SELLER_REVIEW=off stops it. */
export function startSellerReview({ logger = console } = {}) {
    if (String(process.env.SELLER_REVIEW || 'on').toLowerCase() === 'off') return { stop() {} };
    const every = Number(process.env.SELLER_REVIEW_MS || 60 * 1000);
    let stopped = false;
    (async () => {
        const lease = createLease(mongoose.connection, 'seller-service:seller-review', { ttlMs: 5 * 60 * 1000 });
        while (!stopped) {
            await sleep(every);
            if (stopped || mongoose.connection.readyState !== 1) continue;
            try {
                if (!(await lease.acquire())) continue;
                const n = await reviewSellersDue({ logger });
                if (n) logger.log(`[seller-review] checked ${n} seller(s)`);
            } catch (err) {
                logger.warn(`[seller-review] run failed: ${err.message}`);
            } finally {
                await lease.release();
            }
        }
    })();
    return { stop() { stopped = true; } };
}

/**
 * What the seller sees: { state, title, message, reasons, next_step }.
 * state: approved · details (add these) · staff (Oykloom is looking) · refused.
 */
export function sellerReviewView(user, review) {
    const status = user?.status;
    if (status === 'active') return { state: 'approved', title: 'Your account is approved', message: 'You can sell on Oykloom.', reasons: [], next_step: null };
    if (REFUSED[status]) {
        return { state: 'refused', title: `Your seller account is ${REFUSED[status]}`, message: review?.note || 'Write to Oykloom support to ask about it.', reasons: [], next_step: null };
    }
    if (review?.result === 'details') {
        const started = review.submitted_at || review.reasons.some((r) => r.step !== 'personal');
        return {
            state: 'details',
            title: review.by === 'staff' ? 'Oykloom needs a little more from you' : (started ? 'A few details are missing' : 'Finish setting up your account'),
            message: review.by === 'staff' ? 'Update this and Oykloom’s team checks your account again.' : 'Add these and your account is approved by itself. You can add products meanwhile.',
            reasons: review.reasons.map(({ code, step, text }) => ({ code, step, text })),
            next_step: review.reasons[0]?.step || null,
        };
    }
    if (review?.result === 'staff') {
        return { state: 'staff', title: 'Oykloom’s team is checking your account', message: 'Your details are complete. You can add products now; they go live once your account is approved.', reasons: [], next_step: null };
    }
    return { state: 'checking', title: 'Checking your account', message: 'This takes about a minute.', reasons: [], next_step: null };
}

/** Checks the seller if they are waiting, and says what they should see now. For save handlers and the panel. */
export async function reviewAndView(sellerId, logger = console) {
    const fresh = await reviewSellerAfterSave(sellerId, logger);
    const [user, review] = await Promise.all([User.findById(sellerId).select('status').lean(), fresh || reviewFor(sellerId)]);
    return sellerReviewView(user, review);
}

export async function reviewFor(sellerId) {
    return SellerReview.findOne({ seller_id: sellerId }).lean();
}

export async function reviewsFor(sellerIds) {
    if (!sellerIds?.length) return new Map();
    const rows = await SellerReview.find({ seller_id: { $in: sellerIds } }).lean();
    return new Map(rows.map((r) => [String(r.seller_id), r]));
}
