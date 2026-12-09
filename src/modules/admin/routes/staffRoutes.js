import express from 'express';
import adminAuth, { requireAdminRole } from '../../../middleware/adminAuth.js';
import { listStaff, createStaff, updateStaff, resetStaffPassword } from '../controllers/staffController.js';

// Owner only (super_admin).
const router = express.Router();
router.use(adminAuth, requireAdminRole('super_admin'));

router.get('/', listStaff);
router.post('/', createStaff);
router.patch('/:id', updateStaff);
router.post('/:id/password', resetStaffPassword);

export default router;
