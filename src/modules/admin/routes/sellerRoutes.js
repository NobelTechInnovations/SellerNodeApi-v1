import express from 'express';
import { must } from '@oykloom/events/permissions';
import * as SellerController from '../controllers/sellerController.js';
import adminAuth from '../../../middleware/adminAuth.js';
import { getSellerPerformance, putPayoutHold } from '../controllers/controlController.js';

const router = express.Router();

// Get all sellers with pagination and filtering
router.get('/', adminAuth, SellerController.getAllSellers);

// Get detailed information about a specific seller
router.get('/:id', adminAuth, SellerController.getSellerDetails);
// State changes are POST only (a GET can be replayed by link previews, prefetch or a forged <img>).
router.post('/:id/approve', adminAuth, must('work'), SellerController.approveSeller);
router.post('/:id/ask', adminAuth, must('work'), SellerController.askSeller); // { note }: what the seller has to send or correct
router.post('/:id/reject', adminAuth, must('work'), SellerController.rejectSeller);
router.post('/:id/suspend', adminAuth, must('work'), SellerController.suspendSeller);
// How the seller is doing (orders, cancellations, late dispatch, returns, money) and the payout hold.
router.get('/:id/performance', adminAuth, getSellerPerformance);
router.put('/:id/payout-hold', adminAuth, must('settings'), putPayoutHold);

// Same-day delivery area (map circle around the store)
router.get('/:id/zone', adminAuth, SellerController.getSellerZone);
router.put('/:id/zone', adminAuth, must('work'), SellerController.updateSellerZone);


router.get('/:id/products', adminAuth, SellerController.getSellerProducts);
router.post('/:id/products/:productId/status', adminAuth, must('work'), SellerController.updateProductStatus);

// Get seller onboarding system index and user flow
router.get('/onboarding/index', adminAuth, SellerController.indexSellerOnboarding);

export default router; 