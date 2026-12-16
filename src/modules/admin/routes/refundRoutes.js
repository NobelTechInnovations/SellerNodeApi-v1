import express from 'express';
import { MONEY_ADMIN_ROLES } from '@oykloom/events';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { listRefunds, decideRefund } from '../controllers/refundController.js';

// Buyers' refunds: managers can see them; only owners and admins pay one or send it again.
const router = express.Router();
router.use(adminAuth);
router.get('/', requireAdminRole('super_admin', 'admin', 'manager'), listRefunds);
router.post('/:id/decide', requireAdminRole(...MONEY_ADMIN_ROLES), decideRefund);

export default router;
