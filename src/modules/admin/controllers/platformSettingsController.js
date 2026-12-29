import {
    feeSettingsView, saveFeeSettings, integrationsView, saveIntegration, clearIntegration, testIntegration, SettingsError,
    businessSettingsView, saveBusinessSettings, appSettingsView, saveAppSettings, savePromoCards, saveOyklaneAds,
    saveShopOffers, saveBanners, saveLooks, savePages, returnSettingsView, saveReturnSettings, notifySettingsView, saveNotifySettings,
    controlSettingsView, saveControlSettings,
} from '../../../services/settings/platformSettings.js';
import { outsideAdsReport } from '../../../services/ads/outsideAds.js';
import { mediaKey, sniffType, CONTENT_TYPES } from '@oykloom/events/storage';
import { media } from '../../../utils/s3Service.js';
import { reviewSettingsView, saveReviewSettings } from '../../../services/settings/reviewSettings.js';

// Settings ▸ Fees, Settings ▸ Keys, Settings ▸ Business and Settings ▸ App in the admin panel.

const fail = (res, err, what) => {
    if (err instanceof SettingsError) return res.status(err.status).json({ success: false, message: err.message, errors: err.errors || undefined });
    console.error(`${what}:`, err);
    return res.status(500).json({ success: false, message: 'Something went wrong. Try again.' });
};
const staffId = (req) => req.admin?._id || req.user?._id || null;

export const getFees = async (req, res) => {
    try { return res.json({ success: true, data: await feeSettingsView() }); } catch (err) { return fail(res, err, 'getFees'); }
};
export const putFees = async (req, res) => {
    try { return res.json({ success: true, message: 'Fees saved. Every service uses them within a minute; orders already placed keep their fees.', data: await saveFeeSettings(req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putFees'); }
};
export const getKeys = async (req, res) => {
    try { return res.json({ success: true, data: await integrationsView() }); } catch (err) { return fail(res, err, 'getKeys'); }
};
export const putKeys = async (req, res) => {
    try { return res.json({ success: true, message: 'Keys saved.', data: await saveIntegration(req.params.section, req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putKeys'); }
};
export const deleteKeys = async (req, res) => {
    try { return res.json({ success: true, message: 'Keys removed.', data: await clearIntegration(req.params.section, staffId(req)) }); } catch (err) { return fail(res, err, 'deleteKeys'); }
};
export const testKeys = async (req, res) => {
    try { return res.json({ success: true, data: await testIntegration(req.params.section, req.body || {}) }); } catch (err) { return fail(res, err, 'testKeys'); }
};
export const getBusiness = async (req, res) => {
    try { return res.json({ success: true, data: await businessSettingsView() }); } catch (err) { return fail(res, err, 'getBusiness'); }
};
export const putBusiness = async (req, res) => {
    try { return res.json({ success: true, message: 'Business details saved. The shop shows them within a minute.', data: await saveBusinessSettings(req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putBusiness'); }
};
export const getApp = async (req, res) => {
    try { return res.json({ success: true, data: await appSettingsView() }); } catch (err) { return fail(res, err, 'getApp'); }
};
export const putApp = async (req, res) => {
    try { return res.json({ success: true, message: 'App settings saved. Phones show them the next time the home refreshes (within a few minutes).', data: await saveAppSettings(req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putApp'); }
};
export const getReview = async (req, res) => {
    try { return res.json({ success: true, data: await reviewSettingsView() }); } catch (err) { return fail(res, err, 'getReview'); }
};
export const putReview = async (req, res) => {
    try {
        const { errors } = await saveReviewSettings(req.body || {}, staffId(req));
        if (errors) return res.status(400).json({ success: false, message: Object.values(errors)[0], errors });
        return res.json({ success: true, message: 'Review settings saved. New checks use them from now on.', data: await reviewSettingsView() });
    } catch (err) { return fail(res, err, 'putReview'); }
};

// Settings ▸ Returns and Admin ▸ Notifications.
export const getReturns = async (req, res) => {
    try { return res.json({ success: true, data: await returnSettingsView() }); } catch (err) { return fail(res, err, 'getReturns'); }
};
export const putReturns = async (req, res) => {
    try { return res.json({ success: true, message: 'Saved. Returns approved from now on use it.', data: await saveReturnSettings(req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putReturns'); }
};
export const getNotify = async (req, res) => {
    try { return res.json({ success: true, data: await notifySettingsView() }); } catch (err) { return fail(res, err, 'getNotify'); }
};
export const putNotify = async (req, res) => {
    try { return res.json({ success: true, message: 'Saved. It counts within a minute.', data: await saveNotifySettings(req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putNotify'); }
};

// Admin ▸ App & website.
export const getControl = async (req, res) => {
    try { return res.json({ success: true, data: await controlSettingsView() }); } catch (err) { return fail(res, err, 'getControl'); }
};
export const putControl = async (req, res) => {
    try { return res.json({ success: true, message: 'Saved. Orders follow it within a minute; the app and the website show it within a few minutes.', data: await saveControlSettings(req.body || {}, staffId(req)) }); } catch (err) { return fail(res, err, 'putControl'); }
};

// Admin ▸ Outside ads: only the super admin (the route checks it).
export const putPromos = async (req, res) => {
    try { return res.json({ success: true, message: 'Outside ads saved. Phones show them within a few minutes.', data: await savePromoCards(req.body?.promos, staffId(req)) }); } catch (err) { return fail(res, err, 'putPromos'); }
};

/** ?days=30 → what the outside ads did, and what each company owes. */
export const getPromoReport = async (req, res) => {
    try { return res.json({ success: true, data: await outsideAdsReport({ days: req.query.days }) }); } catch (err) { return fail(res, err, 'getPromoReport'); }
};

// Settings ▸ Oyklane Ads: only the super admin (the route checks it).
export const putOyklaneAds = async (req, res) => {
    try { return res.json({ success: true, message: 'Oyklane Ads codes saved. The shop and phones use them within a few minutes.', data: await saveOyklaneAds(req.body?.oyklane, staffId(req)) }); } catch (err) { return fail(res, err, 'putOyklaneAds'); }
};

// Admin ▸ Offers (Oykloom pays the discount), Settings ▸ App ▸ Banners, Admin ▸ Festival look and Settings ▸ Pages.
export const putOffers = async (req, res) => {
    try { return res.json({ success: true, message: 'Offers saved. Buyers see them within a few minutes.', data: await saveShopOffers(req.body?.offers, staffId(req)) }); } catch (err) { return fail(res, err, 'putOffers'); }
};
export const putBanners = async (req, res) => {
    try { return res.json({ success: true, message: 'Banners saved. Phones show them within a few minutes.', data: await saveBanners(req.body?.banners, staffId(req)) }); } catch (err) { return fail(res, err, 'putBanners'); }
};
export const putLooks = async (req, res) => {
    try { return res.json({ success: true, message: 'Festival looks saved. Phones hear of them the next time the app is opened.', data: await saveLooks(req.body?.looks, staffId(req)) }); } catch (err) { return fail(res, err, 'putLooks'); }
};
export const putPages = async (req, res) => {
    try { return res.json({ success: true, message: 'Pages saved. Phones show them within a few minutes.', data: await savePages(req.body?.pages, staffId(req)) }); } catch (err) { return fail(res, err, 'putPages'); }
};

/** A picture for a promo card, banner or offer (multipart "file", JPG/PNG/WebP up to 2 MB) → its public URL. */
const settingsImage = (folder, what) => async (req, res) => {
    try {
        if (!req.file?.buffer?.length) return res.status(400).json({ success: false, message: 'Choose a picture.' });
        const type = sniffType(req.file.buffer);
        if (!['jpg', 'png', 'webp'].includes(type)) return res.status(400).json({ success: false, message: 'Use a JPG, PNG or WebP picture.' });
        const { url } = await media.put({ key: mediaKey(folder, `${what}.${type}`), body: req.file.buffer, contentType: CONTENT_TYPES[type] });
        return res.json({ success: true, data: { url } });
    } catch (err) { return fail(res, err, `post ${folder} image`); }
};
export const postPromoImage = settingsImage('promos', 'card');
export const postBannerImage = settingsImage('banners', 'banner');
export const postLookImage = settingsImage('looks', 'look');
