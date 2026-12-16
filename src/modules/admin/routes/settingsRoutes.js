import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { getAiSettings, putAiSettings, testAiSettings } from '../controllers/aiSettingsController.js';
import { getFees, putFees, getKeys, putKeys, deleteKeys, testKeys, getBusiness, putBusiness, getApp, putApp, getReview, putReview } from '../controllers/platformSettingsController.js';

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

// Settings ▸ Review (approve sellers and publish products automatically, review time).
router.get('/review', adminAuth, getReview);
router.put('/review', adminAuth, requireAdminRole('super_admin', 'admin'), putReview);

// Settings ▸ Keys (PayU, WhatsApp, MSG91, SMTP), stored sealed; never sent back in full.
router.get('/keys', adminAuth, requireAdminRole('super_admin', 'admin'), getKeys);
router.put('/keys/:section', adminAuth, requireAdminRole('super_admin', 'admin'), putKeys);
router.delete('/keys/:section', adminAuth, requireAdminRole('super_admin', 'admin'), deleteKeys);
router.post('/keys/:section/test', adminAuth, requireAdminRole('super_admin', 'admin'), testKeys);

export default router;
