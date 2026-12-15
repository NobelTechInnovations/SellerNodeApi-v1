import mongoose from 'mongoose';

/*
 * Admin ▸ Settings ▸ Review: how much Oykloom decides by itself. Kept in
 * platform_settings { _id: 'review', values } in the seller DB; only this
 * service uses it, so nothing is sent to the others.
 */
export const REVIEW_FIELDS = Object.freeze({
    seller_auto_approve: { type: 'switch', default: true, label: 'Approve sellers automatically', hint: 'A seller whose details all check out starts selling at once. Off: every new seller waits for staff.' },
    listing_auto_publish: { type: 'switch', default: true, label: 'Put products live automatically', hint: 'A product that passes the checks goes live by itself. Off: staff publish every new or changed product.' },
    listing_review_minutes: { type: 'number', min: 0, max: 2880, default: 30, label: 'Review time before a new product goes live (minutes)', hint: 'Counted from when it is sent for review. Changes to a product that is already live are checked straight away.' },
});

const CACHE_MS = 15 * 1000;
let cache = null;

const col = () => mongoose.connection.db.collection('platform_settings');

function withDefaults(values = {}) {
    return Object.fromEntries(Object.entries(REVIEW_FIELDS).map(([k, f]) => {
        const v = values?.[k];
        if (f.type === 'switch') return [k, typeof v === 'boolean' ? v : f.default];
        return [k, Number.isFinite(v) ? v : f.default];
    }));
}

/** The values in use now. LISTING_REVIEW_MINUTES in the environment wins (tests don't wait half an hour). */
export async function reviewSettings({ fresh = false } = {}) {
    if (fresh || !cache || Date.now() - cache.at > CACHE_MS) {
        const doc = await col().findOne({ _id: 'review' });
        cache = { at: Date.now(), values: withDefaults(doc?.values) };
    }
    const env = process.env.LISTING_REVIEW_MINUTES;
    return env !== undefined && env !== '' && Number(env) >= 0 ? { ...cache.values, listing_review_minutes: Number(env) } : cache.values;
}

export const _resetReviewSettings = () => { cache = null; };

export async function reviewSettingsView() {
    const doc = await col().findOne({ _id: 'review' });
    return {
        values: withDefaults(doc?.values),
        fields: Object.entries(REVIEW_FIELDS).map(([key, f]) => ({ key, ...f })),
        updated_at: doc?.updated_at || null,
        updated_by: doc?.updated_by || null,
    };
}

/** → { values } or { errors: { field: message } }. Only fields that were sent change. */
export async function saveReviewSettings(input = {}, staffId = null) {
    const changed = {};
    const errors = {};
    for (const [key, f] of Object.entries(REVIEW_FIELDS)) {
        if (input?.[key] === undefined || input[key] === null || input[key] === '') continue;
        if (f.type === 'switch') {
            if (typeof input[key] !== 'boolean') errors[key] = `${f.label}: choose on or off`;
            else changed[key] = input[key];
            continue;
        }
        const n = Number(input[key]);
        if (!Number.isInteger(n) || n < f.min || n > f.max) errors[key] = `${f.label}: a whole number from ${f.min} to ${f.max}`;
        else changed[key] = n;
    }
    if (Object.keys(errors).length) return { errors };
    if (!Object.keys(changed).length) return { errors: { form: 'Nothing to save.' } };
    const doc = await col().findOne({ _id: 'review' });
    await col().updateOne(
        { _id: 'review' },
        { $set: { values: { ...(doc?.values || {}), ...changed }, updated_at: new Date(), updated_by: staffId ? String(staffId) : null } },
        { upsert: true },
    );
    cache = null;
    return { values: (await reviewSettingsView()).values };
}
