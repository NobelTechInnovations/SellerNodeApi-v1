import express from 'express';
import { guardedUpload } from '@oykloom/events/guard';
import { must } from '@oykloom/events/permissions';
import multer from 'multer';
import adminAuth from '../../../middleware/adminAuth.js';
import { getAiModels, getAiSettings, putAiSettings, testAiSettings } from '../controllers/aiSettingsController.js';
import {
    getFees, putFees, getKeys, putKeys, deleteKeys, testKeys, getBusiness, putBusiness, getApp, putApp, getReview, putReview,
    putPromos, getPromoReport, postPromoImage, putOyklaneAds, putOffers, putBanners, putPages, postBannerImage, putLooks, postLookImage,
    getReturns, putReturns, getNotify, putNotify, getControl, putControl,
} from '../controllers/platformSettingsController.js';

// Settings ▸ AI. Every staff role can see it; only owners and admins change or test it.
const router = express.Router();
router.get('/ai', adminAuth, getAiSettings);
router.get('/ai/models', adminAuth, getAiModels);
router.put('/ai', adminAuth, must('settings'), putAiSettings);
router.post('/ai/test', adminAuth, must('settings'), testAiSettings);

// Settings ▸ Fees (commission, platform fees, delivery, charges, payout wait).
router.get('/fees', adminAuth, getFees);
router.put('/fees', adminAuth, must('settings'), putFees);

// Settings ▸ Business (legal name, address, GSTIN, customer care, grievance officer): shown on the shop's policy pages.
router.get('/business', adminAuth, getBusiness);
router.put('/business', adminAuth, must('settings'), putBusiness);

// Settings ▸ App (the buyer app's home: service tabs, category tabs, header colours and pictures).
router.get('/app', adminAuth, getApp);
router.put('/app', adminAuth, must('settings'), putApp);

// Admin ▸ Outside ads (a bank's card, a film, a brand, in the buyer and the restaurant app): changed by the super admin only.
// They are read with the App section (GET /app, values.promos).
const picture = guardedUpload(multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } })).single('file');
const onePicture = (req, res, next) => picture(req, res, (err) => (err ? res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'The picture is too large (2 MB at most).' : 'Send one picture.' }) : next()));
router.get('/promos/report', adminAuth, getPromoReport);
router.put('/promos', adminAuth, must('ads'), putPromos);
router.post('/promos/image', adminAuth, must('ads'), onePicture, postPromoImage);

// Settings ▸ Oyklane Ads (site key and ad unit codes from AdSpace; read with the App section): the super admin only.
router.put('/oyklane-ads', adminAuth, must('ads'), putOyklaneAds);

// Admin ▸ Offers: Oykloom's own offers (Oykloom pays the discount; limits in Settings ▸ Fees).
router.put('/offers', adminAuth, must('settings'), putOffers);
// Settings ▸ App ▸ Banners (home, categories and offers pages) and their pictures.
router.put('/banners', adminAuth, must('settings'), putBanners);
router.post('/banners/image', adminAuth, must('settings'), onePicture, postBannerImage);
// Admin ▸ Festival look (the buyer app's icon and start screen from day to day) and its pictures.
router.put('/looks', adminAuth, must('settings'), putLooks);
router.post('/looks/image', adminAuth, must('settings'), onePicture, postLookImage);
// Settings ▸ Pages: the app's FAQs and "Follow us" links.
router.put('/pages', adminAuth, must('settings'), putPages);

// Settings ▸ Returns (pickup by a driver, what is photographed and checked) and Admin ▸ Notifications (what goes where, automatic messages).
router.get('/returns', adminAuth, getReturns);
router.put('/returns', adminAuth, must('settings'), putReturns);
router.get('/notify', adminAuth, getNotify);
router.put('/notify', adminAuth, must('settings'), putNotify);

// Admin ▸ App & website (who may order now, notices, ways to pay, app versions, the home page) with the list of changes.
router.get('/control', adminAuth, getControl);
router.put('/control', adminAuth, must('settings'), putControl);

// Settings ▸ Review (approve sellers and publish products automatically, review time).
router.get('/review', adminAuth, getReview);
router.put('/review', adminAuth, must('settings'), putReview);

// Settings ▸ Keys (PayU, WhatsApp, MSG91, SMTP), stored sealed; never sent back in full.
router.get('/keys', adminAuth, must('settings'), getKeys);
router.put('/keys/:section', adminAuth, must('settings'), putKeys);
router.delete('/keys/:section', adminAuth, must('settings'), deleteKeys);
router.post('/keys/:section/test', adminAuth, must('settings'), testKeys);

export default router;
