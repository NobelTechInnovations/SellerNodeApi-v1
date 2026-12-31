import mongoose from 'mongoose';
import {
    EVENTS,
    POLICY_FIELDS,
    INTEGRATIONS,
    createSettingsSync,
    getPolicy,
    policyOverrides,
    policyValues,
    quickClash,
    validatePolicyInput,
    settingsSecretReady,
    sealSettings,
    openSettings,
    validateIntegration,
    integrationView,
    setIntegrationSettings,
    BUSINESS_FIELDS,
    validateBusinessInput,
    businessDetails,
    businessMissing,
    APP_DEFAULTS,
    mergeAppSettings,
    PROMO_PLACES,
    PROMOS_PER_PLACE,
    PROMOS_AT_PLACE,
    PROMO_AUDIENCES,
    PROMO_RATES,
    OYKLANE_SPACES,
    BANNER_SLOTS,
    LINK_KINDS,
    SOCIAL_KEYS,
    DEFAULT_FAQS,
    offerTag,
    validateAppSettings, sendZohoEmail,
    RETURN_REASONS, FAULT_REASONS, RETURN_DEFAULTS, returnSettings, validateReturnSettings,
    notifyCatalogue, notifySettings, validateNotifySettings,
    CONTROL_AREAS, NOTICE_LOOKS, NOTICE_PLACES, APP_SYSTEMS, PAY_WAYS, HOME_SECTIONS, HOME_ROWS, WEB_SECTIONS, CONTROL_LIMITS,
    controlSettings, settledControl, validateControlSettings, controlChanges, liveBanners, livePromos, liveOffers, FESTIVE_ICONS, LOOK_FITS, LOOK_LIMITS, comingLooks, lookNow } from '@oykloom/events';
import { sendWhatsAppOtp, sendSmsOtp } from '@oykloom/events/fast';
import { testGoogleKey } from '@oykloom/events/places';
import { testFirebaseKey } from '@oykloom/events/fcm';
import { bus } from '../../events/bus.js';
import Category from '../../models/products/category.js';
import Admin from '../../models/admin/Admin.js';
import { sendEmail } from '../messaging/email.js';
import { aiSetup } from '../ai/ai.js';
import { keepAds, withDone } from '../ads/outsideAdStats.js';

/*
 * Settings ▸ Fees, Settings ▸ Keys, Settings ▸ Business and Settings ▸ App in the admin panel.
 *
 * seller-service is where staff save them: collection platform_settings in the
 * seller DB, { _id: 'fees', values }, { _id: 'integrations', sealed } and
 * { _id: 'business', values }. Every
 * save is also sent to the other services (settings.updated), which keep their
 * own copy (packages/events settingsSync.js). Keys are sealed with
 * SETTINGS_SECRET and are never sent back to a browser, only masked.
 */

const sync = createSettingsSync({ service: 'seller-service', db: { collection: (name) => mongoose.connection.db.collection(name) } });
const syncer = () => sync;

export class SettingsError extends Error {
    constructor(status, message, errors = null) {
        super(message);
        this.status = status;
        this.errors = errors;
    }
}

/** Loads the saved settings once connected, then every minute (other instances may save). */
export function startSettings({ logger = console } = {}) {
    const go = () => {
        syncer().start();
        logger.log?.('[settings] fees and keys loaded from platform_settings');
        // A key saved before the other services could read it goes out once now.
        aiSetup().then(shareAiKey).catch((err) => logger.warn?.('[settings] AI key not shared:', err.message));
        sendSavedSettings().catch((err) => logger.warn?.('[settings] saved settings not sent again:', err.message));
    };
    if (mongoose.connection.readyState === 1) go();
    else mongoose.connection.once('connected', go);
}

const collection = () => mongoose.connection.db.collection('platform_settings');

async function publish(section, payload, version) {
    await bus.publish(EVENTS.SETTINGS_UPDATED, section, { section, ...payload, version });
}

/**
 * Everything staff saved, sent once more at every start with its own version: services that have it
 * ignore it. Kafka keeps a week, so a service that is new or lost its copy (the notification service
 * keeps the Firebase key in Redis only) gets the settings again without staff saving them again.
 */
export async function sendSavedSettings() {
    const docs = await collection().find({ _id: { $in: ['fees', 'integrations', 'business', 'app', 'returns', 'notify', 'control'] } }).toArray();
    for (const d of docs) {
        if (d.version) await publish(d._id, d._id === 'integrations' ? { sealed: d.sealed || {} } : { values: d.values || {} }, d.version);
    }
    return docs.length;
}

// ─────────────────────────────── fees

/** Top-level categories (departments), for commission by department. */
async function departments() {
    const rows = await Category.find({ $or: [{ parent: null }, { parent: { $exists: false } }] }, { name: 1 }).sort({ name: 1 }).lean();
    return [...new Set(rows.map((c) => c.name).filter(Boolean))];
}

export async function feeSettingsView() {
    const doc = await collection().findOne({ _id: 'fees' });
    return {
        values: policyValues(getPolicy()),
        saved: policyOverrides(),
        fields: POLICY_FIELDS,
        departments: await departments(),
        gst_state: { code: getPolicy().gstStateCode, name: getPolicy().gstStateName },
        updated_at: doc?.updated_at || null,
        updated_by: doc?.updated_by || null,
    };
}

export async function saveFeeSettings(input = {}, staffId = null) {
    const { values: changed, errors } = validatePolicyInput(input);
    if (Object.keys(errors).length) throw new SettingsError(400, Object.values(errors)[0], errors);
    if (!Object.keys(changed).length) throw new SettingsError(400, 'Nothing to save.');
    // Fields not sent keep what was saved before.
    const doc = await collection().findOne({ _id: 'fees' });
    const values = { ...(doc?.values || {}), ...changed };
    const clash = quickClash(values, changed);
    if (clash) throw new SettingsError(400, Object.values(clash)[0], clash);
    const version = Date.now();
    await syncer().save('fees', values, version);
    await collection().updateOne({ _id: 'fees' }, { $set: { updated_by: staffId ? String(staffId) : null } });
    await publish('fees', { values }, version);
    return feeSettingsView();
}

// ─────────────────────────────── business details (footer and policy pages)

export async function businessSettingsView() {
    const doc = await collection().findOne({ _id: 'business' });
    const values = businessDetails(doc?.values || {});
    return {
        values,
        fields: Object.entries(BUSINESS_FIELDS).map(([key, f]) => ({ key, label: f.label, hint: f.hint || null, max: f.max, lines: Boolean(f.lines), needed: Boolean(f.needed) })),
        missing: businessMissing(values),
        updated_at: doc?.updated_at || null,
        updated_by: doc?.updated_by || null,
    };
}

export async function saveBusinessSettings(input = {}, staffId = null) {
    const { values: changed, errors } = validateBusinessInput(input, { gstStateCode: getPolicy().gstStateCode });
    if (Object.keys(errors).length) throw new SettingsError(400, Object.values(errors)[0], errors);
    if (!Object.keys(changed).length) throw new SettingsError(400, 'Nothing to save.');
    const doc = await collection().findOne({ _id: 'business' });
    const values = { ...(doc?.values || {}), ...changed };
    const version = Date.now();
    await syncer().save('business', values, version);
    await collection().updateOne({ _id: 'business' }, { $set: { updated_by: staffId ? String(staffId) : null } });
    await publish('business', { values }, version);
    return businessSettingsView();
}

// ─────────────────────────────── returns and notifications (packages/events returns.js, notify.js)

const stamp = async (section) => {
    const doc = await collection().findOne({ _id: section });
    return { updated_at: doc?.updated_at || null, updated_by: doc?.updated_by || null };
};
/** These pages send everything they show, so what is saved replaces what was there. */
async function saveWhole(section, { values, errors }, staffId) {
    if (Object.keys(errors).length) throw new SettingsError(400, Object.values(errors)[0], errors);
    const version = Date.now();
    await syncer().save(section, values, version);
    await collection().updateOne({ _id: section }, { $set: { updated_by: staffId ? String(staffId) : null } });
    await publish(section, { values }, version);
}

/** Settings ▸ Returns: who collects, how often, and what the driver photographs and checks. */
export const returnSettingsView = async () => ({ values: returnSettings(), defaults: RETURN_DEFAULTS, reasons: RETURN_REASONS, fault_reasons: FAULT_REASONS, ...await stamp('returns') });
export async function saveReturnSettings(input = {}, staffId = null) {
    await saveWhole('returns', validateReturnSettings(input), staffId);
    return returnSettingsView();
}

// ─────────────────────────────── running the app and the website (packages/events control.js)

const changeLog = () => mongoose.connection.db.collection('platform_changes');

/** Written down for Admin ▸ App & website: who changed what the app or the website shows. */
async function note(changes, staffId) {
    if (changes.length) await changeLog().insertOne({ at: new Date(), by: staffId ? String(staffId) : null, changes });
}

async function latestChanges(limit = 30) {
    const rows = await changeLog().find({}).sort({ at: -1 }).limit(limit).toArray();
    const ids = [...new Set(rows.map((r) => r.by).filter((id) => mongoose.isValidObjectId(id)))];
    const names = new Map((await Admin.find({ _id: { $in: ids } }, { name: 1 }).lean()).map((a) => [String(a._id), a.name]));
    return rows.map((r) => ({ id: String(r._id), at: r.at, by: names.get(r.by) || 'Staff', changes: r.changes }));
}

const lookName = (looks, look) => (look ? { name: looks.find((l) => l.id === look.id).name, starts: look.starts, ends: look.ends } : null);
/** How the parts of the app and website with a page of their own stand now. */
async function elsewhere() {
    const doc = await collection().findOne({ _id: 'app' });
    const app = mergeAppSettings(doc?.values || {});
    const payu = (await sealedNow()).sealed.payu;
    const count = (all, live) => ({ all: all.length, live: live.length });
    return {
        banners: count(app.banners, liveBanners(app.banners)),
        promos: count(app.promos, livePromos(app.promos)),
        offers: count(app.offers, liveOffers(app.offers)),
        looks: { on: lookName(app.looks, lookNow(app.looks)), next: lookName(app.looks, comingLooks(app.looks).find((l) => Date.parse(l.starts) > Date.now())) },
        faqs: app.pages?.faqs?.length || 0,
        oyklane: Boolean(Object.keys(app.oyklane?.units || {}).length),
        payu: (payu && openSettings(payu)?.mode) || 'off',
        cafe_cod: getPolicy().cafe.cashOnDelivery,
    };
}

/** Admin ▸ App & website. */
export async function controlSettingsView() {
    return {
        values: settledControl(controlSettings()),
        areas: CONTROL_AREAS, looks: NOTICE_LOOKS, places: NOTICE_PLACES, systems: APP_SYSTEMS, pay_ways: PAY_WAYS,
        sections: HOME_SECTIONS, rows: HOME_ROWS, web: WEB_SECTIONS, limits: CONTROL_LIMITS,
        categories: await categoryChoices(),
        elsewhere: await elsewhere(),
        changes: await latestChanges(),
        ...await stamp('control'),
    };
}

export async function saveControlSettings(input = {}, staffId = null) {
    const before = settledControl(controlSettings());
    const checked = validateControlSettings(input);
    checked.values = settledControl(checked.values);
    const changes = controlChanges(before, checked.values);
    await saveWhole('control', checked, staffId);
    await note(changes, staffId);
    return controlSettingsView();
}

/** Admin ▸ Notifications: what goes where, and the automatic messages. */
export const notifySettingsView = async () => ({ values: notifySettings(), ...notifyCatalogue(), ...await stamp('notify') });
export async function saveNotifySettings(input = {}, staffId = null) {
    await saveWhole('notify', validateNotifySettings(input), staffId);
    return notifySettingsView();
}

// ─────────────────────────────── buyer app home (Settings ▸ App)

/**
 * Categories staff can pick for the app's tabs and colours: each department
 * and the two levels under it, with the path shown in the picker
 * ("Grocery › Dairy, Bread & Eggs").
 */
async function categoryChoices() {
    const rows = await Category.find({ status: { $ne: 'inactive' } }, { name: 1, parent: 1 }).lean();
    const byId = new Map(rows.map((c) => [String(c._id), c]));
    const pathOf = (c) => {
        const names = [];
        for (let cur = c, guard = 0; cur && guard < 5; guard++) {
            names.unshift(cur.name);
            cur = cur.parent ? byId.get(String(cur.parent)) : null;
        }
        return names;
    };
    return rows
        .map((c) => ({ _id: String(c._id), name: c.name, path: pathOf(c) }))
        .filter((c) => c.name && c.path.length <= 3)
        .map((c) => ({ _id: c._id, name: c.name, depth: c.path.length - 1, path: c.path.join(' › ') }))
        .sort((a, b) => a.path.localeCompare(b.path));
}

/** Each Oykloom offer's use so far, from the orders sellers got: { [offer id]: { orders, discount } }. */
async function offerUsage() {
    const rows = await mongoose.connection.db.collection('orders').aggregate([
        { $match: { 'extra.offer.id': { $exists: true }, status: { $nin: ['payment_failed'] } } },
        { $group: { _id: '$extra.offer.id', groups: { $addToSet: '$order_group_id' }, discount: { $sum: { $ifNull: ['$extra.offer.amount', 0] } } } },
    ]).toArray();
    return Object.fromEntries(rows.map((r) => [String(r._id), { orders: r.groups.length, discount: Math.round(r.discount * 100) / 100 }]));
}

export async function appSettingsView() {
    const doc = await collection().findOne({ _id: 'app' });
    return {
        values: mergeAppSettings(doc?.values || {}),
        defaults: APP_DEFAULTS,
        categories: await categoryChoices(),
        promo_places: PROMO_PLACES,
        promos_per_place: PROMOS_PER_PLACE,
        promos_at_place: PROMOS_AT_PLACE,
        promo_audiences: PROMO_AUDIENCES,
        promo_rates: PROMO_RATES,
        oyklane_spaces: OYKLANE_SPACES,
        banner_slots: BANNER_SLOTS,
        look_icons: FESTIVE_ICONS,
        look_fits: LOOK_FITS,
        look_limits: LOOK_LIMITS,
        link_kinds: LINK_KINDS,
        social_keys: SOCIAL_KEYS,
        default_faqs: DEFAULT_FAQS,
        offer_limits: { max_percent: getPolicy().shopOfferMaxPercent, max_flat: getPolicy().shopOfferMaxFlat, max_days: getPolicy().shopOfferMaxDays },
        offer_usage: await offerUsage().catch(() => ({})),
        updated_at: doc?.updated_at || null,
        updated_by: doc?.updated_by || null,
    };
}

// The parts of the App section staff save from their own pages: the App page keeps the others as stored.
const OWN_PARTS = ['promos', 'offers', 'banners', 'looks', 'pages', 'oyklane'];
const PART_NAMES = { promos: 'Outside ads', offers: 'Offers', banners: 'Banners', looks: 'Festival look', pages: 'FAQs and links', oyklane: 'Oyklane Ads codes' };
const OBJECT_PARTS = ['pages', 'oyklane']; // the others are lists

/** The App section as stored, with every field there. */
export const savedApp = async () => mergeAppSettings((await collection().findOne({ _id: 'app' }))?.values || {});

/**
 * Changes the stored App section: `make(values)` gets what is stored now and answers what to store, or null for nothing.
 * Several pages, and ads that reach their limit, write to it: when somebody saved in between, it is made again from theirs.
 */
export async function changeApp(make, staffId) {
    for (let i = 0; i < 20; i += 1) {
        const doc = await collection().findOne({ _id: 'app' });
        const values = await make(mergeAppSettings(doc?.values || {}), doc?.values || {});
        if (!values) return null;
        const version = Math.max(Date.now(), (Number(doc?.version) || 0) + 1);
        if (await syncer().save('app', values, version, { from: doc?.version ?? null })) {
            if (staffId !== undefined) await collection().updateOne({ _id: 'app' }, { $set: { updated_by: staffId ? String(staffId) : null } });
            await publish('app', { values }, version);
            return values;
        }
        await new Promise((r) => setTimeout(r, 10 + Math.random() * 40));
    }
    throw new SettingsError(409, 'Somebody else is saving right now. Please try again.');
}

/**
 * Saves the App section. `input` is the App page (service tabs, category tabs, colours);
 * outside ads and the Oyklane Ads codes (super admin), offers, banners and pages come
 * from their own pages (`parts`), else the stored ones are kept.
 */
export async function saveAppSettings(input = {}, staffId = null, parts = {}) {
    const categories = await categoryChoices();
    const now = Date.now();
    let announce = [];
    await changeApp(async (_merged, stored) => {
        const body = { ...(input && typeof input === 'object' ? input : {}) };
        for (const k of OWN_PARTS) body[k] = parts[k] ?? stored[k] ?? (OBJECT_PARTS.includes(k) ? undefined : []);
        // A banner that opened an offer staff removed opens nothing now.
        if (parts.offers) {
            const ids = new Set(parts.offers.map((o) => String(o?.id || '').toLowerCase()));
            body.banners = (body.banners || []).map((b) => (b?.link?.kind === 'offer' && !ids.has(String(b.link.value || '').toLowerCase()) ? { ...b, link: { kind: 'none', value: '' } } : b));
        }
        const { values, errors } = validateAppSettings(body, { categoryIds: new Set(categories.map((c) => c._id)), offerLimits: Boolean(parts.offers), adRules: Boolean(parts.promos) });
        if (Object.keys(errors).length) throw new SettingsError(400, Object.values(errors)[0], errors);
        if (parts.promos) {
            values.promos = await withDone(values.promos); // whether one is over is for the counts to say
            await keepAds(values.promos);
        }
        // Offers marked "tell buyers" go out once, when saved while running.
        announce = parts.offers ? values.offers.filter((o) => o.announce && !o.announced_at && o.active
            && (!o.starts || Date.parse(o.starts) <= now) && (!o.ends || Date.parse(o.ends) > now)) : [];
        for (const o of announce) o.announced_at = new Date(now).toISOString();
        return values;
    }, staffId);
    await note([`${Object.keys(parts).map((k) => PART_NAMES[k]).join(', ') || 'App tabs, names and colours'} saved`], staffId);
    for (const o of announce) {
        await bus.publish(EVENTS.BUYER_NOTICE, `offer:${o.id}`, {
            room: 'buyers',
            type: 'offer.new',
            title: o.title,
            body: o.text || `${offerTag(o)}${o.code ? ` with code ${o.code}` : ''} at checkout.`,
            data: { offer_id: o.id },
        }).catch((err) => console.warn(`[settings] offer ${o.id} not announced: ${err.message}`));
    }
    return appSettingsView();
}

/** Admin ▸ Offers: replaces Oykloom's offers. */
export const saveShopOffers = (offers = [], staffId = null) => saveAppSettings(null, staffId, { offers: Array.isArray(offers) ? offers : [] });
/** Settings ▸ App ▸ Banners. */
export const saveBanners = (banners = [], staffId = null) => saveAppSettings(null, staffId, { banners: Array.isArray(banners) ? banners : [] });
/** Admin ▸ Festival look: icons and start screens of the buyer app, with their dates. */
export const saveLooks = (looks = [], staffId = null) => saveAppSettings(null, staffId, { looks: Array.isArray(looks) ? looks : [] });
/** Settings ▸ Pages: FAQs and "Follow us" links. */
export const savePages = (pages = {}, staffId = null) => saveAppSettings(null, staffId, { pages: pages && typeof pages === 'object' ? pages : {} });

/** Admin ▸ Outside ads (super admin): replaces the ads, keeps the rest of the App section as stored. */
export async function savePromoCards(cards = [], staffId = null) {
    return saveAppSettings(null, staffId, { promos: Array.isArray(cards) ? cards : [] });
}

/** Settings ▸ Oyklane Ads (super admin): the site key and one ad unit code per space; empty = off. */
export const saveOyklaneAds = (input = {}, staffId = null) => saveAppSettings(null, staffId, { oyklane: input && typeof input === 'object' ? input : {} });

// ─────────────────────────────── keys (integrations)

async function sealedNow() {
    const doc = await collection().findOne({ _id: 'integrations' });
    return { sealed: doc?.sealed || {}, meta: doc?.meta || {} };
}

export async function integrationsView() {
    const { sealed, meta } = await sealedNow();
    const sections = Object.entries(INTEGRATIONS).map(([id, def]) => {
        const values = sealed[id] ? openSettings(sealed[id]) : null;
        return {
            id,
            label: def.label,
            fields: Object.entries(def.fields).map(([key, f]) => ({ key, label: f.label, secret: Boolean(f.secret), required: Boolean(f.required), options: f.options || null, default: f.default ?? null, ...(f.json ? { json: true } : {}) })),
            configured: Boolean(values),
            // a key is stored but SETTINGS_SECRET changed: staff must enter it again
            unreadable: Boolean(sealed[id] && !values),
            values: values ? integrationView(id, values) : null,
            updated_at: meta[id]?.updated_at || null,
        };
    });
    return { secret_ready: settingsSecretReady(), sections };
}

async function storeSealed(sealed, metaPatch) {
    const version = Date.now();
    await syncer().save('integrations', sealed, version);
    if (metaPatch) await collection().updateOne({ _id: 'integrations' }, { $set: metaPatch });
    await publish('integrations', { sealed }, version);
}

/**
 * Sends the AI companies, models and keys (Settings ▸ AI) to the other services, sealed with the
 * other keys as section "ai": the café service reads menu photos with it and every service's
 * support chat answers with it. Not a Keys page section; null removes it.
 */
export async function shareAiKey(setup) {
    if (!settingsSecretReady()) return false;
    const { sealed } = await sealedNow();
    const eyes = setup?.photos;
    const want = setup ? {
        provider: setup.provider, model: setup.model, photo_model: setup.photoModel, key: setup.key,
        ...(eyes ? { photos: { provider: eyes.provider, model: eyes.photoModel, key: eyes.key } } : {}),
    } : null;
    const have = sealed.ai ? openSettings(sealed.ai) : null;
    if (JSON.stringify(want) === JSON.stringify(have)) return false;
    const next = { ...sealed };
    if (want) next.ai = sealSettings(want);
    else delete next.ai;
    await storeSealed(next, { 'meta.ai': { updated_at: new Date() } });
    return true;
}

export async function saveIntegration(section, input = {}, staffId = null) {
    if (!INTEGRATIONS[section]) throw new SettingsError(404, 'Unknown key section');
    if (!settingsSecretReady()) throw new SettingsError(503, 'The server needs SETTINGS_SECRET (the same long random value in every service’s .env) before keys can be saved.');
    const { sealed } = await sealedNow();
    const previous = sealed[section] ? openSettings(sealed[section]) || {} : {};
    const { values, errors } = validateIntegration(section, input, previous);
    if (Object.keys(errors).length) throw new SettingsError(400, Object.values(errors)[0], errors);
    const next = { ...sealed, [section]: sealSettings(values) };
    await storeSealed(next, { [`meta.${section}`]: { updated_at: new Date(), updated_by: staffId ? String(staffId) : null } });
    return integrationsView();
}

export async function clearIntegration(section, staffId = null) {
    if (!INTEGRATIONS[section]) throw new SettingsError(404, 'Unknown key section');
    const { sealed } = await sealedNow();
    if (!sealed[section]) return integrationsView();
    const next = { ...sealed };
    delete next[section];
    await storeSealed(next, { [`meta.${section}`]: { updated_at: new Date(), updated_by: staffId ? String(staffId) : null, cleared: true } });
    return integrationsView();
}

/**
 * Sends a real test with the saved keys: a WhatsApp or SMS code to a phone,
 * or an email. PayU has no test call; a test order shows it works.
 */
export async function testIntegration(section, { to } = {}) {
    const { sealed } = await sealedNow();
    const values = sealed[section] ? openSettings(sealed[section]) : null;
    if (!values) throw new SettingsError(400, 'Save the keys first.');
    if (section === 'whatsapp' || section === 'zoho_whatsapp') {
        if (!to) throw new SettingsError(400, 'Enter a phone number to send the test to.');
        // Test only this section's sender: apply just it, then restore the full set.
        const only = { [section]: sealed[section] };
        const r = await withValues(only, () => sendWhatsAppOtp(to, '123456')).finally(() => setIntegrationSettings(sealed));
        return { ok: r.sent, detail: r.sent ? `Test code 123456 sent on WhatsApp${r.provider === 'zoho' ? ' via Zoho' : ''}.` : `Not sent (${r.reason}).` };
    }
    if (section === 'msg91') {
        if (!to) throw new SettingsError(400, 'Enter a phone number to send the test to.');
        const r = await sendSmsOtp(to, '123456', { authKey: values.auth_key, templateId: values.template_id });
        return { ok: r.sent, detail: r.sent ? 'Test code 123456 sent by SMS.' : `Not sent (${r.message || r.reason}).` };
    }
    if (section === 'zoho_email') {
        if (!to) throw new SettingsError(400, 'Enter an email address to send the test to.');
        // Test only this section (with the WhatsApp Zoho key when it has none of its own), then restore the full set.
        const only = { zoho_email: sealed.zoho_email, ...(sealed.zoho_whatsapp ? { zoho_whatsapp: sealed.zoho_whatsapp } : {}) };
        const r = await withValues(only, () => sendZohoEmail({ to, subject: 'Oykloom test email', text: 'This is a test from Oykloom admin settings. Email via Zoho works.' })).finally(() => setIntegrationSettings(sealed));
        return { ok: r.sent, detail: r.sent ? `Test email sent to ${to} via Zoho.` : r.reason === 'not_configured' ? 'Not sent: add a Zoho key here or under WhatsApp via Zoho.' : `Not sent (${r.message || r.reason}).` };
    }
    if (section === 'smtp') {
        if (!to) throw new SettingsError(400, 'Enter an email address to send the test to.');
        const r = await sendEmail({ to, subject: 'Oykloom test email', text: 'This is a test from Oykloom admin settings. Email works.' }, {
            host: values.host, port: Number(values.port), secure: values.secure === 'yes', user: values.user, password: values.password, fromEmail: values.from_email, fromName: values.from_name,
        });
        return { ok: r.sent, detail: r.sent ? `Test email sent to ${to}.` : `Not sent (${r.message || r.reason}).` };
    }
    if (section === 'google_maps') return testGoogleKey(values.api_key);
    if (section === 'google_signin') return testGoogleSignIn(values);
    if (section === 'firebase') return testFirebaseKey(values);
    return { ok: true, detail: 'Saved. Place a small test order with online payment to check PayU.' };
}

/** The addresses Google must accept as "Authorised redirect URIs" for this OAuth client. */
export function googleRedirectUris(base = process.env.PUBLIC_API_URL) {
    const api = String(base || '').replace(/\/+$/, '');
    if (!api) return [];
    return ['/v1/shop/auth/google/callback', '/v1/seller/user/google/callback', '/v1/cafe/partner/auth/google/callback'].map((p) => api + p);
}

/**
 * Google sign-in keys: Google answers a made-up sign-in code with "invalid_grant" when the client
 * ID and secret are right, and "invalid_client" when they aren't. Nothing is signed in.
 */
async function testGoogleSignIn({ client_id: clientId, client_secret: secret }) {
    const uris = googleRedirectUris();
    if (!uris.length) return { ok: false, detail: 'PUBLIC_API_URL is not set on the server, so Google can’t send people back. Ask the developer to set it.' };
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: 'oykloom-key-check', client_id: clientId, client_secret: secret, redirect_uri: uris[0] });
    let answer = {};
    try {
        // no breaker: staff press Test and wait for this very answer
        const r = await fetch(process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(8000) });
        answer = await r.json().catch(() => ({}));
    } catch {
        return { ok: false, detail: 'Couldn’t reach Google. Try again in a minute.' };
    }
    const register = `In Google Cloud ▸ Credentials ▸ this OAuth client, add these Authorised redirect URIs: ${uris.join(' , ')}`;
    if (answer.error === 'invalid_grant') return { ok: true, detail: `Google accepted the client ID and secret. ${register}` };
    if (answer.error === 'redirect_uri_mismatch') return { ok: false, detail: `The keys are right but Google doesn’t know Oykloom’s address yet. ${register}` };
    if (answer.error === 'invalid_client' || answer.error === 'unauthorized_client') return { ok: false, detail: 'Google refused the client ID or secret. Copy both again from the same OAuth client (type: Web application).' };
    return { ok: false, detail: `Google answered: ${answer.error_description || answer.error || 'no answer'}.` };
}

// WhatsApp reads its keys from the applied settings; a test uses the saved ones before the minute's reload.
function withValues(sealed, fn) {
    setIntegrationSettings(sealed);
    return fn();
}
