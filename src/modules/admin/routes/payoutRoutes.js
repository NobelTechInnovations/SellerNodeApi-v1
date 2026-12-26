import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { listPayouts, markPaid } from '../controllers/payoutAdminController.js';

// Seller payouts: managers can see them; only owners and admins mark them paid.
const router = express.Router();
router.use(adminAuth);
router.get('/', must('money.view'), listPayouts);
router.post('/:id/mark-paid', must('money.move'), markPaid);

export default router;
