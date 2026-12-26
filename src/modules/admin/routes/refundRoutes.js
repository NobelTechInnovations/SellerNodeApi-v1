import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { listRefunds, decideRefund } from '../controllers/refundController.js';

// Buyers' refunds: managers can see them; only owners and admins pay one or send it again.
const router = express.Router();
router.use(adminAuth);
router.get('/', must('money.view'), listRefunds);
router.post('/:id/decide', must('money.move'), decideRefund);

export default router;
