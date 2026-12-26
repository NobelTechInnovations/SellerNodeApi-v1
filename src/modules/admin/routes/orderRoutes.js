import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { getOrderDetail, postCancelOrder } from '../controllers/controlController.js';
import * as OrderController from '../controllers/orderController.js';
import * as OrderShipmentController from '../controllers/orderShipmentController.js';

const router = express.Router();

// Every admin order route needs an admin/manager login (these were open to anyone before).
router.use(adminAuth);

router.get('/list', OrderController.listOrders);
router.post('/create', must('work'), OrderController.storeOrder);
router.post('/:orderId/send-to-driver', must('work'), OrderShipmentController.sendOrderToDriver);
router.get('/send-to-driver', OrderShipmentController.sendOrderToDriverLegacy);
router.post('/driver-accepted', must('work'), OrderShipmentController.DriverAcceptedOrder);
// One order in full, and staff cancellation (restocks; refunds an online payment; charges the seller only if asked).
router.get('/:orderId', getOrderDetail);
router.post('/:orderId/cancel', must('work'), postCancelOrder);

export default router;
