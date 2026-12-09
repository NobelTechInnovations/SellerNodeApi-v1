import express from 'express';
import * as SellerController from '../controllers/sellerController.js';
import adminAuth from '../../../middleware/adminAuth.js';

const router = express.Router();

// Get all sellers with pagination and filtering
router.get('/', adminAuth, SellerController.getAllSellers);

// Get detailed information about a specific seller
router.get('/:id', adminAuth, SellerController.getSellerDetails);
// State changes are POST only (a GET can be replayed by link previews, prefetch or a forged <img>).
router.post('/:id/approve', adminAuth, SellerController.approveSeller);
router.post('/:id/reject', adminAuth, SellerController.rejectSeller);
router.post('/:id/suspend', adminAuth, SellerController.suspendSeller);

// Same-day delivery area (map circle around the store)
router.get('/:id/zone', adminAuth, SellerController.getSellerZone);
router.put('/:id/zone', adminAuth, SellerController.updateSellerZone);


router.get('/:id/products', adminAuth, SellerController.getSellerProducts);
router.post('/:id/products/:productId/status', adminAuth, SellerController.updateProductStatus);

// Get seller onboarding system index and user flow
router.get('/onboarding/index', adminAuth, SellerController.indexSellerOnboarding);

export default router; 