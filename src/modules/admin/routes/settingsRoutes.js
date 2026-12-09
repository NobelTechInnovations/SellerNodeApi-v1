import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { getAiSettings, putAiSettings, testAiSettings } from '../controllers/aiSettingsController.js';

// Settings ▸ AI. Every staff role can see it; only owners and admins change or test it.
const router = express.Router();
router.get('/ai', adminAuth, getAiSettings);
router.put('/ai', adminAuth, requireAdminRole('super_admin', 'admin'), putAiSettings);
router.post('/ai/test', adminAuth, requireAdminRole('super_admin', 'admin'), testAiSettings);

export default router;
