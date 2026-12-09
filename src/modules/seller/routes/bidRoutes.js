import express from 'express';
import * as SellerBidController from '../controllers/bidController.js';
import auth from '../../../middleware/auth.js';

const router = express.Router();

router.get('/', auth, SellerBidController.listBids);
router.post('/', auth, SellerBidController.upsertBid);
router.get('/suggest', auth, SellerBidController.suggestBid);
router.patch('/:bidId/toggle', auth, SellerBidController.toggleBid);

export default router;
