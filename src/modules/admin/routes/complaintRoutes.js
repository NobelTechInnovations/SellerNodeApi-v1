import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { listComplaints, getComplaint, updateComplaint } from '../controllers/complaintController.js';

// Buyer complaints (from buyer-service events). Support staff can read; others can reply and decide.
const router = express.Router();
router.use(adminAuth);
router.get('/', listComplaints);
router.get('/:reference', getComplaint);
router.post('/:reference/update', must('work'), updateComplaint);

export default router;
