import express from 'express';
import { must } from '@oykloom/events/permissions';
import { postBulkProductStatus } from '../controllers/controlController.js';
import adminAuth from '../../../middleware/adminAuth.js';
import { listProducts, listCustomers } from '../controllers/catalogAdminController.js';

// Admin panel lists: every seller's products, and buyers who have ordered.
// Product status changes use POST /v1/admin/seller/:id/products/:productId/status.
export const productRoutes = express.Router();
productRoutes.get('/', adminAuth, listProducts);
productRoutes.post('/bulk-status', adminAuth, must('work'), postBulkProductStatus);

export const customerRoutes = express.Router();
customerRoutes.get('/', adminAuth, listCustomers);
