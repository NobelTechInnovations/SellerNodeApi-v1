import {
    feeSettingsView, saveFeeSettings, integrationsView, saveIntegration, clearIntegration, testIntegration, SettingsError,
    businessSettingsView, saveBusinessSettings, appSettingsView, saveAppSettings, savePromoCards,
} from '../../../services/settings/platformSettings.js';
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

// Settings ▸ Promo cards: only the super admin (the route checks it).
export const putPromos = async (req, res) => {
    try { return res.json({ success: true, message: 'Promo cards saved. Phones show them within a few minutes.', data: await savePromoCards(req.body?.promos, staffId(req)) }); } catch (err) { return fail(res, err, 'putPromos'); }
};

/** A promo card's picture (multipart "file", JPG/PNG/WebP up to 2 MB) → its public URL. */
export const postPromoImage = async (req, res) => {
    try {
        if (!req.file?.buffer?.length) return res.status(400).json({ success: false, message: 'Choose a picture.' });
        const type = sniffType(req.file.buffer);
        if (!['jpg', 'png', 'webp'].includes(type)) return res.status(400).json({ success: false, message: 'Use a JPG, PNG or WebP picture.' });
        const { url } = await media.put({ key: mediaKey('promos', `card.${type}`), body: req.file.buffer, contentType: CONTENT_TYPES[type] });
        return res.json({ success: true, data: { url } });
    } catch (err) { return fail(res, err, 'postPromoImage'); }
};
