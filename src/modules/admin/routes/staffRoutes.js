import express from 'express';
import { must } from '@oykloom/events/permissions';
import adminAuth from '../../../middleware/adminAuth.js';
import { listStaff, listActivity, createStaff, updateStaff, resetStaffPassword } from '../controllers/staffController.js';

// Owner only (super_admin).
const router = express.Router();
router.use(adminAuth, must('staff'));

router.get('/', listStaff);
router.get('/activity', listActivity);
router.post('/', createStaff);
router.patch('/:id', updateStaff);
router.post('/:id/password', resetStaffPassword);

export default router;
