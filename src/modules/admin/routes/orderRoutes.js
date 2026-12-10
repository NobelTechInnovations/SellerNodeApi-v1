import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { getOrderDetail, postCancelOrder } from '../controllers/controlController.js';
import * as OrderController from '../controllers/orderController.js';
import * as OrderShipmentController from '../controllers/orderShipmentController.js';

const router = express.Router();

// Every admin order route needs an admin/manager login (these were open to anyone before).
router.use(adminAuth);

router.get('/list', OrderController.listOrders);
router.post('/create', OrderController.storeOrder);
router.post('/:orderId/send-to-driver', OrderShipmentController.sendOrderToDriver);
router.get('/send-to-driver', OrderShipmentController.sendOrderToDriverLegacy);
router.post('/driver-accepted', OrderShipmentController.DriverAcceptedOrder);
// One order in full, and staff cancellation (restocks; refunds an online payment; charges the seller only if asked).
router.get('/:orderId', getOrderDetail);
router.post('/:orderId/cancel', requireAdminRole('super_admin', 'admin', 'manager'), postCancelOrder);

export default router;
