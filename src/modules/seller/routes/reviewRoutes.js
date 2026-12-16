import express from 'express';
import auth from '../../../middleware/auth.js';
import * as reviewController from '../controllers/reviewController.js';

// Seller panel ▸ Reviews (/v1/seller/reviews). Buyers' contact details never leave Oykloom.
const router = express.Router();
router.use(auth);
router.get('/', reviewController.listReviews);
router.get('/requests', reviewController.orderRequests);         // ?order_id= — which items may be asked
router.post('/requests', reviewController.askReview);            // { order_id, item_id }
router.post('/:id/removal-request', reviewController.askRemoval); // { note? }

export default router;
