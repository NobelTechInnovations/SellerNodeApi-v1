import express from 'express';
import * as AdminController from '../controllers/authController.js';
import adminAuth from '../../../middleware/adminAuth.js';

const router = express.Router();

router.post('/', AdminController.login);
router.post('/forgot', AdminController.forgotPassword);
router.post('/reset', AdminController.resetPassword);
router.get('/me', adminAuth, AdminController.me);

export default router;
