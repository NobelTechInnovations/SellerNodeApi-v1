import express from 'express';
import adminAuth from '../../../middleware/adminAuth.js';
import { listBuyers, getBuyer, blockBuyer, unblockBuyer } from '../controllers/buyerAdminController.js';

// Every buyer account (kept from buyer-service events). Support staff can only view.
const router = express.Router();
router.use(adminAuth);

router.get('/', listBuyers);
router.get('/:id', getBuyer);
router.post('/:id/block', blockBuyer);
router.post('/:id/unblock', unblockBuyer);

export default router;
