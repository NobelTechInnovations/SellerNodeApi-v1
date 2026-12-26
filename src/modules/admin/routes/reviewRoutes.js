import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { listReviews, moderateReview, listHolds, setHold } from '../controllers/reviewController.js';

// Product reviews (staff copy of buyer-service's reviews). Support staff can read; others decide.
const router = express.Router();
router.use(adminAuth);
router.get('/', listReviews);
router.get('/holds', listHolds);
router.post('/holds/:customerId', must('work'), setHold);
router.post('/:id/moderate', must('work'), moderateReview);

export default router;
