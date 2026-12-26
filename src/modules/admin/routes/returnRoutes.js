import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { listReturns, actOnReturn } from '../controllers/returnController.js';

const router = express.Router();
router.use(adminAuth);
router.get('/', listReturns);
router.post('/:orderId/:action', must('work'), actOnReturn);
export default router;
