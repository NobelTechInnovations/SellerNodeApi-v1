import express from 'express';
import adminAuth from '../../../middleware/adminAuth.js';
import { listComplaints, getComplaint, updateComplaint } from '../controllers/complaintController.js';

// Buyer complaints (from buyer-service events). Support staff can read; others can reply and decide.
const router = express.Router();
router.use(adminAuth);
router.get('/', listComplaints);
router.get('/:reference', getComplaint);
router.post('/:reference/update', updateComplaint);

export default router;
