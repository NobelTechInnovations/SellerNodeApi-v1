import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { listReturns, actOnReturn } from '../controllers/returnController.js';

const router = express.Router();
router.use(adminAuth);
router.get('/', listReturns);
router.post('/:orderId/:action', requireAdminRole('super_admin', 'admin', 'manager'), actOnReturn);
export default router;
