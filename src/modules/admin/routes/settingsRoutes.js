import express from 'express';
import { guardedUpload } from '@oykloom/events/guard';
import multer from 'multer';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { getAiSettings, putAiSettings, testAiSettings } from '../controllers/aiSettingsController.js';
import {
    getFees, putFees, getKeys, putKeys, deleteKeys, testKeys, getBusiness, putBusiness, getApp, putApp, getReview, putReview,
    putPromos, postPromoImage, putOyklaneAds, putOffers, putBanners, putPages, postBannerImage,
    getReturns, putReturns, getNotify, putNotify, getControl, putControl,
} from '../controllers/platformSettingsController.js';

// Settings ▸ AI. Every staff role can see it; only owners and admins change or test it.
const router = express.Router();
router.get('/ai', adminAuth, getAiSettings);
router.put('/ai', adminAuth, requireAdminRole('super_admin', 'admin'), putAiSettings);
router.post('/ai/test', adminAuth, requireAdminRole('super_admin', 'admin'), testAiSettings);

// Settings ▸ Fees (commission, platform fees, delivery, charges, payout wait).
router.get('/fees', adminAuth, getFees);
router.put('/fees', adminAuth, requireAdminRole('super_admin', 'admin'), putFees);

// Settings ▸ Business (legal name, address, GSTIN, customer care, grievance officer): shown on the shop's policy pages.
router.get('/business', adminAuth, getBusiness);
router.put('/business', adminAuth, requireAdminRole('super_admin', 'admin'), putBusiness);

// Settings ▸ App (the buyer app's home: service tabs, category tabs, header colours and pictures).
router.get('/app', adminAuth, getApp);
router.put('/app', adminAuth, requireAdminRole('super_admin', 'admin'), putApp);

// Settings ▸ Promo cards (bank and partner cards that slide in the buyer app): the super admin only.
// They are read with the App section (GET /app, values.promos).
const picture = guardedUpload(multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } })).single('file');
const onePicture = (req, res, next) => picture(req, res, (err) => (err ? res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'The picture is too large (2 MB at most).' : 'Send one picture.' }) : next()));
router.put('/promos', adminAuth, requireAdminRole('super_admin'), putPromos);
router.post('/promos/image', adminAuth, requireAdminRole('super_admin'), onePicture, postPromoImage);

// Settings ▸ Oyklane Ads (site key and ad unit codes from AdSpace; read with the App section): the super admin only.
router.put('/oyklane-ads', adminAuth, requireAdminRole('super_admin'), putOyklaneAds);

// Admin ▸ Offers: Oykloom's own offers (Oykloom pays the discount; limits in Settings ▸ Fees).
router.put('/offers', adminAuth, requireAdminRole('super_admin', 'admin'), putOffers);
// Settings ▸ App ▸ Banners (home, categories and offers pages) and their pictures.
router.put('/banners', adminAuth, requireAdminRole('super_admin', 'admin'), putBanners);
router.post('/banners/image', adminAuth, requireAdminRole('super_admin', 'admin'), onePicture, postBannerImage);
// Settings ▸ Pages: the app's FAQs and "Follow us" links.
router.put('/pages', adminAuth, requireAdminRole('super_admin', 'admin'), putPages);

// Settings ▸ Returns (pickup by a driver, what is photographed and checked) and Admin ▸ Notifications (what goes where, automatic messages).
router.get('/returns', adminAuth, getReturns);
router.put('/returns', adminAuth, requireAdminRole('super_admin', 'admin'), putReturns);
router.get('/notify', adminAuth, getNotify);
router.put('/notify', adminAuth, requireAdminRole('super_admin', 'admin'), putNotify);

// Admin ▸ App & website (who may order now, notices, ways to pay, app versions, the home page) with the list of changes.
router.get('/control', adminAuth, getControl);
router.put('/control', adminAuth, requireAdminRole('super_admin', 'admin'), putControl);

// Settings ▸ Review (approve sellers and publish products automatically, review time).
router.get('/review', adminAuth, getReview);
router.put('/review', adminAuth, requireAdminRole('super_admin', 'admin'), putReview);

// Settings ▸ Keys (PayU, WhatsApp, MSG91, SMTP), stored sealed; never sent back in full.
router.get('/keys', adminAuth, requireAdminRole('super_admin', 'admin'), getKeys);
router.put('/keys/:section', adminAuth, requireAdminRole('super_admin', 'admin'), putKeys);
router.delete('/keys/:section', adminAuth, requireAdminRole('super_admin', 'admin'), deleteKeys);
router.post('/keys/:section/test', adminAuth, requireAdminRole('super_admin', 'admin'), testKeys);

export default router;
