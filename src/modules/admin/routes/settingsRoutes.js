import express from 'express';
import multer from 'multer';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { getAiSettings, putAiSettings, testAiSettings } from '../controllers/aiSettingsController.js';
import {
    getFees, putFees, getKeys, putKeys, deleteKeys, testKeys, getBusiness, putBusiness, getApp, putApp, getReview, putReview,
    putPromos, postPromoImage, putOffers, putBanners, putPages, postBannerImage,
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
const picture = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } }).single('file');
const onePicture = (req, res, next) => picture(req, res, (err) => (err ? res.status(400).json({ success: false, message: err.code === 'LIMIT_FILE_SIZE' ? 'The picture is too large (2 MB at most).' : 'Send one picture.' }) : next()));
router.put('/promos', adminAuth, requireAdminRole('super_admin'), putPromos);
router.post('/promos/image', adminAuth, requireAdminRole('super_admin'), onePicture, postPromoImage);

// Admin ▸ Offers: Oykloom's own offers (Oykloom pays the discount; limits in Settings ▸ Fees).
router.put('/offers', adminAuth, requireAdminRole('super_admin', 'admin'), putOffers);
// Settings ▸ App ▸ Banners (home, categories and offers pages) and their pictures.
router.put('/banners', adminAuth, requireAdminRole('super_admin', 'admin'), putBanners);
router.post('/banners/image', adminAuth, requireAdminRole('super_admin', 'admin'), onePicture, postBannerImage);
// Settings ▸ Pages: the app's FAQs and "Follow us" links.
router.put('/pages', adminAuth, requireAdminRole('super_admin', 'admin'), putPages);

// Settings ▸ Review (approve sellers and publish products automatically, review time).
router.get('/review', adminAuth, getReview);
router.put('/review', adminAuth, requireAdminRole('super_admin', 'admin'), putReview);

// Settings ▸ Keys (PayU, WhatsApp, MSG91, SMTP), stored sealed; never sent back in full.
router.get('/keys', adminAuth, requireAdminRole('super_admin', 'admin'), getKeys);
router.put('/keys/:section', adminAuth, requireAdminRole('super_admin', 'admin'), putKeys);
router.delete('/keys/:section', adminAuth, requireAdminRole('super_admin', 'admin'), deleteKeys);
router.post('/keys/:section/test', adminAuth, requireAdminRole('super_admin', 'admin'), testKeys);

export default router;
