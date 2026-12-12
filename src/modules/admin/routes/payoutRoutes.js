import express from 'express';
import { MONEY_ADMIN_ROLES } from '@oykloom/events';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { listPayouts, markPaid } from '../controllers/payoutAdminController.js';

// Seller payouts: managers can see them; only owners and admins mark them paid.
const router = express.Router();
router.use(adminAuth);
router.get('/', requireAdminRole('super_admin', 'admin', 'manager'), listPayouts);
router.post('/:id/mark-paid', requireAdminRole(...MONEY_ADMIN_ROLES), markPaid);

export default router;
