import express from 'express';
import adminAuth from '../../../middleware/adminAuth.js';
import { listReviews, moderateReview, listHolds, setHold } from '../controllers/reviewController.js';

// Product reviews (staff copy of buyer-service's reviews). Support staff can read; others decide.
const router = express.Router();
router.use(adminAuth);
router.get('/', listReviews);
router.get('/holds', listHolds);
router.post('/holds/:customerId', setHold);
router.post('/:id/moderate', moderateReview);

export default router;
