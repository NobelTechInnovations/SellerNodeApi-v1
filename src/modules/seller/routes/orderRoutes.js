import express from 'express';
import * as SellerOrderController from '../controllers/orderController.js';
import auth from '../../../middleware/auth.js';
const router = express.Router();

router.get('/list', auth, SellerOrderController.getOrdersBySellerId);
router.post('/:orderId/process', auth, SellerOrderController.processOrder);

export default router;