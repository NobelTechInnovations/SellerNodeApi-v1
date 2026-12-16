import express from 'express';
import auth from '../../../middleware/auth.js';
import { listComplaints, getComplaint, replyToComplaint } from '../controllers/complaintController.js';

// Buyer complaints about this seller's orders: the only chat between sellers and buyers.
const router = express.Router();
router.use(auth);
router.get('/', listComplaints);
router.get('/:reference', getComplaint);
router.post('/:reference/messages', replyToComplaint);

export default router;
